// @vitest-environment happy-dom
/**
 * A DEEP LINK IS A COMMAND, AND ITS ENACT READS IN THE COMPUTE.
 *
 * Two halves of one route, both of which used to run from a callback
 * scheduled for later:
 *
 *  - The REQUEST. A hash handed in from outside the address bar (the Code-tab
 *    preview bridge) was written into a signal, watched by an effect, and
 *    routed from an `onSettled` that effect scheduled. It is a one-shot side
 *    effect, so it is just called — in the listener that raised it, which is
 *    where `navigate` must run anyway (untracked, the loop pin).
 *  - The ENACT. Once membership settles, the gate lands the route: focus, the
 *    panel's tab, its visibility, the Code door. Every one of those seams
 *    READS (the terminal's record, the pane's place, the layout), and an
 *    effect callback may read nothing — so the gate PLANS in its compute and
 *    the arm only writes. It used to enact from an `onSettled` instead, which
 *    hid those reads rather than moving them.
 *
 * So this test records the PHASE of every port call: inside the effect's
 * compute there is an owner (the effect node), the arm runs with none. A read
 * tagged `arm`, or a route that needs a second turn to land, is the deferral
 * this removes. Three routes — terminal, inspector, code — one per flush,
 * with an empty diagnostics drain.
 */

import type { TerminalId } from "kolu-common/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createRoot, createSignal, flush, getOwner } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const TERMINALS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as TerminalId[];

/** `port:phase` for every call the router makes, in order. */
const log = vi.hoisted(() => ({ calls: [] as string[] }));
const record = (port: string) => {
  log.calls.push(`${port}:${getOwner() === null ? "arm" : "compute"}`);
};

const meta = vi.hoisted(() => ({
  present: undefined as unknown as () => readonly TerminalId[],
  setPresent: undefined as unknown as (ids: readonly TerminalId[]) => void,
}));

vi.mock("./wire", () => ({ activeHost: () => ({ kind: "local" }) }));
vi.mock("./host/selectHostTab", () => ({
  selectHostTab: () => record("selectHostTab"),
}));
vi.mock("./deepLinkFocusIntent", () => ({
  setDeepLinkFocusIntent: () => {},
}));
vi.mock("./kaval/useDaemonStatus", () => ({
  listIsAuthoritative: () => true,
}));
vi.mock("./settings/useSettingsOpen", () => ({ openSettings: () => {} }));
vi.mock("./conductor/workListing", () => ({ showWork: () => {} }));
vi.mock("./conductor/useWorks", () => ({ useWorkAt: () => undefined }));
vi.mock("solid-sonner", () => ({
  toast: { error: (m: string) => record(`toast.error(${m})`) },
}));

vi.mock("./terminal/useTerminalStore", async () => {
  const { createSignal: signal } = await import("solid-js");
  const [present, setPresent] = signal<readonly TerminalId[]>([]);
  meta.present = present;
  meta.setPresent = setPresent;
  const listSub = Object.assign(() => [...present()], {
    pending: () => false,
    error: () => undefined,
  });
  return {
    useTerminalStore: () => ({
      listSub,
      getMetadata: (id: TerminalId) =>
        present().includes(id)
          ? {
              git: { kind: "repo", info: { repoRoot: "/repo" } },
              cwd: "/repo",
            }
          : undefined,
      planFocusTerminal: (id: TerminalId) => {
        record("planFocusTerminal");
        return () => record(`focus(${TERMINALS.indexOf(id)})`);
      },
    }),
  };
});

vi.mock("./right-panel/useRightPanel", () => ({
  useRightPanel: () => ({
    planShowInspector: () => {
      record("planShowInspector");
      return () => record("showInspector");
    },
    planReveal: () => {
      record("planReveal");
      return () => record("reveal");
    },
  }),
}));

vi.mock("./right-panel/openInCodeTab", () => ({
  planOpenInCodeTab: (req: { ref: { path: string } }) => {
    record(`planOpenInCodeTab(${req.ref.path})`);
    return () => record("openInCodeTab");
  },
}));

import { requestDeepLinkNavigation, useDeepLinks } from "./useDeepLinks";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;

beforeEach(() => {
  history.replaceState(null, "", "#");
  log.calls = [];
  meta.setPresent(TERMINALS);
  dispose = createRoot((d) => {
    useDeepLinks();
    return d;
  });
  flush();
  log.calls = [];
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
});

const taken = (): string[] => {
  const calls = [...log.calls];
  log.calls = [];
  return calls;
};

it("routes a bridge request in the turn it was raised, three times over", () => {
  for (const [i, id] of TERMINALS.entries()) {
    requestDeepLinkNavigation(`#/t/local/${id}`);
    // ANSWERED HERE, in the listener's own turn: the host switch and the arm
    // are written by the call, not by an effect a flush later.
    expect(taken()).toEqual(["selectHostTab:arm"]);
    expect(location.hash).toBe(`#/t/local/${id}`);
    // And the route lands in the first flush after it, once per request.
    flush();
    expect(taken()).toEqual(["planFocusTerminal:compute", `focus(${i}):arm`]);
  }
  expect(findings()).toEqual([]);
});

it("plans the enact in the gate's compute and writes it in the arm", () => {
  requestDeepLinkNavigation(`#/t/local/${TERMINALS[0]}`);
  expect(taken()).toEqual(["selectHostTab:arm"]);
  flush();
  // The landing is READ where the verdict is reached and WRITTEN where it is
  // applied — and it lands in that same flush, with no turn in between.
  expect(taken()).toEqual(["planFocusTerminal:compute", "focus(0):arm"]);

  requestDeepLinkNavigation(`#/t/local/${TERMINALS[1]}/inspector`);
  expect(taken()).toEqual(["selectHostTab:arm"]);
  flush();
  expect(taken()).toEqual([
    "planFocusTerminal:compute",
    "planShowInspector:compute",
    "planReveal:compute",
    "focus(1):arm",
    "showInspector:arm",
    "reveal:arm",
  ]);

  requestDeepLinkNavigation(`#/t/local/${TERMINALS[2]}/code?path=src/a.ts`);
  expect(taken()).toEqual(["selectHostTab:arm"]);
  flush();
  expect(taken()).toEqual([
    "planFocusTerminal:compute",
    "planOpenInCodeTab(src/a.ts):compute",
    "focus(2):arm",
    "openInCodeTab:arm",
  ]);

  // Each enacted route stamped its history entry, so a reload would not
  // re-enact it, and nothing ran a second time.
  expect((history.state as { koluRouted?: boolean } | null)?.koluRouted).toBe(
    true,
  );
  flush();
  expect(taken()).toEqual([]);
  expect(findings()).toEqual([]);
});

it("refuses a request with no router mounted, rather than dropping it", () => {
  dispose?.();
  dispose = undefined;
  flush();
  expect(() => requestDeepLinkNavigation("#/t/local/x")).toThrow(
    /no deep-link router is mounted/,
  );
  expect(findings()).toEqual([]);
});

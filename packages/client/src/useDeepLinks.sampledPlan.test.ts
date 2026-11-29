// @vitest-environment happy-dom
/**
 * A DEEP LINK'S PLAN IS A SAMPLE, NOT A SUBSCRIPTION.
 *
 * The settle gate PLANS its landing in its compute and WRITES it in its arm —
 * and what the landing reads (`useSubPanel.planPaneFocus`: the focused pane,
 * this tile's chrome entry) is exactly what the landing WRITES (the focus,
 * and the refocus count, which creates that very entry). Taken with tracked
 * reads, the gate subscribes to its own writes: Solid reports
 * `EFFECT_WRITES_OWN_SOURCE` and runs the compute a second time for one link.
 *
 * So this test drives the gate over the REAL per-host view state and the REAL
 * pane chrome — `useDeepLinks.enact.test.ts`'s double cannot show the fault at
 * all, because a spy `writeFocus` and a plain-getter `focusedTerminalId`
 * (`terminal/useSubPanel.test.ts`) have no way to feed back. Both cases of an
 * UNTOUCHED tile are driven: the focus elsewhere (the landing moves it) and
 * the focus already on the target (the landing bumps the refocus count, which
 * seeds the chrome entry the plan read as absent). Each must land once, leave
 * the real facts where the link asked, and drain NO diagnostic.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { HostKey } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The two live tiles, and the gate's tallies: how many times it PLANNED a
 *  landing and how many times it WROTE one — one of each per link, however
 *  the focus stood when it was followed. Hoisted with the mock factories,
 *  which read the ids to answer membership and metadata. */
const log = vi.hoisted(() => ({
  target: "11111111-1111-4111-8111-111111111111",
  other: "22222222-2222-4222-8222-222222222222",
  plans: 0,
  lands: 0,
}));
const TARGET = log.target as TerminalId;
const OTHER = log.other as TerminalId;
const HOST: HostKey = { kind: "local" };

// The real per-host owner over the shared mock `padiMap`, exactly as
// `perHostViewState.test.ts` / `perHostCanvas.test.ts` stand it up: the view
// the landing writes is `hostScope/createViewState`'s own, not a double.
vi.mock("./wire", async () => {
  const { Effect } = await import("effect");
  const { mockPadiMap, mockGroundedActiveHost } = await import(
    "./hostScope/mockHostMap.testlib"
  );
  const active = (): HostKey => ({ kind: "local" });
  return {
    padiMap: mockPadiMap,
    activeHost: active,
    groundedActiveHost: mockGroundedActiveHost(active),
    // `createViewState` reports the active tile through the per-host face;
    // `useSubPanel` reports a split's posture through the active one. Neither
    // report is what this test pins, so both are benign no-ops.
    padiRpcOf: () => ({ chrome: { setActive: () => Effect.void } }),
    activePadiRpc: { chrome: { setSubPanel: () => Effect.void } },
  };
});

vi.mock("./host/selectHostTab", () => ({ selectHostTab: () => {} }));
// `./deepLinkFocusIntent` is NOT mocked: the boot pick reads it, and a route
// writing its target as the intent is part of the real landing path.
vi.mock("./kaval/useDaemonStatus", () => ({ listIsAuthoritative: () => true }));
vi.mock("./settings/useSettingsOpen", () => ({ openSettings: () => {} }));
vi.mock("./conductor/workListing", () => ({ showWork: () => {} }));
vi.mock("./conductor/useWorks", () => ({ useWorkAt: () => undefined }));
vi.mock("solid-sonner", () => ({ toast: { error: () => {} } }));
vi.mock("./right-panel/useRightPanel", () => ({
  useRightPanel: () => ({
    planShowInspector: () => () => {},
    planReveal: () => () => {},
  }),
}));

// Membership + metadata are the only halves of the store this route needs to
// reach its verdict; the LANDING is the real one — `planFocusMainPane` on the
// real pane chrome, which is what production's `planFocusTerminal` resolves a
// top-level route to (`terminal/useTerminalStore.ts:274-278`).
vi.mock("./terminal/useTerminalStore", async () => {
  const { useSubPanel } = await import("./terminal/useSubPanel");
  const ids = [log.target, log.other] as TerminalId[];
  const listSub = Object.assign(() => ids, {
    pending: () => false,
    error: () => undefined,
  });
  return {
    useTerminalStore: () => ({
      listSub,
      getMetadata: (id: TerminalId) =>
        ids.includes(id)
          ? { git: { kind: "none" }, cwd: `/${id}` }
          : undefined,
      planFocusTerminal: (id: TerminalId) => {
        log.plans += 1;
        const land = useSubPanel().planFocusMainPane(id);
        return () => {
          log.lands += 1;
          land();
        };
      },
    }),
  };
});

import { activeScope } from "./hostScope/hostScopes";
import { addHost, resetHosts, seedCensus } from "./hostScope/mockHostMap.testlib";
import { useSubPanel } from "./terminal/useSubPanel";
import { requestDeepLinkNavigation, useDeepLinks } from "./useDeepLinks";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

const view = () => {
  const scope = activeScope();
  if (!scope) throw new Error("no active host scope");
  return scope.view;
};

let dispose: (() => void) | undefined;

beforeEach(() => {
  history.replaceState(null, "", "#");
  log.plans = 0;
  log.lands = 0;
  // A fresh owner per case (membership exit disposes the prior one), with a
  // census both ids are live in, so the route's target exists.
  resetHosts();
  seedCensus(HOST, [TARGET, OTHER]);
  addHost(HOST);
  // An UNTOUCHED tile: no chrome entry, which is the state the plan reads and
  // the refocus bump would create.
  useSubPanel().removePanel(TARGET);
  dispose = createRoot((d) => {
    useDeepLinks();
    return d;
  });
  flush();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  flush();
  resetHosts();
  flush();
});

/** Stand the focus on `id` as a gesture would, and settle, so the link below
 *  is followed from a known, already-committed focus. */
function standFocusOn(id: TerminalId): void {
  view().writeFocus({ id, tileHint: id });
  flush();
  expect(view().focusedTerminalId()).toBe(id);
  // The gesture is not what this test counts.
  log.plans = 0;
  log.lands = 0;
  findings();
}

it("lands a link once when the focus stands elsewhere", () => {
  standFocusOn(OTHER);
  expect(useSubPanel().paneChrome(TARGET).refocusNonce).toBe(0);

  requestDeepLinkNavigation(`#/t/local/${TARGET}`);
  flush();

  expect(view().focusedTerminalId()).toBe(TARGET);
  expect(log.plans).toBe(1);
  expect(log.lands).toBe(1);
  // The focus the landing wrote is a source the plan READ. Tracked, that write
  // re-runs the gate's compute for its own link.
  expect(findings()).toEqual([]);

  // And nothing is still owed a second turn.
  flush();
  expect(log.plans).toBe(1);
  expect(log.lands).toBe(1);
  expect(findings()).toEqual([]);
});

it("lands a link once when the focus already stands on the target", () => {
  standFocusOn(TARGET);
  expect(useSubPanel().paneChrome(TARGET).refocusNonce).toBe(0);

  requestDeepLinkNavigation(`#/t/local/${TARGET}`);
  flush();

  expect(view().focusedTerminalId()).toBe(TARGET);
  // The re-state path: the DOM impulse is raised once, and raising it SEEDS
  // the chrome entry the plan had read as absent.
  expect(useSubPanel().paneChrome(TARGET).refocusNonce).toBe(1);
  expect(log.plans).toBe(1);
  expect(log.lands).toBe(1);
  expect(findings()).toEqual([]);

  flush();
  expect(useSubPanel().paneChrome(TARGET).refocusNonce).toBe(1);
  expect(log.plans).toBe(1);
  expect(log.lands).toBe(1);
  expect(findings()).toEqual([]);
});

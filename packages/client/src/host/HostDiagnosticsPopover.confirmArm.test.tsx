// @vitest-environment happy-dom
/** THE TWO-STEP REMOVE ARM IS A DERIVATION OF THE OPENING.
 *
 *  "Armed" is state the panel's own buttons write and the panel's own
 *  opening resets. A closed panel has no arm, so the next opening must show
 *  the first step — and it must show it in the pass that opening is painted
 *  in, not after an effect has written the reset behind it.
 *
 *  The reader counted is the real one: the `<Show>` that picks between
 *  "remove host…" and the confirm/cancel pair, through the engine's own
 *  `create`/`rerun` records. The panel is the real component over the real
 *  host-terminal collection (`hostDiagnosticsArms.test.tsx`'s seam). */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { HostKey } from "kolu-common/hostKey";
import type { KoluForward } from "kolu-common/surface";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import type { Stream as StreamType } from "effect";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@kolu/surface/client", async (original) => {
  // Hoisted factory: the import cannot be static here.
  const { Stream } = await import("effect");
  return {
    ...(await original<Record<string, unknown>>()),
    unenrolledStreamCall: (
      source: (input: unknown) => StreamType.Stream<unknown, unknown>,
      input: unknown,
    ) => Stream.suspend(() => source(input)),
  };
});

const held = vi.hoisted(() => ({ entry: (() => undefined) as () => unknown }));

vi.mock("../wire", () => ({
  padiMap: { entry: () => held.entry() },
  activeHost: () => ({ kind: "local" }),
  setActiveHost: () => {},
  interpretClientError: () => {},
}));

const forwards = vi.hoisted(() => ({ list: [] as KoluForward[] }));
vi.mock("../forwards/useForwards", () => ({
  forwardsForHost: () => forwards.list,
}));

vi.mock("@kolu/surface-app/solid", () => ({
  useSurfaceApp: () => ({ server: () => null }),
}));
vi.mock("../attention/attentionMarks", () => ({
  hostMarks: () => ({
    active: () => 0,
    asking: () => 0,
    unseenFinished: () => 0,
  }),
}));
vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({ activate: () => {} }),
}));
vi.mock("./useHostKaval", () => ({
  useHostKavalChain: () => () => ({ kind: "serving" }),
}));
vi.mock("../kaval/useDaemonStatus", () => ({ failedEpisode: () => undefined }));
vi.mock("../useServerIdentity", () => ({
  useServerIdentity: () => ({ hostname: () => "box" }),
}));
vi.mock("../ui/useAnchoredPopover", () => ({
  useAnchoredPopover: () => ({
    panelRef: () => {},
    panelStyle: () => ({}),
  }),
}));
vi.mock("./HostDaemonChips", () => ({ HostDualDaemonSlot: () => null }));
vi.mock("./HostAgentsSection", () => ({ default: () => null }));
vi.mock("../CopyDiagnosticsButton", () => ({ default: () => null }));
vi.mock("./removeHost", () => ({ removeHost: () => {} }));
vi.mock("./reconnectHost", () => ({ reconnectHost: () => {} }));
vi.mock("../runAction", () => ({ runAction: () => {} }));
vi.mock("../palette/fleetActions", () => ({ selectFleetTerminal: () => {} }));
vi.mock("solid-sonner", () => ({
  toast: { success: () => {}, error: () => {} },
}));

import { hostWireMirror } from "../hostScope/hostWireMirror.testlib";
import { HostDiagnosticsPopover } from "./HostDiagnosticsPopover";

const HOST: HostKey = { kind: "remote", target: "box" };

/** EVERY STEP THE PANEL EVER PAINTED, in order — the panel's own DOM, read
 *  through a mutation ledger rather than only at the end of the flush, so a
 *  reader that ran twice for one change (the armed step, then the reset
 *  behind it) is a second entry here. */
const painted: string[] = [];
const watcher = new MutationObserver(() => {});
const noteSteps = (): void => {
  for (const record of watcher.takeRecords())
    for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      if (node.querySelector('[data-testid="host-diagnostics-remove"]'))
        painted.push("first");
      if (node.querySelector('[data-testid="host-diagnostics-remove-confirm"]'))
        painted.push("confirm");
    }
};

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;
afterEach(() => {
  watcher.disconnect();
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
});

const step = (): "first" | "confirm" | "none" => {
  if (document.querySelector('[data-testid="host-diagnostics-remove"]'))
    return "first";
  if (document.querySelector('[data-testid="host-diagnostics-remove-confirm"]'))
    return "confirm";
  return "none";
};

const arm = (): void => {
  document
    .querySelector<HTMLElement>('[data-testid="host-diagnostics-remove"]')
    ?.click();
  flush();
};

it("shows the first step on every opening, in one pass of the arm's reader", () => {
  const mirror = hostWireMirror();
  held.entry = () => mirror.entry;
  const [open, setOpen] = createSignal(true);
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <HostDiagnosticsPopover
        host={HOST}
        triggerRef={() => undefined}
        open={open}
        onDismiss={() => {}}
      />
    ),
    root,
  );
  flush();
  // The panel is in a Portal, so the ledger watches the whole document.
  watcher.observe(document.body, { childList: true, subtree: true });
  expect(step(), "a fresh panel is not armed").toBe("first");
  findings();

  for (const round of [1, 2, 3]) {
    arm();
    expect(step(), `round ${round}: the arm takes the click`).toBe("confirm");
    findings();

    setOpen(false);
    flush();
    expect(step(), `round ${round}: a closed panel shows nothing`).toBe("none");
    expect(findings(), `round ${round}: the close`).toEqual([]);

    watcher.takeRecords();
    painted.length = 0;
    setOpen(true);
    flush();
    noteSteps();
    expect(step(), `round ${round}: the opening is not armed`).toBe("first");
    expect(painted, `round ${round}: what the opening painted`).toEqual([
      "first",
    ]);
    expect(findings(), `round ${round}: the opening`).toEqual([]);
  }
});

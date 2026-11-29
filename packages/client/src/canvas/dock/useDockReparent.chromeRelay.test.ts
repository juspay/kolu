/** THE DROP'S CHROME WRITES, AGAINST THE DERIVED PANE CHROME.
 *
 *  `useSubPanel`'s store is a DERIVATION over the census now: a pane that
 *  leaves a tile is dropped from that tile's `activeSubTab` by the derive
 *  pass, in the same flush the census moved. `useDockReparent` still plans a
 *  tab-strip repair in its effect's compute and APPLIES it in the arm — a
 *  second write of a fact the derivation has already answered.
 *
 *  This file measures what that costs, with the REAL pane-chrome store and a
 *  reader that folds the census with the tile's tab, exactly as the tab strip
 *  and the pane's "am I shown?" do: how many times the reader runs per drop,
 *  and what Solid grades the arm's writes (`EFFECT_RELAY_TEAR` is the finding
 *  a write-behind-a-derivation earns). Three drops, because the judge
 *  escalates on the repeat of one (effect, source) pair.
 *
 *  The census is a pair of signals — the socket's own delivery, which is the
 *  one thing a unit test must stand in for — and everything downstream of it
 *  (the chrome store, the planner, the landing) is the production code. */

import type { TerminalId } from "kolu-common/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { beforeEach, expect, it, vi } from "vitest";

const A = "a0000000-0000-4000-8000-000000000001" as TerminalId;
const B = "b0000000-0000-4000-8000-000000000002" as TerminalId;
const S1 = "c0000000-0000-4000-8000-000000000003" as TerminalId;
const S2 = "d0000000-0000-4000-8000-000000000004" as TerminalId;
const KEPT = "e0000000-0000-4000-8000-000000000005" as TerminalId;

const bag = vi.hoisted(() => ({
  scope: undefined as unknown,
  store: undefined as unknown,
}));

vi.mock("../../hostScope/hostScopes", () => ({
  activeScope: () => bag.scope,
}));
vi.mock("../../terminal/useTerminalStore", () => ({
  useTerminalStore: () => bag.store,
}));
vi.mock("../../terminal/useTerminalCrud", () => ({
  useTerminalCrud: () => ({
    reparent: () => Promise.resolve(true),
    promoteToTopLevel: (
      _id: TerminalId,
      _fromTile: TerminalId,
      settle: (applied: boolean) => void,
    ) => settle(true),
  }),
}));
vi.mock("solid-sonner", () => ({
  toast: { warning: vi.fn(), error: vi.fn() },
}));
// The split's saved state is persisted over the socket; this test is about the
// chrome in front of it, so the call is an effect that does nothing.
vi.mock("../../wire", async () => {
  const { Effect } = await import("effect");
  return {
    activePadiRpc: { chrome: { setSubPanel: () => Effect.void } },
  };
});

import { createEffect, createRoot, createSignal, flush } from "solid-js";

/** The host's terminal census, as the socket delivers it: the key list (fixed
 *  here — a drop moves a parent edge, not a key) and a parent edge per key. */
const [keys] = createSignal<TerminalId[]>([A, B, S1, S2, KEPT]);
const [edges, setEdges] = createSignal<Record<string, TerminalId | null>>({
  [A]: null,
  [B]: null,
  [S1]: A,
  [S2]: A,
  [KEPT]: A,
});

bag.scope = {
  wire: {
    terminalKeys: () => keys(),
    terminals: {
      byKey: (id: TerminalId) => () => {
        const parentId = edges()[id];
        return parentId === undefined ? undefined : { id, parentId };
      },
    },
  },
};

const focused: TerminalId[] = [];
const topTile = (id: TerminalId): TerminalId => {
  let at = id;
  for (;;) {
    const parent = edges()[at];
    if (typeof parent !== "string") return at;
    at = parent;
  }
};
bag.store = {
  parentEdge: (id: TerminalId) => edges()[id],
  getSplitPaneIds: (tile: TerminalId) =>
    keys().filter((id) => edges()[id] === tile),
  containingTile: (id: TerminalId) => topTile(id),
  getMetadata: (id: TerminalId) =>
    edges()[id] === undefined ? undefined : { id },
  // THE LANDING VERB IN ITS TWO PHASES, as the real store has it: the plan
  // READS the census (which tile the terminal is in, the way the real one
  // reads its record and its tile's chrome) and hands back the write;
  // `focusTerminal` is the eager face that does both at once. A caller inside
  // an effect must plan in the compute — the eager face, run from the arm,
  // reads the census in a strict-read window.
  planFocusTerminal: (id: TerminalId) => {
    topTile(id);
    return () => {
      focused.push(id);
    };
  },
  focusTerminal: (id: TerminalId) => {
    topTile(id);
    focused.push(id);
  },
};

// Imported after the doubles, so the shared roots build against them.
const { useSubPanel } = await import("../../terminal/useSubPanel");
const { useDockReparent } = await import("./useDockReparent");

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

/** The server's metadata push: the dropped row's edge arrives. */
const land = (id: TerminalId, parent: TerminalId | null): void => {
  setEdges((all) => ({ ...all, [id]: parent }));
  flush();
};

beforeEach(() => {
  drained();
});

it("runs the tab-strip reader once per drop, with no relay tear", async () => {
  // A real reader of BOTH facts, like the tab strip: the tile's live panes and
  // the tab it is showing. Every value it is shown is recorded, so a frame
  // that showed a departed pane is visible in the list and not merely counted.
  const seen: string[] = [];
  const dispose = createRoot((disposeRoot) => {
    const subPanel = useSubPanel();
    createEffect(
      () =>
        `${keys()
          .filter((id) => edges()[id] === A)
          .join(",")}|${subPanel.paneChrome(A).activeSubTab}`,
      (frame) => {
        seen.push(frame);
      },
    );
    return disposeRoot;
  });
  try {
    const drop = useDockReparent();
    flush();
    // The tile shows S1 to start with — the chrome the user's own selection
    // writes, which every derive pass below must preserve.
    useSubPanel().setActiveSubTab(A, S1);
    flush();
    seen.length = 0;
    drained();

    // THREE DROPS, each a pane leaving tile A for tile B while A's strip is
    // pointing at it: the case where the repair and the derivation both have
    // an answer.
    for (const moved of [S1, S2, KEPT]) {
      const before = seen.length;
      drop(moved, B);
      flush();
      await Promise.resolve();
      flush();
      expect(
        seen.length - before,
        `${moved}: the drop alone moves nothing`,
      ).toBe(0);

      land(moved, B);
      await Promise.resolve();
      flush();

      // ONE frame per census move, and it is the settled one: the pane is out
      // of the list AND the tab has moved off it in the same frame.
      const frames = seen.slice(before);
      expect(frames.length, `${moved}: reader runs`).toBe(1);
      for (const frame of frames) {
        const [panes, tab] = frame.split("|");
        expect(
          tab === "null" || (panes ?? "").split(",").includes(tab ?? ""),
          `${moved}: the tab names a live pane (${frame})`,
        ).toBe(true);
      }
      expect(drained(), `${moved}: diagnostics`).toEqual([]);
    }
    expect(focused, "focus follows each drop").toEqual([S1, S2, KEPT]);
  } finally {
    dispose();
  }
});

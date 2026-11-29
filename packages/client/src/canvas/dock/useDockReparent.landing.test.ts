/** THE DROP'S FOLLOW-UP READS IN THE COMPUTE AND WRITES IN THE ARM.
 *
 *  A dock drop records an intent and waits for the parent EDGE it asked for.
 *  When the edge lands, the follow-up repairs the tile's tab strip and lands
 *  focus — and both of those are decided by READS of app state: the strip's
 *  `activeSubTab`, the tile's pane list, the moved terminal's census record.
 *  Those reads used to run from an `onSettled` callback the effect's arm
 *  scheduled, because an effect callback is a strict-read window. Solid's
 *  answer to a read a side effect needs is to take it in the COMPUTE, which
 *  is where the plan is made now; the arm applies what the plan decided.
 *
 *  So this test records the PHASE of every port call. Inside the effect's
 *  compute there is an owner (the effect node); the arm runs with none, and
 *  so does a scheduled settle — so a READ tagged `no-owner`, or any read
 *  ordered after the arm's writes, is the deferral this row removes.
 *
 *  Three drops: two rows leaving a tile that survives (the tab-strip repair),
 *  and one row that WAS a tile (its stale panel chrome is dropped). The pane
 *  chrome and the census are real Solid state, `planTileTabsRepair` is the
 *  real planner, and the diagnostics drain is asserted empty each time. */

import type { TerminalId } from "kolu-common/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { beforeEach, expect, it, vi } from "vitest";
import type * as SubPanelModule from "../../terminal/useSubPanel";
import type { TabStripRepairPorts } from "../../terminal/useSubPanel";

/** The three app singletons `useDockReparent` builds against: the census it
 *  waits on, the write it sends, and the pane chrome its repair reads. */
type ReparentPorts = {
  store: {
    parentEdge: (id: TerminalId) => TerminalId | null | undefined;
    getSplitPaneIds: (tile: TerminalId) => readonly TerminalId[];
    containingTile: (id: TerminalId) => TerminalId;
    getMetadata: (id: TerminalId) => { id: TerminalId } | undefined;
    /** The landing verb's two phases: the plan READS (the record, the tile,
     *  its chrome, the focus it moves from) and hands back the write. */
    planFocusTerminal: (id: TerminalId) => () => void;
  };
  crud: {
    reparent: (id: TerminalId, parentId: TerminalId) => Promise<boolean>;
    promoteToTopLevel: (
      id: TerminalId,
      fromTile: TerminalId,
      settle: (applied: boolean) => void,
    ) => void;
  };
  /** Exactly what the landing drives: the real planner's ports, plus the
   *  drop of a departed tile's own panel chrome. */
  subPanel: TabStripRepairPorts & { removePanel: (tile: TerminalId) => void };
};

const bag = vi.hoisted(() => ({
  ports: undefined as ReparentPorts | undefined,
}));

vi.mock("../../terminal/useTerminalStore", () => ({
  useTerminalStore: () => bag.ports?.store,
}));
vi.mock("../../terminal/useTerminalCrud", () => ({
  useTerminalCrud: () => bag.ports?.crud,
}));
// The PLANNER stays real — it is the primitive whose reads this row moves.
// Only the chrome singleton it reads through is replaced, by real Solid state.
vi.mock("../../terminal/useSubPanel", async (actual) => ({
  ...(await actual<typeof SubPanelModule>()),
  useSubPanel: () => bag.ports?.subPanel,
}));
vi.mock("solid-sonner", () => ({ toast: { warning: vi.fn() } }));

import { createStore, flush, getOwner } from "solid-js";

const A = "tile-a" as TerminalId;
const B = "tile-b" as TerminalId;
const S1 = "split-one" as TerminalId;
const S2 = "split-two" as TerminalId;
const KEPT = "split-kept" as TerminalId;
const T3 = "tile-c" as TerminalId;

type Census = {
  /** `undefined` → absent from the census, `null` → a root, a string → that parent. */
  edges: Record<string, TerminalId | null | undefined>;
  panes: Record<string, TerminalId[]>;
};
type Chrome = Record<string, { activeSubTab: TerminalId | null }>;

const trace: string[] = [];
/** Where a port call happened: the effect's compute owns its reads, the arm
 *  (and any callback it schedules) has no owner at all. */
const note = (what: string): void => {
  trace.push(`${what}@${getOwner() ? "in-compute" : "no-owner"}`);
};
const taken = (): string[] => trace.splice(0, trace.length);

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

const [census, setCensus] = createStore<Census>({
  edges: { [A]: null, [B]: null, [T3]: null, [S1]: A, [S2]: A, [KEPT]: A },
  panes: { [A]: [S1, S2, KEPT], [B]: [] },
});
const [chrome, setChrome] = createStore<Chrome>({
  [A]: { activeSubTab: S1 },
  [B]: { activeSubTab: null },
});
const focused: TerminalId[] = [];
const removed: TerminalId[] = [];

const topTile = (id: TerminalId): TerminalId => {
  let at = id;
  for (;;) {
    const parent = census.edges[at];
    if (typeof parent !== "string") return at;
    at = parent;
  }
};

bag.ports = {
  store: {
    parentEdge: (id: TerminalId) => {
      note("parentEdge");
      return census.edges[id];
    },
    getSplitPaneIds: (tile: TerminalId) => {
      note("getSplitPaneIds");
      return census.panes[tile] ?? [];
    },
    containingTile: (id: TerminalId) => topTile(id),
    getMetadata: (id: TerminalId) => {
      note("getMetadata");
      return census.edges[id] === undefined ? undefined : { id };
    },
    planFocusTerminal: (id: TerminalId) => {
      note("planFocusTerminal");
      return () => {
        note("focus-write");
        focused.push(id);
      };
    },
  },
  crud: {
    reparent: (_id: TerminalId, _parentId: TerminalId) => Promise.resolve(true),
    promoteToTopLevel: (
      _id: TerminalId,
      _fromTile: TerminalId,
      settle: (applied: boolean) => void,
    ) => settle(true),
  },
  subPanel: {
    paneChrome: (tile: TerminalId) => {
      note("paneChrome");
      return chrome[tile] ?? { activeSubTab: null };
    },
    setActiveSubTab: (tile: TerminalId, sub: TerminalId | null) => {
      note("setActiveSubTab");
      setChrome((all) => {
        all[tile] = { activeSubTab: sub };
      });
    },
    planCollapsePanel: (tile: TerminalId) => () => note(`collapse:${tile}`),
    planCollapsePanelChrome: (tile: TerminalId) => () =>
      note(`collapseChrome:${tile}`),
    // The drop never carries the focus fact, so the repair's focused arm is
    // unreachable from here — it is recorded rather than implemented.
    planSelectSubTab: (tile: TerminalId, sub: TerminalId | null) => () =>
      note(`selectSubTab:${tile}:${sub}`),
    removePanel: (tile: TerminalId) => {
      note("removePanel");
      removed.push(tile);
    },
  },
};

// Imported after the ports above, so the shared root builds against them. A
// static import would be hoisted ahead of them and build against nothing.
const { useDockReparent } = await import("./useDockReparent");

/** The server's metadata push: the edge the drop asked for arrives. */
const land = (id: TerminalId, parent: TerminalId | null): void => {
  const from = topTile(id);
  setCensus((c) => {
    c.edges[id] = parent;
    const leaving = c.panes[from];
    const at = leaving?.indexOf(id) ?? -1;
    if (leaving && at >= 0) leaving.splice(at, 1);
    if (parent !== null) (c.panes[parent] ??= []).push(id);
  });
  flush();
};

beforeEach(() => {
  taken();
  drained();
});

it("plans each landing in the compute and applies it in the arm", async () => {
  const drop = useDockReparent();
  flush();
  taken();
  drained();

  // ROUND 1 — a split leaves tile A for tile B. A's strip is pointing at it.
  drop(S1, B);
  flush();
  await Promise.resolve();
  expect(
    // Minus the census probes a compute may make while it waits for the edge:
    // what must not have happened yet is the FOLLOW-UP.
    taken().filter(
      (call) =>
        !call.startsWith("parentEdge") && !call.startsWith("getSplitPaneIds"),
    ),
    "the drop alone plans no follow-up",
  ).toEqual([]);
  expect(drained(), "the drop").toEqual([]);

  land(S1, B);
  expect(taken(), "round 1: the landing").toEqual([
    "parentEdge@in-compute",
    "getMetadata@in-compute",
    "planFocusTerminal@in-compute",
    "getSplitPaneIds@in-compute",
    "paneChrome@in-compute",
    "setActiveSubTab@no-owner",
    "focus-write@no-owner",
  ]);
  expect(chrome[A]?.activeSubTab, "round 1: the strip is repaired").toBe(S2);
  expect(focused, "round 1: focus follows the drop").toEqual([S1]);
  expect(drained(), "round 1").toEqual([]);

  // ROUND 2 — the same shape again, with the strip now pointing at S2.
  drop(S2, B);
  flush();
  await Promise.resolve();
  taken();
  land(S2, B);
  expect(taken(), "round 2: the landing").toEqual([
    "parentEdge@in-compute",
    "getMetadata@in-compute",
    "planFocusTerminal@in-compute",
    "getSplitPaneIds@in-compute",
    "paneChrome@in-compute",
    "setActiveSubTab@no-owner",
    "focus-write@no-owner",
  ]);
  expect(chrome[A]?.activeSubTab, "round 2: the strip is repaired").toBe(KEPT);
  expect(focused, "round 2: focus follows the drop").toEqual([S1, S2]);
  expect(drained(), "round 2").toEqual([]);

  // ROUND 3 — a row that WAS a tile becomes a split: its own panel chrome is
  // stale, so it is dropped. No strip to repair, so no planner read.
  drop(T3, A);
  flush();
  await Promise.resolve();
  taken();
  land(T3, A);
  expect(taken(), "round 3: the landing").toEqual([
    "parentEdge@in-compute",
    "getMetadata@in-compute",
    "planFocusTerminal@in-compute",
    "removePanel@no-owner",
    "focus-write@no-owner",
  ]);
  expect(removed, "round 3: the departed tile's chrome").toEqual([T3]);
  expect(focused, "round 3: focus follows the drop").toEqual([S1, S2, T3]);
  expect(drained(), "round 3").toEqual([]);
});

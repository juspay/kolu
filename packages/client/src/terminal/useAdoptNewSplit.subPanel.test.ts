/** THE SPLIT-ARRIVAL ADOPTION OVER THE REAL SUB-PANEL, COUNTING THE READER.
 *
 *  The other adoption suite drives the hook through spy ports, and a spy is
 *  exactly what hides this: the adoption's writes ARE the subject here. The
 *  tile's `activeSubTab` and its `collapsed` were written from the arrival
 *  mirror's APPLY ARM, whose compute had just folded the terminal census — so
 *  a reader that folds that same census with a tile's panel state (the WebGL
 *  tile budget, `useTerminalStore.ts`, through `tileWebglCost`) ran TWICE for
 *  one arrival, the first time against the panel state the arrival had not
 *  reached yet. The tab is a derivation now (`useSubPanel`'s chrome store over
 *  the census) and the tile's saved split is persisted with no optimistic
 *  entry, so this file counts the reader's runs — one per arrival — and takes
 *  the whole drain, `info` included. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect } from "effect";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import {
  createEffect,
  createMemo,
  createRoot,
  createStore,
  flush,
} from "solid-js";
import { expect, it, vi } from "vitest";
import type { HostViewState } from "../hostScope/createViewState";

/** The host scope the real `useSubPanel` reads through: this file's own view
 *  state, and this file's own census — the list the pane chrome is kept in
 *  step with, and the records a saved split is read off. The real
 *  `activeScope` is an accessor over a reactive map, so it registers its
 *  reads whatever it answers; this one is always present for the same reason,
 *  since a double that appears only later would hide the derivation's first
 *  run. */
const h = vi.hoisted(() => ({
  view: undefined as HostViewState | undefined,
  /** The pane the right panel treats as focused — the tile, until a seeded
   *  split is inspected. */
  focused: null as string | null,
  keys: (() => []) as () => TerminalId[],
  record: ((_id: string) => undefined) as (
    id: string,
  ) => { parentId: TerminalId | null; subPanel?: unknown } | undefined,
  /** The server's `chrome.setSubPanel`, as this fixture's daemon takes it. */
  saveSubPanel: ((_id: string, _state: unknown) => {}) as (
    id: string,
    state: { collapsed: boolean; panelSize: number },
  ) => void,
}));

vi.mock("../hostScope/hostScopes", () => ({
  activeScope: () => ({
    view: h.view,
    wire: {
      terminalKeys: () => h.keys(),
      terminals: { byKey: (id: string) => () => h.record(id) },
    },
  }),
}));

vi.mock("../wire", () => ({
  padiRpcOf: () => ({
    chrome: {
      setActive: () => Effect.void,
      setRightPanel: () => Effect.void,
    },
  }),
  activePadiRpc: {
    chrome: {
      // THE ROUND TRIP, as the daemon makes it: the call lands on the record,
      // and the record is what the tile reads back.
      setSubPanel: (arg: {
        id: string;
        collapsed: boolean;
        panelSize: number;
      }) =>
        Effect.sync(() =>
          h.saveSubPanel(arg.id, {
            collapsed: arg.collapsed,
            panelSize: arg.panelSize,
          }),
        ),
      setRightPanel: () => Effect.void,
    },
  },
  activeHost: () => "local",
  preferences: () => ({
    newTerminalCollapsed: false,
    rightPanel: { size: 0.25, codeTabTreeSize: 0.35 },
  }),
  updatePreferences: () => {},
}));

// The right panel resolves "which pane am I talking about" through the
// terminal store; this file's census is the store it reads.
vi.mock("./useTerminalStore", () => ({
  useTerminalStore: () => ({
    activeId: () => h.focused,
    focusedTerminalId: () => h.focused,
    getMetadata: () => undefined,
  }),
}));

vi.mock("../tile/useTileStore", () => ({
  useTileStore: () => ({ tileCount: () => 1 }),
}));

vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));

import { createViewState } from "../hostScope/createViewState";
import { useRightPanel } from "../right-panel/useRightPanel";
import { useAdoptNewSplit } from "./useAdoptNewSplit";
import { useSubPanel } from "./useSubPanel";
import {
  admitWebglTiles,
  tileWebglCost,
  WEBGL_CONTEXT_CAP,
} from "./webglBudget";

const T = (s: string) => s as TerminalId;
const P = T("p0000000-0000-4000-8000-000000000001");
const SUBS = [
  T("s1000000-0000-4000-8000-000000000002"),
  T("s2000000-0000-4000-8000-000000000003"),
  T("s3000000-0000-4000-8000-000000000004"),
];

interface Row {
  id: TerminalId;
  parentId: TerminalId | null;
  subPanel?: { collapsed: boolean; panelSize: number };
}

/** Let the `setSubPanel` call's continuation run, then settle the graph. */
const settled = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  flush();
};

it("adopts three arriving splits with one reader run each", async () => {
  localStorage.clear();
  // THE ROOT, under the product's own store name: the surface subscription's
  // store (`surface/src/solid/createSubscription.ts`), whose records carry
  // `parentId` — what a `lifecycle.create({child-of})` from anywhere lands on.
  const [census, setCensus] = createStore<{ rows: Row[] }>(
    { rows: [{ id: P, parentId: null }] },
    { name: "createSubscription.store" },
  );
  const rowOf = (id: string): Row | undefined =>
    census.rows.find((r) => r.id === id);
  const parentOf = (id: TerminalId): TerminalId | null | undefined =>
    rowOf(id)?.parentId;
  const ids = (): TerminalId[] => census.rows.map((r) => r.id);

  h.keys = ids;
  h.record = rowOf;
  h.saveSubPanel = (id, state) => {
    // A ROUND TRIP, so the record moves on its own turn rather than inside
    // the caller's frame — a server that answered synchronously would make
    // this fixture, not the code, the thing being judged. Leaf by leaf, as
    // the collection merges a frame into the record standing at a key.
    queueMicrotask(() =>
      setCensus((draft) => {
        const row = draft.rows.find((r) => r.id === id);
        if (!row) return;
        if (row.subPanel === undefined) row.subPanel = { ...state };
        else {
          row.subPanel.collapsed = state.collapsed;
          row.subPanel.panelSize = state.panelSize;
        }
      }),
    );
  };
  const subPanel = useSubPanel();
  const rightPanel = useRightPanel();
  h.focused = P;
  /** Every budget this test's reader was handed, in order. */
  const budgets: string[][] = [];
  const dispose = createRoot((dispose) => {
    const view = createViewState(
      LOCAL_HOST,
      (id) => {
        const parent = parentOf(id);
        return parent === undefined
          ? { kind: "missing" }
          : parent === null
            ? { kind: "top-level" }
            : { kind: "split", parentId: parent };
      },
      () => null,
      () => ids().filter((id) => parentOf(id) === null),
      ids,
      () => true,
    );
    h.view = view;

    // THE VICTIM, as `useTerminalStore` builds it: the top-level census
    // (`parentId`) folded with each tile's panel state — `collapsed` and
    // `activeSubTab`, both of which an arrival moves — through the product's
    // own cost model. Its RUNS are what this file counts, not the frames its
    // answer happened to change: a reader that recomputes twice for one
    // arrival has already seen the inconsistent pair, whether or not the
    // budget came out the same.
    const webglTileBudget = createMemo(
      () => {
        const tiles = ids().filter((id) => parentOf(id) === null);
        const admitted = admitWebglTiles(
          tiles,
          (id) =>
            tileWebglCost({
              collapsed: subPanel.savedSplit(id).collapsed,
              activeSubTab: subPanel.paneChrome(id).activeSubTab,
            }),
          WEBGL_CONTEXT_CAP,
        );
        budgets.push([...admitted]);
        return admitted;
      },
      {
        name: "webglTileBudget",
        equals: (a, b) =>
          a.length === b.length && a.every((id) => b.includes(id)),
      },
    );
    createEffect(
      () => webglTileBudget(),
      () => {},
      { name: "inBudget" },
    );

    useAdoptNewSplit({
      rawList: ids,
      parentOf,
      activeHostKey: () => "local",
      restorePhase: () => "seeded",
      ports: {
        // THE REAL WRITERS: the panel's own verb and the right panel's own
        // seed, not spies.
        planExpandPanel: subPanel.planExpandPanel,
        seedSplitTab: rightPanel.planSeedSplitTab,
      },
    });
    return dispose;
  });
  // The tile is on the Inspector — the tab every arrival must inherit, so a
  // split created elsewhere does not flip the panel when you click into it.
  rightPanel.showInspector();
  flush();
  expect(budgets.at(-1)).toEqual([P]);
  // Everything up to the first arrival is this fixture's setup, not its
  // subject.
  expect(
    takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`),
  ).toEqual([]);

  for (const sub of SUBS) {
    // The user shuts the split panel — the tab strip's own shut button, a
    // gesture, so it shows at once and is saved — giving the next arrival a
    // panel to open, exactly as the first one had.
    subPanel.collapsePanelChrome(P);
    await settled();
    expect(subPanel.savedSplit(P).collapsed).toBe(true);
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    const runsBefore = budgets.length;

    // THE ARRIVAL: one write of the census, from `kolu create --parent`,
    // another client or MCP `lifecycle_create {child-of}`.
    setCensus((draft) => {
      draft.rows.push({ id: sub, parentId: P });
    });
    flush();

    // ONE READER RUN FOR THE ARRIVAL — the tile's tab is derived from the
    // census, so the budget never saw the new pane beside the old strip.
    expect(budgets.length - runsBefore).toBe(1);
    expect(subPanel.paneChrome(P).activeSubTab).toBe(SUBS[0]);
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here,
    // and `info` is a grade, not an exemption.
    expect(takeSolidDiagnostics()).toEqual([]);

    // The tile's panel re-opens off the record the arrival's own write
    // produced — the server's news answered by the server's record.
    await settled();
    expect(subPanel.savedSplit(P).collapsed).toBe(false);
    expect(takeSolidDiagnostics()).toEqual([]);
    // The newcomer carries the tile's panel tab.
    h.focused = sub;
    expect(rightPanel.activeTab().kind).toBe("inspector");
    h.focused = P;
  }

  // The tile holds its WebGL context throughout: an expanded tile with an
  // active split is one admitted tile, never a frame of neither.
  expect(budgets.at(-1)).toEqual([P]);

  h.view = undefined;
  h.focused = null;
  subPanel.removePanel(P);
  for (const sub of SUBS) rightPanel.removePanel(sub);
  rightPanel.removePanel(P);
  dispose();
});

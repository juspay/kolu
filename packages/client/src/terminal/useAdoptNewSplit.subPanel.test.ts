/** THE SPLIT ARRIVAL OVER THE REAL SUB-PANEL, COUNTING THE READER.
 *
 *  The other adoption suite drives the hook through spy ports, and a spy is
 *  exactly what hides this: the arrival's EFFECT on the tile is the subject
 *  here. Two facts move when a split lands — which pane the tile shows, and
 *  whether its panel is open at all — and both are read by the same readers
 *  that fold the terminal census (the WebGL tile budget,
 *  `useTerminalStore.ts`, through `tileWebglCost`). Written from an effect's
 *  apply arm, as they were, such a reader ran TWICE for one arrival, the
 *  first time against a tile that had a new pane and nowhere to put it.
 *
 *  Both are derivations over the census now (`useSubPanel`'s chrome store,
 *  `splitPanelState`'s entries), so this file asserts the thing that follows
 *  from that and from nothing else: the pane SHOWS IN THE FLUSH THE CENSUS
 *  MOVED — before the server has answered, and whether or not it ever does —
 *  with one reader run and the whole drain taken, `info` included. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Deferred, Effect } from "effect";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createStore,
  flush,
} from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { HydrationPhase } from "../hostScope/createSessionRestore";
import type { HostViewState } from "../hostScope/createViewState";

/** The host scope the real `useSubPanel` and `splitPanelState` read through:
 *  this file's own view state, this file's own census — the list both
 *  derivations are kept in step with — and this file's restore latch, which
 *  is what says an arriving split is news rather than a session coming back.
 *  The real `activeScope` is an accessor over a reactive map, so it registers
 *  its reads whatever it answers; this one is always present for the same
 *  reason, since a double that appears only later would hide a derivation's
 *  first run. */
const h = vi.hoisted(() => ({
  view: undefined as HostViewState | undefined,
  /** The pane the right panel treats as focused — the tile, until a seeded
   *  split is inspected. */
  focused: null as string | null,
  phase: "seeded" as HydrationPhase,
  keys: (() => []) as () => TerminalId[],
  record: ((_id: string) => undefined) as (
    id: string,
  ) => { parentId: TerminalId | null; subPanel?: unknown } | undefined,
  /** The server's `chrome.setSubPanel`, as this fixture's daemon takes it:
   *  one Effect per call, so a test can answer it late, or refuse it. */
  setSubPanel: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("../hostScope/hostScopes", () => ({
  activeScope: () => ({
    view: h.view,
    restore: {
      get phase() {
        return h.phase;
      },
    },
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
      setSubPanel: (arg: {
        id: string;
        collapsed: boolean;
        panelSize: number;
      }) => Effect.suspend(() => h.setSubPanel(arg)),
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

vi.mock("solid-sonner", () => ({ toast: { error: h.toastError } }));

import { createViewState } from "../hostScope/createViewState";
import { useRightPanel } from "../right-panel/useRightPanel";
import { useAdoptNewSplit } from "./useAdoptNewSplit";
import { useSubPanel } from "./useSubPanel";
import {
  admitWebglTiles,
  tileWebglCost,
  WEBGL_CONTEXT_CAP,
} from "./webglBudget";

/** Ids are MINTED FRESH PER TEST. The panel stores are shared roots for the
 *  whole module — as they are for the whole app — and the arrival rule's
 *  memory is keyed by id, so a reused id would carry the previous test's
 *  census into this one, which no session does. */
let minted = 0;
const freshId = (): TerminalId =>
  `${(++minted)
    .toString()
    .padStart(8, "0")}-0000-4000-8000-000000000000` as TerminalId;

interface Row {
  id: TerminalId;
  parentId: TerminalId | null;
  subPanel?: { collapsed: boolean; panelSize: number };
}

const OPEN = { collapsed: false, panelSize: 0.3 } as const;
const SHUT = { collapsed: true, panelSize: 0.3 } as const;

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

/** Let a `setSubPanel` call's continuation run, then settle the graph. */
const settled = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  flush();
};

/** One `setSubPanel` as the fixture's server received it. */
interface AskedWrite {
  id: string;
  collapsed: boolean;
  panelSize: number;
}

let teardown: (() => void) | undefined;

afterEach(() => {
  teardown?.();
  teardown = undefined;
  h.view = undefined;
  h.focused = null;
  h.phase = "seeded";
  h.toastError.mockClear();
});

/** THE COLLECTION, ONE PER FILE, under the product's own store name: the
 *  surface subscription's store (`surface/src/solid/createSubscription.ts`),
 *  whose records carry `parentId` — what a `lifecycle.create({child-of})`
 *  from anywhere lands on. ONE, because the panel stores are shared roots
 *  whose memos subscribe to whatever collection they first read, exactly as
 *  a host's retained wire is one collection for the session.  */
const { census, setCensus } = createRoot(() => {
  const [store, set] = createStore<{ rows: Row[] }>(
    { rows: [] },
    { name: "createSubscription.store" },
  );
  return { census: store, setCensus: set };
});

const rowOf = (id: string): Row | undefined =>
  census.rows.find((r) => r.id === id);
const parentOf = (id: TerminalId): TerminalId | null | undefined =>
  rowOf(id)?.parentId;
const ids = (): TerminalId[] => census.rows.map((r) => r.id);
/** KEYS LISTED AHEAD OF THEIR RECORDS — the host's key stream answers a new
 *  key before the per-key stream that carries its record has opened, so
 *  there is always a frame where the key is listed and its record is not. */
const [listedOnly, setListedOnly] = createRoot(() =>
  createSignal<TerminalId[]>([]),
);
h.keys = () => [...ids(), ...listedOnly()];
h.record = rowOf;

/** Deliver a census frame the way the collection merges one: rows that left
 *  are dropped, rows that arrived are added, and a row that stayed is merged
 *  LEAF BY LEAF — a spread-copy would wake every reader of that record for
 *  the one leaf that moved, which is the fixture deciding the result rather
 *  than the code. A row given no `subPanel` leaves the record's own alone
 *  (the server owns it). */
const pushRows = (rows: Row[]): void => {
  setCensus((draft) => {
    for (let at = draft.rows.length - 1; at >= 0; at--) {
      const held = draft.rows[at];
      if (held && !rows.some((row) => row.id === held.id))
        draft.rows.splice(at, 1);
    }
    for (const row of rows) {
      const held = draft.rows.find((one) => one.id === row.id);
      if (held === undefined) {
        draft.rows.push({
          ...row,
          ...(row.subPanel ? { subPanel: { ...row.subPanel } } : {}),
        });
        continue;
      }
      if (held.parentId !== row.parentId) held.parentId = row.parentId;
      if (row.subPanel === undefined) continue;
      if (held.subPanel === undefined) held.subPanel = { ...row.subPanel };
      else {
        if (held.subPanel.collapsed !== row.subPanel.collapsed)
          held.subPanel.collapsed = row.subPanel.collapsed;
        if (held.subPanel.panelSize !== row.subPanel.panelSize)
          held.subPanel.panelSize = row.subPanel.panelSize;
      }
    }
  });
};

/** Stand up this test's rows, the real panel stores, the adoption hook and
 *  the readers that fold them — the production composition, minus the
 *  canvas. `watch` is every id this test will name, which the standing
 *  reader below keeps pulled. */
function mount(initial: Row[], watch: readonly TerminalId[]) {
  localStorage.clear();
  const writes: AskedWrite[] = [];

  pushRows(initial);
  flush();
  h.setSubPanel.mockImplementation((arg: AskedWrite) =>
    Effect.sync(() => {
      writes.push({ ...arg });
      // A ROUND TRIP, so the record moves on its own turn rather than inside
      // the caller's frame — a server that answered synchronously would make
      // this fixture, not the code, the thing being judged. Leaf by leaf, as
      // the collection merges a frame into the record standing at a key.
      queueMicrotask(() =>
        setCensus((draft) => {
          const row = draft.rows.find((r) => r.id === arg.id);
          if (!row) return;
          const next = { collapsed: arg.collapsed, panelSize: arg.panelSize };
          if (row.subPanel === undefined) row.subPanel = next;
          else {
            row.subPanel.collapsed = next.collapsed;
            row.subPanel.panelSize = next.panelSize;
          }
        }),
      );
    }),
  );

  const subPanel = useSubPanel();
  const rightPanel = useRightPanel();
  const budgets: string[][] = [];
  const dispose = createRoot((disposeRoot) => {
    const view = createViewState(
      LOCAL_HOST,
      {
        placementOf: (id) => {
          const parent = parentOf(id);
          return parent === undefined
            ? { kind: "missing" }
            : parent === null
              ? { kind: "top-level" }
              : { kind: "split", parentId: parent };
        },
        tileIds: () => ids().filter((id) => parentOf(id) === null),
        terminalKeys: ids,
        listIsCensus: () => true,
      },
      () => null,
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
    // A STANDING READER of every id this test names. The split entries are a
    // DERIVED store, so they are computed when somebody reads them — in the
    // app, always, because a tile on screen reads its own split. The budget
    // above stops asking once its tile list is empty, which is exactly the
    // teardown frame where this file needs the derivation to see the
    // departure.
    createEffect(
      () => watch.map((id) => subPanel.savedSplit(id).collapsed),
      () => {},
      { name: "standingSplitReader" },
    );

    useAdoptNewSplit({
      rawList: ids,
      parentOf,
      activeHostKey: () => "local",
      restorePhase: () => h.phase,
      ports: {
        // THE REAL WRITER: the right panel's own seed, not a spy.
        seedSplitTab: rightPanel.planSeedSplitTab,
      },
    });
    return disposeRoot;
  });

  teardown = () => {
    // The panel stores are shared roots for the whole module, so a test's
    // chrome and its in-flight entry would be the next test's starting state.
    // Both end the way production ends them: the terminals leave the census.
    const gone = ids();
    setCensus((draft) => {
      draft.rows.splice(0, draft.rows.length);
    });
    flush();
    // The split entries are a DERIVED store — lazy, like every derivation,
    // so with the budget memo answering an empty tile list nobody is left to
    // pull it. Read it once, which is what prunes the departed ids out of
    // the memory the next test starts from.
    for (const id of gone) subPanel.savedSplit(id);
    flush();
    for (const id of gone) {
      subPanel.removePanel(id);
      rightPanel.removePanel(id);
    }
    flush();
    dispose();
  };

  return {
    push: pushRows,
    budgets,
    subPanel,
    rightPanel,
    writes,
  };
}

it("shows an arriving split's pane in the census's own flush, three times over", async () => {
  const tile = freshId();
  const subs = [freshId(), freshId(), freshId()];
  const t = mount(
    [{ id: tile, parentId: null, subPanel: { ...OPEN } }],
    [tile, ...subs],
  );
  flush();
  // The tile is on the Inspector — the tab every arrival must inherit, so a
  // split created elsewhere does not flip the panel when you click into it.
  h.focused = tile;
  t.rightPanel.showInspector();
  flush();
  expect(t.budgets.at(-1)).toEqual([tile]);
  // Everything up to the first arrival is this fixture's setup, not its
  // subject.
  expect(diagnostics()).toEqual([]);

  // The tile's record is the SERVER's from here: every frame below carries
  // the census only, so a gesture's echo is not overwritten by the fixture.
  const arrived: Row[] = [{ id: tile, parentId: null }];
  for (const sub of subs) {
    // The user shuts the split panel — the tab strip's own shut button, a
    // gesture, so it shows at once and is saved — giving the next arrival a
    // panel to open, exactly as the first one had.
    t.subPanel.collapsePanelChrome(tile);
    await settled();
    expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
    expect(diagnostics()).toEqual([]);
    const runsBefore = t.budgets.length;
    const writesBefore = t.writes.length;

    // THE ARRIVAL: one write of the census, from `kolu create --parent`,
    // another client or MCP `lifecycle_create {child-of}`.
    arrived.push({ id: sub, parentId: tile });
    t.push(arrived);
    flush();

    // THE PANE IS SHOWN NOW — not one flush later, and not when the server
    // gets around to echoing the record. The tile's panel is open and the
    // newcomer is the pane it shows.
    expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
    expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(subs[0]);
    // ONE READER RUN FOR THE ARRIVAL — both facts moved in the same flush as
    // the census, so the budget never saw the pane beside the shut panel.
    expect(t.budgets.length - runsBefore).toBe(1);
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here,
    // and `info` is a grade, not an exemption.
    expect(diagnostics()).toEqual([]);

    // …and the open is OWED to the server, by the same decision that showed
    // it: one write, with the value the tile is already showing.
    await settled();
    expect(t.writes.slice(writesBefore)).toEqual([
      { id: tile, collapsed: false, panelSize: 0.3 },
    ]);
    expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
    expect(diagnostics()).toEqual([]);
    // The newcomer carries the tile's panel tab.
    h.focused = sub;
    expect(t.rightPanel.activeTab().kind).toBe("inspector");
    h.focused = tile;
  }

  // The tile holds its WebGL context throughout: an expanded tile with an
  // active split is one admitted tile, never a frame of neither.
  expect(t.budgets.at(-1)).toEqual([tile]);
});

it("shows the pane even when the write FAILS, and puts the tile back when it does", async () => {
  const tile = freshId();
  const sub = freshId();
  const t = mount(
    [{ id: tile, parentId: null, subPanel: { ...SHUT } }],
    [tile, sub],
  );
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(diagnostics()).toEqual([]);
  // The server takes the write but does not answer it yet — a refusal that
  // arrived inside the caller's own frame would make this fixture, not the
  // code, the thing being judged.
  const parked: Deferred.Deferred<void, Error>[] = [];
  h.setSubPanel.mockImplementation(() => {
    const gate = Deferred.makeUnsafe<void, Error>();
    parked.push(gate);
    return Deferred.await(gate);
  });
  const runsBefore = t.budgets.length;

  t.push([
    { id: tile, parentId: null },
    { id: sub, parentId: tile },
  ]);
  flush();

  // Shown at once, with nothing owed yet answered — the whole point of a
  // value in front of the record.
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  expect(t.budgets.length - runsBefore).toBe(1);
  expect(diagnostics()).toEqual([]);

  // …and then the server refuses it.
  const refused = parked.shift();
  if (!refused) throw new Error("no parked write");
  await Effect.runPromise(Deferred.fail(refused, new Error("refused")));
  await settled();
  // Nothing was saved, so nothing may be shown as saved: the tile goes back
  // to the record it has, rather than sitting on an open the server never
  // took — and the refusal is reported, because the health pip only speaks
  // for the transport.
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(h.toastError).toHaveBeenCalledOnce();
  expect(diagnostics()).toEqual([]);
});

it("shows the pane with a gesture of the user's still in flight", async () => {
  const tile = freshId();
  const sub = freshId();
  const t = mount(
    [{ id: tile, parentId: null, subPanel: { ...OPEN } }],
    [tile, sub],
  );
  flush();
  expect(diagnostics()).toEqual([]);

  // The server stops answering: the gesture below stays outstanding across
  // the arrival, which is the case no test had.
  const parked: Deferred.Deferred<void, Error>[] = [];
  const asked: AskedWrite[] = [];
  h.setSubPanel.mockImplementation((arg: AskedWrite) => {
    asked.push({ ...arg });
    const gate = Deferred.makeUnsafe<void, Error>();
    parked.push(gate);
    return Deferred.await(gate);
  });

  t.subPanel.collapsePanelChrome(tile);
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(parked).toHaveLength(1);
  const runsBefore = t.budgets.length;

  t.push([
    { id: tile, parentId: null },
    { id: sub, parentId: tile },
  ]);
  flush();

  // The arrival replaces what the gesture claimed, in that flush, with one
  // reader run — a tile cannot be shut and showing a pane at the same time.
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  expect(t.budgets.length - runsBefore).toBe(1);
  expect(diagnostics()).toEqual([]);
  expect(asked).toEqual([
    { id: tile, collapsed: true, panelSize: 0.3 },
    { id: tile, collapsed: false, panelSize: 0.3 },
  ]);

  // The GESTURE's write answers first — it was sent first — and its answer
  // must not retire the open that superseded it: one write of ours is still
  // outstanding, so an older echo is not the record moving on.
  const first = parked.shift();
  if (!first) throw new Error("no parked write");
  await Effect.runPromise(Deferred.succeed(first, undefined));
  await settled();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  expect(diagnostics()).toEqual([]);

  // The arrival's own write answers, and the record catches up: the entry
  // ends because the record now says what it claimed.
  const second = parked.shift();
  if (!second) throw new Error("no parked write");
  await Effect.runPromise(Deferred.succeed(second, undefined));
  await settled();
  t.push([
    { id: tile, parentId: null, subPanel: { ...OPEN } },
    { id: sub, parentId: tile },
  ]);
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  expect(diagnostics()).toEqual([]);
});

it("a split ALREADY THERE at the first census is not an arrival", () => {
  // A reload lands with the tile collapsed and its split present. The user
  // saved that collapse; nothing here may undo it.
  const tile = freshId();
  const sub = freshId();
  const t = mount(
    [
      { id: tile, parentId: null, subPanel: { ...SHUT } },
      { id: sub, parentId: tile },
    ],
    [tile, sub],
  );
  flush();

  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(t.writes).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

it("a tile and its SPLIT arriving together on a seeded host keep the saved collapse", async () => {
  // THE ONE FLOW THAT DIFFERS FROM BEFORE. The host is live and seeded, and a
  // tile lands with its split in the SAME census frame — a tile and a split
  // made elsewhere arriving in one breath. Neither is news this browser made,
  // and the tile's record says its panel is shut: a split is only an arrival
  // under a tile that was already on screen.
  const standing = freshId();
  const tile = freshId();
  const sub = freshId();
  const later = freshId();
  const t = mount(
    [{ id: standing, parentId: null, subPanel: { ...OPEN } }],
    [standing, tile, sub, later],
  );
  flush();
  expect(diagnostics()).toEqual([]);
  const runsBefore = t.budgets.length;

  t.push([
    { id: standing, parentId: null },
    { id: tile, parentId: null, subPanel: { ...SHUT } },
    { id: sub, parentId: tile },
  ]);
  flush();

  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  // ONE READER RUN for the frame, and nothing owed to the server: no panel
  // was opened, so there is no write to save over the collapse.
  expect(t.budgets.length - runsBefore).toBe(1);
  await settled();
  expect(t.writes).toEqual([]);
  expect(diagnostics()).toEqual([]);

  // A split appearing under that tile AFTERWARDS is a real arrival, and opens
  // it — the rule narrows what counts as news, it does not switch adoption off.
  t.push([
    { id: standing, parentId: null },
    { id: tile, parentId: null },
    { id: sub, parentId: tile },
    { id: later, parentId: tile },
  ]);
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  await settled();
  expect(t.writes).toEqual([{ id: tile, collapsed: false, panelSize: 0.3 }]);
  expect(diagnostics()).toEqual([]);
});

it("a host whose terminals went away and came back leaves a shut panel shut", async () => {
  // The same frame, reached the other way: the host's terminals drain (its
  // daemon is replaced, the machine goes away) and come back on their own ids
  // while the browser never left the host and the session stays seeded.
  const tile = freshId();
  const sub = freshId();
  const t = mount(
    [
      { id: tile, parentId: null, subPanel: { ...SHUT } },
      { id: sub, parentId: tile },
    ],
    [tile, sub],
  );
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(diagnostics()).toEqual([]);

  t.push([]);
  flush();
  t.push([
    { id: tile, parentId: null, subPanel: { ...SHUT } },
    { id: sub, parentId: tile },
  ]);
  flush();

  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  await settled();
  expect(t.writes).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

it("a HOST SWITCH does not open the switched-to host's tiles", () => {
  const tile = freshId();
  const sub = freshId();
  const other = freshId();
  const otherSub = freshId();
  const otherNew = freshId();
  const t = mount(
    [
      { id: tile, parentId: null, subPanel: { ...OPEN } },
      { id: sub, parentId: tile },
    ],
    [tile, sub, other, otherSub, otherNew],
  );
  flush();
  expect(diagnostics()).toEqual([]);

  // The census re-keys wholesale onto another host's ids, which already
  // carry a split under a collapsed tile. Tile and pane arrive together, so
  // neither is news this browser made.
  t.push([
    { id: other, parentId: null, subPanel: { ...SHUT } },
    { id: otherSub, parentId: other },
  ]);
  flush();

  expect(t.subPanel.savedSplit(other).collapsed).toBe(true);
  expect(t.writes).toEqual([]);
  expect(diagnostics()).toEqual([]);

  // A genuinely-new split on the host now showing IS adopted — the baseline
  // advanced with the switch.
  t.push([
    { id: other, parentId: null },
    { id: otherSub, parentId: other },
    { id: otherNew, parentId: other },
  ]);
  flush();
  expect(t.subPanel.savedSplit(other).collapsed).toBe(false);
  expect(diagnostics()).toEqual([]);
});

it("a split arriving before the host has SEEDED is not adopted, and a later one is", async () => {
  h.phase = "decided";
  const tile = freshId();
  const restored = freshId();
  const live = freshId();
  const t = mount(
    [{ id: tile, parentId: null, subPanel: { ...SHUT } }],
    [tile, restored, live],
  );
  flush();

  // Mid-restore the host re-spawns what it had; a pane coming back then is
  // not a split anybody just made, and opening it would overwrite the
  // collapse the record holds.
  t.push([
    { id: tile, parentId: null },
    { id: restored, parentId: tile },
  ]);
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(t.writes).toEqual([]);
  expect(diagnostics()).toEqual([]);

  // The session seeds. The phase alone adopts nothing — it is sampled, not
  // watched — and the pane already there stays baseline.
  h.phase = "seeded";
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(t.writes).toEqual([]);

  // NOW a live arrival: opened in its own flush, and owed to the server.
  t.push([
    { id: tile, parentId: null },
    { id: restored, parentId: tile },
    { id: live, parentId: tile },
  ]);
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  await settled();
  expect(t.writes).toEqual([{ id: tile, collapsed: false, panelSize: 0.3 }]);
  expect(diagnostics()).toEqual([]);
});

it("a NESTED arrival opens the root tile, not the pane it hangs under", async () => {
  const tile = freshId();
  const sub = freshId();
  const grandchild = freshId();
  const t = mount(
    [
      { id: tile, parentId: null, subPanel: { ...SHUT } },
      { id: sub, parentId: tile },
    ],
    [tile, sub, grandchild],
  );
  flush();
  expect(t.subPanel.savedSplit(tile).collapsed).toBe(true);
  expect(diagnostics()).toEqual([]);

  // An agent hangs a grandchild under the existing split.
  t.push([
    { id: tile, parentId: null },
    { id: sub, parentId: tile },
    { id: grandchild, parentId: sub },
  ]);
  flush();

  expect(t.subPanel.savedSplit(tile).collapsed).toBe(false);
  await settled();
  expect(t.writes).toEqual([{ id: tile, collapsed: false, panelSize: 0.3 }]);
  expect(diagnostics()).toEqual([]);
});

it("a tab named before its split arrives stands through the key and the record", () => {
  // THE CREATE REPLY CAN BEAT THE CENSUS. The creator names the new split as
  // the tile's tab when the reply lands; the census then lists its key, and
  // only after that its record. A tab that was never a pane of this tile has
  // not left it: the strip must keep it, and the focus with it, until the
  // split arrives — reset to the first split, the new one held the focus
  // while hidden and nothing on screen took it.
  const tile = freshId();
  const first = freshId();
  const second = freshId();
  const t = mount(
    [
      { id: tile, parentId: null, subPanel: { ...OPEN } },
      { id: first, parentId: tile },
    ],
    [tile, first, second],
  );
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(first);

  t.subPanel.focusSubTab(tile, second);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab, "the reply").toBe(second);
  expect(h.view?.focusedTerminalId(), "the reply").toBe(second);

  setListedOnly([second]);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab, "key listed").toBe(second);
  expect(h.view?.focusedTerminalId(), "key listed").toBe(second);

  setListedOnly([]);
  t.push([
    { id: tile, parentId: null },
    { id: first, parentId: tile },
    { id: second, parentId: tile },
  ]);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab, "record").toBe(second);
  expect(t.subPanel.paneChrome(tile).panes).toEqual([first, second]);
  expect(h.view?.focusedTerminalId(), "record").toBe(second);
  expect(diagnostics()).toEqual([]);
});

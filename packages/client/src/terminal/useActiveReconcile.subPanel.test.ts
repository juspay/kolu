/** THE EVICTION RECONCILE OVER THE REAL SUB-PANEL, COUNTING THE READERS.
 *
 *  The other reconcile suite drives `planEviction` through spy ports, and a
 *  spy is exactly what hides this: the tab strip's repair and the focus that
 *  follows it ARE the subject here. Both used to be written from the
 *  reconcile's APPLY ARM, whose compute had just read the terminal census —
 *  so a reader folding that same census (a pane's "am I the shown split?",
 *  the right panel's subject) ran TWICE for one departure, the first time
 *  against the pane that had already gone. Both are derivations now
 *  (`useSubPanel`'s chrome store over the census, `createViewState`'s focus
 *  override), so this file asserts the count: one reader run per departure,
 *  and an empty diagnostics drain with `info` included.
 *
 *  It is also where the chrome derive's OTHER arms are pinned, over the real
 *  store rather than through the ports they used to be written from: the last
 *  pane leaving clears the tab, a re-homed tile drops its chrome, the refocus
 *  impulse is counted once per pane that left, and a BACKGROUND tile's last
 *  pane leaving moves no focus. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect } from "effect";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { HostViewState } from "../hostScope/createViewState";

/** The host scope the real `useSubPanel` reads through: this file's own view
 *  state over this file's own census, which is the list the pane chrome is
 *  kept in step with. */
const h = vi.hoisted(() => ({
  view: undefined as HostViewState | undefined,
  keys: (() => undefined) as () => string[] | undefined,
  parentOf: (() => null) as (id: string) => string | null,
}));

// The real `activeScope` is an accessor over a reactive map, so it registers
// its reads whatever it answers; this one is always present for the same
// reason — a double that appears only later would hide the derivation's
// first run.
vi.mock("../hostScope/hostScopes", () => ({
  activeScope: () => ({
    view: h.view,
    // Every census here is a live, seeded session — the state a departure
    // happens in.
    restore: { phase: "seeded" },
    wire: {
      terminalKeys: () => h.keys(),
      // The records carry the one leaf the chrome folds — no saved split, so
      // every tile reads the split default.
      terminals: {
        byKey: (id: string) => () => ({ parentId: h.parentOf(id) }),
      },
    },
  }),
}));

vi.mock("../wire", () => ({
  padiRpcOf: () => ({ chrome: { setActive: () => Effect.void } }),
  activePadiRpc: { chrome: { setSubPanel: () => Effect.void } },
}));

vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));

import { createViewState } from "../hostScope/createViewState";
import {
  createEvictionDedup,
  planEviction,
  useActiveReconcile,
} from "./useActiveReconcile";
import { useSubPanel } from "./useSubPanel";

/** Ids are MINTED FRESH PER TEST: the pane chrome is a shared root for the
 *  whole module, as it is for the whole app, and it remembers each tile's
 *  panes — so a reused id would carry the previous test's census into this
 *  one, which no session does. */
let minted = 0;
const freshId = (): TerminalId =>
  `${(++minted)
    .toString()
    .padStart(8, "0")}-0000-4000-8000-000000000000` as TerminalId;

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

/** THE CENSUS, ONE PER FILE: the key list and the parent edges this host's
 *  wire answers, both REACTIVE — a record's `parentId` is a leaf the chrome
 *  derive folds, so a re-home that moved a plain field would be a change no
 *  derivation could see. ONE, because the pane chrome is a shared root whose
 *  memos subscribe to whatever list they first read, exactly as a host's
 *  retained wire is one list for the session. */
const [ids, setIds] = createRoot(() => createSignal<TerminalId[]>([]));
const [parents, setParents] = createRoot(() =>
  createSignal<Record<string, TerminalId | null>>({}),
);
const parentOf = (id: string): TerminalId | null => parents()[id] ?? null;
h.keys = () => ids();
h.parentOf = parentOf;

/** One census frame: the terminals that left are gone from the list, and a
 *  re-home moves an edge. */
const pushCensus = (next: {
  ids: TerminalId[];
  parents?: Record<string, TerminalId | null>;
}): void => {
  const held = { ...parents(), ...(next.parents ?? {}) };
  for (const id of Object.keys(held))
    if (!next.ids.includes(id as TerminalId)) delete held[id];
  setParents(held);
  setIds([...next.ids]);
};

let teardown: (() => void) | undefined;
afterEach(() => {
  teardown?.();
  teardown = undefined;
  h.view = undefined;
});

/** The composition a departure runs through: this host's view state, the two
 *  readers that fold the census with what the departure moves, and the
 *  list-driven reconcile over the REAL sub-panel. */
function mount(initial: {
  ids: TerminalId[];
  parents: Record<string, TerminalId | null>;
}) {
  localStorage.clear();
  pushCensus(initial);
  flush();
  const subPanel = useSubPanel();
  /** Every answer each victim was handed, one entry per run. */
  const shown: (TerminalId | null)[] = [];
  const subjects: (TerminalId | null)[] = [];
  const tile = initial.ids[0] as TerminalId;
  const dispose = createRoot((disposeRoot) => {
    const view = createViewState(
      LOCAL_HOST,
      {
        placementOf: (id) =>
          parents()[id] === undefined
            ? { kind: "missing" }
            : parents()[id] === null
              ? { kind: "top-level" }
              : { kind: "split", parentId: parents()[id] as TerminalId },
        tileIds: () => ids().filter((id) => parents()[id] === null),
        terminalKeys: ids,
        listIsCensus: () => true,
      },
      () => null,
    );
    h.view = view;
    // THE VICTIM, as the tile renders it: which split is on screen is the
    // census (is this pane still a pane of the tile?) AND the tab strip's
    // choice — the pair `TerminalContent`'s `subVisible` folds and the xterm
    // refit reads.
    createEffect(
      () => {
        const live = ids();
        const active = subPanel.paneChrome(tile).activeSubTab;
        return active !== null && live.includes(active) ? active : null;
      },
      (visible) => {
        shown.push(visible);
      },
      { name: "subVisible" },
    );
    // THE SECOND VICTIM: the right panel's subject, which folds the same
    // census with the focus fact the departure moves.
    createEffect(
      () => {
        const live = ids();
        const focused = h.view?.focusedTerminalId() ?? null;
        return focused !== null && live.includes(focused) ? focused : null;
      },
      (subject) => {
        subjects.push(subject);
      },
      { name: "rightPanelSubject" },
    );
    const eviction = createEvictionDedup(
      (id, parentId, topLevelBefore, departing, removal) =>
        planEviction(
          {
            activeId: view.activeId,
            takeAutoSwitch: view.takeAutoSwitch,
            noteAutoSwitch: view.clearUnread,
            planActivate: (next) => () => {
              view.writeFocus(
                next === null ? null : { id: next, tileHint: next },
              );
            },
            planPromoteToTopLevel: () => () => {},
            rehomeUnder: () => {},
            // THE REAL WRITERS: the panel's own verbs, not spies.
            subPanel,
            removeRightPanel: () => {},
            removeSearch: () => {},
            releaseComments: () => {},
          },
          id,
          parentId,
          topLevelBefore,
          departing,
          removal,
        ),
    );
    useActiveReconcile({
      rawList: ids,
      parentOf,
      activeHostKey: () => "local",
      planEvictDeparted: eviction.planEvictDeparted,
      listIsAuthoritative: () => true,
    });
    return disposeRoot;
  });

  teardown = () => {
    // The readers go FIRST: this fixture's wind-down — every terminal
    // leaving at once, then the chrome shed — is not a frame the app ever
    // shows, and a reader still standing would judge it as one.
    dispose();
    const gone = ids();
    pushCensus({ ids: [] });
    flush();
    for (const id of gone) subPanel.removePanel(id);
    flush();
  };

  return { subPanel, shown, subjects, push: pushCensus };
}

it("hands the strip and the focus to the survivor once per departure", () => {
  const tile = freshId();
  const subs = [freshId(), freshId(), freshId(), freshId()];
  const edges: Record<string, TerminalId | null> = { [tile]: null };
  for (const sub of subs) edges[sub] = tile;
  const t = mount({ ids: [tile, ...subs], parents: edges });

  // The user is on the first split, which is the tile's shown tab — a
  // gesture, so it is written from out here where one happens.
  h.view?.writeFocus({ id: subs[0] as TerminalId, tileHint: tile });
  t.subPanel.setActiveSubTab(tile, subs[0] as TerminalId);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(subs[0]);
  // Everything up to the first departure is this fixture's setup.
  diagnostics();

  for (const at of [0, 1, 2]) {
    const leaving = subs[at] as TerminalId;
    const survivor = subs[at + 1] as TerminalId;
    const shownBefore = t.shown.length;
    const subjectsBefore = t.subjects.length;

    // The shown split's PTY exits: the list drops it, and the strip must hand
    // itself to the surviving pane.
    t.push({ ids: [tile, ...subs.slice(at + 1)] });
    flush();

    // THE STATE THE DEPARTURE LEAVES: the next pane holds the strip, it is
    // the focused terminal, and the TILE it is a split of is still the active
    // one — a repair that promoted the successor to a tile of its own would
    // move `activeId` with it.
    expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(survivor);
    expect(h.view?.focusedTerminalId()).toBe(survivor);
    expect(h.view?.activeId()).toBe(tile);
    // ONE RUN PER CHANGE, for both readers: the census and the facts derived
    // from it land in the same frame, so neither reader ever saw the
    // departed pane beside the new list.
    expect(t.shown.length - shownBefore).toBe(1);
    expect(t.subjects.length - subjectsBefore).toBe(1);
    expect(t.shown.at(-1)).toBe(survivor);
    expect(t.subjects.at(-1)).toBe(survivor);
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here.
    expect(diagnostics()).toEqual([]);
    expect(leaving).not.toBe(survivor);
  }
});

it("clears the tab when the LAST pane leaves, in the departure's own flush", () => {
  const tile = freshId();
  const sub = freshId();
  const t = mount({ ids: [tile, sub], parents: { [tile]: null, [sub]: tile } });
  h.view?.writeFocus({ id: sub, tileHint: tile });
  t.subPanel.setActiveSubTab(tile, sub);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(sub);
  diagnostics();
  const shownBefore = t.shown.length;

  t.push({ ids: [tile] });
  flush();

  // The tab may not dangle at a pane that is gone — the invariant the
  // arrival's don't-steal rule and `focusVisiblePane` both read as a plain
  // null check.
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBeNull();
  // The focus follows the tile, and the reader saw one frame: no tab, no
  // pane, together.
  expect(h.view?.focusedTerminalId()).toBe(tile);
  expect(t.shown.length - shownBefore).toBe(1);
  expect(t.shown.at(-1)).toBeNull();
  expect(diagnostics()).toEqual([]);
});

it("keeps a BACKGROUND tile's focus where it is when its last pane leaves", () => {
  const tile = freshId();
  const sub = freshId();
  const other = freshId();
  const t = mount({
    ids: [tile, sub, other],
    parents: { [tile]: null, [sub]: tile, [other]: null },
  });
  // The user is working in another tile altogether.
  h.view?.writeFocus({ id: other, tileHint: other });
  t.subPanel.setActiveSubTab(tile, sub);
  flush();
  diagnostics();
  const subjectsBefore = t.subjects.length;

  t.push({ ids: [tile, other] });
  flush();

  // The background tile's strip is repaired…
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBeNull();
  // …and nothing touched the focus: a pane leaving a tile you are not
  // looking at is not a reason to move you.
  expect(h.view?.focusedTerminalId()).toBe(other);
  // The subject reader ran ONCE — the census it folds did move — and was
  // handed the same pane both times: no frame named a different subject.
  expect(t.subjects.length - subjectsBefore).toBe(1);
  expect(t.subjects.at(-1)).toBe(other);
  expect(diagnostics()).toEqual([]);
});

it("counts ONE refocus impulse per pane that left, and none when the tile empties", () => {
  const tile = freshId();
  const subs = [freshId(), freshId(), freshId()];
  const edges: Record<string, TerminalId | null> = { [tile]: null };
  for (const sub of subs) edges[sub] = tile;
  const t = mount({ ids: [tile, ...subs], parents: edges });
  t.subPanel.setActiveSubTab(tile, subs[0] as TerminalId);
  flush();
  const before = t.subPanel.paneChrome(tile).refocusNonce;
  diagnostics();

  // Closing a tab through its own button leaves DOM focus on a button that
  // is about to be removed, so the pane that remains is asked to take it
  // back — once per departure, whichever pane owns the focus fact.
  t.push({ ids: [tile, ...subs.slice(1)] });
  flush();
  expect(t.subPanel.paneChrome(tile).refocusNonce).toBe(before + 1);

  // TWO panes leaving in ONE frame is still one impulse: the count is "a
  // pane of this tile left", not "how many".
  t.push({ ids: [tile, subs[2] as TerminalId] });
  flush();
  expect(t.subPanel.paneChrome(tile).refocusNonce).toBe(before + 2);

  // …and the tile's LAST pane leaving asks for nothing: there is no pane
  // left to take the focus back.
  t.push({ ids: [tile] });
  flush();
  expect(t.subPanel.paneChrome(tile).refocusNonce).toBe(before + 2);
  expect(diagnostics()).toEqual([]);
});

it("drops a RE-HOMED tile's chrome — a split owns no tab strip", () => {
  const tile = freshId();
  const sub = freshId();
  const other = freshId();
  const t = mount({
    ids: [tile, sub, other],
    parents: { [tile]: null, [sub]: tile, [other]: null },
  });
  t.subPanel.setActiveSubTab(tile, sub);
  flush();
  expect(t.subPanel.paneChrome(tile).activeSubTab).toBe(sub);
  diagnostics();

  // The dock drags the whole tile under the other one: it is a split now,
  // and the chrome keyed on its tile identity is stale.
  t.push({
    ids: [tile, sub, other],
    parents: { [tile]: other, [sub]: tile, [other]: null },
  });
  flush();

  expect(t.subPanel.paneChrome(tile).activeSubTab).toBeNull();
  // The tile it landed under picks the arrivals up as its own panes.
  expect(t.subPanel.paneChrome(other).activeSubTab).toBe(tile);
  expect(diagnostics()).toEqual([]);
});

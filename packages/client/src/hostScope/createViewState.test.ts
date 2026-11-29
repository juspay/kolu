/** The dock's unread marks are this browser's memory of what it announced and
 *  you have not opened — and a reload must not forget them. Each "page" below
 *  is a fresh module graph over the same `localStorage`, which is what a
 *  reload is. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect } from "effect";
import { encodeHostKey, LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionRecord } from "../attention/savedAttention";
import type { HostViewState } from "./createViewState";

// The host's active-terminal report, as the wire would carry it: every
// `chrome.setActive` this view state issues, in order. The report is DERIVED
// from the active tile, so this list is what "the host was told" means.
const reports = vi.hoisted(() => [] as string[]);
vi.mock("../wire", () => ({
  padiRpcOf: () => ({
    chrome: {
      setActive: ({ id }: { id: string }) =>
        Effect.sync(() => {
          reports.push(id);
        }),
    },
  }),
}));

// STATIC, unlike `loadPage`'s dynamic ones: a `resetModules` graph brings its
// OWN solid-js, whose diagnostics nothing is subscribed to. The derivation
// cases below are judged by `@kolu/solid-test-setup`, so they must run on the
// engine this worker installed.
import {
  createEffect,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import {
  defaultSelectionIndex,
  filterAndRankPaletteItems,
} from "../palette/rootIndex";
import type { LivePlacement } from "../terminal/focusedTerminal";
import {
  useVisitRecency,
  VISIT_MRU_CAP,
  visitedAtOf,
  type VisitRecencyApi,
} from "../terminal/visitRecency";
import { createViewState } from "./createViewState";

const A = "11111111-1111-4111-8111-111111111111" as TerminalId;
const B = "22222222-2222-4222-8222-222222222222" as TerminalId;
const C = "33333333-3333-4333-8333-333333333333" as TerminalId;
// Three warm strangers for the palette's Recent band, below.
const D = "44444444-4444-4444-8444-444444444444" as TerminalId;
const E = "55555555-5555-4555-8555-555555555555" as TerminalId;
const F = "66666666-6666-4666-8666-666666666666" as TerminalId;

/** The ordinary case: the host's list IS a census, so the derivation owns the
 *  auto-switch. The supervised-drain case below flips it. */
const AUTHORITATIVE = () => true;

/** Load the page: a fresh module graph, this host's view state in it, the
 *  host's attention record the engine raises marks on, and the visit trail
 *  that graph parsed out of `localStorage`. The dynamic imports after
 *  `resetModules` ARE the reload — static imports would share one in-memory
 *  record across every "page" (and Solid itself is part of the graph being
 *  reloaded, so its owner — and the `flush` that drains THAT graph's staged
 *  writes — must come from the same one).
 *
 *  `pick` is this page's boot pick and `tiles` its opening census; a case that
 *  is only about the unread marks passes neither. */
async function loadPage(
  opts: { pick?: TerminalId; tiles?: readonly TerminalId[] } = {},
): Promise<{
  view: HostViewState;
  marks: AttentionRecord;
  visits: VisitRecencyApi;
  setTiles: (ids: readonly TerminalId[]) => void;
  flush: () => void;
}> {
  vi.resetModules();
  const { createRoot, createSignal, flush } = await import("solid-js");
  const { createViewState } = await import("./createViewState");
  const { attentionRecordOf } = await import("../attention/savedAttention");
  const { useVisitRecency, lendDerivedLandings } = await import(
    "../terminal/visitRecency"
  );
  const [tiles, setTiles] = createSignal<readonly TerminalId[]>(
    opts.tiles ?? [],
  );
  const view = createRoot(() =>
    createViewState(
      LOCAL_HOST,
      () => ({ kind: "top-level" }),
      () => opts.pick ?? null,
      tiles,
      tiles,
      AUTHORITATIVE,
    ),
  );
  // What `hostScopes` does for a scope it builds: join this host's folded
  // landings to the one cross-host trail.
  lendDerivedLandings(view.derivedLandings);
  return {
    view,
    marks: attentionRecordOf(encodeHostKey(LOCAL_HOST)),
    visits: useVisitRecency(),
    setTiles,
    flush,
  };
}

// Load once at collection, before any test's clock starts: a worker's first
// import costs one round trip to vitest's main process per module, and while
// the suite is starting those add up to seconds. Each page then re-evaluates.
await loadPage();

describe("a host's unread marks across a reload", () => {
  beforeEach(() => localStorage.clear());

  it("a mark you had not opened is there again on the next page", async () => {
    const page = await loadPage();
    page.marks.markUnread(A);
    // A write is staged: the mark is what the dock reads on the next flush.
    page.flush();
    expect(page.view.isUnread(A)).toBe(true);
    expect((await loadPage()).view.isUnread(A)).toBe(true);
  });

  it("opening the terminal takes the mark off for good", async () => {
    const page = await loadPage();
    page.marks.markUnread(A);
    page.view.writeFocus({ id: A, tileHint: A });
    page.flush();
    expect(page.view.isUnread(A)).toBe(false);
    expect((await loadPage()).view.isUnread(A)).toBe(false);
  });

  it("closing every tile clears the marks for good", async () => {
    const page = await loadPage();
    page.marks.markUnread(A);
    page.view.reset();
    page.flush();
    expect((await loadPage()).view.isUnread(A)).toBe(false);
  });
});

/** THE VIEW-STATE DERIVATIONS are value-stable by construction: the focus fact
 *  is two ids, this host's MRU is one cross-host trail narrowed to this host's
 *  census. Both are rebuilt from upstream state that moves for unrelated
 *  reasons, so without an equality gate they republish an equal value —
 *  Solid's `UNSTABLE_MEMO_OUTPUT`, which `@kolu/solid-test-setup` fails the
 *  test on. */
describe("a host's view-state derivations", () => {
  beforeEach(() => localStorage.clear());

  it("holds the focus fact still while the same boot pick is re-derived", () => {
    // `{ equals: false }` is the census: the pick is re-derived on every move,
    // and lands on the same tile.
    const [pick, setPick] = createSignal<TerminalId | null>(A, {
      equals: false,
    });
    let seen: TerminalId | null = null;
    const held = createRoot((dispose) => {
      const view = createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        pick,
        () => [A],
        () => [A],
        AUTHORITATIVE,
      );
      createEffect(view.focusedTerminalId, (id) => {
        seen = id;
      });
      return { dispose, view };
    });
    flush();
    for (let i = 0; i < 4; i++) {
      setPick(A);
      flush();
    }
    expect(seen).toBe(A);
    expect(held.view.activeId()).toBe(A);
    held.dispose();
  });

  it("answers the census with no write to the trail — the boot pick leading it", () => {
    // A host whose durable trail is empty: every id here is one the trail has
    // never seen, so the whole answer is a fold over the census.
    const held = createRoot((dispose) => {
      const view = createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => B,
        () => [A, B, C],
        () => [A, B, C],
        AUTHORITATIVE,
      );
      return { dispose, view, visits: useVisitRecency() };
    });
    flush();
    // The boot pick is the active tile, so it leads; the rest keep the
    // server's order.
    expect(held.view.mruOrder()).toEqual([B, A, C]);
    // And nothing was written to make that true: the trail records GESTURES,
    // and this boot was not one.
    expect(held.visits.visits()).toEqual([]);
    expect(localStorage.getItem("kolu-visit-recency")).toBeNull();
    // A real activation does write, and then leads the trail itself.
    held.view.writeFocus({ id: C, tileHint: C });
    flush();
    expect(held.view.mruOrder()).toEqual([C, A, B]);
    held.dispose();
  });

  it("holds this host's MRU still while another host's trail moves", () => {
    const other = { kind: "remote", target: "box-1" } as const;
    let seen: TerminalId[] = [];
    const held = createRoot((dispose) => {
      const view = createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => null,
        () => [A],
        () => [A],
        AUTHORITATIVE,
      );
      createEffect(view.mruOrder, (ids) => {
        seen = ids;
      });
      return { dispose, visits: useVisitRecency() };
    });
    flush();
    // Four visits on ANOTHER host rewrite the one trail; this host's slice
    // comes back the same list every time.
    for (let i = 1; i <= 4; i++) {
      held.visits.noteVisit(other, A, { at: i });
      flush();
    }
    expect(seen).toEqual([A]);
    held.dispose();
  });

  it("drops a landing that re-states the pane already focused", () => {
    // The canvas's placement pass is an effect: its compute reads the census,
    // and its apply arm re-lands the active tile it just placed. A landing
    // mints a fresh `{ id, tileHint }` every time, so an ungated focus signal
    // turned that into a write RELAYED out of an effect that had just read the
    // census. `focus` carries `equals: sameFocus`, so `activeId` never re-ran
    // for it — the counter below says so with the gate and without it. What
    // bites is the activation's side effects, which the gate also drops: the
    // re-landing's `noteVisit` writes the trail from that apply arm, and
    // `mruOrder` — which read the same census — runs again for it. Solid
    // grades that `EFFECT_RELAY_TEAR`, `warn` on the third sighting, and
    // `@kolu/solid-test-setup` fails the test on it. The counter pins the
    // other half of the claim: the selection itself never moves.
    const [census, setCensus] = createSignal<TerminalId[]>([A, B], {
      equals: false,
    });
    let seen = 0;
    const held = createRoot((dispose) => {
      const view = createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => null,
        census,
        census,
        AUTHORITATIVE,
      );
      // The placement pass, in miniature: the census in the compute, the
      // landing in the apply arm.
      createEffect(census, (live) => {
        view.writeFocus({ id: live[0]!, tileHint: live[0]! });
      });
      createEffect(view.activeId, () => {
        seen++;
      });
      return { dispose, view };
    });
    // The first landing, from out here where a real gesture makes it.
    held.view.writeFocus({ id: A, tileHint: A });
    flush();
    const settled = seen;
    for (let i = 0; i < 4; i++) {
      setCensus([A, B]);
      flush();
    }
    // The pane never moved, so no reader of the selection was ever told it did.
    expect(held.view.activeId()).toBe(A);
    expect(seen).toBe(settled);
    held.dispose();
  });

  it("hands the departed tile's slot to its survivor in the same flush", () => {
    // The removal reconcile used to write this answer from its apply arm, one
    // flush after the list its compute had read — so the canvas, the dock and
    // the palette each ran against the departed tile before the repair.
    // It is a function of the census and the pre-removal order, which this
    // fact keeps as its own memory, so it arrives with the census.
    const [census, setCensus] = createSignal<TerminalId[]>([A, B, C]);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => null,
        census,
        census,
        AUTHORITATIVE,
      ),
    }));
    held.view.writeFocus({ id: B, tileHint: B });
    flush();
    expect(held.view.activeId()).toBe(B);
    // B leaves. Its slot is the middle one, so C takes it — and the MRU leads
    // with the tile that is active now, with no write to the trail.
    setCensus([A, C]);
    flush();
    expect(held.view.activeId()).toBe(C);
    expect(held.view.mruOrder()).toEqual([C, A]);
    // The activation's imperative half is taken ONCE, by the reconcile — and
    // only by the eviction of the tile whose departure produced it. An
    // eviction of some other tile is not what this answer is about.
    expect(held.view.takeAutoSwitch(A)).toBeUndefined();
    expect(held.view.takeAutoSwitch(B)).toBe(C);
    expect(held.view.takeAutoSwitch(B)).toBeUndefined();
    // The last tile leaving clears the selection rather than naming a ghost.
    setCensus([]);
    flush();
    expect(held.view.activeId()).toBeNull();
    expect(held.view.takeAutoSwitch(C)).toBeNull();
    held.dispose();
  });

  it("keeps the selection through a supervised drain the client did not order", () => {
    // A SUPERVISED RECYCLE, which is not a close: kaval publishes `restarting`
    // and the host's list drains to nothing, then restore brings the same
    // tile back. The removal reconcile already suppresses its eviction writes
    // for exactly this window (`listIsAuthoritative`); without the same gate
    // here the auto-switch arm read the drain as a departure of the focused
    // tile and clamped the written fact to an explicit `null` — which is
    // FINAL, so the restored tile never took the selection back and the tile
    // came back with no tab strip (`kaval-daemon.feature:58`).
    const records = new Set<TerminalId>([A, B]);
    const [census, setCensus] = createSignal<readonly TerminalId[]>([A]);
    const [authoritative, setAuthoritative] = createSignal(true);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        // B is a split of tile A; a drained record reads `missing`, exactly as
        // the retained collection answers mid-recycle.
        (id): LivePlacement =>
          !records.has(id)
            ? { kind: "missing" }
            : id === A
              ? { kind: "top-level" }
              : { kind: "split", parentId: A },
        () => null,
        census,
        census,
        authoritative,
      ),
    }));
    // The user is on the split.
    held.view.writeFocus({ id: B, tileHint: A });
    flush();
    expect(held.view.focusedTerminalId()).toBe(B);
    expect(held.view.activeId()).toBe(A);
    // The recycle: the standing drops first, then the list drains.
    setAuthoritative(false);
    flush();
    records.clear();
    setCensus([]);
    flush();
    // Restore spawns the tile and its split again, and the standing returns.
    records.add(A);
    records.add(B);
    setCensus([A]);
    flush();
    setAuthoritative(true);
    flush();
    expect(held.view.focusedTerminalId()).toBe(B);
    expect(held.view.activeId()).toBe(A);
    // Nothing departed, so no auto-switch was ever armed for the reconcile to
    // take — neither for the tile nor for its split.
    expect(held.view.takeAutoSwitch(A)).toBeUndefined();
    expect(held.view.takeAutoSwitch(B)).toBeUndefined();
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here, not
    // something the suite-wide judge may wave through.
    expect(takeSolidDiagnostics()).toEqual([]);
    held.dispose();
  });

  /** A HOST IN THE CREATION GAP. One tile `A` is live and selected, and a
   *  second terminal has just been created: `lifecycle.create` answered its id
   *  and the create landed the selection on it (`setActiveSilently`, which
   *  accepts an id with no record), while this host's members still carry only
   *  `A`. The authority dips and returns across that span, because the host's
   *  standing names the new terminal before its key list delivers it — and the
   *  TILE census trails both, since it drops a key whose record has not
   *  arrived (`createHostWire`'s `tileIds`).
   *
   *  The first create is driven in full so the override's compute has run once
   *  with a written focus: that run is what makes the authority fact one of its
   *  dependencies, and the gap below is the window that dependency wakes it in.
   *  Nothing departs anywhere in here. */
  function inTheCreationGap() {
    const records = new Set<TerminalId>();
    const [keys, setKeys] = createSignal<readonly TerminalId[]>([]);
    const [tiles, setTiles] = createSignal<readonly TerminalId[]>([]);
    const [authoritative, setAuthoritative] = createSignal(true);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        (id): LivePlacement =>
          records.has(id) ? { kind: "top-level" } : { kind: "missing" },
        () => null,
        tiles,
        keys,
        authoritative,
      ),
    }));
    // The FIRST create, on an empty host: the landing, then the key, then the
    // record. Nothing can depart from an empty census, which is why this one
    // survived even with the arm as it stood — the dev lane's own rule (the
    // first create after opening the app passes; every later one fails).
    held.view.writeFocus({ id: A, tileHint: A });
    setKeys([A]);
    flush();
    records.add(A);
    setTiles([A]);
    flush();
    expect(held.view.activeId()).toBe(A);
    // The SECOND create, beside it. The standing names B before the key list
    // delivers it, so the list is briefly not a census; the create's landing
    // arrives in that dip; then the key list catches up, making the list a
    // census again while the tile census still lacks B.
    setAuthoritative(false);
    flush();
    held.view.writeFocus({ id: B, tileHint: B });
    flush();
    setKeys([A, B]);
    setAuthoritative(true);
    flush();
    return {
      ...held,
      /** B's composed record lands and it becomes a tile of its own. */
      admitB: () => {
        records.add(B);
        setTiles([A, B]);
        flush();
      },
    };
  }

  it("a create's gap write is not a departure", () => {
    // Read as one, the write was clamped to `pickAutoSwitchTarget`'s answer for
    // an id the previous census never held — `null`, which is FINAL (an
    // explicit `null` is a written fact of its own). So the tile just created
    // never took the selection, and no tile carried it either: report-S's
    // Groups A, C and D are one defect, `[data-focused]` and `[data-active]`
    // both absent and "exactly one focused terminal" answering zero.
    const held = inTheCreationGap();
    expect(held.view.focusedTerminalId()).toBe(B);
    expect(held.view.activeId()).toBe(B);
    // And it still stands once the record makes B a tile of its own.
    held.admitB();
    expect(held.view.focusedTerminalId()).toBe(B);
    expect(held.view.activeId()).toBe(B);
    expect(takeSolidDiagnostics()).toEqual([]);
    held.dispose();
  });

  it("takes no auto-switch for a tile that never departed", () => {
    // The arm's other half: the activation's imperative one-shot. A gap write
    // must not arm it either — a reconcile that took `{ from: B, target: null }`
    // would land that same clamp through the eviction path, after the
    // derivation itself had been corrected.
    const held = inTheCreationGap();
    expect(held.view.takeAutoSwitch(A)).toBeUndefined();
    expect(held.view.takeAutoSwitch(B)).toBeUndefined();
    held.admitB();
    expect(held.view.takeAutoSwitch(B)).toBeUndefined();
    expect(takeSolidDiagnostics()).toEqual([]);
    held.dispose();
  });

  it("needs no kill-time write — a dead id leaves the MRU with the census", () => {
    // The kill path used to write the trail (`forgetVisit`) from the eviction
    // effect's apply arm. It is dead weight now: the MRU is READ narrowed to
    // the host's live tiles, so a killed tile leaves it on the census move
    // that killed it. What it leaves BEHIND, in storage, is pruned by the
    // next activation on this host (the case below) — no write of its own.
    const [census, setCensus] = createSignal<TerminalId[]>([A, B]);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => null,
        census,
        census,
        AUTHORITATIVE,
      ),
      visits: useVisitRecency(),
    }));
    held.view.writeFocus({ id: B, tileHint: B });
    held.view.writeFocus({ id: A, tileHint: A });
    flush();
    expect(held.view.mruOrder()).toEqual([A, B]);
    // B is killed. Nobody prunes anything.
    setCensus([A]);
    flush();
    expect(held.view.mruOrder()).toEqual([A]);
    // The stored trail still remembers B — and that is invisible, which is
    // the point: the reading is the same as if it had been pruned, and B
    // comes back ranked where it was if its id ever returns.
    expect(held.visits.mruForHost(LOCAL_HOST)).toContain(B);
    setCensus([A, B]);
    flush();
    expect(held.view.mruOrder()).toEqual([A, B]);
    held.dispose();
  });

  it("keeps a live tile's stamp and its rank through fifty kills", () => {
    // The cap is 50 slots of HISTORY. A killed terminal's entry is the most
    // recent visit, so without a prune each kill holds a slot ahead of older
    // live ones and about fifty open-visit-kill cycles — the ordinary
    // agent-terminal rhythm, and the trail is `localStorage`, so it
    // accumulates across reloads — push every long-lived tile's stamp out.
    // A tile with no stamp is one Ctrl+Tab orders by the census, the palette
    // ranks at zero, and neither the no-query Enter target nor the Recent
    // band's reserved seat will have.
    const live = new Set<TerminalId>([A, B]);
    const [census, setCensus] = createSignal<TerminalId[]>([B, A]);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        (id): LivePlacement =>
          live.has(id) ? { kind: "top-level" } : { kind: "missing" },
        () => null,
        census,
        census,
        AUTHORITATIVE,
      ),
      visits: useVisitRecency(),
    }));
    // The two long-lived tiles, visited once each and then left alone.
    held.view.writeFocus({ id: B, tileHint: B });
    held.view.writeFocus({ id: A, tileHint: A });
    flush();
    // Fifty scratch terminals: opened, visited, killed.
    for (let i = 0; i < VISIT_MRU_CAP; i++) {
      const scratch =
        `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` as TerminalId;
      live.add(scratch);
      setCensus([B, A, scratch]);
      held.view.writeFocus({ id: scratch, tileHint: scratch });
      flush();
      live.delete(scratch);
      setCensus([B, A]);
      flush();
    }
    // Both tiles still carry the stamp their one visit wrote, in the order
    // they were visited in — the basis every ranking rule reads.
    const trail = held.visits.visits();
    const local = encodeHostKey(LOCAL_HOST);
    expect(visitedAtOf(trail, local, A)).toBeGreaterThan(0);
    expect(visitedAtOf(trail, local, B)).toBeGreaterThan(0);
    expect(visitedAtOf(trail, local, A)).toBeGreaterThan(
      visitedAtOf(trail, local, B),
    );
    expect(
      held.visits.mruForHost(LOCAL_HOST).filter((id) => live.has(id)),
    ).toEqual([A, B]);
    held.dispose();
  });

  it("keeps the saved trail of a host whose records have not arrived", () => {
    // THE FIRST CROSS-HOST PALETTE JUMP. A host scope is built lazily on first
    // activation, and `selectFleetTerminal` switches and activates in one
    // click — so this activation lands a daemon round trip before the host's
    // first record, and before its key list has answered at all. Every id the
    // trail remembers for this host reads `missing` in that window, which is
    // ALSO how a killed id reads: judged by records, the one activation would
    // erase this host's whole saved history from storage.
    // The static trail store outlives one case (`localStorage` is cleared,
    // the in-memory one is not), so this host starts from nothing.
    const visits = useVisitRecency();
    visits.clearHost(LOCAL_HOST);
    flush();
    visits.noteVisit(LOCAL_HOST, A, { at: 1 });
    visits.noteVisit(LOCAL_HOST, B, { at: 2 });
    flush();
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        // No record has arrived for anything.
        () => ({ kind: "missing" }),
        () => null,
        // …so the tile census is empty, and the key list has said nothing.
        () => [],
        () => undefined,
        AUTHORITATIVE,
      ),
    }));
    held.view.writeFocus({ id: C, tileHint: C });
    flush();
    // The clicked tile is stamped, and both saved entries are still there.
    expect(visits.mruForHost(LOCAL_HOST)).toEqual([C, B, A]);
    held.dispose();
  });

  it("prunes by the key list — the one fact a kill moves", () => {
    // Once the list HAS answered, an id it does not name is gone for real:
    // that is the kill the trail's slot cap depends on. A record arriving (or
    // not) never moves this answer.
    const visits = useVisitRecency();
    visits.clearHost(LOCAL_HOST);
    flush();
    visits.noteVisit(LOCAL_HOST, A, { at: 1 });
    visits.noteVisit(LOCAL_HOST, B, { at: 2 });
    flush();
    const [keys, setKeys] = createSignal<readonly TerminalId[] | undefined>([
      A,
      B,
      C,
    ]);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        () => ({ kind: "missing" }),
        () => null,
        () => [],
        keys,
        AUTHORITATIVE,
      ),
    }));
    // A is killed: the host stops listing it.
    setKeys([B, C]);
    flush();
    held.view.writeFocus({ id: C, tileHint: C });
    flush();
    expect(visits.mruForHost(LOCAL_HOST)).toEqual([C, B]);
    held.dispose();
  });
});

/** A visit is what a tile becoming the ACTIVE tile leaves behind, and the two
 *  landings the derivation makes — the boot pick and the auto-switch — are
 *  activations like any other. Neither is WRITTEN: they are a fold over the
 *  focus fact (`derivedLandings`), merged into the one cross-host trail by
 *  `useVisitRecency` and persisted with it. In session nothing shows the
 *  difference: the derived MRU leads with the active tile whether the trail
 *  has heard of it or not. A reload is where it is the whole answer, because
 *  the trail is then the only memory this browser has of where it was. */
describe("the trail the next boot reads", () => {
  beforeEach(() => localStorage.clear());

  it("ranks a derived landing without reading a clock", async () => {
    // THE CLOCK STANDS STILL — every reading of it answers the same
    // millisecond, which is what a busy flush looks like anyway. A fold that
    // measured the time would hand two landings the same rank, and a gesture
    // after them a rank BELOW theirs; a fold that only carries order cannot.
    const now = Date.now();
    const realNow = Date.now;
    Date.now = () => now;
    try {
      const page = await loadPage({ pick: A, tiles: [A, B, C] });
      page.view.noteSeededActivation(A);
      page.flush();
      // C exits is not what moves it here: the user clicks C, then C goes and
      // the derivation hands the slot to B — two landings and one gesture,
      // all inside the frozen millisecond.
      page.view.writeFocus({ id: C, tileHint: C });
      page.flush();
      page.setTiles([A, B]);
      page.flush();
      expect(page.view.takeAutoSwitch(C)).toBe(B);
      page.view.noteAutoSwitch(B);
      page.flush();
      page.view.writeFocus({ id: A, tileHint: A });
      page.flush();

      const local = encodeHostKey(LOCAL_HOST);
      const stampOf = (id: TerminalId) =>
        visitedAtOf(page.visits.visits(), local, id);
      // The order they happened in, strictly — and C is gone from the trail
      // with its tile, pruned by the click that followed it.
      expect(stampOf(A)).toBeGreaterThan(stampOf(B));
      expect(stampOf(B)).toBeGreaterThan(0);
      expect(page.visits.mruForHost(LOCAL_HOST)).toEqual([A, B]);
    } finally {
      Date.now = realNow;
    }
  });

  it("records a landing the derivation made, without writing it", async () => {
    // A cold boot lands on A — an activation, so the fold stamps it, and the
    // trail carries it with no imperative write behind it.
    const page = await loadPage({ pick: A, tiles: [A, B, C] });
    page.view.noteSeededActivation(A);
    page.flush();
    expect(page.view.activeId()).toBe(A);
    expect(page.view.mruOrder()).toEqual([A, B, C]);
    expect(page.visits.mruForHost(LOCAL_HOST)).toEqual([A]);

    // The user clicks C: a gesture, written at its handler. One entry per
    // tile — the fold and the gesture are the same visit, said twice.
    page.view.writeFocus({ id: C, tileHint: C });
    page.flush();
    expect(page.visits.mruForHost(LOCAL_HOST)).toEqual([C, A]);

    // C exits. The derivation hands its slot to B — a tile this browser has
    // never been on — and the fold stamps that landing in the same flush.
    page.setTiles([A, B]);
    page.flush();
    expect(page.view.takeAutoSwitch(C)).toBe(B);
    page.view.noteAutoSwitch(B);
    page.flush();
    expect(page.view.activeId()).toBe(B);
    expect(page.view.mruOrder()).toEqual([B, A]);
    expect(page.visits.mruForHost(LOCAL_HOST)[0]).toBe(B);
  });

  it("ranks the tile an auto-switch handed the slot to, a reload later", async () => {
    // PAGE ONE. A cold boot lands on A; the user clicks C; C exits and the
    // derivation hands the slot to B; then the user clicks A.
    const page = await loadPage({ pick: A, tiles: [A, B, C] });
    page.view.noteSeededActivation(A);
    page.flush();
    page.view.writeFocus({ id: C, tileHint: C });
    page.flush();
    page.setTiles([A, B]);
    page.flush();
    expect(page.view.takeAutoSwitch(C)).toBe(B);
    page.view.noteAutoSwitch(B);
    page.flush();
    page.view.writeFocus({ id: A, tileHint: A });
    page.flush();

    // PAGE TWO: a reload, with A restored as the active tile. The trail came
    // back off the disk, and B — the tile the auto-switch had put you on
    // before you clicked A — is the one visit behind the live census.
    const next = await loadPage({ pick: A, tiles: [A, B] });
    const local = encodeHostKey(LOCAL_HOST);
    const stampOf = (id: TerminalId) =>
      visitedAtOf(next.visits.visits(), local, id);
    expect(stampOf(A)).toBeGreaterThan(stampOf(B));
    expect(stampOf(B)).toBeGreaterThan(0);

    // And that is what ⌘K ranks by. Three background agents have printed
    // since you left B, so all three outrank it on warmth and the band's cap
    // of three would drop it — the reserved seat is what keeps it, and the
    // highlight is what points at it. With no visit behind B both fall back
    // to warmth, and Enter lands on the chattiest stranger instead of where
    // you were.
    const printedAt = stampOf(A);
    const row = (id: TerminalId, recencyAt: number) => ({
      name: id,
      row: {
        kind: "terminal" as const,
        hostKey: local,
        terminalId: id,
        recencyAt,
        visitedAt: stampOf(id),
      },
    });
    const current = { hostKey: local, terminalId: A };
    const rows = [
      row(A, 0),
      row(D, printedAt + 3_000),
      row(E, printedAt + 2_000),
      row(F, printedAt + 1_000),
      // Silent since you left it: its only claim is your visit.
      row(B, 0),
    ];
    const shown = filterAndRankPaletteItems(rows, {
      query: "",
      atRoot: true,
      current,
    });
    expect(shown.map((item) => item.name)).toEqual([D, E, B]);
    expect(defaultSelectionIndex(shown, current, "")).toBe(2);
  });
});

/** HOW MANY TIMES A NAMED NODE HAS RUN — the engine's own `rerun` record, the
 *  census `CommandPalette.equalWrite.test.tsx` takes. Subscribed at module
 *  load, so no run is missed. */
const nodeRuns = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  nodeRuns.set(event.nodeName, (nodeRuns.get(event.nodeName) ?? 0) + 1);
});
const ranFor = (name: string): number => nodeRuns.get(name) ?? 0;
const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

/** WHAT A LANDING WRITES, AND WHEN.
 *
 *  A landing leaves two things behind besides the focus fact: the VISIT that
 *  ranks its tile in the cross-host trail, and the host's active-terminal
 *  REPORT. The trail is written where the landing is — in the same step as the
 *  focus fact — so `mruOrder`, which folds the census AND that trail, runs
 *  ONCE for one landing. Deferred to a later pass of the flush it ran twice
 *  per landing, against two different trails, which is the double run the
 *  deferral was claimed to remove.
 *
 *  The report is not written by a caller at all: it is an effect over the
 *  active tile, so every landing this host makes reports — including the two
 *  the DERIVATION makes, which no gesture is behind. */
describe("what a landing writes, and when", () => {
  beforeEach(() => {
    localStorage.clear();
    reports.length = 0;
    useVisitRecency().clearHost(LOCAL_HOST);
    flush();
    expect(findings()).toEqual([]);
  });

  it("wakes this host's MRU once per landing", () => {
    const [census] = createSignal<TerminalId[]>([A, B, C]);
    let order: TerminalId[] = [];
    const held = createRoot((dispose) => {
      const view = createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        () => null,
        census,
        census,
        AUTHORITATIVE,
      );
      // The real reader, pulling the real memo — the shape the palette's
      // bands, Ctrl+Tab and the WebGL budget all read this host's MRU in.
      createEffect(view.mruOrder, (ids) => {
        order = ids;
      });
      return { dispose, view };
    });
    flush();
    expect(findings()).toEqual([]);

    const perLanding: number[] = [];
    for (const id of [A, B, C]) {
      const before = ranFor("hostMruOrder");
      held.view.writeFocus({ id, tileHint: id });
      flush();
      perLanding.push(ranFor("hostMruOrder") - before);
    }
    // One run per landing: the focus fact and the visit are one step, so the
    // fold that reads both answers once.
    expect(perLanding).toEqual([1, 1, 1]);
    expect(order).toEqual([C, B, A]);
    expect(findings()).toEqual([]);
    held.dispose();
  });

  it("reports the active tile for every landing, gesture or not", () => {
    const [census, setCensus] = createSignal<TerminalId[]>([A, B, C]);
    const held = createRoot((dispose) => ({
      dispose,
      view: createViewState(
        LOCAL_HOST,
        () => ({ kind: "top-level" }),
        // This host's boot pick: a landing the derivation makes, with no
        // caller to remember to report it.
        () => A,
        census,
        census,
        AUTHORITATIVE,
      ),
    }));
    flush();
    expect(reports).toEqual([A]);

    // A gesture.
    held.view.writeFocus({ id: C, tileHint: C });
    flush();
    expect(reports).toEqual([A, C]);

    // The same pane again: the active tile did not move, so the host is not
    // told twice.
    held.view.writeFocus({ id: C, tileHint: C });
    flush();
    expect(reports).toEqual([A, C]);

    // C leaves and the derivation hands its slot on — the third landing, and
    // the second one nothing imperative made.
    setCensus([A, B]);
    flush();
    const survivor = held.view.activeId();
    expect(survivor).not.toBeNull();
    expect(reports).toEqual([A, C, survivor]);
    expect(findings()).toEqual([]);
    held.dispose();
  });
});

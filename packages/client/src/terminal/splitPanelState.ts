/** A split's SAVED state — is it collapsed, and where the divider sits.
 *
 * ONE SOURCE: the terminal's own record (`TerminalMetadata.subPanel`). This
 * module adds exactly one thing on top of it — the user's IN-FLIGHT change,
 * held until it has landed or failed — which is the same shape
 * `usePendingLayouts.ts` gives a tile's canvas geometry, for the same reason:
 * a gesture must show instantly, and the server is still the truth.
 *
 * It replaces a copy: a browser-side store that answered DEFAULTS until a
 * restore copied the record into it, which a tile then laid itself out from.
 * Reading the record directly makes that unrepresentable — there is no moment
 * at which a tile holds a different answer than the record does, because
 * there is no second place for an answer to live. The copy's other failure,
 * a MOUNT persisting the size its own programmatic transition produced, is
 * `TerminalContent`'s to prevent — only a gesture may call {@link
 * SplitPanelStore.write} — and this module makes that rule checkable by being
 * the only writer of `chrome.setSubPanel` in the client.
 *
 * **A CENSUS-CAUSED CHANGE IS DERIVED, A GESTURE IS WRITTEN.** A split that
 * ARRIVES opens the tile it landed under — the browser's half of what a
 * `kolu create --parent`, a second client or an MCP `lifecycle_create
 * {child-of}` just did. That open must show in the FLUSH THE CENSUS MOVED:
 * the tile's panes and its `collapsed` are folded by the same readers (the
 * WebGL budget, the tile's own body), so a value written one flush later
 * shows them a pane with nowhere to go, and a value that waits for the
 * server's echo shows nothing at all until the round trip — for good if the
 * write fails. So the entry for it is a function of the census, armed by the
 * derivation below in that same flush; the effect beside it does nothing but
 * send the write and take its answer. A GESTURE is the other half: it is not
 * a function of anything, so it is written imperatively into the same state,
 * which is why this is `createStore(fn, seed)` — a derived form that keeps
 * what was written into it across its own passes.
 *
 * **AN IN-FLIGHT ENTRY CANNOT OUTLIVE ITS WRITE**, and that is the whole of
 * what keeps "the record is the source" true rather than merely intended. An
 * entry that sat in front of the record until the record came to EQUAL it had
 * two ways to never leave: a write that FAILED (the tile would show a collapse
 * the server never saved, and the next reload would silently undo it), and a
 * write by SOMEONE ELSE on the same terminal — another browser, an agent
 * through MCP — whose value this tile could then never see, which is the very
 * case the record-is-the-source rule exists to allow. So an entry ends on
 * exactly three events, and {@link settleSplitPending} is the whole rule:
 *
 *  - the record came to equal it — it has landed;
 *  - our last outstanding write FAILED — there is nothing owed and nothing
 *    saved, so the record is the answer again;
 *  - the record MOVED to something else while we had nothing in flight —
 *    somebody else's value, and it wins.
 *
 * The in-flight COUNT is what keeps a drag smooth: a drag is many writes whose
 * echoes arrive behind the latest one, so while any write is outstanding an
 * older echo is not "the record moving on" and the divider does not jump back
 * to it. Once the last write resolves there are no echoes left behind it — a
 * reply travels the same socket after the record delta its write produced —
 * so the next thing the record says is either our value (landed) or theirs.
 *
 * HOST-SCOPING: the record is read off the ACTIVE host while the in-flight map
 * is host-independent (keyed by globally-unique TerminalId, like
 * `usePendingLayouts`). A host switch therefore reads `undefined` for an
 * entry's record and retires it as superseded — intended: by then the write
 * has been made, and the tile is not on screen to show anything.
 *
 * The record is read off the active host's `terminals` collection rather than
 * through `useTerminalMetadata`: the reprojection lives inside
 * `useTerminalStore`, which reads THIS module (the WebGL budget asks whether a
 * tile's split is collapsed), so taking the store as a dependency here would
 * close an import cycle. The collection is the same one the projection reads —
 * opened once per host and retained — so this is a second READ of one fact,
 * never a second copy of it.
 */

import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import { createEffect, createMemo, createStore } from "solid-js";
import { toast } from "solid-sonner";
import { createSharedRoot } from "../createSharedRoot";
import { activeScope } from "../hostScope/hostScopes";
import { runAction } from "../runAction";
import { activePadiRpc } from "../wire";
import { foldEach } from "@kolu/surface/solid";
import { containingTileOf, type ParentEdge } from "./terminalTree";

/** What a tile's record says about its split. */
export interface SplitPanelState {
  /** Is the split shut? A collapsed tile's main pane owns the whole tile. */
  readonly collapsed: boolean;
  /** The sub pane's share of the tile, as a fraction. */
  readonly panelSize: number;
}

/** The answer for a tile whose record names no split state — a terminal that
 *  never had a split, and a brand-new one. Decided HERE, once: every reader
 *  goes through {@link savedSplitOf}, so "what does an unsaid split look like"
 *  cannot be answered differently in two places. */
export const DEFAULT_SPLIT_PANEL_STATE: SplitPanelState = Object.freeze({
  collapsed: false,
  panelSize: 0.3,
});

export const sameSplitPanelState = (
  a: SplitPanelState,
  b: SplitPanelState,
): boolean => a.collapsed === b.collapsed && a.panelSize === b.panelSize;

/** The user's in-flight change to one tile's split, and how much of it is
 *  still owed to the server. */
export interface SplitPending {
  /** What the user asked for — what the tile shows until this entry ends. */
  readonly value: SplitPanelState;
  /** How many writes of ours have not answered yet. Non-zero means an older
   *  echo is still possible, so a record that disagrees is not somebody
   *  else's value — it is ours, arriving late. */
  readonly inFlight: number;
  /** What the record said when this entry was armed (and after each run of
   *  the settle rule). The rule compares against THIS, not against the
   *  entry's own value, so "the record moved" is a change rather than a
   *  mismatch — a record that has simply always disagreed is what an
   *  optimistic entry looks like, not a foreign write. */
  readonly sawRecord: SplitPanelState | undefined;
}

/** Has the record moved under this entry since it last looked? One rule, read
 *  by both consumers: the settle verdict below, and the re-stamp of
 *  `sawRecord` that keeps the watermark current. */
export function splitRecordMoved(
  pending: SplitPending,
  record: SplitPanelState | undefined,
): boolean {
  return record
    ? !pending.sawRecord || !sameSplitPanelState(record, pending.sawRecord)
    : !!pending.sawRecord;
}

/** Does this in-flight entry end here, and why — the whole rule, pure.
 *
 *  `"keep"` — still owed, nothing has moved. `"landed"` — the record is now
 *  our value. `"superseded"` — the record moved to somebody else's value with
 *  nothing of ours outstanding. (A FAILED write ends an entry too, but that is
 *  not a fact about the record, so it rides {@link SplitPanelStore.write}'s own
 *  completion rather than this reading.) */
export function settleSplitPending(
  pending: SplitPending,
  record: SplitPanelState | undefined,
): "keep" | "landed" | "superseded" {
  if (record && sameSplitPanelState(record, pending.value)) return "landed";
  if (pending.inFlight > 0) return "keep";
  return splitRecordMoved(pending, record) ? "superseded" : "keep";
}

/** The one precedence: the user's in-flight change, else the record, else the
 *  default. Pure, so the rule is unit-testable without a host or a store. */
export function savedSplitOf(
  saved: SplitPanelState | undefined,
  pending: SplitPanelState | undefined,
): SplitPanelState {
  return pending ?? saved ?? DEFAULT_SPLIT_PANEL_STATE;
}

/** The watermark {@link SplitPending.sawRecord} holds — the record's leaves
 *  COPIED out, never the record's own object. The collection MERGES a frame
 *  into the record standing at a key, so what `savedOf` hands back is the LIVE
 *  value: held as-is, "the record moved" would compare the record against
 *  itself and a foreign write could never be seen. */
function stampRecord(
  saved: SplitPanelState | undefined,
): SplitPanelState | undefined {
  return saved && { collapsed: saved.collapsed, panelSize: saved.panelSize };
}

/** One terminal's saved split and its PLACE IN THE TREE, COPIED out of its
 *  record — a row of the fold the census rule subscribes through. `saved` is
 *  absent for a record that names no split, and for a departed terminal; the
 *  edge is what says whether this row is a tile (which owns a panel) or a
 *  split that arrived on one. */
interface SplitCensusRow {
  readonly id: TerminalId;
  /** `null` for a top-level tile, the pane this one is a split of otherwise. */
  readonly parentId: TerminalId | null;
  readonly saved: SplitPanelState | undefined;
}

/** The stored twin of {@link SplitPanelState} — the same two leaves,
 *  writable. A standing entry is moved LEAF BY LEAF: the store tracks
 *  leaves, so handing it a fresh container would wake every reader of the
 *  pair for the one leaf that moved. */
interface SplitLeaves {
  collapsed: boolean;
  panelSize: number;
}

/** Move one stored pair onto `next` without replacing its container. */
function moveLeaves(held: SplitLeaves, next: SplitPanelState): void {
  if (held.collapsed !== next.collapsed) held.collapsed = next.collapsed;
  if (held.panelSize !== next.panelSize) held.panelSize = next.panelSize;
}

/** The stored twin of {@link SplitPending} — the same three facts, writable,
 *  because the derivation re-stamps the watermark and the settle count IN
 *  PLACE. Minting a fresh entry per pass would notify every reader of a
 *  tile's shown value for a census move that never touched that tile. */
interface SplitEntry {
  value: SplitLeaves;
  inFlight: number;
  sawRecord: SplitLeaves | undefined;
}

/** Re-stamp a standing entry's watermark from the record it just read —
 *  leaf by leaf when it already has one, for the same reason. */
function restamp(entry: SplitEntry, saved: SplitPanelState | undefined): void {
  if (saved === undefined) {
    if (entry.sawRecord !== undefined) entry.sawRecord = undefined;
    return;
  }
  if (entry.sawRecord === undefined) entry.sawRecord = stampRecord(saved);
  else moveLeaves(entry.sawRecord, saved);
}

/** Everything the census derivation holds. */
interface SplitPanelDerived {
  /** Every id of the last census, and whether it stood there as a TILE or as
   *  a SPLIT — the arrival rule's whole memory. An id this map does not carry
   *  is one the derivation has not seen on the host now showing, which is
   *  what makes a boot, a restore and a host switch adopt NOTHING: the tile a
   *  newcomer lands under is new to it too. */
  seen: Record<TerminalId, "tile" | "sub">;
  /** The in-flight entries — a gesture's, and the census's own. */
  pending: Record<TerminalId, SplitEntry>;
  /** The census-caused writes the derivation armed, by tile, each stamped
   *  with the pass that armed it. The effect sends the stamps it has not
   *  sent, so "this write has gone" needs no reactive fact to record it. */
  owed: Record<TerminalId, { seq: number; state: SplitPanelState }>;
}

/** Persist a split's state on the server — the ONE `chrome.setSubPanel` call
 *  site in the client, so "who writes this" has a single answer to audit.
 *  `onSettled` runs exactly once per call, with whether the server took it. */
function persistSplitPanel(
  id: TerminalId,
  state: SplitPanelState,
  onSettled: (ok: boolean) => void,
): void {
  runAction(
    "save split panel state",
    activePadiRpc.chrome.setSubPanel({ id, ...state }).pipe(
      Effect.tap(() => Effect.sync(() => onSettled(true))),
      Effect.catch((err) =>
        // The optimistic entry ENDS here: nothing was saved, so the record is
        // the answer again and the tile goes back to showing it rather than a
        // collapse (or a divider) that exists only in this browser. The health
        // pip reports only TRANSPORT health, so an application-level rejection
        // on an otherwise-live padi would go unseen — hence the toast. One
        // STABLE id dedups a downed padi onto a single toast rather than one
        // per drag step.
        Effect.sync(() => {
          onSettled(false);
          toast.error(
            `Failed to save split panel state: ${toError(err).message}`,
            { id: "sub-panel-report-failed" },
          );
        }),
      ),
    ),
  );
}

export interface SplitPanelStore {
  /** A tile's saved split state: in-flight change ⊕ record ⊕ default. */
  readonly state: (id: TerminalId) => SplitPanelState;
  /** State a NEW saved split — a user's gesture, and nothing else. Shows at
   *  once (the in-flight entry) and is persisted in the same breath. */
  readonly write: (id: TerminalId, next: SplitPanelState) => void;
  /** Reader half of {@link write}, for a caller inside a Solid effect — where
   *  a reactive read is a strict-read warning. It does the two reads the write
   *  needs (the value already shown, the record this entry is measured from)
   *  and hands back the writes; `useSubPanel`'s own `plan…` verbs are built on
   *  it. A write of the value already shown plans NOTHING. */
  readonly planWrite: (id: TerminalId, next: SplitPanelState) => () => void;
  /** Persist a split WITHOUT an optimistic entry — what a tile's LAST split
   *  departing owes the record. Nothing is shown in front of it because
   *  nothing is left to show: a tile with no panes draws no panel whatever
   *  its `collapsed` says. (The arrival, which IS visible, is the
   *  derivation's — see this file's header.) Reader half like {@link
   *  planWrite}; a write of the value already shown plans NOTHING. */
  readonly planPersist: (id: TerminalId, next: SplitPanelState) => () => void;
}

export const useSplitPanelState = createSharedRoot((): SplitPanelStore => {
  /** This terminal's record, as the active host's collection holds it.
   *  `subPanel` is an optional key on the record, and a PARKED row carries no
   *  chrome at all, so the `in` check is the narrowing rather than a cast. */
  const savedOf = (id: TerminalId): SplitPanelState | undefined => {
    const record = activeScope()?.wire.terminals?.byKey(id)?.();
    return record && "subPanel" in record ? record.subPanel : undefined;
  };

  /** `undefined` until this host's key stream has spoken — distinct from a
   *  host with no terminals, which is a real (and empty) census. The
   *  difference is the arrival rule's: an empty census rebaselines its
   *  memory, and a host that has said nothing yet must not. */
  const liveKeys = createMemo(() => activeScope()?.wire.terminalKeys());

  /** EVERY LIVE RECORD'S COMPARED LEAVES AND ITS EDGE, ONE ROW PER TERMINAL.
   *  The rule below is a writable derivation, and a writable derivation does
   *  not re-derive on its own writes: its dependencies are the ones its last
   *  run read. An entry armed by a gesture after that run would therefore
   *  watch nothing — its own record included — and never settle. So the rule
   *  must subscribe to every live record's compared leaves.
   *
   *  Doing that on the RULE's own scope costs an index leaf, the per-key
   *  lookup, the record and its nested leaves per tile — seven sources,
   *  which Solid's development build judges `WIDE_SCOPE_DEPS` past 200, about
   *  28 tiles. One row memo per terminal holds those seven; the rule reads
   *  the joined list, and looks each entry's record up in it.
   *
   *  The leaves, not the record object: the `terminals` collection is served
   *  per key and merged leaf by leaf, so a `subPanel` written elsewhere (a
   *  second browser, an agent over MCP) keeps the record's identity and
   *  notifies `subPanel.collapsed`/`.panelSize` alone. A row COPIES exactly
   *  what {@link settleSplitPending} compares, so "a record moved" wakes the
   *  rule whatever the entries were when it last looked — and the copy is the
   *  watermark {@link SplitPending.sawRecord} wants anyway. The EDGE rides
   *  the same row because the arrival rule reads the same record for it: a
   *  split that appears opens the panel of the tile it hangs under. */
  const censusRows = foldEach(
    "splitPanel.census",
    () => liveKeys() ?? [],
    (id): SplitCensusRow => {
      const record = activeScope()?.wire.terminals?.byKey(id)?.();
      return {
        id,
        parentId:
          record && "parentId" in record ? (record.parentId ?? null) : null,
        saved: stampRecord(
          record && "subPanel" in record ? record.subPanel : undefined,
        ),
      };
    },
    (a, b) =>
      a.id === b.id &&
      a.parentId === b.parentId &&
      a.saved?.collapsed === b.saved?.collapsed &&
      a.saved?.panelSize === b.saved?.panelSize,
  );

  /** THE LIVE ENTRIES, DERIVED FROM THE CENSUS — one writable derivation
   *  rather than a rule that writes the state it reads:
   *
   *   - a SPLIT ARRIVING on a collapsed tile arms that tile's open, in the
   *     census's own flush, and records the write it owes;
   *   - a record MOVING re-derives the entries, dropping the ones that landed
   *     or were superseded and re-stamping `sawRecord` on the ones that stay;
   *   - a tile LEAVING the census — departed, or re-homed into somebody's
   *     split — drops its entry there and then;
   *   - a gesture (`planWrite`) and a write answering (`settleWrite`) SET it,
   *     and what they set survives every later pass, which is what the
   *     derived store form is for.
   *
   *  A pass where nothing moved and nothing settled writes nothing, so it
   *  notifies nobody. */
  const [splits, setSplits] = createStore<SplitPanelDerived>(
    (draft) => {
      // The host-removal race, and a host that has not spoken: neither is a
      // census, so neither is an arrival and neither rebaselines anything.
      const scope = activeScope();
      if (scope === undefined) return;
      if (liveKeys() === undefined) return;
      const rows = censusRows();
      const live = new Map(rows.map((row) => [row.id, row]));

      // ── THE ARRIVALS, read BEFORE the memory advances ──────────────────
      // A split this derivation has not seen as a split, hanging under a tile
      // it HAS seen. The second half is what makes a boot, a host switch and
      // a restore's respawn baseline rather than news: each arrives as tiles
      // and panes together, and a tile met in this very pass adopts nothing.
      const opens = new Set<TerminalId>();
      // Gated on the restore seed, exactly as the tab hydration is: while a
      // host is loading, restoring or being recycled the census is being
      // re-spawned, and a pane coming back is not a split anybody just made —
      // opening it would overwrite the collapse the user saved. A scope with
      // no latch is not seeded.
      if (scope.restore?.phase === "seeded") {
        const parentOf: ParentEdge = (id) =>
          live.has(id) ? (live.get(id)?.parentId ?? null) : undefined;
        for (const row of rows) {
          if (row.parentId === null) continue;
          if (draft.seen[row.id] === "sub") continue;
          // Panel chrome keys on the ROOT tile: a nested arrival (a split of
          // a split) opens the tile, not the middle pane it hangs under.
          const tile = containingTileOf(row.parentId, parentOf);
          if (draft.seen[tile] === undefined) continue;
          opens.add(tile);
        }
      }

      // ── THE MEMORY ─────────────────────────────────────────────────────
      for (const id of Object.keys(draft.seen) as TerminalId[])
        if (!live.has(id)) delete draft.seen[id];
      for (const row of rows) {
        const kind = row.parentId === null ? "tile" : "sub";
        if (draft.seen[row.id] !== kind) draft.seen[row.id] = kind;
      }

      // ── THE SETTLE RULE, over every entry ──────────────────────────────
      for (const id of Object.keys(draft.pending) as TerminalId[]) {
        const entry = draft.pending[id];
        if (entry === undefined) continue;
        const row = live.get(id);
        // Not a tile of this census: departed, re-homed into somebody's
        // split, or another host's. There is no panel to show this entry on
        // and no record to measure it against, so it ends here.
        if (row === undefined || row.parentId !== null) {
          delete draft.pending[id];
          continue;
        }
        if (settleSplitPending(entry, row.saved) !== "keep") {
          delete draft.pending[id];
          continue;
        }
        if (splitRecordMoved(entry, row.saved)) restamp(entry, row.saved);
      }
      for (const id of Object.keys(draft.owed) as TerminalId[])
        if (!live.has(id)) delete draft.owed[id];

      // ── THE OPEN ITSELF ────────────────────────────────────────────────
      for (const tile of opens) {
        const row = live.get(tile);
        if (row === undefined) continue;
        const shown = savedSplitOf(row.saved, draft.pending[tile]?.value);
        // Already open — a manual create got here first, or it never shut.
        // Nothing to show, and nothing owed.
        if (!shown.collapsed) continue;
        const next: SplitPanelState = {
          collapsed: false,
          panelSize: shown.panelSize,
        };
        const was = draft.pending[tile];
        if (was === undefined)
          draft.pending[tile] = {
            value: { ...next },
            inFlight: 1,
            sawRecord: stampRecord(row.saved),
          };
        else {
          // A gesture of this tile's is still in flight: the arrival replaces
          // what it claims and adds itself to what is owed, exactly as a
          // second gesture would.
          moveLeaves(was.value, next);
          was.inFlight += 1;
        }
        draft.owed[tile] = {
          seq: (draft.owed[tile]?.seq ?? 0) + 1,
          state: next,
        };
      }
    },
    { seen: {}, pending: {}, owed: {} },
    { name: "splitPanel" },
  );

  /** One of our writes answered: it is no longer outstanding, and a failure
   *  with nothing left outstanding ends the entry outright — the tile goes
   *  back to the record rather than sitting on a value the server refused.
   *  Guarded on the entry still being there: a tile can depart mid-write. */
  const settleWrite = (id: TerminalId, ok: boolean): void => {
    setSplits((draft) => {
      const entry = draft.pending[id];
      if (entry === undefined) return;
      const inFlight = Math.max(0, entry.inFlight - 1);
      if (!ok && inFlight === 0) delete draft.pending[id];
      else entry.inFlight = inFlight;
    });
  };

  /** THE CENSUS'S OWN WRITES, SENT — and nothing else. WHAT TO SHOW was
   *  decided by the derivation, in the flush the census moved; this hands
   *  the same value to the server and takes its answer. Its arm writes no
   *  reactive state, so no reader that folds the census with a tile's split
   *  runs twice for one arrival.
   *
   *  `sent` is a PLAIN map owned by the arm alone: "this write has gone" is
   *  not a fact any reader folds, and recording it in the derived state would
   *  be the relay this shape exists to remove. The compute is a function of
   *  what it tracks and nothing else — it hands over WHAT IS OWED, and the arm
   *  that owns the map decides what of that is still to send. The STAMP, not
   *  the value, is the comparison — the same tile can be opened again at the
   *  value it carried before. */
  const sent = new Map<TerminalId, number>();
  createEffect(
    () =>
      (
        Object.entries(splits.owed) as [
          TerminalId,
          { seq: number; state: SplitPanelState } | undefined,
        ][]
      ).flatMap(([id, row]) =>
        row === undefined
          ? []
          : [
              {
                id,
                seq: row.seq,
                state: {
                  collapsed: row.state.collapsed,
                  panelSize: row.state.panelSize,
                },
              },
            ],
      ),
    (owed) => {
      const live = new Set(owed.map(({ id }) => id));
      for (const id of sent.keys()) if (!live.has(id)) sent.delete(id);
      for (const { id, seq, state } of owed) {
        if (sent.get(id) === seq) continue;
        sent.set(id, seq);
        persistSplitPanel(id, state, (ok) => settleWrite(id, ok));
      }
    },
    { name: "splitPanel.census" },
  );

  const state = (id: TerminalId): SplitPanelState =>
    savedSplitOf(savedOf(id), splits.pending[id]?.value);

  /** The reads a write needs, done once, with the writes handed back. The two
   *  phases exist because the effect that drives a collapse (an eviction, a
   *  dock re-home) may not read: a Solid 2 effect callback is a strict-read
   *  window. Hoisting both reads out of the write changes no answer — a staged
   *  write is not visible to a read on the same synchronous run anyway. */
  const planWrite = (id: TerminalId, next: SplitPanelState): (() => void) => {
    // A REPORT OF THE VALUE ALREADY SHOWN IS NOT A CHANGE, and saying so
    // here is what keeps a drag from eating itself. Corvu re-emits the
    // controlled `sizes` it was just handed, so a drag's own echo comes back
    // through `onSizesChange` while the gesture is still in progress. Writing
    // that echo would touch this state (a fresh entry, one more owed write),
    // which moves the controlled value, which re-emits — a cycle with no
    // fixpoint, because an entry is a new object every time even when its
    // value is not. The copy this module replaced was immune by accident:
    // it wrote one NUMBER into a store, and solid-js drops a property write
    // that equals what is there.
    if (sameSplitPanelState(state(id), next)) return () => {};
    // Stamped from the record as it stands NOW, so this entry's "the record
    // moved" is measured from the gesture, not from nothing.
    const sawRecordNow = stampRecord(savedOf(id));
    return () => {
      setSplits((draft) => {
        const was = draft.pending[id];
        if (was === undefined)
          draft.pending[id] = {
            value: { collapsed: next.collapsed, panelSize: next.panelSize },
            inFlight: 1,
            sawRecord: sawRecordNow,
          };
        else {
          moveLeaves(was.value, next);
          was.inFlight += 1;
        }
      });
      persistSplitPanel(id, next, (ok) => settleWrite(id, ok));
    };
  };

  /** Persist a split state with NO optimistic entry — the write a tile's
   *  LAST SPLIT DEPARTING owes the record. An entry in front of the record is
   *  what a change the user can SEE needs; this one cannot be seen, because a
   *  tile with no panes draws no panel whatever its `collapsed` says. So this
   *  plans the write and nothing else: nothing to settle, and no write of
   *  this browser-only state from the eviction's arm. An entry a gesture left
   *  standing is not touched here either — it ends on its own write's answer,
   *  or on the record this write is about to move. */
  const planPersist = (id: TerminalId, next: SplitPanelState): (() => void) => {
    if (sameSplitPanelState(state(id), next)) return () => {};
    return () => {
      persistSplitPanel(id, next, () => {});
    };
  };

  return {
    state,
    write: (id, next) => {
      planWrite(id, next)();
    },
    planWrite,
    planPersist,
  };
});

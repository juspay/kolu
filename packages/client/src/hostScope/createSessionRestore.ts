/** `createSessionRestore` — ONE host's restore latch, born inside its
 *  `scopedByEntry` owner.
 *
 *  The successor to `useSessionRestore`'s hand-rolled `Map<string, {decided,
 *  seeded}>` keyed by `encodeHostKey(activeHost())`. The map DIES: the owner IS
 *  the host, so a host's latch is just this record, retained across switch-away
 *  and disposed with the host on membership exit — a switch-back keeps the
 *  already-`seeded` decision (in-memory wins; the server SavedSession seeds only
 *  the first visit), a genuinely-new host re-runs decision + hydration.
 *
 *  DELIBERATELY a plain mutable record, NOT a reactive signal: the phase is a
 *  non-reactive GATE the hydration effect reads to decide whether to run — it is
 *  the effect's OTHER dependencies (`activeHost`, the terminal list, the server
 *  session) that drive re-runs. A reactive phase would change which reads re-arm
 *  the effect and is not what the gate is for.
 *
 *  ── `HydrationPhase` — the hand-rolled state machine, named ───────────────
 *  ONE phase, a union — NOT two independent booleans (the pre-W7 `decided` /
 *  `viewSeeded` pair, whose invalid combinations were never enumerated) — so the
 *  impossible "seeded but undecided" is unrepresentable (the view can't seed
 *  before the empty-vs-restore decision runs):
 *   - `pending`  — the empty-vs-restore decision has not run (initial).
 *   - `decided`  — decided (the restore card can show); the client view-state seed
 *     (active tile + MRU + panels) has NOT run yet. Also the phase an explicit
 *     in-session restore re-arms to. The empty-vs-restore OUTCOME is derived LIVE
 *     from `store.terminalIds()` at read time, never baked into the phase — so a
 *     restore that produces terminals after an empty decision seeds correctly
 *     without a stale `decided-empty`/`decided-restore` distinction to reconcile.
 *   - `seeded`   — decided AND the view seed ran.
 *
 *  The three transitions are NAMED (not raw `phase = "…"` writes scattered across
 *  the reader, and crucially not an out-of-band write from `handleRestoreSession`
 *  that the pre-W7 shape allowed): `markDecided` runs the decision once,
 *  `markSeeded` records the view seed, `reseedForRestore` re-arms an already-seeded
 *  host for an in-session restore.
 *
 *  ── The restore's ANSWER ─────────────────────────────────────────────────
 *  Beside the phase, the latch parks ONE fact for the next view seed:
 *  `session.restore`'s answer to "which terminal is active now"
 *  ({@link HostRestoreLatch.restoredActive}). It lives HERE, not in the hook's
 *  signals, because it is per-HOST state whose lifetime is exactly one
 *  `decided → seeded` trip — the same span the phase names. Without it the seed
 *  fell back to the saved-session cell, whose post-restore snapshot publishes
 *  behind a synchronous disk write and so routinely arrives AFTER the terminals
 *  it describes.
 *
 *  ── WHICH KAVAL the seed belongs to ──────────────────────────────────────
 *  And ONE more fact, written by the same `markSeeded`: the kaval start stamp
 *  the view was seeded under ({@link HostRestoreLatch.seededUnderOtherKaval}).
 *  A terminal's program lives in one kaval process, so a different stamp means
 *  every program the seeded view describes is dead and the host is re-spawning
 *  them. Since padi now restores a session BY ITSELF after it replaced a kaval,
 *  no click announces that re-spawn — the re-arm has to come from the FACT.
 *  The latch states the rule; the hydration effect reads the stamp and performs
 *  the `reseedForRestore` it answers for.
 *
 *  ── The restore WINDOW ───────────────────────────────────────────────────
 *  One member here IS reactive, deliberately:
 *  {@link HostRestoreLatch.restoreInFlight} — true from the click that issues
 *  `session.restore` until the facts that decide the seed are in. It is not a
 *  gate for this hook's effect (the phase is); it is read by the DERIVED boot
 *  pick (`createBootPick`), which must answer `null` for the whole window. The
 *  host re-spawns each parked row under its own id, so mid-restore the census
 *  shows a live set the marker's row is missing from, and a pick taken then
 *  names the wrong tile — the camera latches on it, and focus and `isWatched`
 *  follow it. Reactive because the pick is a memo: it must re-answer on the
 *  window's edges.
 *
 *  DERIVED, not latched shut by the seed. The window is a function of three
 *  facts, each written where it happens: the restore was REQUESTED (the card's
 *  click, and the failure/forfeit that ends it), the restore ANSWERED which
 *  tile is active (the RPC's own continuation, a fibre outside the graph), and
 *  that answered tile is LISTED by this host — which is exactly what hydration
 *  waits for before it seeds (`useSessionRestore`'s `await-answer` step). So
 *  the window closes in the flush that makes the seed possible, with nothing
 *  written from the seed's apply arm into the signal the pick, the focus fact,
 *  the tile MRU and the WebGL budget all fold with that same census. */

import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createMemo, createSignal } from "solid-js";

export type HydrationPhase = "pending" | "decided" | "seeded";

export interface HostRestoreLatch {
  /** The current phase — a NON-reactive gate the hydration effect reads. */
  readonly phase: HydrationPhase;
  /** Is a restore this client issued still between its click and the facts
   *  that decide its seed? A REACTIVE read, unlike `phase` and
   *  `restoredActive` — the derived boot pick subscribes to it and answers
   *  `null` while it is true. DERIVED: see this file's header. */
  readonly restoreInFlight: Accessor<boolean>;
  /** The same answer the seed prefers, as a READ — what the derived boot pick
   *  names while this host is seeding a restore, so the pick and the seed
   *  agree the moment the answered tile is here. */
  readonly answeredActive: Accessor<{ readonly id: string | null } | null>;
  /** Open the restore window (the click that issues `session.restore`). */
  beginRestore(): void;
  /** Close it without a seed: the restore failed, was interrupted, or its
   *  answer never arrived. */
  endRestore(): void;
  /** `pending → decided`: the empty-vs-restore decision has run. Idempotent — a
   *  no-op once past `pending`, so it can never regress a `seeded` host. */
  markDecided(): void;
  /** `decided → seeded`: the client view-state seed (active tile + MRU + panels)
   *  ran. Guarded to advance ONLY from `decided`, so "seeded implies decided"
   *  holds by construction — the pending→seeded skip is unspellable through the
   *  API, not merely avoided by the effect's call ordering.
   *
   *  `kavalStartedAt` is the KAVAL THIS SEED BELONGS TO — the `connected`
   *  daemon status's `startedAt`, the per-process identity of the daemon the
   *  seeded terminals' programs live in, or `undefined` when this host's kaval
   *  is not connected. It is NOT the "the status has not arrived yet" case:
   *  the hydration effect holds the seed until this host's daemon-status row
   *  is in hand (`terminal/useSessionRestore.ts`), because a seed that
   *  remembers no kaval can never be re-armed by a replacement. Remembered so
   *  {@link HostRestoreLatch.seededUnderOtherKaval} can answer "that kaval is
   *  gone" from the FACT rather than from a click. */
  markSeeded(kavalStartedAt?: number): void;
  /** Is this host SEEDED under a kaval that is no longer the one serving it?
   *  A pure read (it moves nothing), so the hydration compute may ask it and
   *  the effect does the re-arm with {@link HostRestoreLatch.reseedForRestore}.
   *
   *  TRUE only when both stamps are KNOWN and differ. A stamp that merely goes
   *  unknown — a disconnect, a non-`connected` status, a host whose first
   *  status has not landed — is not evidence that the daemon was replaced, and
   *  re-arming on it would re-seed (and re-pan) the view on every reconnect,
   *  which is the very thing the `seeded` latch exists to stop. */
  seededUnderOtherKaval(kavalStartedAt: number | undefined): boolean;
  /** `seeded → decided`: re-arm the view seed — for an IN-SESSION restore (the
   *  `recycleKaval` recycle→restore, no page reload), or for a kaval that
   *  {@link HostRestoreLatch.seededUnderOtherKaval} says was replaced under the
   *  seeded view — the restored terminals
   *  come back under their OWN ids, but as freshly spawned panes whose client
   *  view state (the active tile, a parent's active sub-tab) has not been
   *  seeded from THIS set of terminals, so the hydration effect must re-run
   *  `hydrateFromTerminals` for them. It re-latches `seeded` after, so a later
   *  reconnect stays a no-op. */
  reseedForRestore(): void;
  /** The active-terminal marker `session.restore` ANSWERED with, for the restore
   *  this host is currently seeding — the id the seed must prefer over the saved
   *  session's.
   *
   *  A BOX, not a bare id, because the two absences are different facts: `null` is
   *  "no restore has answered, read the persisted marker", while `{ id: null }` is
   *  "the host answered, and it holds no active terminal". Collapsing them would
   *  send the seed back to the very blob this exists to stop it reading. */
  readonly restoredActive: { readonly id: string | null } | null;
  /** Record `session.restore`'s answer. Read once by the next view seed, which
   *  clears it — a consumed answer must never seed a LATER hydration. */
  reportRestoredActive(id: string | null): void;
  /** Drop an answer the seed could NOT use: the answered terminal never reached
   *  this host's `terminals` collection, so the seed's wait for it is over. The
   *  box is cleared WITHOUT advancing the phase — the next hydration seeds from
   *  the persisted marker instead of gating forever on an id the host no longer
   *  holds. Distinct from `markSeeded`, which spends an answer the seed actually
   *  consumed; both leave `restoredActive` null, so "the answer seeds exactly one
   *  hydration" still holds. */
  expireRestoredActive(): void;
}

export function createSessionRestore(
  /** This host's KEY LIST (`HostWire.terminalKeys`), `undefined` until it has
   *  answered — the census the restore's answered tile has to appear in
   *  before anything can seed from it. */
  keys: Accessor<readonly TerminalId[] | undefined>,
): HostRestoreLatch {
  let phase: HydrationPhase = "pending";
  // WHICH KAVAL the current seed belongs to — the `connected` daemon status's
  // `startedAt`, written by `markSeeded` and read by `seededUnderOtherKaval`.
  // A plain box like the phase it qualifies: it is read in the same
  // non-reactive gate, and the reactive fact that moves it is the status the
  // hydration compute reads for itself.
  let seededUnder: number | undefined;
  // THE SEED'S GATE, a plain box: the restore's own continuation writes it and
  // the hydration compute samples it in the same step, where a signal would
  // still answer its pre-write value (a Solid 2 write is staged).
  let restoredActive: { readonly id: string | null } | null = null;
  // Is a restore of this client's own in progress at all? Written by the card
  // (the click, and the failure that ends it) and by the deadline — each the
  // place its own fact happens, never from an effect that read the census.
  const [requested, setRequested] = createSignal(false);
  // The SAME answer as a read, for the two derivations that follow it: the
  // window below, and the boot pick's preference. One writer per mutator,
  // beside the box it mirrors.
  const [answered, setAnswered] = createSignal<{
    readonly id: string | null;
  } | null>(null);
  const restoreInFlight = createMemo(() => {
    if (!requested()) return false;
    const answer = answered();
    // The host has not said which tile it made active yet: the census it is
    // re-spawning is not one a pick can be taken from.
    if (answer === null) return true;
    // It answered that it holds none — there is nothing left to wait for.
    if (answer.id === null) return false;
    // It named a tile: the window runs until this host LISTS that tile, the
    // same fact hydration's `await-answer` step waits on.
    return !(keys() ?? []).includes(answer.id as TerminalId);
  });
  return {
    get phase() {
      return phase;
    },
    get restoredActive() {
      return restoredActive;
    },
    answeredActive: answered,
    restoreInFlight,
    beginRestore() {
      restoredActive = null;
      setAnswered(null);
      setRequested(true);
    },
    endRestore() {
      setRequested(false);
    },
    markDecided() {
      if (phase === "pending") phase = "decided";
    },
    markSeeded(kavalStartedAt?: number) {
      if (phase === "decided") {
        phase = "seeded";
        // The kaval this seed's terminals run in. Kept even when unknown
        // (`undefined`), which `seededUnderOtherKaval` reads as "cannot tell".
        seededUnder = kavalStartedAt;
        // The answer has been spent on THIS seed. A plain box, and the ONLY
        // thing this transition touches: the window closed when the answered
        // tile landed in this host's list, in the flush that let the seed
        // run, so there is nothing reactive left to write here — and the one
        // production caller is the hydration effect's apply arm, whose
        // compute had just read that same list. A later census move can only
        // reopen a window whose pick was answered long ago, and a pick is
        // answered once.
        restoredActive = null;
      }
    },
    seededUnderOtherKaval(kavalStartedAt: number | undefined) {
      if (phase !== "seeded") return false;
      if (kavalStartedAt === undefined || seededUnder === undefined)
        return false;
      return kavalStartedAt !== seededUnder;
    },
    reseedForRestore() {
      if (phase === "seeded") phase = "decided";
    },
    reportRestoredActive(id: string | null) {
      restoredActive = { id };
      setAnswered({ id });
    },
    expireRestoredActive() {
      restoredActive = null;
      setAnswered(null);
      // Nothing will seed from this answer, so the trip ends here instead.
      setRequested(false);
    },
  };
}

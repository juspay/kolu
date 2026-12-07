/**
 * `@kolu/padi/urgency` — the recency-FREE urgency fold off the composed
 * `terminals` collection: which terminals await the user, which just finished,
 * which are working, and which are still lingering after their turn (the
 * host-tab attention summary reads all four — its ACTIVITY count is
 * working + linger, matching what the pip's motion channel shows). Backs
 * the `padiSurface.cells.urgency` cell, which is a DERIVED member —
 * `derived.cell(($) => { finish.track(); …; return recomputeUrgency(...) })` in
 * `servePadi.ts`. The graph tracks the `terminals → urgency` edge AND the
 * finish-quiet generation (dual-edge), so urgency recomputes when either the
 * collection or the quiet timer moves.
 *
 * The fold reuses the ONE shared agent-state vocabulary
 * (`agentBucket` from `@kolu/terminal-vocab/agentProjection`) rather than a
 * hand-rolled switch over the state literals, so a new `AgentInfo["state"]`
 * forces its decision in the fenced fold, not here (see
 * `dev/skills/dock-state/SKILL.md`). A sleeping/parked entry carries
 * `agent: null` and contributes 0.
 *
 * **Effective finish (EF2):** `finishedIds` is not raw `waiting` — a waiting
 * agent is finished when the finish-quiet episode predicate says so
 * (`isEpisodeFinished`: first quiet-crossing sticky until leave-waiting).
 * `awaiting_user` stays ungated. The tracker + sticky live in `finishQuiet.ts`;
 * this fold stays pure over `(terminals, isEpisodeFinished)`.
 */

import type { PadiTerminal, PadiUrgency } from "@kolu/padi-client/surface";
import { attentionClass } from "@kolu/terminal-vocab/agentProjection";
import type { AttentionFrame } from "@kolu/terminal-vocab/attentionTransitions";
import type { TerminalId } from "@kolu/terminal-vocab/schema";

/** The urgency of a fleet nobody has seen yet — every list empty, and
 *  `settled: false`, because the lists are empty for want of looking.
 *
 *  Named rather than folded, because the ONE caller is the branch that has just
 *  established there is nothing to fold yet (`servePadi`'s fleet gate, closed).
 *  Running the fold over a map the gate refused, through an
 *  `isEpisodeFinished` predicate nothing can call, reads at the call site as if
 *  the branch might compute something. */
export const EMPTY_URGENCY: PadiUrgency = {
  awaitingIds: [],
  finishedIds: [],
  workingIds: [],
  lingerIds: [],
  programs: [],
  settled: false,
};

/** Fold the composed `terminals` collection into the urgency projection — one
 *  id-list per `attentionClass` (asking · working · linger · finished), the
 *  classes being a partition, so the lists are disjoint and a consumer adds
 *  them without de-duplicating. Takes
 *  the collection as its argument (`$.terminals()`), so it reads exactly what
 *  the wire serves and the reactive graph tracks the dependency. Recency-free by
 *  design: nothing cross-host ever compares two hosts' clocks.
 *
 *  `isEpisodeFinished(id)` is the sticky-aware finish predicate: true once the
 *  quiet window has closed for this waiting episode (or boot-seeded). The feed
 *  must still start a window on *enter*-waiting so a fresh episode does not
 *  immediate-finish before quiet. */
export function recomputeUrgency(
  terminals: ReadonlyMap<TerminalId, PadiTerminal>,
  isEpisodeFinished: (id: TerminalId) => boolean,
): PadiUrgency {
  const awaitingIds: TerminalId[] = [];
  const finishedIds: TerminalId[] = [];
  const workingIds: TerminalId[] = [];
  const lingerIds: TerminalId[] = [];
  const programs: PadiUrgency["programs"][number][] = [];
  for (const [id, terminal] of terminals) {
    // Only LIVE (active) terminals can await the user. Gating on the composed
    // record's `active` discriminant is the collection-side twin of the old
    // registry gate on `entry.meta.state === "active"`: a sleeping/parked entry
    // is a DIFFERENT arm of the `PadiTerminal` union (no live `agent`), so
    // narrowing to `active` here excludes a terminal slept mid-`awaiting_user`
    // exactly as before — the old fold read the frozen registry snapshot and had
    // to gate on the authored state; the composed union makes the same fact the
    // discriminant.
    if (terminal.state !== "active") continue;
    // The ONE shared partition (`attentionClass`) decides which list an id
    // lands in, and it is computed HERE, once. The client does not re-run it:
    // it reads the answer back off these lists for a terminal's colour, its
    // motion and every count, so a wire list and a mark can't mean different
    // things — not because two switches agree, but because there is one
    // computation with one arrival time. Every terminal lands in exactly one
    // list (or none), which is what lets a consumer add the lists without
    // de-duplicating.
    // A waiting agent splits on effective quiet + sticky-per-episode (EF2):
    // still lingering until it closes, finished after. Asking is ungated. With
    // no agent, the terminal's reporting program (if any) decides.
    const klass = attentionClass(
      terminal.agent,
      isEpisodeFinished(id),
      terminal.program,
    );
    switch (klass) {
      case "asking":
        awaitingIds.push(id);
        break;
      case "working":
        workingIds.push(id);
        break;
      case "linger":
        lingerIds.push(id);
        break;
      case "finished":
        finishedIds.push(id);
        break;
      case "idle":
        break;
    }
    // WHOSE class that was: the partition reads the program only with no
    // agent, so a listed terminal with no agent and a program owes its class
    // to the program — said here, in the same pass, so an alert can name it.
    if (klass !== "idle" && !terminal.agent && terminal.program)
      programs.push({ id, state: terminal.program.state });
  }
  // Every fold is of a fleet the gate admitted, so it is evidence.
  return {
    awaitingIds,
    finishedIds,
    workingIds,
    lingerIds,
    programs,
    settled: true,
  };
}

/** `PadiUrgency`'s wire dialect, read as the shared {@link AttentionFrame}.
 *
 *  The wire spells the `attentionClass` partition `awaitingIds`/`finishedIds`;
 *  the shared vocabulary spells it `asking`/`finished`, which are
 *  `attentionClass`'s own names. THE ONE place the two dialects meet — a named
 *  adapter beside the fold that mints the wire value, rather than an object
 *  literal re-spelled at each consumer. */
export function attentionFrameOf(urgency: PadiUrgency): AttentionFrame {
  return { asking: urgency.awaitingIds, finished: urgency.finishedIds };
}

/** The LEFT-BEHIND verdict — "this host's saved session has rows that are not
 *  back, and the canvas already has terminals on it", read off the census the
 *  terminal store already folds (`useTerminalMetadata`'s `recordPhases`).
 *
 *  WHY IT EXISTS. padi restores a session by ITSELF now, in the same tick it
 *  parks it, after kolu replaced the kaval the terminals were in. A spawn that
 *  fails during that restore leaves its record PARKED in place while its
 *  neighbours come back as tiles — and a parked row is no tile, so it paints
 *  nothing; the restore card shows only on an EMPTY canvas, so beside live
 *  tiles it never appears. Without this the terminal is invisible, and the user
 *  is told nothing about a session that is still saved on the host.
 *
 *  WHAT IT MAY SAY. The same census — some live, some parked — is ALSO a cold
 *  start where a person made a terminal beside the restore card: nothing was
 *  tried there, so nothing failed. The browser cannot tell the two apart from
 *  the census, and the fact that would (was a restore tried on this host?) is
 *  not one every arm of this state has: padi's own restore after it replaced a
 *  kaval is not a click. So the notice states what is true of BOTH — those rows
 *  are not back, and they are still saved — and offers the one thing that
 *  brings them back. It never claims a failure.
 *
 *  PURE, and a count rather than a toast: the whole rule is three numbers and a
 *  boolean, so it is testable without a reactive owner, a store or a DOM. The
 *  one standing notice that shows it lives in `useSessionRestore`. */

/** The census arms this verdict reads — `recordPhases()`'s shape, narrowed to
 *  what the rule uses. `awaited` is deliberately NOT read: a record still in
 *  flight is a row we are waiting out, not one left behind, and the live/parked
 *  pair below already says the restore produced a mixed canvas. */
export interface LeftBehindCensus {
  /** Records that arrived as a restore-card (PARKED) row. */
  readonly parked: number;
  /** Records that arrived as an active|sleeping tile. */
  readonly live: number;
}

/** How many of this host's saved terminals are NOT back while others are, or
 *  `null` for "nothing to say".
 *
 *  The three clauses, each a fact:
 *   - `live > 0` — the canvas has terminals on it. An ALL-parked canvas is the
 *     restore card's own screen, and the card says this better than a notice.
 *   - `parked > 0` — the host is still holding rows this canvas does not show.
 *   - no restore in flight — mid-restore the host re-spawns the parked rows one
 *     at a time, so a census taken then is mixed BY CONSTRUCTION and says
 *     nothing about what will be left over. */
export function leftBehindCount(
  census: LeftBehindCensus,
  restoreInFlight: boolean,
): number | null {
  if (restoreInFlight) return null;
  if (census.live === 0 || census.parked === 0) return null;
  return census.parked;
}

/** What the standing notice says. Promises exactly what is true in EVERY state
 *  that produces this census (see this file's header): those terminals are not
 *  back, the host still holds them, and the action beside this message is what
 *  brings them back. It never says a restore failed — one may never have run. */
export function leftBehindMessage(count: number): string {
  return count === 1
    ? "1 terminal from your saved session is not back yet. It is still saved on this host."
    : `${count} terminals from your saved session are not back yet. They are still saved on this host.`;
}

/** The fixed id of that notice: ONE per page, updated in place as the count
 *  moves and dismissed when {@link leftBehindCount} answers nothing — the
 *  standing-notice discipline the slow-daemon toast follows
 *  (`kaval/reattachAnnounce.ts`). */
export const LEFT_BEHIND_TOAST_ID = "restore-left-behind";

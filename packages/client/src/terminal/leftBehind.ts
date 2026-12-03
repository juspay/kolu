/** The LEFT-BEHIND verdict — "this restore brought some terminals back and left
 *  others parked", read off the census the terminal store already folds
 *  (`useTerminalMetadata`'s `recordPhases`).
 *
 *  WHY IT EXISTS. padi restores a session by ITSELF now, in the same tick it
 *  parks it, after kolu replaced the kaval the terminals were in. A spawn that
 *  fails during that restore leaves its record PARKED in place while its
 *  neighbours come back as tiles — and a parked row is no tile, so it paints
 *  nothing; the restore card shows only on an EMPTY canvas, so beside live
 *  tiles it never appears. Without this the terminal is invisible, and the user
 *  is told nothing about a session that is still saved on the host.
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

/** How many terminals a restore left behind, or `null` for "nothing to say".
 *
 *  The three clauses, each a fact:
 *   - `live > 0` — something came back. An ALL-parked canvas is not a failed
 *     restore, it is a session waiting to be restored, and the restore card
 *     owns that screen.
 *   - `parked > 0` — something did not.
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

/** What the standing notice says. Promises exactly what is true: the terminals
 *  are not gone, and nothing is retrying them — the Retry action beside this
 *  message is the only thing that will. */
export function leftBehindMessage(count: number): string {
  return count === 1
    ? "1 terminal could not be brought back. It is still saved."
    : `${count} terminals could not be brought back. They are still saved.`;
}

/** The fixed id of that notice: ONE per page, updated in place as the count
 *  moves and dismissed when {@link leftBehindCount} answers nothing — the
 *  standing-notice discipline the slow-daemon toast follows
 *  (`kaval/reattachAnnounce.ts`). */
export const LEFT_BEHIND_TOAST_ID = "restore-left-behind";

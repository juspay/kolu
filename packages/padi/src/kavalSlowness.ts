/**
 * "Is this kaval answering slowly?" — one sticky timestamp, fed by what each
 * supervision probe did.
 *
 * `since` is the START of the first check of the current slow spell, never the
 * moment the answer arrived: the notice says "this began then", and a second
 * slow answer inside the same spell must not move it. Pure — no timers, no I/O;
 * the loop that owns the cadence feeds it, which is what makes the rule testable
 * as a truth table.
 */
export interface KavalSlowness {
  /** A probe has been outstanding longer than the slow threshold. */
  outstanding(probeStartedAt: number): number;
  /** A probe was answered after `tookMs`. */
  answered(probeStartedAt: number, tookMs: number): number | undefined;
  /** A probe ended with no answer from a daemon that accepted it. */
  unanswered(probeStartedAt: number): number;
  /** Nothing is listening: "slow" is not the word. */
  gone(): undefined;
}

export function makeKavalSlowness(slowAfterMs: number): KavalSlowness {
  let since: number | undefined;
  const mark = (at: number): number => {
    since ??= at;
    return since;
  };
  const clear = (): undefined => {
    since = undefined;
    return undefined;
  };
  return {
    outstanding: mark,
    answered: (startedAt, tookMs) =>
      tookMs > slowAfterMs ? mark(startedAt) : clear(),
    unanswered: mark,
    gone: clear,
  };
}

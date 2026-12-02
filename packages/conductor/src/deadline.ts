/**
 * WAITING FOR ONE INSTANT — a chained, capped, `unref`'d `setTimeout` that
 * re-reads the wall clock every time it wakes.
 *
 * The penultimate stay for an end that must not be missed: a node timer counts
 * on the monotonic clock, which stands still while the machine sleeps, so a
 * single timer armed eight hours out fires hours after waking. Waiting at most
 * {@link MAX_WAIT_MS} at a time and asking the wall clock on each wake means a
 * machine that slept through the instant notices within a minute of waking.
 *
 * A leaf in this package, not a shared one: it is a bounded algorithm (one
 * instant, one callback), and `kolu-conductor` cannot import `kolu-server`'s
 * delivery timer, whose unit is a repeating schedule boundary rather than one
 * instant.
 */

/** The longest a wait sits before looking at the clock again. */
export const MAX_WAIT_MS = 60_000;

export interface DeadlineDeps {
  /** Wall clock, epoch ms — read at the moment of use, never captured once. */
  readonly now?: () => number;
  /** A one-shot timer; returns its cancel. Defaults to an `unref`'d
   *  `setTimeout`. */
  readonly setTimer?: (fn: () => void, ms: number) => () => void;
}

function nodeTimer(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/**
 * Wait until `at` (epoch ms), then call `onDue` ONCE. Returns the cancel —
 * after it, nothing is armed and `onDue` never runs. An instant already past
 * is due at once.
 */
export function watchDeadline(
  at: number,
  onDue: () => void,
  deps: DeadlineDeps = {},
): () => void {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? nodeTimer;
  let cancel: (() => void) | undefined;
  let ended = false;
  const look = (): void => {
    if (ended) return;
    const left = at - now();
    if (left <= 0) {
      ended = true;
      cancel = undefined;
      onDue();
      return;
    }
    cancel = setTimer(look, Math.min(left, MAX_WAIT_MS));
  };
  look();
  return () => {
    ended = true;
    cancel?.();
    cancel = undefined;
  };
}

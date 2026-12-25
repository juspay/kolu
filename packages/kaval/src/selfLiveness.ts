/**
 * kaval's SELF-LIVENESS probe (juspay/kolu#2101 N2) — the daemon proves it can
 * serve, or it exits.
 *
 * ## Why a daemon must dial itself
 *
 * Every guard this campaign built covers a FAULT (G2 exits the daemon loudly
 * when its runtime dies) or a client-visible SILENCE (the H3/K1 deadlines, the
 * J1 epochs). The #2101 field incident tripped none of them: a serving layer
 * that HANGS without faulting rejects nothing, closes nothing, and times nothing
 * out in-process. From the inside the daemon looks perfectly healthy — because
 * from the inside, nothing has happened. The only observer that can tell the
 * difference is one standing where a client stands, and the cheapest such
 * observer is the daemon itself, over its own socket, through its own listener,
 * its own codec, and its own handler dispatch.
 *
 * This is the BELT to N1's braces. N1 (padi's supervision) is the general fix
 * and covers more; this fires even when no padi is watching, and it converts
 * "comatose forever" — a state no guard in the system handles — into "dead
 * loudly", which every guard already handles. The field's late receipts sharpen
 * the point: a delayed dial against that wedged socket eventually returned binary
 * garbage before the transport closed. A self-probe classifies that instantly.
 *
 * ## Timer choice — node timers, not Effect's Clock
 *
 * The ruling `@kolu/heap-diag` wrote down, for the same two reasons, restated
 * here so the next sweep does not re-litigate it:
 *
 *  1. **The timer must be `unref`'d.** A liveness instrument must never be the
 *     thing keeping an otherwise-drained daemon alive. Effect 4's default `Clock`
 *     sleeps on a plain, REF'd `setTimeout` (`effect/src/internal/effect.ts`,
 *     `ClockImpl.sleepMillis`) and exposes no unref, so `Effect.sleep` /
 *     `Schedule.fixed` cannot express this timer without a bespoke Clock service
 *     — and a liveness probe is not worth inventing one for.
 *  2. **Chained `setTimeout`, not `setInterval`.** A probe against a wedged
 *     listener spends its whole deadline, and overlapping probes would count one
 *     wedge several times. The next tick is scheduled from the previous one's
 *     COMPLETION, so overlap is unspellable.
 *
 * ## Suspension: inert while stopped, fresh budget on resume
 *
 * A suspended process does not tick — a stopped machine cannot spuriously fail
 * its own probe, because nothing runs. The hazard is the FIRST probe after
 * resume, taken against a network/socket layer the kernel has just put back
 * together, on a budget the pre-suspend ticks may have partly spent.
 *
 * So the resume is DETECTED rather than assumed: each tick records when it is
 * due, and a tick that fires more than {@link SUSPENSION_GAP_MS} late did not
 * merely lose a scheduling slot — the wall clock jumped, i.e. the process was
 * stopped in between. That tick clears the ledger before recording anything, so
 * the first post-resume probe starts from a full budget. This is deliberately
 * generous: the failure this module exists to catch is CAUSED by resume, and it
 * will re-earn its streak in 30 s if it is real.
 *
 * ## Why nothing here is an unbounded wait or retry
 *
 * The loop is a poll, not a retry: fixed cadence, identical bounded work, no
 * accumulation outside the ledger. The dial and the read are both bounded by
 * {@link KAVAL_COMA_DEADLINE_MS}, and the number of failures is bounded by the
 * ledger's ceiling, past which the daemon EXITS rather than keeps trying.
 */

import { RPC_PING_TIMEOUT_MS } from "@kolu/surface/keepAlive";
import type { Logger } from "@kolu/surface-daemon";
import { isNoListenerError } from "@kolu/surface-daemon-supervisor";
import { makeFailureLedger } from "@kolu/surface/failure-ledger";
import { unixSocketLink } from "@kolu/surface/links/unix-socket";
import { Effect } from "effect";
import { kavalDaemonGroup } from "./daemonSurface.ts";
import { ptyHostClientOver } from "./ptyHostClient.ts";

/** Cadence of the self-probe — the same 10 s family padi's inventory poll uses,
 *  so an operator reading two daemons' journals is reading one clock. Coarse
 *  enough that a probe per tick over a local unix socket is free; live enough
 *  that a wedge is a sub-minute fact rather than a next-morning one. */
export const SELF_PROBE_INTERVAL_MS = 10_000;

/** How long one self-probe waits for an ANSWER before the silence counts toward
 *  ending this daemon. DERIVED, not picked: it is the framework's own bound on
 *  how long a supervisor's link to its daemon may be silent
 *  (`RPC_PING_TIMEOUT_MS`), so supervision is never stricter than the link it
 *  rides. A serving kaval has been measured answering in 13.7 s, and a probe
 *  may outlive the 10 s cadence safely because the loop is a chained timer —
 *  the next tick is scheduled from this one's completion, so no two probes
 *  overlap and one slow answer is one slow probe, not three. */
export const KAVAL_COMA_DEADLINE_MS = RPC_PING_TIMEOUT_MS;

/** An answered self-probe slower than this is worth a warning. It ends nothing:
 *  `SELF_PROBE_CEILING` counts unanswered probes only, so a slow daemon is
 *  reported and left serving. */
export const SELF_PROBE_SLOW_MS = SELF_PROBE_INTERVAL_MS / 2;

/** A tick this much past its due time means the WALL CLOCK jumped — the process
 *  was suspended — not that the event loop was busy. Two whole cadences: a
 *  loaded box delays a timer by milliseconds to a second, never by twenty.
 *  See the module doc's suspension section for what the detection is FOR. */
export const SUSPENSION_GAP_MS = SELF_PROBE_INTERVAL_MS * 2;

/** Did this tick fire so far past its due time that the process must have been
 *  STOPPED in between? Exported so the resume rule is falsifiable on its own,
 *  without a suspended machine to test on. */
export function isResumeAfterSuspension(
  lateByMs: number,
  gapMs = SUSPENSION_GAP_MS,
): boolean {
  return lateByMs > gapMs;
}

/**
 * The self-probe budget. ONE class — and it still rides
 * `@kolu/surface/failure-ledger` rather than a bare integer, deliberately.
 *
 * A single-class budget does not NEED the ledger's anti-conflation law: with one
 * increment and one ceiling the disease is unspellable, and
 * `@kolu/surface-remote`'s hand-rolled `makeStepBudget` is the ratified example
 * of that shape staying hand-rolled. What the ledger buys HERE is the other half
 * of its contract: the give-up decision arrives as a `FailureVerdict` carrying
 * the run that tripped and the ceiling it tripped against, so the exit's log line
 * is built from the verdict rather than from a counter the message has to
 * describe correctly by review. This daemon's last words before a non-zero exit
 * are not a place to re-derive a number.
 *
 * **K = 3.** One failed self-probe is not evidence — a probe crossing its own
 * listener during a `killAll` storm or a GC pause can lose one race honestly.
 * Three CONSECUTIVE probes, each unanswered for the whole coma deadline, is
 * ≥3 minutes in which the daemon could not answer its own cheapest verb through
 * its own socket, three times, with a fresh dial each time. Nothing recoverable
 * looks like that. It is also the same 3 padi's supervision uses for the same
 * fact observed from outside, so the two never disagree about how much silence
 * is a coma; the difference is only who acts.
 */
export const SELF_PROBE_CEILING = 3;

/** Dial our OWN socket and perform the cheapest complete round-trip there is:
 *  `system.version`, a constant read that still crosses the listener, the codec,
 *  the RPC dispatch and one handler. Bounded end to end; the link is disposed on
 *  every path (its `dispose()` is the only thing that frees the protocol fibers,
 *  so a leaked one per tick would be its own slow death). */
function selfProbe(
  socketPath: string,
  deadlineMs: number,
): Effect.Effect<void, unknown> {
  const bounded = <A, E>(
    read: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | Error> =>
    Effect.timeoutOrElse(read, {
      duration: deadlineMs,
      orElse: () =>
        Effect.fail(new Error(`self-probe timed out after ${deadlineMs}ms`)),
    });
  return Effect.scoped(
    Effect.flatMap(
      Effect.acquireRelease(
        bounded(
          Effect.promise(() =>
            unixSocketLink({ group: kavalDaemonGroup, socketPath }),
          ),
        ),
        (link) => Effect.promise(() => link.dispose()),
      ),
      (link) =>
        Effect.asVoid(
          bounded(ptyHostClientOver(link.dispatch).surface.system.version({})),
        ),
    ),
  );
}

/** The ONE shape of a self-probe line — the vocabulary every probe in the
 *  workspace shares, plus whatever the particular line adds. */
function probeLine(
  outcome: "answered" | "answered-slow" | "unanswered" | "not-listening",
  tookMs: number,
  deadlineMs: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    probe: "self",
    outcome,
    tookMs,
    deadlineMs,
    ...extra,
  };
}

export interface KavalSelfLivenessOptions {
  /** The socket this daemon is serving — the address it dials itself at. */
  readonly socketPath: string;
  readonly log: Logger;
  /** Run when the budget is exhausted. Wired to the G2 fault arm: the daemon
   *  ends its tenure through the ordinary shutdown machinery with a non-zero
   *  exit, so its padi respawns it. Called AT MOST ONCE. */
  readonly onExhausted: () => void;
  /** Poll cadence override, in ms — a TEST seam (like `daemonMain`'s
   *  `anchorPollMs`); production omits it. */
  readonly pollMs?: number;
  /** Per-probe deadline override, in ms — a TEST seam; production omits it and
   *  uses {@link KAVAL_COMA_DEADLINE_MS}. */
  readonly deadlineMs?: number;
}

/** Start the self-liveness loop. Returns a stop function (idempotent) — the
 *  DISARM the shutdown path calls, so a daemon that is deliberately closing its
 *  listener can never race its own clean exit into a fault exit. */
export function startKavalSelfLiveness(
  opts: KavalSelfLivenessOptions,
): () => void {
  const ledger = makeFailureLedger({
    selfProbe: { ceiling: SELF_PROBE_CEILING },
  });
  const everyMs = opts.pollMs ?? SELF_PROBE_INTERVAL_MS;
  const deadlineMs = opts.deadlineMs ?? KAVAL_COMA_DEADLINE_MS;
  const abort = new AbortController();
  let stopped = false;
  /** The current failing STREAK, cleared by an answer — what the journal's
   *  "streak cleared" line reports. Named a streak, not a count: it resets. The
   *  ledger keeps the authoritative run. */
  let failedStreak = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Date.now() + everyMs;

  const schedule = (): void => {
    if (stopped) return;
    dueAt = Date.now() + everyMs;
    timer = setTimeout(() => void tick(), everyMs);
    timer.unref?.();
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;
    const lateBy = Date.now() - dueAt;
    if (isResumeAfterSuspension(lateBy, everyMs * 2)) {
      ledger.success();
      opts.log.info(
        { lateByMs: lateBy },
        "kaval self-liveness: the clock jumped (the process was suspended) — self-probe budget reset",
      );
    }
    const probeStartedAt = Date.now();
    const failure = await Effect.runPromise(
      Effect.match(selfProbe(opts.socketPath, deadlineMs), {
        onSuccess: () => undefined,
        onFailure: (err: unknown) => err ?? new Error("self-probe failed"),
      }),
      { signal: abort.signal },
      // The dial rides `Effect.promise`, so a connect rejection is a DEFECT and
      // never reaches `onFailure`. A daemon that cannot dial its own listening
      // socket is exactly the fact this probe exists to find, so both channels
      // land on the same value.
    ).catch((err: unknown) => err ?? new Error("self-probe defect"));
    const tookMs = Date.now() - probeStartedAt;

    if (stopped) return;
    if (failure === undefined) {
      // An answer is an answer: say when it was slow (worth an operator's
      // attention) and say when a streak just ended, quietly otherwise.
      if (failedStreak > 0) {
        opts.log.info(
          probeLine("answered", tookMs, deadlineMs, {
            clearedAfterRuns: failedStreak,
          }),
          "kaval self-liveness: answered — streak cleared",
        );
      } else if (tookMs > SELF_PROBE_SLOW_MS) {
        opts.log.warn(
          probeLine("answered-slow", tookMs, deadlineMs, {
            slowAfterMs: SELF_PROBE_SLOW_MS,
          }),
          "kaval self-liveness: answered slowly — alive, not exiting",
        );
      } else {
        opts.log.debug(
          probeLine("answered", tookMs, deadlineMs),
          "kaval self-liveness: probe answered",
        );
      }
      failedStreak = 0;
      ledger.success();
      schedule();
      return;
    }
    failedStreak += 1;
    // A refused dial is not the same fact as an accepted one that stayed mute:
    // "nothing is listening" says the listener is gone, "unanswered" says it is
    // there and serving nothing. Same predicate the probe itself uses.
    const outcome = isNoListenerError(failure) ? "not-listening" : "unanswered";
    const verdict = ledger.record("selfProbe");
    if (!verdict.exhausted) {
      // One line per failed probe with its run: a streak building is the fact
      // an operator needs before the exit, not after it.
      opts.log.warn(
        probeLine(outcome, tookMs, deadlineMs, {
          err: failure,
          run: verdict.run,
          ceiling: verdict.ceiling,
        }),
        "kaval self-liveness: self-probe failed",
      );
      schedule();
      return;
    }
    stopped = true;
    opts.log.error(
      probeLine(outcome, tookMs, deadlineMs, {
        err: failure,
        run: verdict.run,
        ceiling: verdict.ceiling,
      }),
      `FATAL: kaval self-liveness — ${verdict.run} consecutive self-probes failed (ceiling ${verdict.ceiling}). This daemon accepts connections and cannot serve them; exiting non-zero so its padi respawns it, rather than staying comatose.`,
    );
    opts.onExhausted();
  };

  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    // End an in-flight probe: a disarmed loop must never be held open for the
    // coma deadline by its own timer.
    abort.abort();
  };
}

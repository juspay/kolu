/**
 * The soul of B3.2's supervised restart: kolu's session/terminal policy for
 * restarting the local kaval daemon without losing the session.
 *
 * The spine (`@kolu/surface-daemon-supervisor`) owns the *mechanism* — coalesce
 * concurrent triggers, hold `restarting`, run prove → capture → drain →
 * recycle → reattach. This module fills the capture, drain and reattach steps
 * with what they MEAN for kolu:
 *
 *   - **capture** — snapshot the live terminals and persist them as the saved
 *     session, BEFORE the daemon is killed (the #1034 constraint: never
 *     kill-then-pray). `setSavedSessionFromSnapshot` is the F1 receptacle — it
 *     cancels any pending autosave so a stale `terminals:dirty` timer can't
 *     clobber the snapshot to null mid-restart, AND it preserves an existing
 *     saved session when the live registry is empty (e.g. a `dead` boot, where
 *     the daemon never came up so nothing is live, but a prior run's session is
 *     still on disk and is the only restore data) rather than erasing it.
 *   - **drain** — `killAllTerminals` tears down the provider DAGs and clears the
 *     registry. The daemon (about to be recycled) takes the PTYs with it; this
 *     just clears kolu's side so the canvas goes honestly empty. It fires no
 *     `terminals:dirty`, so it arms no autosave that could race the capture.
 *   - **reattach** — RESTORE the captured session, as the person would have by
 *     pressing Restore. A B3.2 restart kills the daemon, so *nothing survives*,
 *     and kolu is why every program ended: `restoreAfterOwnRestart` parks the
 *     saved actives and restores them — in the same tick when this host knows
 *     what a new terminal gets (the Agents setting pushed, its set landed),
 *     else the moment it does — each terminal under its
 *     own id (a parked entry flips to active in place), every resumable agent
 *     resuming and sleepers coming back dormant. A spawn that fails stays
 *     parked for the browser's Restore. The Restart kaval button and the
 *     supervision repair both run this one routine. (B3.3's adoption is what
 *     fills `reattach` on the SURVIVOR path instead; the cold boot, where no
 *     kaval was running, still parks for the restore card.)
 *
 * See `docs/atlas/src/content/atlas/pty-daemon.mdx` (B3.2 — supervised restart).
 */

import { KavalNotReplaced } from "@kolu/padi-client/surface";
import {
  isContractSkewError,
  isDaemonNotReplacedError,
} from "@kolu/surface-daemon-supervisor";
import {
  markRosterEstablished,
  markRosterSettling,
} from "../attention/fleetGate.ts";
import {
  type AutosaveFreeze,
  cancelPendingAutosave,
  freezeAutosave,
  unfreezeAutosave,
} from "../session/autosaveGate.ts";
import { log } from "../log.ts";
import type { KavalKillEvidence } from "../kavalObservation.ts";
import { setSavedSessionFromSnapshot } from "../session/session.ts";
import { restoreAfterOwnRestart } from "../session/sessionRestore.ts";
import { killAllTerminals, snapshotSession } from "../terminals.ts";
import { Effect } from "effect";
import { HANDSHAKE_READ_DEADLINE_MS } from "./connect.ts";
import { restartLocalEndpoint } from "./index.ts";

/** Put the captured session back — park it and restore it by itself — and mark
 *  the roster a complete census again. The ONE routine both ends of a restart
 *  run: `reattach` against the fresh daemon, and a restart REFUSED after its
 *  drain against the daemon that is still running (the drain ended the
 *  terminals, so they are brought back on it). */
function restoreCapturedSession(): void {
  restoreAfterOwnRestart();
  // The roster is a complete census again: what is listed now (the restored
  // terminals, and any still parked) is what this host has.
  markRosterEstablished();
}

/** Restart the local kaval daemon, preserving the session. Succeeds once the
 *  fresh daemon is connected (or fails if the recycle failed — the endpoint
 *  has already reported `dead`, and the captured session is safe on disk for the
 *  user to retry or restore). Concurrent calls coalesce onto one restart.
 *
 *  A REFUSED restart (the running kaval could not be proven the process to
 *  stop) fails with the declared {@link KavalNotReplaced}, whose `terminals` says
 *  which of two things happened:
 *   - `untouched` — the supervisor's proof refused BEFORE `capture`: nothing was
 *     captured, drained, frozen or marked settling; every program still runs.
 *   - `coming-back` — the daemon changed between that proof and the kill's own
 *     proof, so the refusal came AFTER the drain had ended the terminals: the
 *     restore of the captured session is started on the daemon that is still
 *     running. It finishes in the background; a terminal that cannot start
 *     stays parked behind Restore. */
export function restartLocalDaemon(): Effect.Effect<void, unknown> {
  return Effect.suspend(() => {
    // Whether `capture` ran — the one fact that tells a refusal before the drain
    // from one after it. Written and read by this restart alone, in order.
    let captured = false;
    // This restart's own freeze lease, captured at `capture` and released in the
    // `ensuring` — releasing THIS token only, never a concurrent restore's lease.
    // A closure `let` rather than a `Ref`: it is written and read by ONE restart's
    // own steps, in order, and never leaves this expression.
    let freeze: AutosaveFreeze | undefined;
    return restartLocalEndpoint({
      capture: Effect.sync(() => {
        captured = true;
        log.info({}, "session-trace restart: capture");
        // THE ROSTER STOPS BEING EVIDENCE HERE. The drain below empties the
        // registry on purpose and the park re-seeds it; between the two, "that
        // terminal is not listed" is this recycle's doing, not a terminal that
        // died. Said on the wire (`padiSurface`'s `roster` cell) so the readers
        // of an ABSENCE — the Conductor's watch, the client's standing —
        // withhold instead of guessing, the same way padi's own attention folds
        // already do (#2376).
        markRosterSettling();
        // Freeze the autosave for the WHOLE critical section before anything can arm
        // it: the drain below kills the PTYs → they fire `terminals:dirty` → the 500ms
        // autosave would fire in the recycle GAP with an empty registry and no parked
        // entries yet, nulling the session we're about to capture, before park runs.
        freeze = freezeAutosave(
          "restart critical section (capture→drain→park)",
        );
        setSavedSessionFromSnapshot(snapshotSession());
      }),
      // Tear down kolu's terminal layer; the recycle takes the PTYs themselves.
      drain: () =>
        Effect.gen(function* () {
          log.info({}, "session-trace restart: drain (killAll)");
          // `killAllTerminals` is padi’s own terminal-layer verb, Promise-shaped
          // by the endpoint handle it drives; it absorbs its own kill failure and
          // never rejects, so it is LIFTED rather than run.
          //
          // BOUNDED (#2101 N1). The drain sends `terminal.killAll` to the daemon
          // we are about to recycle — and the whole reason we may be recycling is
          // that that daemon ACCEPTS and never answers. Unbounded, this step waits
          // forever on a comatose peer and the recycle never reaches the reap
          // ladder that would have fixed it: the repair deadlocks on the fault.
          // The deadline is the SAME baked constant the handshake read uses.
          // Losing the race abandons the WAIT, not the work: the underlying
          // promise settles whenever it settles, and it is moot either way
          // because `reapHolder`'s SIGTERM→SIGKILL takes the PTYs next. The race
          // is won or lost inside a recycle that is ALREADY decided, so losing it
          // only costs a less graceful shell teardown; waiting on it forever
          // costs the entire repair.
          //
          // The deadline is a PROMISE race, not `Effect.timeout`: `killAllTerminals`
          // is a bare promise with no `AbortSignal`, so the effect wrapping it is
          // UNINTERRUPTIBLE and a fiber timeout would dutifully wait for the very
          // thing it was meant to give up on. (Observed: the recycle parked on this
          // line for the whole life of a SIGSTOP'd kaval, with `Effect.timeoutOrElse`
          // in place.) Racing the promise abandons the WAIT for real.
          const drainStartedAt = Date.now();
          const drained = yield* Effect.promise(() =>
            Promise.race([
              killAllTerminals().then(() => true as const),
              new Promise<false>((resolve) => {
                const t = setTimeout(
                  () => resolve(false),
                  HANDSHAKE_READ_DEADLINE_MS,
                );
                t.unref?.();
              }),
            ]),
          );
          if (drained) {
            log.info(
              { tookMs: Date.now() - drainStartedAt },
              "session-trace restart: drain (killAll) finished",
            );
          } else {
            log.warn(
              { deadlineMs: HANDSHAKE_READ_DEADLINE_MS },
              "session-trace restart: drain (killAll) did not answer within the deadline — the daemon is unserving; proceeding to the recycle, which takes the PTYs anyway",
            );
          }
        }),
      // B3.2: nothing survives a daemon kill, and kolu killed it — restore the
      // captured session by itself (park, then restore once this host knows
      // what a new terminal gets). (B3.3 adopts survivors here.)
      reattach: () =>
        Effect.sync(() => {
          log.info({}, "session-trace restart: reattach (restore)");
          restoreCapturedSession();
        }),
    }).pipe(
      // A REFUSED restart becomes the declared `KavalNotReplaced`, with what
      // happened to the terminals set HERE, where it is known. Refused after the
      // drain: the drain already ended kolu's terminals, so the restore of the
      // captured session starts on the daemon that is still running — BEFORE the freeze
      // lifts below, so no autosave can null the capture in between.
      Effect.catch((err) => {
        if (!isDaemonNotReplacedError(err)) return Effect.fail(err);
        const terminals = captured ? "coming-back" : "untouched";
        if (terminals === "coming-back") {
          log.warn(
            { reason: err.reason },
            "session-trace restart: refused after the drain — the captured terminals are coming back on the kaval that is still running",
          );
          restoreCapturedSession();
        }
        return Effect.fail(
          new KavalNotReplaced({
            reason: err.reason,
            terminals,
            ...(err.pid === undefined ? {} : { pid: err.pid }),
          }),
        );
      }),
      // Restore has re-seeded the registry (a parked entry `hasParkedTerminals()`
      // guards), OR the restart FAILED before it — either way lift THIS restart's
      // freeze lease (undefined if it failed before `capture` ran) and cancel any
      // drain-armed timer, so a failed restart can't null the captured session after the
      // freeze lifts. Releasing only our own token leaves a concurrent restore's lease
      // intact. `ensuring` rather than a `finally`, so an INTERRUPTED restart lifts the
      // lease too — a `finally` around an `await` never got that.
      Effect.ensuring(
        Effect.sync(() => {
          if (freeze !== undefined) unfreezeAutosave(freeze);
          cancelPendingAutosave();
        }),
      ),
    );
  });
}

/** Who asked for the recycle. Not a policy switch — every trigger runs the SAME
 *  routine; this is only what the journal says about who pressed it. */
export type KavalRecycleTrigger =
  /** The user pressed the card's button (`lifecycle.recycleKaval`). */
  | "Restart kaval"
  /** `kavalSupervision` exhausted the held kaval's failure ledger (#2101 N1). */
  | "supervision";

/**
 * THE recycle routine — narrate, restart, narrate the failure. One rule, one
 * implementation, two callers (#2101 N1): the "Restart kaval" button's RPC and
 * the steady-state supervisor. Before N1 this body lived inside the RPC handler,
 * which is why automating the button meant either a second copy of it or a
 * supervisor that called a differently-narrated path; now the only thing the two
 * callers do differently is what they do with the REJECTION — the RPC retypes a
 * contract skew as a declared wire error (SK6), the supervisor folds it into its
 * ledger — and neither of those is part of recycling.
 *
 * Rejects with the captured session safe on disk; the endpoint has already
 * reported its terminal state by then.
 */
export function recycleLocalKaval(
  trigger: KavalRecycleTrigger,
  evidence?: KavalKillEvidence,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const startedAt = Date.now();
    log.info(
      { trigger, ...(evidence === undefined ? {} : { evidence }) },
      `recycle kaval (${trigger})`,
    );
    yield* Effect.catch(restartLocalDaemon(), (err) => {
      // A failed restart otherwise surfaces ONLY as a client toast — padi's
      // journal would show the "recycle kaval" start line and then an
      // unexplained silence. Surface it: the endpoint has already reported its
      // terminal state and the captured session is safe on disk (the user can
      // retry or restore), but the failure must be legible in the journal —
      // naming the ACTUAL state (skew → `incompatible`).
      log.error(
        { err, trigger },
        isContractSkewError(err)
          ? `recycle kaval (${trigger}) failed — endpoint reported incompatible (contract skew); captured session is safe on disk`
          : err instanceof KavalNotReplaced
            ? `recycle kaval (${trigger}) refused — the running kaval could not be proven the process to stop (${err.reason}); ${
                err.terminals === "untouched"
                  ? "nothing was stopped and the terminals are untouched"
                  : "the drain had ended the terminals, and they are coming back on the kaval that is still running"
              }`
            : `recycle kaval (${trigger}) failed — endpoint reported dead/degraded; captured session is safe on disk`,
      );
      return Effect.fail(err);
    });
    log.info(
      { trigger, tookMs: Date.now() - startedAt },
      `recycle kaval (${trigger}) finished`,
    );
  });
}

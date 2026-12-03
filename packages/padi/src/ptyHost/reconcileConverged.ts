/**
 * Converge the kaval endpoint and settle what the converge owes the saved
 * session — the ONE composition padi's boot and its mid-session heal both take
 * (juspay/kolu#2182).
 *
 * The two cannot be allowed to drift: a heal that adopts the resident kaval owes
 * the saved session exactly the reconciliation a boot adoption does, including
 * the fail-CLOSED arm that recycles a daemon whose survivors could not be
 * reconciled rather than leaving invisible live terminals behind the restore
 * card. So the whole verb is shared, not just its tail — the converge, the
 * adopted reading OF that converge, and the reconciliation are one step, and
 * there is no way to reconcile one endpoint against another's outcome.
 *
 * It is its own module rather than a function in the composition root because
 * both `ptyHost/index.ts` and `ptyHost/linkLoss.ts` want to name it and its
 * verdict, and neither can own it without closing a cycle. It reaches nothing
 * above it: the spine's verbs, the endpoint it is handed, and the claim.
 */

import {
  type ConvergenceOutcome,
  converge,
  destructiveRecycleSteps,
  type Endpoint,
  recycle,
} from "@kolu/surface-daemon-supervisor";
import { Cause, Effect } from "effect";
import { log } from "../log.ts";
import { requireEndpointClaim, withConvergeClaim } from "./endpointClaim.ts";

/** What one converge + its reconcile settled on — the word the heal's journal
 *  line names. `recycled` is the fail-CLOSED arm: the adoption's reconcile
 *  failed, so the adopted daemon was recycled and the saved session parked. */
export type ConvergeVerdict =
  | "adopted"
  | "no-survivors"
  | "recycled"
  /** The connection came back and the post-converge work did NOT finish — the
   *  heal's arm, and the reason it exists: at boot an unfinished reconcile is
   *  answered by recycling the daemon, which mid-session would destroy the
   *  session the heal was invoked to save. So the heal reports instead, and its
   *  caller keeps trying. Never announced: a link whose sensors are still down is
   *  not one the user should be told was restored. */
  | "incomplete";

/** WHY a converge did not adopt — which decides whether kolu restores the saved
 *  session by itself. `kolu-replaced-it`: a kaval WAS running and this converge
 *  replaced it (a contract or build skew recycled it, or the fail-closed arm
 *  below did), so every program in it ended because of kolu. `none-was-running`:
 *  nothing was there to replace (a cold start, a machine restart), or nothing
 *  usable was bound — the person decides, through the restore card. */
export type NotAdoptedWhy = "none-was-running" | "kolu-replaced-it";

/** One converge's outcome, read for the session: adopted, or why not. */
export type ConvergeReading =
  | { readonly kind: "adopted" }
  | { readonly kind: "not-adopted"; readonly why: NotAdoptedWhy };

/** THE ONE READING of a converge outcome for the saved session — exhaustive, so
 *  an outcome the supervisor grows stops this compiling. Adoption is exactly
 *  the supervisor's own `outcomeAdopted` rule (a bound resident is adopted);
 *  what it adds is WHY a not-adopted outcome was not: a bind that SPAWNED FRESH
 *  after a recycle or a drain replaced a kaval that was running. Exported for
 *  `reconcileConverged.test.ts`. */
export function readConvergence(outcome: ConvergenceOutcome): ConvergeReading {
  switch (outcome.kind) {
    case "adopted":
    case "adopted-stale":
      return { kind: "adopted" };
    case "not-adopted":
    case "spawned-fresh":
    case "refused":
      return { kind: "not-adopted", why: "none-was-running" };
    case "recycled":
    case "drained-replacing":
      switch (outcome.bind.kind) {
        case "adopted-resident":
          return { kind: "adopted" };
        case "spawned-fresh":
          return { kind: "not-adopted", why: "kolu-replaced-it" };
        case "refused-or-failed":
          return { kind: "not-adopted", why: "none-was-running" };
        default: {
          const unknownBind: never = outcome.bind;
          throw new Error(`unhandled bind: ${JSON.stringify(unknownBind)}`);
        }
      }
    case "mismatch-reported":
      // The running daemon was reported, not replaced.
      return outcome.bind.kind === "adopted-resident"
        ? { kind: "adopted" }
        : { kind: "not-adopted", why: "none-was-running" };
    default: {
      const unknownOutcome: never = outcome;
      throw new Error(`unhandled outcome: ${JSON.stringify(unknownOutcome)}`);
    }
  }
}

/** What a converge owes the saved session, per outcome. Its own two-key type
 *  rather than the whole `ensureLocalEndpoint` opts bag, so what this step reads
 *  is what its signature says. */
export interface ConvergeHooks {
  /** Run after the converge ADOPTED a surviving daemon — reconcile its live PTYs
   *  against the saved session. */
  onAdopted?: Effect.Effect<void, unknown>;
  /** Run on the NO-SURVIVOR outcome (a fresh / recycled daemon), OR after a
   *  failed adoption forces the fail-closed recycle, told {@link NotAdoptedWhy}:
   *  kolu restores the saved session itself when kolu replaced the kaval, and
   *  PARKS it for the restore card otherwise (W1.R6). */
  onNotAdopted?: (why: NotAdoptedWhy) => void;
  /** What a FAILED `onAdopted` means here. Stated by the caller because the two
   *  callers mean opposite things by it, and the wrong default is destructive
   *  either way (juspay/kolu#2184):
   *
   *  - `recycle` (the BOOT) — an unfinished reconcile may have left PTYs kolu
   *    never registered, so the daemon is replaced and the session parked. Fail
   *    closed against invisible live terminals.
   *  - `report` (a HEAL) — every live PTY already has an entry, so there is no
   *    hidden-terminal hazard to fail closed against, and recycling would kill
   *    the session the heal exists to preserve. Report `incomplete` and let the
   *    caller retry.
   *
   *  Required rather than defaulted: a default is how the heal would silently
   *  inherit the boot's answer, which is the class of bug this whole file has
   *  now been bitten by twice. */
  onAdoptFailure: "recycle" | "report";
}

/** What a HEAL owes the saved session — never the boot's answers. Its adopt
 *  arm re-wires the taps of terminals padi already holds (`onHealed`); a failed
 *  re-wire is reported for the next attempt; and a heal that did NOT adopt
 *  PARKS the session, whatever the converge says why.
 *
 *  Parks even when the heal's converge replaced the kaval (`kolu-replaced-it`):
 *  a heal is a repair of a link nobody touched, and the sentence its recovery
 *  stamps (`lost-on-reconnect`) offers the session for restore — the restore
 *  card. Restoring by itself is what a boot does when kolu chose the restart;
 *  a heal that ran the boot's hook would restore under that sentence, and set
 *  the boot's `replaced-at-start` notice on a process long past its start. */
export const healConvergeHooks = (heal: {
  readonly onHealed: Effect.Effect<void, unknown>;
  readonly park: () => void;
}): ConvergeHooks => ({
  onAdopted: heal.onHealed,
  onAdoptFailure: "report",
  onNotAdopted: () => heal.park(),
});

/**
 * Converge this endpoint and settle its post-converge hooks, as the endpoint's
 * owner.
 *
 * Takes only the endpoint: `adopted` is read from THIS converge's own outcome,
 * so converging one endpoint and reconciling another is unspellable. The claim
 * is taken HERE, around the whole verb, because the fail-closed arm below
 * replaces the daemon — see {@link withConvergeClaim} for why claiming it again
 * further in would deadlock a heal against itself.
 */
export function convergeAndReconcile<C, I, M>(
  ep: Endpoint<C, I, M>,
  hooks: ConvergeHooks,
): Effect.Effect<ConvergeVerdict, unknown> {
  return withConvergeClaim(
    Effect.gen(function* () {
      const outcome = yield* converge(ep);
      return yield* reconcileConverged(ep, readConvergence(outcome), hooks);
    }),
  );
}

/** What the converge above owes the saved session, given what it settled on.
 *  Private: the reading is only ever this endpoint's own converge outcome, and
 *  a caller that could pass its own could reconcile against a verdict from
 *  somewhere else. */
function reconcileConverged<C, I, M>(
  ep: Endpoint<C, I, M>,
  reading: ConvergeReading,
  hooks: ConvergeHooks,
): Effect.Effect<ConvergeVerdict, unknown> {
  return Effect.gen(function* () {
    if (reading.kind === "not-adopted") {
      // Fresh / recycled — no survivors. Restore or park, by why (W1.R6).
      hooks.onNotAdopted?.(reading.why);
      return "no-survivors" as const;
    }
    const reconcile = hooks.onAdopted;
    if (reconcile === undefined) return "adopted" as const;
    return yield* Effect.catchCause(
      Effect.as(reconcile, "adopted" as const),
      (cause) =>
        Effect.gen(function* () {
          if (hooks.onAdoptFailure === "report") {
            // The HEAL's arm. The connection is back; the work that rides on it
            // is not done. Say exactly that and leave everything standing — the
            // terminals are alive, their entries are intact, and the caller's
            // next attempt re-runs this. Recycling here would be the destruction
            // the whole arm exists to prevent, and reporting `adopted` would end
            // the retry loop over terminals whose taps are still dead.
            log.error(
              { err: Cause.squash(cause) },
              "link heal re-connected but could not finish re-wiring — leaving every terminal standing; the next attempt retries",
            );
            return "incomplete" as const;
          }
          // Reconciliation failed AFTER we adopted the survivor's connection — the
          // daemon is connected but holds PTYs kolu may not have registered (F3).
          // Fail CLOSED: recycle the daemon (kill + spawn fresh) so those hidden
          // PTYs are destroyed and the user's saved session falls back to the
          // restore card, rather than leaving invisible live terminals behind it.
          log.error(
            { err: Cause.squash(cause) },
            "surviving-session reconciliation failed — recycling the adopted daemon",
          );
          // This recycle kills and respawns, and the healer (armed by the
          // `degraded` the kill itself emits) must not converge into the gap. It
          // takes NO claim of its own: it runs inside the claim the verb above
          // took — at boot the restart claim, during a heal the heal's own. A
          // second claim here would wait on the very heal that is running it
          // (#2184).
          requireEndpointClaim("the fail-closed recycle");
          yield* recycle(ep, destructiveRecycleSteps());
          // The recycle spawned a FRESH daemon over one kolu had adopted —
          // nothing live survives now, and kolu is why.
          hooks.onNotAdopted?.("kolu-replaced-it");
          return "recycled" as const;
        }),
    );
  });
}

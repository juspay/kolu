/** Effect Schemas + pure helpers for forge-neutral PR metadata — and the
 *  GENERIC result/provider shapes that name no forge.
 *
 *  The wire vocabulary every forge adapter speaks: `PrInfo` (the resolved PR)
 *  and `PrResult` (the resolution state machine), generic over the failure
 *  `source` so this leaf enumerates no forge. A concrete adapter (kolu-github)
 *  owns its own `*UnavailableSchema` in its own `./schemas` subpath; the app
 *  (kolu-common) composes the CLOSED, exhaustively-matchable
 *  `PrUnavailableSource` union and pins `PrResult` to it.
 *
 *  This is the same generic-shape-in-leaf / closed-union-in-app split anyagent
 *  makes: `AgentInfoShape { kind: string; … }` lives in the anyagent leaf
 *  (naming no agent), each agent owns its `*InfoSchema`, and `AgentInfoSchema`
 *  — the discriminated union — composes in kolu-common's surface. Here
 *  `PrUnavailableSourceBase { provider: string; code: string }` is the generic
 *  base, the gh arm lives in kolu-github, and the closed union composes in the
 *  app. A new forge's arm joins that app-side union; this leaf never changes.
 *
 *  Browser-safe: effect + ts-pattern only, no node APIs. Adapters implement
 *  `ForgeAdapter<S>` against these shapes and never import each other. */

import { Effect, Schema } from "effect";
import { match, P } from "ts-pattern";

// --- PR info ---

export const CheckStatusSchema = Schema.Literals(["pending", "pass", "fail"]);
export type CheckStatus = typeof CheckStatusSchema.Type;

export const PrStateSchema = Schema.Literals(["open", "closed", "merged"]);
export type PrState = typeof PrStateSchema.Type;

/** GitHub's `PullRequestReviewDecision`, carried verbatim — a consumer
 *  predicates on gh's own values (`APPROVED` / `CHANGES_REQUESTED` /
 *  `REVIEW_REQUIRED`) rather than a friendlier vocabulary. `null` is gh's
 *  own "no decision" (no reviews yet, or reviews not required). */
export const ReviewDecisionSchema = Schema.Literals([
  "APPROVED",
  "CHANGES_REQUESTED",
  "REVIEW_REQUIRED",
]);
export type ReviewDecision = typeof ReviewDecisionSchema.Type;

/** GitHub's `MergeStateStatus`, carried verbatim — a consumer predicates
 *  on gh's own values rather than a friendlier vocabulary. The members
 *  are the GraphQL enum as `gh pr view --json mergeStateStatus` returns
 *  them. */
export const MergeStateStatusSchema = Schema.Literals([
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
]);
export type MergeStateStatus = typeof MergeStateStatusSchema.Type;

/** Per-check entry of the PR's CI rollup. The dock pip's tooltip lists
 *  these so a reviewer sees which specific gate is red without opening
 *  the PR. `name` is the check's name as the forge reports it (e.g.
 *  `ci::biome@x86_64-linux`). */
export const CheckRunSchema = Schema.Struct({
  name: Schema.String,
  outcome: CheckStatusSchema,
});
export type CheckRun = typeof CheckRunSchema.Type;

export const PrInfoSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  /** PR state: open, closed, or merged. */
  state: PrStateSchema,
  /** Combined CI status: pending, pass, or fail. Null if no checks configured. */
  checks: Schema.NullOr(CheckStatusSchema),
  /** Per-check breakdown — same data `checks` rolls up. Empty when no
   *  checks are configured. The decoding default is rolling-deploy
   *  tolerance: an older server emitting payloads without this field still
   *  parses on a newer client. `withDecodingDefaultKey` (not
   *  `optionalKey` + it) is deliberate — it makes the key optional on the
   *  ENCODED side only, so decoded `PrInfo` still always carries
   *  `checkRuns` — wrapping in `optionalKey` as well would wrongly make it
   *  optional on the decoded side too. Encoding
   *  passes the value through (never omits), so a fresh server's payload
   *  is byte-identical to what it emitted before. */
  checkRuns: Schema.Array(CheckRunSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  /** Review decision as gh reports it. Decoding default is rolling-deploy
   *  tolerance — same spelling as `checkRuns`: an older server emitting
   *  payloads without this field still parses on a newer client.
   *  `withDecodingDefaultKey` (not `optionalKey` + it) keeps the key
   *  required on the decoded side. Encoding never omits. */
  reviewDecision: Schema.NullOr(ReviewDecisionSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** Merge state as gh reports it — or `null`, "this reading carries no
   *  merge state": a payload from a sender older than the field, the
   *  rolling-deploy tolerance `headSha` spells below. Kept apart from gh's
   *  own `UNKNOWN` ("not worked out yet"), which is an answer a consumer
   *  waits out, while `null` is a sender that will never say. Encoding never
   *  omits. */
  mergeStateStatus: Schema.NullOr(MergeStateStatusSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** THE COMMIT THE REST OF THIS VALUE IS ABOUT — the PR's head oid, as the
   *  forge spells it. The one field that makes a check reading comparable
   *  with another: `checks` alone says "pending" for two different pushes,
   *  and a consumer that keeps a history of check states cannot otherwise
   *  tell a re-read of the old commit from the new one's first run
   *  (juspay/kolu#2376 — two terminals in one worktree wrote 430 events
   *  ping-ponging between their two readings of ONE pull request).
   *
   *  It belongs in the VALUE rather than beside it as a fetch time because
   *  it only moves on a push: `prResultEqual` compares it, so it rides the
   *  existing dedup instead of republishing every terminal's PR metadata on
   *  every poll, which is what a stamp of when the answer was read would do.
   *
   *  `null` is "this reading carries no head" — a payload from a daemon
   *  older than this field, which is the same rolling-deploy tolerance
   *  `checkRuns` and `reviewDecision` spell above. Never a guess. */
  headSha: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** Whether the PR is a DRAFT, as the forge says it. Required, with no
   *  decoding default: a draft is a fact a consumer acts on (a draft cannot
   *  merge, whatever `mergeStateStatus` says — GitHub retired its `DRAFT`
   *  merge state in favour of this field and now works the merge state out
   *  as if the PR were ready), so a reading that does not say is refused,
   *  never guessed. */
  isDraft: Schema.Boolean,
  /** WHEN THE PR STOPPED BEING OPEN — merged or closed — as the forge spells
   *  the instant (ISO 8601). `null` while it is open, and for a reading from
   *  a sender older than the field: the rolling-deploy tolerance `headSha`
   *  spells above. A merged or closed reading without it says nothing about
   *  when. Encoding never omits. */
  closedAt: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
});
export type PrInfo = typeof PrInfoSchema.Type;

/** Fold per-check outcomes into one combined status — the rule every forge
 *  shares: `fail` is terminal (one red gate fails the rollup), `pending` is
 *  sticky until something fails, `pass` only when every check passed. Returns
 *  `null` for an empty list (no checks configured). Each adapter maps its
 *  forge's raw check vocabulary to `CheckStatus` and hands the list here, so
 *  this combine logic lives once in the leaf rather than once per adapter. */
export function foldCheckOutcomes(
  outcomes: readonly CheckStatus[],
): PrInfo["checks"] {
  if (outcomes.length === 0) return null;
  let worst: CheckStatus = "pass";
  for (const outcome of outcomes) {
    if (outcome === "fail") return "fail";
    if (outcome === "pending") worst = "pending";
  }
  return worst;
}

// --- Generic unavailable source + PrResult ---

/** The generic failure source the kernel knows: a provider tag + its code.
 *  The CLOSED, exhaustively-matchable union over concrete adapters is composed
 *  in the app (kolu-common), exactly as AgentInfoSchema composes the per-agent
 *  schemas — the leaf names no forge. */
export type PrUnavailableSourceBase = { provider: string; code: string };

/** PR resolution state, generic over the failure `source`.
 *
 *  Decomplects distinct conditions that `PrInfo | null` used to
 *  collapse into one value:
 *    pending     — resolver is running (or stale after a branch change)
 *    ok          — resolver succeeded; a PR exists for this branch
 *    absent      — resolver succeeded; no PR for this branch (expected case)
 *    unsupported — kolu has no PR adapter for this repo's remote (a non-GitHub
 *                  forge, an unrecognized host, or no remote at all), so no
 *                  resolver ran. A distinct state, NOT `absent`: "no adapter for
 *                  this remote" and "this branch has no PR" are different facts,
 *                  and folding one onto the other would make them
 *                  indistinguishable (and let a non-GitHub remote be misread as a
 *                  `gh` failure). Renders nothing, like `absent` — but honestly,
 *                  by a dispatch decision at the knowing endpoint rather than a
 *                  guessed classification of a tool's stderr.
 *    unavailable — resolver couldn't run; `source` carries the provider +
 *                  typed failure code, and the display reason is derived in
 *                  the app (kolu-common's `reasonForSource`).
 *
 *  The UI needs to distinguish "absent" (nothing to show) from "unavailable"
 *  (show a warning with recovery instructions). Keeping the provenance in
 *  the same field as the value avoids a sibling-flag invariant.
 *
 *  Generic over `S extends PrUnavailableSourceBase` so this leaf names no
 *  forge: a concrete adapter instantiates it at its own tagged source
 *  (`PrResult<GhUnavailableSource>`), and the app pins it to the CLOSED
 *  union (the `PrResultSchema`-inferred type in kolu-common). The wire
 *  schema lives in the app for the same reason `AgentInfoSchema` does.
 *
 *  Analogous schemas for git/agent/foreground are not introduced yet — their
 *  failure modes don't currently surface as user-actionable warnings. If they
 *  do, mirror this shape per-provider rather than inventing a cross-cutting
 *  status registry (see PR description for juspay/kolu#148). */
export type PrResult<
  S extends PrUnavailableSourceBase = PrUnavailableSourceBase,
> =
  | { kind: "pending" }
  | { kind: "ok"; value: PrInfo }
  | { kind: "absent" }
  | { kind: "unsupported" }
  | { kind: "unavailable"; source: S };

/** Extract the `PrInfo` when `kind === "ok"`, else `null`.
 *  Lets SolidJS `<Show when={prValue(meta.pr)}>` work without tripping on the
 *  object-truthy trap (every variant is a non-null object). */
export function prValue<S extends PrUnavailableSourceBase>(
  pr: PrResult<S>,
): PrInfo | null {
  return pr.kind === "ok" ? pr.value : null;
}

/** Single source of truth for the `#123 Title` PR label used in
 *  notification text, tooltips, and any other plain-string surface. */
export function prLabel(pr: PrInfo): string {
  return `#${pr.number} ${pr.title}`;
}

/** Compare two PR resolution states for equality — the dedup gate
 *  `subscribePr` runs before every emit. Generic over the source: the body
 *  only compares `source.provider`/`source.code` (strings), so one
 *  implementation serves every concrete adapter and the closed app union. */
export function prResultEqual<S extends PrUnavailableSourceBase>(
  a: PrResult<S>,
  b: PrResult<S>,
): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  // `a.kind === b.kind` from here on, so each arm safely narrows `b` to `a`'s
  // variant. Matched exhaustively (not a `kind`-cascade with a bare
  // `return true` tail) so a future payload-bearing PrResult variant is a
  // compile error here — without it, a new variant would fall through to
  // always-equal and the dedup gate would swallow every update to it
  // invisibly.
  return (
    match(a)
      .with({ kind: "ok" }, (a) => {
        const bv = (b as Extract<PrResult<S>, { kind: "ok" }>).value;
        return (
          a.value.number === bv.number &&
          a.value.title === bv.title &&
          a.value.url === bv.url &&
          a.value.state === bv.state &&
          a.value.checks === bv.checks &&
          checkRunsEqual(a.value.checkRuns, bv.checkRuns) &&
          a.value.reviewDecision === bv.reviewDecision &&
          a.value.mergeStateStatus === bv.mergeStateStatus &&
          // A PUSH IS A CHANGE even when every other field reads the same:
          // the new commit's checks start out `pending` exactly as the old
          // one's did, and a consumer keeping a history of check states has
          // only this to tell the two apart.
          a.value.headSha === bv.headSha &&
          // MARKING A PR READY often moves nothing else: without this, the
          // dedup gate swallows the one change a consumer waits for.
          a.value.isDraft === bv.isDraft &&
          // WHEN IT ENDED is part of the reading: a merged PR's closing time
          // is what tells a work whether it was open during that work.
          a.value.closedAt === bv.closedAt
        );
      })
      .with({ kind: "unavailable" }, (a) => {
        // Compare the tagged source: provider + code. Both are the typed
        // discriminators; the display reason derives from them via
        // `reasonForSource` and doesn't need its own comparison.
        const bs = (b as Extract<PrResult<S>, { kind: "unavailable" }>).source;
        return a.source.provider === bs.provider && a.source.code === bs.code;
      })
      // "pending", "absent", and "unsupported" have no payload — kind equality
      // (already checked) is enough.
      .with({ kind: P.union("pending", "absent", "unsupported") }, () => true)
      .exhaustive()
  );
}

/** Shallow per-element equality for the per-check breakdown. Same length
 *  + same `(name, outcome)` in the same order. Same order is fine
 *  because adapters preserve the order the forge returns — re-fetches
 *  with no real change produce the same sequence, so a `===`-style
 *  identity check survives ordinary polling without false positives. */
function checkRunsEqual(
  a: readonly CheckRun[],
  b: readonly CheckRun[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (ai, i) => ai.name === b[i]?.name && ai.outcome === b[i]?.outcome,
  );
}

# @kolu/solid-test-setup

The vitest setup file for every Solid DOM test project in this repository. It
makes three facts loud:

- **The tests run on Solid's development build.** It throws at load if
  `OBSERVE` from `solid-js` is undefined, which is what the production build
  answers.
- **A Solid dev diagnostic fails the test that raised it, with one named
  exception.** It subscribes to `OBSERVE.diagnostics` and throws from
  `afterEach` with every event the test produced — strict reads, writes in
  owned scopes, cleanups in forbidden scopes, any code — at any severity, and
  at none. The single exception is an `EFFECT_RELAY_TEAR` graded `info` whose
  RELAYING EFFECT is on the shared ledger `MEASUREMENT_RELAY_TEARS`
  (`kolu-common/solidDiagnostics`): a measurement of layout, focus or time,
  which has no repair — it is printed as advisory and fails nothing. Neither
  `info` nor the code is a blanket pass: an `info` relay tear whose relay is
  NOT on the ledger fails (a write deferred out of its flush earns exactly
  that grade, because Solid grades by the apply arm's arity, not by what it
  reads), `EFFECT_WRITES_OWN_SOURCE` is `info` for a two-effect cycle, and
  `FALLBACK_FLASH` and `OPTIMISTIC_REVERTED` always are.
- **The attribution engine is held for the whole worker, and again for each
  test.** The 19 codes it raises are off until something calls
  `attribution.enable()`, so the worker-long hold is taken at load — before
  the test file's own modules evaluate, which is where kolu's module-scope
  owned scopes compute. The per-test hold in `beforeEach` stacks on top of it:
  `enable()` resets the engine's windows on EVERY hold, so a finding that
  reports a subject once (`IMMUTABLE_UPDATE_IN_STORE`, once per store path)
  starts each test having said nothing, while the engine itself stays
  installed between tests.

```ts
// vitest.config.ts, in the DOM project
import { SOLID_INLINE_DEPS } from "@kolu/solid-test-setup/vitest";

test: {
  environment: "happy-dom",
  setupFiles: ["@kolu/solid-test-setup/setup"],
  server: { deps: { inline: [...SOLID_INLINE_DEPS] } },
}
```

It has four entries:

- `./setup` (`src/setup.ts`): the setup file above. It also exports
  `takeSolidDiagnostics()`, which takes the raised diagnostics off the
  collector so `afterEach` no longer throws with them — the seam for a test
  that judges a frame itself. What it is taken for is an ASSERTION over the
  whole drain, mapped so the grade shows (`[severity] CODE message`) and
  `toEqual([])` when the frame is clean, `info` included; a frame that
  genuinely raises something pins exactly what it may hold. Never a bare
  `takeSolidDiagnostics();`, which throws the frame away, and never a
  `.filter(…)` that keeps one code and drops the rest. `diagnosticLine(event)`
  is the mapping to use: `[severity] CODE message`, except that a relay tear
  reads `[severity] EFFECT_RELAY_TEAR <relay> wrote <wrote>`, so a frame that
  measures (a ledgered `MEASUREMENT_RELAY_TEARS` relay) is pinned by name
  without pinning Solid's prose. At the end of a test nothing needs taking:
  the setup's `afterEach` judges what is left.
- `./vitest` (`src/vitest.ts`): `SOLID_INLINE_DEPS`, the specifiers Solid
  ships itself under, which every DOM project must inline so the test and
  Solid share one reactive core; and `SOLID_INLINE_DEPS_SCHEDULED`, the same
  list plus `@solid-primitives/scheduled`.
- `./attribution` (`src/attribution.ts`): `SOLID_ATTRIBUTION_OPTIONS`, the one
  set of attribution options every kolu lane judges by — shared with the
  client's `solid-dev` build (`packages/client/src/solidDiagnosticsExpose.ts`),
  so a finding is never red here and silent in the browser. Judged: the
  runtime's own always-on codes, plus ten of the engine's —
  `EFFECT_WRITES_OWN_SOURCE`, `EFFECT_RELAY_TEAR`,
  `IMMUTABLE_UPDATE_IN_STORE`, `UNSTABLE_LIST_IDENTITY`, `FALLBACK_FLASH`,
  `OPTIMISTIC_REVERTED`, `GRAPH_GROWTH`, `ABANDONED_FLIGHTS`,
  `WIDE_SCOPE_DEPS` and `UNSTABLE_MEMO_OUTPUT` — and `HUGE_FAN_OUT` at the
  engine's lower 250-subscriber threshold. Off are the nine the clock
  decides: `HOT_SCOPE_RERUNS`, `HOT_SCOPE_FANOUT`, `HOT_SCOPE_TIME`,
  `WASTED_RECOMPUTE`, `SILENT_HOLD`, `UNTRACKED_ASYNC_HANDLER`, `LONG_HOLD`,
  `ASYNC_WATERFALL` and `STACKED_HOLDS`.
- `./fakes` (`src/fakes.ts`): the platform surfaces happy-dom does not lay
  out, faked once, underneath every library. `installResizeObserver()` puts a
  recording `ResizeObserver` on the global and returns a world that answers
  which elements are observed, lays an element out at a size, and delivers
  that size to the observers holding it — observed first, sized after, as a
  browser orders it. A laid-out element carries TWO boxes, as a real one
  does: `setSize(el, { width, height })` is the CONTENT box (`contentRect`,
  `contentBoxSize`, `clientWidth`), and the optional `borderWidth` /
  `borderHeight` are the BORDER box around it (`borderBoxSize`,
  `getBoundingClientRect`, `offsetWidth`), defaulting to the content box. A
  padded element measured through the wrong box is then as wrong here as in
  the browser. The observe-time `box` option is accepted and ignored, as the
  platform allows: it picks which box NOTIFIES, and every entry carries all
  of them. `installDocumentFonts()` gives the document a `fonts`
  whose `load` resolves at once. A test fakes the platform here and never
  replaces `createResizeObserver`, `createElementSize` or another primitive
  with a double: the real primitive reads its target at creation, and only a
  fake beneath it keeps that timing.

It is a dev dependency of every package with Solid DOM tests.

The running app gets the same check from the e2e lane `ci::e2e-solid-dev`
(see `packages/tests/support/solidDevBuild.ts`).

## What not to break

- Never widen the advisory list by hand, and never filter on severity alone.
  The one advisory shape is a relay tear named on the shared ledger
  `MEASUREMENT_RELAY_TEARS` (`packages/common/src/solidDiagnostics.ts`), which
  both predicates read — `isAdvisorySolidDiagnostic` here (`src/setup.ts`) and
  its e2e twin `isAdvisoryDiagnostic`
  (`packages/tests/support/solidDevBuild.ts`) — so a finding is never advisory
  in one lane and red in the other. A new row is a decision: name the relaying
  effect, the node it writes, and the fact outside the graph (layout, focus,
  time) that makes the reading underivable. A diagnostic that should not fail
  a test is otherwise a defect in the code that raised it.
- Load it only in DOM projects. A Node project gets Solid's server build, where
  `OBSERVE` is undefined, and this file would rightly refuse it.

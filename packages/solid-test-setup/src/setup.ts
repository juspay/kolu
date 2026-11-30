/**
 * The vitest setup file every Solid DOM test project loads
 * (`setupFiles: ["@kolu/solid-test-setup/setup"]`).
 *
 * Three facts, all loud:
 *
 *   1. **The tests run on Solid's DEVELOPMENT build.** `OBSERVE` is exported
 *      only by `solid-js`'s dev and observe builds (`types/index.d.ts`:
 *      `OBSERVE: Observe | undefined`); `@solidjs/vite-plugin` resolves the
 *      `development` condition under vitest. If a config ever resolves the
 *      production build, this throws at load instead of every diagnostic below
 *      going silent.
 *   2. **A NAMED LIST decides what fails, not Solid's grade.** Every event
 *      on `OBSERVE.diagnostics` (`@solidjs/signals` 2.0.4
 *      `dist/types/core/dev.d.ts`, `Diagnostics.subscribe`) — a strict read,
 *      a write in an owned scope, a cleanup in a forbidden scope, any code —
 *      is collected, and the test's `afterEach` throws with every one that is
 *      not advisory. ADVISORY IS ONE SHAPE: an `EFFECT_RELAY_TEAR` graded
 *      `info` whose relaying effect is on the shared ledger
 *      (`MEASUREMENT_RELAY_TEARS`, `kolu-common/solidDiagnostics`, read by
 *      the e2e lane's judge too) — a measurement of layout, focus or time,
 *      which has no repair. It is printed and fails nothing. Every OTHER
 *      finding fails at ANY grade, `info` included: an UNLISTED relay tear
 *      (Solid grades a deferred write `info` exactly as it grades a
 *      measurement), `EFFECT_WRITES_OWN_SOURCE` `info` for a two-effect
 *      cycle, `FALLBACK_FLASH`/`OPTIMISTIC_REVERTED` `info` always, and an
 *      event carrying no grade at all. A new advisory is a decision, not a
 *      default: it needs its own row in that ledger, with the fact outside
 *      the graph that it reads named.
 *   3. **The attribution tier is switched on too, once per test.** 19 of
 *      Solid's codes — the feedback family, `EFFECT_WRITES_OWN_SOURCE` among
 *      them — are raised by the attribution ENGINE, which the plain
 *      development build leaves uninstalled: without `attribution.enable()`
 *      those codes cannot fire at all, whatever the test does. A dev server
 *      installs it through `@solidjs/web`'s performance tracks
 *      (`enablePerformanceTracks` → `attribution.enable()`), and
 *      `@solidjs/vite-plugin` injects that only for `vite serve` — so under
 *      vitest the engine is this file's to hold open.
 *
 *      TWO HOLDS, both of them this file's. One is taken at LOAD and never
 *      released, so the engine is installed while the test file's own
 *      modules evaluate — kolu has module-scope owned scopes that compute at
 *      import, and a diagnostic they raise is judged only if the engine was
 *      on before they ran. The other is taken in `beforeEach` and released
 *      in `afterEach`, because several findings remember what they have
 *      already said and only `enable()` (or the last release) forgets it:
 *      `IMMUTABLE_UPDATE_IN_STORE` is once per store path
 *      (`@solidjs/signals` 2.0.4 `dev.attribution.js:1348,1385`), so without
 *      the per-test hold the second test in a file to write that path the
 *      wrong way would pass. Stacking works because `enable()` resets that
 *      memory on EVERY hold while the engine stays installed until the last
 *      one is released (`dev.attribution.js:3232-3237,3126`).
 *
 *      WHICH CODES THE LANE GATES ON is `SOLID_ATTRIBUTION_OPTIONS`
 *      (`kolu-common/solidDiagnostics`), shared with the `solid-dev` build so
 *      both judge the same set. The ten engine codes that are on, the nine
 *      that are off and the argument for each are enumerated THERE, once; the
 *      shape of it for this lane is that nothing timing a real wait is judged,
 *      so a test that waits on a real timer cannot fail for its fixture's
 *      delay. The engine's diagnostics reach the collector below unchanged:
 *      it emits on the SAME `OBSERVE.diagnostics` channel.
 */

import {
  isLedgeredMeasurementTear,
  SOLID_ATTRIBUTION_OPTIONS,
} from "kolu-common/solidDiagnostics";
import { type DiagnosticEvent, OBSERVE } from "solid-js";
import { type AttributionOptions, attribution } from "solid-js/attribution";
import { afterAll, afterEach, beforeEach } from "vitest";

if (OBSERVE === undefined) {
  throw new Error(
    "@kolu/solid-test-setup: solid-js resolved to its PRODUCTION build (OBSERVE is undefined). " +
      "Solid tests must run on the development build, where its diagnostics exist — " +
      "load @solidjs/vite-plugin in this vitest config and give the project a DOM environment.",
  );
}

/** One diagnostic, with the stack at the moment Solid raised it: `ownerPath`
 *  names the owner, the stack names the line in the code under test. */
type Raised = { event: DiagnosticEvent; stack: string };

let raised: Raised[] = [];

// SUBSCRIBED BEFORE THE ENGINE IS ENABLED, and before the test file itself is
// evaluated: vitest runs this setup file first, so a diagnostic raised while
// the test file's own modules load — kolu has module-scope owned scopes that
// compute at import — lands in this array like any other.
OBSERVE.diagnostics.subscribe((event) => {
  raised.push({ event, stack: new Error().stack ?? "" });
});

// SOLID'S OWN TYPE, APPLIED TO THE SHARED SET. `kolu-common` holds the judged
// options for both lanes and takes no Solid dependency to do it — the
// diagnostic fields beside them are declared structurally for the same
// reason — so the key check lives in this lane, which has `solid-js`. The
// `Record` half is what does the work: assignment alone accepts a key Solid
// does not have, while an extra key here resolves to `never` and stops
// compiling, so an option renamed or dropped by a Solid release cannot go on
// silently judging nothing.
const JUDGED_OPTIONS: AttributionOptions &
  Record<
    Exclude<keyof typeof SOLID_ATTRIBUTION_OPTIONS, keyof AttributionOptions>,
    never
  > = SOLID_ATTRIBUTION_OPTIONS;

// THE WORKER-LONG HOLD, taken at load so the engine is already installed
// while the test file's modules evaluate. Never released: the file's last
// `afterEach` must not uninstall the engine, and the worker exits with it.
attribution.enable(JUDGED_OPTIONS);

// THE PER-TEST HOLD, stacked on top of the worker-long one. It is what makes
// every finding that remembers what it has already said start each test
// having said nothing: `enable()` calls `resetWindows()` on EVERY hold
// (`@solidjs/signals` 2.0.4 `dev.attribution.js:3232-3237`), which clears
// `immutableReported` and the rest (`:3126`), while the engine itself stays
// installed until the last hold is released. Both holds pass the same
// options, so the merge of the two is that same set.
let release: (() => void) | undefined;

beforeEach(() => {
  release = attribution.enable(JUDGED_OPTIONS);
});

/**
 * The diagnostics raised so far, TAKEN off the collector so the `afterEach`
 * below no longer has them to throw with: the seam for a test that judges a
 * frame itself — this package's own tests, which provoke a diagnostic on
 * purpose, and any case whose subject is what one frame raised.
 *
 * WHAT IT IS TAKEN FOR IS AN ASSERTION, never a discard and never a filter.
 * `takeSolidDiagnostics();` on its own throws away exactly the frame the
 * caller stopped trusting — a mount, most often, which is where a
 * ref-before-mount tear shows — and `takeSolidDiagnostics().filter(…)` keeps
 * one code and drops the rest just as quietly. Every call site ends in
 * `expect(…).toEqual([…])` over the WHOLE drain, mapped so the grade is in
 * the string (`[severity] CODE message`), `info` included; a frame that
 * genuinely raises something pins exactly what it may hold. And at the END of
 * a test nothing needs taking at all: the `afterEach` here already judges
 * what is left.
 */
export function takeSolidDiagnostics(): DiagnosticEvent[] {
  const events = raised.map(({ event }) => event);
  raised = [];
  return events;
}

/**
 * ONE DRAINED FINDING AS A LINE A TEST CAN PIN WHOLE: `[severity] CODE
 * message`, except a relay tear, which is named by what identifies it on the
 * ledger — `[severity] EFFECT_RELAY_TEAR <relay> wrote <wrote>` — so a frame
 * that measures can be asserted exactly ("one close, one
 * `createPresence.exit` tear") without pinning Solid's prose for it. Nothing
 * is dropped: a test maps the WHOLE drain through this and names every line
 * it may hold.
 */
export function diagnosticLine(event: DiagnosticEvent): string {
  const data = event.data as { relay?: unknown; wrote?: unknown } | undefined;
  if (
    event.code === "EFFECT_RELAY_TEAR" &&
    typeof data?.relay === "string" &&
    typeof data.wrote === "string"
  )
    return `[${event.severity}] EFFECT_RELAY_TEAR ${data.relay} wrote ${data.wrote}`;
  return `[${event.severity}] ${event.code} ${event.message}`;
}

function words({ event, stack }: Raised): string {
  return (
    `  [${event.severity ?? "(no severity)"}] [${event.code}] ${event.message}` +
    (event.ownerPath ? `\n    at ${event.ownerPath.join(" › ")}` : "") +
    (event.loc ? `\n    (${event.loc})` : "") +
    `\n    raised from:\n${stack.split("\n").slice(1).join("\n")}`
  );
}

/** Print the ledgered measurements, then throw with everything else. A run
 *  with ledgered findings alone prints and returns. */
function judge(events: Raised[], when: string): void {
  const advisory = events.filter(({ event }) =>
    isLedgeredMeasurementTear(event),
  );
  if (advisory.length > 0)
    console.info(
      `The measurement ledger names ${advisory.length} finding(s) ${when} — advisory, failing nothing:\n` +
        advisory.map(words).join("\n"),
    );
  const failures = events.filter(
    ({ event }) => !isLedgeredMeasurementTear(event),
  );
  if (failures.length === 0) return;
  throw new Error(
    `Solid raised ${failures.length} dev diagnostic(s) ${when}:\n` +
      failures.map(words).join("\n"),
  );
}

afterEach(() => {
  release?.();
  release = undefined;
  if (raised.length === 0) return;
  const events = raised;
  raised = [];
  // Load-time findings are still sitting here when the FIRST test ends, so
  // they fail that test; the wording covers both.
  judge(events, "during this test (or while this file's modules loaded)");
});

// A file whose modules raise a diagnostic and then run no test at all — or
// one raised after the last `afterEach` — has nothing else to fail.
afterAll(() => {
  if (raised.length === 0) return;
  const events = raised;
  raised = [];
  judge(events, "in this file outside any test");
});

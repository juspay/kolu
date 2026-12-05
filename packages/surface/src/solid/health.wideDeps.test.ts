/**
 * THE HEALTH FOLD'S CHUNK WIDTH, COUNTED — 100 and 300 live stream
 * subscriptions enrolled in one registry.
 *
 * A `useStream` subscription is a `createReactiveSubscription`, whose
 * `pending()` reads `stamp` and `framed`, short-circuits there while the row
 * is live, and reads on through `failed` and `ended` while it is pending;
 * `error()` adds `failed` again (`./createReactiveSubscription.ts:130-140`).
 * So a stream row costs THREE sources live and FOUR while pending, not the
 * two the fold assumed when it put 64 rows in a chunk. That arithmetic put a
 * 64-row chunk at 193 on live rows alone and over Solid's 200-source
 * `WIDE_SCOPE_DEPS` judge at eight pending rows inside it — the reported
 * break was 207 sources at 21 open tabs. Every row here is left pending, so
 * the measurement holds the four-source worst case.
 *
 * The count is MEASURED, not restated: an extra attribution hold lowers
 * `wideDeps` to 1 for this file, so the judge reports every computation's real
 * `depCount` instead of only the ones already over the bar. The assertion's
 * bar stays Solid's own 200 (`@solidjs/signals` 2.0.4
 * `dist/dev.attribution.js`, `wideDeps: 200`); raising the threshold or
 * lowering the bar is exactly what this test exists to refuse.
 *
 * The subscriptions are REAL — the framework's own primitive, a real owner,
 * a real fiber (`Stream.never`, so every row stays pending for the whole
 * test) — because a hand-shaped `HealthSource` undercounts the row by whoever
 * wrote the fixture. `streams` and not `cells`: the two-signal `createSubscription`
 * row is the cheap case the old 64-row chunk happened to fit.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Stream } from "effect";
import { createRoot, flush } from "solid-js";
import { attribution } from "solid-js/attribution";
import { describe, expect, it } from "vitest";
import { createReactiveSubscription } from "./createReactiveSubscription";
import { createSurfaceHealthRegistry } from "./health";

/** The judge's own bar, spelled once — Solid's development build raises
 *  `WIDE_SCOPE_DEPS` above 200 sources on one computation. */
const WIDE = 200;

/** The sizes that matter: 100 is past the first chunk, 300 is a fleet. */
const SIZES = [100, 300] as const;

interface Measured {
  /** `depCount` of every chunk memo the health fold built, in order. */
  readonly chunkDeps: number[];
  /** `[code, depCount]` of every source-reading health scope, chunks included. */
  readonly healthScopes: [string, number][];
  /** Every diagnostic code the whole run raised, not just health's. */
  readonly codes: string[];
}

/** Enrol `count` real stream subscriptions, read the fact once, and take the
 *  judge's own measurement of what each scope it built is subscribed to. */
function measure(count: number): Measured {
  // The extra hold only LOWERS the reporting threshold. `attribution` merges
  // holds per key toward the MORE DEMANDING value, and a key this hold leaves
  // unsaid resolves to the engine's default — which for the six cost checks is
  // "on". So the judged set from `kolu-common/solidDiagnostics` is restated
  // here verbatim; without it this hold would switch on the timing checks the
  // lane deliberately leaves off.
  const release = attribution.enable({
    log: false,
    hotRuns: false,
    hotTime: false,
    wastedRecompute: false,
    holds: false,
    longHolds: false,
    waterfalls: false,
    wideDeps: 1,
  });
  try {
    const dispose = createRoot((disposeRoot) => {
      const reg = createSurfaceHealthRegistry(() => true);
      for (let at = 0; at < count; at++) {
        reg.enroll(
          `document[${at}]`,
          createReactiveSubscription(
            () => at,
            () => Stream.never,
          ),
        );
      }
      // One reading is all it takes to build the fold; the flush is when a
      // memoised fact reports the roster the enrolments put in it.
      reg.health();
      flush();
      return disposeRoot;
    });

    dispose();
    // ONE drain: the first `take` is the whole frame, so a health node named
    // by any OTHER code is judged beside the width this test is about rather
    // than filtered out of it.
    const all = takeSolidDiagnostics();
    const health = all.filter((event) =>
      event.nodeName?.startsWith("surfaceHealth."),
    );
    return {
      chunkDeps: health
        .filter((event) => event.nodeName === "surfaceHealth.subs.chunk")
        .map(
          (event) =>
            (event.data as { depCount: number } | undefined)?.depCount ?? -1,
        ),
      healthScopes: health.map((event) => [
        event.code,
        (event.data as { depCount?: number } | undefined)?.depCount ?? -1,
      ]),
      codes: [...new Set(all.map((event) => event.code))],
    };
  } finally {
    release();
  }
}

describe("the health fold's width", () => {
  for (const count of SIZES) {
    it(`keeps every chunk under ${WIDE} sources at ${count} subscriptions`, () => {
      const measured = measure(count);
      // The measurement happened at all: one chunk memo per started chunk, each of which the judge reported with a real count.
      expect(measured.chunkDeps.length).toBeGreaterThan(0);
      expect(measured.chunkDeps.every((deps) => deps > 0)).toBe(true);
      // THE BAR: no scope the health fold built reads more than Solid's limit.
      expect(measured.healthScopes.filter(([, deps]) => deps >= WIDE)).toEqual(
        [],
      );
      // ...and nothing but the width judge fired, so a wide row cannot be
      // hidden behind another code's noise.
      expect(measured.codes).toEqual(["WIDE_SCOPE_DEPS"]);
    });
  }
});

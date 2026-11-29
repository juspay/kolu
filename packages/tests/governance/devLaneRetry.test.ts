/**
 * THE SOLID-DIAGNOSTICS LANE'S FIRST-ATTEMPT BAR, as two executable facts.
 *
 * `ci::e2e-solid-dev` runs the whole browser suite against a client built on
 * Solid's development runtime and fails any scenario whose pages raise a dev
 * diagnostic. A retry is the one thing that can hide one: the verdict is
 * thrown from an `After` hook on a per-attempt World, so a scenario that
 * raises a finding on attempt one and not on attempt two would pass. Two
 * gates close that, and this file is what keeps them closed:
 *
 *  1. **The lane retries nothing but one named scenario.** `cucumber.js`
 *     emits a `retryTagFilter` when `KOLU_E2E_SOLID_DEV=1`, and Cucumber's
 *     own `retriesForPickle` then gives the budget to matching pickles and 0
 *     to every other. Judged against the REAL suite — every pickle of every
 *     feature file — so a second tolerated scenario cannot appear without
 *     this failing.
 *  2. **A verdict raised on any attempt fails the scenario for good.**
 *     `SolidVerdictLedger` is the worker-long memory that survives the fresh
 *     World, keyed by pickle id because every attempt of one pickle runs in
 *     the same worker.
 *
 * The plain `ci::e2e` lane is unchanged: with no `KOLU_E2E_SOLID_DEV` the
 * config emits no filter, so its budget still applies to every scenario.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Pickle } from "@cucumber/messages";
import { SolidVerdictLedger } from "../support/solidDevBuild.ts";
import { readCurrentSuite } from "./inventory";

const packageRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/** CUCUMBER'S OWN RETRY ARITHMETIC, not a copy of it. `retriesForPickle` is
 *  internal — the package exports no subpath for it — so it is loaded by
 *  absolute path from the installed entry point. A rename upstream fails
 *  this file loudly, which is the point: the claim is about what Cucumber
 *  does, so nothing here may reimplement it. */
const require = createRequire(import.meta.url);
const cucumberLib = path.dirname(require.resolve("@cucumber/cucumber"));
const helpers: {
  retriesForPickle: (
    pickle: Pickle,
    options: { retry: number; retryTagFilter: string },
  ) => number;
} = require(path.join(cucumberLib, "runtime", "helpers.js"));

/** The scenario kolu#2440 tolerates, by name. */
const TOLERATED = "Tile chrome lights up with the Xyne badge";

/** The cucumber profile this repo's `pnpm test` runs, loaded with the
 *  environment a lane sets. The config reads `process.env` at module scope,
 *  so each load needs its own module instance — the query string is what
 *  gives it one. */
async function profile(env: Record<string, string | undefined>): Promise<{
  retry?: number;
  retryTagFilter?: string;
}> {
  const saved = new Map(
    Object.keys(env).map((key) => [key, process.env[key]] as const),
  );
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const url = new URL("../cucumber.js", import.meta.url);
    url.searchParams.set("load", String(loads++));
    const loaded: unknown = await import(url.href);
    if (
      typeof loaded !== "object" ||
      loaded === null ||
      !("ui" in loaded) ||
      typeof loaded.ui !== "object" ||
      loaded.ui === null
    ) {
      throw new Error("cucumber.js no longer exports a `ui` profile");
    }
    const ui: object = loaded.ui;
    const retry = "retry" in ui ? ui.retry : undefined;
    const filter = "retryTagFilter" in ui ? ui.retryTagFilter : undefined;
    return {
      ...(typeof retry === "number" ? { retry } : {}),
      ...(typeof filter === "string" ? { retryTagFilter: filter } : {}),
    };
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
let loads = 0;

/** Cucumber's own answer for one pickle under one profile. */
function retriesFor(
  pickle: Pickle,
  options: { retry?: number; retryTagFilter?: string },
): number {
  return helpers.retriesForPickle(pickle, {
    retry: options.retry ?? 0,
    retryTagFilter: options.retryTagFilter ?? "",
  });
}

const head = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: path.resolve(packageRoot, "../.."),
  encoding: "utf8",
}).trim();
const suite = readCurrentSuite(packageRoot, head);

test("the dev lane retries exactly one named scenario, and nothing else", async () => {
  const ui = await profile({ KOLU_E2E_SOLID_DEV: "1", CUCUMBER_RETRY: "1" });
  assert.equal(ui.retry, 1);
  assert.equal(ui.retryTagFilter, "@flaky-2440");

  const retryable = suite.pickles
    .filter((pickle) => retriesFor(pickle, ui) > 0)
    .map((pickle) => pickle.name);
  assert.deepEqual(retryable, [TOLERATED]);
  // And the suite is really being judged, not an empty list.
  assert.ok(suite.pickles.length > 100, `only ${suite.pickles.length} pickles`);
});

test("the plain e2e lane's retry budget still applies to every scenario", async () => {
  const ui = await profile({
    KOLU_E2E_SOLID_DEV: undefined,
    CUCUMBER_RETRY: "1",
  });
  assert.equal(ui.retry, 1);
  assert.equal(ui.retryTagFilter, undefined);
  const notRetryable = suite.pickles.filter(
    (pickle) => retriesFor(pickle, ui) === 0,
  );
  assert.deepEqual(notRetryable, []);
});

// Cucumber refuses a filter with no budget, so a local run (`just
// test-quick`, `CUCUMBER_RETRY` unset) must emit neither.
test("no retry budget means no filter either", async () => {
  const ui = await profile({
    KOLU_E2E_SOLID_DEV: "1",
    CUCUMBER_RETRY: undefined,
  });
  assert.equal(ui.retry, undefined);
  assert.equal(ui.retryTagFilter, undefined);
});

// THE SECOND GATE. The verdict of attempt one is what attempt two fails
// with, so the one scenario that may be retried cannot retry a diagnostic
// away either.
test("a verdict raised on attempt 1 fails attempt 2", () => {
  const ledger = new SolidVerdictLedger();
  const raised = {
    fails: true,
    words: "Solid dev diagnostics (1):\n  [warn] …",
  };

  assert.equal(ledger.judge("pickle-a", raised), raised.words);
  const second = ledger.judge("pickle-a", undefined);
  assert.ok(second !== undefined, "a clean second attempt still fails");
  assert.match(second, /attempt 1 of this scenario raised/);
  assert.ok(second.includes(raised.words), "it carries the first words");
  // And a third attempt is judged the same way.
  assert.ok(ledger.judge("pickle-a", undefined) !== undefined);
});

test("a clean scenario is not failed, and one pickle's verdict is not another's", () => {
  const ledger = new SolidVerdictLedger();
  assert.equal(ledger.judge("pickle-clean", undefined), undefined);
  assert.equal(
    ledger.judge("pickle-clean", { fails: false, words: "advisory only" }),
    undefined,
  );
  ledger.judge("pickle-bad", { fails: true, words: "boom" });
  assert.equal(ledger.judge("pickle-clean", undefined), undefined);
  assert.notEqual(ledger.judge("pickle-bad", undefined), undefined);
});

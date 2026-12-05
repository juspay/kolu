/**
 * THE E2E LANES' FIRST-ATTEMPT BAR, as executable facts.
 *
 * `ci::e2e` runs the whole browser suite against a client built on Solid's
 * development runtime and fails any scenario that fails a step or whose pages
 * raise a dev diagnostic. A retry is the one thing that can hide either: the
 * diagnostics verdict is thrown from an `After` hook on a per-attempt World,
 * so a scenario that fails on attempt one and not on attempt two would pass.
 * Two gates close that, and this file is what keeps them closed:
 *
 *  1. **The lane sets no retry budget at all.** `ci/mod.just`'s `_e2e-suite`
 *     carries no `CUCUMBER_RETRY`, so every scenario passes on its first
 *     attempt or fails the lane. Judged against the REAL suite — every pickle
 *     of every feature file, through Cucumber's own `retriesForPickle` — so a
 *     budget reintroduced for one scenario cannot appear without this
 *     failing.
 *  2. **A verdict raised on any attempt fails the scenario for good.**
 *     `SolidVerdictLedger` is the worker-long memory that survives the fresh
 *     World, keyed by pickle id because every attempt of one pickle runs in
 *     the same worker.
 *
 * `ci::e2e-prod` drives the PRODUCTION build through a short tagged set, and
 * retries nothing at all: its recipe sets no budget, and the set is exactly
 * the scenarios named below.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

test("the e2e lane runs the whole suite at budget 0", async () => {
  // The lane's own recipe file, so a budget reintroduced in CI fails here
  // rather than passing unnoticed in a lane nobody re-reads.
  assert.doesNotMatch(
    readFileSync(path.resolve(packageRoot, "../../ci/mod.just"), "utf8"),
    /^\s+CUCUMBER_RETRY=/m,
  );
  const ui = await profile({
    KOLU_E2E_SOLID_DEV: "1",
    CUCUMBER_RETRY: undefined,
  });
  assert.equal(ui.retry, undefined);
  assert.equal(ui.retryTagFilter, undefined);

  const retryable = suite.pickles.filter(
    (pickle) => retriesFor(pickle, ui) > 0,
  );
  assert.deepEqual(
    retryable.map((pickle) => pickle.name),
    [],
  );
  // And the suite is really being judged, not an empty list.
  assert.ok(suite.pickles.length > 100, `only ${suite.pickles.length} pickles`);
});

// A locally set budget stays a LOCAL choice: nothing in the profile narrows it,
// so the CI claim above cannot be met by a filter that happens to match nothing.
test("nothing narrows a locally set retry budget", async () => {
  const ui = await profile({ KOLU_E2E_SOLID_DEV: "1", CUCUMBER_RETRY: "2" });
  assert.equal(ui.retry, 2);
  assert.equal(ui.retryTagFilter, undefined);
});

/** The production set, by name: the fewest scenarios that prove the shipped
 *  build boots, connects, opens a terminal that takes input, and survives an
 *  upgrade. */
const SHIPPED_BUILD = [
  "A finished agent you had opened reads as read after a deploy",
  "Terminal accepts input",
];

/** `ci/mod.just`'s `e2e-prod` recipe line — the command the lane runs. */
const prodLaneCommand = (): string => {
  const lines = readFileSync(
    path.resolve(packageRoot, "../../ci/mod.just"),
    "utf8",
  ).split("\n");
  const header = lines.findIndex((line) => /^e2e-prod\s*:/.test(line));
  assert.ok(header >= 0, "ci/mod.just has no e2e-prod recipe");
  const body = lines[header + 1] ?? "";
  assert.match(body, /^\s+\S/, "the e2e-prod recipe has a one-line body");
  return body.trim();
};

test("the production set is the tagged scenarios, run once each", async () => {
  const command = prodLaneCommand();
  assert.match(command, /CUCUMBER_TAGS='@shipped-build and not @skip'/);
  assert.doesNotMatch(command, /CUCUMBER_RETRY/);
  const ui = await profile({
    KOLU_E2E_SOLID_DEV: undefined,
    CUCUMBER_RETRY: undefined,
  });
  assert.equal(ui.retry, undefined);

  const tagged = suite.pickles
    .filter((pickle) =>
      pickle.tags.some((tag) => tag.name === "@shipped-build"),
    )
    .map((pickle) => pickle.name)
    .sort();
  assert.deepEqual(tagged, SHIPPED_BUILD);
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

/**
 * THE `ui` PROFILE AND THE SUITE IT RUNS, read the way Cucumber reads them:
 * the real feature files, the real `cucumber.js` under a given environment,
 * and Cucumber's own answer for one pickle. Nothing here re-implements a
 * parser or a tag evaluator, so a claim made through this module is a claim
 * about what `pnpm test` does.
 *
 * Two readers: `devLaneRetry.test.ts` (the lanes' first-attempt bar) and
 * `countScenarios.ts` (how many scenarios an invocation will run, which
 * `just test` caps its browser workers by).
 */

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pickle } from "@cucumber/messages";
import { type ParsedSuite, readCurrentSuite } from "./inventory";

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

/** The fields of the `ui` profile this module's readers judge. */
export interface UiProfile {
  retry?: number;
  retryTagFilter?: string;
  tags?: string;
  shard?: string;
}

/** The cucumber profile this repo's `pnpm test` runs, loaded with the
 *  environment a lane sets (`undefined` unsets a variable; a variable not
 *  named keeps the caller's value). The config reads `process.env` at module
 *  scope, so each load needs its own module instance — the query string is
 *  what gives it one. */
export async function uiProfile(
  env: Record<string, string | undefined>,
): Promise<UiProfile> {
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
    const tags = "tags" in ui ? ui.tags : undefined;
    const shard = "shard" in ui ? ui.shard : undefined;
    return {
      ...(typeof retry === "number" ? { retry } : {}),
      ...(typeof filter === "string" ? { retryTagFilter: filter } : {}),
      ...(typeof tags === "string" ? { tags } : {}),
      ...(typeof shard === "string" ? { shard } : {}),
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
export function retriesFor(
  pickle: Pickle,
  options: { retry?: number; retryTagFilter?: string },
): number {
  return helpers.retriesForPickle(pickle, {
    retry: options.retry ?? 0,
    retryTagFilter: options.retryTagFilter ?? "",
  });
}

/** Every pickle of every feature file in the working tree. */
export function currentSuite(): ParsedSuite {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: path.resolve(packageRoot, "../.."),
    encoding: "utf8",
  }).trim();
  return readCurrentSuite(packageRoot, head);
}

/**
 * How many scenarios a `pnpm test` with no feature arguments will run under
 * `env` — an UPPER BOUND when the run is sharded.
 *
 * The tag filter is the profile's own `tags`, judged per pickle by Cucumber:
 * {@link retriesFor} with a budget of 1 answers 1 exactly when the pickle
 * matches the expression, which is Cucumber's tag evaluator and no second one.
 *
 * Cucumber's public `loadSources` does not apply `shard` — only `runCucumber`
 * does, by pickle index (`i % total`, read in 12.8.1) — so a sharded count is
 * the selected count divided by the total, rounded up: no slice holds more.
 * That is all a worker cap needs.
 */
export async function countScenarios(
  env: Record<string, string | undefined>,
): Promise<number> {
  const ui = await uiProfile(env);
  const selected = currentSuite().pickles.filter(
    (pickle) => retriesFor(pickle, { retry: 1, retryTagFilter: ui.tags }) > 0,
  ).length;
  if (ui.shard === undefined) return selected;
  const total = /^[1-9]\d*\/([1-9]\d*)$/.exec(ui.shard)?.[1];
  if (total === undefined)
    throw new Error(`CUCUMBER_SHARD is not <index>/<total>: '${ui.shard}'`);
  return Math.ceil(selected / Number(total));
}

/**
 * WHICH LANE EVERY PADI TEST FILE RUNS IN, held on the vitest config VALUE.
 *
 * `vitest.config.ts` splits the suite into three projects, and the promise is
 * that between them they hold every `src/**\/*.test.ts` file exactly once:
 * `serial` (everything, one at a time), `side-by-side` (the dial suite's three
 * kaval-deadline files) and `on-request` (the two files only their own CI
 * lanes run). `test:daemon` runs every project but `on-request`.
 *
 * A file in two projects runs twice; a file in none runs nowhere and CI stays
 * green; a file that slips out of `on-request` costs the daemon lane minutes
 * for a weaker copy of what `ci::upgrade-window` proves. So this asserts on
 * the object the config exports — not on its source text, which a comment or
 * a reformat could satisfy or break — and a fourth project, or one extra
 * `exclude`, turns it red.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import type { ViteUserConfig } from "vitest/config";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The config module's default export — the value vitest itself reads, typed
 *  as what `defineConfig` returns. Imported by a computed path because a
 *  static `import "../vitest.config.ts"` is a type error here: the config sits
 *  outside this package's `rootDir` (`src`), and `tsc` refuses a source file
 *  from outside it (TS6059). */
const { default: config } = (await import(
  pathToFileURL(join(PACKAGE_ROOT, "vitest.config.ts")).href
)) as { default: ViteUserConfig };

/** The one file `ci::upgrade-window` owns (`ciRecipe.watchdog.test.ts` pins
 *  the recipe that runs it, and the `test:daemon` script that does not). */
const WINDOW_TEST = "src/upgradeWindow/previousRelease.e2e.test.ts";

/** The config's projects, as declared: every entry must be an inline project
 *  with a `test` block, or this refuses rather than skipping it. */
function lanes() {
  const projects = config.test?.projects;
  if (projects === undefined) throw new Error("padi's config has no projects");
  return projects.map((project) => {
    if (typeof project !== "object" || !("test" in project) || !project.test)
      throw new Error("a padi project is not an inline `{ test: … }` block");
    const { name, include, exclude } = project.test;
    return { name, include, exclude };
  });
}

/** The one project of that name; none, or two, is a refusal. */
function lane(name: string) {
  const [only, ...others] = lanes().filter(
    (candidate) => candidate.name === name,
  );
  if (only === undefined || others.length > 0)
    throw new Error(
      `padi has ${others.length + (only ? 1 : 0)} ${name} projects`,
    );
  return only;
}

/** What a project collects; a project with no `include` of its own would
 *  fall back to vitest's default glob, which is no lane at all. */
function included(name: string): string[] {
  const { include } = lane(name);
  if (include === undefined) throw new Error(`${name} sets no include`);
  return include;
}

test("padi's projects are exactly serial, side-by-side and on-request", () => {
  expect(lanes().map(({ name }) => name)).toEqual([
    "serial",
    "side-by-side",
    "on-request",
  ]);
});

test("the root config collects nothing itself", () => {
  // Every project `extends` the root, so an `include` or `exclude` here would
  // move files in or out of all three at once.
  expect(config.test?.include).toBeUndefined();
  expect(config.test?.exclude).toBeUndefined();
});

test("side-by-side and on-request name only real files, and share none", () => {
  const sideBySide = included("side-by-side");
  const onRequest = included("on-request");
  for (const path of [...sideBySide, ...onRequest]) {
    // A literal path under `src`, not a glob that could grow on its own …
    expect(path).toMatch(/^src\/[\w./-]+\.test\.ts$/);
    // … of a file that exists: a rename must fail here, not empty the lane.
    expect(existsSync(join(PACKAGE_ROOT, path)), path).toBe(true);
  }
  expect(sideBySide.length).toBeGreaterThan(0);
  expect(onRequest.length).toBeGreaterThan(0);
  expect(new Set([...sideBySide, ...onRequest]).size).toBe(
    sideBySide.length + onRequest.length,
  );
  // Neither narrows its own list: what it includes is what it runs.
  expect(lane("side-by-side").exclude).toBeUndefined();
  expect(lane("on-request").exclude).toBeUndefined();
});

test("serial holds every test file the other two do not, and no other", () => {
  expect(included("serial")).toEqual(["src/**/*.test.ts"]);
  // Exactly the other two projects' files: one more would run nowhere, one
  // fewer would run twice.
  expect([...(lane("serial").exclude ?? [])].sort()).toEqual(
    [...included("side-by-side"), ...included("on-request")].sort(),
  );
});

test("the upgrade-window test is an on-request file", () => {
  expect(included("on-request")).toContain(WINDOW_TEST);
});

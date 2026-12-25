/**
 * EVERY NODE A PIPELINE ROOT NAMES RUNS ON EVERY PLATFORM THE ROOT RUNS ON.
 *
 * `just` resolves an enabled recipe's dependencies as it PARSES the file, so a
 * `default:` enabled on Darwin that names a `[linux]`-only recipe breaks every
 * Darwin command — not only CI — with "unknown dependency" before a recipe
 * runs. And when one platform needs a node the other cannot run, the file
 * carries one root per platform, which is one list written twice that nothing
 * keeps in step.
 *
 * `ci/mod.just` has one root, `[linux]` and `[macos]` both, because no node in
 * it is platform-only. This check holds the rule that keeps that true, read
 * off the file itself: for each `default` recipe and each OS attribute it
 * carries, every dependency it names is enabled on that OS — a recipe with no
 * OS attribute runs everywhere, one with OS attributes runs on those. Tagging
 * a node `[linux]`, or splitting the root and letting one copy drift, fails
 * here until the file agrees.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  fileURLToPath(new URL("../../..", import.meta.url)),
);
const ciFile = path.join(repoRoot, "ci", "mod.just");

interface Recipe {
  readonly name: string;
  /** The attribute lines directly above it, e.g. `[linux]`, `[parallel]`. */
  readonly attributes: readonly string[];
  /** What follows the `:` — this recipe's dependencies, in order. */
  readonly dependencies: readonly string[];
}

/** Every recipe `ci/mod.just` declares, with the attributes above it.
 *
 *  A recipe header is an UNINDENTED line naming the recipe before a `:` —
 *  recipe BODIES are indented and an assignment (`name := …`) is not a header,
 *  which is the whole grammar this needs. Attributes accumulate from the
 *  consecutive `[…]` lines directly above a header; anything else between them
 *  (a blank line, a comment block) ends the run, exactly as `just` reads it. */
function parseRecipes(source: string): Recipe[] {
  const recipes: Recipe[] = [];
  let attributes: string[] = [];
  for (const line of source.split("\n")) {
    if (line.startsWith("[")) {
      attributes.push(line.trim());
      continue;
    }
    const header = /^([A-Za-z_][A-Za-z0-9_-]*)([^:\n]*):(?!=)(.*)$/.exec(line);
    if (header) {
      recipes.push({
        name: header[1] as string,
        attributes,
        dependencies: (header[3] as string).trim().split(/\s+/).filter(Boolean),
      });
    }
    attributes = [];
  }
  return recipes;
}

const recipes = parseRecipes(readFileSync(ciFile, "utf8"));
const OSES = ["[linux]", "[macos]"] as const;

/** The OS attributes a recipe carries; none means it runs everywhere. */
const osesOf = (recipe: Recipe): readonly string[] =>
  recipe.attributes.filter((one) => (OSES as readonly string[]).includes(one));

/** Whether `name` is enabled on `os`: some recipe of that name carries no OS
 *  attribute, or carries this one. */
const enabledOn = (name: string, os: string): boolean =>
  recipes.some(
    (recipe) =>
      recipe.name === name &&
      (osesOf(recipe).length === 0 || osesOf(recipe).includes(os)),
  );

const roots = recipes.filter((recipe) => recipe.name === "default");

test("the parse finds the pipeline root, on both platforms, naming the whole pipeline", () => {
  // A parser that found nothing would pass the rule below vacuously.
  assert.ok(roots.length > 0, "ci/mod.just declares no default");
  for (const os of OSES) {
    const onOs = roots.filter((root) => osesOf(root).includes(os));
    assert.equal(
      onOs.length,
      1,
      `ci/mod.just: expected exactly one ${os} default, found ${onOs.length}`,
    );
    assert.ok(
      (onOs[0] as Recipe).dependencies.length > 10,
      `the ${os} default names the whole pipeline`,
    );
    assert.ok(
      (onOs[0] as Recipe).dependencies.includes("e2e"),
      `the ${os} default runs the e2e lane`,
    );
  }
});

test("every node a root names is enabled on every platform the root runs on", () => {
  const unrunnable = roots.flatMap((root) =>
    osesOf(root).flatMap((os) =>
      root.dependencies
        .filter((node) => !enabledOn(node, os))
        .map((node) => `${node} on ${os}`),
    ),
  );
  assert.deepEqual(
    unrunnable,
    [],
    `ci/mod.just: a pipeline root names recipe(s) a platform it runs on cannot run: ${unrunnable.join(", ")}`,
  );
});

/**
 * ONE PIPELINE ROOT PER PLATFORM, KEPT IN STEP BY A CHECK RATHER THAN BY HAND.
 *
 * `ci/mod.just` carries two `default:` recipes — `[linux]` and `[macos]` —
 * because `just` resolves an enabled recipe's dependencies as it PARSES the
 * file, so a Darwin default naming a `[linux]`-only recipe breaks every
 * Darwin command before a recipe runs. The two lists are therefore one list
 * written twice, and nothing stopped them drifting: a node added to the Linux
 * root and forgotten on Darwin simply never runs on Darwin, silently.
 *
 * The rule, stated once and checked here against the file itself: THE DARWIN
 * LIST IS THE LINUX LIST MINUS THE RECIPES THAT CARRY `[linux]` AND NOT
 * `[macos]`, in the same order. Both halves are read off the same parse — the
 * two `default:` bodies and every recipe's OS attributes — so adding a node to
 * one root, or tagging a recipe `[linux]`, fails here until the other end
 * agrees.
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

/** The pipeline root for one platform — the `default` recipe carrying that
 *  OS attribute. Exactly one of each, or the file's shape has changed under
 *  this check. */
function root(attribute: string): Recipe {
  const found = recipes.filter(
    (recipe) =>
      recipe.name === "default" && recipe.attributes.includes(attribute),
  );
  assert.equal(
    found.length,
    1,
    `ci/mod.just: expected exactly one ${attribute} default, found ${found.length}`,
  );
  return found[0] as Recipe;
}

const linuxOnly = new Set(
  recipes
    .filter(
      (recipe) =>
        recipe.name !== "default" &&
        recipe.attributes.includes("[linux]") &&
        !recipe.attributes.includes("[macos]"),
    )
    .map((recipe) => recipe.name),
);

test("the parse finds both roots and the lane's nodes", () => {
  // A parser that found nothing would pass every claim below vacuously.
  assert.ok(
    root("[linux]").dependencies.length > 10,
    "the linux default names the whole pipeline",
  );
  assert.ok(
    root("[macos]").dependencies.length > 10,
    "the macos default names the whole pipeline",
  );
  assert.ok(
    linuxOnly.size > 0,
    "at least one recipe is linux-only (that is why there are two roots)",
  );
});

test("the darwin root is the linux root minus its linux-only nodes", () => {
  const expected = root("[linux]").dependencies.filter(
    (node) => !linuxOnly.has(node),
  );
  assert.deepEqual(
    root("[macos]").dependencies,
    expected,
    "ci/mod.just: the [macos] default must be the [linux] default minus the recipes tagged [linux] without [macos], in the same order",
  );
});

test("no darwin node is a recipe darwin cannot run", () => {
  // The failure this whole shape exists to prevent: `just` refuses the WHOLE
  // file on Darwin when its default names a `[linux]` recipe, so this is a
  // claim about every Darwin command, not only about CI.
  const unrunnable = root("[macos]").dependencies.filter((node) =>
    linuxOnly.has(node),
  );
  assert.deepEqual(
    unrunnable,
    [],
    `ci/mod.just: the [macos] default names linux-only recipe(s): ${unrunnable.join(", ")}`,
  );
});

/**
 * The daemon lane's file deal, held to the REAL padi and kaval test-file
 * lists: whatever the table says, every file lands in exactly one slice, and
 * a table path that no longer exists is red here rather than a file that
 * quietly loses its weight.
 */

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { Vitest } from "vitest/node";
import {
  DAEMON_SHARD_TABLE,
  DaemonShardSequencer,
  dealShards,
  dealTable,
  PADI_SIDE_BY_SIDE_TESTS,
  sliceAt,
} from "./shardSequencer.ts";

// packages/daemon-test-gate/src → the repo root (…/kolu or a worktree).
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** A package's test files as its vitest config globs them
 *  (`src/**\/*.test.ts`), workspace-relative. */
function testFilesOf(packageDir: string): string[] {
  const src = join(REPO_ROOT, packageDir, "src");
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => relative(REPO_ROOT, join(src, name)).split(sep).join("/"));
}

const PACKAGES = ["packages/padi", "packages/kaval"];
const COUNTS = [1, 2, 3, 4, 5];

test.for(
  PACKAGES.flatMap((dir) => COUNTS.map((count) => [dir, count] as const)),
)("%s at %i slices: every file is in exactly one slice", ([dir, count]) => {
  const files = testFilesOf(dir);
  // The claim is about the real suite, not an empty list.
  expect(files.length).toBeGreaterThan(10);
  const slices = dealShards(files, count);
  expect(slices).toHaveLength(count);
  const dealt = slices.flat();
  // Pairwise disjoint: no file twice across the slices …
  expect(new Set(dealt).size).toBe(dealt.length);
  // … and their union is the input.
  expect([...dealt].sort()).toEqual([...files].sort());
});

test.for(
  COUNTS,
)("padi at %i slices: the side-by-side files share one slice", (count) => {
  // They overlap inside ONE vitest run, so a deal that split them would run
  // them on different machines and save nothing.
  const sideBySide = PADI_SIDE_BY_SIDE_TESTS.map(
    (file) => `packages/padi/${file}`,
  );
  const holders = dealShards(testFilesOf("packages/padi"), count).filter(
    (slice) => sideBySide.some((file) => slice.includes(file)),
  );
  expect(holders).toHaveLength(1);
  expect(holders[0]).toEqual(expect.arrayContaining(sideBySide));
});

test("every file the table lists exists", () => {
  const missing = DAEMON_SHARD_TABLE.flatMap((row) => row.files).filter(
    (file) => !existsSync(join(REPO_ROOT, file)),
  );
  expect(missing).toEqual([]);
});

test("two slices' listed seconds differ by less than the largest listed entry", () => {
  const [first = 0, second = 0] = dealTable(2).loads;
  const largest = Math.max(...DAEMON_SHARD_TABLE.map((row) => row.seconds));
  expect(first + second).toBe(
    DAEMON_SHARD_TABLE.reduce((total, row) => total + row.seconds, 0),
  );
  expect(Math.abs(first - second)).toBeLessThan(largest);
});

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

// The two places a file could be lost without a word. Neither can be reached
// by today's callers — which is exactly why each must fail loudly if it ever
// is, rather than deal a file to nowhere or keep an empty slice.

test("dealing a file to a slice outside the deal is refused, not dropped", () => {
  // `dealShards` places every file through `sliceAt`; its own indexes are
  // always in range, so the refusal is asserted on the guard it calls.
  const slices = dealShards(["packages/padi/src/some.test.ts"], 2);
  expect(sliceAt(slices, 0)).toBe(slices[0]);
  expect(() => sliceAt(slices, 2)).toThrow("no slice 2 among 2");
  expect(() => sliceAt(slices, -1)).toThrow("no slice -1 among 2");
});

test("a --shard index outside its count throws instead of running no file", async () => {
  /** The sequencer over the least of vitest it reads: the package root, the
   *  shard pair and a logger. */
  const sequencer = (index: number, count: number): DaemonShardSequencer =>
    new DaemonShardSequencer({
      config: {
        root: join(REPO_ROOT, "packages/padi"),
        shard: { index, count },
      },
      logger: { log: () => {} },
    } as unknown as Vitest);
  // In range, the stand-in works: an empty file list is an empty slice.
  await expect(sequencer(2, 2).shard([])).resolves.toEqual([]);
  // Out of range, it must not answer "this slice has no files".
  await expect(sequencer(3, 2).shard([])).rejects.toThrow("no slice 2 among 2");
  await expect(sequencer(0, 2).shard([])).rejects.toThrow(
    "no slice -1 among 2",
  );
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

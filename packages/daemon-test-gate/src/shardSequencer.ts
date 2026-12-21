/**
 * How the daemon lane's test FILES are dealt out to its slices, for the
 * packages whose few slow files decide the lane's wall time.
 *
 * `ci::daemon` is sharded: every machine odu gives it runs
 * `pnpm -r test:daemon --shard=<i>/<n>`, so slice `i` of EVERY package lands
 * on machine `i`. vitest's own split is a contiguous run of the file list
 * sorted by the SHA-1 of each path — blind to cost — and it put padi's and
 * kaval's long files in one slice (608–713 s against ~175 s for the other,
 * 18 two-machine runs). {@link DaemonShardSequencer} replaces that split, for
 * the packages that wire it, with {@link dealShards}: the files in
 * {@link DAEMON_SHARD_TABLE} are dealt by their measured seconds, and every
 * other file is dealt evenly around them.
 *
 * THE TABLE ONLY AFFECTS BALANCE. Every file of the package is dealt to
 * exactly one slice whether the table names it or not, so a stale number
 * makes a slice slower and never drops or repeats a test. A path that no
 * longer exists fails `shardSequencer.test.ts`.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Files that always share a slice, and what they cost together. */
export interface ShardRow {
  /** Measured wall seconds of the row's files on one machine. These are
   *  product deadlines the tests wait out, so they do not depend on the
   *  machine. */
  readonly seconds: number;
  /** Workspace-relative paths. */
  readonly files: readonly string[];
}

/**
 * padi's three kaval-deadline dial files, relative to `packages/padi`: the
 * ONE list of the files that run side by side. Nearly all of their 258 s
 * (123 + 93 + 42) is waiting on product deadlines, so overlapped they take as
 * long as the longest.
 *
 * It feeds three things, which is what keeps every test run exactly once:
 * padi's `vitest.config.ts` uses it as the `include` of its `side-by-side`
 * project and the `exclude` of its `serial` one, and the table below makes it
 * one row, so the three always share a slice — and therefore a machine.
 */
export const PADI_SIDE_BY_SIDE_TESTS: readonly string[] = [
  "src/dial.kavalComatose.test.ts",
  "src/dial.kavalAnswersLate.test.ts",
  "src/dial.kavalSilent.test.ts",
];

/**
 * The daemon lane's slow files, across packages: slice `i` of padi and slice
 * `i` of kaval run on the same machine, so their loads are balanced as one.
 * Seconds are from an unsharded run of the lane (the files' own vitest
 * times); the side-by-side row costs its longest file.
 */
export const DAEMON_SHARD_TABLE: readonly ShardRow[] = [
  {
    seconds: 123,
    files: PADI_SIDE_BY_SIDE_TESTS.map((file) => `packages/padi/${file}`),
  },
  { seconds: 64, files: ["packages/kaval/src/socketDaemon.test.ts"] },
  { seconds: 32, files: ["packages/padi/src/dial.test.ts"] },
  { seconds: 31, files: ["packages/padi/src/ptyHost/connect.test.ts"] },
  {
    seconds: 25,
    files: ["packages/padi/src/upgradeWindow/yesterdayKaval.test.ts"],
  },
  { seconds: 13, files: ["packages/padi/src/bootRoster.daemon.test.ts"] },
  { seconds: 10, files: ["packages/kaval/src/ptyHost.test.ts"] },
];

/** Plain code-unit order: the same on every machine, whatever its locale. */
const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The lightest slice; among equals, the lowest index. */
function lightest(loads: readonly number[]): number {
  let at = 0;
  for (let i = 1; i < loads.length; i++) {
    if ((loads[i] ?? 0) < (loads[at] ?? 0)) at = i;
  }
  return at;
}

/**
 * Deal the WHOLE table to `count` slices: longest row first (equal seconds:
 * by the row's first path), each to the lightest slice so far.
 *
 * @returns the slice of every listed file, and each slice's listed seconds.
 */
export function dealTable(
  count: number,
  table: readonly ShardRow[] = DAEMON_SHARD_TABLE,
): { sliceOf: Map<string, number>; loads: number[] } {
  if (!Number.isInteger(count) || count < 1)
    throw new Error(`a slice count is a whole number ≥ 1, got ${count}`);
  const loads = Array.from({ length: count }, () => 0);
  const sliceOf = new Map<string, number>();
  const rows = [...table].sort(
    (a, b) =>
      b.seconds - a.seconds || byPath(a.files[0] ?? "", b.files[0] ?? ""),
  );
  for (const row of rows) {
    const slice = lightest(loads);
    loads[slice] = (loads[slice] ?? 0) + row.seconds;
    for (const file of row.files) sliceOf.set(file, slice);
  }
  return { sliceOf, loads };
}

/**
 * The slice at `index`, or a refusal. This module's one promise is that it
 * never drops a file, so an index outside the deal must not read as "no
 * slice" — an `undefined` there would lose a file silently when dealing, and
 * when picking a run's slice it would keep no file at all, which a sharded
 * lane (`--passWithNoTests`) reports as green.
 */
export function sliceAt<T>(slices: readonly T[], index: number): T {
  const slice = slices[index];
  if (slice === undefined)
    throw new Error(
      `no slice ${index} among ${slices.length}: refusing to lose test files`,
    );
  return slice;
}

/**
 * Deal one package's test files to `count` slices.
 *
 * The whole table is dealt first ({@link dealTable}) — other packages' rows
 * too, because they load the same machines. Then the package's files the
 * table does not name are dealt in path order, one by one to the lightest
 * slice, each weighing one second, starting from the table's loads.
 *
 * Pure: the answer depends only on the table, the sorted paths and the
 * count. Every given path is in exactly one slice; `count` 1 returns them
 * all.
 *
 * @param files workspace-relative paths of the package's test files.
 */
export function dealShards(
  files: readonly string[],
  count: number,
  table: readonly ShardRow[] = DAEMON_SHARD_TABLE,
): string[][] {
  const { sliceOf, loads } = dealTable(count, table);
  const slices = Array.from({ length: count }, (): string[] => []);
  for (const file of [...new Set(files)].sort(byPath)) {
    let slice = sliceOf.get(file);
    if (slice === undefined) {
      slice = lightest(loads);
      loads[slice] = (loads[slice] ?? 0) + 1;
    }
    sliceAt(slices, slice).push(file);
  }
  return slices;
}

/** The pnpm workspace root above `dir` — what the table's paths are relative
 *  to. */
function workspaceRootAbove(dir: string): string {
  let at = dir;
  while (!existsSync(join(at, "pnpm-workspace.yaml"))) {
    const up = dirname(at);
    if (up === at) throw new Error(`no pnpm-workspace.yaml above ${dir}`);
    at = up;
  }
  return at;
}

/**
 * vitest's sequencer with the `--shard` split replaced by {@link dealShards}.
 * Wire it as the ROOT `test.sequence.sequencer` of a package (vitest builds
 * one sequencer per run and hands it every project's files). Unsharded runs
 * never call `shard`, so they are unchanged; the order files run in (`sort`)
 * is vitest's own either way.
 */
export class DaemonShardSequencer extends BaseSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard === undefined)
      throw new Error("vitest called shard() without a --shard");
    const workspace = workspaceRootAbove(root);
    const pathOf = (spec: TestSpecification): string =>
      relative(workspace, spec.moduleId).split(sep).join("/");
    const mine = new Set(
      sliceAt(dealShards(files.map(pathOf), shard.count), shard.index - 1),
    );
    const kept = files.filter((spec) => mine.has(pathOf(spec)));
    const { sliceOf } = dealTable(shard.count);
    const listed = [...new Set(kept.map(pathOf))]
      .filter((file) => sliceOf.has(file))
      .sort(byPath)
      .map((file) => relative(root, join(workspace, file)));
    const name: unknown = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ).name;
    this.ctx.logger.log(
      `daemon-shard: ${shard.index}/${shard.count} ${String(name)}: ${kept.length} files; listed: ${listed.join(", ") || "none"}`,
    );
    return kept;
  }
}

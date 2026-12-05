/** WHICH PROCESSES ARE IN A FOLDER — the last read kolu makes before it
 *  deletes a worktree, the same way on Linux and on a Mac.
 *
 *  Domain-agnostic like its neighbours: nothing here knows what a worktree is,
 *  only that a caller is about to take a folder away and needs to know whether
 *  a program is still sitting in it. The answer comes from the baked `osfacts`
 *  binary's host-wide cwd facet on BOTH systems, so there is one piece of kolu
 *  code and no Mac-only branch: Linux reads the `/proc/<pid>/cwd` link, Darwin
 *  asks `proc_pidinfo`, and neither is this module's concern.
 *
 *  ## Three answers, and the middle one is not an empty list
 *
 *  `read` counts the pids whose cwd is the folder or below it. `unknown` says
 *  the read could not see: a source error naming the cwd facet, or the client
 *  failing to spawn the binary, carries the read's own words — NEVER an empty
 *  count, because a folder with nobody in it and a folder kolu could not look
 *  into are different facts, and only one of them is safe to delete.
 *
 *  ## A `U` row is that pid's alone
 *
 *  One process whose cwd the OS will not show (another user's, one that just
 *  exited, one that hides itself from its own user) is reported as a `U … cwd`
 *  row and is SKIPPED, not treated as blindness: the read still saw every
 *  other pid, and one unreadable process must not freeze every removal on the
 *  machine. This is padi's port-scan rule (`ports/scan.ts`), applied to a
 *  folder instead of a socket.
 *
 *  ## The comparison is by REAL path
 *
 *  The folder's native real path is what the reading is compared against (the
 *  rule `repositoryRootOf` reads a root by), so a checkout reached through
 *  `/tmp` and the same folder named `/private/tmp` are one folder. The fold is
 *  pure and takes that resolved path, so a Mac's path shapes are exercised on
 *  a Linux lane. */

import fs from "node:fs";
import path from "node:path";
import type { Logger } from "@kolu/log";
import { Effect, Result } from "effect";
import {
  bakedOsFactsBin,
  type SnapshotReading,
  type SnapshotSourceErrorRow,
  snapshotHost,
} from "osfacts-client";

/** WHAT A FOLDER'S PROCESS READ ANSWERED — a count, or the words of the read
 *  that could not see. */
export type ProcessesInside =
  | { readonly kind: "read"; readonly count: number }
  | { readonly kind: "unknown"; readonly words: string };

/** Whether `at` is `dir` itself or anything below it. Both are absolute paths;
 *  `dir` is resolved by the caller. */
export function isInsideFolder(dir: string, at: string): boolean {
  if (dir === path.sep) return at.startsWith(path.sep);
  return at === dir || at.startsWith(`${dir}${path.sep}`);
}

/** The explicit source blindness, in the client's own vocabulary — the shape
 *  padi's port scan reports (`source[facet]=code`), so two readers of one
 *  helper say the same thing about the same silence. */
const sourceWords = (errors: readonly SnapshotSourceErrorRow[]): string =>
  errors
    .map(({ source, facet, code }) => `${source}[${facet}]=${code}`)
    .join(", ");

/** ONE OSFACTS READING → how many processes are in the folder, or why the
 *  reading cannot say. Pure: no process, no spawn, no disk. */
export function countProcessesInside(
  reading: SnapshotReading,
  dir: string,
): ProcessesInside {
  const blind = reading.errors.filter((one) => one.facet === "cwd");
  if (blind.length > 0) return { kind: "unknown", words: sourceWords(blind) };
  // A `cwd` U row is that pid's alone and is skipped — see the header.
  return {
    kind: "read",
    count: reading.cwds.filter((row) => isInsideFolder(dir, row.cwd)).length,
  };
}

const reasonOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** THE FOLDER'S REAL PATH, or why it cannot be compared: a folder that has
 *  gone cannot hold a process, while one kolu may not read is a blindness the
 *  caller must not mistake for it. */
const realPathOf = (
  dir: string,
  log?: Logger,
): Effect.Effect<
  | { readonly kind: "real"; readonly path: string }
  | { readonly kind: "gone" }
  | { readonly kind: "unknown"; readonly words: string }
> =>
  Effect.map(
    Effect.result(
      Effect.tryPromise({
        try: () => fs.promises.realpath(dir),
        catch: (err) => err,
      }),
    ),
    (real) => {
      if (Result.isSuccess(real)) return { kind: "real", path: real.success };
      const err = real.failure;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { kind: "gone" };
      log?.debug(
        { err, dir },
        "process read: the folder's real path is unreadable",
      );
      return { kind: "unknown", words: reasonOf(err) };
    },
  );

/** THE READ — a host-wide cwd snapshot through the baked helper, folded
 *  against the folder's real path. An Effect with NO failure channel: every
 *  way the read can miss is a value of {@link ProcessesInside}, and the caller
 *  (padi) is where it is run.
 *
 *  The binary is resolved when the read runs rather than at module load: this
 *  package is imported by code that never reads a folder (the watchers), and a
 *  package whose boot depends on the bake would drag that requirement into
 *  them. A missing bake still throws — it is a packaging defect, and the caller
 *  sees it as one rather than as "nobody is in the folder". */
export function readProcessesInside(
  dir: string,
  log?: Logger,
): Effect.Effect<ProcessesInside> {
  return Effect.suspend(() => {
    const bin = bakedOsFactsBin("KOLU_OSFACTS_BIN");
    return Effect.flatMap(realPathOf(dir, log), (real) => {
      if (real.kind === "gone")
        return Effect.succeed({ kind: "read", count: 0 });
      if (real.kind === "unknown")
        return Effect.succeed({ kind: "unknown", words: real.words });
      return Effect.map(
        Effect.result(snapshotHost(bin, { cwd: true })),
        (read) => {
          if (Result.isFailure(read)) {
            log?.debug({ err: read.failure, dir }, "process read unavailable");
            return { kind: "unknown", words: read.failure.message };
          }
          return countProcessesInside(read.success, real.path);
        },
      );
    });
  });
}

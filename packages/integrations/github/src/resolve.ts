/** Runtime resolver — spawns `gh pr view` and classifies failures.
 *  Node-only (uses `node:child_process`); browser-bound callers import the
 *  wire schemas from `anyforge/schemas` instead. The generic branch-change
 *  + recheck loop lives in anyforge's `createPrLookups`; this module is just
 *  the gh adapter it dispatches to. */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PrGitContext, ForgeAdapter, PrResult } from "anyforge";
import { logPrResolveFailure } from "anyforge";
import type { Logger } from "kolu-shared";
import {
  classifyGhError,
  GH_PR_VIEW_JSON_FIELDS,
  type GhPrViewJson,
  prInfoFromGhView,
} from "./github.ts";
import type { GhUnavailableSource } from "./schemas.ts";

const execFileAsync = promisify(execFile);

const GH_TIMEOUT_MS = 5_000;

/** The exit code of a failed child, or `null` when the failure is not one the
 *  command itself reported: a missing binary, a timeout, a signal. */
const exitCodeOf = (err: unknown): number | null => {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: unknown; killed?: unknown };
  return typeof e.code === "number" && e.killed !== true ? e.code : null;
};

/** Whether the folder is on this branch right now — asked of git. A detached
 *  HEAD is on none: `symbolic-ref --quiet` exits 1 for it and that alone is
 *  the "no such branch" answer. Every other failure is a FAILURE and is
 *  thrown, named with the command and carrying its cause: no git, a timeout
 *  on a busy machine, a folder git cannot read. A plain `Error`, with no
 *  `code` and no `killed`, so it is never mistaken for a `gh` failure. */
const isOn = async (repoRoot: string, branch: string): Promise<boolean> => {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      { cwd: repoRoot, timeout: GH_TIMEOUT_MS },
    );
    return stdout.trim() === branch;
  } catch (err) {
    if (exitCodeOf(err) === 1) return false;
    throw new Error(
      "git symbolic-ref --quiet --short HEAD failed in the branch's folder",
      { cause: err },
    );
  }
};

/** Lazy lookup for the pinned `gh` binary path. Reads `KOLU_GH_BIN` set by
 *  the Nix wrapper / dev shell (see `nix/env.nix`). Throws on first call —
 *  not at module load — so importing this file into a browser bundle
 *  doesn't blow up on `process.env` access; the runtime error surfaces at
 *  the first resolve attempt, where it belongs. */
let ghBinCached: string | null = null;
function getGhBin(): string {
  if (ghBinCached !== null) return ghBinCached;
  const v = process.env.KOLU_GH_BIN;
  if (!v) {
    throw new Error(
      "KOLU_GH_BIN is not set. Run kolu through the Nix wrapper or `nix develop`.",
    );
  }
  ghBinCached = v;
  return v;
}

/** Look up a PULL REQUEST for a git context: the one of the branch checked
 *  out in `repoRoot`, or one pull request by its number.
 *
 *  A checked-out branch is asked about with `gh pr view --json …` and NO
 *  branch named, so gh applies git's own push configuration — the tracked
 *  branch, `branch.<name>.pushRemote`, `remote.pushDefault`, a fork — and
 *  asks about the branch this folder would push to. Naming the local branch
 *  skipped that mapping and asked about the local NAME, which is not the
 *  remote branch: a branch pushed to a fork, or one tracking a differently
 *  named remote branch, answered nothing at all.
 *
 *  A caller that already HOLDS a pull request asks by number, the one
 *  selector no branch name can answer for.
 *
 *  A checked-out ask is answered only while the folder is still on that
 *  branch: gh looked at whatever was checked out when it ran, so a folder
 *  that was already elsewhere has no pull request to answer about (`absent`)
 *  and one that left while gh ran has no answer to keep (`pending`).
 *
 *  Logs failures at the appropriate level when a logger is passed:
 *  absent→debug (expected), unknown→error (actual bug), other→warn
 *  (degraded-but-recoverable). */
export async function resolveGitHubPr(
  git: PrGitContext,
  log?: Logger,
): Promise<PrResult<GhUnavailableSource>> {
  try {
    if (
      git.ask.kind === "checked-out" &&
      !(await isOn(git.repoRoot, git.ask.branch))
    ) {
      return { kind: "absent" };
    }
    const { stdout } = await execFileAsync(
      getGhBin(),
      git.ask.kind === "number"
        ? [
            "pr",
            "view",
            String(git.ask.number),
            "--json",
            GH_PR_VIEW_JSON_FIELDS,
          ]
        : ["pr", "view", "--json", GH_PR_VIEW_JSON_FIELDS],
      { cwd: git.repoRoot, timeout: GH_TIMEOUT_MS },
    );
    const data = JSON.parse(stdout) as GhPrViewJson;
    if (
      git.ask.kind === "checked-out" &&
      !(await isOn(git.repoRoot, git.ask.branch))
    ) {
      return { kind: "pending" };
    }
    return {
      kind: "ok",
      value: prInfoFromGhView(data),
    };
  } catch (err) {
    const result = classifyGhError(err);
    if (log) logPrResolveFailure(err, result, log, "gh pr view");
    return result;
  }
}

/** The gh adapter — the `ForgeAdapter` the host injects into `createPrLookups`.
 *  Typed at its concrete `GhUnavailableSource` so `createPrLookups` infers
 *  `S = GhUnavailableSource` and its `PrResult<GhUnavailableSource>` lands
 *  in the app's closed `PrResult` without a cast (gh is the union's member).
 *
 *  Annotated with `satisfies` (not `:`) so `kind` keeps its `"github"`
 *  literal type rather than widening to `ForgeAdapter.kind: string`: the
 *  dispatcher in kolu-server derives its `ForgeKind` from this very value,
 *  so the registry key it dispatches on is forced to equal the adapter's own
 *  `kind` — they cannot drift. The closed-union failure tag (`provider: "gh"`,
 *  see `GhUnavailableSchema`) is the wire-persisted spelling of the same forge
 *  and is intentionally distinct from this in-process `kind`. */
export const githubForgeAdapter = {
  kind: "github" as const,
  // The cause (why the watcher asked) changes nothing about how gh is asked.
  resolve: (git, _cause, log) => resolveGitHubPr(git, log),
} satisfies ForgeAdapter<GhUnavailableSource>;

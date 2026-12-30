/**
 * Git worktree operations — create and remove worktrees.
 * Worktrees are stored in `.worktrees/<name>` relative to the main repo root.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Logger } from "kolu-shared";
import { simpleGit } from "simple-git";
import { branchCheckout } from "./branch-checkout.ts";
import { err, type GitResult, ok } from "./errors.ts";
import { GIT_QUERY_TIMEOUT_MS, isInsideWorkTree } from "./git-dir.ts";
import { repositoryRootOf } from "./resolve.ts";
import type { WorktreePushed, WorktreeRetireWhy } from "./schemas.ts";

/** Resolve the main repo root from any path inside a repo (including worktrees),
 *  by the one rule `resolveGitInfo` names a repository with. */
async function resolveMainRepoRoot(repoPath: string): Promise<string> {
  return (await repositoryRootOf(simpleGit(repoPath), repoPath)).root;
}

/** The folder, at a repository's root, that kolu cuts worktrees in. */
const WORKTREES_FOLDER = ".worktrees";

/** The line kolu keeps in a repository's local exclude file, so that folder
 *  never shows in `git status`, and never makes a submodule look changed to
 *  its parent. */
const WORKTREES_EXCLUDE_LINE = `/${WORKTREES_FOLDER}/`;

/** Make sure the local exclude file of the repository at `mainRoot` lists
 *  {@link WORKTREES_EXCLUDE_LINE}, when the root has a working tree. A root
 *  without one (a bare repository, or the folder holding one) has no `git
 *  status` the line could change, so the file is left as it is. git names
 *  the file (`--git-path info/exclude`, relative to the root); a missing file
 *  or folder is created, and every line already there is kept. git's error
 *  when it cannot say whether the root has a working tree. */
async function excludeWorktreesFolder(
  mainRoot: string,
): Promise<GitResult<void>> {
  const workTree = await isInsideWorkTree(mainRoot);
  if (!workTree.ok) return err(workTree.error);
  if (!workTree.value) return ok(undefined);
  const file = path.resolve(
    mainRoot,
    (
      await simpleGit(mainRoot).raw(["rev-parse", "--git-path", "info/exclude"])
    ).trim(),
  );
  const text = await fs.promises
    .readFile(file, "utf-8")
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return "";
      throw e;
    });
  if (text.split(/\r?\n/).includes(WORKTREES_EXCLUDE_LINE))
    return ok(undefined);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await fs.promises.appendFile(file, `${separator}${WORKTREES_EXCLUDE_LINE}\n`);
  return ok(undefined);
}

/** Detect the default branch name on the remote (e.g. "main" or "master"). */
export async function detectDefaultBranch(repoPath: string): Promise<string> {
  const git = simpleGit(repoPath);
  try {
    const ref = (
      await git.raw(["symbolic-ref", "refs/remotes/origin/HEAD"])
    ).trim();
    return ref.replace("refs/remotes/origin/", "");
  } catch {
    try {
      await git.raw(["rev-parse", "--verify", "origin/main"]);
      return "main";
    } catch {
      return "master";
    }
  }
}

/**
 * Create a git worktree at `.worktrees/<name>` on a new branch `<name>`,
 * based on `origin/<default>`, with `/.worktrees/` in the repository's local
 * exclude file when the root has a working tree. Fails fast on collision;
 * callers choose how to recover.
 */
export async function worktreeCreate(
  repoPath: string,
  name: string,
  log?: Logger,
): Promise<GitResult<{ path: string; branch: string }>> {
  try {
    const mainRoot = await resolveMainRepoRoot(repoPath);
    const git = simpleGit(mainRoot);

    log?.info({ mainRoot }, "fetching origin");
    await git.fetch("origin");
    // Best-effort: update origin/HEAD to match remote's actual default branch.
    // Non-fatal — detectDefaultBranch has its own fallback chain.
    try {
      await git.remote(["set-head", "origin", "--auto"]);
    } catch (e) {
      log?.warn(
        { err: e instanceof Error ? e.message : String(e) },
        "could not auto-detect origin HEAD, using fallback",
      );
    }
    const defaultBranch = await detectDefaultBranch(mainRoot);

    const targetPath = path.join(mainRoot, WORKTREES_FOLDER, name);

    // Check for both directory and branch collision — a previous worktree
    // removal deletes the directory but leaves the branch behind.
    if (fs.existsSync(targetPath)) {
      return err({
        code: "WORKTREE_NAME_COLLISION",
        name,
        message: `A worktree directory already exists at ${targetPath}`,
      });
    }
    try {
      await git.raw(["rev-parse", "--verify", `refs/heads/${name}`]);
      return err({
        code: "WORKTREE_NAME_COLLISION",
        name,
        message: `Branch '${name}' already exists`,
      });
    } catch {
      // Branch doesn't exist — good
    }

    const excluded = await excludeWorktreesFolder(mainRoot);
    if (!excluded.ok) return err(excluded.error);

    log?.info(
      { targetPath, branch: name, base: `origin/${defaultBranch}` },
      "creating worktree",
    );
    await git.raw([
      "worktree",
      "add",
      targetPath,
      "-b",
      name,
      `origin/${defaultBranch}`,
    ]);

    return ok({ path: targetPath, branch: name });
  } catch (e) {
    return err({
      code: "GIT_FAILED",
      message: e instanceof Error ? e.message : String(e),
    });
  }
}

/** Remove a linked worktree by its top folder and force-delete its branch.
 *  `worktreeRoot` must be that top folder, as an ABSOLUTE path. A relative one
 *  is refused here before anything runs: git matches a relative `<worktree>`
 *  by the unique tail of any worktree's path, so it could name a different
 *  folder from the one the caller meant. Given an absolute path, git itself
 *  refuses anything but a linked worktree's top (`'…' is not a working
 *  tree`) — a subfolder, the main checkout, a plain folder — before anything
 *  is removed, and the branch is left alone too. It does NOT ask who is
 *  standing in the folder; padi's handler does that before it calls this. */
export async function worktreeRemove(
  worktreeRoot: string,
  log?: Logger,
): Promise<GitResult<void>> {
  if (!path.isAbsolute(worktreeRoot))
    return err({
      code: "GIT_FAILED",
      message: `Not removing '${worktreeRoot}': a worktree is named by its absolute path.`,
    });
  try {
    const mainRoot = await resolveMainRepoRoot(worktreeRoot);
    const git = simpleGit(mainRoot);

    // Detect the branch checked out in this worktree before removing it
    let branch: string | null = null;
    try {
      branch = (
        await simpleGit(worktreeRoot).raw(["rev-parse", "--abbrev-ref", "HEAD"])
      ).trim();
    } catch {
      // Worktree may already be partially removed
    }

    log?.info({ mainRoot, worktreeRoot, branch }, "removing worktree");
    await git.raw(["worktree", "remove", worktreeRoot, "--force"]);

    // Clean up the branch (force delete — these are ephemeral Kolu-created branches)
    if (branch && branch !== "HEAD") {
      try {
        await git.raw(["branch", "-D", branch]);
        log?.info({ branch }, "deleted worktree branch");
      } catch (e) {
        log?.warn(
          { branch, err: e instanceof Error ? e.message : String(e) },
          "could not delete branch",
        );
      }
    }

    return ok(undefined);
  } catch (e) {
    return err({
      code: "GIT_FAILED",
      message: e instanceof Error ? e.message : String(e),
    });
  }
}

// ── The careful removal ─────────────────────────────────────────────────
//
// The canvas's remove above is a HUMAN verb and is forced: a person pressed
// the button on a worktree they made. These two are kolu's own, run when a
// merged work's folder is about to go, and NOTHING here may lose work — so
// neither takes a force flag, the folder is never taken from the caller (git
// says where the branch is checked out now), and every reason to keep is a
// typed answer rather than a thrown string.

const execFileAsync = promisify(execFile);

/** A READ-ONLY VERDICT: the branch is checked out nowhere on this host, the
 *  folder must be kept for one of three reasons, or it is clean and could go.
 *  `clean` carries what git said, for the removal to act on. */
export type WorktreeCheck =
  | { readonly kind: "absent" }
  | { readonly kind: "kept"; readonly why: WorktreeCheckWhy }
  | { readonly kind: "clean"; readonly path: string; readonly head: string };

/** The three reasons git alone decides, in the order they are asked — the
 *  git-decided arms of the wire's reason sum, so a git reason is added once. */
export type WorktreeCheckWhy = Extract<
  WorktreeRetireWhy,
  { readonly kind: "main-checkout" | "changes" | "unpushed" }
>;

/** What the removal came to. A refused branch delete leaves the branch —
 *  the worktree is gone either way. */
export type WorktreeRetire =
  | { readonly kind: "removed"; readonly branch: "deleted" | "kept" }
  | {
      readonly kind: "kept";
      readonly why: { readonly kind: "git-refused"; readonly words: string };
    };

/** git's own words from a failed child — stderr when it said anything, the
 *  message otherwise. The words the card shows are git's, never ours. */
function gitWords(error: unknown): string {
  const failed = error as { stderr?: string | Buffer; message?: string };
  const stderr =
    typeof failed.stderr === "string"
      ? failed.stderr
      : (failed.stderr?.toString() ?? "");
  const said = stderr.trim();
  return said !== "" ? said : (failed.message ?? String(error)).trim();
}

/** git's exit code from a child that may legitimately fail, or `null` when it
 *  failed without one (a spawn error). */
async function exitCode(run: Promise<unknown>): Promise<number | null> {
  try {
    await run;
    return 0;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "number" ? code : null;
  }
}

/** How many entries are changes in this folder — modified, staged, untracked
 *  — with the repo's OWN SETTINGS taken out of the answer.
 *
 *  `kolu`'s check is the only gate before git deletes the folder, and a
 *  person's `status.showUntrackedFiles=no` (or `diff.ignoreSubmodules`)
 *  telling status to print nothing must not turn into "the folder is clean".
 *  Both are passed EXPLICITLY, so the reading is the same on every install.
 *
 *  Two entries git hides from status BY DESIGN are counted too: a
 *  `skip-worktree` or `assume-unchanged` path is invisible to `status`
 *  however it is changed, so a folder holding either is kept. Finding them is
 *  `git ls-files -v`: `S` marks skip-worktree and a lower-case tag marks
 *  assume-unchanged. Ignored files (`.waterfall/` among them) stay out of the
 *  count: they are not changes, by kolu's rule.
 *
 *  No deadline and NO OUTPUT LIMIT: this reads a whole tree, and a bound that
 *  fits a warehouse checkout is a bound nobody can name. `execFile`'s default
 *  1 MiB buffer is one such bound — a repository with roughly twenty thousand
 *  tracked files goes over it, the read rejects, and every merged work there
 *  would be kept for ever as "its machine did not answer". A killed or
 *  truncated read answers nothing, and "nothing" here is the answer that lets
 *  the folder go, so both reads are unbounded. */
async function changedCount(folder: string): Promise<number> {
  const { stdout } = await execFileAsync(
    "git",
    [
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ],
    { cwd: folder, encoding: "utf-8", maxBuffer: Infinity },
  );
  let count = stdout.split("\n").filter((line) => line !== "").length;
  const { stdout: hidden } = await execFileAsync("git", ["ls-files", "-v"], {
    cwd: folder,
    encoding: "utf-8",
    maxBuffer: Infinity,
  });
  for (const line of hidden.split("\n")) {
    if (line === "") continue;
    const tag = line[0];
    if (tag === "S" || (tag !== undefined && tag >= "a" && tag <= "z"))
      count += 1;
  }
  return count;
}

/** WHETHER THE BRANCH'S HEAD IS ON THE FORGE — zero when it is, otherwise how
 *  many commits the remotes do not have.
 *
 *  Two ways to be pushed, and the first is the one that survives a squash
 *  merge: HEAD is the merged pull request's head or an ancestor of it. A sha
 *  git does not have proves NOTHING (exit 128) — the merge may have been read
 *  before the last fetch — so it falls to the second: no commits outside the
 *  remote-tracking refs. */
async function unpushedCount(
  folder: string,
  head: string,
  pushed: WorktreePushed,
): Promise<number> {
  if (pushed.kind === "commit") {
    const ancestor = await exitCode(
      execFileAsync("git", ["merge-base", "--is-ancestor", head, pushed.sha], {
        cwd: folder,
        encoding: "utf-8",
        timeout: GIT_QUERY_TIMEOUT_MS,
      }),
    );
    // 1 is "not an ancestor"; 128 is a commit name git does not have — and
    // anything else (a spawn failure, a timeout) is git not answering.
    if (ancestor === 0) return 0;
    if (ancestor !== 1 && ancestor !== 128)
      throw new Error(
        `git could not compare ${head} with the merged head ${pushed.sha} (exit ${ancestor ?? "none"})`,
      );
  }
  const { stdout } = await execFileAsync(
    "git",
    ["rev-list", "--count", head, "--not", "--remotes"],
    { cwd: folder, encoding: "utf-8", timeout: GIT_QUERY_TIMEOUT_MS },
  );
  // A count kolu could not read is UNKNOWN, never zero: zero is the answer
  // that lets the folder go, and guessing it is how committed work dies.
  const count = Number.parseInt(stdout.trim(), 10);
  if (!Number.isInteger(count))
    throw new Error(
      `git's unpushed count for ${head} is not a number: ${JSON.stringify(stdout)}`,
    );
  return count;
}

/** WHERE the work's branch is checked out now, and whether that folder could
 *  go without losing anything. Read-only, and every git child has exited by
 *  the time it answers — the caller's process read depends on that.
 *
 *  Throws when git cannot answer at all (no repository, or `unavailable`):
 *  "I could not look" must never reach the caller as "nothing is there". */
export async function worktreeCheck(
  repoPath: string,
  branch: string,
  pushed: WorktreePushed,
): Promise<WorktreeCheck> {
  const where = await branchCheckout(repoPath, branch);
  switch (where.kind) {
    case "not-a-repository":
      throw new Error(
        `git says ${JSON.stringify(repoPath)} is not a repository, so there is no worktree of ${JSON.stringify(branch)} to check`,
      );
    case "unavailable":
      throw new Error(
        `git could not say where ${JSON.stringify(branch)} is checked out in ${JSON.stringify(repoPath)}: ${where.reason}`,
      );
    case "repository":
      break;
    default:
      throw where satisfies never;
  }
  if (where.checkout.kind === "none") return { kind: "absent" };
  const folder = fs.realpathSync(where.checkout.path);
  // THE MAIN CHECKOUT IS NEVER A WORKTREE: git refuses it too, and this is
  // the answer that says so before any child is asked about changes.
  if (folder === where.root)
    return { kind: "kept", why: { kind: "main-checkout" } };
  const changes = await changedCount(folder);
  if (changes > 0)
    return { kind: "kept", why: { kind: "changes", count: changes } };
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: folder,
    encoding: "utf-8",
    timeout: GIT_QUERY_TIMEOUT_MS,
  });
  const head = stdout.trim();
  const unpushed = await unpushedCount(folder, head, pushed);
  if (unpushed > 0)
    return { kind: "kept", why: { kind: "unpushed", count: unpushed } };
  return { kind: "clean", path: folder, head };
}

/** Escape a branch name for `git config --get-regexp`'s pattern. */
const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Forget `branch.<name>.<key>` if there is a section, so a deleted branch
 *  does not leave its upstream settings behind. Absence is nothing to do. */
async function dropBranchSection(
  root: string,
  branch: string,
  log?: Logger,
): Promise<void> {
  const present = await exitCode(
    execFileAsync(
      "git",
      ["config", "--get-regexp", `^branch\\.${escapeRegex(branch)}\\.`],
      { cwd: root, encoding: "utf-8", timeout: GIT_QUERY_TIMEOUT_MS },
    ),
  );
  // 1 is "no such key" — there is no section to drop.
  if (present === 1) return;
  if (present !== 0)
    throw new Error(
      `git could not read the config section of ${JSON.stringify(branch)} (exit ${present ?? "none"})`,
    );
  await execFileAsync(
    "git",
    ["config", "--remove-section", `branch.${branch}`],
    {
      cwd: root,
      encoding: "utf-8",
      timeout: GIT_QUERY_TIMEOUT_MS,
    },
  );
  log?.info({ branch }, "dropped the deleted branch's config section");
}

/** THE REMOVAL — git's plain `worktree remove` (never `--force`), then the
 *  local branch only while it still points at the commit the check saw.
 *
 *  git refuses a locked worktree, one holding submodules, one with a modified
 *  or untracked file; every refusal is `kept` with git's words, which is what
 *  the card shows. The branch delete is `git update-ref -d <ref> <old>`: a
 *  compare-and-delete, so a branch that moved between the check and here is
 *  left alone (`branch: "kept"`), never a second commit's work deleted. */
export async function worktreeRetire(
  repoPath: string,
  branch: string,
  checked: { readonly path: string; readonly head: string },
  log?: Logger,
): Promise<WorktreeRetire> {
  const root = await resolveMainRepoRoot(repoPath);
  log?.info(
    { root, path: checked.path, branch },
    "retiring a merged work's worktree",
  );
  try {
    // NO DEADLINE: deleting a whole tree (installed packages, a build
    // directory) takes as long as it takes, and a kill here leaves a
    // half-deleted folder that git then refuses to touch. This is not a
    // query — it is the removal itself, and it runs to its end.
    await execFileAsync("git", ["worktree", "remove", checked.path], {
      cwd: root,
      encoding: "utf-8",
    });
  } catch (error) {
    return {
      kind: "kept",
      why: { kind: "git-refused", words: gitWords(error) },
    };
  }
  let deleted = true;
  try {
    await execFileAsync(
      "git",
      ["update-ref", "-d", `refs/heads/${branch}`, checked.head],
      { cwd: root, encoding: "utf-8", timeout: GIT_QUERY_TIMEOUT_MS },
    );
  } catch (error) {
    deleted = false;
    log?.warn(
      { branch, err: gitWords(error) },
      "the worktree went, but its branch did not (it moved, or git refused)",
    );
  }
  if (deleted) {
    // AFTER THE FOLDER IS GONE the answer is `removed`: a leftover
    // `branch.<name>` section is a nuisance, not a failed removal, and
    // reporting one would put "its machine did not answer" on a folder that
    // no longer exists. Loud in the log, never a verdict.
    try {
      await dropBranchSection(root, branch, log);
    } catch (error) {
      log?.warn(
        { branch, err: gitWords(error) },
        "the branch went, but its config section did not",
      );
    }
  }
  return { kind: "removed", branch: deleted ? "deleted" : "kept" };
}

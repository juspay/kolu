/**
 * Git repository resolution — resolves repo context from a directory path.
 *
 * Pure git operations with no server dependencies. The server's metadata
 * provider calls these functions and bridges results into its event system.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { WatchAsker } from "kolu-io";
import type { Logger } from "kolu-shared";
import type { SimpleGit } from "simple-git";
import { backgroundGit, backgroundGitEnv } from "./background.ts";
import { watchGitConfig } from "./config-watcher.ts";
import { watchCwdForGitDir } from "./cwd-git-watcher.ts";
import { err, type GitResult, ok } from "./errors.ts";
import { GIT_QUERY_TIMEOUT_MS } from "./git-dir.ts";
import { watchGitHead } from "./head-watcher.ts";
import type { GitInfo } from "./schemas.ts";

const execFileAsync = promisify(execFile);

/** Strip embedded credentials (`https://user:token@host/…` → `https://host/…`)
 *  before a remote URL is persisted or published. scp-style `git@host:path`
 *  carries no secret (the `git` user is not a credential) and is returned
 *  unchanged. */
function stripRemoteCredentials(url: string): string {
  try {
    const u = new URL(url);
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
      return u.toString();
    }
    return url;
  } catch {
    return url;
  }
}

/** Best-effort `origin` remote URL with credentials stripped, or null when
 *  the repo has no `origin` (or git fails). Never throws — a remote-less repo
 *  is normal (#1244), so this degrades to null rather than failing the whole
 *  GitInfo resolve. */
async function resolveRemoteUrl(
  git: SimpleGit,
  log?: Logger,
): Promise<string | null> {
  try {
    const url = (await git.raw(["remote", "get-url", "origin"])).trim();
    return url ? stripRemoteCredentials(url) : null;
  } catch (e) {
    log?.debug(
      { err: e instanceof Error ? e.message : String(e) },
      "git: no origin remote",
    );
    return null;
  }
}

/** Fast check: does a .git entry exist in this directory? (stat, not a git subprocess) */
export function hasGitDir(cwd: string): boolean {
  try {
    fs.accessSync(path.join(cwd, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** The main checkout of a repository whose git dir is NOT a `.git` inside it:
 *  a submodule, or a `git init --separate-git-dir`. The git dir's parent is
 *  some other folder, and for a submodule it is inside the parent project's
 *  `.git`, where git answers for the wrong repository.
 *
 *  From inside that checkout git names it. From one of its linked worktrees
 *  the git dir's own `core.worktree` does, which a submodule always has. A
 *  separate git dir records none, so there the answer is the git dir itself,
 *  which is how `git worktree list` names it too. */
async function checkoutOfDetachedGitDir(
  git: SimpleGit,
  cwd: string,
  commonDir: string,
): Promise<string> {
  const gitDir = await fs.promises.realpath(
    path.resolve(cwd, (await git.raw(["rev-parse", "--git-dir"])).trim()),
  );
  if (gitDir === commonDir)
    return (await git.revparse(["--show-toplevel"])).trim();
  // Asked FROM the git dir: with `extensions.worktreeConfig` the setting is in
  // the main checkout's own config, which a linked worktree does not read.
  const { stdout } = await execFileAsync(
    "git",
    ["config", "--default", "", "--get", "core.worktree"],
    {
      cwd: commonDir,
      encoding: "utf-8",
      env: backgroundGitEnv(),
      timeout: GIT_QUERY_TIMEOUT_MS,
    },
  );
  const configured = stdout.trim();
  if (configured === "") return commonDir;
  // Relative to the git dir, as git reads it.
  return fs.promises.realpath(path.resolve(commonDir, configured));
}

/** THE REPOSITORY'S ROOT, by kolu's one rule — the folder the shared git
 *  dir (`--git-common-dir`) belongs to, symlinks resolved. For a checkout or
 *  any of its linked worktrees that is the main checkout's folder; for a bare
 *  repository it is the repository itself (`/foo.git`), or the folder holding
 *  a bare `.git`. A submodule's git dir lives in its parent project
 *  (`/super/.git/modules/lib`), so its folder is asked of git, never read off
 *  that path ({@link checkoutOfDetachedGitDir}). What `resolveGitInfo` calls
 *  `mainRepoRoot`, and what a branch's checkout is answered against
 *  ({@link branchCheckout}), so two spellings of one repository name one root.
 *  Throws what git throws. */
export async function repositoryRootOf(
  git: SimpleGit,
  cwd: string,
): Promise<{
  readonly root: string;
  readonly bare: boolean;
  readonly commonDir: string;
}> {
  const bare =
    (await git.raw(["rev-parse", "--is-bare-repository"])).trim() === "true";
  // Relative to cwd (where simple-git runs), not to any root; realpath so
  // `/tmp` and `/private/tmp` are one folder.
  const commonDir = await fs.promises.realpath(
    path.resolve(
      cwd,
      (await git.raw(["rev-parse", "--git-common-dir"])).trim(),
    ),
  );
  if (!bare)
    return {
      root:
        path.basename(commonDir) === ".git"
          ? path.dirname(commonDir)
          : await checkoutOfDetachedGitDir(git, cwd, commonDir),
      bare,
      commonDir,
    };
  // Three shapes of a bare repository:
  //   /proj/.git        → root /proj
  //   /foo.git          → root /foo.git
  //   /foo (bare dir)   → root /foo
  return {
    root:
      path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir,
    bare,
    commonDir,
  };
}

/** Resolve git context for a directory. Returns an error result if not in a
 *  git repo or if the git command fails. */
export async function resolveGitInfo(
  cwd: string,
  log?: Logger,
): Promise<GitResult<GitInfo>> {
  try {
    const git = backgroundGit(cwd);
    // Bare repos (core.bare=true) have no work tree, so `--show-toplevel`
    // throws on them. Detect up front and return a GitInfo rooted at the
    // bare repo's own location — the palette consumer treats the result as
    // "a repo you can spawn a worktree from," which is exactly right.
    const { root, bare, commonDir } = await repositoryRootOf(git, cwd);
    if (bare) {
      // The location comes from the git dir, not cwd: for project layouts
      // where a bare `.git` sits inside a working dir (`/home/user/proj/.git`
      // with sibling `proj/.worktrees/`), cwd can be anywhere around `.git` —
      // falling back to `basename(cwd)` would report the wrong name (e.g.
      // `.worktrees`).
      const repoRoot = root;
      const gitDirBase = path.basename(commonDir);
      const repoName =
        gitDirBase === ".git"
          ? path.basename(repoRoot)
          : gitDirBase.replace(/\.git$/, "");
      let branch: string;
      try {
        branch = (await git.raw(["symbolic-ref", "--short", "HEAD"])).trim();
      } catch {
        // Detached HEAD in a bare repo (unusual but possible).
        branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
      }
      return ok({
        repoRoot,
        repoName,
        worktreePath: repoRoot,
        branch,
        isWorktree: false,
        mainRepoRoot: repoRoot,
        remoteUrl: await resolveRemoteUrl(git, log),
        isBare: true,
      });
    }
    const repoRoot = (await git.revparse(["--show-toplevel"])).trim();
    let branch: string;
    try {
      branch = (await git.raw(["symbolic-ref", "--short", "HEAD"])).trim();
    } catch {
      branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
    }
    // The repository's root by the one rule: for a linked worktree it is the
    // main checkout, which is also where the real repo name is read from.
    const mainRepoRoot = root;
    const isWorktree = mainRepoRoot !== repoRoot;
    return ok({
      repoRoot,
      repoName: path.basename(mainRepoRoot),
      worktreePath: cwd,
      branch,
      isWorktree,
      mainRepoRoot,
      remoteUrl: await resolveRemoteUrl(git, log),
      isBare: false,
    });
  } catch (e) {
    // Log so unexpected failures (permission errors, missing git binary)
    // surface instead of being silently treated as "not a repo".
    const message = e instanceof Error ? e.message : String(e);
    // "not a git repository" is the expected case — log at debug, not error.
    if (/not a git repository/i.test(message)) {
      log?.debug({ err: message, cwd }, "git: not a repo");
      return err({ code: "NOT_A_REPO" });
    }
    log?.error({ err: message, cwd }, "git: resolveGitInfo failed");
    return err({ code: "GIT_FAILED", message });
  }
}

/** Compare two GitInfo values for equality. */
export function gitInfoEqual(a: GitInfo | null, b: GitInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.repoRoot === b.repoRoot &&
    a.branch === b.branch &&
    a.worktreePath === b.worktreePath &&
    a.remoteUrl === b.remoteUrl &&
    a.isBare === b.isBare
  );
}

/**
 * Subscribe to the GitInfo stream for a cwd. Owns the full resolve + watch
 * + re-resolve loop: initial resolve, dedup via `gitInfoEqual`, and the
 * two watcher modes — `.git/HEAD` while in a repo, the cwd entry watcher
 * while out, swapping as the resolved state flips. The cwd watcher is what
 * makes `git init` in the current shell cwd reach the client without an
 * OSC 7 re-emit (the shell doesn't re-emit because cwd didn't change).
 *
 * `onChange` fires for the FIRST answer unconditionally — `null` (not a repo)
 * included, so a caller can tell "resolved, not a repo" from "not resolved yet"
 * — then once per actual change, never for a dedup miss. Initial resolve is
 * best-effort: if the cwd isn't a git repo at start, the cwd
 * watcher sits waiting for `.git` to appear; the HEAD watcher takes over
 * once it does.
 *
 * Callers are the sole source of truth for current GitInfo — never re-read
 * the value elsewhere to drive control flow. The returned handle's `stop()`
 * tears down whichever watcher is active; `setCwd(next)` swaps the watched
 * directory.
 */
type WatcherMode = "head" | "cwd";
type WatcherSlot = { mode: WatcherMode; stop: () => void };

export function subscribeGitInfo(
  initialCwd: string,
  asker: WatchAsker,
  onChange: (info: GitInfo | null) => void,
  log?: Logger,
): { setCwd(next: string): void; stop(): void } {
  let currentCwd = initialCwd;
  let currentInfo: GitInfo | null = null;
  // False until the first answer is published: that one goes out even when it
  // is `null`, because "not a repo" is an answer the caller has not heard yet.
  let answered = false;
  // Head mode watches `.git/HEAD` (in-repo); cwd mode watches the parent
  // for `.git` appearing (out-of-repo). The two are mutually exclusive.
  let watcher: WatcherSlot | null = null;
  // Set by `stop()` so an in-flight `resolve()` that resumes after teardown
  // can't re-install a watcher via `ensureMode` — the resulting orphan
  // would leak past the subscription's lifetime.
  let stopped = false;

  function handleWatcherEvent(): void {
    void resolve();
  }

  function install(mode: WatcherMode): () => void {
    if (mode === "cwd") {
      return watchCwdForGitDir(currentCwd, asker, handleWatcherEvent, log);
    }
    // In-repo: watch HEAD (branch identity) and the shared config (remote URL)
    // together — a change to either re-resolves GitInfo. Both are refcounted
    // shared singletons, so this adds no OS handle when another watcher on the
    // same repo already exists.
    const stopHead = watchGitHead(currentCwd, asker, handleWatcherEvent, log);
    const stopConfig = watchGitConfig(
      currentCwd,
      asker,
      handleWatcherEvent,
      log,
    );
    return () => {
      stopHead();
      stopConfig();
    };
  }

  function ensureMode(mode: WatcherMode): void {
    if (watcher?.mode === mode) return;
    watcher?.stop();
    watcher = { mode, stop: install(mode) };
  }

  function tearDownWatchers(): void {
    watcher?.stop();
    watcher = null;
  }

  async function resolve(): Promise<void> {
    const cwdAtStart = currentCwd;
    const result = await resolveGitInfo(cwdAtStart, log);
    // Discard the result if the subscription was stopped during the await:
    // `ensureMode` would otherwise install a fresh watcher with no path to
    // retire it, and `onChange` would fire past the caller's stop barrier.
    if (stopped) return;
    // Discard the result if cwd flipped during the await — a fresh resolve
    // is already in flight for the new cwd and will publish the right
    // state. Acting on a stale cwd here would re-swap watchers and emit a
    // GitInfo for a directory we're no longer in.
    if (cwdAtStart !== currentCwd) return;
    // A failure other than "not a repo" (git missing, dubious ownership, a
    // timeout) is NOT an answer: publishing `null` would tell the caller "not
    // a repo" when the sensor never found out. Log it, keep watching for
    // `.git`, and publish nothing — the caller stays on what it last heard.
    if (!result.ok && result.error.code !== "NOT_A_REPO") {
      log?.error(
        { code: result.error.code, cwd: currentCwd },
        "git resolution failed",
      );
      ensureMode("cwd");
      return;
    }
    const next: GitInfo | null = result.ok ? result.value : null;
    ensureMode(next !== null ? "head" : "cwd");
    if (answered && gitInfoEqual(next, currentInfo)) return;
    answered = true;
    currentInfo = next;
    onChange(next);
  }

  // Kick the watcher install off immediately (before the first `resolve()`
  // await) so the window where fs events could be dropped is as small as
  // possible. `hasGitDir` is a single fast stat that picks the likely mode
  // up front, avoiding a cwd→head install/retire flip once `resolve()`
  // confirms the repo. The install itself now settles asynchronously (the
  // leaf watcher resolves its git dir off the event loop); any event in that
  // sub-millisecond attach window is covered by `resolve()` re-reading
  // current state and by the `setCwd` defense below.
  ensureMode(hasGitDir(currentCwd) ? "head" : "cwd");
  void resolve();

  return {
    setCwd(next: string): void {
      if (stopped) return;
      if (next === currentCwd) {
        // Same cwd — the cwd watcher catches `.git` appearing. This is a
        // belt-and-braces re-resolve for platforms or filesystems where the
        // watcher might miss the event (e.g. polling fallback under a
        // bind-mounted container fs).
        if (currentInfo === null && hasGitDir(next)) void resolve();
        return;
      }
      currentCwd = next;
      tearDownWatchers();
      ensureMode(hasGitDir(next) ? "head" : "cwd");
      void resolve();
    },
    stop(): void {
      stopped = true;
      tearDownWatchers();
    },
  };
}

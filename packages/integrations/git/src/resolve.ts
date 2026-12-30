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

/** Fast check: is this folder the top of a repository on disk — a checkout
 *  with a `.git` entry, or a bare repository holding `HEAD` and `objects`?
 *  Stats only, like {@link hasGitDir}. The folder above a submodule's git
 *  dir (`super/.git/modules/vendor` for `vendor/lib`) is neither. */
export function isRepositoryTop(dir: string): boolean {
  if (hasGitDir(dir)) return true;
  try {
    fs.accessSync(path.join(dir, "HEAD"));
    fs.accessSync(path.join(dir, "objects"));
    return true;
  } catch {
    return false;
  }
}

/** The shared git dir git names when asked in `dir`, the step that confirms
 *  every root not taken by identity. Three outcomes:
 *
 *  - git answers: its shared git dir, symlinks resolved;
 *  - git ran and named no repository (it exited non-zero, "not a git
 *    repository" included), or `dir` is no folder: null;
 *  - git could not answer (killed, timed out, never started): throws, with
 *    git's own words. A non-answer is never read as "no", or a root would be
 *    taken on trust again.
 *
 *  Its own child, not the caller's `simple-git` client: only an exit code
 *  tells a refusal from a git that never answered. */
async function sharedGitDirIn(dir: string): Promise<string | null> {
  const folder = await fs.promises.stat(dir).then(
    (stat) => stat.isDirectory(),
    (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return false;
      throw e;
    },
  );
  if (!folder) return null;
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--git-common-dir"],
      {
        cwd: dir,
        encoding: "utf-8",
        env: backgroundGitEnv(),
        timeout: GIT_QUERY_TIMEOUT_MS,
      },
    ));
  } catch (e) {
    // An exit code is git's answer; a signal or a spawn error is none.
    if (e instanceof Error && "code" in e && typeof e.code === "number")
      return null;
    throw new Error(
      `git could not say which repository ${dir} belongs to: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }
  return fs.promises.realpath(path.resolve(dir, stdout.trim()));
}

/** The folder above the shared git dir `commonDir`, when that folder's own
 *  `.git` entry leads to `commonDir`; otherwise null. A `.git` is its
 *  folder's by identity, so the common case asks git nothing. Any other name
 *  (`project/.bare` behind a `project/.git` pointer file, a git dir kept in
 *  its checkout as `c/.gitdata`) counts only when git, asked in the folder
 *  above, names `commonDir` back: `outer/foo.git` inside an unrelated
 *  repository `outer`, or a submodule's `super/.git/modules/lib`, does not. */
async function folderAboveOwning(commonDir: string): Promise<string | null> {
  const above = path.dirname(commonDir);
  if (path.basename(commonDir) === ".git") return above;
  if (!hasGitDir(above)) return null;
  return (await sharedGitDirIn(above)) === commonDir ? above : null;
}

/** The checkout `commonDir` records in its own `core.worktree` — what a
 *  submodule's git dir always carries — or null when it records none (a bare
 *  repository, a `--separate-git-dir`). Read AT the git dir: with
 *  `extensions.worktreeConfig` the setting lives in the main checkout's own
 *  config, which a linked worktree does not read. The recorded folder counts
 *  only when git, asked there, names `commonDir` ({@link sharedGitDirIn}).
 *  Throws, naming both paths, when it names anything else: a moved or stale
 *  record, where any root kolu picked would be another repository's. */
async function recordedCheckoutOf(commonDir: string): Promise<string | null> {
  const recorded = (
    await backgroundGit(commonDir).raw([
      "config",
      "--default",
      "",
      "--get",
      "core.worktree",
    ])
  ).trim();
  if (recorded === "") return null;
  // Relative to the git dir, as git reads it.
  const checkout = path.resolve(commonDir, recorded);
  const named = await sharedGitDirIn(checkout);
  if (named !== commonDir)
    throw new Error(
      `git dir ${commonDir} records checkout ${checkout} where git ${
        named === null ? "finds no repository" : `uses ${named}`
      }`,
    );
  return fs.promises.realpath(checkout);
}

/** THE REPOSITORY'S ROOT, by kolu's one rule, confirmed by git. `commonDir`
 *  is the shared git dir (`--git-common-dir`, symlinks resolved); the first
 *  of these that applies is the root:
 *
 *  1. the folder above `commonDir`, when its own `.git` leads there
 *     ({@link folderAboveOwning}): a plain checkout, `project/.git` or
 *     `project/.bare` with worktrees;
 *  2. asked from the main checkout itself (`--git-dir` is `commonDir`):
 *     git's `--show-toplevel`, which is how a submodule's checkout is found;
 *  3. the checkout `commonDir` records ({@link recordedCheckoutOf}), which
 *     finds a submodule's checkout from one of its linked worktrees;
 *  4. `commonDir` itself: a bare `foo.git`, or a git dir kept outside its
 *     checkout asked from a linked worktree (git keeps no pointer back, so
 *     that one repository has two roots).
 *
 *  Every answer holds one invariant: git, asked at the root, names
 *  `commonDir`. What `resolveGitInfo` calls `mainRepoRoot`, and what a
 *  branch's checkout is answered against ({@link branchCheckout}). `bare` is
 *  git's `--is-bare-repository` at `cwd`: true when asked from a place with
 *  no working tree. Throws what git throws, and on a stale `core.worktree`. */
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
  const commonDir = await realGitPath(git, cwd, "--git-common-dir");
  const above = await folderAboveOwning(commonDir);
  if (above !== null) return { root: above, bare, commonDir };
  if (!bare && (await realGitPath(git, cwd, "--git-dir")) === commonDir)
    return {
      root: (await git.revparse(["--show-toplevel"])).trim(),
      bare,
      commonDir,
    };
  return {
    root: (await recordedCheckoutOf(commonDir)) ?? commonDir,
    bare,
    commonDir,
  };
}

/** A `git rev-parse` git-dir flag where the caller stands, as a real
 *  absolute path, through the caller's own client. Here every failure is
 *  fatal and throws git's words (`not a git repository` is how
 *  `resolveGitInfo` tells NOT_A_REPO), so it needs none of
 *  {@link sharedGitDirIn}'s three outcomes, which exist only for asking
 *  about some other folder. */
async function realGitPath(
  git: SimpleGit,
  cwd: string,
  flag: "--git-common-dir" | "--git-dir",
): Promise<string> {
  return fs.promises.realpath(
    path.resolve(cwd, (await git.raw(["rev-parse", flag])).trim()),
  );
}

/** The repository's name, read off its root: a root that is the git dir
 *  itself (`foo.git`, a bare `foo`) is named without a trailing `.git`;
 *  any other root by its folder's name (`project` for `project/.bare`). */
function repositoryNameOf(root: string, commonDir: string): string {
  return root === commonDir
    ? path.basename(commonDir).replace(/\.git$/, "")
    : path.basename(root);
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
    // Named off the root, never off cwd: in a project layout (`proj/.git`
    // bare, with sibling `proj/.worktrees/`) cwd can be anywhere around the
    // git dir, and `basename(cwd)` would report e.g. `.worktrees`.
    const repoName = repositoryNameOf(root, commonDir);
    if (bare) {
      const repoRoot = root;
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
    // main checkout (or the bare repository the worktree belongs to).
    const mainRepoRoot = root;
    const isWorktree = mainRepoRoot !== repoRoot;
    return ok({
      repoRoot,
      repoName,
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

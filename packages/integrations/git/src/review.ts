/**
 * Diff review — powers the Code tab's Local and Branch modes.
 *
 * Two operations, each parameterized by a `mode`:
 *   - `getStatus(repoPath, mode)` → files changed for that mode.
 *   - `getDiff(repoPath, filePath, mode)` → raw unified-diff string for
 *     the file, plus the resolved old/new path names. Consumed by
 *     `@pierre/diffs`'s `parsePatchFiles` on the client.
 *
 * Modes:
 *   - `local`: working tree vs `HEAD`, or vs nothing before the first
 *     commit. Includes untracked files.
 *   - `branch`: working tree vs `merge-base(HEAD, origin/<default>)` —
 *     same answer a PR's "Files changed" tab gives, computed locally and
 *     forge-agnostically. Untracked files are excluded (they can't ship).
 *
 * The diff itself is produced by `git diff`; `getDiff` passes it through
 * when it is a patch and says what happens otherwise. Untracked files in
 * local mode go through `git diff --no-index`, which exits 1 by design when
 * files differ; we capture stdout regardless.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import { Result, Schema } from "effect";
import type { Logger } from "kolu-shared";
import type { SimpleGit } from "simple-git";
import { backgroundGit, backgroundGitEnv } from "./background.ts";
import { err, type GitResult, ok } from "./errors.ts";
import { assertRealpathUnder, resolveUnder } from "./safe-path.ts";
import {
  type GitBaseRef,
  type GitBranchStatus,
  type GitChangedFile,
  type GitChangeStatus,
  GitChangeStatusSchema,
  type GitDiffMode,
  type GitDiffOutput,
  type GitStatusOutput,
  type GitWorkingTreeSummary,
} from "./schemas.ts";
import { detectDefaultBranch } from "./worktree.ts";

const execFileP = promisify(execFile);

/** Coerce a raw porcelain / name-status letter into the typed enum.
 *
 *  Every letter git actually emits from `git status --porcelain` or `git
 *  diff --name-status` is a member of `GitChangeStatusSchema` — an
 *  unrecognized letter means git surfaced something we've never seen (its
 *  own docs call name-status's `X` "most probably a bug, please report
 *  it"). Silently folding that into "?" would misreport a genuinely
 *  tracked/committed file as untracked — a real UI lie in `branch` mode,
 *  which never has untracked files at all. Both call sites (`getStatus`'s
 *  local and branch paths) sit inside its try/catch, so this throw comes
 *  out the other end as a loud `GIT_FAILED` result, not a corrupted file
 *  list. */
const decodeChangeStatus = Schema.decodeUnknownResult(GitChangeStatusSchema);

function toChangeStatus(letter: string): GitChangeStatus {
  const parsed = decodeChangeStatus(letter);
  if (Result.isFailure(parsed)) {
    throw new Error(
      `git-review: unrecognized change-status letter ${JSON.stringify(letter)}`,
    );
  }
  return parsed.success;
}

/** True if the repo has an `origin` remote configured. A repo with no
 *  remote can never resolve a base branch, so branch mode degrades to
 *  "no base" rather than an actionable "go fetch" error. */
async function hasOriginRemote(git: SimpleGit): Promise<boolean> {
  const remotes = (await git.raw(["remote"])).split("\n");
  return remotes.includes("origin");
}

/** Whether HEAD names a commit; a new repository has none until its first.
 *  `--quiet` is load-bearing: with it git answers "no" by exiting 1 with
 *  nothing on stderr, which simple-git hands back as an empty answer, not an
 *  error. git gives that same empty answer when it cannot read the branch
 *  HEAD points at, so that case is told apart and throws: a damaged
 *  repository is not a new one. */
async function hasCommit(git: SimpleGit): Promise<boolean> {
  const head = await git.raw(["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head.trim() !== "") return true;
  const header = await git.raw([
    "status",
    "--porcelain=v2",
    "--branch",
    "--untracked-files=no",
  ]);
  if (/^# branch\.head \(unknown\)$/m.test(header))
    throw new Error("git cannot read the branch HEAD points at");
  return false;
}

/** What local mode compares with: HEAD, or git's empty tree before the first
 *  commit, so every file reads as added. git names the tree itself, because
 *  its hash depends on the repository's object format. */
async function resolveLocalBase(git: SimpleGit): Promise<string> {
  if (await hasCommit(git)) return "HEAD";
  return (await git.raw(["hash-object", "-t", "tree", "/dev/null"])).trim();
}

/** Whether `rel` is a file git has never been told about: something is on
 *  disk there, and the index holds nothing at or under that path. Only then
 *  is its whole content the diff. A folder replaced by a file still has its
 *  old files in the index, so it is not, and its diff is the tree diff.
 *  `lstat` reads nothing and follows no link: it says only that an entry
 *  exists. The path is a name, never a pattern, as in `gitDiff`. */
async function isUntracked(
  git: SimpleGit,
  rel: string,
  abs: string,
): Promise<boolean> {
  if (!fs.lstatSync(abs, { throwIfNoEntry: false })) return false;
  const indexed = await git.raw([
    "--literal-pathspecs",
    "ls-files",
    "-z",
    "--",
    rel,
  ]);
  return indexed === "";
}

/**
 * Resolve the base ref for branch mode: `origin/<defaultBranch>` and the
 * merge-base SHA between it and HEAD.
 *
 * Returns `ok(null)` when the repo has no base to compare against at all
 * (a freshly-`git init`'d repo with no `origin` remote, or with no commit of
 * its own yet): branch mode is meaningless there, not broken, so callers
 * degrade to an empty diff instead of erroring on every repo-change tick
 * (#1244). The actionable `BASE_BRANCH_NOT_FOUND` is reserved for the
 * genuinely-fixable case — an `origin` remote exists but its default branch
 * hasn't been fetched yet, in a repository that has a commit.
 */
async function resolveBase(
  repoPath: string,
): Promise<GitResult<GitBaseRef | null>> {
  const git = backgroundGit(repoPath);
  // Asked first: with no commit of our own there is nothing to compare,
  // whatever the remote holds or has not fetched yet.
  if (!(await hasCommit(git))) return ok(null);
  const defaultBranch = await detectDefaultBranch(repoPath);
  const ref = `origin/${defaultBranch}`;
  try {
    await git.raw(["rev-parse", "--verify", `${ref}^{commit}`]);
  } catch {
    if (!(await hasOriginRemote(git))) return ok(null);
    return err({
      code: "BASE_BRANCH_NOT_FOUND",
      ref,
      message:
        `No base branch found — ${ref} doesn't exist. ` +
        `Run: git fetch origin && git remote set-head origin --auto`,
    });
  }
  const sha = (await git.raw(["merge-base", "HEAD", ref])).trim();
  return ok({ ref, sha });
}

/**
 * Parse `git diff --name-status -z <rev>` output into changed files.
 *
 * `-z` emits a flat NUL-separated token stream, never line/TAB text and
 * never C-quoted — so paths containing newlines, tabs, quotes, backslashes,
 * or non-ASCII bytes round-trip verbatim (and feed back into `getDiff`'s
 * pathspec intact). The TAB/newline split this replaced mangled exactly
 * those paths because `core.quotePath=false` still C-quotes control chars
 * and quote/backslash bytes.
 *
 * Each record is the status field followed by its path(s):
 *   - regular: `<letter>\0<path>` (e.g. `A\0foo.md`);
 *   - rename/copy: `<R|C><score>\0<old>\0<new>` — two paths; the *new*
 *     path is the one under review.
 * We walk the token stream and consume one or two paths per status field
 * based on the leading letter.
 */
export function parseNameStatus(raw: string): GitChangedFile[] {
  const files: GitChangedFile[] = [];
  // Trailing NUL leaves an empty final token; drop empties as we go.
  const tokens = raw.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const field = tokens[i++];
    if (!field) continue; // skip the empty tail / stray separators
    const letter = field[0] ?? "";
    const status = toChangeStatus(letter);
    // Renames (`R<score>`) and copies (`C<score>`) carry two paths; every
    // other status carries one.
    const isRenameOrCopy = letter === "R" || letter === "C";
    if (isRenameOrCopy) {
      const oldPath = tokens[i++];
      const filePath = tokens[i++];
      if (!filePath) continue;
      files.push({
        path: filePath,
        status,
        ...(oldPath && { oldPath }),
      });
    } else {
      const filePath = tokens[i++];
      if (!filePath) continue;
      files.push({ path: filePath, status });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** A porcelain status column carries a real change unless it's unmodified
 *  (" ") or untracked ("?") — the predicate the staged/modified counts share. */
function isTrackedChange(column: string): boolean {
  return column !== " " && column !== "?";
}

/**
 * Working-tree status vs HEAD — the whole `local`-mode result, read from a
 * single `git status` call: the file list (one entry per modified, added,
 * deleted, renamed, copied, conflicted, or untracked file; ignored files
 * excluded), the branch-tracking header, and the staged/modified/untracked
 * section counts. simple-git already parses all three off `git status
 * --porcelain --branch`; the latter two were discarded before R4.7.
 */
async function getLocalStatus(repoPath: string): Promise<{
  files: GitChangedFile[];
  branch: GitBranchStatus;
  workingTree: GitWorkingTreeSummary;
}> {
  const git = backgroundGit(repoPath);
  const status = await git.status();

  // `files` covers tracked changes; `not_added` covers untracked paths.
  // Deduplicate via `path` — status rows may overlap with not_added for
  // intent-to-add paths.
  const seen = new Map<string, GitChangedFile>();
  for (const f of status.files) {
    // working_dir takes precedence; fall back to index.
    const letter = f.working_dir !== " " ? f.working_dir : f.index;
    seen.set(f.path, {
      path: f.path,
      status: toChangeStatus(letter),
      ...(f.from && { oldPath: f.from }),
    });
  }
  for (const p of status.not_added) {
    if (!seen.has(p)) seen.set(p, { path: p, status: "?" });
  }

  // simple-git types `current` as `string | null` defensively (it's the
  // class's pre-parse default), but a real `git status -b` invocation
  // always emits the `##` branch header — `current` is never actually
  // null, not even on a detached HEAD (git names it literally "HEAD"
  // there; see `GitBranchStatusSchema`). Assert rather than default to a
  // placeholder: a genuinely null `current` means `-b`'s header line
  // didn't parse at all, which should surface loudly, not silently degrade
  // `name`.
  if (status.current === null) {
    throw new Error(
      "git-review: `git status -b` produced no branch header (status.current is null)",
    );
  }

  // The two porcelain columns answer different questions: the index column
  // ("staged") and the working-tree column ("modified") move independently as
  // `git add`/edit shuffle a file between them, so each is counted from its own
  // column rather than from the collapsed `files[]` code above.
  const branch: GitBranchStatus = {
    name: status.current,
    upstream: status.tracking,
    ahead: status.ahead,
    behind: status.behind,
  };
  const workingTree: GitWorkingTreeSummary = {
    staged: status.files.filter((f) => isTrackedChange(f.index)).length,
    modified: status.files.filter((f) => isTrackedChange(f.working_dir)).length,
    untracked: status.not_added.length,
  };

  return {
    files: [...seen.values()].sort((a, b) => a.path.localeCompare(b.path)),
    branch,
    workingTree,
  };
}

/**
 * File list for `mode`. In `branch` mode the list comes from
 * `git diff --name-status <merge-base>` — which naturally excludes
 * untracked files (they aren't in any tree git compares against).
 */
export async function getStatus(
  repoPath: string,
  mode: GitDiffMode,
  log?: Logger,
): Promise<GitResult<GitStatusOutput>> {
  try {
    if (mode === "local") {
      const { files, branch, workingTree } = await getLocalStatus(repoPath);
      return ok({ mode: "local", files, branch, workingTree });
    }
    // Branch mode compares HEAD against a merge-base, not the working tree, so
    // the working-tree section counts and the HEAD-vs-upstream tracking header
    // don't apply — the `branch` arm of the union simply doesn't carry them (the
    // no-fallback distinction: a field that doesn't apply is absent, not nulled).
    const baseResult = await resolveBase(repoPath);
    if (!baseResult.ok) return baseResult;
    // No base to diff against (remote-less repo): nothing to show, not an
    // error — branch mode is meaningless here (#1244).
    if (baseResult.value === null)
      return ok({ mode: "branch", files: [], base: null });
    const raw = await gitDiff(repoPath, [
      "--name-status",
      "-z",
      baseResult.value.sha,
    ]);
    return ok({
      mode: "branch",
      files: parseNameStatus(raw),
      base: baseResult.value,
    });
  } catch (e) {
    log?.error(
      { err: e instanceof Error ? e.message : String(e), repoPath, mode },
      "git-review: getStatus failed",
    );
    return err({
      code: "GIT_FAILED",
      message: e instanceof Error ? e.message : String(e),
    });
  }
}

type RawDiffReading =
  | { kind: "empty" }
  | { kind: "not-a-patch"; firstLine: string }
  | {
      kind: "patch";
      patch: string;
      hasHunks: boolean;
      oldAbsent: boolean;
      newAbsent: boolean;
      binary: boolean;
    };

/** Single home for raw-diff parsing. git's answer is empty, not a patch
 *  (with its first line, cut at 120 characters, for the error), or a patch
 *  with every classification flag the wire schema gates rendering on;
 *  `getDiff` only acts on the verdict. */
function readRawDiff(rawDiff: string): RawDiffReading {
  if (!rawDiff.trim().length) return { kind: "empty" };
  if (!rawDiff.startsWith("diff --git ")) {
    const lineEnd = rawDiff.indexOf("\n");
    const firstLine = lineEnd === -1 ? rawDiff : rawDiff.slice(0, lineEnd);
    return { kind: "not-a-patch", firstLine: firstLine.slice(0, 120) };
  }
  return {
    kind: "patch",
    patch: rawDiff,
    // A pure rename produces a header (similarity index, rename from/to)
    // but no @@ hunks. The client renders renames via the
    // oldFileName/newFileName pair, so only emit hunks when the diff
    // actually contains hunk markers.
    hasHunks: rawDiff.includes("\n@@"),
    // Existence on each side from git's own extended header: an added file
    // has a `new file mode` line and a deleted one `deleted file mode`,
    // with or without hunks. (`--- /dev/null` / `+++ /dev/null` exist only
    // beside a hunk, so an empty or binary file never has them.) Cheaper
    // than a separate `git cat-file -e` round-trip per side.
    oldAbsent: /^new file mode /m.test(rawDiff),
    newAbsent: /^deleted file mode /m.test(rawDiff),
    // Binary files: git emits `Binary files a/foo and b/foo differ` with
    // no @@ hunks. Same marker for added (`Binary files /dev/null and
    // b/foo differ`) and deleted, so one regex covers all cases.
    binary: /^Binary files .* differ$/m.test(rawDiff),
  };
}

/**
 * Run `git diff` and return stdout, surviving the `--no-index` exit-1
 * convention. Every `git diff` kolu runs goes through here, so the pins
 * below shape every answer into the plain patch `readRawDiff` reads; a new
 * `git diff` call goes through here too.
 *
 * `git diff --no-index` exits 1 when the two paths differ — that's its
 * successful signal, not an error. `execFile` rejects on any non-zero
 * exit, so we catch exit-1 and keep its stdout; anything else propagates.
 */
async function gitDiff(cwd: string, args: string[]): Promise<string> {
  try {
    // `-c core.quotePath=false` keeps unicode paths verbatim in the human-
    // readable diff *headers* (`+++ b/People/Amélie.md`). Without it git
    // C-quotes "unusual" bytes there — `"People/Am\303\251lie.md"`
    // (octal-escaped, quote-wrapped). The file *list* doesn't rely on this:
    // `getStatus` reads `--name-status -z`, whose NUL-delimited records are
    // never quoted at all (that handles control chars/quotes/backslashes that
    // `quotePath=false` would still escape). Applied to every git call here so
    // the diff headers match the NUL-clean file list.
    //
    // The four `diff.*` pins keep the headers on the `a/` / `b/` shape that
    // Pierre's `parsePatchFiles` on the client is the only reader of. A user's
    // `diff.mnemonicPrefix` (`i/`, `w/`, `c/`), `diff.noprefix` (no prefix at
    // all) or explicit `diff.srcPrefix`/`diff.dstPrefix` would otherwise leak
    // into the `diff --git` / `---` / `+++` headers, losing the file name and
    // breaking multi-file (directory ↔ file) lookups (#2317). The
    // `srcPrefix`/`dstPrefix` keys are ignored by git < 2.45, but there the
    // two `=false` pins already restore the `a/` / `b/` defaults.
    //
    // `--no-ext-diff` and `--no-color` keep the output a plain patch. A user's
    // external diff tool (`diff.external`, or a `diff.<driver>.command` picked
    // by `.gitattributes`) prints its own format, and `color.ui=always` wraps
    // each `@@` in escape codes; either way no hunk is found and the diff shows
    // blank. Flags, not `-c` pins: no config value turns a driver's command off.
    //
    // `-c diff.suppressBlankEmpty=false` keeps a blank unchanged line as a
    // single space; set to `true`, git prints it as an empty line instead,
    // which is not the unified-diff shape the client's parser reads.
    // `--submodule=short` keeps a changed submodule as a `-Subproject commit`
    // / `+Subproject commit` hunk; a user's `diff.submodule=log` prints a
    // commit list with no hunk at all, and `=diff` prints the inner files'
    // diffs under the submodule's name. `--no-textconv` turns off a
    // `diff.<driver>.textconv` filter picked by `.gitattributes`: the Code
    // tab comments on and jumps to real line numbers of the file on disk, and
    // converted text has other ones.
    //
    // `--literal-pathspecs` makes a path name one file. Without it git reads
    // `app/[slug]/page.tsx` as a pattern that also matches `app/u/page.tsx`,
    // and the diff is of the wrong file.
    const { stdout } = await execFileP(
      "git",
      [
        "-c",
        "core.quotePath=false",
        "-c",
        "diff.noprefix=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "-c",
        "diff.srcPrefix=a/",
        "-c",
        "diff.dstPrefix=b/",
        "-c",
        "diff.suppressBlankEmpty=false",
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-color",
        "--no-textconv",
        "--submodule=short",
        ...args,
      ],
      {
        cwd,
        maxBuffer: 128 * 1024 * 1024,
        env: backgroundGitEnv(),
      },
    );
    return stdout;
  } catch (e) {
    // `execFile`'s rejection carries `code` (exit status, number) and
    // `stdout`/`stderr` on the error object. NodeJS.ErrnoException types
    // `code` as `string`, which doesn't match — cast through the shape
    // we actually observe.
    const ex = e as { code?: number; stdout?: string };
    if (ex.code === 1 && typeof ex.stdout === "string") return ex.stdout;
    throw e;
  }
}

/**
 * Compute the unified diff of one file for the given mode.
 *
 * Local mode: `git diff <HEAD or the empty tree> -- <file>` for a file git
 * tracks, `git diff --no-index /dev/null <file>` for an untracked one. git is
 * asked which it is: an empty diff does not mean untracked, because a change
 * that is staged and then undone on disk has one too.
 * Branch mode: `git diff <merge-base> -- <file>`. No `--no-index`
 * fallback — branch-mode files come from `git diff --name-status`, so
 * `git diff <merge-base> -- <file>` is guaranteed to produce output.
 *
 * A non-empty answer that does not start with `diff --git ` is not a patch
 * the client can draw: it is a `GIT_FAILED` error quoting its first line,
 * never a blank pane. An empty answer is an empty diff (the file is the same
 * as what it is compared with), and an honest patch with no `@@` (rename,
 * mode change, binary, empty file) keeps empty `hunks`.
 */
export async function getDiff(
  repoPath: string,
  filePath: string,
  mode: GitDiffMode,
  log?: Logger,
  oldPath?: string,
): Promise<GitResult<GitDiffOutput>> {
  // Lexical-only here: in branch mode and tracked-local mode `rel` is only
  // ever handed to `git diff` as a pathspec (git resolves it against the tree,
  // never dereferencing the working-tree symlink), so a tracked/branch symlink
  // to an outside target must still render. The symlink-resolving authority
  // check is applied below, scoped to the one path that actually reads `abs`
  // off disk: the local-untracked `git diff --no-index /dev/null <file>`
  // fallback. Hoisting it here would make Code-tab diffs host-dependent —
  // rejecting a legitimate `link -> /usr/bin/node` whenever that target happens
  // to exist on the reviewer's machine.
  const pathResult = resolveUnder(repoPath, filePath, log);
  if (!pathResult.ok) return pathResult;
  const { abs, rel } = pathResult.value;

  // Validate oldPath the same way filePath is validated — it comes from
  // the client and must not escape the repo root. Lexical-only is enough
  // here: oldRel is only ever passed to git as a pathspec (never read off
  // disk), and a rename's old name typically no longer exists to realpath.
  let oldRel = rel;
  if (oldPath) {
    const oldPathResult = resolveUnder(repoPath, oldPath, log);
    if (!oldPathResult.ok) return oldPathResult;
    oldRel = oldPathResult.value.rel;
  }

  try {
    const git = backgroundGit(repoPath);
    let baseRev: string;
    if (mode === "local") {
      baseRev = await resolveLocalBase(git);
    } else {
      const baseResult = await resolveBase(repoPath);
      if (!baseResult.ok) return baseResult;
      // No base to diff against — branch mode's empty file list means this is
      // unreachable in practice, but stay total: emit an empty diff (#1244).
      if (baseResult.value === null) {
        return ok({
          oldFileName: null,
          newFileName: null,
          hunks: [],
          binary: false,
        });
      }
      baseRev = baseResult.value.sha;
    }

    // Branch mode's file list comes from `git diff --name-status`, which
    // only surfaces files already in the diff — so `git diff <base> -- <f>`
    // is guaranteed to produce output and never needs `--no-index`. Local
    // mode, on the other hand, also surfaces untracked files (via
    // `git.status().not_added`); `git diff <base> --` never shows their
    // content, so we synthesize a diff against `/dev/null`.
    let reading: RawDiffReading;
    if (mode === "local" && (await isUntracked(git, rel, abs))) {
      // This is the only path that reads `abs` straight off disk, so it's
      // the only one that needs the symlink-resolving authority check — a
      // repo-local `leak -> /etc/passwd` would otherwise be diffed (and its
      // content surfaced) verbatim. git gets `rel` and runs in `repoPath`,
      // so the patch names the file by its path in the repository; `abs` is
      // that same file, and is what the guard checks.
      const guard = await assertRealpathUnder(repoPath, abs, log);
      if (!guard.ok) return guard;
      reading = readRawDiff(
        await gitDiff(repoPath, ["--no-index", "--", "/dev/null", rel]),
      );
    } else {
      reading = readRawDiff(
        oldPath
          ? await gitDiff(repoPath, ["-M", baseRev, "--", oldRel, rel])
          : await gitDiff(repoPath, [baseRev, "--", rel]),
      );
    }

    switch (reading.kind) {
      case "empty":
        return ok({
          oldFileName: oldRel,
          newFileName: rel,
          hunks: [],
          binary: false,
        });
      case "not-a-patch":
        log?.error(
          { filePath: rel, mode },
          "git-review: git diff answer is not a patch",
        );
        return err({
          code: "GIT_FAILED",
          message: `git's answer for ${rel} is not a patch kolu can read; it starts with: ${JSON.stringify(reading.firstLine)}`,
        });
      case "patch":
        return ok({
          oldFileName: reading.oldAbsent ? null : oldRel,
          newFileName: reading.newAbsent ? null : rel,
          hunks: reading.hasHunks ? [reading.patch] : [],
          binary: reading.binary,
        });
    }
  } catch (e) {
    return err({
      code: "GIT_FAILED",
      message: e instanceof Error ? e.message : String(e),
    });
  }
}

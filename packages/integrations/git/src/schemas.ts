/** Git-domain Effect schemas — single source of truth for git types.
 *  Consumed by kolu-common (re-exported) and kolu-git functions. */

import { Effect, Schema } from "effect";

// --- Git context ---

/** The git context of a folder. The folder that was asked about is not
 *  here — it is the terminal's `cwd`. */
export const GitInfoSchema = Schema.Struct({
  /** The top folder of the checkout the folder is in: a linked worktree's
   *  own folder, a plain repository's folder, or, asked from a place with no
   *  working tree, the repository's root. Asked from any subfolder, the
   *  answer is the same. */
  repoRoot: Schema.String,
  repoName: Schema.String,
  branch: Schema.String,
  /** True when `repoRoot` is a linked worktree — a checkout other than the
   *  repository's main one (`repoRoot !== mainRepoRoot`). */
  isWorktree: Schema.Boolean,
  /** The repository's root, by kolu's one rule (`repositoryRootOf`): the
   *  folder the shared git dir belongs to, confirmed by git. For a linked
   *  worktree it is the root of the repository the worktree belongs to (its
   *  main checkout, when there is one); otherwise it equals `repoRoot`. */
  mainRepoRoot: Schema.String,
  /** The `origin` remote URL with credentials stripped, or null when the
   *  repo has no `origin`. Best-effort (a remote-less repo is normal). Carried
   *  so a forge dispatcher downstream can pick the PR adapter from the host;
   *  `NullOr` not `optionalKey` so every producer states it explicitly. */
  remoteUrl: Schema.NullOr(Schema.String),
  /** True when the repo has no working tree at `repoRoot` (a bare repo, or a
   *  folder holding a bare `.git`), so git cannot list files there and the
   *  Code tab reads the folder from disk instead. Agrees with
   *  `isInsideWorkTree(repoRoot)` by construction: the bare branch of
   *  `resolveGitInfo` is the only one that yields such a root. The decoding
   *  default lets a terminal saved before this field load; the live git
   *  sensor replaces it with the real answer on restore. Encoding never
   *  omits it. */
  isBare: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
});

/** WHERE A BRANCH IS CHECKED OUT in the repository at a path, as git answers
 *  it on this host — the repository's root (by the rule `resolveGitInfo`
 *  uses for `mainRepoRoot`), and the folder the branch is checked out in, or
 *  none.
 *
 *  `not-a-repository` is git saying the path is no repository;
 *  `unavailable` is git not answering, with its reason. Neither concludes
 *  anything about the branch. */
export const BranchCheckoutSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("not-a-repository") }),
  Schema.Struct({
    kind: Schema.Literal("unavailable"),
    reason: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("repository"),
    root: Schema.NonEmptyString,
    checkout: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("none") }),
      Schema.Struct({
        kind: Schema.Literal("at"),
        path: Schema.NonEmptyString,
      }),
    ]),
  }),
]);
export type BranchCheckout = typeof BranchCheckoutSchema.Type;

// --- Git worktree operations ---

/** The worktree-name rule as a bare predicate. Catches the common ref-name
 *  violations so the toast says what's actually wrong instead of git's opaque
 *  "fatal: not a valid branch name". Obscure cases (`@{`, `.lock` suffix,
 *  leading slash) still fall through to git's own check. Exported so the client
 *  can run the same predicate live in the worktree-naming palette leaf — single
 *  source of truth for the rule, shared by `WorktreeNameSchema`'s check. */
export function isValidWorktreeName(name: string): boolean {
  return !/[\s~^:?*[\\]/.test(name) && !name.includes("..");
}

/** The user-visible message for a name that fails `isValidWorktreeName`.
 *  Rendered verbatim in the worktree-naming palette leaf, so it is exported
 *  alongside the predicate rather than only reachable through a decode error. */
export const WORKTREE_NAME_MESSAGE =
  "branch name cannot contain whitespace, '..', or any of: ~ ^ : ? * [ \\";

/** Worktree branch name: non-empty and free of the characters git rejects. */
export const WorktreeNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((s: string) =>
    isValidWorktreeName(s) ? undefined : WORKTREE_NAME_MESSAGE,
  ),
);

export const WorktreeCreateInputSchema = Schema.Struct({
  repoPath: Schema.String,
  name: WorktreeNameSchema,
});

export const WorktreeCreateOutputSchema = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
});

/** A linked worktree's TOP folder — its `repoRoot`, never a folder inside it. */
export const WorktreeRemoveInputSchema = Schema.Struct({
  worktreeRoot: Schema.String,
});

/** WHETHER THE WORK'S HEAD IS ON THE FORGE, as the record knows it — the
 *  merged pull request's head commit, or `unreported` for a merge recorded
 *  before kolu kept one. A commit git does not have proves nothing either;
 *  both are why the check also asks the branch's own unpushed count. */
export const WorktreePushedSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unreported") }),
  Schema.Struct({
    kind: Schema.Literal("commit"),
    sha: Schema.NonEmptyString,
  }),
]);
export type WorktreePushed = typeof WorktreePushedSchema.Type;

/** WHY A WORKTREE WAS KEPT — every arm the WORK'S MACHINE can answer. It is
 *  not the whole list a reader sees: `kolu-work`'s record adds the two reasons
 *  only kolu can know (a host it could not reach, files it could not save), and
 *  the card and the Conductor's `works` resource phrase the record's sum. A git
 *  reason and padi's own (a terminal or a program still standing in the
 *  folder) sit in one sum here because they are one answer to one question. */
export const WorktreeRetireWhySchema = Schema.Union([
  /** The folder is the repository's own main checkout. */
  Schema.Struct({ kind: Schema.Literal("main-checkout") }),
  /** Modified, staged or untracked files — git's own porcelain. */
  Schema.Struct({ kind: Schema.Literal("changes"), count: Schema.Int }),
  /** Commits the remote does not have. */
  Schema.Struct({ kind: Schema.Literal("unpushed"), count: Schema.Int }),
  /** A terminal this host holds stands in the folder (any arm: awake,
   *  asleep, or waiting to be restored). */
  Schema.Struct({ kind: Schema.Literal("terminals"), count: Schema.Int }),
  /** A program is running with the folder as its current directory. */
  Schema.Struct({ kind: Schema.Literal("processes"), count: Schema.Int }),
  /** The OS would not say which programs are in the folder. */
  Schema.Struct({
    kind: Schema.Literal("processes-unknown"),
    words: Schema.String,
  }),
  /** git refused the removal, in its own words (locked, submodules, …). */
  Schema.Struct({ kind: Schema.Literal("git-refused"), words: Schema.String }),
  /** git says the branch is checked out in a folder that is NOT the one kolu
   *  listed and saved the work's files from — so the two disagree about what
   *  the work's folder is, and nothing is removed. */
  Schema.Struct({ kind: Schema.Literal("folder-moved") }),
]);
export type WorktreeRetireWhy = typeof WorktreeRetireWhySchema.Type;

/** THE ONE CAREFUL ACTION A WORK'S MACHINE LEARNS: remove this branch's
 *  worktree if nothing in it could be lost, and its local branch only while
 *  the branch still points at the commit kolu checked.
 *
 *  The folder is NEVER taken from the caller — git says where the branch is
 *  checked out NOW, so a caller cannot name a folder into a removal. */
export const WorktreeRetireInputSchema = Schema.Struct({
  /** The repository's root, as the work's key names it. */
  repoPath: Schema.String,
  branch: Schema.String,
  pushed: WorktreePushedSchema,
  /** THE FOLDER KOLU LISTED AND SAVED THE WORK'S FILES FROM — a GUARD, never
   *  the target: when git says the branch is checked out somewhere else, the
   *  two disagree about what the work's folder is, and nothing is removed. */
  savedFrom: Schema.String,
});
export type WorktreeRetireInput = typeof WorktreeRetireInputSchema.Type;

/** What the careful action came to. `absent` is the branch checked out
 *  nowhere on this host — there is no folder to remove. */
export const WorktreeRetireOutputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("removed"),
    /** `kept` when the branch moved or could not be deleted; the worktree
     *  is gone either way. */
    branch: Schema.Literals(["deleted", "kept"]),
  }),
  Schema.Struct({ kind: Schema.Literal("kept"), why: WorktreeRetireWhySchema }),
  Schema.Struct({ kind: Schema.Literal("absent") }),
]);
export type WorktreeRetireOutput = typeof WorktreeRetireOutputSchema.Type;

// --- Local diff review ---

/** Single-letter git porcelain status code, narrowed to what `git.status`
 *  actually surfaces to the Code Diff tab. Excludes " " (unmodified) and
 *  "!" (ignored) — neither is included in the changed-files list. */
export const GitChangeStatusSchema = Schema.Literals([
  "M", // modified
  "A", // added
  "D", // deleted
  "R", // renamed
  "C", // copied
  "U", // unmerged (conflict)
  "T", // type changed (e.g. file → symlink)
  "?", // untracked
]);
export type GitChangeStatus = typeof GitChangeStatusSchema.Type;

export const GitChangedFileSchema = Schema.Struct({
  /** Path relative to repo root. */
  path: Schema.String,
  status: GitChangeStatusSchema,
  /** Original path before rename/copy. Only present for R/C statuses.
   *
   *  `optional`, not `optionalKey`: the zod original was `z.string().optional()`,
   *  which accepted the key present-but-`undefined` as well as absent. Callers
   *  read this off a file record and hand it straight to `GitDiffInputSchema`
   *  (`hostCodeTab.ts`), so `undefined` reaches the wire on every non-rename
   *  file. `optional` encodes both cases to the same bytes — the key is omitted,
   *  never nulled. */
  oldPath: Schema.optional(Schema.String),
});
export type GitChangedFile = typeof GitChangedFileSchema.Type;

/** Which base the Code Diff tab is diffing against.
 *  - `local`: working tree vs `HEAD` — "what hasn't been committed yet".
 *  - `branch`: working tree vs `merge-base(HEAD, origin/<defaultBranch>)` —
 *    "what this branch will ship". Same computation as a PR "Files changed"
 *    tab; done locally, forge-agnostic. */
export const GitDiffModeSchema = Schema.Literals(["local", "branch"]);
export type GitDiffMode = typeof GitDiffModeSchema.Type;

/** Resolved base ref for branch mode — echoed back so the UI can label
 *  the panel ("Changes vs origin/master") without re-resolving. */
export const GitBaseRefSchema = Schema.Struct({
  /** Human-readable ref name, e.g. `origin/master`. */
  ref: Schema.String,
  /** Actual merge-base commit SHA (what `git diff` was run against). */
  sha: Schema.String,
});
export type GitBaseRef = typeof GitBaseRefSchema.Type;

/** A count of files — a non-negative integer. */
const NonNegativeInt = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

/** Branch-tracking state — the `git status -b` header: the current branch, its
 *  upstream (null when none is configured), and how far HEAD is ahead/behind
 *  that upstream. A working-tree concept (HEAD vs its upstream), so `getStatus`
 *  returns it only in `local` mode and `null` in `branch` mode (where the
 *  comparison is HEAD-vs-merge-base, not HEAD-vs-upstream). `name` is never
 *  null — git's own `## <name>` porcelain header always names something, even
 *  the literal `"HEAD"` on a detached checkout — so only `upstream` is
 *  independently nullable; a detached HEAD can never carry an upstream
 *  (tracking config lives on a named branch, which a detached HEAD doesn't
 *  have), and `ahead`/`behind` are 0 whenever there is no upstream to track. */
export const GitBranchStatusSchema = Schema.Struct({
  name: Schema.String,
  upstream: Schema.NullOr(Schema.String),
  ahead: NonNegativeInt,
  behind: NonNegativeInt,
});
export type GitBranchStatus = typeof GitBranchStatusSchema.Type;

/** The three `git status` working-tree buckets, as counts. Deliberately NOT a
 *  derivation of `files[]`: that list collapses each file to ONE code
 *  (working-tree column with index fallback), so staging a modified file
 *  (`git add`) moves it from `modified` to `staged` WITHOUT changing its
 *  collapsed code. These counts therefore carry information `files[]` cannot
 *  reconstruct — which is exactly why they participate in `gitStatusOutputEqual`
 *  (so a `git add` re-yields the watcher stream). `local` mode only; `null` in
 *  `branch` mode. */
export const GitWorkingTreeSummarySchema = Schema.Struct({
  /** Files with a staged (index-vs-HEAD) change. */
  staged: NonNegativeInt,
  /** Files with an unstaged (working-tree-vs-index) change. */
  modified: NonNegativeInt,
  /** Untracked, non-ignored files. */
  untracked: NonNegativeInt,
});
export type GitWorkingTreeSummary = typeof GitWorkingTreeSummarySchema.Type;

export const GitStatusInputSchema = Schema.Struct({
  repoPath: Schema.String,
  mode: GitDiffModeSchema,
});

/** `getStatus`'s result, a discriminated union on `mode` so each variant carries
 *  exactly the fields that apply — the illegal combinations a per-field-nullable
 *  shape permitted (a local result with a null branch, a branch result with a
 *  populated working tree) are now unrepresentable. The discriminator IS the key
 *  the caller already passes in:
 *
 *  - `local` (working tree vs HEAD): always carries the branch-tracking header
 *    (current branch + ahead/behind vs upstream) and the working-tree section
 *    counts. Both added in terminal-workspace contract 0.4 — pulam's fleet board
 *    reads them on each `subscribeRepoChange` pulse to paint a row's live
 *    ahead/behind and the drill-in summary (R4.7), computed from the same `git
 *    status` the file list already reads (no extra git call).
 *  - `branch` (working tree vs `merge-base(origin/<default>)`): carries the
 *    resolved base ref, or `null` when the repo has no base to compare against (a
 *    remote-less repo with no `origin`, #1244, or one with no commit yet — branch
 *    mode degrades to an empty diff there rather than erroring). The
 *    HEAD-vs-upstream tracking and the working-tree counts don't apply here, so
 *    they're absent, not nulled. */
export const GitStatusOutputSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("local"),
    files: Schema.Array(GitChangedFileSchema),
    branch: GitBranchStatusSchema,
    workingTree: GitWorkingTreeSummarySchema,
  }),
  Schema.Struct({
    mode: Schema.Literal("branch"),
    files: Schema.Array(GitChangedFileSchema),
    base: Schema.NullOr(GitBaseRefSchema),
  }),
]);
export type GitStatusOutput = typeof GitStatusOutputSchema.Type;

/** The `local`-mode arm of `GitStatusOutput` — the working-tree-vs-HEAD result,
 *  with the branch-tracking header and the working-tree section counts both
 *  guaranteed present (a consumer that only ever requests `mode: "local"`, like
 *  pulam's fleet board, narrows to this so it reads `branch`/`workingTree`
 *  without a per-read null guard). */
export type LocalGitStatus = Extract<GitStatusOutput, { mode: "local" }>;

export const GitDiffInputSchema = Schema.Struct({
  repoPath: Schema.String,
  /** Path relative to the repo root. */
  filePath: Schema.String,
  mode: GitDiffModeSchema,
  /** Original path before rename/copy — passed from the file list so
   *  getDiff can read old content at the correct path. `optional` for the same
   *  reason as `GitChangedFileSchema.oldPath`: the caller forwards a plain
   *  `file.oldPath`, which is `undefined` for every file that is not a
   *  rename/copy. */
  oldPath: Schema.optional(Schema.String),
});

/** Raw parts needed by the client-side diff renderer (`@pierre/diffs`'s
 *  `parsePatchFiles`). The same shape serves both modes — only the `git diff`
 *  base changes (HEAD in local mode, or the empty tree before the first commit;
 *  merge-base with origin/<default> in branch mode).
 *
 *  `oldFileName` / `newFileName` are null when the file doesn't exist on
 *  that side of the diff (added file → oldFileName null; deleted file →
 *  newFileName null). The renderer uses the pair to spot pure renames
 *  (no hunks but both names set and different). Any other diff with no
 *  hunks and `binary` false has no changed lines to draw (an empty file, a
 *  mode change, a file the same as its base), and the renderer says so.
 *
 *  Classification flags (`binary`, …) gate the client to a placeholder
 *  instead of the renderer. Detection lives in `readRawDiff`
 *  (`review.ts`) — not in the client. */
export const GitDiffOutputSchema = Schema.Struct({
  oldFileName: Schema.NullOr(Schema.String),
  newFileName: Schema.NullOr(Schema.String),
  /** Raw unified-diff strings: each entry carries its own `--- / +++ / @@`
   *  header block (i.e. passthrough of `git diff` output), not a bare hunk
   *  body. Currently always zero or one element — a single per-file patch. */
  hunks: Schema.Array(Schema.String),
  /** True when git classified the file as binary (NUL bytes in the first
   *  8KB). Binary files yield no `@@` hunks — git emits a single
   *  `Binary files a/x and b/x differ` line — so the client renders a
   *  "Binary file — not displayable" placeholder instead of an empty pane. */
  binary: Schema.Boolean,
});
export type GitDiffOutput = typeof GitDiffOutputSchema.Type;

// --- File tree browsing ---

export const FsListAllInputSchema = Schema.Struct({
  /** Absolute path to the repo root. */
  repoPath: Schema.String,
});

export const FsListAllOutputSchema = Schema.Struct({
  /** Flat list of all repo-relative file paths (tracked + untracked, respecting .gitignore). */
  paths: Schema.Array(Schema.String),
});
export type FsListAllOutput = typeof FsListAllOutputSchema.Type;

/** The gitignored listing is its OWN procedure rather than a flag on
 *  `fs.listAll`, so the two are independently queryable. That separation is
 *  load-bearing on the client: the Code tab's show-ignored toggle keys only
 *  THIS query, leaving the main file-list query (and therefore the mounted
 *  tree, its hand-expanded folders, and its scroll position) untouched when the
 *  toggle flips. Folding it into `fs.listAll` as an `includeIgnored` flag put
 *  the toggle in that query's value key, which blanked the whole list and
 *  remounted the tree collapsed on every flip. */
export const FsListIgnoredInputSchema = Schema.Struct({
  /** Absolute path to the repo root. */
  repoPath: Schema.String,
});

export const FsListIgnoredOutputSchema = Schema.Struct({
  /** Gitignored entries, COLLAPSED: a fully-ignored directory is ONE entry
   *  carrying a trailing slash (`node_modules/`), never its contents. */
  paths: Schema.Array(Schema.String),
});
export type FsListIgnoredOutput = typeof FsListIgnoredOutputSchema.Type;

/** The on-demand counterpart to `listIgnored`'s collapse. A collapsed directory
 *  is the one place the flat listings deliberately stop, so the tree has no
 *  child to paint when the user opens that row; this reads the level then. Kept
 *  a separate procedure for the same reason `listIgnored` is: it is keyed by
 *  DIRECTORY and fired by a click, so folding it into either whole-repo listing
 *  would put a per-expansion input in that query's value key and blank the
 *  tree on every click. */
export const FsListDirectoryInputSchema = Schema.Struct({
  /** Absolute path to the repo root. */
  repoPath: Schema.String,
  /** Directory to read, relative to the repo root. Pierre's folder key carries
   *  a trailing slash; both spellings resolve to the same listing. */
  dirPath: Schema.String,
});

export const FsListDirectoryOutputSchema = Schema.Struct({
  /** ONE level of repo-relative entries, subdirectories carrying git's trailing
   *  slash so they render collapsed and expandable in their own turn. */
  paths: Schema.Array(Schema.String),
});
export type FsListDirectoryOutput = typeof FsListDirectoryOutputSchema.Type;

export const FsReadFileInputSchema = Schema.Struct({
  /** Terminal that owns the URL handle for `kind: "binary"` outputs.
   *  Text reads ignore this — the field is on the input because the URL
   *  shape (`/api/terminals/<host>/<id>/file/...`) is constructed server-side
   *  from this id, so the client doesn't have to know the route layout. */
  terminalId: Schema.String.check(Schema.isUUID()),
  /** Absolute path to the repo root. */
  repoPath: Schema.String,
  /** Path relative to repo root. */
  filePath: Schema.String,
});

/** Discriminated by `kind`. Text files yield their content; binary-
 *  previewable files yield a cache-busted URL the client points an
 *  `<iframe>` (documents) or `<img>` (raster images) at. The variant-picker
 *  (`isBinaryPreviewable`) lives in the node-free `kolu-common/preview`
 *  classifier; the URL builder lives server-side in `iframePreviewRoute.ts`. */
/** The most of a file `fs.readFile` returns: 1 MiB. Past it the content is
 *  cut there and `truncated` set — the one number the reader and the banner
 *  that reports the cut both read. */
export const MAX_READ_BYTES = 1_048_576;

export const FsReadFileOutputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    content: Schema.String,
    /** True if the file exceeded the size limit and was truncated. */
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("binary"),
    /** Server-constructed URL for the iframe `src`. Includes a
     *  `?v=<tag>` query so the stream re-yield on a real content change
     *  produces a new URL and the iframe reloads via the same subscription path
     *  — while an identical-content rewrite leaves the URL (and the preview)
     *  stable. */
    url: Schema.String,
  }),
]);
export type FsReadFileOutput = typeof FsReadFileOutputSchema.Type;

// --- Derived types ---

export type GitInfo = typeof GitInfoSchema.Type;

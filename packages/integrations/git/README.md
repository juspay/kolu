# kolu-git

Pure git operations for Kolu — repo resolution, worktree lifecycle, diff review, and path security.

## Error handling

All fallible functions return `GitResult<T>` instead of throwing:

```ts
type GitResult<T> = { ok: true; value: T } | { ok: false; error: GitError };
```

`GitError` is a discriminated union on `code`: `NOT_A_REPO`, `BASE_BRANCH_NOT_FOUND`, `WORKTREE_NAME_COLLISION`, `PATH_ESCAPES_ROOT`, `FILE_GONE`, `GIT_FAILED`.

`FILE_GONE` is the delete-while-viewing race (and the build output cleaned under an open row). It is its own member so "is this failure a missing path?" has one authority: `unwrapGit` maps it to the typed `FileGone` the Code tab keys on, rather than the wire contract resting on an errno string surviving re-wrapping into a `GIT_FAILED` message.

Callers unwrap results at the RPC boundary via `unwrapGit()` — the boundary helper lives in `@kolu/padi`'s `terminalWorkspace/endpoint.ts`, which maps each `GitError` code onto one of padi's declared tagged errors (`FileGone`, `GitFailed`, `WorktreeNameCollision`, …), so a failure crosses the wire as a member of the surface's own error union rather than as an HTTP-shaped status. This package has **zero dependency on the RPC layer**.

## Diff output

Every `git diff` kolu runs goes through one function, `gitDiff` in `review.ts`, which pins the settings that change the shape of git's answer: path quoting, prefixes, blank context lines, external diff tools, colour, text conversion and submodule format. A new `git diff` call goes through it too, never around it. `getDiff` treats a non-empty answer that does not start with `diff --git ` as a `GIT_FAILED` error, never as an empty diff: an answer that is not a patch shows as an error in the Code tab, not a blank pane.

What a local diff compares is asked of git, never guessed from an empty answer:

- **Base:** HEAD, or git's empty tree in a repository with no commit yet, so every file reads as added. A HEAD git cannot read is an error, not a new repository.
- **Untracked file:** on disk and not in the index. Its whole content is the diff, and the patch names it by its path in the repository, never by its path on the machine.
- **Path:** always literal (`--literal-pathspecs`), so `app/[slug]/page.tsx` is one file and not a pattern.

Branch mode has no base before the first commit, whatever remote is set or fetched.

## Logger injection

Functions accept `log?: Logger` (from `anyagent`). Pass a pino child logger in production; omit in tests.

## Modules

| Module         | Exports                                                                           | Purpose                                                                  |
| -------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `schemas.ts`   | `GitInfoSchema`, `GitDiffOutputSchema`, etc.                                      | Effect Schema definitions (re-exported by `kolu-common`)                 |
| `resolve.ts`   | `resolveGitInfo`, `repositoryRootOf`, `watchGitHead`, `gitInfoEqual`, `hasGitDir`, `isRepositoryTop`, `subscribeGitInfo` | Repo context resolution + `.git/HEAD` watching + combined subscribe loop. `GitInfo` says where the CHECKOUT is, never where the asker stands: the same answer from any subfolder (see below) |
| `branch-checkout.ts` | `branchCheckout`, `subscribeBranchCheckout`, `parseWorktreeList` | Where a BRANCH is checked out: the repository's root and the worktree holding it (or none), re-read when HEAD moves in any checkout listed last, a worktree is cut or removed, or the path becomes a repository; an answer that is no listing keeps every watcher, and an `unavailable` one is asked again on a spaced timer (its dedup predicate, `branchCheckoutEqual`, sits with the others in `equals.ts`) |
| `worktree.ts`  | `worktreeCreate`, `worktreeRemove`, `worktreeCheck`, `worktreeRetire`, `detectDefaultBranch` | Worktree lifecycle, and the careful unforced removal a merged work's folder gets |
| `review.ts`    | `getStatus`, `getDiff`, `parseNameStatus`                                         | Diff review (local + branch modes)                                       |
| `browse.ts`    | `listAll`, `listIgnored`, `listDirectory`, `readFile`, `filePreviewTag`           | Code-tab listings + file reads (`listDirectory` opens a collapsed ignored dir, and every folder of a bare repo's folder) |
| `safe-path.ts` | `resolveUnder`                                                                    | Path traversal guard                                                     |
| `errors.ts`    | `GitError`, `GitResult`, `ok`, `err`                                              | Sum-type error types and constructors                                    |
| `repo-change.ts` | `subscribeRepoChange`, `subscribeFileChange`, `subscribeRemoteChange`           | The composed watchers: the Code tab's (HEAD, reflog, index, working tree, the repository's config, remote-tracking refs), and a pull request's (the repository's config and remote-tracking refs only, so a save or commit is not heard) |
| `remote-refs-watcher.ts` | `watchGitRemoteRefs`, `listRemoteRefsWatcherRows`                      | A repository's remote-tracking refs, shared per common git dir: `refs/remotes/` at any depth (a `@parcel/watcher` subscription rooted at `refs/`, so it hears the subtree appear) and `packed-refs` |
| `working-tree-watcher.ts` | `watchWorkingTree`, `listWorkingTreeWatcherRows`                       | The shared `@parcel/watcher` subscription per repo, and its diagnostic rows |
| `parcel-subtree.ts` | none outside the package (`createSubtreeSubscription`)                          | The life of a `@parcel/watcher` subscription — attach, rebuild, retire — for the working-tree and remote-refs watchers. The only code here that calls parcel |

## The careful removal

`worktreeRemove(worktreeRoot)` is the close dialog's human verb and is
forced: a person pressed the button. It takes a linked worktree's top folder
(`GitInfo.repoRoot`) as an absolute path, and refuses a relative one before
running anything, because git matches a relative name by the tail of any
worktree's path. Given an absolute path, git itself refuses anything but a
worktree's top — a subfolder, the main checkout — before anything is removed,
branch included. It does not ask who
stands in the folder: padi's `git.worktreeRemove` handler refuses first while
a terminal is inside. `worktreeCheck` and `worktreeRetire` are kolu's own, run
when a merged work's folder is about to go, and neither passes `--force`.

- **`worktreeCheck(repoPath, branch, pushed)`** asks git where the branch is
  checked out NOW (never a caller's path) and answers `absent`, `kept` with a
  reason, or `clean` with the folder and its HEAD. The reasons, in order:
  `main-checkout`, `changes {count}` from `git status --porcelain` (ignored
  files, `.waterfall/` included, are not changes), `unpushed {count}`. Pushed
  means HEAD is the merged pull request's head or an ancestor of it, or
  `git rev-list --count HEAD --not --remotes` is zero; a head sha this clone
  does not have proves nothing.
- **`worktreeRetire(repoPath, branch, {path, head})`** runs
  `git worktree remove <path>` from the main root; a refusal is `kept` with
  git's words. The branch then goes by compare-and-delete,
  `git update-ref -d refs/heads/<branch> <head>`, so a branch that moved is
  left alone, and a deleted branch's `branch.<name>` config section goes with
  it.

## The repository's root

`repositoryRootOf` names the folder kolu runs git in to create, list and remove a repository's worktrees. `S` is the shared git folder (`--git-common-dir`); the first of these that applies is the root:

1. The folder above `S`, when that folder's own `.git` leads to `S`. A `.git` folder counts without asking git.
2. Asked from the main checkout itself: git's `--show-toplevel`.
3. The checkout `S` records in `core.worktree`, when git asked there names `S`. If git names anything else, the call throws, naming both paths.
4. `S` itself.

Steps 1 and 3 confirm a folder by asking git there, with three outcomes. Git naming `S` is a yes. Git answering anything else, "not a git repository" included, is a no. Git killed, timed out or never started throws with git's words, so a root is never taken on a non-answer.

| Layout | Asked from | Root | `repoName` |
| --- | --- | --- | --- |
| Plain `r/.git` | `r`, a subfolder, a worktree | `r` | `r` |
| Bare `p/.git`, worktrees in `p/.worktrees/` | `p`, `p/.worktrees`, a worktree | `p` | `p` |
| Bare `p/.bare` behind a `p/.git` pointer file | `p`, a worktree | `p` | `p` |
| Bare `x/foo.git` or `x/foo` | itself, a worktree | the bare folder | `foo` |
| Bare `outer/foo.git` inside an unrelated repository `outer` | itself, a worktree | `outer/foo.git`, never `outer` | `foo` |
| Bare `x/foo.git` where `x/.git` leads nowhere | itself, a worktree | `x/foo.git` | `foo` |
| Submodule `super/vendor/lib` | its checkout, a subfolder, a worktree | `super/vendor/lib` | `lib` |
| Git folder `c/.gitdata` inside its checkout `c` | `c`, a worktree | `c` | `c` |
| Git folder `g` outside its checkout `c` | `c` | `c` | `c` |
| Git folder `g` outside its checkout `c` | a worktree | `g` | `g` |

The invariant: git, asked at the root, names the same shared git folder as git asked where the terminal stands.

A bare repository with no project folder around it (`x/foo.git`) keeps its worktrees inside the bare folder, in `foo.git/.worktrees/`. A project folder around the git folder (`p/.git`, or `p/.bare` with a pointer file) is how to keep them outside. `worktreeCreate` adds `/.worktrees/` to the local exclude file only when the root has a working tree.

Git's one limit is the last row. A git folder kept outside its checkout (`git init --separate-git-dir`) records no pointer back, so from one of its linked worktrees the root is the git folder itself.

`isRepositoryTop(dir)` answers, by stats alone, whether a folder is a repository's top: it has a `.git` entry, or it holds `HEAD` and `objects`. padi's recent-repositories list keeps only such folders.

## What `GitInfo` says

| Field | What it is |
| --- | --- |
| `repoRoot` | The top folder of the checkout the folder is in: a linked worktree's own folder, a plain repository's folder, or, asked from a place with no working tree, the repository's root |
| `mainRepoRoot` | The repository's root by `repositoryRootOf` (see above). For a linked worktree it is the root of the repository the worktree belongs to (its main checkout, when there is one); otherwise it equals `repoRoot` |
| `isWorktree` | `repoRoot` is a linked worktree (`repoRoot !== mainRepoRoot`) |
| `isBare` | No working tree at `repoRoot`, so the Code tab reads the folder from disk |
| `repoName`, `branch`, `remoteUrl` | The repository's name (the root's folder name, without a trailing `.git` when the root is the git folder itself), HEAD's branch, and `origin` with credentials stripped (or null) |

The folder that was asked about is not a field: a terminal's `cwd` says it.

## Who asked for a watch

Every watch takes a required asker: `subscribeGitInfo(cwd, asker, onChange)`, `subscribeRepoChange(repo, asker, onChange)`, `subscribeFileChange(repo, file, asker, onChange)`, `subscribeRemoteChange(repo, asker, onChange)`, `watchWorkingTree(repo, asker, onChange)` and the leaf `watchGit*` watchers. The asker is an opaque label (`kolu-io`'s `WatchAsker`); padi spells its labels in one module. A composed watcher hands its leaf watchers a live view of its own askers, so a HEAD or working-tree row names the terminal or stream at the top. In its 30 s retire grace a composed entry's view says it has no subscriber, so no row is ever left naming nobody.

`listWorkingTreeWatcherRows()` reports one row per working-tree entry: its askers, its state, the number of ignored paths handed to parcel, its rebuild count and last rebuild reason, and the time of the last completed attach. The state is one of `installing`, `watching`, `no-working-tree` (a bare repo's folder, where nothing is installed) and `failed` with git's or parcel's message. A row in `no-working-tree` or `failed` has no install time and says why.

`listRemoteRefsWatcherRows()` reports one row per repository whose loose remote-tracking refs are watched, with the same askers, state, rebuild count and reason, and attach time. Its `packed-refs` half is a dir+filename watch and reports through `kolu-io`'s `listDirWatcherRows()` as `git: packed-refs`.

## Server integration

The server's `meta/git.ts` is a thin adapter around `subscribeGitInfo`:

1. Calls `subscribeGitInfo(cwd, asker, onChange)` — the integration owns the resolve + `.git/HEAD` watch + re-resolve loop, including dedup via `gitInfoEqual` and `git init` detection (same-cwd `setCwd` on a not-yet-a-repo checks `.git` and re-resolves if it appeared)
2. On change, bridges results into the metadata event system (`updateServerMetadata`, `publishForTerminal("git", …)`) and tracks the repo in the recents list
3. On terminal cwd change (via the `cwd:` channel), calls `watcher.setCwd(next)` — the integration swaps the watched directory

`NOT_A_REPO` (expected, debug) is distinguished from `GIT_FAILED` (unexpected, error) inside `subscribeGitInfo` — the callback receives `GitInfo | null` either way, but only real failures are logged at error level.

The callback fires for the **first** answer unconditionally — `null` (not a repo) included — and then only on change. A caller can therefore tell "resolved: not a repo" from "not resolved yet": padi's git sensor turns the first answer into the terminal record's `git` fact (`none` or `repo`), moving it off its `unresolved` seed.

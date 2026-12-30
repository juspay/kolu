/** kolu-git — pure git operations for Kolu.
 *
 *  All fallible functions return GitResult<T> instead of throwing.
 *  Functions accept an optional Logger for instrumentation. */

// Name generation
export { randomName } from "memorable-names";
// Where a branch is checked out — asked once, or followed
export { branchCheckout, subscribeBranchCheckout } from "./branch-checkout.ts";
// File tree browsing
export {
  listAll,
  listDirectory,
  listIgnored,
  readFile,
  filePreviewTag,
} from "./browse.ts";
// Equality predicates for streamed snapshot dedup
export {
  branchCheckoutEqual,
  fsListAllOutputEqual,
  fsReadFileOutputEqual,
  gitDiffOutputEqual,
  gitStatusOutputEqual,
} from "./equals.ts";
// Config watcher (refcounted shared singleton — remote-URL changes)
export { watchGitConfig } from "./config-watcher.ts";
// Error types
export {
  err,
  type GitError,
  type GitResult,
  isFileGoneError,
  ok,
} from "./errors.ts";
// HEAD watcher (refcounted shared singleton)
export { watchGitHead } from "./head-watcher.ts";
// Index watcher (refcounted shared singleton, axis 3)
export { watchGitIndex } from "./index-watcher.ts";
// Reflog watcher (refcounted shared singleton, axis 2)
export { watchGitReflog } from "./reflog-watcher.ts";
// Remote-tracking refs watcher (refcounted shared singleton, axis 6)
export {
  listRemoteRefsWatcherRows,
  watchGitRemoteRefs,
} from "./remote-refs-watcher.ts";
// Composed primitives for the live Code-view streaming endpoints.
export {
  subscribeFileChange,
  subscribeRemoteChange,
  subscribeRepoChange,
} from "./repo-change.ts";
// Repository resolution
export {
  gitInfoEqual,
  hasGitDir,
  isRepositoryTop,
  repositoryRootOf,
  resolveGitInfo,
  subscribeGitInfo,
} from "./resolve.ts";

// Diff review
export { getDiff, getStatus, parseNameStatus } from "./review.ts";
// Path security
export {
  assertRealpathUnder,
  resolveExistingUnder,
  resolveUnder,
} from "./safe-path.ts";
// File-preview classification used to live here; it moved to the node-free
// `kolu-common/preview` (a preview concern shared by client + server, not a
// git operation). The `FsReadFileOutput` schema it feeds stays below.
// Schemas
export {
  type BranchCheckout,
  BranchCheckoutSchema,
  FsListAllInputSchema,
  type FsListAllOutput,
  FsListAllOutputSchema,
  FsListIgnoredInputSchema,
  type FsListIgnoredOutput,
  FsListIgnoredOutputSchema,
  FsReadFileInputSchema,
  type FsReadFileOutput,
  FsReadFileOutputSchema,
  type GitBaseRef,
  GitBaseRefSchema,
  type GitBranchStatus,
  GitBranchStatusSchema,
  type GitChangedFile,
  GitChangedFileSchema,
  type GitChangeStatus,
  GitChangeStatusSchema,
  GitDiffInputSchema,
  type GitDiffMode,
  GitDiffModeSchema,
  type GitDiffOutput,
  GitDiffOutputSchema,
  type GitInfo,
  GitInfoSchema,
  GitStatusInputSchema,
  type GitStatusOutput,
  GitStatusOutputSchema,
  type GitWorkingTreeSummary,
  GitWorkingTreeSummarySchema,
  isValidWorktreeName,
  type LocalGitStatus,
  WORKTREE_NAME_MESSAGE,
  WorktreeCreateInputSchema,
  WorktreeCreateOutputSchema,
  WorktreeNameSchema,
  WorktreePushedSchema,
  WorktreeRemoveInputSchema,
  WorktreeRetireInputSchema,
  WorktreeRetireOutputSchema,
  WorktreeRetireWhySchema,
} from "./schemas.ts";
// Working-tree watcher (axis 4, parcel-watcher backed)
export {
  listWorkingTreeWatcherRows,
  watchWorkingTree,
  type WorkingTreeWatcherRow,
  type WorkingTreeWatcherState,
} from "./working-tree-watcher.ts";
// Worktree operations
export {
  detectDefaultBranch,
  type WorktreeCheck,
  type WorktreeCheckWhy,
  worktreeCheck,
  worktreeCreate,
  type WorktreeRetire,
  worktreeRemove,
  worktreeRetire,
} from "./worktree.ts";

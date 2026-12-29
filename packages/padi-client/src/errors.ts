/**
 * `@kolu/padi-client/surface`'s DECLARED error vocabulary (PLAN D4).
 *
 * Every failure a caller can BRANCH on is a `Schema.TaggedError` declared
 * here and carried by the `padiSurface` members that raise it — so the
 * discriminant is a `_tag`, not a magic code string compared by hand, and the
 * payload rides as typed DATA rather than prose a reader has to re-parse. These
 * replace the eight `ORPCError(<CODE>)` sites the oRPC era spelled.
 *
 * What is NOT here is as load-bearing as what is. A failure that means "padi is
 * broken" — a `git` invocation that blew up, a non-repo path, a path that
 * escapes its root — stays an UNDECLARED throw, i.e. a DEFECT: it crosses the
 * wire opaquely and crashes loudly, which is the honest reading. Declare what a
 * caller can act on; leave the rest to the fail-fast channel.
 *
 * BROWSER-SAFE (Effect only, no `node:` imports): `surface.ts` DECLARES these on
 * the procedures, the client NARROWS on them, and padi's node-side handlers
 * RAISE them — one module all three reach, with the arrow pointing out of it.
 * It deliberately imports no other padi module, so it can never join a cycle
 * with `surface.ts` (the #1005 shape).
 */

import { DAEMON_NOT_REPLACED_REASONS } from "@kolu/surface-daemon-supervisor/states";
import { Schema } from "effect";

// ── Terminal identity ─────────────────────────────────────────────────────

/** No terminal with this id — it exited, it was never created, or (for a
 *  MUTATION) it is a parked record that has no live PTY to mutate.
 *
 *  The successor of `ORPCError("NOT_FOUND", { message: "Terminal <id> not
 *  found" })`. The message is reproduced verbatim so an operator reading a log
 *  or a toast sees the same sentence; what changed is that a consumer now
 *  narrows on `_tag === "TerminalNotFound"` and can read the `id` off the
 *  value instead of scraping it out of the prose.
 *
 *  Declared on every per-terminal PROCEDURE that raises it. The two STREAM
 *  members that also raise it (`terminalAttach`, `terminalExit`) have no error
 *  channel to declare on — a `StreamSpec` carries no `error` — so there it is
 *  an UNDECLARED failure: narrowable in-process, opaque across a wire hop.
 *  That asymmetry is the framework's, and it is stated rather than papered
 *  over (the same call kaval's `PtyNotFound` makes for its five streams). */
export class TerminalNotFound extends Schema.TaggedError<TerminalNotFound>(
  "padi/TerminalNotFound",
)("TerminalNotFound", { id: Schema.String }) {
  override get message(): string {
    return `Terminal ${this.id} not found`;
  }
}

/** The terminal EXISTS, but it is not the live arm the call needs — it is
 *  asleep (a record whose PTY was released) or parked (a reboot placeholder the
 *  restore card offers). Raised by padi's one active-terminal gate
 *  (`requireActiveTerminal`), which used to answer {@link TerminalNotFound} for
 *  this case and so told every face the same lie: "Terminal <id> not found" for
 *  a terminal sitting in the roster, one `lifecycle_wake` away from readable.
 *
 *  The DISTINCTION is the whole value, and it is actionable in a way not-found
 *  never is: a caller that meets this one wakes the terminal (or skips it and
 *  says how many are asleep); a caller that meets not-found drops the id. So
 *  the state rides as DATA — `sleeping` | `parked`, padi's own registry arms —
 *  rather than as an adjective in the prose a face would have to parse back out.
 *
 *  Declared beside {@link TerminalNotFound} on every per-terminal procedure
 *  behind that gate ({@link TerminalGateErrorSchema}). The two STREAM members
 *  are the stated exception: a `StreamSpec` has no error channel, and the
 *  client's attach loop ENDS on `TerminalNotFound` as its teardown verdict, so
 *  `requireAttachableTerminal` keeps answering not-found there — see its own
 *  doc in `packages/padi/src/terminals.ts`. */
export class TerminalNotActive extends Schema.TaggedError<TerminalNotActive>(
  "padi/TerminalNotActive",
)("TerminalNotActive", {
  id: Schema.String,
  /** The registry arm the record IS in — never `active`, which is the arm that
   *  would not have raised this. */
  state: Schema.Literals(["sleeping", "parked"]),
}) {
  override get message(): string {
    return this.state === "parked"
      ? `Terminal ${this.id} is parked — it is a restore-card placeholder with no live screen; wake it by restoring the session`
      : `Terminal ${this.id} is asleep — wake it before reading its screen`;
  }
}

/** A proposed parent edge that is nonsense in any tree model — a self-parent,
 *  an edge that would close a cycle, or a parent already sitting in one.
 *
 *  The successor of the three `ORPCError("BAD_REQUEST")` throws in
 *  `requireAcyclicParent`. ONE class rather than three, because the three
 *  spelled ONE wire code and a caller acts on all of them identically (refuse
 *  the drop); the `reason` field keeps them distinguishable in a log without
 *  minting a discriminant nobody branches on. `childId`/`parentId` ride as
 *  data so the message is derived, never parsed. */
export class TerminalParentCycle extends Schema.TaggedError<TerminalParentCycle>(
  "padi/TerminalParentCycle",
)("TerminalParentCycle", {
  childId: Schema.String,
  parentId: Schema.String,
  reason: Schema.Literals(["self", "wouldCycle", "parentInCycle"]),
}) {
  override get message(): string {
    // A total lookup rather than a switch: the sentence per reason is DATA, and
    // an exhaustive `Record` keyed by the literal union makes adding a reason a
    // compile error here instead of a fall-through that returns nothing.
    const said: Record<typeof this.reason, string> = {
      self: `Terminal ${this.childId} cannot be its own parent`,
      wouldCycle: `Parent ${this.parentId} would cycle through ${this.childId}`,
      parentInCycle: `Parent ${this.parentId} sits in a cycle`,
    };
    return said[this.reason];
  }
}

// ── Standing settle-event subscriptions ───────────────────────────────────

/** A `watch.drain` against a name nobody opened.
 *
 *  DECLARED rather than answered with an empty result, and that is the whole
 *  point of the class: "no subscription" and "no events yet" are the two states a
 *  supervisor must never confuse. Returning `{events: []}` for an unopened name
 *  would let an agent that typo'd its subscription name — or that assumed a
 *  subscription surviving something that did not survive — sit in a drain loop
 *  reading silence as calm. The known names ride as data so the answer to "then
 *  what AM I subscribed to" is in the failure itself. */
export class WatchSubscriptionNotFound extends Schema.TaggedError<WatchSubscriptionNotFound>(
  "padi/WatchSubscriptionNotFound",
)("WatchSubscriptionNotFound", {
  name: Schema.String,
  /** Every subscription this padi currently holds. */
  known: Schema.Array(Schema.String),
}) {
  override get message(): string {
    const known = this.known.length === 0 ? "none" : this.known.join(", ");
    return `No standing subscription named "${this.name}" — open one first (known: ${known})`;
  }
}

/** The tag string, read OFF the class rather than re-spelled — a rename moves
 *  this with it instead of silently un-matching (the same discipline as
 *  `reattachingDeltas.ts`'s `PTY_NOT_FOUND_TAG`). A hand-copied literal here
 *  would make the predicate answer `false` for every real occurrence, which is
 *  exactly the collapse it exists to stop. */
const WATCH_SUBSCRIPTION_NOT_FOUND_TAG: string = new WatchSubscriptionNotFound({
  name: "",
  known: [],
})._tag;

/** Does `err` carry this tagged-error `_tag`?
 *
 *  The STRUCTURAL counterpart to {@link isPadiDeclaredError}'s `instanceof`, and
 *  the reason that one documents its own narrowness: a value that crossed a wire
 *  was decoded in another realm, so its class identity is not ours and
 *  `instanceof` silently answers `false`. Spelled once here because padi already
 *  had a second hand-rolled copy of this check (`isPtyNotFound` in
 *  `terminalEndpoint/reattachingDeltas.ts`) and a third was about to appear.
 *  Each caller still reads its OWN tag off its OWN class — that part is
 *  legitimately per-error; what stops being copy-pasted is the comparison. */
export function hasTag(err: unknown, tag: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { _tag?: unknown })._tag === tag
  );
}

/** Is `err` a {@link WatchSubscriptionNotFound} that may have CROSSED A WIRE?
 *
 *  Structural on `_tag`, deliberately — the sibling of `isPadiDeclaredError`'s
 *  `instanceof` and the reason that one documents its own narrowness. This is
 *  read by a CLIENT (`awaitWatchEvents`), where the value was decoded from a
 *  wire frame and its class identity is another realm's. An `instanceof` there
 *  silently answers `false` and the failure collapses into the retryable arm —
 *  precisely the collapse this predicate exists to stop. */
export function isWatchSubscriptionNotFound(err: unknown): boolean {
  return hasTag(err, WATCH_SUBSCRIPTION_NOT_FOUND_TAG);
}

/** {@link TerminalNotFound}'s tag, read off the class — see
 *  {@link WATCH_SUBSCRIPTION_NOT_FOUND_TAG} for why it is never re-spelled. */
const TERMINAL_NOT_FOUND_TAG: string = new TerminalNotFound({ id: "" })._tag;

/** Is `err` a {@link TerminalNotFound} that may have CROSSED A WIRE?
 *
 *  Structural on `_tag`, for the same reason its sibling above is: the reader is
 *  a CLIENT (the wait kit's screen stamp), where the value was decoded from a
 *  wire frame in another realm and `instanceof` silently answers `false`. Here
 *  the collapse it prevents is specific: a terminal that exited between the
 *  condition landing and its screen being read is `gone`, and folding that into
 *  the generic `closed` arm would tell a driving loop to retry a terminal that
 *  no longer exists. */
export function isTerminalNotFound(err: unknown): boolean {
  return hasTag(err, TERMINAL_NOT_FOUND_TAG);
}

/** {@link TerminalNotActive}'s tag, read off the class — same discipline as its
 *  siblings above. The `state` is required by the constructor, so the probe
 *  instance names an arm; neither field is read. */
const TERMINAL_NOT_ACTIVE_TAG: string = new TerminalNotActive({
  id: "",
  state: "sleeping",
})._tag;

/** Is `err` a {@link TerminalNotActive} that may have CROSSED A WIRE?
 *
 *  Structural on `_tag`, like its siblings. The collapse it prevents is the
 *  wait kit's: a sleeping terminal's refused attach must NOT settle `gone` (the
 *  outcome a driver reads as "the agent I was driving died") nor the retryable
 *  `closed` — it is a REFUSAL, and it propagates out of the wait so the face
 *  can say "wake it first" instead of waiting out a timeout. */
export function isTerminalNotActive(err: unknown): boolean {
  return hasTag(err, TERMINAL_NOT_ACTIVE_TAG);
}

/** The `{ id, state }` of a {@link TerminalNotActive} that crossed a wire, or
 *  `undefined` when `err` is not one. The companion of
 *  {@link isTerminalNotActive} for a face that must RENDER the refusal (the MCP
 *  face's `structuredContent`, the CLI's line): the value was decoded in
 *  another realm, so its fields are read structurally too rather than through a
 *  cast to a class this realm would not recognise. */
export function terminalNotActiveOf(
  err: unknown,
): { readonly id: string; readonly state: "sleeping" | "parked" } | undefined {
  if (!isTerminalNotActive(err)) return undefined;
  if (typeof err !== "object" || err === null) return undefined;
  if (!("state" in err) || !("id" in err)) return undefined;
  const state: unknown = err.state;
  const id: unknown = err.id;
  if (state !== "parked" && state !== "sleeping") return undefined;
  return typeof id === "string" ? { id, state } : undefined;
}

// ── Byte writes / reads ───────────────────────────────────────────────────

/** A scratch write the host REFUSES — a disallowed extension or an oversized
 *  payload. The authoritative server-side upload gate's answer (the client
 *  prechecks for a fast toast; this is the one that actually decides), and the
 *  successor of `servePadi`'s `ORPCError("BAD_REQUEST", { message: reason })`.
 *  `reason` is the same user-facing sentence `rejectionFor` already produced. */
export class ScratchWriteRejected extends Schema.TaggedError<ScratchWriteRejected>(
  "padi/ScratchWriteRejected",
)("ScratchWriteRejected", { reason: Schema.String }) {
  override get message(): string {
    return this.reason;
  }
}

/** An unranged / open-ended `preview.read` whose body would exceed the inline
 *  cap. Fail-fast, NEVER a silent truncation — and the message NAMES the fix
 *  (request a bounded byte range), which is why the cap rides as data: a client
 *  can compute a range from `limitBytes` instead of reading a number out of a
 *  sentence. Successor of `ORPCError("PAYLOAD_TOO_LARGE")`. */
export class PreviewTooLarge extends Schema.TaggedError<PreviewTooLarge>(
  "padi/PreviewTooLarge",
)("PreviewTooLarge", { limitBytes: Schema.Int }) {
  override get message(): string {
    return (
      `Preview body exceeds the ${this.limitBytes}-byte inline cap for ` +
      "an unranged read; request a bounded byte range (e.g. `bytes=0-…`) instead."
    );
  }
}

// ── Transcript export ─────────────────────────────────────────────────────

/** The terminal hosts no agent session, so there is nothing to export — no
 *  agent at all, or one that is up and has not been prompted yet (agents write
 *  their transcript with the first exchange). Successor of
 *  `ORPCError("PRECONDITION_FAILED")` — a precondition on the terminal's state,
 *  not a failure of the export. */
export class TranscriptNoAgent extends Schema.TaggedError<TranscriptNoAgent>(
  "padi/TranscriptNoAgent",
)("TranscriptNoAgent", {}) {
  override get message(): string {
    return "No agent session in this terminal yet — start an agent and prompt it first; it writes its transcript with the first exchange";
  }
}

/** The agent's transcript could not be loaded — the session id is live on the
 *  screen but its on-disk record is absent or unreadable. Successor of
 *  `ORPCError("NOT_FOUND")`; the agent kind + session id ride as data. */
export class TranscriptNotFound extends Schema.TaggedError<TranscriptNotFound>(
  "padi/TranscriptNotFound",
)("TranscriptNotFound", {
  agentKind: Schema.String,
  sessionId: Schema.String,
}) {
  override get message(): string {
    return `Transcript not found for ${this.agentKind} session ${this.sessionId}`;
  }
}

// ── agent-distro ──────────────────────────────────────────────────────────

/** `agentDistro.models` could not answer which models a harness offers on
 *  this host — its agents are not ready here (off, not delivered, failed), or
 *  the harness's own list command failed or printed what kolu cannot read.
 *  `why` is the whole sentence: for a failed list command, its own words.
 *  Never an empty list: "could not list" and "lists nothing" are two answers
 *  ({@link AgentModelsSchema}'s `listed` with no ids is the second). */
export class AgentModelsUnavailable extends Schema.TaggedError<AgentModelsUnavailable>(
  "padi/AgentModelsUnavailable",
)("AgentModelsUnavailable", { harness: Schema.String, why: Schema.String }) {
  override get message(): string {
    return this.why;
  }
}

/** `agentDistro.launch` could not say how a harness's launch takes a model on
 *  this host — its agents are not ready here, its package is older than
 *  `--launch`, or the package printed what kolu cannot read. `why` is the
 *  whole sentence. `--launch` runs no harness, so a list command failing
 *  never lands here: a start is never refused for a list it does not need. */
export class AgentLaunchUnavailable extends Schema.TaggedError<AgentLaunchUnavailable>(
  "padi/AgentLaunchUnavailable",
)("AgentLaunchUnavailable", { harness: Schema.String, why: Schema.String }) {
  override get message(): string {
    return this.why;
  }
}

// ── kaval supervision ─────────────────────────────────────────────────────

/** A PROVEN kaval contract skew, refused by `lifecycle.recycleKaval` (SK6).
 *  padi diagnosed it and cannot fix it — only the binder's reprovision can — so
 *  it refuses with both versions as TYPED data ({@link
 *  KavalSkewVersionsSchema}'s two fields, spelled here so the class is the
 *  wire shape rather than a wrapper around one).
 *
 *  Successor of the oRPC `errors: { KAVAL_CONTRACT_SKEW: { data } }` map entry
 *  and its injected `errors.KAVAL_CONTRACT_SKEW(...)` constructor: the handler
 *  now FAILS with an instance of this class, and the client narrows on
 *  `_tag === "KavalContractSkew"` instead of `error.code`. */
export class KavalContractSkew extends Schema.TaggedError<KavalContractSkew>(
  "padi/KavalContractSkew",
)("KavalContractSkew", {
  /** The contract version the daemon actually speaks. */
  daemonVersion: Schema.String,
  /** The contract version this kolu's build requires. */
  requiredVersion: Schema.String,
}) {
  override get message(): string {
    return `kaval speaks pty-host contract ${this.daemonVersion}; this build requires ${this.requiredVersion}`;
  }
}

/** `lifecycle.recycleKaval` found the kaval it was asked to replace still
 *  serving, answering as ours, and could not PROVE which process to stop — so it
 *  stopped no daemon. `reason` is the supervisor's closed set
 *  (`DAEMON_NOT_REPLACED_REASONS`), as literals; `pid` is what the daemon
 *  reported as its own, when it did (the key is absent otherwise). `terminals` is padi's account of the
 *  programs ({@link KavalNotReplacedTerminals}). */
export class KavalNotReplaced extends Schema.TaggedError<KavalNotReplaced>(
  "padi/KavalNotReplaced",
)("KavalNotReplaced", {
  reason: Schema.Literals(DAEMON_NOT_REPLACED_REASONS),
  pid: Schema.optionalKey(Schema.Number),
  terminals: Schema.Literals(["untouched", "coming-back"]),
}) {
  override get message(): string {
    return `kaval was not restarted — ${kavalNotReplacedWhy(this.reason)}. The old daemon is still running; ${kavalNotReplacedTerminals(this.terminals)}`;
  }
}

/** What a refused restart did to the terminals, as padi set it:
 *  - `untouched` — refused before anything was captured: every program runs on.
 *  - `coming-back` — the daemon changed after the drain had ended the terminals;
 *    padi has started bringing the captured session back on the daemon that is
 *    still running. That restore finishes in the background, may wait for the
 *    agents setting, and leaves a terminal that cannot start parked behind
 *    Restore — so this promises what the success message does, no more. */
export type KavalNotReplacedTerminals = KavalNotReplaced["terminals"];

/** The plain-words account of {@link KavalNotReplacedTerminals} — the second
 *  sentence every face reads off the declared field. */
export function kavalNotReplacedTerminals(
  terminals: KavalNotReplacedTerminals,
): string {
  switch (terminals) {
    case "untouched":
      return "nothing was stopped, and your terminals are untouched.";
    case "coming-back":
      return "your terminals are coming back on it.";
  }
}

/** The plain-words reason a restart could not replace a running kaval — the one
 *  sentence the client's toast and this error's own `message` read off the
 *  declared field. */
export function kavalNotReplacedWhy(
  reason: KavalNotReplaced["reason"],
): string {
  switch (reason) {
    case "no-self-report":
      return "this kolu cannot read the running daemon's own process id";
    case "no-pid":
      return "the running daemon did not say which process it is";
    case "pid-not-a-holder":
      return "the process the daemon named is not the one holding its socket";
    case "holders-unattributed":
      return "the system would not say which process holds the daemon's socket";
    case "holder-is-self":
      return "the daemon runs inside this very process";
  }
}

// ── fs / git ──────────────────────────────────────────────────────────────

/** The file is GONE — deleted under an open preview, a build output cleaned
 *  under an open row. The ONE git/fs failure every reader branches on: the
 *  client's `BrowseFileDispatcher` swallows it (matching the old value stream,
 *  which simply stopped yielding), where any other failure is a visible error
 *  over a file the user merely deleted.
 *
 *  Successor of `unwrapGit`'s `FILE_GONE → ORPCError("NOT_FOUND")` mapping.
 *  It stays a DECLARED error rather than becoming a defect precisely because
 *  it is the branch point — the regression this classification exists for
 *  (`filePreviewTag` relying on errno text surviving into a message) lived in
 *  exactly that seam. */
export class FileGone extends Schema.TaggedError<FileGone>("padi/FileGone")(
  "FileGone",
  { path: Schema.String },
) {
  override get message(): string {
    return `Not found: ${this.path}`;
  }
}

/** The base branch a request names, or the repo's default one, does not
 *  exist. Two raisers, both through `unwrapGit`'s `BASE_BRANCH_NOT_FOUND`: a
 *  worktree create (pick another base) and the Branch comparison
 *  (`git.getStatus` / `git.getDiff` in branch mode, whose `origin` default
 *  branch was never fetched). Actionable either way — the detail says what to
 *  run — so declared. */
export class WorktreeBaseBranchMissing extends Schema.TaggedError<WorktreeBaseBranchMissing>(
  "padi/WorktreeBaseBranchMissing",
)("WorktreeBaseBranchMissing", { detail: Schema.String }) {
  override get message(): string {
    return this.detail;
  }
}

/** A worktree create refused because the name is already taken. Successor of
 *  `unwrapGit`'s `WORKTREE_NAME_COLLISION → ORPCError("CONFLICT")`; actionable
 *  (pick another name), so declared. */
export class WorktreeNameCollision extends Schema.TaggedError<WorktreeNameCollision>(
  "padi/WorktreeNameCollision",
)("WorktreeNameCollision", { detail: Schema.String }) {
  override get message(): string {
    return this.detail;
  }
}

/** Git itself failed — the command errored, the path is not a repository, or a
 *  resolved path escaped its root.
 *
 *  THREE `GitResult` codes collapse here (`GIT_FAILED`, `NOT_A_REPO`,
 *  `PATH_ESCAPES_ROOT`) because all three already spelled ONE wire code
 *  (`INTERNAL_SERVER_ERROR`) and were indistinguishable to every consumer —
 *  folding them preserves exactly today's distinguishability rather than
 *  minting discriminants nobody branches on. The worktree members raise it
 *  too for a folder the OS would not read, with the OS's words.
 *
 *  It is DECLARED rather than left a defect for one reason: `unwrapGit` exists
 *  so a git error SURFACES with its message instead of collapsing to an empty
 *  result, and that message is what the user reads in the toast. A defect
 *  would keep the fail-fast property but lose the sentence. */
export class GitFailed extends Schema.TaggedError<GitFailed>("padi/GitFailed")(
  "GitFailed",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/** A worktree removal refused because terminals on the host still stand
 *  somewhere inside the worktree — at its root, in a subfolder, or in a
 *  repository nested in it, in any arm (active, sleeping, parked). Removing
 *  it would pull the folder out from under them. `terminals` is how many.
 *  Actionable (close them, or keep the worktree), so declared. */
export class WorktreeInUse extends Schema.TaggedError<WorktreeInUse>(
  "padi/WorktreeInUse",
)("WorktreeInUse", { terminals: Schema.Int }) {
  override get message(): string {
    return `${this.terminals} ${this.terminals === 1 ? "terminal is" : "terminals are"} still in this worktree, so it was kept.`;
  }
}

// ── Declared unions, per member family ────────────────────────────────────
//
// A `ProcedureSpec.error` is ONE schema, so each family's union is named once
// here and referenced by every member that raises it. Naming them here (rather
// than inlining a `Schema.Union` per member in `surface.ts`) is what keeps
// "which members can fail how" a single readable table.

/** The ACTIVE-TERMINAL gate's two answers, for every member behind
 *  `requireActiveTerminal`: the id names nothing ({@link TerminalNotFound}), or
 *  it names a record with no live PTY ({@link TerminalNotActive}). One union so
 *  the pair cannot drift apart member by member — a procedure that narrows to
 *  the active arm declares THIS, never one half of it. */
export const TerminalGateErrorSchema = Schema.Union([
  TerminalNotFound,
  TerminalNotActive,
]);

/** Every fs/git READ can hit a gone file or a git failure. */
export const FsGitReadErrorSchema = Schema.Union([FileGone, GitFailed]);

/** The two reads that compare against a base branch (`git.getStatus`,
 *  `git.getDiff`) add the missing-base answer to every read's pair, so its
 *  sentence ("No base branch found … git fetch origin …") crosses the wire
 *  instead of failing the encode. */
export const GitBaseReadErrorSchema = Schema.Union([
  FileGone,
  GitFailed,
  WorktreeBaseBranchMissing,
]);

/** A worktree CREATE adds the two refusals a caller can correct. */
export const WorktreeCreateErrorSchema = Schema.Union([
  WorktreeBaseBranchMissing,
  WorktreeNameCollision,
  GitFailed,
]);

/** A worktree REMOVE answers that the folder is gone (`FileGone`), that git or
 *  the OS failed (`GitFailed`), or that a terminal still stands in the
 *  worktree (`WorktreeInUse`). */
export const WorktreeRemoveErrorSchema = Schema.Union([
  FileGone,
  GitFailed,
  WorktreeInUse,
]);

/** The whole declared vocabulary as CLASSES — the one list, from which both the
 *  closed union below and the runtime predicate are derived, so neither can
 *  drift from the other or from this file. */
const PADI_ERROR_CLASSES = [
  TerminalNotFound,
  TerminalNotActive,
  TerminalParentCycle,
  WatchSubscriptionNotFound,
  ScratchWriteRejected,
  PreviewTooLarge,
  TranscriptNoAgent,
  TranscriptNotFound,
  KavalContractSkew,
  KavalNotReplaced,
  FileGone,
  WorktreeBaseBranchMissing,
  WorktreeNameCollision,
  WorktreeInUse,
  GitFailed,
  AgentModelsUnavailable,
  AgentLaunchUnavailable,
] as const;

/** The whole padi error vocabulary, as one closed union — the value a consumer
 *  decodes an unknown padi failure against, and the list a new member must be
 *  added to deliberately. */
export const PadiErrorSchema = Schema.Union([...PADI_ERROR_CLASSES]);
export type PadiError = typeof PadiErrorSchema.Type;

/** Is `err` one of the DECLARED failures above?
 *
 *  The predicate padi's SERVING seam (`servePadi.ts`'s one handler bridge) uses
 *  to route a THROWN value onto the Effect FAILURE channel rather than the
 *  defect channel — the single place D4's "declared vs defect" line is drawn
 *  for every procedure, instead of once per member.
 *
 *  `instanceof`, deliberately, and sound at the one place it runs: the value was
 *  constructed by padi's own in-process code moments earlier, in this module
 *  realm. A value that CROSSED a wire is narrowed STRUCTURALLY on its `_tag`
 *  instead (see `terminalEndpoint/reattachingDeltas.ts`), because there the
 *  class identity genuinely may differ. */
export function isPadiDeclaredError(err: unknown): err is PadiError {
  return PADI_ERROR_CLASSES.some((Cls) => err instanceof Cls);
}

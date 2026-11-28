/**
 * AgentAdapter — the shared contract every agent-detection integration
 * implements. An adapter encapsulates four axes of volatility that vary
 * per agent CLI:
 *
 *  1. How a terminal maps to sessions           → `resolveSessions`
 *  2. Session-identity derivation               → `sessionKey`
 *  3. Per-session state watching + derivation   → `createWatcher`
 *  4. External signals that may change the match → `externalChanges`
 *     (optional — only agents whose session-match answer can change without
 *     a title event need this; see the field's JSDoc.)
 *
 * Which of the candidate sessions a terminal actually gets is NOT an adapter
 * concern — a session belongs to at most one terminal, and that is a property of
 * the whole terminal set, arbitrated once above every adapter (see
 * `resolveSessions`).
 *
 * Info equality is deliberately NOT part of this interface — it's a property
 * of the AgentInfo union shape, exposed as the free function `agentInfoEqual`
 * below. All concrete AgentInfo variants share the fields modeled by
 * `AgentInfoShape` (see its definition for the canonical field set), so one
 * equality function suffices for every adapter.
 */

import type { Logger } from "@kolu/log";
import type { ProgramStatusRecord } from "@kolu/terminal-protocol/programStatus";
import type { ProcessSnapshot } from "kolu-io/types";
import type { AgentCliGrammar } from "./vocab.ts";
import type { TaskProgress } from "./schemas.ts";

/** Snapshot of a terminal's observable state, passed to `resolveSessions`.
 *  Fields are the inputs every agent's session-matching logic can draw from;
 *  the adapter picks the ones it needs (claude-code uses `foregroundPid`,
 *  opencode uses `foregroundBasename` + `cwd`). */
export interface AgentTerminalState {
  /** Foreground process PID, or undefined if unknown. */
  foregroundPid: number | undefined;
  /** Terminal's current working directory. */
  cwd: string;
  /** Foreground process basename (e.g. "opencode", "claude", "vim"), or null
   *  if the PTY process is unknown. Lazy: reading involves a kernel syscall
   *  on darwin (sysctl), so adapters that match by PID alone (e.g.
   *  claude-code) avoid invoking it. Idempotent within one snapshot — the
   *  second call returns the cached value without a second syscall. */
  readForegroundBasename: () => string | null;
  /** Agent name parsed from the most recent OSC 633;E preexec hint (e.g.
   *  "codex", "opencode"), or null. Populated by the shell's preexec hook
   *  before the command runs, so it reflects the user's typed command even
   *  when the kernel-level process is an interpreter shim (npm-installed
   *  `codex` shows up as `node` to the kernel). Cleared once the shell is
   *  idle at the prompt again, so stale hints don't outlive the process they
   *  name.
   *
   *  This value comes from PTY bytes, so `matchesAgent` consults it ONLY when
   *  the kernel's foreground is an interpreter shim — never as a general
   *  override. */
  lastAgentCommandName: string | null;
  /** The FOREGROUND process's argv + environment — where a launched agent's
   *  flags and config redirects actually live (`omp --profile`, pi's
   *  `PI_CODING_AGENT_DIR`). Null when there is no foreground pid, or the
   *  platform/process cannot be read.
   *
   *  A FUNCTION, and read through it rather than by calling
   *  `readProcessSnapshot` yourself, because the host MEMOISES the read and
   *  shares it with every adapter. Each adapter calling the IO itself meant
   *  `/proc/<pid>/cmdline` + the whole of `/proc/<pid>/environ` re-read and
   *  re-split per adapter per terminal, every ~4 s — 16% of padi's busy time on
   *  a 16-terminal host (juspay/kolu#2286).
   *
   *  The memo's lifetime is one FOREGROUND SAMPLE, not one reconcile: the host
   *  re-reads when the foreground process or pid changes, which is what names
   *  the pid in the first place, and holds the answer across every reconcile in
   *  between (argv and environ are fixed at exec). A FAILED read is never held,
   *  so a transient `/proc` error costs one retry rather than the run.
   *
   *  Idempotent ONCE A READ SUCCEEDS — unlike `readForegroundBasename`, which
   *  memoises unconditionally. Two calls can genuinely differ here: the first
   *  may answer `null` on a transient failure and the second the real snapshot,
   *  which is the point of not holding the failure. */
  readProcessSnapshot: () => ProcessSnapshot | null;
}

/** Handle returned by `createWatcher`. Callers invoke `destroy()` when the
 *  matched session changes or the adapter is torn down. */
export interface AgentWatcher {
  destroy(): void;
}

/** The fields EVERY published agent value carries — a watcher's session-backed
 *  `Info` and the daemon's pre-session presence alike — which is the set
 *  `agentInfoEqual` compares. `sessionId` is `null` only on a presence value
 *  whose agent names no session yet (see `AGENT_PRESENCE_STATES`); a watcher
 *  never publishes one, which is what {@link AgentInfoShape} pins. */
export interface AgentInfoFields {
  kind: string;
  state: string;
  sessionId: string | null;
  /** The model the SESSION is running — one shared meaning across
   *  integrations: derived from the newest message that NAMES one
   *  (session-scoped), never from the newest event of any kind, which blanks
   *  on every tool result — a tool result is a user entry, so an event-scoped
   *  read loses the tag for most of a working turn. Derivation is
   *  per-integration (each reads its own on-disk format), the stopping
   *  condition is not. Null until the session names one. */
  model: string | null;
  summary: string | null;
  taskProgress: TaskProgress | null;
  /** Running context-window token count for the current session, or null
   *  if the agent doesn't expose telemetry (or hasn't yet produced an
   *  assistant turn). Derivation is per-integration — Claude Code sums
   *  input+cache_creation+cache_read from the latest assistant entry's
   *  `message.usage`; OpenCode sums the newest accounted assistant
   *  step's `tokens` the way its own TUI does. Both collapse to the same scalar meaning. */
  contextTokens: number | null;
  /** Epoch-ms the conversation began — one shared meaning across integrations:
   *  the age of the conversation/thread, which SURVIVES a resume (it is not the
   *  current process's uptime). Each reads it from its own on-disk anchor:
   *  Claude Code's transcript first-entry `timestamp`; Codex's uuidv7 thread-id
   *  timestamp (thread creation); OpenCode's earliest message `time_created`.
   *  Null until resolvable — no message yet, or an id we can't decode. Immutable
   *  once set; drives the inspector's "Running for" elapsed display. Compared in
   *  `agentInfoEqual` so its first resolution dispatches even if nothing else
   *  changed. */
  startedAt: number | null;
}

/** Minimal shape every concrete AgentInfo variant a WATCHER yields satisfies —
 *  {@link AgentInfoFields} with the session named, because a watcher exists
 *  only for a session it matched. NOT to be extended by integrations directly:
 *  each integration defines its own full schema (ClaudeCodeInfo, OpenCodeInfo)
 *  which happens to match this shape. */
export interface AgentInfoShape extends AgentInfoFields {
  sessionId: string;
}

/** Agent-detection contract. Type parameters: `Session` is the adapter's
 *  opaque match result (its lifetime == one matched session); `Info` is the
 *  wire-shape yielded by the watcher. */
export interface AgentAdapter<Session, Info extends AgentInfoShape> {
  /** Discriminator matching `Info["kind"]` (e.g. "claude-code", "opencode"). */
  readonly kind: Info["kind"];

  /** Given a snapshot of terminal state, return every session this terminal
   *  could be running, BEST FIRST — the adapter's own preference order (for a
   *  directory-keyed agent, most recently updated first). Empty when no session
   *  applies. Pure and cheap — may be called repeatedly on title events and
   *  external changes.
   *
   *  CANDIDATES, not an answer, because for a directory-keyed agent there
   *  genuinely is no per-terminal answer: two Codex harnesses in one repository
   *  share a cwd, so this function — which sees ONE terminal — cannot tell which
   *  of that directory's threads is this terminal's without knowing what its
   *  neighbours already hold. Returning the whole list lets the orchestrator's
   *  arbiter (`padi/terminalWorkspace/sessionOwnership`) give each terminal a
   *  session of its own; an adapter that answered with just its favourite handed
   *  the SAME session to every terminal in the directory and their dock rows
   *  converged (juspay/kolu#2057).
   *
   *  A pid-anchored agent (Claude Code, Grok with a live pid map) is already
   *  exclusive by construction and simply returns zero or one candidate.
   *
   *  Return NULL — never an empty array — when the answer could not be READ at
   *  all (the session store threw). The two are different facts and the
   *  orchestrator acts on them differently: an empty list is evidence that this
   *  terminal runs nothing, and RELEASES the session it holds so a neighbour can
   *  take it, while null leaves the terminal exactly as it was until the next
   *  reconcile. A store that is simply ABSENT is the first fact, not the second:
   *  the agent has never run here, so there is genuinely nothing to offer. */
  resolveSessions(
    state: AgentTerminalState,
    log: Logger,
  ): readonly Session[] | null;

  /** Stable dedup key for a resolved session. The orchestrator compares
   *  successive keys to decide whether to replace the running watcher, and
   *  records ownership against this key. Must be deterministic and
   *  agent-specific (two sessions from different agents don't need to differ —
   *  the kind field already distinguishes adapters). */
  sessionKey(session: Session): string;

  /** Optional: the id of a matched session whose transcript has NOT landed yet —
   *  "where an integration knows more, it says more". Before an agent is first
   *  prompted, padi publishes it from its foreground alone (`starting`, then
   *  `fresh`), with no session; an agent that writes an on-disk anchor naming
   *  its session before the transcript (omp's `fresh` breadcrumb) declares this
   *  so the presence carries that id instead of `null`. Consulted only while
   *  the session's watcher has published nothing. Agents with no such anchor
   *  omit it. */
  presenceSessionId?(session: Session): string;

  /** Epoch-ms the session came into being, or null when the adapter cannot say.
   *  Same meaning as the `startedAt` on `AgentInfoShape` — the age of the
   *  conversation, which survives a resume — but read off the MATCH result,
   *  because ownership is decided before any watcher exists.
   *
   *  The arbiter asks it one question: did this session appear AFTER the
   *  terminal's current harness started? A directory-keyed agent writes its
   *  session row only after the first exchange, so the first candidates kolu
   *  sees in a directory are always earlier runs'. Without a creation time a
   *  terminal keeps whichever leftover it grabbed and never moves onto its own
   *  (juspay/kolu#2057). A null reads as "cannot judge", never as "old". */
  sessionStartedAt(session: Session): number | null;

  /** Start a watcher for a matched session. `onChange` fires whenever the
   *  derived `Info` changes. The returned handle's `destroy()` must tear
   *  down every resource the watcher owns (fs.watch handles, DB connections,
   *  debounce timers, in-flight async work). */
  createWatcher(
    session: Session,
    onChange: (info: Info) => void,
    log: Logger,
  ): AgentWatcher;

  /** Optional integration with external-change signals — filesystem events,
   *  DB WAL writes, or anything else that can change the answer of
   *  `resolveSessions` without a title event. If an agent's match depends
   *  only on title-event-triggered state (foreground process, cwd), omit
   *  this field; the orchestrator just skips the wiring.
   *
   *  Must NOT be used for per-session state changes — those are the
   *  responsibility of the watcher returned by `createWatcher`.
   *
   *  Lazy activation: the orchestrator calls `install` at most once per
   *  process, the first time any terminal's state satisfies `isPresent`.
   *  Until then, zero watchers fire for this adapter — a fresh machine
   *  where the user has never run this agent pays no watcher cost and
   *  logs no missing-directory errors. Once installed, the subscription
   *  lives for the remainder of the process; there is no uninstall,
   *  matching how the underlying singletons (Codex's WAL watcher,
   *  Claude's SESSIONS_DIR watcher) already work. */
  externalChanges?: {
    /** True if this agent is (or might soon be) relevant on this machine
     *  — either because the foreground process is (or looks like) this
     *  agent, or because its on-disk state is already present (the user
     *  has used the agent here before, even if no terminal currently
     *  hosts it). Called on every reconcile; the first `true` across any
     *  terminal for this adapter triggers `install`. Must NOT require
     *  `resolveSessions` to have matched — for Codex, the foreground
     *  process is `codex` before any DB row exists, and the WAL watcher
     *  is what catches the row's appearance. */
    isPresent(state: AgentTerminalState): boolean;
    /** Install the process-wide watcher and wire its events to `onChange`.
     *  Called at most once per process. `onError` receives exceptions
     *  thrown by `onChange`. */
    install(
      onChange: () => void,
      onError: (err: unknown) => void,
      log: Logger,
    ): void;
  };

  /** Optional screen-scrape promotion. Some agents render an awaiting-user
   *  prompt on the terminal that their watcher's data source can't see during
   *  the wait — Claude Code buffers the `AskUserQuestion` / `ExitPlanMode`
   *  `tool_use` message in memory and flushes the transcript JSONL only after
   *  the user answers, so `createWatcher` reports `waiting` throughout the
   *  prompt (#905). When this field is declared AND the host can read the
   *  terminal's rendered screen (`readScreenText`, a host capability the
   *  orchestrator passes in), the orchestrator polls the screen on its own
   *  clock while `isPollable(info)` holds and republishes `promote(info,
   *  screenText)`.
   *
   *  Pure: `promote` only ever lifts a state (`waiting → awaiting_user`), never
   *  lowers it. But the watcher can't be relied on to settle it back: when the
   *  prompt clears, the JSONL the watcher derives from is structurally identical
   *  to the `waiting` it already reported, so the watcher's change gate drops
   *  the write and never demotes. The orchestrator therefore self-demotes — when
   *  `promote` returns `info` unchanged (no prompt on screen) but the published
   *  state is still a stale promotion, it republishes the raw watcher `info`. The
   *  JSONL fs.watch is also silent during the wait, which is why the scrape needs
   *  its own clock. Agents whose data source already sees the prompt omit this
   *  field and pay no poll cost. Independent of `createWatcher` so no screen
   *  handle threads through that contract — keeps the screen capability out of
   *  agents that don't need it. */
  screenScrape?: {
    /** How many lines of the screen tail the detector inspects. The orchestrator
     *  asks the host for only this many trailing lines (`readScreenText(tailLines)`)
     *  so a long scrollback (the configured 50k lines) isn't allocated, joined,
     *  shipped, and discarded every poll just to read the screen bottom. */
    readonly tailLines: number;
    /** Whether `info` is in a state the screen scrape could promote — gates the
     *  poll clock so the screen read only runs during the (idle) wait window. */
    isPollable(info: Info): boolean;
    /** Pure merge of the watcher-derived `info` with a rendered-screen snapshot.
     *  Returns the same `info` reference when nothing on screen warrants a
     *  promotion, or a new promoted `Info` when it does. */
    promote(info: Info, screenText: string): Info;
  };

  /** Optional reading of the terminal's Program Status records (OSC 7501 —
   *  `@kolu/terminal-protocol` programStatus; kaval keeps them, padi carries
   *  them). For an agent that REPORTS its own state into the terminal: `agy`
   *  says it is blocked on the user there, and nowhere its watcher can read.
   *
   *  The shown agent is `apply(latest watcher info, latest records)`, worked
   *  out again whenever either changes and published when the result differs
   *  from what is shown. No clock: a report is an event, unlike a screen.
   *
   *  Pure, and returns the same `info` when the records change nothing. The
   *  records are terminal output, so anything that prints in the terminal can
   *  forge one: an adapter reads only a record that names its own program, and
   *  only ever changes the state the tile shows — never what kolu runs.
   *
   *  Exclusive with `screenScrape`: padi refuses an adapter that declares
   *  both. */
  programStatus?: {
    apply(info: Info, records: readonly ProgramStatusRecord[]): Info;
  };
}

/** True if the KERNEL names this agent's binary, or the shell's preexec hint
 *  names it while the foreground is one of the shims THIS agent's own package
 *  declares (`cli.shims` — the packaging-owned window; see its docblock for the
 *  residual it deliberately does not close).
 *
 *  Narrow on purpose. A hint is read off PTY bytes, which anything the user
 *  displays can print, so accepting it against an ARBITRARY foreground would let
 *  a printed mark make an adapter claim a terminal that runs no agent (an `exact`
 *  resume target and an MRU row for a conversation never started there). */
export function matchesAgent(
  state: AgentTerminalState,
  cli: Pick<AgentCliGrammar, "basename" | "shims">,
): boolean {
  const foreground = state.readForegroundBasename();
  if (foreground === cli.basename) return true;
  return (
    state.lastAgentCommandName === cli.basename &&
    foreground !== null &&
    cli.shims.has(foreground)
  );
}

/** Structural equality over every field of the shared `AgentInfoFields` (see
 *  its definition for the canonical field set; `taskProgress` compared
 *  deep, the rest by identity). One implementation serves every adapter and
 *  the daemon's presence values alike — if
 *  a new integration wants a different equality contract, its Info shape is
 *  out of bounds anyway and needs to be addressed schema-side, not by forking
 *  the comparator. */
export function agentInfoEqual<A extends AgentInfoFields>(
  a: A | null,
  b: A | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (a.state !== b.state) return false;
  if (a.sessionId !== b.sessionId) return false;
  if (a.model !== b.model) return false;
  if (a.summary !== b.summary) return false;
  if (a.contextTokens !== b.contextTokens) return false;
  if (a.startedAt !== b.startedAt) return false;
  return taskProgressEqual(a.taskProgress, b.taskProgress);
}

function taskProgressEqual(
  a: TaskProgress | null,
  b: TaskProgress | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.total === b.total && a.completed === b.completed;
}

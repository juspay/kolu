/**
 * `@kolu/terminal-protocol` — the one home for kolu's VT/device-query policy:
 * everything that must stay in lockstep when "how kolu's terminals speak the
 * wire protocol" changes, pulled out of the packages that merely *apply* it.
 *
 * Owns (one module per concern):
 *  - `responseFilter`  — the query-reply grammars + the two client-side
 *    suppression entry points (whole-payload predicate for xterm `onData`;
 *    streaming boundary-aware stripper for a raw tty).
 *  - `headlessReplies` — the server-side forward/drop policy for replies the
 *    headless mirror generates.
 *  - `deviceQueries`   — the answered/silent matrix as data; executed against
 *    a real headless by `kaval`'s device-query contract tests.
 *  - `bracketedPaste`  — the `?2004` paste delimiters, and the one incremental
 *    matcher that follows them through a stream (`createPasteTracker`).
 *  - `keyInput`        — named-key → bytes table + the Ctrl `& 0x1f` fold, the
 *    one home for every producer of key-press bytes (client + key bar + CLI).
 *  - `sendPolicy`      — WHAT a named send writes: text-XOR-keys, the
 *    unknown-key refusal, and the auto bracketed-paste rule, one layer up from
 *    the two tables above and shared by `kolu send` and the MCP send tool.
 *  - `snapshotReset`   — the reciprocal reset for modes a replayed
 *    `@xterm/addon-serialize` snapshot can switch on.
 *  - `submitInput`     — whether a write to a terminal SUBMITS (one of the
 *    caller's submit keys, typed unmodified outside a paste), which padi reads
 *    to know an agent was handed a prompt before its transcript says so.
 *  - `readingReports`  — the focus and mouse-wheel reports a terminal sends
 *    on a READER's behalf, which a gate on a person's typing lets through.
 *  - `programStatus`   — the Program Status Protocol (OSC 7501): the fixed
 *    reply to a program's support check, the parse of one report, and the
 *    records a terminal keeps (a report, a new prompt, a reset). Pure; kaval
 *    applies it per terminal, an agent package decides what a record means.
 *  - `programNotification` — "a program wants to notify": the bell, OSC 9,
 *    OSC 777 and OSC 99 read into one `ProgramNotification`, the cleaning
 *    every word goes through, and the per-terminal limiter. Pure; kaval
 *    applies it per terminal, padi and the client decide who hears it.
 *
 * A leaf: zero runtime dependencies, importable from the browser bundle, the
 * pty-host, and the CLI alike — which is exactly why this lives in its own
 * package: the browser may not depend on `kaval`, yet both must
 * agree on every table in here. The constants/tables are plain strings (byte
 * consumers convert at their own boundary); the one byte-level member is the
 * streaming stripper (`Buffer` in, types-only `@types/node` dep) — its
 * consumers are Node-side, and `sideEffects: false` tree-shakes it out of
 * the browser bundle, which imports only the whole-payload predicate.
 */
export {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  createPasteTracker,
  type PasteTracker,
  wrapBracketedPaste,
} from "./bracketedPaste.ts";
export {
  ANSWERED_DEVICE_QUERIES,
  type DeviceQueryProbe,
  HOST_ANSWERED_DEVICE_QUERIES,
  type HostAnsweredQuery,
  SILENT_DEVICE_QUERIES,
} from "./deviceQueries.ts";
export { shouldForwardHeadlessReply } from "./headlessReplies.ts";
export {
  ACCEPTED_KEY_NAMES,
  controlByte,
  encodeKey,
  metaByte,
  NAMED_KEY_BYTES,
} from "./keyInput.ts";
export {
  applyProgramStatusReport,
  isProgramStatusApp,
  NO_PROGRAM_STATUS,
  onShellPrompt,
  PROGRAM_STATUS_CHECK_REPLY,
  PROGRAM_STATUS_KINDS,
  PROGRAM_STATUS_MAX_RECORDS,
  PROGRAM_STATUS_MSG_MAX,
  PROGRAM_STATUS_OSC,
  PROGRAM_STATUS_STATES,
  type ProgramStatusKind,
  type ProgramStatusMessage,
  type ProgramStatusRecord,
  type ProgramStatusReport,
  type ProgramStatusState,
  parseProgramStatus,
  programStatusView,
} from "./programStatus.ts";
export {
  admitProgramNotification,
  cleanProgramText,
  decodeOsc9,
  decodeOsc777,
  FULL_PROGRAM_NOTIFICATION_BUDGET,
  NO_OSC99_PENDING,
  OSC99_MAX_FIELD,
  OSC99_MAX_PENDING,
  type Osc99Pending,
  type Osc99Step,
  PROGRAM_BELL,
  PROGRAM_BELL_QUIET_MS,
  PROGRAM_NOTIFICATION_BODY_MAX,
  PROGRAM_NOTIFICATION_BURST,
  PROGRAM_NOTIFICATION_MAX_SEQUENCE,
  PROGRAM_NOTIFICATION_OSC,
  PROGRAM_NOTIFICATION_REFILL_MS,
  PROGRAM_NOTIFICATION_TITLE_MAX,
  type ProgramNotification,
  type ProgramNotificationBudget,
  type ProgramTokenTake,
  reduceOsc99,
  takeProgramToken,
} from "./programNotification.ts";
export { isReadingReport } from "./readingReports.ts";
export {
  createTerminalResponseStripper,
  isTerminalQueryResponse,
  type TerminalResponseStripper,
} from "./responseFilter.ts";
export {
  type SendContent,
  type SendEncoding,
  encodeSend,
  type SendPlan,
  sendShapeRefusal,
  type SendVocabulary,
} from "./sendPolicy.ts";
export { SNAPSHOT_TTY_RESET } from "./snapshotReset.ts";
export { createSubmitScanner, type SubmitScanner } from "./submitInput.ts";

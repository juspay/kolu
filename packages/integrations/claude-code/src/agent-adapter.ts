/**
 * Claude Code's AgentAdapter — wires the package's existing helpers
 * (`readSessionFile`, `subscribeSessionsDir`, `createSessionWatcher`) into
 * the shared `AgentAdapter<Session, Info>` contract from anyagent.
 *
 * The server's generic agent orchestrator consumes this and needs no
 * claude-code-specific knowledge.
 *
 * `externalChanges.isPresent` gates `install` on either (a) `claude`
 * being foregrounded in some terminal, or (b) `~/.claude/sessions/`
 * existing on disk already. Matching is not PID-based here —
 * `resolveSessions` returns nothing until claude writes its session file,
 * which is exactly what the SESSIONS_DIR watcher fires on — so we need
 * a cheaper "might be running here" signal to authorize the watcher
 * install. `matchesAgent(state, claudeCodeVocab.cli)` covers the OSC 633;E preexec
 * hint and the kernel foreground basename; the directory check covers
 * the PID-match path where a session file can appear with no preexec
 * signal because claude is invoked via a shim (npx, wrapper) or via
 * scenarios the kolu-instrumented shell never saw. Neither holds on a
 * fresh machine that has never run Claude — no watcher, no logs
 * (issue #698).
 */

import fs from "node:fs";
import {
  type AgentAdapter,
  matchesAgent,
  programStatusReading,
} from "anyagent";
import {
  readSessionFile,
  SESSIONS_DIR,
  type SessionFile,
  subscribeSessionsDir,
} from "./core.ts";
import { type ClaudeCodeInfo, claudeCodeVocab } from "./schemas.ts";
import { createSessionWatcher } from "./session-watcher.ts";

/** The `app` Claude Code puts on its Program Status reports (OSC 7501, since
 *  2.1.295): the record writer in its published binary builds
 *  `["state=…", "app=claude-code"]` (read in 2.1.332). It sends reports only
 *  after kolu answers its support check, and never while
 *  `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` is set. */
const CLAUDE_CODE_STATUS_APP = "claude-code";

export const claudeCodeAdapter: AgentAdapter<SessionFile, ClaudeCodeInfo> = {
  kind: "claude-code",

  // Pid-anchored, so the match is exclusive BY CONSTRUCTION: two terminals
  // cannot share a foreground pid. At most one candidate, and the
  // orchestrator's ownership arbiter never has a tie to break here — unlike the
  // directory-keyed agents it exists for (juspay/kolu#2057).
  resolveSessions(state, log) {
    if (state.foregroundPid === undefined) return [];
    const session = readSessionFile(state.foregroundPid, log);
    if (session === "unreadable") return null;
    return session ? [session] : [];
  },

  sessionKey(session) {
    // Keyed by transcript identity AND process identity. A `claude -c` resume
    // reuses the same `sessionId` but writes a new session file with a fresh
    // `pid` and `startedAt`; the watcher captures `session.pid`/`startedAt`
    // once (for the #1017 subtree-idle probe and orphaned-prompt age check), so
    // keying on `sessionId` alone would early-return on resume and leave the
    // watcher probing the dead pid against a stale `startedAt`. Folding pid and
    // startedAt into the key forces the orchestrator to recreate the watcher
    // when either changes for the same transcript.
    return `${session.sessionId}:${session.pid}:${session.startedAt ?? ""}`;
  },

  // Claude writes `~/.claude/sessions/<pid>.json` the moment it starts — with
  // the conversation's `sessionId` already in it — and its transcript only with
  // the first exchange. So the presence padi publishes before then carries
  // that id: the same one the transcript (`<sessionId>.jsonl`) is named by, so
  // the conversation's identity does not move when the first turn lands.
  presenceSessionId(session) {
    return session.sessionId;
  },

  sessionStartedAt(session) {
    return session.startedAt ?? null;
  },

  createWatcher(session, onChange, log) {
    return createSessionWatcher(session, onChange, log);
  },

  externalChanges: {
    isPresent(state) {
      return (
        matchesAgent(state, claudeCodeVocab.cli) || fs.existsSync(SESSIONS_DIR)
      );
    },
    install(onChange, onError, log) {
      subscribeSessionsDir(onChange, onError, log);
    },
  },

  // The SDK buffers `AskUserQuestion` / `ExitPlanMode` off-disk while the user
  // answers, and a tool-permission gate's approval lives only in its dialog
  // (#905), so the transcript cannot see whose turn it is. Claude Code says so
  // itself in its Program Status reports.
  programStatus: programStatusReading(CLAUDE_CODE_STATUS_APP),
};

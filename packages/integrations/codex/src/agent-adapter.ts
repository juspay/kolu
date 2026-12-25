/**
 * Codex's AgentAdapter — wires the package's existing helpers
 * (`findSessionsByDirectory`, `createCodexWatcher`, `subscribeCodexDb`)
 * into the shared `AgentAdapter<Session, Info>` contract from anyagent.
 *
 * `externalChanges` IS implemented here — unlike OpenCode, Codex can
 * have a running `codex` TUI process whose thread row doesn't exist in
 * SQLite until the first exchange completes. A bare title event won't
 * fire at that moment, so we also rewake on every WAL write and let
 * `resolveSessions` re-check the DB. When the thread appears, match
 * succeeds. `isPresent` gates `install` on either (a) the binary being
 * foregrounded in some terminal, or (b) `~/.codex` existing on disk
 * already (user has used Codex on this machine before). Neither holds
 * on a fresh machine that has never run Codex — no watcher, no logs,
 * no missing-directory error (issue #698).
 */

import fs from "node:fs";
import {
  type AgentAdapter,
  matchesAgent,
  programStatusReading,
} from "anyagent";
import { CODEX_DIR } from "./config.ts";
import { type CodexSession, findSessionsByDirectory } from "./core.ts";
import { type CodexInfo, codexVocab } from "./schemas.ts";
import { createCodexWatcher } from "./session-watcher.ts";
import { subscribeCodexDb } from "./wal-watcher.ts";

/** The `app` Codex puts on its Program Status reports (OSC 7501, since
 *  rust-v0.163.0): `"\x1b]7501;state={}:app=codex"` in
 *  `codex-rs/tui/src/terminal_program_status.rs`. Codex sends them on any tty
 *  without waiting for kolu's answer. */
const CODEX_STATUS_APP = "codex";

export const codexAdapter: AgentAdapter<CodexSession, CodexInfo> = {
  kind: "codex",

  resolveSessions(state, log) {
    if (!matchesAgent(state, codexVocab.cli)) return [];
    return findSessionsByDirectory(state.cwd, log);
  },

  sessionKey(session) {
    return session.id;
  },

  sessionStartedAt(session) {
    return session.startedAt;
  },

  createWatcher(session, onChange, log) {
    return createCodexWatcher(session, onChange, log);
  },

  externalChanges: {
    isPresent(state) {
      return matchesAgent(state, codexVocab.cli) || fs.existsSync(CODEX_DIR);
    },
    install(onChange, onError, log) {
      subscribeCodexDb(onChange, onError, log);
    },
  },

  // Codex's transcript sees a request tool's open call, not a command
  // approval or a sign-in; Codex reports every prompt it blocks on.
  programStatus: programStatusReading(CODEX_STATUS_APP),
};

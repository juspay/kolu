/**
 * OpenCode's AgentAdapter — wires the package's existing helpers
 * (`findSessionsByDirectory`, `createOpenCodeWatcher`) into the shared
 * `AgentAdapter<Session, Info>` contract from anyagent.
 *
 * `subscribeExternalChanges` is intentionally omitted: OpenCode's TUI
 * process owns its session throughout its lifetime, and the session only
 * appears in the database *after* the first user exchange — but by then
 * a title event has already fired, so re-resolving on title covers the
 * appearance case. WAL changes are per-session state, owned by
 * `createOpenCodeWatcher`, not session-identity changes.
 */

import {
  type AgentAdapter,
  matchesAgent,
  programStatusReading,
} from "anyagent";
import { findSessionsByDirectory, type OpenCodeSession } from "./core.ts";
import { type OpenCodeInfo, opencodeVocab } from "./schemas.ts";
import { createOpenCodeWatcher } from "./session-watcher.ts";

/** The `app` OpenCode puts on its Program Status reports (OSC 7501, 2.x since
 *  v2.2.0): `const APP = "opencode"` in
 *  `packages/tui/src/context/program-status.ts`. OpenCode sends them without
 *  waiting for kolu's answer. */
const OPENCODE_STATUS_APP = "opencode";

export const opencodeAdapter: AgentAdapter<OpenCodeSession, OpenCodeInfo> = {
  kind: "opencode",

  resolveSessions(state, log) {
    if (!matchesAgent(state, opencodeVocab.cli)) return [];
    return findSessionsByDirectory(state.cwd, log);
  },

  sessionKey(session) {
    return session.id;
  },

  sessionStartedAt(session) {
    return session.startedAt;
  },

  createWatcher(session, onChange, log) {
    return createOpenCodeWatcher(session, onChange, log);
  },

  // subscribeExternalChanges: intentionally omitted.

  // OpenCode's database sees the `question` tool, not a permission prompt
  // (`ctx.ask`); OpenCode reports a session that needs input.
  programStatus: programStatusReading(OPENCODE_STATUS_APP),
};

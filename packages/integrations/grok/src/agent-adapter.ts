/**
 * Grok Build's AgentAdapter — wires core + watcher into the shared
 * `AgentAdapter<Session, Info>` contract from anyagent.
 *
 * `externalChanges` rewakes on `active_sessions.json` writes so a Grok
 * TUI that just started (pid map updated, no title event yet) is matched
 * without waiting for the next OSC 2. Lazy: `isPresent` gates install
 * on the binary being foregrounded OR `~/.grok` existing.
 */

import {
  type AgentAdapter,
  matchesAgent,
  programStatusReading,
} from "anyagent";
import { subscribeActiveSessions } from "./active-sessions-watcher.ts";
import {
  grokHomePresent,
  type GrokSession,
  resolveGrokSessions,
} from "./core.ts";
import { type GrokInfo, grokVocab } from "./schemas.ts";
import { createGrokWatcher } from "./session-watcher.ts";

/** The `app` Grok Build puts on its Program Status reports (OSC 7501, since
 *  1.0.52): its own docs, embedded in the published binary (read in 1.0.92),
 *  say "Its reports name the program `grok`". With its default (`auto`) it
 *  reports only once a terminal answers its support check;
 *  `program_status = "on"` reports anyway. */
const GROK_STATUS_APP = "grok";

export const grokAdapter: AgentAdapter<GrokSession, GrokInfo> = {
  kind: "grok",

  // Pid-anchored whenever `active_sessions.json` names the foreground pid, so
  // the usual match is exclusive by construction and yields one candidate. The
  // one guess left — no pid sample yet, newest session under the cwd — is
  // offered as a candidate like any other, and the orchestrator's ownership
  // arbiter keeps it from landing on a terminal that already has a session
  // (juspay/kolu#2057).
  resolveSessions(state, log) {
    if (!matchesAgent(state, grokVocab.cli)) return [];
    return resolveGrokSessions(state.foregroundPid, state.cwd, log);
  },

  sessionKey(session) {
    return session.id;
  },

  sessionStartedAt(session) {
    return session.startedAt;
  },

  createWatcher(session, onChange, log) {
    return createGrokWatcher(session, onChange, log);
  },

  externalChanges: {
    isPresent(state) {
      return matchesAgent(state, grokVocab.cli) || grokHomePresent();
    },
    install(onChange, onError, log) {
      subscribeActiveSessions(onChange, onError, log);
    },
  },

  // Grok's events show a permission card and an open question; Grok also
  // reports a sign-in, and the moment a prompt closes.
  programStatus: programStatusReading(GROK_STATUS_APP),
};

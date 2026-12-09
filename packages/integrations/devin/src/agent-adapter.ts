/** Devin terminal-to-session adapter. */

import fs from "node:fs";
import {
  type AgentAdapter,
  type AgentTerminalState,
  matchesAgent,
  programStatusReading,
} from "anyagent";
import type { Logger } from "kolu-shared";
import { DEVIN_CLI_DIR_ENV, devinStoreDir } from "./config.ts";
import {
  type DevinLock,
  type DevinSession,
  findSessionsByDirectory,
  getSession,
  readDevinLocks,
} from "./core.ts";
import { type DevinInfo, devinVocab } from "./schemas.ts";
import { rememberDevinSessionStore } from "./store-map.ts";
import { createDevinWatcher } from "./session-watcher.ts";

/** Is this argv an interactive LOCAL Devin TUI rather than one of the many
 *  non-session commands sharing the same basename? `acp`/`daemon` are the
 *  dangerous false positives: they are long-lived agent processes but are not
 *  the terminal session the user is driving. */
export function isInteractiveLocalDevin(argv: readonly string[]): boolean {
  // The agents-managed wrapper is `sync launch devin -- <devin args>`; direct
  // launches are `devin <args>`.
  let args = argv.slice(1);
  const wrapperSeparator = argv.indexOf("--");
  if (argv[1] === "launch" && argv[2] === "devin" && wrapperSeparator !== -1) {
    args = argv.slice(wrapperSeparator + 1);
  }

  const valueFlags = new Set([
    "--config",
    "--model",
    "--permission-mode",
    "--process-model",
    "--prompt-file",
    "--verbosity",
  ]);
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") break; // everything after this is prompt text, not a command
    if (arg === "--cloud" || arg === "--print" || arg === "-p") return false;
    if (arg === "--resume" || arg === "-r") {
      // `--resume [id]` has an optional value. Prompt text cannot appear before
      // `--`, so a non-flag next token is the session id rather than a command.
      if (
        (args[i + 1] ?? "").length > 0 &&
        !(args[i + 1] ?? "").startsWith("-")
      )
        i++;
      continue;
    }
    if (arg === "--export" || arg === "--respect-workspace-trust") {
      // These two have optional values. Prompt text cannot appear before `--`,
      // so a non-flag next token is their value rather than a subcommand.
      if (
        (args[i + 1] ?? "").length > 0 &&
        !(args[i + 1] ?? "").startsWith("-")
      )
        i++;
      continue;
    }
    if (valueFlags.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    positionals.push(arg);
  }
  // A positional before `--` is a management subcommand or a Desktop path;
  // neither is an interactive terminal-agent session.
  return positionals.length === 0;
}

function readProcessGroup(pid: number): number | null {
  if (process.platform !== "linux") return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat
      .slice(stat.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/);
    const pgid = Number.parseInt(rest[2] ?? "", 10);
    return Number.isInteger(pgid) ? pgid : null;
  } catch {
    return null;
  }
}

function sameProcessGroup(a: number, b: number): boolean {
  const pa = readProcessGroup(a);
  const pb = readProcessGroup(b);
  return pa !== null && pa === pb;
}

function usableLock(lock: DevinLock): boolean {
  return lock.live;
}

function locksForState(
  storeDir: string,
  state: AgentTerminalState,
): DevinLock[] {
  const locks = readDevinLocks(storeDir).filter(usableLock);
  const exact = locks.filter(
    (lock) =>
      lock.pid === state.foregroundPid ||
      (state.foregroundPid !== undefined &&
        sameProcessGroup(lock.pid, state.foregroundPid)),
  );
  if (exact.length > 0) return exact;
  // Launcher wrappers keep the terminal foreground pid on the wrapper while
  // Devin writes its child/agent-server pid into the lock. In in-process mode
  // those share a process group; when they do not, the locked process cwd is
  // the next honest join key the OS exposes. Daemon-mode locks fail both tests
  // and resolution falls through to the directory-keyed DB row below.
  return locks.filter((lock) => lock.cwd === null || lock.cwd === state.cwd);
}

function foregroundIsDevin(state: AgentTerminalState): boolean {
  if (matchesAgent(state, devinVocab.cli)) return true;
  // agents-managed installations exec `sync launch devin -- …`, leaving `sync`
  // as the kernel foreground. Unlike a PTY preexec hint, this argv is an OS
  // fact, so it is safe to recognize directly.
  if (state.readForegroundBasename() !== "sync") return false;
  const argv = state.readProcessSnapshot()?.argv ?? [];
  return argv[1] === "launch" && argv[2] === "devin";
}

function candidateSessions(
  state: AgentTerminalState,
  log: Logger,
): readonly DevinSession[] | null {
  if (!foregroundIsDevin(state)) return [];
  const snapshot = state.readProcessSnapshot();
  if (snapshot && !isInteractiveLocalDevin(snapshot.argv)) return [];
  const foregroundEnv = { ...(snapshot?.env ?? {}) };
  // KOLU_DEVIN_CLI_DIR is a fixture/development override owned by the daemon
  // process. The real user's DEVIN_SESSIONS_DIR still comes from the foreground
  // process itself; do not confuse those two channels.
  if (process.env[DEVIN_CLI_DIR_ENV] !== undefined) {
    foregroundEnv[DEVIN_CLI_DIR_ENV] = process.env[DEVIN_CLI_DIR_ENV];
  }
  const storeDir = devinStoreDir(foregroundEnv);
  const locks = locksForState(storeDir, state);
  const byId = new Map<string, DevinSession>();
  let failed = false;

  // The lock file names the live session owner. Use it as the primary witness,
  // but publish only rows that exist in the DB: a lock can precede the first
  // prompt, and a watcher cannot open a DB that does not exist yet.
  for (const lock of locks) {
    const session = getSession(storeDir, lock.sessionId, log);
    if (session === null) failed = true;
    if (session && session.directory === state.cwd) {
      byId.set(session.id, session);
    }
  }
  if (byId.size > 0) {
    const sessions = [...byId.values()];
    for (const session of sessions) {
      rememberDevinSessionStore(state.cwd, session.id, storeDir);
    }
    return sessions;
  }
  if (locks.length > 0) return failed ? null : [];

  // Older Devin versions and unusual process layouts may not leave a usable
  // lock. Then Devin is directory-keyed like OpenCode and the ownership arbiter
  // distributes same-directory candidates across terminals.
  const sessions = findSessionsByDirectory(storeDir, state.cwd, log);
  if (sessions) {
    for (const session of sessions) {
      rememberDevinSessionStore(state.cwd, session.id, storeDir);
    }
  }
  return sessions;
}

export const devinAdapter: AgentAdapter<DevinSession, DevinInfo> = {
  kind: "devin",
  resolveSessions: (state, log) => candidateSessions(state, log),
  sessionKey: (session) => `${session.storeDir}:${session.id}`,
  sessionStartedAt: (session) => session.startedAt,
  createWatcher: (session, onChange, log) =>
    createDevinWatcher(session, onChange, log),
  programStatus: programStatusReading("devin"),
};

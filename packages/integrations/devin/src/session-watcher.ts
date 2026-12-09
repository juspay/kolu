/** Per-session Devin watcher. */

import type { DatabaseSync } from "node:sqlite";
import { agentInfoEqual } from "anyagent";
import type { Logger } from "kolu-shared";
import { createDebounceWatcher } from "kolu-shared/sqlite";
import { type DevinSession, openDb, readDevinInfo } from "./core.ts";
import type { DevinInfo } from "./schemas.ts";
import { subscribeDevinDb } from "./wal-watcher.ts";

const WAL_DEBOUNCE_MS = 150;

export interface DevinWatcher {
  readonly session: DevinSession;
  destroy(): void;
}

export function createDevinWatcher(
  session: DevinSession,
  onChange: (info: DevinInfo) => void,
  log?: Logger,
): DevinWatcher {
  function refresh(db: DatabaseSync): DevinInfo | null {
    return readDevinInfo(session, log, db);
  }
  const db = openDb(session.dbPath, log);
  return createDebounceWatcher({
    session,
    label: "devin: session",
    debounceMs: WAL_DEBOUNCE_MS,
    db,
    subscribe: subscribeDevinDb(session.dbPath),
    refresh,
    isEqual: agentInfoEqual,
    onChange,
    logCtx: { session: session.id },
    log,
  });
}

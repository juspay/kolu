/** Devin SQLite session-store reader and state derivation. */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Logger } from "kolu-shared";
import { readDbList, withDb as sharedWithDb } from "kolu-shared/sqlite";
import { devinDbPath } from "./config.ts";
import type { DevinInfo } from "./schemas.ts";

export interface DevinSession {
  id: string;
  storeDir: string;
  dbPath: string;
  directory: string | null;
  title: string | null;
  startedAt: number | null;
}

export interface DevinLock {
  sessionId: string;
  pid: number;
  cwd: string | null;
  live: boolean;
}

function epochMs(seconds: unknown): number | null {
  return typeof seconds === "number" && Number.isFinite(seconds)
    ? Math.round(seconds * 1000)
    : null;
}

/** Open Devin's SQLite DB read-only. ENOENT means Devin has not run here;
 *  every other open failure is thrown so `readDb` reports ignorance rather
 *  than empty evidence. */
export function openDb(dbPath: string, log?: Logger): DatabaseSync | null {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    log?.debug({ err, path: dbPath }, "devin db unavailable");
    return null;
  }
}

function withDb<T>(
  dbPath: string,
  fn: (db: DatabaseSync) => T,
  errorMsg: string,
  errorCtx: Record<string, unknown>,
  log?: Logger,
  db?: DatabaseSync,
): T | null {
  return sharedWithDb<DatabaseSync, T>(
    (l) => openDb(dbPath, l),
    fn,
    errorMsg,
    errorCtx,
    log,
    db,
  );
}

/** Best-effort cwd of a pid. Linux exposes it through procfs; elsewhere null
 *  means unknown, not the terminal's cwd. */
export function readPidCwd(pid: number): string | null {
  if (process.platform !== "linux") return null;
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

/** Is this pid a live Devin process? `kill(pid, 0)` answers liveness; on
 *  Linux cmdline additionally refuses the common PID-reuse false positive. */
export function liveDevinPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  try {
    const argv = fs
      .readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter(Boolean);
    return path.basename(argv[0] ?? "") === "devin";
  } catch {
    return false;
  }
}

/** Read Devin's `session_locks` directory. Each lock is decimal text naming
 *  the CLI process that owns the session. */
export function readDevinLocks(storeDir: string): DevinLock[] {
  const dir = path.join(storeDir, "session_locks");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: DevinLock[] = [];
  for (const name of names) {
    if (!name.endsWith(".lock")) continue;
    const sessionId = name.slice(0, -".lock".length);
    let pid = Number.NaN;
    try {
      pid = Number.parseInt(fs.readFileSync(path.join(dir, name), "utf8"), 10);
    } catch {
      continue;
    }
    out.push({
      sessionId,
      pid,
      cwd: readPidCwd(pid),
      live: liveDevinPid(pid),
    });
  }
  return out;
}

interface SessionRow {
  id: string;
  working_directory: string | null;
  model: string | null;
  created_at: number | null;
  last_activity_at: number | null;
  title: string | null;
  main_chain_id: number | null;
}

function sessionFromRow(storeDir: string, row: SessionRow): DevinSession {
  return {
    id: row.id,
    storeDir,
    dbPath: devinDbPath(storeDir),
    directory: row.working_directory,
    title: row.title,
    startedAt: epochMs(row.created_at),
  };
}

/** Fetch one visible session row. Returns undefined when absent, null when
 *  the store could not be read. */
export function getSession(
  storeDir: string,
  sessionId: string,
  log?: Logger,
  db?: DatabaseSync,
): DevinSession | null | undefined {
  const rows = readDbList<DatabaseSync, DevinSession>(
    (l) => openDb(devinDbPath(storeDir), l),
    (conn) => {
      const row = conn
        .prepare(
          `SELECT id, working_directory, model, created_at, last_activity_at,
                  title, main_chain_id
           FROM sessions WHERE id = ? AND hidden = 0`,
        )
        .get(sessionId) as SessionRow | undefined;
      return row ? [sessionFromRow(storeDir, row)] : [];
    },
    "devin session query failed",
    { sessionId, storeDir },
    log,
    db,
  );
  return rows === null ? null : rows[0];
}

/** Recent visible sessions in a directory, newest activity first. */
export function findSessionsByDirectory(
  storeDir: string,
  directory: string,
  log?: Logger,
): DevinSession[] | null {
  return readDbList<DatabaseSync, DevinSession>(
    (l) => openDb(devinDbPath(storeDir), l),
    (conn) =>
      (
        conn
          .prepare(
            `SELECT id, working_directory, model, created_at, last_activity_at,
                    title, main_chain_id
             FROM sessions
             WHERE working_directory = ? AND hidden = 0
             ORDER BY last_activity_at DESC LIMIT 64`,
          )
          .all(directory) as unknown as SessionRow[]
      ).map((row) => sessionFromRow(storeDir, row)),
    "devin directory session query failed",
    { directory, storeDir },
    log,
  );
}

interface NodeRow {
  node_id: number;
  parent_node_id: number | null;
  chat_message: string;
  created_at: number | null;
}

export interface DevinMessage {
  nodeId: number;
  parentNodeId: number | null;
  createdAt: number | null;
  role: string;
  content: string;
  thinking: string | null;
  toolCalls: Array<{ id: string; name: string; arguments: unknown }>;
  toolCallId: string | null;
  metadata: Record<string, unknown>;
  messageId: string | null;
}

function decodeNode(row: NodeRow): DevinMessage | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(row.chat_message) as Record<string, unknown>;
  } catch {
    return null;
  }
  const metadata =
    typeof raw.metadata === "object" && raw.metadata !== null
      ? (raw.metadata as Record<string, unknown>)
      : {};
  const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];
  return {
    nodeId: row.node_id,
    parentNodeId: row.parent_node_id,
    createdAt: epochMs(row.created_at ?? metadata.created_at),
    role: typeof raw.role === "string" ? raw.role : "",
    content: typeof raw.content === "string" ? raw.content : "",
    thinking: typeof raw.thinking === "string" ? raw.thinking : null,
    toolCalls: calls.flatMap((tc) => {
      if (typeof tc !== "object" || tc === null) return [];
      const o = tc as Record<string, unknown>;
      return typeof o.id === "string" && typeof o.name === "string"
        ? [{ id: o.id, name: o.name, arguments: o.arguments }]
        : [];
    }),
    toolCallId: typeof raw.tool_call_id === "string" ? raw.tool_call_id : null,
    metadata,
    messageId: typeof raw.message_id === "string" ? raw.message_id : null,
  };
}

/** Read the current main chain root→head on an already-open DB.
 *  `sessions.main_chain_id` names a node in the forest; each node points at
 *  its parent. */
export function readMainChain(
  sessionId: string,
  log?: Logger,
  db?: DatabaseSync,
): DevinMessage[] | null {
  if (!db) {
    log?.error({ sessionId }, "devin main-chain query requires an open db");
    return null;
  }
  try {
    const session = db
      .prepare("SELECT main_chain_id FROM sessions WHERE id = ?")
      .get(sessionId) as { main_chain_id: number | null } | undefined;
    if (!session || session.main_chain_id === null) return [];
    const rows = db
      .prepare(
        `WITH RECURSIVE chain(node_id, parent_node_id, chat_message, created_at, depth) AS (
           SELECT node_id, parent_node_id, chat_message, created_at, 0
           FROM message_nodes WHERE session_id = ? AND node_id = ?
           UNION ALL
           SELECT mn.node_id, mn.parent_node_id, mn.chat_message, mn.created_at, chain.depth + 1
           FROM message_nodes mn
           JOIN chain ON mn.session_id = ? AND mn.node_id = chain.parent_node_id
           WHERE chain.depth < 4096
         )
         SELECT node_id, parent_node_id, chat_message, created_at FROM chain
         ORDER BY depth DESC`,
      )
      .all(sessionId, session.main_chain_id, sessionId) as unknown as NodeRow[];
    return rows.flatMap((row) => {
      const decoded = decodeNode(row);
      return decoded ? [decoded] : [];
    });
  } catch (err) {
    log?.error({ err, sessionId }, "devin main-chain query failed");
    return null;
  }
}

function finishReason(message: DevinMessage): string | null {
  return typeof message.metadata.finish_reason === "string"
    ? message.metadata.finish_reason
    : null;
}

function isUserInput(message: DevinMessage): boolean {
  return (
    message.role === "user" &&
    (message.metadata.is_user_input === true ||
      message.metadata.is_user_input === 1)
  );
}

/** Derive the tile state from the current chain. System rows are prompt
 *  scaffolding, not turn state; skipped for the head decision. */
export function deriveDevinState(
  chain: readonly DevinMessage[],
): DevinInfo["state"] | null {
  let index = chain.length - 1;
  while (index >= 0 && chain[index]?.role === "system") index--;
  const latest = chain[index];
  if (!latest) return null;
  if (isUserInput(latest)) return "thinking";
  if (latest.role === "tool") return "thinking";
  if (latest.role !== "assistant") return "thinking";

  const finish = finishReason(latest);
  if (finish === "stop") return "waiting";
  if (latest.toolCalls.length > 0) {
    const answered = new Set<string>();
    for (const message of chain.slice(index + 1)) {
      if (message.role === "tool" && message.toolCallId) {
        answered.add(message.toolCallId);
      }
    }
    const pending = latest.toolCalls.filter((call) => !answered.has(call.id));
    if (pending.length === 0) return "thinking";
    return pending.every((call) => call.name === "ask_user_question")
      ? "awaiting_user"
      : "tool_use";
  }
  return finish === null ? "thinking" : "waiting";
}

/** Latest assistant generation facts needed by the wire shape. The model
 *  comes from the newest assistant row; context comes from the newest row that
 *  actually accounted it. A just-started assistant row can exist with
 *  `context_input_tokens: null`, and must not erase the prior accounted count. */
export function latestAssistantFacts(chain: readonly DevinMessage[]): {
  model: string | null;
  contextTokens: number | null;
} {
  let model: string | null = null;
  let contextTokens: number | null = null;
  for (let i = chain.length - 1; i >= 0; i--) {
    const message = chain[i];
    if (message?.role !== "assistant") continue;
    if (
      model === null &&
      typeof message.metadata.generation_model === "string"
    ) {
      model = message.metadata.generation_model;
    }
    const metrics =
      typeof message.metadata.metrics === "object" &&
      message.metadata.metrics !== null
        ? (message.metadata.metrics as Record<string, unknown>)
        : {};
    if (
      contextTokens === null &&
      typeof metrics.context_input_tokens === "number"
    ) {
      contextTokens = metrics.context_input_tokens;
    }
    if (model !== null && contextTokens !== null) break;
  }
  return { model, contextTokens };
}

/** Read one session's complete live info. Null means no publishable session
 *  facts yet; SQL failures throw into `withDb`'s logged-null path. */
export function readDevinInfo(
  session: DevinSession,
  log?: Logger,
  db?: DatabaseSync,
): DevinInfo | null {
  const chain = withDb(
    session.dbPath,
    (conn) => {
      const sessionRow = conn
        .prepare(
          `SELECT model, created_at, title, main_chain_id FROM sessions
           WHERE id = ? AND hidden = 0`,
        )
        .get(session.id) as
        | {
            model: string | null;
            created_at: number | null;
            title: string | null;
            main_chain_id: number | null;
          }
        | undefined;
      if (!sessionRow || sessionRow.main_chain_id === null) return null;
      const rows = conn
        .prepare(
          `WITH RECURSIVE chain(node_id, parent_node_id, chat_message, created_at, depth) AS (
             SELECT node_id, parent_node_id, chat_message, created_at, 0
             FROM message_nodes WHERE session_id = ? AND node_id = ?
             UNION ALL
             SELECT mn.node_id, mn.parent_node_id, mn.chat_message, mn.created_at, chain.depth + 1
             FROM message_nodes mn
             JOIN chain ON mn.session_id = ? AND mn.node_id = chain.parent_node_id
             WHERE chain.depth < 4096
           )
           SELECT node_id, parent_node_id, chat_message, created_at FROM chain
           ORDER BY depth DESC`,
        )
        .all(
          session.id,
          sessionRow.main_chain_id,
          session.id,
        ) as unknown as NodeRow[];
      const chain = rows.flatMap((row) => {
        const decoded = decodeNode(row);
        return decoded ? [decoded] : [];
      });
      const state = deriveDevinState(chain);
      if (!state) return null;
      const assistant = latestAssistantFacts(chain);
      return {
        kind: "devin" as const,
        state,
        sessionId: session.id,
        model: assistant.model ?? sessionRow.model,
        summary: sessionRow.title ?? session.title,
        taskProgress: null,
        contextTokens: assistant.contextTokens,
        startedAt: epochMs(sessionRow.created_at) ?? session.startedAt,
      };
    },
    "devin info query failed",
    { session: session.id },
    log,
    db,
  );
  return chain;
}

/** Fixture builder for Devin mock e2e tests. Writes the subset of Devin's
 *  SQLite schema that kolu-devin reads. */

import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentLifecycleState } from "./agent-lifecycle.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, working_directory TEXT, backend_type TEXT, model TEXT,
  agent_mode TEXT, created_at INTEGER, last_activity_at INTEGER, title TEXT,
  main_chain_id INTEGER, shell_last_seen_index INTEGER, cogs_json TEXT,
  workspace_dirs TEXT, hidden INTEGER, metadata TEXT
);
CREATE TABLE IF NOT EXISTS message_nodes(
  row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, node_id INTEGER,
  parent_node_id INTEGER, chat_message TEXT, created_at INTEGER, metadata TEXT,
  UNIQUE(session_id,node_id)
);
CREATE TABLE IF NOT EXISTS tool_call_state(
  session_id TEXT, tool_call_id TEXT, tool_call_json TEXT,
  tool_call_update_json TEXT, source_node_ids TEXT
);
`;

export interface DevinFixture {
  dbPath: string;
  sessionId: string;
}

function chat(raw: Record<string, unknown>, nodeId: number): string {
  return JSON.stringify({
    message_id: `devin-mock-${nodeId}`,
    role: "user",
    content: "",
    metadata: {},
    ...raw,
  });
}

/** Write one Devin session in the requested lifecycle state. `cliDir` is the
 *  directory containing `sessions.db` (`KOLU_DEVIN_CLI_DIR`). */
export function writeDevinFixture(opts: {
  cliDir: string;
  cwd: string;
  state: AgentLifecycleState;
  contextTokens?: number;
}): DevinFixture {
  fs.mkdirSync(opts.cliDir, { recursive: true });
  const dbPath = path.join(opts.cliDir, "sessions.db");
  const sessionId = "devin-mock-session";
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(SCHEMA);
    db.exec("BEGIN IMMEDIATE;");
    db.prepare(
      "DELETE FROM sessions WHERE id = ? OR working_directory = ?",
    ).run(sessionId, opts.cwd);
    db.prepare("DELETE FROM message_nodes WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM tool_call_state WHERE session_id = ?").run(
      sessionId,
    );

    const now = Math.floor(Date.now() / 1000);
    const stateHead =
      { thinking: 2, waiting: 3, tool_use: 3, awaiting_user: 3 }[opts.state] ??
      2;
    db.prepare(
      `INSERT INTO sessions(id,working_directory,backend_type,model,agent_mode,created_at,last_activity_at,title,main_chain_id,shell_last_seen_index,cogs_json,workspace_dirs,hidden,metadata)
       VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL,'[]',0,NULL)`,
    ).run(
      sessionId,
      opts.cwd,
      "windsurf",
      "swe-2-1-low",
      "bypass",
      now,
      now,
      "devin-mock test session",
      stateHead,
    );

    const insert = (
      nodeId: number,
      parent: number | null,
      raw: Record<string, unknown>,
    ) => {
      db.prepare(
        "INSERT INTO message_nodes(session_id,node_id,parent_node_id,chat_message,created_at,metadata) VALUES (?,?,?,?,?,NULL)",
      ).run(sessionId, nodeId, parent, chat(raw, nodeId), now + nodeId);
    };
    insert(1, null, { role: "system", content: "system" });
    insert(2, 1, {
      role: "user",
      content: "run the test",
      metadata: { is_user_input: true },
    });
    if (opts.state === "waiting") {
      insert(3, 2, {
        role: "assistant",
        content: "done",
        metadata: {
          finish_reason: "stop",
          generation_model: "swe-2-1-low",
          metrics: { context_input_tokens: opts.contextTokens ?? 0 },
        },
      });
    } else if (opts.state === "tool_use" || opts.state === "awaiting_user") {
      const question = opts.state === "awaiting_user";
      insert(3, 2, {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: question ? "ask:0#x" : "exec:0#x",
            name: question ? "ask_user_question" : "exec",
            arguments: question
              ? { questions: [{ question: "Pick?" }] }
              : { command: "sleep 99" },
            index: 0,
            kind: "function",
          },
        ],
        metadata: {
          finish_reason: "tool_calls",
          generation_model: "swe-2-1-low",
          metrics: { context_input_tokens: opts.contextTokens ?? 0 },
        },
      });
    } else if (opts.contextTokens !== undefined) {
      insert(3, 2, {
        role: "assistant",
        content: "earlier",
        metadata: {
          finish_reason: "stop",
          generation_model: "swe-2-1-low",
          metrics: { context_input_tokens: opts.contextTokens },
        },
      });
      insert(4, 3, {
        role: "user",
        content: "again",
        metadata: { is_user_input: true },
      });
      db.prepare("UPDATE sessions SET main_chain_id = 4 WHERE id = ?").run(
        sessionId,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    db.close();
  }
  return { dbPath, sessionId };
}

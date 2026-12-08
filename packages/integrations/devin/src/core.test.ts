import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type DevinMessage,
  deriveDevinState,
  findSessionsByDirectory,
  latestAssistantFacts,
  readDevinInfo,
  readMainChain,
} from "./core.ts";

let dir: string;
let db: DatabaseSync;
let dbPath: string;

function message(raw: Record<string, unknown>): string {
  return JSON.stringify({
    message_id: crypto.randomUUID(),
    content: "",
    metadata: {},
    ...raw,
  });
}

function insertNode(
  sessionId: string,
  nodeId: number,
  parent: number | null,
  raw: Record<string, unknown>,
  created = 100,
) {
  db.prepare(
    "INSERT INTO message_nodes(session_id,node_id,parent_node_id,chat_message,created_at,metadata) VALUES (?,?,?,?,?,NULL)",
  ).run(sessionId, nodeId, parent, message(raw), created);
}

function insertSession(
  id: string,
  main: number | null,
  over: Record<string, unknown> = {},
) {
  const row = {
    working_directory: "/repo",
    backend_type: "windsurf",
    model: "swe-2-1-low",
    agent_mode: "bypass",
    created_at: 100,
    last_activity_at: 100,
    title: "Title",
    hidden: 0,
    ...over,
  };
  db.prepare(
    `INSERT INTO sessions(id,working_directory,backend_type,model,agent_mode,created_at,last_activity_at,title,main_chain_id,shell_last_seen_index,cogs_json,workspace_dirs,hidden,metadata)
     VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL,'[]',?,NULL)`,
  ).run(
    id,
    row.working_directory,
    row.backend_type,
    row.model,
    row.agent_mode,
    row.created_at,
    row.last_activity_at,
    row.title,
    main,
    row.hidden,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "devin-store-"));
  dbPath = join(dir, "sessions.db");
  db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE sessions(
      id TEXT PRIMARY KEY, working_directory TEXT, backend_type TEXT, model TEXT,
      agent_mode TEXT, created_at INTEGER, last_activity_at INTEGER, title TEXT,
      main_chain_id INTEGER, shell_last_seen_index INTEGER, cogs_json TEXT,
      workspace_dirs TEXT, hidden INTEGER, metadata TEXT
    );
    CREATE TABLE message_nodes(
      row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, node_id INTEGER,
      parent_node_id INTEGER, chat_message TEXT, created_at INTEGER, metadata TEXT,
      UNIQUE(session_id,node_id)
    );
    CREATE TABLE tool_call_state(
      session_id TEXT, tool_call_id TEXT, tool_call_json TEXT, tool_call_update_json TEXT,
      source_node_ids TEXT
    );
  `);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("session queries", () => {
  it("finds visible sessions in a directory newest first and converts seconds to ms", () => {
    insertSession("older-session", null, { last_activity_at: 100 });
    insertSession("newer-session", null, { last_activity_at: 200 });
    insertSession("hidden-session", null, { hidden: 1, last_activity_at: 300 });
    insertSession("elsewhere-session", null, { working_directory: "/other" });
    const rows = findSessionsByDirectory(dir, "/repo");
    expect(rows?.map((s) => s.id)).toEqual(["newer-session", "older-session"]);
    expect(rows?.[0]?.startedAt).toBe(100_000);
    expect(rows?.[0]?.dbPath).toBe(dbPath);
  });
});

describe("main chain", () => {
  it("walks parent links and excludes abandoned branches", () => {
    insertSession("sudden-walnut", 3);
    insertNode("sudden-walnut", 1, null, { role: "system", content: "system" });
    insertNode("sudden-walnut", 2, 1, {
      role: "user",
      content: "prompt",
      metadata: { is_user_input: true },
    });
    insertNode("sudden-walnut", 3, 2, {
      role: "assistant",
      content: "answer",
      metadata: { finish_reason: "stop" },
    });
    insertNode("sudden-walnut", 10, 2, {
      role: "assistant",
      content: "abandoned",
    });
    const chain = readMainChain("sudden-walnut", undefined, db);
    expect(chain?.map((m) => [m.nodeId, m.content])).toEqual([
      [1, "system"],
      [2, "prompt"],
      [3, "answer"],
    ]);
  });
});

function msg(over: Partial<DevinMessage>): DevinMessage {
  return {
    nodeId: 1,
    parentNodeId: null,
    createdAt: 100_000,
    role: "system",
    content: "",
    thinking: null,
    toolCalls: [],
    toolCallId: null,
    metadata: {},
    messageId: null,
    ...over,
  };
}

describe("deriveDevinState", () => {
  it("maps user, tool, stop, and system-head chains", () => {
    expect(
      deriveDevinState([
        msg({ role: "user", metadata: { is_user_input: true } }),
      ]),
    ).toBe("thinking");
    expect(deriveDevinState([msg({ role: "tool" })])).toBe("thinking");
    expect(
      deriveDevinState([
        msg({ role: "assistant", metadata: { finish_reason: "stop" } }),
      ]),
    ).toBe("waiting");
    expect(
      deriveDevinState([
        msg({ role: "user", metadata: { is_user_input: true } }),
        msg({ role: "system", content: "[Response interrupted by user]" }),
      ]),
    ).toBe("thinking");
  });

  it("distinguishes open tool calls, question calls, and answered calls", () => {
    const call = {
      id: "exec:0#x",
      name: "exec",
      arguments: { command: "sleep 1" },
    };
    expect(
      deriveDevinState([
        msg({
          role: "assistant",
          toolCalls: [call],
          metadata: { finish_reason: "tool_calls" },
        }),
      ]),
    ).toBe("tool_use");
    expect(
      deriveDevinState([
        msg({
          role: "assistant",
          toolCalls: [{ ...call, name: "ask_user_question" }],
        }),
      ]),
    ).toBe("awaiting_user");
    expect(
      deriveDevinState([
        msg({ role: "assistant", toolCalls: [call] }),
        msg({ role: "tool", toolCallId: call.id }),
      ]),
    ).toBe("thinking");
  });
});

describe("readDevinInfo", () => {
  it("derives waiting state, title, model, context tokens, and startedAt", () => {
    insertSession("sudden-walnut", 2, { title: "Run a delay command" });
    insertNode("sudden-walnut", 1, null, {
      role: "user",
      content: "hi",
      metadata: { is_user_input: true },
    });
    insertNode("sudden-walnut", 2, 1, {
      role: "assistant",
      content: "done",
      metadata: {
        finish_reason: "stop",
        generation_model: "swe-2-1-low",
        metrics: { context_input_tokens: 13_000 },
      },
    });
    const info = readDevinInfo(
      {
        id: "sudden-walnut",
        storeDir: dir,
        dbPath,
        directory: "/repo",
        title: null,
        startedAt: null,
      },
      undefined,
      db,
    );
    expect(info).toEqual({
      kind: "devin",
      state: "waiting",
      sessionId: "sudden-walnut",
      model: "swe-2-1-low",
      summary: "Run a delay command",
      taskProgress: null,
      contextTokens: 13_000,
      startedAt: 100_000,
    });
  });

  it("uses context_input_tokens as the running context count", () => {
    const facts = latestAssistantFacts([
      msg({
        role: "assistant",
        metadata: {
          generation_model: "m",
          metrics: { context_input_tokens: 42 },
        },
      }),
    ]);
    expect(facts).toEqual({ model: "m", contextTokens: 42 });
  });
});

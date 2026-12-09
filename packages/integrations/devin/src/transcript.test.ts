import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dedupeChainMessages,
  loadDevinTranscript,
  normalizeDevinToolInput,
} from "./transcript.ts";
import type { DevinMessage } from "./core.ts";
import { rememberDevinSessionStore } from "./store-map.ts";

let dir: string;
let db: DatabaseSync;
let oldEnv: string | undefined;

function insertNode(
  nodeId: number,
  parent: number | null,
  raw: Record<string, unknown>,
) {
  db.prepare(
    "INSERT INTO message_nodes(session_id,node_id,parent_node_id,chat_message,created_at,metadata) VALUES ('sudden-walnut',?,?,?,?,NULL)",
  ).run(
    nodeId,
    parent,
    JSON.stringify({
      message_id: `m${nodeId}`,
      content: "",
      metadata: {},
      ...raw,
    }),
    100 + nodeId,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "devin-transcript-"));
  oldEnv = process.env.KOLU_DEVIN_CLI_DIR;
  process.env.KOLU_DEVIN_CLI_DIR = dir;
  db = new DatabaseSync(join(dir, "sessions.db"));
  db.exec(`
    CREATE TABLE sessions(id TEXT PRIMARY KEY, working_directory TEXT, model TEXT, title TEXT, main_chain_id INTEGER, hidden INTEGER);
    CREATE TABLE message_nodes(row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT, created_at INTEGER, metadata TEXT);
    CREATE TABLE tool_call_state(session_id TEXT, tool_call_id TEXT, tool_call_json TEXT, tool_call_update_json TEXT, source_node_ids TEXT);
    INSERT INTO sessions VALUES ('sudden-walnut','/repo','swe-2-1-low','Run a delay command',NULL,0);
  `);
});

afterEach(() => {
  db.close();
  if (oldEnv === undefined) delete process.env.KOLU_DEVIN_CLI_DIR;
  else process.env.KOLU_DEVIN_CLI_DIR = oldEnv;
  rmSync(dir, { recursive: true, force: true });
});

describe("normalizeDevinToolInput", () => {
  it("maps common Devin tools onto typed IR inputs", () => {
    expect(normalizeDevinToolInput("exec", { command: "sleep 1" })).toEqual({
      kind: "bash",
      command: "sleep 1",
    });
    expect(normalizeDevinToolInput("read", { file_path: "/x" })).toEqual({
      kind: "read",
      filePath: "/x",
    });
    expect(
      normalizeDevinToolInput("edit", {
        file_path: "/x",
        old_string: "a",
        new_string: "b",
      }),
    ).toEqual({
      kind: "edit",
      filePath: "/x",
      edits: [{ oldText: "a", newText: "b" }],
    });
    expect(
      normalizeDevinToolInput("ask_user_question", {
        questions: [{ question: "Pick?" }],
      }),
    ).toEqual({
      kind: "ask",
      question: "Pick?",
    });
  });
});

describe("loadDevinTranscript", () => {
  it("linearizes the main chain into user, assistant, tool call, and tool result events", () => {
    db.prepare(
      "UPDATE sessions SET main_chain_id = 4 WHERE id = 'sudden-walnut'",
    ).run();
    insertNode(1, null, { role: "system", content: "system" });
    insertNode(2, 1, {
      role: "user",
      content: "run sleep",
      metadata: { is_user_input: true },
    });
    insertNode(3, 2, {
      role: "assistant",
      content: "running it",
      thinking: "thinking",
      tool_calls: [
        {
          id: "exec:0#x",
          name: "exec",
          arguments: { command: "sleep 1" },
          index: 0,
          kind: "function",
        },
      ],
      metadata: {
        finish_reason: "tool_calls",
        generation_model: "swe-2-1-low",
      },
    });
    insertNode(4, 3, {
      role: "tool",
      content: "done",
      tool_call_id: "exec:0#x",
    });
    db.prepare(
      "INSERT INTO tool_call_state VALUES ('sudden-walnut','exec:0#x','{}',?,NULL)",
    ).run(JSON.stringify({ status: "completed" }));
    const transcript = loadDevinTranscript({
      sessionId: "sudden-walnut",
      title: null,
      repoName: "repo",
      cwd: null,
      model: null,
      contextTokens: 13_000,
      pr: null,
    });
    expect(transcript?.agentName).toBe("Devin");
    expect(transcript?.events.map((event) => event.kind)).toEqual([
      "user",
      "reasoning",
      "assistant",
      "tool_call",
      "tool_result",
    ]);
    expect(transcript?.events[1]).toMatchObject({ text: "thinking" });
    expect(transcript?.events[3]).toMatchObject({
      toolName: "exec",
      inputs: { kind: "bash", command: "sleep 1" },
    });
    expect(transcript?.events[4]).toMatchObject({
      output: "done",
      isError: false,
    });
  });

  it("uses the store remembered at live resolution when the fixture override is absent", () => {
    db.prepare(
      "UPDATE sessions SET main_chain_id = 2 WHERE id = 'sudden-walnut'",
    ).run();
    insertNode(1, null, {
      role: "user",
      content: "redirected",
      metadata: { is_user_input: true },
    });
    insertNode(2, 1, {
      role: "assistant",
      content: "found",
      metadata: { finish_reason: "stop" },
    });
    delete process.env.KOLU_DEVIN_CLI_DIR;
    rememberDevinSessionStore("/repo", "sudden-walnut", dir);
    const transcript = loadDevinTranscript({
      sessionId: "sudden-walnut",
      title: null,
      repoName: null,
      cwd: "/repo",
      model: null,
      contextTokens: null,
      pr: null,
    });
    expect(transcript?.events.map((event) => event.kind)).toEqual([
      "user",
      "assistant",
    ]);
  });
});

describe("dedupeChainMessages", () => {
  function msg(
    nodeId: number,
    messageId: string | null,
    content = "",
  ): DevinMessage {
    return {
      nodeId,
      parentNodeId: nodeId - 1,
      createdAt: nodeId,
      role: "assistant",
      content,
      thinking: null,
      toolCalls: [],
      toolCallId: null,
      metadata: {},
      messageId,
    };
  }
  it("keeps the later of adjacent streamed copies", () => {
    expect(
      dedupeChainMessages([msg(1, "m", "partial"), msg(2, "m", "full")]).map(
        (m) => m.content,
      ),
    ).toEqual(["full"]);
  });
});

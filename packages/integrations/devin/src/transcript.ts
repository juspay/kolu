/** Devin transcript loader — SQLite main chain → vendor-neutral IR. */

import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "kolu-shared";
import { withDb as sharedWithDb } from "kolu-shared/sqlite";
import type {
  Fetcher,
  ToolInput,
  Transcript,
  TranscriptEvent,
} from "kolu-transcript-core";
import { devinDbPath, devinStoreDir } from "./config.ts";
import { type DevinMessage, openDb, readMainChain } from "./core.ts";
import { devinVocab } from "./schemas.ts";
import { recalledDevinSessionStore } from "./store-map.ts";

function obj(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null
    ? (raw as Record<string, unknown>)
    : {};
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

export function normalizeDevinToolInput(
  toolName: string,
  raw: unknown,
): ToolInput {
  const o = obj(raw);
  switch (toolName) {
    case "exec":
      return { kind: "bash", command: str(o.command) };
    case "read":
      return { kind: "read", filePath: str(o.file_path) || str(o.filePath) };
    case "edit":
      return {
        kind: "edit",
        filePath: str(o.file_path) || str(o.filePath),
        edits: [{ oldText: str(o.old_string), newText: str(o.new_string) }],
      };
    case "write":
      return {
        kind: "write",
        filePath: str(o.file_path) || str(o.filePath),
        content: str(o.content),
      };
    case "grep":
      return {
        kind: "grep",
        pattern: str(o.pattern),
        path: typeof o.path === "string" ? o.path : null,
      };
    case "find_file_by_name":
      return {
        kind: "glob",
        pattern: str(o.pattern),
        path: typeof o.path === "string" ? o.path : null,
      };
    case "webfetch":
      return { kind: "fetch", url: str(o.url) };
    case "web_search":
      return { kind: "web_search", query: str(o.query) };
    case "skill":
      return {
        kind: "skill",
        name: str(o.skill) || str(o.command) || str(o.name),
        args: typeof o.args === "string" ? o.args : null,
      };
    case "todo_write":
      return {
        kind: "task",
        op: "write",
        summary: Array.isArray(o.todos) ? `${o.todos.length} todos` : null,
      };
    case "ask_user_question": {
      const questions = Array.isArray(o.questions) ? o.questions : [];
      const first = questions[0];
      return {
        kind: "ask",
        question:
          str(obj(first).question) || str(obj(first).header) || str(o.question),
      };
    }
    case "run_subagent":
    case "sidekick": {
      const title = str(o.title) || str(o.task).slice(0, 80) || "Subtask";
      return { kind: "unknown", toolName, raw: { ...o, title } };
    }
    default:
      return { kind: "unknown", toolName, raw };
  }
}

/** Devin writes streamed assistant rows more than once under one message id;
 *  keep the later copy when duplicates are adjacent on the chain. */
export function dedupeChainMessages(
  chain: readonly DevinMessage[],
): DevinMessage[] {
  return chain.filter((message, index) => {
    const next = chain[index + 1];
    return !(
      message.messageId &&
      next?.messageId === message.messageId &&
      next.role === message.role
    );
  });
}

function toolStatuses(
  db: DatabaseSync,
  sessionId: string,
): Map<string, string> {
  const out = new Map<string, string>();
  const rows = db
    .prepare(
      "SELECT tool_call_id, tool_call_update_json FROM tool_call_state WHERE session_id = ?",
    )
    .all(sessionId) as Array<{
    tool_call_id: string;
    tool_call_update_json: string | null;
  }>;
  for (const row of rows) {
    try {
      const update = JSON.parse(row.tool_call_update_json ?? "{}") as {
        status?: unknown;
      };
      if (typeof update.status === "string")
        out.set(row.tool_call_id, update.status);
    } catch {
      // A malformed tool row must not erase the whole transcript.
    }
  }
  return out;
}

function eventsFromChain(
  chain: readonly DevinMessage[],
  statuses: ReadonlyMap<string, string>,
): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  let lastUserText: string | null = null;
  for (const message of dedupeChainMessages(chain)) {
    const ts = message.createdAt;
    if (message.role === "user") {
      if (
        (message.metadata.is_user_input === true ||
          message.metadata.is_user_input === 1) &&
        message.content.trim() !== ""
      ) {
        lastUserText = message.content;
        events.push({ kind: "user", text: message.content, ts });
      }
      continue;
    }
    if (message.role === "assistant") {
      const model =
        typeof message.metadata.generation_model === "string"
          ? message.metadata.generation_model
          : null;
      if (message.thinking && message.thinking.trim() !== "") {
        events.push({ kind: "reasoning", text: message.thinking, ts });
      }
      if (message.content.trim() !== "") {
        events.push({ kind: "assistant", text: message.content, model, ts });
      }
      for (const call of message.toolCalls) {
        events.push({
          kind: "tool_call",
          id: call.id,
          toolName: call.name,
          inputs: normalizeDevinToolInput(call.name, call.arguments),
          ts,
        });
      }
      continue;
    }
    if (message.role === "tool" && message.toolCallId) {
      const status = statuses.get(message.toolCallId);
      events.push({
        kind: "tool_result",
        id: message.toolCallId,
        output: message.content,
        isError: status === "failed" || status === "error",
        ts,
      });
    }
  }
  void lastUserText;
  return events;
}

function withDb<T>(
  dbPath: string,
  fn: (db: DatabaseSync) => T,
  errorMsg: string,
  errorCtx: Record<string, unknown>,
  log?: Logger,
): T | null {
  return sharedWithDb<DatabaseSync, T>(
    (l) => openDb(dbPath, l),
    fn,
    errorMsg,
    errorCtx,
    log,
  );
}

export const loadDevinTranscript: Fetcher = (input, log) => {
  const storeDir =
    process.env.KOLU_DEVIN_CLI_DIR ??
    recalledDevinSessionStore(input.cwd, input.sessionId) ??
    devinStoreDir(process.env as Record<string, string | undefined>);
  const dbPath = devinDbPath(storeDir);
  return withDb(
    dbPath,
    (db) => {
      const session = db
        .prepare(
          `SELECT model, title, working_directory FROM sessions
           WHERE id = ? AND hidden = 0`,
        )
        .get(input.sessionId) as
        | {
            model: string | null;
            title: string | null;
            working_directory: string | null;
          }
        | undefined;
      if (!session) return null;
      const chain = readMainChain(input.sessionId, log, db);
      if (!chain || chain.length === 0) return null;
      return {
        agentName: devinVocab.displayName,
        sessionId: input.sessionId,
        title: session.title ?? input.title,
        repoName: input.repoName,
        cwd: session.working_directory ?? input.cwd,
        model: session.model ?? input.model,
        contextTokens: input.contextTokens,
        pr: input.pr,
        exportedAt: Date.now(),
        events: eventsFromChain(chain, toolStatuses(db, input.sessionId)),
      } satisfies Transcript;
    },
    "devin transcript query failed",
    { sessionId: input.sessionId, dbPath },
    log,
  );
};

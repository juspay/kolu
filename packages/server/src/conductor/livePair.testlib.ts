/**
 * THE RIG THE LIVE CASES SHARE — the adapter `KOLU_ACP_AGENT` names, driving
 * the `claude` its own wrapper bakes in, against a FAKE of the Messages API on
 * loopback that a case scripts by the words of each request.
 *
 * NO REAL MODEL, NO CREDENTIAL, NO REAL HOME: every pair is opened in a
 * scratch `$HOME` with its `CLAUDE_CONFIG_DIR` under it, the API key is a
 * string the fake never checks, and the variables that could send a request
 * somewhere real are removed (`compaction.live.test.ts`'s list, kept whole).
 *
 * Every raw CLI message the adapter forwards is recorded with its time
 * (`emitRawSDKMessages: true`), beside the fake's own log of what it was
 * asked, each turn's end and each step a case takes — the timeline a case
 * prints after it runs, pass or fail, because the measurement IS the timeline.
 *
 * Used by the live files that came with adapter 0.117.1
 * (`mcpServers.live.test.ts`, `background.live.test.ts`,
 * `stopAndClear.live.test.ts`); `ownTurn.live.test.ts` and
 * `compaction.live.test.ts` keep their own fakes, which hold replies in ways
 * these cases do not need, and `steerAfterQueue.live.test.ts` drives the
 * client one layer below the harness this rig opens, borrowing only
 * {@link until}, {@link ELSEWHERE} and {@link textOf} from here.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { allowFlavoured, type Leg, type NotHere } from "@kolu/acp/engine";
import {
  type Harness,
  type HarnessChange,
  type StdioServer,
  startHarness,
  type ToolFrame,
  type TurnEnded,
} from "@kolu/acp-harness";
import {
  CONDUCTOR_SEAT,
  conductorCompactingAt,
  conductorConfigDir,
} from "kolu-agents/acp";
import type { ConductorRow } from "kolu-common/conductor";

/** Whether the live pair is asked for and baked (`KOLU_ACP_LIVE=1`). */
export const LIVE =
  process.env.KOLU_ACP_LIVE === "1" && process.env.KOLU_ACP_AGENT;

const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** Anything that could send a request somewhere real. */
export const ELSEWHERE: ReadonlyArray<string> = [
  "AI_PROFILE",
  "AGENT_DISTRO_PLUGINS",
  "LITELLM_BASE_URL",
  "LITELLM_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/** One thing that happened, and when, in ms since the case began. */
export interface Frame {
  readonly t: number;
  readonly kind: "raw" | "api" | "turn" | "row" | "test";
  readonly what: string;
}

/** The case's timeline: what is recorded, and the one printed afterwards. */
export class Timeline {
  frames: Frame[] = [];
  private began = Date.now();

  restart(): void {
    this.frames = [];
    this.began = Date.now();
  }

  record = (kind: Frame["kind"], what: string): void => {
    this.frames.push({ t: Date.now() - this.began, kind, what });
  };

  /** The index of the first frame from `from` on that passes `check`. */
  at(check: (frame: Frame) => boolean, from = 0): number {
    const found = this.frames.slice(from).findIndex(check);
    return found === -1 ? -1 : found + from;
  }

  printed(name: string): string {
    return `\n── ${name}\n${this.frames
      .map(
        (one) =>
          `${String(one.t).padStart(6)}ms ${one.kind.padEnd(5)} ${one.what}`,
      )
      .join("\n")}`;
  }
}

/** The text of a message's content, with tool results marked so a script
 *  can tell a tool's answer from a person's words. */
export const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type?: string; text?: string; content?: unknown }) =>
            typeof block?.text === "string"
              ? block.text
              : block?.type === "tool_result"
                ? `[tool_result ${textOf(block.content)}]`
                : `[${block?.type}]`,
          )
          .join("\n")
      : "";

/** What one request to the fake asked, in the words a script reads. */
export interface Asked {
  /** Every message's text, oldest first. */
  readonly messages: ReadonlyArray<string>;
  /** The names of the tools the request offered: none is one of the CLI's
   *  own asides (a title, a summary), never a turn. */
  readonly tools: ReadonlyArray<string>;
}

/** One tool call the fake makes. */
export interface Call {
  readonly name: string;
  readonly input: Record<string, unknown>;
}

/** What the fake answers: words, one tool call, or several in one reply. */
export type Reply =
  | { readonly kind: "text"; readonly text: string }
  | ({ readonly kind: "tool" } & Call)
  | { readonly kind: "tools"; readonly calls: ReadonlyArray<Call> };

/** A script's answer to one request: the reply, and a label for the log. */
export interface Answer {
  readonly label: string;
  readonly reply: Reply;
}

/** A fake Messages API on loopback, answering each request by `script`. */
export const fakeMessagesApi = (
  script: (asked: Asked) => Answer,
  record: (kind: "api", what: string) => void,
) => {
  let calls = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (req.url?.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1_000 }));
        return;
      }
      if (!req.url?.includes("/v1/messages")) {
        res.writeHead(404);
        res.end("{}");
        return;
      }
      const body = (raw === "" ? {} : JSON.parse(raw)) as {
        readonly messages?: ReadonlyArray<{ readonly content?: unknown }>;
        readonly tools?: ReadonlyArray<unknown>;
        readonly stream?: boolean;
        readonly model?: string;
      };
      calls += 1;
      const messages = (body.messages ?? []).map((one) => textOf(one.content));
      const tools = (body.tools ?? []).map(
        (one) => (one as { readonly name?: string }).name ?? "",
      );
      const { label, reply } =
        tools.length === 0
          ? { label: "aside", reply: { kind: "text", text: "noted" } as Reply }
          : script({ messages, tools });
      record(
        "api",
        `#${calls} ${label} · ${JSON.stringify((messages.at(-1) ?? "").slice(0, 100))}`,
      );
      const message = {
        id: `msg_${calls}`,
        type: "message",
        role: "assistant",
        model: body.model ?? "fake",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1_000,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      };
      const asked =
        reply.kind === "tools"
          ? reply.calls
          : reply.kind === "tool"
            ? [reply]
            : [];
      const stop = asked.length > 0 ? "tool_use" : "end_turn";
      const blocks =
        reply.kind === "text"
          ? [{ type: "text" as const, text: reply.text }]
          : asked.map((call, index) => ({
              type: "tool_use" as const,
              id: `toolu_${calls}_${index}`,
              name: call.name,
              input: call.input,
            }));
      if (body.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ ...message, content: blocks, stop_reason: stop }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const event = (type: string, data: object): void => {
        res.write(
          `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
        );
      };
      event("message_start", { message });
      blocks.forEach((block, index) => {
        event("content_block_start", {
          index,
          content_block:
            block.type === "tool_use"
              ? { ...block, input: {} }
              : { type: "text", text: "" },
        });
        event("content_block_delta", {
          index,
          delta:
            block.type === "tool_use"
              ? {
                  type: "input_json_delta",
                  partial_json: JSON.stringify(block.input),
                }
              : { type: "text_delta", text: block.text },
        });
        event("content_block_stop", { index });
      });
      event("message_delta", {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 1 },
      });
      event("message_stop", {});
      res.end();
    });
  });
  return {
    /** Listen on loopback; answers the base URL the CLI is pointed at. */
    listen: async (): Promise<string> => {
      const listening = Promise.withResolvers<void>();
      server.listen(0, "127.0.0.1", listening.resolve);
      await listening.promise;
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: async (): Promise<void> => {
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    },
  };
};

/** The raw message, in the few words a timeline reads off it. */
const describeRaw = (params: unknown): string => {
  const message = (params as { message?: Record<string, unknown> } | null)
    ?.message;
  if (message === undefined) return "?";
  const origin = (message["origin"] as { kind?: string } | undefined)?.kind;
  const patch = message["patch"] as { status?: unknown } | undefined;
  const content = (message["message"] as { content?: unknown } | undefined)
    ?.content;
  const results = Array.isArray(content)
    ? content.flatMap((block: { type?: string; tool_use_id?: string }) =>
        block?.type === "tool_result" ? [block.tool_use_id] : [],
      )
    : [];
  return [
    message["type"],
    message["subtype"],
    message["state"],
    message["status"],
    typeof patch?.status === "string" ? `patch=${patch.status}` : undefined,
    typeof message["task_id"] === "string"
      ? `task=${message["task_id"]}`
      : undefined,
    typeof message["tool_use_id"] === "string"
      ? `call=${message["tool_use_id"]}`
      : undefined,
    results.length > 0 ? `results=[${results.join(",")}]` : undefined,
    origin === undefined ? undefined : `origin=${origin}`,
    message["type"] === "result" ? `stop=${message["stop_reason"]}` : undefined,
  ]
    .filter((one) => typeof one === "string")
    .join(" ");
};

/** Wait for `check` on a deadline, so a hang fails naming what it waited
 *  for rather than holding the suite. */
export const until = async (
  what: string,
  check: () => boolean,
  ms: number,
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
};

/** A tool row as the Conductor holds it, reduced to what a case reads. */
export type ToolRow = Extract<ConductorRow, { kind: "tool" }>;

/** One opened pair: the harness, what each turn ended as, the tool rows and
 *  frames as they stand, and how a case speaks to it. */
export interface Opened {
  readonly harness: Harness<ConductorRow>;
  readonly ended: Map<string, TurnEnded>;
  /** The newest version of each tool row, by row id. */
  readonly tools: Map<string, ToolRow>;
  /** Every tool frame the harness handed the product, in order. */
  readonly toolFrames: ToolFrame[];
  readonly home: string;
  send(text: string, steer?: boolean): Promise<string>;
}

/**
 * The live rig: a fake on loopback and the pairs a case opens against it,
 * each torn down by {@link stopAll}.
 */
export const liveRig = (script: (asked: Asked) => Answer) => {
  const timeline = new Timeline();
  const api = fakeMessagesApi(script, timeline.record);
  let base = "";
  const open: Array<{ harness: Harness<ConductorRow>; home: string }> = [];

  /** Open a pair in a fresh scratch home, seated the way kolu seats the
   *  Conductor, with `mcpServers` handed over. */
  const pair = async (
    mcpServers: ReadonlyArray<StdioServer> = [],
    leg: Leg = conductorCompactingAt(200_000).leg,
  ): Promise<Opened> => {
    const home = await mkdtemp(path.join(tmpdir(), "kolu-live-pair-"));
    const seating = CONDUCTOR_SEAT.at({
      env: process.env,
      cwd: home,
      found: () => null,
    });
    if ("why" in seating) throw new Error(seating.why);
    const seated = seating as Exclude<typeof seating, NotHere>;
    const configDir = conductorConfigDir({}, home);
    const ended = new Map<string, TurnEnded>();
    const tools = new Map<string, ToolRow>();
    const toolFrames: ToolFrame[] = [];
    const raw = leg.rawMessages;
    if (raw === null) throw new Error("the engine's leg forwards no messages");
    const claudeCode = raw.openMeta["claudeCode"] as Record<string, unknown>;
    const harness = await startHarness<ConductorRow>({
      agent: CONDUCTOR_SEAT.id,
      leg: {
        ...leg,
        allowedWithoutAsking: (_tool, _given, options) =>
          allowFlavoured(options),
        rawMessages: {
          ...raw,
          openMeta: { claudeCode: { ...claudeCode, emitRawSDKMessages: true } },
          modelIn: (params) => {
            timeline.record("raw", describeRaw(params));
            return raw.modelIn(params);
          },
        },
      },
      adapter: {
        ...seated,
        unset: [...(seated.unset ?? []), ...ELSEWHERE],
        env: {
          ...seated.env,
          HOME: home,
          CLAUDE_CONFIG_DIR: configDir,
          ANTHROPIC_BASE_URL: base,
          ANTHROPIC_API_KEY: "sk-ant-fake-not-a-key",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
      },
      cwd: home,
      configDir,
      mcpServers,
      teaching: "# [kolu] live test",
      taught: false,
      log: silent,
      opens: { kind: "fresh" },
      readCall: (frame) => {
        toolFrames.push(frame);
        return undefined;
      },
      whenNewSession: "divide",
      numbering: "continues",
      whenLoadRefused: "report",
      whenReplayed: "drop",
      onChange: (change: HarnessChange<ConductorRow>) => {
        if (change.kind === "state") return;
        if (change.kind === "rows") {
          for (const row of change.upserts) {
            if (row.kind !== "tool") continue;
            const was = tools.get(row.id);
            const now = { ...was, ...row } as ToolRow;
            tools.set(row.id, now);
            if (was?.status !== now.status)
              timeline.record("row", `${row.id} ${now.status}`);
          }
          return;
        }
        ended.set(change.row, change);
        timeline.record("turn", `${change.row} ${change.outcome}`);
      },
    });
    open.push({ harness, home });
    return {
      harness,
      ended,
      tools,
      toolFrames,
      home,
      send: async (text, steer = false) => {
        const { rowId } = await harness.prompt(
          { text, body: text, extra: { attachments: [] }, files: [] },
          steer,
        );
        timeline.record(
          "test",
          `sent ${text.split(" ")[0]}${steer ? " (steer)" : ""} as ${rowId}`,
        );
        return rowId;
      },
    };
  };

  return {
    timeline,
    pair,
    start: async (): Promise<void> => {
      base = await api.listen();
    },
    stopAll: async (): Promise<void> => {
      const all = open.splice(0, open.length);
      await Promise.all(all.map((one) => one.harness.stop("stopped by app")));
      await Promise.all(
        all.map((one) => rm(one.home, { recursive: true, force: true })),
      );
    },
    close: () => api.close(),
  };
};

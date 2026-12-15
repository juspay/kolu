/**
 * THE REAL PAIR, STEERED AFTER A QUEUED TURN — the adapter `KOLU_ACP_AGENT`
 * names, driving the `claude` its own wrapper bakes in, against a FAKE of the
 * Messages API on loopback.
 *
 * The question it answers, at each pin: does a `_session/steering` into a turn
 * of a session that has once held a QUEUED prompt leave that turn's
 * `session/prompt` unanswered for good
 * ([claude-agent-acp#1039](https://github.com/agentclientprotocol/claude-agent-acp/issues/1039))?
 * It is the measurement that lets kolu offer the steer after a queued prompt
 * with no guard: run its `all` set at every pin bump, and a hang means the
 * bump does not ship without one. The record of every version measured is
 * `../../../acp-claude/adapter/patches/README.md` ("Steering history
 * measurements").
 *
 * ONE LAYER BELOW THE HARNESS. This file drives `@kolu/acp-client`'s `make`
 * directly with the Conductor's own seat and leg — the steer is the client's
 * `agent.steer`, the leg's `_session/steering` with
 * `idleBehavior: "promptRequired"`, which is exactly what kolu sends — so the
 * steer goes out after a queued history whatever the harness would offer.
 *
 * The cases, each in a fresh adapter process and a fresh scratch `$HOME`:
 *
 *   - `after-queue/mid-stream` — issue #1039's sequence: prompt A streams
 *     slowly, prompt B is sent while A runs (the adapter queues it), both end;
 *     prompt C streams slowly and is steered three seconds in;
 *   - `after-queue/before-output` — the same, but C's reply is held with no
 *     bytes at all and the steer lands half a second in;
 *   - `fresh` — C steered in a session that never queued (the control);
 *   - `after-background-task` — A arms a two-second background shell command
 *     and ends; the command finishes and the agent's own turn on its notice
 *     ends; then C is steered;
 *   - `background-task-still-armed` — A arms a sixty-second background shell
 *     command and ends; C is steered while it is still running;
 *   - `after-queue/at-tool-boundary` and `fresh/at-tool-boundary` — C's first
 *     reply is a FOREGROUND command that takes four seconds, and the steer is
 *     sent while it runs, after a queued history and in a fresh session. From
 *     adapter 0.117.0 a steer is taken in at the turn's next tool boundary
 *     rather than by aborting the generation, so here the command must return
 *     its own output and the request carrying its result must carry the
 *     steered words too. On an adapter before 0.117.0 a steer aborts, and this
 *     case measures something else there; it is in the `all` set only;
 *   - `queued-now/mid-stream` and `queued-now/at-tool-boundary` — the steer
 *     is sent while a prompt is STILL QUEUED: A streams slowly (or runs its
 *     foreground command), B is sent and the adapter queues it, and the steer
 *     is sent before A ends. A and B must each be answered once, and the
 *     steered words must reach the model once. Where they land, as measured at
 *     0.117.1: Claude Code queues the steer behind B, and the two reach the
 *     model in ONE request, after A is answered — at A's end for a turn
 *     streaming text, or folded with A's tool result for a turn at a tool
 *     step (B's prompt then answers that turn). The steer joins the queued
 *     message; it does not overtake it.
 *
 * A try SETTLES when every prompt it steers past answers within ninety
 * seconds of the steer (C's, or A's and B's). One that does not is HUNG: the
 * case sends `session/cancel`, records what each answers then, and fails. Every case prints its whole timeline — the
 * raw CLI messages (`emitRawSDKMessages: true`), the fake's requests, and the
 * turn endings — and the run ends with one verdict line per try.
 *
 * NO REAL MODEL, NO CREDENTIAL, NO REAL HOME — the scratch environment and the
 * variables removed are `compaction.live.test.ts`'s. Opt-in:
 *
 *   KOLU_ACP_LIVE=1 nix develop -c pnpm --filter kolu-server exec \
 *     vitest run src/conductor/steerAfterQueue.live.test.ts --silent=false
 *
 * `STEER_TRIES` picks the set: `all` (the default — every case above, 28
 * tries), `queued` (the two after-queue cases and the fresh control, 6 tries,
 * for measuring another adapter: point `KOLU_ACP_AGENT` at it), `queued-now`
 * (the two queued-now cases three times each, with one fresh control of each
 * shape, 8 tries).
 */

import { mkdtemp, rm } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { allowFlavoured, type Leg, type NotHere } from "@kolu/acp/engine";
import { type Agent, make } from "@kolu/acp-client";
import {
  CONDUCTOR_SEAT,
  conductorCompactingAt,
  conductorConfigDir,
} from "kolu-agents/acp";

import { ELSEWHERE, textOf, until } from "./livePair.testlib.ts";

const LIVE = process.env.KOLU_ACP_LIVE === "1" && process.env.KOLU_ACP_AGENT;
/** How long C gets after the steer before the try is called hung. A turn
 *  against the fake ends in well under a second. */
const SETTLE_WINDOW = 90_000;
/** How long a hung C gets after the cancel — the adapter's force-cancel grace
 *  is thirty seconds. */
const CANCEL_WINDOW = 45_000;
const DEADLINE = 300_000;

/** One thing that happened, and when, in ms since the case began. */
interface Frame {
  readonly t: number;
  readonly kind: "raw" | "api" | "turn" | "event" | "test";
  readonly what: string;
}
let frames: Frame[] = [];
let began = 0;
const record = (kind: Frame["kind"], what: string): void => {
  frames.push({ t: Date.now() - began, kind, what });
};

/** The marks the script's requests carry; the CLI adds context messages of
 *  its own around a prompt, so a request is read by the newest one. */
const MARKS =
  /FIRST-CANARY|QUEUED-CANARY|STEERED-CANARY|BOUNDARY-CANARY|PINEAPPLE-CANARY|START-CANARY|\[tool_result|task-notification/;

/** The words a case follows into the model, by the request that brings them
 *  (see `brings` on the fake's log lines). */
const CARRIED = [
  "STEERED-CANARY",
  "BOUNDARY-CANARY",
  "QUEUED-CANARY",
  "PINEAPPLE-CANARY",
  "FG-DONE",
] as const;

/** How the turn about to be steered is answered: streamed slowly from the
 *  start (the steer lands mid-generation), or held with no bytes at all (the
 *  steer lands before any output). */
let steeredMode: "stream" | "hold" = "stream";

type Reply =
  | {
      readonly kind: "text";
      readonly text: string;
      /** Streamed as this many deltas, `every` ms apart. */
      readonly chunks?: number;
      readonly every?: number;
      /** Held this long before the first byte. */
      readonly wait?: number;
    }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly input: Record<string, unknown>;
    };

/** Answer one request as the Messages API would, streamed or not — and stop
 *  writing the moment the CLI hangs up, which is what a steer does to the
 *  request in flight. */
const answer = async (
  res: ServerResponse,
  body: { readonly stream?: boolean; readonly model?: string },
  id: number,
  reply: Reply,
): Promise<void> => {
  let closed = false;
  res.on("close", () => {
    closed = true;
  });
  const message = {
    id: `msg_${id}`,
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
  const stop = reply.kind === "tool" ? "tool_use" : "end_turn";
  if (reply.kind === "text" && reply.wait !== undefined) {
    await sleep(reply.wait);
    if (closed) {
      record("api", `#${id} hung up by the CLI before any output`);
      return;
    }
  }
  if (body.stream !== true) {
    const block =
      reply.kind === "tool"
        ? {
            type: "tool_use",
            id: `toolu_${id}`,
            name: reply.name,
            input: reply.input,
          }
        : { type: "text", text: reply.text };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ ...message, content: [block], stop_reason: stop }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const event = (type: string, data: object): void => {
    if (!closed) {
      res.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      );
    }
  };
  event("message_start", { message });
  if (reply.kind === "tool") {
    event("content_block_start", {
      index: 0,
      content_block: {
        type: "tool_use",
        id: `toolu_${id}`,
        name: reply.name,
        input: {},
      },
    });
    event("content_block_delta", {
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify(reply.input),
      },
    });
  } else {
    event("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    const chunks = reply.chunks ?? 1;
    for (let i = 0; i < chunks; i++) {
      if (closed) {
        record(
          "api",
          `#${id} stream aborted by the CLI after ${i}/${chunks} chunks`,
        );
        return;
      }
      event("content_block_delta", {
        index: 0,
        delta: {
          type: "text_delta",
          text: chunks === 1 ? reply.text : `${reply.text} ${i} `,
        },
      });
      if (reply.every !== undefined) await sleep(reply.every);
    }
  }
  event("content_block_stop", { index: 0 });
  event("message_delta", {
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  event("message_stop", {});
  if (!closed) res.end();
};

/** What the fake answers, by the newest mark in the request. */
const fakeApi = (): Server => {
  let calls = 0;
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", async () => {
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
        readonly messages?: ReadonlyArray<{
          readonly role?: string;
          readonly content?: unknown;
        }>;
        readonly tools?: ReadonlyArray<unknown>;
        readonly stream?: boolean;
        readonly model?: string;
      };
      const messages = (body.messages ?? []).map((one) => textOf(one.content));
      const last = messages.findLast((one) => MARKS.test(one)) ?? "";
      // WHAT THIS REQUEST BRINGS THE MODEL: the user messages after its last
      // assistant message, read for the words a case follows.
      const all = body.messages ?? [];
      const lastAssistant = all.findLastIndex(
        (one) => one.role === "assistant",
      );
      const brought = all
        .slice(lastAssistant + 1)
        .map((one) => textOf(one.content))
        .join("\n");
      const carries = CARRIED.filter((mark) => brought.includes(mark));
      calls += 1;
      const id = calls;
      let label = "other";
      let reply: Reply = { kind: "text", text: "noted" };
      if ((body.tools ?? []).length === 0) {
        label = "aside (no tools)";
      } else if (last.includes("PINEAPPLE-CANARY")) {
        // Taken in at a tool boundary, the steered words ride the request
        // that carries the tool's result.
        label = `the STEERED words${last.includes("[tool_result") ? ` WITH THE TOOL RESULT${last.includes("FG-DONE") ? " FG-DONE" : ""}` : ""}`;
        reply = { kind: "text", text: "PINEAPPLE" };
      } else if (last.includes("BOUNDARY-CANARY")) {
        label = "the turn to steer (foreground tool)";
        reply = {
          kind: "tool",
          name: "Bash",
          input: { command: "sleep 4; echo FG-DONE", description: "run it" },
        };
      } else if (last.includes("STEERED-CANARY")) {
        label = `the turn to steer (${steeredMode})`;
        reply =
          steeredMode === "stream"
            ? { kind: "text", text: "sea-floor", chunks: 60, every: 250 }
            : { kind: "text", text: "sea-floor", wait: 15_000 };
      } else if (last.includes("QUEUED-CANARY")) {
        label = "the queued prompt";
        reply = { kind: "text", text: "BANANA" };
      } else if (last.includes("FIRST-CANARY")) {
        label = "the first prompt";
        reply = { kind: "text", text: "tides", chunks: 20, every: 200 };
      } else if (last.includes("[tool_result")) {
        label = "tool result";
        reply = { kind: "text", text: "launched." };
      } else if (last.includes("START-CANARY")) {
        const long = last.includes("LONG");
        label = `start (arms a ${long ? "sixty" : "two"}-second background command)`;
        reply = {
          kind: "tool",
          name: "Bash",
          input: {
            command: `sleep ${long ? 60 : 2}; echo BG-DONE`,
            description: "wait in the background",
            run_in_background: true,
          },
        };
      } else if (last.includes("task-notification")) {
        label = "own turn (task notice)";
        reply = { kind: "text", text: "noted the task." };
      }
      record(
        "api",
        `#${id} ${label}${carries.length > 0 ? ` · brings ${carries.join("+")}` : ""}`,
      );
      await answer(res, body, id, reply);
    });
  });
};

/** The raw message, in the few words this file reads off it. */
const describeRaw = (params: unknown): string => {
  const message = (params as { message?: Record<string, unknown> } | null)
    ?.message;
  if (message === undefined) return "?";
  const origin = (message["origin"] as { kind?: string } | undefined)?.kind;
  const short = (uuid: unknown): string =>
    typeof uuid === "string" ? uuid.slice(0, 8) : "-";
  const consumed = message["user_message_uuids"];
  return [
    message["type"],
    message["subtype"],
    message["state"],
    origin === undefined ? undefined : `origin=${origin}`,
    message["type"] === "result" ? `stop=${message["stop_reason"]}` : undefined,
    message["type"] === "user" ? `uuid=${short(message["uuid"])}` : undefined,
    message["type"] === "command_lifecycle"
      ? `cmd=${short(message["command_uuid"])}`
      : undefined,
    message["type"] === "result"
      ? `consumed=[${Array.isArray(consumed) ? consumed.map(short).join(",") : "-"}]`
      : undefined,
  ]
    .filter((one) => one !== undefined)
    .join(" ");
};

/** Stream-event noise the timeline does not need. */
const QUIET = /^stream_event|^assistant|^rate_limit|^system (status|thinking)/;

/** The leg kolu seats the Conductor with, asking for EVERY raw message and
 *  recording each one, and allowing the shell commands the script runs. */
const recording = (leg: Leg): Leg => {
  const raw = leg.rawMessages;
  if (raw === null) throw new Error("the engine's leg forwards no messages");
  const claudeCode = raw.openMeta["claudeCode"] as Record<string, unknown>;
  return {
    ...leg,
    allowedWithoutAsking: (_tool, _given, options) => allowFlavoured(options),
    rawMessages: {
      ...raw,
      openMeta: { claudeCode: { ...claudeCode, emitRawSDKMessages: true } },
      modelIn: (params) => {
        const what = describeRaw(params);
        if (!QUIET.test(what)) record("raw", what);
        return raw.modelIn(params);
      },
    },
  };
};

type Variant =
  | "after-queue/mid-stream"
  | "after-queue/before-output"
  | "after-queue/at-tool-boundary"
  | "queued-now/mid-stream"
  | "queued-now/at-tool-boundary"
  | "fresh"
  | "fresh/at-tool-boundary"
  | "after-background-task"
  | "background-task-still-armed";

const times = (variant: Variant, count: number) =>
  Array.from({ length: count }, (_, i) => ({ variant, n: i + 1 }));

const QUEUED = [
  ...times("after-queue/mid-stream", 3),
  ...times("after-queue/before-output", 2),
  ...times("fresh", 1),
];
const SETS: Readonly<
  Record<string, ReadonlyArray<{ variant: Variant; n: number }>>
> = {
  all: [
    ...times("after-queue/mid-stream", 5),
    ...times("after-queue/before-output", 3),
    ...times("fresh", 2),
    ...times("after-background-task", 3),
    ...times("background-task-still-armed", 3),
    ...times("after-queue/at-tool-boundary", 3),
    ...times("fresh/at-tool-boundary", 1),
    ...times("queued-now/mid-stream", 3),
    ...times("queued-now/at-tool-boundary", 3),
    ...times("fresh/at-tool-boundary", 1),
    ...times("fresh", 1),
  ].map((one, index, every) => ({
    ...one,
    n:
      every.slice(0, index).filter((was) => was.variant === one.variant)
        .length + 1,
  })),
  queued: QUEUED,
  "queued-now": [
    ...times("queued-now/mid-stream", 3),
    ...times("queued-now/at-tool-boundary", 3),
    ...times("fresh", 1),
    ...times("fresh/at-tool-boundary", 1),
  ],
};
const chosen = process.env.STEER_TRIES ?? "all";
const TRIES = SETS[chosen];
if (LIVE && TRIES === undefined) {
  throw new Error(
    `STEER_TRIES=${chosen} names no set (${Object.keys(SETS).join(", ")})`,
  );
}

const verdicts: string[] = [];

/** Whether the fake's log line `f` is a turn's request that brought `mark`
 *  to the model (the CLI's asides, a title, are not turns). */
const brings = (f: Frame, mark: string): boolean =>
  f.kind === "api" &&
  !f.what.includes("aside (no tools)") &&
  (f.what.split(" · brings ")[1] ?? "").split("+").includes(mark);

/** How often the requests to the fake brought `mark` to the model. */
const brought = (mark: string): number =>
  frames.filter((f) => brings(f, mark)).length;

/** The index of the first frame that passes `check`. */
const firstAt = (check: (f: Frame) => boolean): number =>
  frames.findIndex(check);

/**
 * A steer while a prompt is STILL QUEUED: A runs (streaming, or at its
 * foreground command), B is sent and the adapter queues it, the steer is sent
 * before A ends. Answers the verdict line, after asserting that A and B are
 * each answered once, that the steered words reached the model once, and where
 * they landed: with B's words, in one request, after A's answer.
 */
const queuedNow = async (
  atToolBoundary: boolean,
  prompt: (name: string, text: string) => Promise<void>,
  outcome: Map<string, string>,
  agent: Agent,
  steeredWordsSaid: () => boolean,
): Promise<string> => {
  void prompt(
    "A",
    atToolBoundary
      ? "BOUNDARY-CANARY run the command"
      : "STEERED-CANARY write about the sea floor",
  );
  await until(
    "A reaches the fake",
    () => frames.some((f) => f.what.includes("the turn to steer")),
    30_000,
  );
  if (atToolBoundary) {
    await until(
      "A's command is running",
      () =>
        frames.some(
          (f) => f.kind === "raw" && f.what === "system task_started",
        ),
      30_000,
    );
  }
  void prompt("B", "QUEUED-CANARY say BANANA");
  const sentB = firstAt((f) => f.what === "-> session/prompt B");
  // THE QUEUE IS THE ADAPTER'S: B's lifecycle says `queued` while A runs.
  await until(
    "B is queued behind A",
    () =>
      frames
        .slice(sentB)
        .some(
          (f) =>
            f.kind === "raw" && f.what.startsWith("command_lifecycle queued"),
        ),
    30_000,
  );
  expect(outcome.has("A")).toBe(false);
  record("test", "-> _session/steering (B still queued)");
  const went = await Effect.runPromise(
    agent.steer("PINEAPPLE-CANARY say PINEAPPLE and nothing else"),
  );
  record("test", `<- steer ${went}`);
  const steerAt = Date.now();
  while (
    !(outcome.has("A") && outcome.has("B")) &&
    Date.now() - steerAt < SETTLE_WINDOW
  ) {
    await sleep(100);
  }
  let verdict: string;
  if (outcome.has("A") && outcome.has("B")) {
    verdict = `SETTLED A=${outcome.get("A")} B=${outcome.get("B")} (steer=${went}, steered words answered=${steeredWordsSaid()}, steered words brought ${brought("PINEAPPLE-CANARY")}x, B's words brought ${brought("QUEUED-CANARY")}x)`;
  } else {
    record(
      "test",
      `A or B still open ${SETTLE_WINDOW / 1000}s after the steer -> session/cancel`,
    );
    await Effect.runPromise(agent.cancel);
    const cancelAt = Date.now();
    while (
      !(outcome.has("A") && outcome.has("B")) &&
      Date.now() - cancelAt < CANCEL_WINDOW
    ) {
      await sleep(100);
    }
    verdict = `HUNG: A=${outcome.get("A") ?? "open"} B=${outcome.get("B") ?? "open"} ${SETTLE_WINDOW / 1000}s after the steer (steer=${went})`;
  }
  record("test", `VERDICT ${verdict}`);
  expect(went).toBe("taken");
  expect(outcome.get("A")).toBe("end_turn");
  expect(outcome.get("B")).toBe("end_turn");
  // EACH ANSWERED ONCE, and each set of words brought to the model once.
  expect(frames.filter((f) => f.what.startsWith("<- A ")).length).toBe(1);
  expect(frames.filter((f) => f.what.startsWith("<- B ")).length).toBe(1);
  expect(brought("PINEAPPLE-CANARY")).toBe(1);
  expect(brought("QUEUED-CANARY")).toBe(1);
  expect(steeredWordsSaid()).toBe(true);
  // WHERE THEY LAND: with B's words, in one request, after A is answered and
  // before B is.
  const steered = firstAt((f) => brings(f, "PINEAPPLE-CANARY"));
  expect(steered).toBeGreaterThan(-1);
  expect(steered).toBe(firstAt((f) => brings(f, "QUEUED-CANARY")));
  expect(firstAt((f) => f.what.startsWith("<- A "))).toBeLessThan(steered);
  expect(firstAt((f) => f.what.startsWith("<- B "))).toBeGreaterThan(steered);
  if (atToolBoundary) {
    // The command ran to its own output, on the request that brought both.
    expect(brings(frames[steered] as Frame, "FG-DONE")).toBe(true);
  }
  return verdict;
};

describe.skipIf(!LIVE)(
  "the pinned adapter, steered after a queued turn",
  () => {
    const server = fakeApi();
    let base = "";

    beforeAll(async () => {
      const listening = Promise.withResolvers<void>();
      server.listen(0, "127.0.0.1", listening.resolve);
      await listening.promise;
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      server.closeAllConnections();
      await closed.promise;
      console.log(`\n══ VERDICTS\n${verdicts.join("\n")}`);
    });

    test.each(TRIES ?? [])(
      "$variant #$n",
      async ({ variant, n }) => {
        frames = [];
        began = Date.now();
        steeredMode =
          variant === "after-queue/before-output" ? "hold" : "stream";
        record("test", `adapter ${process.env.KOLU_ACP_AGENT}`);
        const home = await mkdtemp(path.join(tmpdir(), "kolu-steer-"));
        const seating = CONDUCTOR_SEAT.at({
          env: process.env,
          cwd: home,
          found: () => null,
        });
        if ("why" in seating) throw new Error(seating.why);
        const seated = seating as Exclude<typeof seating, NotHere>;
        const configDir = conductorConfigDir({}, home);
        let steeredWordsSaid = false;
        const agent: Agent = await Effect.runPromise(
          make({
            id: CONDUCTOR_SEAT.id,
            leg: recording(conductorCompactingAt(200_000).leg),
            command: seated.command,
            args: seated.args,
            env: {
              ...seated.env,
              HOME: home,
              CLAUDE_CONFIG_DIR: configDir,
              ANTHROPIC_BASE_URL: base,
              ANTHROPIC_API_KEY: "sk-ant-fake-not-a-key",
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
            unset: [...(seated.unset ?? []), ...ELSEWHERE],
            cwd: home,
            tools: () => [],
            memory: {
              recall: Effect.succeed(null),
              remember: () => Effect.void,
            },
            onEvent: (event) => {
              if (
                event._tag === "said" &&
                event.text.includes("PINEAPPLE") &&
                !steeredWordsSaid
              ) {
                steeredWordsSaid = true;
                record(
                  "event",
                  "agent_message_chunk carrying PINEAPPLE (the steered words were answered)",
                );
              }
              if (event._tag === "trouble") {
                record("event", `trouble: ${event.message}`);
              }
              if (event._tag === "gone") record("event", `gone: ${event.why}`);
            },
          }),
        );
        const outcome = new Map<string, string>();
        const prompt = (name: string, text: string): Promise<void> => {
          record("test", `-> session/prompt ${name}`);
          return Effect.runPromise(
            agent.prompt([{ type: "text", text }], name),
          ).then(
            (stop) => {
              outcome.set(name, stop);
              record("turn", `<- ${name} stopReason=${stop}`);
            },
            (cause: unknown) => {
              outcome.set(name, `failed: ${String(cause)}`);
              record("turn", `<- ${name} FAILED ${String(cause)}`);
            },
          );
        };
        try {
          await Effect.runPromise(agent.newSession);
          record("test", "session open");

          if (variant.startsWith("queued-now")) {
            const verdict = await queuedNow(
              variant.endsWith("at-tool-boundary"),
              prompt,
              outcome,
              agent,
              () => steeredWordsSaid,
            );
            verdicts.push(`${variant} #${n}: ${verdict}`);
            return;
          }

          if (variant.startsWith("after-queue")) {
            const first = prompt("A", "FIRST-CANARY write about the tides");
            await until(
              "A reaches the fake",
              () => frames.some((f) => f.what.includes("the first prompt")),
              30_000,
            );
            await sleep(1_000);
            const queued = prompt("B", "QUEUED-CANARY say BANANA");
            await Promise.all([first, queued]);
            record("test", `A=${outcome.get("A")} B=${outcome.get("B")}`);
            // THE QUEUE IS THE ADAPTER'S, and the case is only the case if it
            // held B: its lifecycle says `queued` while A was still running.
            expect(
              frames.some(
                (f) =>
                  f.kind === "raw" &&
                  f.what.startsWith("command_lifecycle queued") &&
                  f.t >
                    (frames.find((g) => g.what === "-> session/prompt B")?.t ??
                      Infinity),
              ),
            ).toBe(true);
            await until(
              "the CLI says idle after A and B",
              () =>
                frames
                  .findLast(
                    (f) =>
                      f.kind === "raw" &&
                      f.what.startsWith("system session_state_changed"),
                  )
                  ?.what.endsWith("idle") === true,
              30_000,
            );
          } else if (variant === "after-background-task") {
            await prompt("A", "START-CANARY run the command");
            await until(
              "the agent's own turn on the notice ends",
              () => {
                const notice = frames.findIndex((f) =>
                  f.what.includes("own turn (task notice)"),
                );
                return (
                  notice > -1 &&
                  frames
                    .slice(notice)
                    .some(
                      (f) =>
                        f.kind === "raw" &&
                        f.what === "system session_state_changed idle",
                    )
                );
              },
              60_000,
            );
            record(
              "test",
              "background task done and the agent's own turn over",
            );
          } else if (variant === "background-task-still-armed") {
            await prompt("A", "START-CANARY LONG run the command");
            record("test", "background task armed (60s) and still running");
          }

          const atToolBoundary = variant.endsWith("at-tool-boundary");
          void prompt(
            "C",
            atToolBoundary
              ? "BOUNDARY-CANARY run the command"
              : "STEERED-CANARY write about the sea floor",
          );
          await until(
            "C reaches the fake",
            () => frames.some((f) => f.what.includes("the turn to steer")),
            30_000,
          );
          if (atToolBoundary) {
            // WHILE THE TOOL RUNS: its task has started, and it has four
            // seconds left.
            const reached = frames.findIndex((f) =>
              f.what.includes("the turn to steer"),
            );
            await until(
              "C's command is running",
              () =>
                frames
                  .slice(reached)
                  .some(
                    (f) => f.kind === "raw" && f.what === "system task_started",
                  ),
              30_000,
            );
          } else {
            await sleep(steeredMode === "stream" ? 3_000 : 500);
          }
          record("test", "-> _session/steering");
          const went = await Effect.runPromise(
            agent.steer("PINEAPPLE-CANARY say PINEAPPLE and nothing else"),
          );
          record("test", `<- steer ${went}`);
          const steerAt = Date.now();
          while (!outcome.has("C") && Date.now() - steerAt < SETTLE_WINDOW) {
            await sleep(100);
          }
          const settled = outcome.has("C");
          let verdict: string;
          if (settled) {
            // From the frames, not the poll: the steer's answer to C's.
            const tookMs =
              (frames.find((f) => f.what.startsWith("<- C "))?.t ?? 0) -
              (frames.find((f) => f.what.startsWith("<- steer "))?.t ?? 0);
            verdict = `SETTLED ${outcome.get("C")} ${tookMs}ms after the steer (steer=${went}, steered words answered=${steeredWordsSaid})`;
          } else {
            record(
              "test",
              `C still open ${SETTLE_WINDOW / 1000}s after the steer -> session/cancel`,
            );
            await Effect.runPromise(agent.cancel);
            const cancelAt = Date.now();
            while (!outcome.has("C") && Date.now() - cancelAt < CANCEL_WINDOW) {
              await sleep(100);
            }
            verdict = `HUNG: no answer ${SETTLE_WINDOW / 1000}s after the steer (steer=${went}, steered words answered=${steeredWordsSaid}); cancel -> ${outcome.get("C") ?? `still nothing after ${CANCEL_WINDOW / 1000}s`} ${Date.now() - cancelAt}ms later`;
          }
          record("test", `VERDICT ${verdict}`);
          verdicts.push(`${variant} #${n}: ${verdict}`);
          expect(went).toBe("taken");
          expect(steeredWordsSaid).toBe(true);
          expect(outcome.get("C")).toBe("end_turn");
          if (atToolBoundary) {
            // The command was neither aborted nor moved to the background: its
            // own output came back, on the request that carried the steer.
            expect(
              frames.some(
                (f) =>
                  f.kind === "api" &&
                  f.what.includes(
                    "the STEERED words WITH THE TOOL RESULT FG-DONE",
                  ),
              ),
            ).toBe(true);
          }
        } finally {
          console.log(
            `\n── ${variant} #${n}\n${frames
              .map(
                (one) =>
                  `${String(one.t).padStart(6)}ms ${one.kind.padEnd(5)} ${one.what}`,
              )
              .join("\n")}`,
          );
          await Effect.runPromise(agent.stopWithReason("stopped by app"));
          await rm(home, { recursive: true, force: true });
        }
      },
      DEADLINE,
    );
  },
);

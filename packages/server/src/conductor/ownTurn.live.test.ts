/**
 * THE REAL PAIR, IN A TURN OF ITS OWN — the adapter `KOLU_ACP_AGENT` names,
 * driving the `claude` its own wrapper bakes in, against a FAKE of the
 * Messages API on loopback, scripted so the CLI starts a turn nobody prompted.
 *
 * The script: the model's first reply runs a shell command in the background
 * that finishes in two seconds, and ends its turn. When the command finishes,
 * the CLI tells the model so and starts a turn by itself; in it, the model runs
 * one slow foreground command, and the fake HOLDS the reply to that command's
 * result for as long as the case wants — which keeps the agent's own turn
 * open, at the point the CLI takes pushed input in. Every raw CLI message the
 * adapter forwards is recorded with its time (`emitRawSDKMessages: true`), and
 * the whole timeline is printed after each case.
 *
 * What only the two binaries can answer, recorded with its frames in
 * `../../../acp-claude/adapter/patches/README.md`:
 *
 *   1. a prompt sent while that own turn runs a tool is taken INTO the turn;
 *      with kolu's third adapter patch its result answers that prompt as the
 *      turn ends;
 *   2. two prompts taken into that turn are both answered, and the turns after
 *      it end normally — a patch that changes how a result is filed must not
 *      upset the turns that follow it;
 *   3. `session_state_changed` brackets the agent's own turn, and a background
 *      task that is only armed reads `idle`;
 *   4. a cancel of the agent's own turn mid-run ends it, and the CLI says
 *      `idle`;
 *   5. a turn held open for a background subagent stays `running` with no
 *      `idle` — the unanswered-prompt guard's condition never holds there —
 *      and a cancel ends it, after which the CLI says `idle`.
 *
 * And the defect itself, only when `KOLU_ACP_UNPATCHED_AGENT` names an adapter
 * built WITHOUT the third patch: the prompt taken in is never answered, and a
 * cancel releases it `cancelled` when the adapter's force-cancel grace (thirty
 * seconds) runs out, with nothing else sent.
 *
 * NO REAL MODEL, NO CREDENTIAL, NO REAL HOME — the scratch environment and
 * the list of variables removed are `compaction.live.test.ts`'s, kept whole.
 * Opt-in (`KOLU_ACP_LIVE=1`).
 */

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { allowFlavoured, type Leg, type NotHere } from "@kolu/acp/engine";
import {
  type Harness,
  type HarnessChange,
  startHarness,
  type TurnEnded,
} from "@kolu/acp-harness";
import {
  CONDUCTOR_SEAT,
  conductorCompactingAt,
  conductorConfigDir,
} from "kolu-agents/acp";
import type { ConductorRow } from "kolu-common/conductor";

const LIVE = process.env.KOLU_ACP_LIVE === "1" && process.env.KOLU_ACP_AGENT;
/** An adapter built WITHOUT kolu's third patch, for the one case that shows
 *  the defect it fixes. Unset, that case is skipped. */
const UNPATCHED = process.env.KOLU_ACP_UNPATCHED_AGENT;

const DEADLINE = 240_000;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** `compaction.live.test.ts`'s list, for its reason: anything that could
 *  send a request somewhere real. */
const ELSEWHERE: ReadonlyArray<string> = [
  "AI_PROFILE",
  "AGENT_DISTRO_PLUGINS",
  "LITELLM_BASE_URL",
  "LITELLM_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/** One thing that happened, and when, in ms since the case began. */
interface Frame {
  readonly t: number;
  readonly kind: "raw" | "api" | "turn" | "phase" | "test";
  readonly what: string;
}

const textOf = (content: unknown): string =>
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

/** What the fake answers, by the request's own words. */
type Reply =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly input: Record<string, unknown>;
    };

/** The marks the script's requests carry; the CLI adds context messages of
 *  its own around a prompt, so a request is read by the newest one. */
const MARKS =
  /START-CANARY|SPAWN-CANARY|WAKE-CANARY|NEXT-CANARY|OWN-CHECKED|\[tool_result|task-notification/;

const fakeApi = (record: (kind: "api", what: string) => void) => {
  let calls = 0;
  /** Hold the agent's OWN turn — the reply to the result of the command it
   *  runs in it — until released. */
  let holdOwn = false;
  /** Hold a background subagent's reply until released. */
  let holdSub = false;
  let release: Array<() => void> = [];
  const server: Server = createServer((req, res) => {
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
        readonly messages?: ReadonlyArray<{ readonly content?: unknown }>;
        readonly tools?: ReadonlyArray<unknown>;
        readonly stream?: boolean;
        readonly model?: string;
      };
      const messages = (body.messages ?? []).map((one) => textOf(one.content));
      const first = messages[0] ?? "";
      const last = messages.findLast((one) => MARKS.test(one)) ?? "";
      calls += 1;
      let reply: Reply = { kind: "text", text: "noted" };
      let hold = false;
      let label = "other";
      if ((body.tools ?? []).length === 0) {
        label = "aside (no tools)";
      } else if (first.includes("SUBAGENT-CANARY")) {
        label = "subagent";
        hold = holdSub;
        reply = { kind: "text", text: "subagent done." };
      } else if (last.includes("NEXT-CANARY")) {
        label = "next prompt";
        reply = { kind: "text", text: "next." };
      } else if (last.includes("OWN-CHECKED")) {
        // THE OWN TURN'S TOOL RESULT — and a prompt sent meanwhile, if the
        // CLI took it into this turn, rides on the same request.
        label = `own turn's tool result${last.includes("WAKE-CANARY") ? " WITH THE WAKE TAKEN IN" : ""}`;
        hold = holdOwn;
        reply = { kind: "text", text: "seen." };
      } else if (last.includes("WAKE-CANARY")) {
        label = "wake";
        reply = { kind: "text", text: "awake." };
      } else if (last.includes("[tool_result")) {
        label = "tool result";
        reply = { kind: "text", text: "launched." };
      } else if (last.includes("START-CANARY")) {
        label = "start";
        reply = {
          kind: "tool",
          name: "Bash",
          input: {
            command: "sleep 2; echo BG-DONE",
            description: "wait two seconds",
            run_in_background: true,
          },
        };
      } else if (last.includes("SPAWN-CANARY")) {
        label = "spawn";
        reply = {
          kind: "tool",
          name: "Agent",
          input: {
            description: "wait",
            prompt: "SUBAGENT-CANARY reply with one word",
            subagent_type: "general-purpose",
            run_in_background: true,
          },
        };
      } else if (last.includes("task-notification")) {
        // THE AGENT'S OWN TURN: it reacts to the notice by running a command
        // slow enough that a prompt sent meanwhile is queued while it RUNS —
        // the point the CLI takes pushed input in.
        label = "own turn (task notice)";
        reply = {
          kind: "tool",
          name: "Bash",
          input: { command: "sleep 4; echo OWN-CHECKED", description: "check" },
        };
      }
      record(
        "api",
        `#${calls} ${label}${hold ? " — HELD" : ""} · ${JSON.stringify(last.slice(0, 120))}`,
      );
      if (hold) {
        const gate = Promise.withResolvers<void>();
        release.push(gate.resolve);
        await gate.promise;
        record("api", `#${calls} ${label} — released`);
      }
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
      const stop = reply.kind === "tool" ? "tool_use" : "end_turn";
      const block =
        reply.kind === "tool"
          ? {
              type: "tool_use",
              id: `toolu_${calls}`,
              name: reply.name,
              input: reply.input,
            }
          : { type: "text", text: reply.text };
      if (body.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ ...message, content: [block], stop_reason: stop }),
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
      event("content_block_start", {
        index: 0,
        content_block:
          reply.kind === "tool"
            ? { ...block, input: {} }
            : { type: "text", text: "" },
      });
      event("content_block_delta", {
        index: 0,
        delta:
          reply.kind === "tool"
            ? {
                type: "input_json_delta",
                partial_json: JSON.stringify(reply.input),
              }
            : { type: "text_delta", text: reply.text },
      });
      event("content_block_stop", { index: 0 });
      event("message_delta", {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 1 },
      });
      event("message_stop", {});
      res.end();
    });
  });
  return {
    server,
    holdOwn: (on: boolean) => {
      holdOwn = on;
    },
    holdSub: (on: boolean) => {
      holdSub = on;
    },
    held: () => release.length,
    release: () => {
      const all = release;
      release = [];
      for (const one of all) one();
    },
  };
};

/** The raw message, in the few words this file reads off it. */
const describeRaw = (params: unknown): string => {
  const message = (params as { message?: Record<string, unknown> } | null)
    ?.message;
  if (message === undefined) return "?";
  const origin = (message["origin"] as { kind?: string } | undefined)?.kind;
  // WHICH SEND a frame is about, by the first eight characters of its uuid:
  // a prompt's echo, its lifecycle and the result that consumed it name the
  // same one.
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

/** The leg kolu seats the Conductor with, asking for EVERY raw message and
 *  recording each one, and allowing the shell commands the script runs. */
const recording = (
  leg: Leg,
  record: (kind: "raw", what: string) => void,
): Leg => {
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
        record("raw", describeRaw(params));
        return raw.modelIn(params);
      },
    },
  };
};

const until = async (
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

describe.skipIf(!LIVE)(
  "the pinned adapter and the pinned CLI, in a turn the agent started",
  () => {
    let frames: Frame[] = [];
    let began = 0;
    const record = (kind: Frame["kind"], what: string): void => {
      frames.push({ t: Date.now() - began, kind, what });
    };
    const api = fakeApi(record);
    let base = "";
    let home = "";
    const live: Array<Harness<ConductorRow>> = [];

    beforeAll(async () => {
      const listening = Promise.withResolvers<void>();
      api.server.listen(0, "127.0.0.1", listening.resolve);
      await listening.promise;
      base = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
    });

    afterEach(async (context) => {
      api.release();
      api.holdOwn(false);
      api.holdSub(false);
      // THE MEASUREMENT IS THE TIMELINE: printed whole, pass or fail
      // (`--silent=false` to see it on a pass).
      console.log(
        `\n── ${context.task.name}\n${frames
          .map(
            (one) =>
              `${String(one.t).padStart(6)}ms ${one.kind.padEnd(5)} ${one.what}`,
          )
          .join("\n")}`,
      );
      await Promise.all(
        live.splice(0, live.length).map((one) => one.stop("stopped by app")),
      );
      if (home !== "") await rm(home, { recursive: true, force: true });
      home = "";
    });

    afterAll(async () => {
      const closed = Promise.withResolvers<void>();
      api.server.close(() => closed.resolve());
      await closed.promise;
    });

    /** `unpatched`: the adapter `KOLU_ACP_UNPATCHED_AGENT` names, seated the
     *  same way — the defect the third patch fixes, still in place. */
    const started = async (unpatched = false) => {
      frames = [];
      began = Date.now();
      home = await mkdtemp(path.join(tmpdir(), "kolu-own-turn-"));
      const seating = CONDUCTOR_SEAT.at({
        env: unpatched
          ? { ...process.env, KOLU_ACP_AGENT: UNPATCHED }
          : process.env,
        cwd: home,
        found: () => null,
      });
      if ("why" in seating) throw new Error(seating.why);
      const seated = seating as Exclude<typeof seating, NotHere>;
      const configDir = conductorConfigDir({}, home);
      const ended = new Map<string, TurnEnded>();
      const queued = new Set<string>();
      let phase = "";
      const harness = await startHarness<ConductorRow>({
        agent: CONDUCTOR_SEAT.id,
        leg: recording(conductorCompactingAt(200_000).leg, record),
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
        mcpServers: [],
        teaching: "# [kolu] live test",
        taught: false,
        log: silent,
        opens: { kind: "fresh" },
        readCall: () => undefined,
        whenNewSession: "divide",
        numbering: "continues",
        whenLoadRefused: "report",
        whenReplayed: "drop",
        onChange: (change: HarnessChange<ConductorRow>) => {
          if (change.kind === "state") {
            const now = `${change.state.phase}${change.state.busySince === null ? "" : " (busy)"}`;
            if (now !== phase) {
              phase = now;
              record("phase", now);
            }
            return;
          }
          if (change.kind === "rows") {
            for (const row of change.upserts) {
              if ("queued" in row && row.queued === true) queued.add(row.id);
            }
            return;
          }
          ended.set(change.row, change);
          record("turn", `${change.row} ${change.outcome}`);
        },
      });
      live.push(harness);
      const send = async (text: string): Promise<string> => {
        const { rowId } = await harness.prompt(
          { text, body: text, extra: { attachments: [] }, files: [] },
          false,
        );
        record("test", `sent ${text.split(" ")[0]} as ${rowId}`);
        return rowId;
      };
      const raws = (from = 0) =>
        frames
          .slice(from)
          .filter((one) => one.kind === "raw")
          .map((one) => one.what);
      const apis = () =>
        frames.filter((one) => one.kind === "api").map((one) => one.what);
      return { harness, ended, queued, send, raws, apis };
    };

    /** A turn that arms a two-second background shell command and ends; the
     *  stretch while it is only armed; then the agent's OWN turn on its notice,
     *  running its own command — and a wake sent while that command runs, with
     *  the own turn then held open at the fake for eight seconds and released. */
    const ownTurnWithWake = async (unpatched = false) => {
      const one = await started(unpatched);
      api.holdOwn(true);
      const start = await one.send("START-CANARY run the command");
      await until("the first turn ends", () => one.ended.has(start), 60_000);
      // From the first turn's ending, which the CLI's `idle` follows by a few
      // milliseconds — this poll may already be past it.
      const armedFrom = frames.findIndex(
        (f) => f.kind === "turn" && f.what.startsWith(`${start} `),
      );
      await until(
        "the agent's own turn is running its command",
        () =>
          frames.some(
            (f) => f.kind === "api" && f.what.includes("(task notice)"),
          ),
        30_000,
      );
      const armed = one.raws(armedFrom);
      const wake = await one.send("WAKE-CANARY a terminal stopped");
      await until(
        "the own turn's command result is held",
        () => api.held() > 0,
        30_000,
      );
      await sleep(8_000);
      const whileHeld = one.ended.get(wake)?.outcome ?? "unanswered";
      record("test", `8s into the held own turn, the wake is ${whileHeld}`);
      api.holdOwn(false);
      api.release();
      record("test", "released the agent's own turn");
      await sleep(8_000);
      const afterOwn = one.ended.get(wake)?.outcome ?? "unanswered";
      record("test", `8s after the own turn ended, the wake is ${afterOwn}`);
      return { ...one, wake, armed, whileHeld, afterOwn };
    };

    /** Where in the timeline a frame is, by a test of its words. */
    const at = (check: (frame: Frame) => boolean): number =>
      frames.findIndex(check);

    test(
      "a wake taken into the agent's own turn is answered as that turn ends, and the CLI brackets the turn",
      async () => {
        const run = await ownTurnWithWake();
        // A BACKGROUND TASK ONLY ARMED IS IDLE: between the turn that launched
        // the command and its notice, the CLI says `idle` and nothing else.
        const armedStates = run.armed.filter((one) =>
          one.startsWith("system session_state_changed"),
        );
        expect(armedStates[0]).toBe("system session_state_changed idle");
        expect(armedStates).toContain("system session_state_changed running");
        // TAKEN IN at the command's result, queued until then, and answered by
        // the result of the turn that consumed it — origin task-notification.
        expect(run.apis().some((one) => one.includes("WAKE TAKEN IN"))).toBe(
          true,
        );
        expect(run.queued.has(run.wake)).toBe(true);
        expect(run.whileHeld).toBe("unanswered");
        expect(run.afterOwn).toBe("ended");
        const result = at(
          (f) =>
            f.kind === "raw" &&
            f.what.startsWith("result success origin=task-notification"),
        );
        const answered = at(
          (f) => f.kind === "turn" && f.what === `${run.wake} ended`,
        );
        expect(result).toBeGreaterThan(-1);
        expect(answered).toBeGreaterThan(result);
        expect(
          (frames[answered]?.t ?? Infinity) - (frames[result]?.t ?? 0),
        ).toBeLessThan(1_000);
      },
      DEADLINE,
    );

    test(
      "two prompts taken into the agent's own turn are both answered, and the turns after it end normally",
      async () => {
        const run = await started();
        api.holdOwn(true);
        const start = await run.send("START-CANARY run the command");
        await until("the first turn ends", () => run.ended.has(start), 60_000);
        await until(
          "the agent's own turn is running its command",
          () =>
            frames.some(
              (f) => f.kind === "api" && f.what.includes("(task notice)"),
            ),
          30_000,
        );
        const first = await run.send("WAKE-CANARY a terminal stopped");
        const second = await run.send("WAKE-CANARY another terminal stopped");
        await until(
          "the own turn's command result is held",
          () => api.held() > 0,
          30_000,
        );
        api.holdOwn(false);
        api.release();
        record("test", "released the agent's own turn");
        await until(
          "both prompts are answered",
          () => run.ended.has(first) && run.ended.has(second),
          30_000,
        );
        expect(run.ended.get(first)?.outcome).toBe("ended");
        expect(run.ended.get(second)?.outcome).toBe("ended");
        // ONE RESULT consumed both: the CLI took them in together.
        expect(
          run
            .raws()
            .some((one) =>
              /^result success origin=task-notification .*consumed=\[[^\],]+,[^\]]+\]/.test(
                one,
              ),
            ),
        ).toBe(true);
        await until(
          "the conversation is idle",
          () => run.harness.state().phase === "idle",
          30_000,
        );
        for (const text of ["NEXT-CANARY one", "NEXT-CANARY two"]) {
          const row = await run.send(text);
          await until(`\`${text}\` ends`, () => run.ended.has(row), 60_000);
          expect(run.ended.get(row)?.outcome).toBe("ended");
          await until(
            "the conversation is idle after it",
            () => run.harness.state().phase === "idle",
            30_000,
          );
        }
      },
      DEADLINE,
    );

    test(
      "a cancel of the agent's own turn mid-run ends it, and the CLI says idle",
      async () => {
        const run = await started();
        api.holdOwn(true);
        const start = await run.send("START-CANARY run the command");
        await until("the first turn ends", () => run.ended.has(start), 60_000);
        await until(
          "the own turn's command result is held",
          () => api.held() > 0,
          30_000,
        );
        expect(run.harness.state().phase).toBe("working");
        const cancelledAt = frames.length;
        await run.harness.cancel();
        record("test", "sent session/cancel");
        await until(
          "the CLI says idle after the cancel",
          () =>
            run.raws(cancelledAt).includes("system session_state_changed idle"),
          45_000,
        );
        expect(run.harness.state().phase).toBe("idle");
      },
      DEADLINE,
    );

    test(
      "a turn held open for a background subagent stays running, and a cancel ends it and says idle",
      async () => {
        const run = await started();
        api.holdSub(true);
        const spawn = await run.send("SPAWN-CANARY start a subagent");
        await until("the subagent is held", () => api.held() > 0, 60_000);
        await sleep(5_000);
        // The spawning turn's result has arrived, and the adapter holds the
        // prompt open for the subagent: no answer, and the CLI never says
        // idle — so the unanswered-prompt guard, which needs `idle`, cannot
        // fire on it.
        expect(run.ended.has(spawn)).toBe(false);
        const resultAt = run
          .raws()
          .findIndex((one) => one.startsWith("result success origin=human"));
        expect(resultAt).toBeGreaterThan(-1);
        expect(
          run
            .raws()
            .slice(resultAt)
            .includes("system session_state_changed idle"),
        ).toBe(false);
        expect(run.harness.state().phase).toBe("working");
        const cancelledAt = frames.length;
        await run.harness.cancel();
        record("test", "sent session/cancel");
        await until("the held turn ends", () => run.ended.has(spawn), 30_000);
        expect(run.ended.get(spawn)?.outcome).toBe("cancelled");
        await until(
          "the CLI says idle after the cancel",
          () =>
            run.raws(cancelledAt).includes("system session_state_changed idle"),
          30_000,
        );
      },
      DEADLINE,
    );

    test.skipIf(UNPATCHED === undefined)(
      "WITHOUT the third patch: the wake taken in is never answered, and a cancel releases it after the adapter's 30s grace",
      async () => {
        const run = await ownTurnWithWake(true);
        expect(run.apis().some((one) => one.includes("WAKE TAKEN IN"))).toBe(
          true,
        );
        expect(run.afterOwn).toBe("unanswered");
        const sentAt = Date.now();
        await run.harness.cancel();
        record("test", "sent session/cancel");
        await sleep(25_000);
        expect(run.ended.has(run.wake)).toBe(false);
        await until(
          "the wake is released",
          () => run.ended.has(run.wake),
          20_000,
        );
        record("test", `released ${Date.now() - sentAt}ms after the cancel`);
        expect(run.ended.get(run.wake)?.outcome).toBe("cancelled");
        expect(Date.now() - sentAt).toBeGreaterThanOrEqual(29_000);
      },
      DEADLINE,
    );
  },
);

/**
 * THE REAL PAIR, WITH WORK THAT OUTLIVES ITS CALL — what kolu's
 * `background-tasks-visible` patch promises, measured on the adapter
 * `KOLU_ACP_AGENT` names and the `claude` it drives, against a fake Messages
 * API (`livePair.testlib.ts`).
 *
 * One case per promise:
 *
 *   1. a background shell command that exits 0 runs from its launch and
 *      completes when it ends, with Claude Code's own sentence about it;
 *   2. one that exits 3 fails, with Claude Code's word (`failed`) and the
 *      exit-code sentence;
 *   3. one that exits 3 while its own turn is still busy with a foreground
 *      command keeps that sentence too;
 *   4. an armed `Monitor` runs from its launch and ends with its command,
 *      not at the line its command prints;
 *   5. a `Monitor` armed beside a foreground command in the same reply runs
 *      the same way, and the foreground command completes at its result;
 *   6. an asynchronous agent's report lands on the call that spawned it, and
 *      no message of a person's is made of it;
 *   7. an asynchronous agent that `SendMessage` wakes again runs its spawning
 *      call again, until it settles again;
 *   8. a foreground shell command and a synchronous agent complete at their
 *      result, with nothing armed;
 *   9. a turn that ends while a background call still runs ends normally.
 *
 * What the tool rows show is what kolu draws: `status` and `armed` are read off
 * the wire by `@kolu/acp-claude`'s leg. Every wait is on a frame, with a
 * deadline; none waits on the clock for a task to end.
 *
 * Opt-in (`KOLU_ACP_LIVE=1`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import {
  type Asked,
  LIVE,
  liveRig,
  type Opened,
  type ToolRow,
  until,
} from "./livePair.testlib.ts";

const DEADLINE = 120_000;

/** The marks the requests of this file carry; the CLI adds context messages
 *  of its own around a prompt, so a request is read by the newest one. */
const MARKS =
  /BG-OK-CANARY|BG-FAIL-CANARY|BG-LONG-CANARY|BUSY-CANARY|PAIR-CANARY|RESUME-CANARY|MONITOR-CANARY|SYNC-AGENT-CANARY|AGENT-CANARY|FOREGROUND-CANARY|SUBAGENT-CANARY|\[tool_result|task-notification/;

/** The id of the agent a launch result names (`agentId: …`). */
const AGENT_ID = /agentId: ([A-Za-z0-9_-]+)/;

const MONITOR = {
  kind: "tool",
  name: "Monitor",
  input: {
    // It prints a line first, so a watch's own event that settled the call
    // would show before the command's end.
    command: "echo TICK; sleep 2",
    description: "watch for the tick",
  },
} as const;

const script = ({ messages }: Asked) => {
  const first = messages[0] ?? "";
  const last = messages.findLast((one) => MARKS.test(one)) ?? "";
  const asked = (mark: string) => messages.some((one) => one.includes(mark));
  const bash = (command: string, background: boolean) =>
    ({
      kind: "tool",
      name: "Bash",
      input: {
        command,
        description: "the command",
        ...(background ? { run_in_background: true } : {}),
      },
    }) as const;
  if (first.includes("SUBAGENT-CANARY"))
    return {
      label: "subagent",
      reply: { kind: "text", text: "REPORT-CANARY all fine." },
    } as const;
  if (last.includes("task-notification"))
    return {
      label: "task notice",
      reply: { kind: "text", text: "noted." },
    } as const;
  // THE BUSY TURN: after the background launch, a foreground command that
  // outlives the background one.
  if (
    asked("BUSY-CANARY") &&
    last.includes("[tool_result") &&
    !last.includes("FG-DONE")
  )
    return {
      label: "busy: foreground after the launch",
      reply: bash("sleep 4; echo FG-DONE", false),
    };
  if (last.includes("RESUME-CANARY")) {
    const agentId = messages.join("\n").match(AGENT_ID)?.[1];
    if (agentId === undefined) throw new Error("no agent id to resume");
    return {
      label: `send to ${agentId}`,
      reply: {
        kind: "tool",
        name: "SendMessage",
        input: {
          to: agentId,
          message: "SUBAGENT-CANARY look again",
          summary: "look again",
        },
      },
    } as const;
  }
  if (last.includes("[tool_result"))
    return {
      label: "tool result",
      reply: { kind: "text", text: "done." },
    } as const;
  if (last.includes("BG-OK-CANARY"))
    return { label: "bg ok", reply: bash("sleep 1; echo BG-OK", true) };
  if (last.includes("BG-FAIL-CANARY"))
    return { label: "bg fail", reply: bash("sleep 1; exit 3", true) };
  if (last.includes("BG-LONG-CANARY"))
    return { label: "bg long", reply: bash("sleep 600", true) };
  if (last.includes("BUSY-CANARY"))
    return { label: "busy: bg fail", reply: bash("sleep 1; exit 3", true) };
  if (last.includes("PAIR-CANARY"))
    return {
      label: "monitor beside a foreground command",
      reply: { kind: "tools", calls: [bash("echo FG-PAIR", false), MONITOR] },
    } as const;
  if (last.includes("MONITOR-CANARY"))
    return { label: "monitor", reply: MONITOR };
  if (last.includes("SYNC-AGENT-CANARY"))
    return {
      label: "sync agent",
      reply: {
        kind: "tool",
        name: "Agent",
        input: {
          description: "check things",
          prompt: "SUBAGENT-CANARY reply with one line",
          subagent_type: "general-purpose",
          run_in_background: false,
        },
      },
    } as const;
  if (last.includes("AGENT-CANARY"))
    return {
      label: "async agent",
      reply: {
        kind: "tool",
        name: "Agent",
        input: {
          description: "check things",
          prompt: "SUBAGENT-CANARY reply with one line",
          subagent_type: "general-purpose",
          run_in_background: true,
        },
      },
    } as const;
  if (last.includes("FOREGROUND-CANARY"))
    return { label: "foreground", reply: bash("echo FG", false) };
  return { label: "other", reply: { kind: "text", text: "noted." } } as const;
};

/** The one tool row of a call named `name`, as it stands now. */
const rowOf = (pair: Opened, name: string): ToolRow => {
  const rows = [...pair.tools.values()].filter((row) =>
    row.text.includes(name),
  );
  if (rows.length !== 1)
    throw new Error(`${rows.length} rows of ${name}, not one`);
  return rows[0] as ToolRow;
};

/** The index of the raw frame that ends the task of a launch: the terminal
 *  `task_updated` or the `task_notification`, whichever came first. */
const taskEndFrame = (
  frames: ReadonlyArray<{ kind: string; what: string }>,
): number =>
  frames.findIndex(
    (one) =>
      one.kind === "raw" &&
      (/^system task_updated patch=(completed|failed|killed)/.test(one.what) ||
        one.what.startsWith("system task_notification")),
  );

/** The statuses a row has had, in order (the timeline's `row` frames). */
const statusesOf = (
  frames: ReadonlyArray<{ kind: string; what: string }>,
  rowId: string,
): string[] =>
  frames
    .filter((one) => one.kind === "row" && one.what.startsWith(`${rowId} `))
    .map((one) => one.what.slice(rowId.length + 1));

describe.skipIf(!LIVE)(
  "the pinned adapter and the pinned CLI, with work that outlives its call",
  () => {
    const rig = liveRig(script);
    beforeAll(rig.start);
    afterEach(async (context) => {
      console.log(rig.timeline.printed(context.task.name));
      await rig.stopAll();
    });
    afterAll(rig.close);

    /** Send `text`, wait for its turn, and answer the background shell row. */
    const backgroundRow = async (pair: Opened, text: string) => {
      const turn = await pair.send(text);
      await until("the turn ends", () => pair.ended.has(turn), 60_000);
      expect(pair.ended.get(turn)?.outcome).toBe("ended");
      const row = [...pair.tools.values()].find(
        (one) => one.armed !== undefined,
      );
      if (row === undefined) throw new Error("no call was armed");
      return { turn, row };
    };

    test(
      "a background command that exits 0 runs from its launch and completes when it ends",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const { row } = await backgroundRow(pair, "BG-OK-CANARY run it");
        await until(
          "the task ends",
          () => pair.tools.get(row.id)?.armed?.ended !== null,
          30_000,
        );
        const ended = pair.tools.get(row.id);
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "in_progress",
          "completed",
        ]);
        // The description is the one the call was armed with — the `Bash`
        // tool's own `description`, which Claude Code's `task_started` carries.
        expect(ended?.armed).toMatchObject({
          description: "the command",
          ended: "completed",
        });
        // Claude Code's sentence about the end. It comes with the task's
        // notice, which may follow the update that settled the call.
        await until(
          "Claude Code's sentence lands",
          () => JSON.stringify(pair.tools.get(row.id)).includes("exit code 0"),
          30_000,
        );
      },
      DEADLINE,
    );

    test(
      "a background command that exits 3 fails, in Claude Code's word and with its exit code",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const { row } = await backgroundRow(pair, "BG-FAIL-CANARY run it");
        await until(
          "the task ends",
          () => pair.tools.get(row.id)?.armed?.ended !== null,
          30_000,
        );
        const ended = pair.tools.get(row.id);
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "in_progress",
          "failed",
        ]);
        expect(ended?.armed?.ended).toBe("failed");
        // Claude Code's sentence about the end, which is where the code is.
        // It comes with the task's notice, which may follow the update that
        // settled the call.
        await until(
          "Claude Code's sentence lands",
          () => JSON.stringify(pair.tools.get(row.id)).includes("exit code 3"),
          30_000,
        );
      },
      DEADLINE,
    );

    test(
      "a background command that exits 3 while its turn is still busy keeps its exit code",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("BUSY-CANARY run them");
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        const row = [...pair.tools.values()].find(
          (one) => one.armed !== undefined,
        );
        if (row === undefined) throw new Error("no call was armed");
        await until(
          "the task ends",
          () => (pair.tools.get(row.id)?.armed?.ended ?? null) !== null,
          30_000,
        );
        // The background command ended while the foreground one still ran:
        // before the foreground call's result came.
        const foreground = [...pair.tools.values()].find(
          (one) => one.id !== row.id,
        );
        if (foreground === undefined) throw new Error("no foreground call");
        const foregroundDone = rig.timeline.at(
          (one) =>
            one.kind === "raw" &&
            one.what.includes(
              `results=[${foreground.id.replace(/^tool:/, "")}]`,
            ),
        );
        expect(taskEndFrame(rig.timeline.frames)).toBeGreaterThan(-1);
        expect(taskEndFrame(rig.timeline.frames)).toBeLessThan(foregroundDone);
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "in_progress",
          "failed",
        ]);
        expect(pair.tools.get(row.id)?.armed?.ended).toBe("failed");
        await until(
          "the exit-code sentence lands",
          () => JSON.stringify(pair.tools.get(row.id)).includes("exit code 3"),
          30_000,
        );
      },
      DEADLINE,
    );

    test(
      "an armed Monitor runs from its launch and ends with its command",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("MONITOR-CANARY watch it");
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        expect(pair.ended.get(turn)?.outcome).toBe("ended");
        const row = rowOf(pair, "Monitor");
        await until(
          "the watch ends",
          () => (pair.tools.get(row.id)?.armed?.ended ?? null) !== null,
          30_000,
        );
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "in_progress",
          "completed",
        ]);
        expect(pair.tools.get(row.id)?.armed).toMatchObject({
          description: "watch for the tick",
          ended: "completed",
        });
        // Settled by the task's end, not by the line the command printed.
        const settledAt = rig.timeline.at(
          (one) => one.kind === "row" && one.what === `${row.id} completed`,
        );
        expect(taskEndFrame(rig.timeline.frames)).toBeGreaterThan(-1);
        expect(settledAt).toBeGreaterThan(taskEndFrame(rig.timeline.frames));
      },
      DEADLINE,
    );

    test(
      "a Monitor armed beside a foreground command in one reply runs until its watch ends",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("PAIR-CANARY watch it");
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        expect(pair.ended.get(turn)?.outcome).toBe("ended");
        const watch = rowOf(pair, "Monitor");
        const foreground = [...pair.tools.values()].find(
          (one) => one.id !== watch.id,
        );
        if (foreground === undefined) throw new Error("no foreground call");
        await until(
          "the watch ends",
          () => (pair.tools.get(watch.id)?.armed?.ended ?? null) !== null,
          30_000,
        );
        expect(statusesOf(rig.timeline.frames, watch.id)).toEqual([
          "pending",
          "in_progress",
          "completed",
        ]);
        expect(pair.tools.get(watch.id)?.armed?.ended).toBe("completed");
        expect(statusesOf(rig.timeline.frames, foreground.id)).toEqual([
          "pending",
          "completed",
        ]);
        expect(pair.tools.get(foreground.id)?.armed).toBeUndefined();
      },
      DEADLINE,
    );

    test(
      "an asynchronous agent's report lands on the call that spawned it, and is nobody's message",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("AGENT-CANARY send one out");
        await until(
          "the report is filed",
          () =>
            [...pair.tools.values()].some((one) =>
              (one.armed?.report ?? "").includes("REPORT-CANARY"),
            ),
          60_000,
        );
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        const spawning = [...pair.tools.values()].find(
          (one) => one.spawned !== undefined,
        );
        expect(spawning?.armed?.report).toContain("REPORT-CANARY");
        expect(spawning?.armed?.ended).toBe("completed");
        // NOBODY'S MESSAGE: the only person rows are the one this case sent.
        const people = pair.harness
          .rows()
          .filter((one) => one.kind === "user")
          .map((one) => ("text" in one ? one.text : ""));
        expect(people).toEqual(["AGENT-CANARY send one out"]);
      },
      DEADLINE,
    );

    test(
      "an asynchronous agent woken again by SendMessage runs its spawning call again",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const first = await pair.send("AGENT-CANARY send one out");
        await until("the first turn ends", () => pair.ended.has(first), 60_000);
        const spawning = () =>
          [...pair.tools.values()].find((one) => one.spawned !== undefined);
        await until(
          "the agent settles",
          () => (spawning()?.armed?.ended ?? null) !== null,
          60_000,
        );
        const id = spawning()?.id;
        if (id === undefined) throw new Error("no agent was sent out");
        const again = await pair.send("RESUME-CANARY ask it again");
        await until(
          "the second turn ends",
          () => pair.ended.has(again),
          60_000,
        );
        await until(
          "the spawning call settles again",
          () =>
            statusesOf(rig.timeline.frames, id).filter(
              (one) => one === "completed",
            ).length === 2,
          60_000,
        );
        expect(statusesOf(rig.timeline.frames, id)).toEqual([
          "pending",
          "in_progress",
          "completed",
          "in_progress",
          "completed",
        ]);
        expect(pair.tools.get(id)?.armed?.ended).toBe("completed");
        // The call that woke it completes at its result, with nothing armed.
        const woke = [...pair.tools.values()].filter((one) => one.id !== id);
        expect(woke).toHaveLength(1);
        const send = woke[0] as ToolRow;
        expect(statusesOf(rig.timeline.frames, send.id)).toEqual([
          "pending",
          "completed",
        ]);
        expect(send.armed).toBeUndefined();
      },
      DEADLINE,
    );

    test(
      "a foreground command completes at its result, with nothing armed",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("FOREGROUND-CANARY run it");
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        const row = [...pair.tools.values()][0];
        if (row === undefined) throw new Error("no call");
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "completed",
        ]);
        expect(row.armed).toBeUndefined();
      },
      DEADLINE,
    );

    test(
      "a synchronous agent completes at its result, with nothing armed",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const turn = await pair.send("SYNC-AGENT-CANARY ask one");
        await until("the turn ends", () => pair.ended.has(turn), 60_000);
        const row = [...pair.tools.values()].find(
          (one) => one.spawned !== undefined,
        );
        if (row === undefined) throw new Error("no agent was sent out");
        expect(statusesOf(rig.timeline.frames, row.id)).toEqual([
          "pending",
          "completed",
        ]);
        expect(row.armed).toBeUndefined();
      },
      DEADLINE,
    );

    test(
      "a turn ends normally while its background call still runs",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const { turn, row } = await backgroundRow(
          pair,
          "BG-LONG-CANARY run it",
        );
        // Ended, not failed as a turn with a call that never returned.
        expect(pair.ended.get(turn)?.outcome).toBe("ended");
        expect(pair.tools.get(row.id)?.status).toBe("in_progress");
        expect(pair.tools.get(row.id)?.armed?.ended).toBeNull();
      },
      DEADLINE,
    );
  },
);

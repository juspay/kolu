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
 *   3. an armed `Monitor` runs from its launch and ends with its command;
 *   4. an asynchronous agent's report lands on the call that spawned it, and
 *      no message of a person's is made of it;
 *   5. a foreground shell command and a synchronous agent complete at their
 *      result, with nothing armed;
 *   6. a turn that ends while a background call still runs ends normally.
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
  /BG-OK-CANARY|BG-FAIL-CANARY|BG-LONG-CANARY|MONITOR-CANARY|SYNC-AGENT-CANARY|AGENT-CANARY|FOREGROUND-CANARY|SUBAGENT-CANARY|\[tool_result|task-notification/;

const script = ({ messages }: Asked) => {
  const first = messages[0] ?? "";
  const last = messages.findLast((one) => MARKS.test(one)) ?? "";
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
  if (last.includes("MONITOR-CANARY"))
    return {
      label: "monitor",
      reply: {
        kind: "tool",
        name: "Monitor",
        input: {
          command: "sleep 1; echo TICK",
          description: "watch for the tick",
        },
      },
    } as const;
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
const rowOf = (pair: Opened, name: string): ToolRow | undefined =>
  [...pair.tools.values()].find((row) => row.text.includes(name));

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
        expect(JSON.stringify(ended)).toContain("exit code 3");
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
        const row = rowOf(pair, "Monitor") ?? [...pair.tools.values()][0];
        if (row === undefined) throw new Error("no Monitor call");
        await until(
          "the watch ends",
          () =>
            pair.tools.get(row.id)?.armed?.ended !== null &&
            pair.tools.get(row.id)?.armed !== undefined,
          30_000,
        );
        expect(statusesOf(rig.timeline.frames, row.id).slice(0, 2)).toEqual([
          "pending",
          "in_progress",
        ]);
        expect(pair.tools.get(row.id)?.armed?.description).toBe(
          "watch for the tick",
        );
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

/**
 * THE REAL PAIR, STOPPED WITH A MESSAGE QUEUED, AND TOLD `/clear` — two things
 * the Conductor's docs promise a person from adapter 0.117.1, measured on the
 * adapter `KOLU_ACP_AGENT` names and the `claude` it drives, against a fake
 * Messages API (`livePair.testlib.ts`):
 *
 *   1. **Stop** with a message queued behind the running turn cancels both:
 *      each is answered `cancelled`, the queued message's row is marked
 *      `delivery: "cancelled"`, and no turn of the model ever reads the
 *      queued message: a prompt sent after the cancel is answered, and a
 *      queued prompt that ran would have been answered before it (measured
 *      at 0.81.2, the queued prompt still ran after the cancel; at 0.117.1 it
 *      does not — upstream PR 1228, in 0.86.0). Claude Code's title aside,
 *      sent when the message is queued, does read its words; that is not a
 *      turn;
 *   2. a typed `/clear` after a first turn is refused with the adapter's
 *      sentence, the session stays the same, and the next message is
 *      answered.
 *
 * Every wait is on a frame, with a deadline. Opt-in (`KOLU_ACP_LIVE=1`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { type Asked, LIVE, liveRig, until } from "./livePair.testlib.ts";

const DEADLINE = 120_000;

const MARKS =
  /HOLD-CANARY|QUEUED-CANARY|FIRST-CANARY|AFTER-CANARY|\[tool_result|task-notification/;

/** Whether any turn's request ever brought the queued message's words (the
 *  CLI's asides, a title, never reach the script). */
let queuedReachedATurn = false;

const script = ({ messages }: Asked) => {
  if (messages.some((one) => one.includes("QUEUED-CANARY")))
    queuedReachedATurn = true;
  const last = messages.findLast((one) => MARKS.test(one)) ?? "";
  if (last.includes("[tool_result"))
    return {
      label: "tool result",
      reply: { kind: "text", text: "done." },
    } as const;
  if (last.includes("HOLD-CANARY"))
    return {
      label: "held by a foreground command",
      reply: {
        kind: "tool",
        name: "Bash",
        input: {
          // Not a bare `sleep`: Claude Code blocks a long one.
          command: "timeout 60 tail -f /dev/null; echo HELD",
          description: "hold the turn",
        },
      },
    } as const;
  if (last.includes("QUEUED-CANARY"))
    return {
      label: "THE QUEUED MESSAGE",
      reply: { kind: "text", text: "BANANA" },
    } as const;
  if (last.includes("FIRST-CANARY"))
    return {
      label: "first",
      reply: { kind: "text", text: "hello back" },
    } as const;
  if (last.includes("AFTER-CANARY"))
    return {
      label: "after the clear",
      reply: { kind: "text", text: "still here" },
    } as const;
  return { label: "other", reply: { kind: "text", text: "noted." } } as const;
};

describe.skipIf(!LIVE)(
  "the pinned adapter and the pinned CLI, stopped and cleared",
  () => {
    const rig = liveRig(script);
    beforeAll(rig.start);
    afterEach(async (context) => {
      console.log(rig.timeline.printed(context.task.name));
      await rig.stopAll();
    });
    afterAll(rig.close);

    test(
      "Stop cancels the running turn and the message queued behind it, which no turn reads",
      async () => {
        rig.timeline.restart();
        queuedReachedATurn = false;
        const frames = () => rig.timeline.frames;
        const pair = await rig.pair();
        const held = await pair.send("HOLD-CANARY run it");
        await until(
          "the foreground command runs",
          () =>
            frames().some(
              (one) =>
                one.kind === "raw" &&
                one.what.startsWith("system task_started"),
            ),
          60_000,
        );
        const queued = await pair.send("QUEUED-CANARY say BANANA");
        const sentAt = rig.timeline.at((one) =>
          one.what.startsWith("sent QUEUED-CANARY"),
        );
        await until(
          "the adapter queues the message",
          () =>
            frames()
              .slice(sentAt)
              .some(
                (one) =>
                  one.kind === "raw" &&
                  one.what.startsWith("command_lifecycle queued"),
              ),
          30_000,
        );
        rig.timeline.record("test", "cancel");
        await pair.harness.cancel();
        await until(
          "both turns end",
          () => pair.ended.has(held) && pair.ended.has(queued),
          60_000,
        );
        expect(pair.ended.get(held)?.outcome).toBe("cancelled");
        expect(pair.ended.get(queued)?.outcome).toBe("cancelled");
        // THE QUEUED MESSAGE'S ROW SAYS NOTHING RAN IT; the held one ran.
        const rows = pair.harness.rows();
        expect(rows.find((one) => one.id === queued)).toMatchObject({
          delivery: "cancelled",
        });
        expect(rows.find((one) => one.id === held)).not.toHaveProperty(
          "delivery",
        );
        // ONE MORE PROMPT, answered: the agent answers in order, so a queued
        // prompt that ran after the cancel would have been answered first.
        const after = await pair.send("AFTER-CANARY are you there");
        await until("the next turn ends", () => pair.ended.has(after), 60_000);
        expect(pair.ended.get(after)?.outcome).toBe("ended");
        expect(queuedReachedATurn).toBe(false);
      },
      DEADLINE,
    );

    test(
      "a typed /clear is refused with the adapter's sentence, the session stays, and the next message is answered",
      async () => {
        rig.timeline.restart();
        const pair = await rig.pair();
        const first = await pair.send("FIRST-CANARY hello");
        await until("the first turn ends", () => pair.ended.has(first), 60_000);
        const session = pair.harness.state().sessionId;
        expect(session).not.toBeNull();
        const clear = await pair.send("/clear");
        await until("the /clear ends", () => pair.ended.has(clear), 60_000);
        expect(pair.ended.get(clear)?.outcome).toBe("refused");
        expect(pair.ended.get(clear)?.why).toContain(
          "Start a new session to clear the context",
        );
        expect(pair.harness.state().sessionId).toBe(session);
        const after = await pair.send("AFTER-CANARY are you there");
        await until("the next turn ends", () => pair.ended.has(after), 60_000);
        expect(pair.ended.get(after)?.outcome).toBe("ended");
        expect(
          pair.harness
            .rows()
            .some(
              (one) =>
                one.kind === "agent" &&
                "text" in one &&
                one.text.includes("still here"),
            ),
        ).toBe(true);
        expect(pair.harness.state().sessionId).toBe(session);
      },
      DEADLINE,
    );
  },
);

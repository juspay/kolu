/**
 * A FAILED CALL SAYS WHY ONCE.
 *
 * The adapter reports a call twice: the arming frame carries its arguments, the
 * settling frame its answer — and for a failed call that answer is the error,
 * which the call's content already carries as the reason the card shows. So
 * the folded JSON under a failed call is what was ASKED, never the error again.
 */

import { describe, expect, it } from "vitest";
import { type FixtureRow, published } from "./rows.testlib.ts";
import { isTaskOut, Transcript, toolKey } from "./transcript";

/** A CONVERSATION LIKE KOLU'S CONDUCTOR'S, spelled in the fixture product's
 *  own rows ({@link ./rows.testlib.ts}): a turn the host started is a delivery
 *  like a person's, the break between two conversations is a row, and a wipe
 *  lets the counters run on because this product's `seq` is written to a
 *  store. */
const conversation = (from = 0): Transcript<FixtureRow> =>
  new Transcript<FixtureRow>({
    from,
    deliverable: (row) => row.kind === "user" || row.kind === "rung",
    countersSurviveClear: true,
    breakKind: "divider",
  });

const ASKED = JSON.stringify({ command: "false" }, null, 2);
const ANSWER = JSON.stringify("exit 1", null, 2);

const detailOf = (rows: ReadonlyArray<FixtureRow>): string | undefined => {
  const row = rows.find((one) => one.kind === "tool");
  return row?.kind === "tool" ? row.detail : undefined;
};

/** What the class minted, decoded the way a server decodes it — strictly, so
 *  a field the contract does not declare is red here (`./rows.testlib.ts`). */
const rowsOf = (
  transcript: Transcript<FixtureRow>,
): ReadonlyArray<FixtureRow> => transcript.rows().map(published);

/** Both halves, as the fold shows them: what was asked, then what came back. */
const BOTH = `${ASKED}\n\n${ANSWER}`;

/** One call, armed with its arguments, then settled with `status` and its
 *  answer alone — the two frames every adapter sends, neither repeating the
 *  other's half. */
const settling = (
  status: "completed" | "failed",
  progress: string | undefined,
): Transcript<FixtureRow> => {
  const transcript = conversation();
  transcript.tool("c1", { title: "Bash", status: "in_progress", asked: ASKED });
  transcript.tool("c1", { status, answered: ANSWER, progress });
  return transcript;
};
const settle = (
  status: "completed" | "failed",
  progress: string | undefined,
): ReadonlyArray<FixtureRow> => rowsOf(settling(status, progress));

describe("the folded JSON of a call", () => {
  it("is what was asked once the call FAILED with a reason", () => {
    expect(detailOf(settle("failed", "```\nexit 1\n```"))).toBe(ASKED);
  });

  it("is both halves for a failure that said nothing else", () => {
    // Its answer is then the only place the error is.
    expect(detailOf(settle("failed", undefined))).toBe(BOTH);
  });

  it("keeps what was asked when the answer arrives on a frame of its own", () => {
    expect(detailOf(settle("completed", "done"))).toBe(BOTH);
  });

  it("keeps both through a frame that says only a status", () => {
    const transcript = settling("completed", "done");
    transcript.tool("c1", { status: "completed", progress: "done again" });
    expect(detailOf(rowsOf(transcript))).toBe(BOTH);
  });

  it("takes arguments stated again in place of the earlier ones", () => {
    const transcript = settling("completed", "done");
    const again = JSON.stringify({ command: "true" }, null, 2);
    transcript.tool("c1", { asked: again });
    expect(detailOf(rowsOf(transcript))).toBe(`${again}\n\n${ANSWER}`);
  });
});

describe("the folded JSON of a call whose answer the product draws", () => {
  const OTHER = JSON.stringify("exit 2", null, 2);
  const AGAIN = JSON.stringify({ command: "true" }, null, 2);

  const toolOf = (transcript: Transcript<FixtureRow>) =>
    rowsOf(transcript).find((one) => one.kind === "tool");

  /** The four shapes a failed call comes in, each reported once with the
   *  product's saying on every frame and once without. */
  const failing = (
    drawsAnswer: true | undefined,
    asked: string | undefined,
    progress: string | undefined,
  ): string | undefined => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked,
      drawsAnswer,
    });
    transcript.tool("c1", {
      status: "failed",
      answered: ANSWER,
      progress,
      drawsAnswer,
    });
    return detailOf(rowsOf(transcript));
  };

  it("is what was asked when both frames say it", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
      drawsAnswer: true,
    });
    transcript.tool("c1", {
      status: "completed",
      answered: ANSWER,
      drawsAnswer: true,
    });
    expect(detailOf(rowsOf(transcript))).toBe(ASKED);
  });

  it("is what was asked once it is said late, after both halves folded", () => {
    const transcript = settling("completed", "done");
    expect(detailOf(rowsOf(transcript))).toBe(BOTH);
    transcript.tool("c1", { answered: OTHER, drawsAnswer: true });
    expect(detailOf(rowsOf(transcript))).toBe(ASKED);
  });

  it("holds through later frames that say nothing about it", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
      drawsAnswer: true,
    });
    transcript.tool("c1", {
      status: "completed",
      answered: ANSWER,
      drawsAnswer: true,
    });
    transcript.tool("c1", { status: "completed" });
    transcript.tool("c1", { extra: { server: "x" } });
    const row = toolOf(transcript);
    expect(row?.kind === "tool" ? row.detail : null).toBe(ASKED);
    expect(row?.kind === "tool" ? row.server : null).toBe("x");
  });

  it("keeps a product field written before it was said", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
    });
    transcript.tool("c1", { extra: { server: "x" } });
    transcript.tool("c1", {
      status: "completed",
      answered: ANSWER,
      drawsAnswer: true,
    });
    const row = toolOf(transcript);
    expect(row?.kind === "tool" ? row.detail : null).toBe(ASKED);
    expect(row?.kind === "tool" ? row.server : null).toBe("x");
  });

  it("takes arguments stated again after the answer, alone", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
      drawsAnswer: true,
    });
    transcript.tool("c1", {
      status: "completed",
      answered: ANSWER,
      drawsAnswer: true,
    });
    transcript.tool("c1", { asked: AGAIN, drawsAnswer: true });
    expect(detailOf(rowsOf(transcript))).toBe(AGAIN);
  });

  it("is nothing for a call that never stated its arguments", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "completed",
      answered: ANSWER,
    });
    expect(detailOf(rowsOf(transcript))).toBe(ANSWER);
    transcript.tool("c1", { answered: ANSWER, drawsAnswer: true });
    const row = toolOf(transcript);
    expect(row !== undefined && "detail" in row).toBe(false);
  });

  it("is exactly a nobody-draws fold once the call FAILED", () => {
    const reason = "```\nexit 1\n```";
    for (const [asked, progress] of [
      [ASKED, reason],
      [ASKED, undefined],
      [undefined, reason],
      [undefined, undefined],
    ] as const) {
      expect(failing(true, asked, progress)).toBe(
        failing(undefined, asked, progress),
      );
    }
    expect(failing(true, ASKED, reason)).toBe(ASKED);
    expect(failing(true, ASKED, undefined)).toBe(BOTH);
  });

  it("is what was asked again when a failed call runs again", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
      drawsAnswer: true,
    });
    transcript.tool("c1", { status: "failed", answered: ANSWER });
    expect(detailOf(rowsOf(transcript))).toBe(BOTH);
    transcript.tool("c1", { status: "in_progress" });
    expect(detailOf(rowsOf(transcript))).toBe(ASKED);
  });

  it("is not news when a frame of a call that stated its halves comes again", () => {
    const transcript = conversation();
    const settled = {
      title: "Bash",
      status: "completed",
      asked: ASKED,
      answered: ANSWER,
      locations: ["notes.md:3"],
      drawsAnswer: true,
    } as const;
    transcript.tool("c1", settled);
    expect(transcript.tool("c1", structuredClone(settled)).upserts).toEqual([]);
  });

  it("is forgotten with the conversation", () => {
    const transcript = conversation();
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
      drawsAnswer: true,
    });
    transcript.clear([]);
    transcript.tool("c1", {
      title: "Bash",
      status: "in_progress",
      asked: ASKED,
    });
    transcript.tool("c1", { status: "completed", answered: ANSWER });
    expect(detailOf(rowsOf(transcript))).toBe(BOTH);
  });
});

describe("the wipe", () => {
  /** One call, reported exactly as it was reported before — which is what an
   *  agent does in its NEXT conversation: call ids are numbered inside a
   *  session and the next session starts at one again. */
  const armed = {
    title: "Bash",
    status: "completed",
    detail: ASKED,
    asked: ASKED,
  } as const;

  it("removes its own rows and the ones the caller is holding", () => {
    const transcript = conversation();
    transcript.tool("c1", armed);
    const wiped = transcript.clear(["user:1"]);

    // The caller's `user:1` is a row this instance never minted — read back
    // out of a store at boot, or minted by the harness this one replaced —
    // and one wipe has to empty both ends of one conversation.
    expect(wiped.removes).toEqual(["tool:c1", "user:1"]);
    expect(rowsOf(transcript)).toEqual([]);
  });

  it("forgets the calls, so the next conversation's are reported again", () => {
    // THE DEFECT THIS PINS. The rows were emptied at the CALLER and
    // everything kept beside them here — the picked name, the arguments, the
    // deaths announced, the calls a turn walked away from — stood. So the
    // next conversation's first call was "a repeat" of a row nobody was
    // holding any more: no upsert, and a panel a person had just emptied
    // stayed empty through a turn that really ran.
    const transcript = conversation();
    transcript.tool("c1", armed);
    transcript.clear([]);

    expect(transcript.tool("c1", armed).upserts.map((row) => row.id)).toEqual([
      "tool:c1",
    ]);
    expect(rowsOf(transcript).map((row) => row.id)).toEqual(["tool:c1"]);
  });

  it("mints PAST the conversation it deleted", () => {
    // The counters do not go back: a row minted after the wipe must not sort
    // above — or collide with — one a reader is still holding.
    const transcript = conversation();
    transcript.tool("c1", armed);
    const before = rowsOf(transcript)[0]?.seq ?? 0;
    transcript.clear([]);
    transcript.tool("c1", armed);
    expect(rowsOf(transcript)[0]?.seq).toBeGreaterThan(before);
  });

  it("leaves nothing for a break to divide", () => {
    // A `— NEW SESSION —` over an empty transcript is a rule drawn between
    // nothing and nothing, whether the emptiness is a fresh conversation's or
    // a wiped one's.
    const transcript = conversation();
    transcript.tool("c1", armed);
    transcript.clear([]);
    // The class answers the QUESTION the guard is made of; that no divider is
    // minted over an empty transcript is pinned by `harness.test.ts`'s
    // "a break minted for a fresh session that will not open comes back out" and
    // its neighbours, which drive the conversation-side helper that asks this.
    expect(transcript.endsWithBreak()).toBe(true);
  });
});

describe("a refusal's mark, and how it comes off", () => {
  /** The refusal mark a person's own words can carry: which sign-in would fix
   *  it. */
  const signInOf = (row: FixtureRow | undefined): string | undefined =>
    row?.kind === "user" ? row.signIn : undefined;

  it("comes off when the message goes after all", () => {
    // THE DOOR A REFUSED MESSAGE OFFERS MUST NOT OUTLIVE THE REFUSAL: a row
    // that says "sign in to send this" about a message the agent already has
    // is the panel asking for something nobody needs.
    const transcript = conversation();
    const { key } = transcript.user("hello", {});
    transcript.refused(key, { signIn: "signed-out" });
    expect(signInOf(rowsOf(transcript)[0])).toBe("signed-out");

    transcript.sent(key);
    expect(signInOf(rowsOf(transcript)[0])).toBeUndefined();
    // ... and the delivery mark itself goes with it.
    expect(rowsOf(transcript)[0]).not.toHaveProperty("delivery");
  });

  it("comes off when nothing came back either", () => {
    const transcript = conversation();
    const { key } = transcript.user("hello", {});
    transcript.refused(key, { signIn: "account" });
    transcript.unanswered(key);
    expect(signInOf(rowsOf(transcript)[0])).toBeUndefined();
  });

  it("comes off when a later refusal has no reason of its own", () => {
    // The SECOND refusal knows only that the agent said no. Whatever reason the
    // first one had has stopped being the truth.
    const transcript = conversation();
    const { key } = transcript.user("hello", {});
    transcript.refused(key, { signIn: "signed-out" });
    transcript.refused(key);
    expect(signInOf(rowsOf(transcript)[0])).toBeUndefined();
  });

  it("is not written onto a row that cannot carry one", () => {
    // A notice is not the delivery of a turn, so it has no `delivery` and no
    // sign-in door. Marking it would be a field no product's schema declares.
    const transcript = conversation();
    const { key } = transcript.write({
      kind: "notice",
      text: "the turn was cancelled",
    });
    expect(transcript.refused(key, { signIn: "signed-out" }).upserts).toEqual(
      [],
    );
    expect(rowsOf(transcript)[0]).not.toHaveProperty("delivery");
  });
});

/**
 * SIX THINGS A CHAT LIKE KOLU'S DOES DIFFERENTLY NOW, each pinned here.
 *
 * The class took olai's behaviour wherever the two originals differed without a
 * reason to keep both, and every difference below is a change a person can see.
 * They are asserted against a row union with kolu's own SHAPE (via
 * {@link published}), so the behaviour is the class's to keep — not a side
 * effect of olai's row type.
 */
describe("what changed for a chat like kolu's", () => {
  it("says a failed subagent ended, when nothing else would say it", () => {
    // A SYNCHRONOUS subagent arms no task, so its own status is the whole of
    // what happened — and its calls are filed under it, so the row that failed
    // is the only trace. One line at the bottom, and the row keeps its ending.
    const transcript = conversation();
    transcript.tool("call-1", {
      title: "survey the package",
      status: "in_progress",
      spawned: { kind: "Explore" },
    });
    transcript.say("meanwhile I keep reading");
    transcript.tool("call-1", { status: "failed" });

    const rows = rowsOf(transcript);
    expect(rows[rows.length - 1]).toMatchObject({
      kind: "notice",
      text: "the agent “survey the package” ended (failed)",
    });
  });

  it("says a death in the harness's own words, and lets a later sentence replace them", () => {
    // A background shell's exit code arrives on the frame AFTER the one that
    // ends the task, and it is the sentence a person needs. The first line is
    // refined rather than a second row minted.
    const transcript = conversation();
    transcript.tool("call-1", {
      title: "watch the build",
      status: "in_progress",
      armed: {
        task: "t1",
        description: "watch the build",
        ended: null,
        report: null,
      },
    });
    transcript.tool("call-1", {
      armed: {
        task: "t1",
        description: "watch the build",
        ended: "failed",
        report: null,
      },
    });
    expect(rowsOf(transcript).at(-1)).toMatchObject({
      kind: "notice",
      text: "the background task “watch the build” ended (failed)",
    });

    transcript.tool("call-1", {
      status: "failed",
      progress: 'Background command "bun test" failed with exit code 3',
    });
    const notices = rowsOf(transcript).filter((row) => row.kind === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      text: 'Background command "bun test" failed with exit code 3',
    });
  });

  it("names an undescribed subagent by its row's title", () => {
    // The adapter titles a subagent call with the TOOL's name, so four of them
    // read *the agent "Task" ended* — a line that says something went wrong and
    // refuses to say which. The row's own title is the name a reader knows.
    const transcript = conversation();
    transcript.tool("a", {
      title: "count the markdown files",
      status: "in_progress",
      spawned: { said: null, kind: "Task" },
    });
    transcript.tool("a", { status: "failed" });
    expect(rowsOf(transcript).at(-1)).toMatchObject({
      text: "the agent “count the markdown files” ended (failed)",
    });
  });

  it("does not end the paragraph for a frame that only reports a known task's life", () => {
    // The call was made an hour ago; this frame is the harness reporting its
    // end. Cutting the answer in half around a notice is one paragraph drawn as
    // two, with the notice wedged between.
    const transcript = conversation();
    transcript.tool("call-1", {
      title: "watch the build",
      status: "in_progress",
      armed: {
        task: "t1",
        description: "watch the build",
        ended: null,
        report: null,
      },
    });
    transcript.say("the first half, ");
    transcript.tool("call-1", {
      armed: {
        task: "t1",
        description: "watch the build",
        ended: "completed",
        report: null,
      },
    });
    transcript.say("and the second");

    const said = rowsOf(transcript).filter((row) => row.kind === "agent");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({
      text: "the first half, and the second",
      streaming: true,
    });
  });

  it("shows a call's id when the agent never named it", () => {
    // A row with no title at all was a nameless card; the id at least says
    // WHICH call it is.
    const transcript = conversation();
    transcript.tool("toolu_01", { status: "in_progress" });
    expect(rowsOf(transcript)[0]).toMatchObject({
      kind: "tool",
      text: "toolu_01",
    });
  });

  it("keeps a failed call's answer as its detail when no arguments were recorded", () => {
    // The answer is then the only place the error is. With the arguments
    // recorded (the case at the top of this file) the detail is what was ASKED.
    const transcript = conversation();
    transcript.tool("call-1", { status: "in_progress", detail: ANSWER });
    transcript.tool("call-1", { status: "failed", progress: "it broke" });
    expect(detailOf(rowsOf(transcript))).toBe(ANSWER);
  });
});

/**
 * A CALL THE AGENT WALKED AWAY FROM, on this chat's own rows. The mark is the
 * one thing a reader cannot see for itself — the status stays whatever the
 * agent last said — and it has to survive the strict decode of a product that
 * is not olai: a field the harness writes and the product's contract does not
 * declare is a card the browser never draws.
 */
describe("a call still out when the turn ends", () => {
  it("is marked, with the status the agent left on it", () => {
    const transcript = conversation();
    transcript.tool("call-1", { title: "Bash", status: "in_progress" });
    transcript.settle();

    expect(rowsOf(transcript)[0]).toMatchObject({
      kind: "tool",
      status: "in_progress",
      stranded: true,
    });
  });

  it("carries no mark once it has come back", () => {
    const transcript = conversation();
    transcript.tool("call-1", { title: "Bash", status: "in_progress" });
    transcript.tool("call-1", { status: "completed" });
    transcript.settle();

    const row = rowsOf(transcript)[0];
    expect(row?.kind === "tool" ? row.stranded : "not a tool row").toBe(
      undefined,
    );
  });
});

/**
 * THE ONE RULE BOTH PRODUCTS ASK — exported beside the class because each of
 * them was spelling it, and a rail that goes out under a clock that goes on
 * counting is what two spellings look like on a screen.
 */
describe("whether a background task is still out", () => {
  const row = (over: {
    armed?: {
      task: string;
      description: null;
      ended: string | null;
      report: null;
    };
    status?: "pending" | "in_progress" | "completed" | "failed";
    stranded?: true;
  }) => ({
    armed: {
      task: "t1",
      description: null,
      ended: null,
      report: null,
    } as const,
    status: "in_progress" as const,
    ...over,
  });

  it("is out while nothing has said an ending", () => {
    expect(isTaskOut(row({}))).toBe(true);
  });

  it("is not out once the harness said how it ended", () => {
    expect(
      isTaskOut(
        row({
          armed: {
            task: "t1",
            description: null,
            ended: "completed",
            report: null,
          },
        }),
      ),
    ).toBe(false);
  });

  it("is not out once the CALL is over, whatever the task said", () => {
    // A cancelled turn resolves what it left outstanding, and a task whose
    // call is over is not a task anybody will hear about again.
    expect(isTaskOut(row({ status: "completed" }))).toBe(false);
    expect(isTaskOut(row({ status: "failed" }))).toBe(false);
  });

  it("is not out on a row the turn walked away from", () => {
    // The mark says nothing is ever going to report on this call, which is
    // the same thing as the task no longer being out.
    expect(isTaskOut(row({ stranded: true }))).toBe(false);
  });

  it("is nothing at all for a call that armed no task", () => {
    expect(isTaskOut({ status: "in_progress" })).toBe(false);
  });
});

/**
 * A HELPER AGENT WHOSE END IS SAID ON ITS OWN CHANNEL — a child session's card,
 * which its own `childEnded` closes. A turn ending says nothing about it, nor
 * about the calls made inside it while it is still out.
 */
describe("a call that outlives its turn", () => {
  const CARD = "acp-agent:kid";
  const sendOut = (transcript: Transcript<FixtureRow>): void => {
    transcript.tool(CARD, {
      title: "Explorer",
      status: "in_progress",
      spawned: { kind: "Explorer", said: "look around" },
      outlivesTurn: true,
    });
  };
  const inside = (transcript: Transcript<FixtureRow>): void => {
    transcript.tool("inner", {
      title: "Read",
      status: "in_progress",
      parent: toolKey(CARD),
    });
  };
  const tool = (
    transcript: Transcript<FixtureRow>,
    id: string,
  ): FixtureRow | undefined =>
    rowsOf(transcript).find((row) => row.id === toolKey(id));
  const strandedOf = (row: FixtureRow | undefined): boolean | undefined =>
    row?.kind === "tool" ? row.stranded : undefined;
  const notices = (transcript: Transcript<FixtureRow>): ReadonlyArray<string> =>
    rowsOf(transcript).flatMap((row) =>
      row.kind === "notice" ? [row.text] : [],
    );

  it("survives the turn's end and the next turn's start, and stays on the strip", () => {
    const transcript = conversation();
    sendOut(transcript);
    transcript.settle();
    transcript.begins();

    expect(strandedOf(tool(transcript, CARD))).toBeUndefined();
    expect(notices(transcript)).toEqual([]);
    expect(transcript.watching()).toMatchObject([
      { row: toolKey(CARD), kind: "agent", name: "look around" },
    ]);

    transcript.tool(CARD, { status: "completed" });
    expect(transcript.watching()).toEqual([]);
    expect(notices(transcript)).toEqual([]);
  });

  it("keeps the calls made inside it while it runs, and strands them when it ends first", () => {
    const transcript = conversation();
    sendOut(transcript);
    inside(transcript);
    transcript.settle();
    transcript.begins();
    expect(strandedOf(tool(transcript, "inner"))).toBeUndefined();

    const ended = transcript.tool(CARD, { status: "completed" });
    expect(strandedOf(tool(transcript, "inner"))).toBe(true);
    // ... in the SAME change as the card's ending, with no notice of its own.
    expect(
      ended.upserts.flatMap((row) =>
        row.id === toolKey("inner") && row.kind === "tool"
          ? [row.stranded]
          : [],
      ),
    ).toEqual([true]);
    expect(notices(transcript)).toEqual([]);
  });

  it("leaves a task still out and a nested card inside it to their own word when it ends", () => {
    const transcript = conversation();
    sendOut(transcript);
    transcript.tool("task-inside", {
      title: "Monitor",
      status: "in_progress",
      parent: toolKey(CARD),
      armed: {
        task: "t1",
        description: "watch the build",
        ended: null,
        report: null,
      },
    });
    transcript.tool("acp-agent:grandchild", {
      title: "Explorer",
      status: "in_progress",
      parent: toolKey(CARD),
      spawned: { kind: "Explorer", said: "look deeper" },
      outlivesTurn: true,
    });
    transcript.tool(CARD, { status: "completed" });

    expect(strandedOf(tool(transcript, "task-inside"))).toBeUndefined();
    expect(
      strandedOf(tool(transcript, "acp-agent:grandchild")),
    ).toBeUndefined();
    expect(transcript.watching().map((one) => one.kind)).toEqual([
      "task",
      "agent",
    ]);
  });

  it("is left behind like everything else when the agent dies", () => {
    const transcript = conversation();
    sendOut(transcript);
    inside(transcript);
    transcript.abandon();
    expect(strandedOf(tool(transcript, CARD))).toBe(true);
    expect(strandedOf(tool(transcript, "inner"))).toBe(true);
    expect(transcript.watching()).toEqual([]);
  });
});

describe("the strip above the scroll", () => {
  const armedCall = (transcript: Transcript<FixtureRow>): void => {
    transcript.tool("watch", {
      title: "Monitor",
      status: "in_progress",
      armed: {
        task: "t1",
        description: "watch the build",
        ended: null,
        report: null,
      },
    });
  };

  it("drops a task whose call a cancel resolved without an ending", () => {
    const transcript = conversation();
    armedCall(transcript);
    expect(transcript.watching().map((one) => one.kind)).toEqual(["task"]);
    transcript.tool("watch", { status: "failed" });
    expect(transcript.watching()).toEqual([]);
  });

  it("drops a task the dead agent left behind", () => {
    const transcript = conversation();
    armedCall(transcript);
    transcript.abandon();
    expect(transcript.watching()).toEqual([]);
  });
});

/**
 * A PARAGRAPH IS "ARRIVING" ONLY WHILE SOMEBODY WILL SAY IT STOPPED. Outside a
 * turn nobody ends it, so a paragraph opened there is never marked growing;
 * and the agent's own message id says where one message ends and the next
 * begins.
 */
describe("a paragraph the agent says outside a turn", () => {
  const agentRows = (
    transcript: Transcript<FixtureRow>,
  ): ReadonlyArray<FixtureRow> =>
    rowsOf(transcript).filter((row) => row.kind === "agent");
  const streamingOf = (row: FixtureRow | undefined): boolean | undefined =>
    row?.kind === "agent" ? row.streaming : undefined;
  const said = (transcript: Transcript<FixtureRow>): ReadonlyArray<string> =>
    rowsOf(transcript).flatMap((row) =>
      row.kind === "agent" ? [row.text] : [],
    );

  it("is never marked growing, takes its later chunks, and a tool frame still closes it", () => {
    const transcript = conversation();
    transcript.say("a late ", { loose: true });
    const second = transcript.say("report", { loose: true });
    const [first] = agentRows(transcript);
    expect(second.appends.map((one) => one.of)).toEqual([first?.id]);
    expect(agentRows(transcript)).toMatchObject([{ text: "a late report" }]);
    expect(streamingOf(agentRows(transcript)[0])).toBeUndefined();

    transcript.tool("c1", { title: "Bash", status: "completed" });
    transcript.say("after the call", { loose: true });
    expect(said(transcript)).toEqual(["a late report", "after the call"]);
  });

  it("is not cut by our own turn settling: the same message goes on in the same row, and a tool frame still ends it", () => {
    // A late chunk can be read before our own turn's answer is handled; the
    // turn's end is not this paragraph's to end.
    const transcript = conversation();
    transcript.say("a late ", { loose: true, message: "m1" });
    transcript.settle();
    transcript.say("report", { loose: true, message: "m1" });
    expect(said(transcript)).toEqual(["a late report"]);

    transcript.tool("c1", { title: "Bash", status: "completed" });
    transcript.say("more", { loose: true, message: "m1" });
    expect(said(transcript)).toEqual(["a late report", "more"]);
  });

  it("takes the first message id a chunk gives an unnamed paragraph, and splits at the next", () => {
    const transcript = conversation();
    transcript.say("unnamed ");
    transcript.say("then named", { message: "m1" });
    transcript.say("another", { message: "m2" });
    expect(said(transcript)).toEqual(["unnamed then named", "another"]);
  });

  it("splits where the agent's message id changes, and only there", () => {
    const transcript = conversation();
    transcript.say("one ", { message: "m1" });
    transcript.say("message", { message: "m1" });
    transcript.say("another", { message: "m2" });
    transcript.say(" and more");
    expect(said(transcript)).toEqual(["one message", "another and more"]);
  });

  it("streams, unasked, until the turn settles — as it always did", () => {
    const transcript = conversation();
    transcript.say("growing");
    expect(streamingOf(agentRows(transcript)[0])).toBe(true);
    transcript.settle();
    expect(streamingOf(agentRows(transcript)[0])).toBeUndefined();
  });
});

describe("the turn a row answers", () => {
  it("is the turn it was first written in, whichever turn writes it again", () => {
    // A call the first turn made settles while the second one is running: the
    // row is the first turn's for good, the way its `seq` is.
    const transcript = conversation();
    transcript.answering("user:1");
    transcript.tool("c1", { title: "Bash", status: "in_progress" });
    transcript.answering("user:3");
    transcript.tool("c1", { status: "completed" });
    const row = rowsOf(transcript).find((one) => one.kind === "tool");
    expect(row !== undefined && "turn" in row ? row.turn : undefined).toBe(
      "user:1",
    );
  });

  it("is none for a row written after a wipe, whatever turn ran before it", () => {
    // A wipe empties the open paragraph with everything else; the turn the
    // wire last named goes with it, or the next conversation's first rows
    // would answer a message that is no longer there.
    const transcript = conversation();
    transcript.answering("user:1");
    transcript.clear();
    transcript.add("notice", "a new conversation");
    const row = rowsOf(transcript).find((one) => one.kind === "notice");
    expect(row !== undefined && "turn" in row).toBe(false);
  });
});

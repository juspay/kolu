/**
 * A QUESTION PUT WHILE THE HUMAN IS AWAY — the one door, read off records
 * built the way kolu builds them. What it must never do: leave an own
 * decision as an open ask, let a work the Conductor decided on merge by
 * itself, make a ninth decision in one Away period, or record a pick the
 * question did not offer.
 */

import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  ABOUT_WORK,
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  type AwayPut,
  type MergeState,
  needsYouOf,
  onGreenOf,
  openAsks,
  openWork,
  ownDecisionsSince,
  policyOf,
  type Question,
  recordEvent,
  standing,
  type WhenAway,
  type Work,
  whenAwayFaults,
  workIdOf,
} from "./index.ts";

const T0 = Date.UTC(2026, 10, 20, 23, 0, 0);
const at = (minute: number): string =>
  new Date(T0 + minute * 60_000).toISOString();

const KEY = {
  kind: "branch",
  host: "local",
  repo: "/srv/example",
  branch: "rename-the-badge",
  repoBy: { kind: "git" },
} as const;
const ID = workIdOf(KEY);

/** A full waterfall whose setup answered `on-green` as given. */
const setUp = (onGreen: "merge" | "hand-over"): Work => {
  const questions = [
    {
      id: "q-mode",
      topic: "setup",
      key: "mode",
      question: "Which mode?",
      options: ["full", "trivial"],
      given: { kind: "ask" },
    },
    {
      id: "q-green",
      topic: "setup",
      key: "on-green",
      question: "On green?",
      options: ["merge", "hand-over"],
      given: { kind: "ask" },
    },
  ] as const satisfies ReadonlyArray<Question>;
  const opened = openWork({
    key: KEY,
    title: "Rename the badge",
    at: at(0),
    request: { kind: "said", text: "waterfall it" },
  });
  return answerAsk(
    askQuestions(opened, { ask: "setup", questions, at: at(1) }),
    {
      ask: "setup",
      at: at(2),
      from: "card",
      reply: {
        kind: "answered",
        values: new Map([
          ["q-mode", ["full"]],
          ["q-green", [onGreen]],
        ]),
      },
    },
  );
};

const decide = (picked: string, because: string): WhenAway => ({
  kind: "decide",
  picked: [picked],
  because,
});

const question = (
  id: string,
  whenAway: WhenAway,
  multiple = false,
): AboutWorkQuestion => ({
  id,
  topic: "work",
  question: `Question ${id}?`,
  header: { kind: "header", text: `Header ${id}` },
  options: ["Approve", "Change it"],
  descriptions: {},
  multiple,
  file: { kind: "none" },
  whenAway,
});

const SINCE = at(10);

/** The door's answer and the work it became, side by side. */
const put = (done: AwayPut) => ({ work: done.work, ...done.asked });

const away = (
  work: Work,
  questions: ReadonlyArray<AboutWorkQuestion>,
  minute = 20,
): AwayPut =>
  askWhileAway(work, {
    ask: `ask-${minute}`,
    questions,
    since: SINCE,
    at: at(minute),
  });

const greenPr = (work: Work, minute: number): Work => {
  const sha = "c8897e2";
  const merge: MergeState = { kind: "can" };
  const opened = recordEvent(work, {
    at: at(minute),
    by: "kolu",
    kind: "pr-opened",
    about: ABOUT_WORK,
    pr: 2451,
    title: "the PR",
    url: { kind: "link", href: "https://example.test/pull/2451" },
    draft: "ready",
  });
  const passed = recordEvent(opened, {
    at: at(minute),
    by: "ci",
    kind: "checks-passed",
    about: ABOUT_WORK,
    pr: 2451,
    head: { kind: "commit", sha },
    failing: [],
  });
  return recordEvent(passed, {
    at: at(minute),
    by: "kolu",
    kind: "merge-state",
    about: ABOUT_WORK,
    pr: 2451,
    head: { kind: "commit", sha },
    merge,
  });
};

describe("a decided question while away", () => {
  it("is settled from away with the pick and the reason, under its own ask, and asks nobody", () => {
    const work = setUp("hand-over");
    const done = put(
      away(work, [question("a", decide("Approve", "It covers the request."))]),
    );
    expect(done.held).toEqual([]);
    expect(done.decided).toHaveLength(1);
    const ask = done.decided[0]?.ask ?? "";
    const recorded = done.work.decisions.filter((one) => one.ask === ask);
    expect(recorded).toEqual([
      expect.objectContaining({
        kind: "settled",
        topic: "work",
        answer: {
          how: "answered",
          at: at(20),
          from: "away",
          said: {
            kind: "picked-and-typed",
            picked: ["Approve"],
            text: "It covers the request.",
          },
          read: { kind: "unread" },
        },
      }),
    ]);
    const events = done.work.events.filter(
      (one) => "ask" in one && one.ask === ask,
    );
    expect(events).toEqual([
      expect.objectContaining({ kind: "answered", by: "agent", ask }),
    ]);
    expect(openAsks(done.work)).toEqual([]);
    expect(standing(done.work, policyOf(done.work)).why).not.toBe("question");
  });

  it("holds a question that says hold, as an ordinary ask", () => {
    const done = put(
      away(setUp("hand-over"), [
        question("a", { kind: "hold", why: "only-you" }),
      ]),
    );
    expect(done.decided).toEqual([]);
    expect(done.held).toEqual([
      expect.objectContaining({ why: "only-you", bound: false }),
    ]);
    expect(done.work.decisions.at(-1)).toMatchObject({
      kind: "asked",
      ask: "ask-20",
    });
    expect(openAsks(done.work)).toEqual(["ask-20"]);
    expect(standing(done.work, policyOf(done.work))).toMatchObject({
      why: "question",
      ask: "ask-20",
    });
  });

  it("never shares an ask between a decided question and a held one", () => {
    const done = put(
      away(setUp("hand-over"), [
        question("a", decide("Approve", "Fine.")),
        question("b", { kind: "hold", why: "request" }),
        question("c", decide("Change it", "Too broad.")),
      ]),
    );
    const asks = done.work.decisions
      .filter((one) => one.topic === "work")
      .map((one) => [one.id, one.ask, one.kind]);
    expect(asks).toEqual([
      ["a", "away:a", "settled"],
      ["c", "away:c", "settled"],
      ["b", "ask-20", "asked"],
    ]);
    expect(openAsks(done.work)).toEqual(["ask-20"]);
  });
});

describe("the hand-over after an own decision", () => {
  it("turns merge into hand-over, and a green PR then waits on the human", () => {
    const work = setUp("merge");
    expect(Option.isNone(needsYouOf(ID, greenPr(work, 15)))).toBe(true);
    const done = put(away(work, [question("a", decide("Approve", "Fine."))]));
    expect(done.handedOver).toBe(true);
    expect(onGreenOf(done.work)).toEqual(Option.some("hand-over"));
    const handOver = done.work.decisions.at(-1);
    expect(handOver).toMatchObject({
      topic: "setup",
      key: "on-green",
      answer: { how: "answered", from: "away", value: "hand-over" },
    });
    expect(done.work.events.at(-1)).toMatchObject({
      kind: "answered",
      by: "kolu",
      ask: handOver?.ask,
    });
    expect(needsYouOf(ID, greenPr(done.work, 30))).toEqual(
      Option.some(expect.objectContaining({ wanted: "Merge PR #2451" })),
    );
  });

  it("is not appended twice, nor on a work that already hands over", () => {
    const merged = put(
      away(setUp("merge"), [
        question("a", decide("Approve", "Fine.")),
        question("b", decide("Approve", "Fine.")),
      ]),
    );
    expect(
      merged.work.decisions.filter((one) => one.topic === "setup"),
    ).toHaveLength(3);
    const handing = put(
      away(setUp("hand-over"), [question("a", decide("Approve", "Fine."))]),
    );
    expect(handing.handedOver).toBe(false);
  });

  it("gives way to the human's own later merge answer", () => {
    const done = put(
      away(setUp("merge"), [question("a", decide("Approve", "Fine."))]),
    ).work;
    const again = answerAsk(
      askQuestions(done, {
        ask: "again",
        questions: [
          {
            id: "q-green-2",
            topic: "setup",
            key: "on-green",
            question: "On green?",
            options: ["merge", "hand-over"],
            given: { kind: "ask" },
          },
        ],
        at: at(40),
      }),
      {
        ask: "again",
        at: at(41),
        from: "card",
        reply: {
          kind: "answered",
          values: new Map([["q-green-2", ["merge"]]]),
        },
      },
    );
    expect(onGreenOf(again)).toEqual(Option.some("merge"));
  });
});

describe("the bound", () => {
  const eight = Array.from({ length: 8 }, (_, n) =>
    question(`d${n}`, decide("Approve", "Fine.")),
  );

  it("holds the ninth decision of one period as spend", () => {
    const done = put(
      away(setUp("hand-over"), [
        ...eight,
        question("ninth", decide("Approve", "Fine.")),
      ]),
    );
    expect(done.decided).toHaveLength(8);
    expect(done.held).toEqual([
      expect.objectContaining({ why: "spend", bound: true }),
    ]);
    expect(ownDecisionsSince(done.work, SINCE)).toHaveLength(8);
  });

  it("does not count decisions made before this period began", () => {
    const before = put(
      askWhileAway(setUp("hand-over"), {
        ask: "earlier",
        questions: eight,
        since: at(3),
        at: at(5),
      }),
    ).work;
    const done = put(
      away(before, [question("next", decide("Approve", "Fine."))]),
    );
    expect(done.decided).toHaveLength(1);
    expect(done.held).toEqual([]);
  });
});

describe("only an offered option is recorded", () => {
  // The caller refuses a call with any fault before the door, so nothing
  // is recorded: these are the faults it refuses on.
  it.each([
    ["a pick outside the options", question("a", decide("Merge it", "Fine."))],
    [
      "two picks without multiple",
      question("a", {
        kind: "decide",
        picked: ["Approve", "Change it"],
        because: "Both.",
      }),
    ],
    ["a reason of two lines", question("a", decide("Approve", "One\ntwo"))],
  ])("finds a fault in %s", (_, bad) => {
    expect(
      whenAwayFaults([question("fine", decide("Approve", "Fine.")), bad]),
    ).toHaveLength(1);
  });

  it("takes two picks on a question that allows several", () => {
    const done = put(
      away(setUp("hand-over"), [
        question(
          "a",
          {
            kind: "decide",
            picked: ["Approve", "Change it"],
            because: "Both.",
          },
          true,
        ),
      ]),
    );
    expect(done.decided).toHaveLength(1);
  });
});

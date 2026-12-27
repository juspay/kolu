/**
 * WHAT WAS DECIDED FOR THE HUMAN, read off records built the way kolu builds
 * them: only the Conductor's own answers about the work are items, each says
 * whether it has been read, and the human's mark is the one thing that moves
 * that and nothing else.
 */

import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  endWork,
  madeForYou,
  madeForYouOf,
  markOwnDecisions,
  openWork,
  type OwnDecisionsMarked,
  type Question,
  type WhenAway,
  type Work,
  workIdOf,
} from "./index.ts";

const T0 = Date.UTC(2026, 10, 20, 23, 0, 0);
const at = (minute: number): string =>
  new Date(T0 + minute * 60_000).toISOString();

const branch = (name: string) =>
  ({
    kind: "branch",
    host: "local",
    repo: "/srv/example",
    branch: name,
    repoBy: { kind: "git" },
  }) as const;

const ID = workIdOf(branch("rename-the-badge"));
const OTHER = workIdOf(branch("a-sleepy-refactor"));

/** A full waterfall whose setup answered `on-green` as given. */
const setUp = (name: string, onGreen: "merge" | "hand-over"): Work => {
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
    key: branch(name),
    title: name,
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

const question = (id: string, whenAway: WhenAway): AboutWorkQuestion => ({
  id,
  topic: "work",
  question: `Question ${id}?`,
  header: { kind: "header", text: `Retry ${id}` },
  options: ["Approve", "Change it"],
  descriptions: {
    Approve: "The implementor starts now.",
    "Change it": "The planner gets your notes first.",
  },
  multiple: false,
  file: { kind: "none" },
  whenAway,
});

const SINCE = at(10);

const away = (
  work: Work,
  questions: ReadonlyArray<AboutWorkQuestion>,
  minute = 20,
): Work =>
  askWhileAway(work, {
    ask: `ask-${minute}`,
    questions,
    since: SINCE,
    at: at(minute),
  }).work;

/** The work a mark made; a fixture that refuses fails loudly. */
const markedWork = (marked: OwnDecisionsMarked): Work => {
  if (marked.kind !== "marked")
    throw new Error(`refused: ${marked.decisions.join(", ")}`);
  return marked.work;
};

describe("an away decision", () => {
  it("is an item, starts unread, and says what it picked and why", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const items = madeForYouOf(ID, work);
    expect(items).toEqual([
      {
        key: JSON.stringify([ID, "a"]),
        work: ID,
        title: "rename-the-badge",
        decision: "a",
        stands: { kind: "open" },
        at: at(20),
        label: "Retry a",
        question: "Question a?",
        options: ["Approve", "Change it"],
        // WHAT EACH OPTION MEANT, kept with the decision: a person reading
        // back what was decided for them reads what was not picked, too.
        descriptions: {
          Approve: "The implementor starts now.",
          "Change it": "The planner gets your notes first.",
        },
        picked: ["Approve"],
        because: Option.some("It covers the request."),
        read: { kind: "unread" },
        handedOver: false,
      },
    ]);
  });

  it("is the only item: a human's answer, a declined one and a held one are not", () => {
    let work = setUp("rename-the-badge", "hand-over");
    work = askQuestions(work, {
      ask: "ask-b",
      questions: [question("b", { kind: "hold", why: "only-you" })],
      at: at(5),
    });
    work = answerAsk(work, {
      ask: "ask-b",
      at: at(6),
      from: "card",
      reply: {
        kind: "answered",
        values: new Map([["b", ["Approve"]]]),
      },
    });
    work = askQuestions(work, {
      ask: "ask-c",
      questions: [question("c", { kind: "hold", why: "request" })],
      at: at(7),
    });
    work = answerAsk(work, {
      ask: "ask-c",
      at: at(8),
      from: "card",
      reply: { kind: "declined" },
    });
    work = askQuestions(work, {
      ask: "ask-d",
      questions: [question("d", { kind: "hold", why: "only-you" })],
      at: at(9),
    });
    expect(madeForYouOf(ID, work)).toEqual([]);
  });

  it("says the work handed its PR over when the Conductor's decision made it", () => {
    const merging = away(setUp("rename-the-badge", "merge"), [
      question("a", decide("Approve", "Fine.")),
    ]);
    expect(madeForYouOf(ID, merging)[0]?.handedOver).toBe(true);
    const handing = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "Fine.")),
    ]);
    expect(madeForYouOf(ID, handing)[0]?.handedOver).toBe(false);
  });

  it("stays an item once the work has ended, and says it is not in progress", () => {
    const done = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "Fine.")),
    ]);
    const ended = endWork(done, {
      outcome: { kind: "stopped", by: "you" },
      at: at(40),
    });
    expect(madeForYouOf(ID, ended)).toEqual([
      expect.objectContaining({
        decision: "a",
        stands: {
          kind: "ended",
          outcome: { kind: "stopped", by: "you" },
        },
      }),
    ]);
  });

  it("is listed across works oldest first", () => {
    const later = away(
      setUp("rename-the-badge", "hand-over"),
      [question("a", decide("Approve", "Fine."))],
      30,
    );
    const earlier = away(
      setUp("a-sleepy-refactor", "hand-over"),
      [question("b", decide("Change it", "Too broad."))],
      20,
    );
    const items = madeForYou([
      [ID, later],
      [OTHER, earlier],
    ]);
    expect(items.map((one) => [one.work, one.decision])).toEqual([
      [OTHER, "b"],
      [ID, "a"],
    ]);
  });
});

describe("the human's mark", () => {
  const done = away(setUp("rename-the-badge", "hand-over"), [
    question("a", decide("Approve", "Fine.")),
  ]);

  it("marks an item read, and appends no event", () => {
    const marked = markedWork(
      markOwnDecisions(done, {
        decisions: ["a"],
        to: "read",
        at: at(30),
      }),
    );
    expect(madeForYouOf(ID, marked)[0]?.read).toEqual({
      kind: "read",
      at: at(30),
    });
    expect(marked.events).toEqual(done.events);
  });

  it("takes a read item back to unread", () => {
    const read = markedWork(
      markOwnDecisions(done, { decisions: ["a"], to: "read", at: at(30) }),
    );
    const unread = markedWork(
      markOwnDecisions(read, { decisions: ["a"], to: "unread", at: at(40) }),
    );
    expect(madeForYouOf(ID, unread)[0]?.read).toEqual({ kind: "unread" });
  });

  it("keeps the first moment it was read, and the same work when nothing moves", () => {
    const read = markedWork(
      markOwnDecisions(done, { decisions: ["a"], to: "read", at: at(30) }),
    );
    const again = markedWork(
      markOwnDecisions(read, { decisions: ["a"], to: "read", at: at(50) }),
    );
    expect(again).toBe(read);
    expect(madeForYouOf(ID, again)[0]?.read).toEqual({
      kind: "read",
      at: at(30),
    });
  });

  it("names the ids that are no decision the Conductor made, and marks nothing", () => {
    const human = answerAsk(
      askQuestions(done, {
        ask: "ask-b",
        questions: [question("b", { kind: "hold", why: "only-you" })],
        at: at(5),
      }),
      {
        ask: "ask-b",
        at: at(6),
        from: "card",
        reply: { kind: "answered", values: new Map([["b", ["Approve"]]]) },
      },
    );
    expect(
      markOwnDecisions(done, {
        decisions: ["nobody"],
        to: "read",
        at: at(30),
      }),
    ).toEqual({ kind: "refused", decisions: ["nobody"] });
    // A question a PERSON answered is no decision made for them.
    expect(
      markOwnDecisions(human, {
        decisions: ["b"],
        to: "read",
        at: at(30),
      }),
    ).toEqual({ kind: "refused", decisions: ["b"] });
    // One stray id refuses the whole call, so nothing is half-applied.
    expect(
      markOwnDecisions(done, {
        decisions: ["a", "nobody"],
        to: "read",
        at: at(30),
      }),
    ).toEqual({ kind: "refused", decisions: ["nobody"] });
  });

  it("marks an ended work's item", () => {
    const ended = endWork(done, {
      outcome: { kind: "stopped", by: "you" },
      at: at(40),
    });
    const marked = markedWork(
      markOwnDecisions(ended, { decisions: ["a"], to: "read", at: at(50) }),
    );
    expect(madeForYouOf(ID, marked)[0]?.read).toEqual({
      kind: "read",
      at: at(50),
    });
  });
});

import {
  type AboutWorkQuestion,
  askQuestions,
  askWhileAway,
  openWork,
  type Work,
  type WorkRow,
  workIdOf,
} from "kolu-work";
import { describe, expect, it } from "vitest";
import { awayDigest } from "./awayDigest.ts";

const T0 = Date.UTC(2026, 10, 20, 23, 0, 0);
const at = (minute: number): string =>
  new Date(T0 + minute * 60_000).toISOString();
const SINCE = at(0);
const UNTIL = at(12 * 60);
const NOW = new Date(T0 + (8 * 60 + 13) * 60_000);

const opened = (branch: string, title: string): WorkRow => {
  const key = {
    kind: "branch",
    host: "local",
    repo: "/srv/example",
    branch,
    repoBy: { kind: "git" },
  } as const;
  return [
    workIdOf(key),
    openWork({ key, title, at: at(-60), request: { kind: "none" } }),
  ];
};

const question = (
  id: string,
  header: string,
  whenAway: AboutWorkQuestion["whenAway"],
): AboutWorkQuestion => ({
  id,
  topic: "work",
  question: `${header}?`,
  header: { kind: "header", text: header },
  options: ["Approve", "Change it", "Fix the test"],
  descriptions: {},
  multiple: false,
  file: { kind: "none" },
  whenAway,
});

const decided = (
  work: Work,
  minute: number,
  header: string,
  picked: string,
  because: string,
  since = SINCE,
): Work =>
  askWhileAway(work, {
    ask: `ask-${header}`,
    questions: [
      question(`q-${header}`, header, {
        kind: "decide",
        picked: [picked],
        because,
      }),
    ],
    since,
    at: at(minute),
  }).work;

const held = (work: Work, minute: number, header: string): Work =>
  askQuestions(work, {
    ask: `ask-${header}`,
    questions: [
      question(`q-${header}`, header, { kind: "hold", why: "only-you" }),
    ],
    at: at(minute),
  });

describe("the summary when Away turns off", () => {
  it("names how long, the counts, each decision oldest first, and what waits", () => {
    const [badgeId, badge] = opened("badge", "rename the badge");
    const [loginId, login] = opened("login", "fix the login error");
    const works: ReadonlyArray<WorkRow> = [
      [
        badgeId,
        decided(
          badge,
          30,
          "Plan approval",
          "Approve",
          "It covers the request.",
        ),
      ],
      [
        loginId,
        held(
          decided(
            login,
            10,
            "Failing check",
            "Fix the test",
            "It asserts the old label.",
          ),
          40,
          "Deploy trial",
        ),
      ],
    ];
    expect(
      awayDigest(
        works,
        { since: SINCE, until: UNTIL, turnedAway: 1 },
        { by: "you", at: NOW },
        2,
      ).split("\n"),
    ).toEqual([
      "While you were away for 8 h 13 min: the Conductor decided 2 things on 2 pieces of work. 1 thing is waiting on you.",
      "Decided — «fix the login error» · Failing check: Fix the test — It asserts the old label.",
      "Decided — «rename the badge» · Plan approval: Approve — It covers the request.",
      "Read them back under “Decided for you” on the works board.",
      "Waiting on you — «fix the login error» · Deploy trial?",
      "1 question outside any work was declined; it is in the chat above. 2 memory proposals are waiting.",
    ]);
  });

  it("leaves out decisions made before this Away period", () => {
    const [id, work] = opened("badge", "rename the badge");
    const earlier = decided(work, -30, "Old", "Approve", "Earlier.", at(-40));
    const text = awayDigest(
      [[id, decided(earlier, 5, "New", "Approve", "Now.")]],
      { since: SINCE, until: UNTIL, turnedAway: 0 },
      { by: "you", at: NOW },
      0,
    );
    expect(text).toContain("decided 1 thing on 1 piece of work");
    expect(text).toContain("· New:");
    expect(text).not.toContain("· Old:");
  });

  it("points at the list in the singular when one decision was made", () => {
    const [id, work] = opened("badge", "rename the badge");
    const text = awayDigest(
      [[id, decided(work, 5, "New", "Approve", "Now.")]],
      { since: SINCE, until: UNTIL, turnedAway: 0 },
      { by: "you", at: NOW },
      0,
    );
    expect(text.split("\n")).toContain(
      "Read it back under “Decided for you” on the works board.",
    );
  });

  it("is one line when nothing happened", () => {
    const row = opened("badge", "rename the badge");
    expect(
      awayDigest(
        [row],
        { since: SINCE, until: UNTIL, turnedAway: 0 },
        { by: "you", at: new Date(T0 + 90_000) },
        0,
      ),
    ).toBe(
      "While you were away for 1 min: the Conductor decided nothing, and nothing is waiting on you.",
    );
  });

  it("says when the time ran out, and for the length that was picked", () => {
    const row = opened("badge", "rename the badge");
    // The end instant is `until`, not the moment kolu noticed — a machine that
    // slept is not an Away that lasted longer.
    expect(
      awayDigest(
        [row],
        { since: SINCE, until: at(480), turnedAway: 0 },
        { by: "time", at: new Date(at(480)) },
        0,
      ),
    ).toBe(
      "Away turned itself off after 8 h. While you were away: the Conductor decided nothing, and nothing is waiting on you.",
    );
  });
});

/**
 * A FORM ANSWERED WITH A QUESTION LEFT BLANK — through the one path every
 * face answers by (`asking.answer`), out to the transcript row and the
 * Conductor's wake.
 *
 * The defect this guards: a blank question used to be recorded as answered
 * with nothing, so the setup read it as missing while `work_open` read it as
 * answered, and nothing would ever ask it again. Now a blank question stays
 * asked in the same form, the row says the form is partly answered, and the
 * Conductor is told which questions are settled and which are still open.
 */

import { Option } from "effect";
import type { ConductorWorkAskStanding } from "kolu-common/conductor";
import {
  type AboutWorkQuestion,
  openWork,
  type Question,
  setupStanding,
  type Work,
  type WorkId,
  workIdOf,
  type WorkAsked,
} from "kolu-work";
import { describe, expect, it } from "vitest";
import { askFields, asking } from "./asking.ts";
import { type AnsweredNews, wakeText } from "./wakeText.ts";

const KEY = {
  kind: "branch",
  host: "local",
  repo: "/srv/repo",
  branch: "fix-the-parser",
  repoBy: { kind: "git" },
} as const;
const ID: WorkId = workIdOf(KEY);

const SETUP: ReadonlyArray<Question> = [
  {
    id: "q-mode",
    question: "Which mode?",
    topic: "setup",
    key: "mode",
    options: ["full", "trivial"],
    given: { kind: "ask" },
  },
  {
    id: "q-ih",
    question: "Which harness runs the implementor?",
    topic: "setup",
    key: "implementor.harness",
    given: { kind: "ask" },
  },
  {
    id: "q-im",
    question: "Which model does the implementor run on?",
    topic: "setup",
    key: "implementor.model",
    given: { kind: "ask" },
  },
];

/** `asking` over a work held in a map, with every row said, every row move
 *  and every wake kept. */
const rig = () => {
  const works = new Map<WorkId, Work>([
    [
      ID,
      openWork({
        key: KEY,
        title: "fix the parser",
        at: "2026-02-01T10:00:00.000Z",
        request: { kind: "said", text: "fix the parser" },
      }),
    ],
  ]);
  const said: Array<{ ask: string; keys: ReadonlyArray<string> }> = [];
  const rows: Array<ConductorWorkAskStanding> = [];
  const news: Array<AnsweredNews> = [];
  const asks = asking({
    store: {
      get: (id) => Option.fromUndefinedOr(works.get(id)),
      save: (id, work) => {
        works.set(id, work);
      },
      changed: () => {},
    },
    said: (ask, _work, _message, fields) => {
      said.push({ ask, keys: fields.map((one) => one.key) });
    },
    settled: (_ask, standing) => {
      rows.push(standing);
    },
    news: (one) => {
      news.push(one);
    },
  });
  const work = (): Work =>
    Option.getOrThrow(Option.fromUndefinedOr(works.get(ID)));
  return { asks, work, said, rows, news };
};

describe("a form answered with one question left blank", () => {
  it("records what was filled in, keeps the blank one asked, and says which is which", () => {
    const r = rig();
    const { ask } = r.asks.put(ID, "Setting up «fix the parser»", SETUP);

    const outcome = r.asks.answer({
      id: ID,
      work: r.work(),
      ask,
      from: "card",
      reply: {
        kind: "answered",
        values: new Map([
          ["q-mode", ["trivial"]],
          ["q-ih", ["omp"]],
          // The model was left blank: its options never loaded.
          ["q-im", []],
        ]),
      },
    });

    // The reply says the form is only partly answered, and which is open.
    expect(outcome).toEqual({ kind: "part", open: ["q-im"] });
    // The record: two settled with their values, the blank one still asked
    // in the same form — so the one reading says it is open, not answered.
    expect(setupStanding(r.work(), "mode")).toEqual({
      kind: "answered",
      value: "trivial",
    });
    expect(setupStanding(r.work(), "implementor.model")).toEqual({
      kind: "open",
      ask,
    });
    // The row in the chat is still being answered, with what was filled in.
    expect(r.rows.at(-1)).toEqual({
      kind: "part",
      answers: [
        { key: "q-mode", values: ["trivial"] },
        { key: "q-ih", values: ["omp"] },
      ],
    });
    // The Conductor is told what was answered and what is still open.
    const text = wakeText([], () => null, r.news);
    expect(text).toContain("ANSWERED PART");
    expect(text).toContain("mode: trivial");
    expect(text).toContain("implementor.harness: omp");
    expect(text).toMatch(/implementor\.model: STILL OPEN/);
  });

  it("closes the form when the blank question is answered next", () => {
    const r = rig();
    const { ask } = r.asks.put(ID, "Setting up «fix the parser»", SETUP);
    r.asks.answer({
      id: ID,
      work: r.work(),
      ask,
      from: "card",
      reply: {
        kind: "answered",
        values: new Map([
          ["q-mode", ["trivial"]],
          ["q-ih", ["omp"]],
        ]),
      },
    });
    const outcome = r.asks.answer({
      id: ID,
      work: r.work(),
      ask,
      from: "chat",
      reply: {
        kind: "answered",
        values: new Map([["q-im", ["anthropic/claude-fable-5-2"]]]),
      },
    });
    expect(outcome).toEqual({ kind: "answered" });
    expect(r.rows.at(-1)?.kind).toBe("answered");
    expect(wakeText([], () => null, r.news.slice(-1))).not.toContain(
      "STILL OPEN",
    );
  });

  it("moves nothing for a reply with every question blank", () => {
    const r = rig();
    const { ask } = r.asks.put(ID, "Setting up «fix the parser»", SETUP);
    const before = r.work();
    expect(
      r.asks.answer({
        id: ID,
        work: before,
        ask,
        from: "card",
        reply: { kind: "answered", values: new Map([["q-im", [""]]]) },
      }),
    ).toEqual({ kind: "nothing-answered" });
    expect(r.work()).toBe(before);
    expect(r.rows).toEqual([]);
    expect(r.news).toEqual([]);
  });
});

describe("the fields a question about a work is logged as", () => {
  it("logs each option's description as that choice's hint", () => {
    const [field] = askFields([
      {
        id: "q-plan",
        topic: "work",
        question: "Approve the plan?",
        header: { kind: "header", text: "Plan approval" },
        options: ["Approve", "Change it"],
        descriptions: {
          Approve: "The implementor starts now.",
          "Change it": "The planner gets your notes first.",
        },
        multiple: false,
        file: { kind: "none" },
        whenAway: { kind: "hold", why: "only-you" },
      },
    ]);
    expect(field?.choices).toEqual([
      {
        value: "Approve",
        label: "Approve",
        hint: "The implementor starts now.",
        preview: null,
      },
      {
        value: "Change it",
        label: "Change it",
        hint: "The planner gets your notes first.",
        preview: null,
      },
    ]);
  });

  it("logs no hint for kolu's own words, which the form explains itself", () => {
    const [field] = askFields([
      {
        id: "q-mode",
        question: "Which mode?",
        topic: "setup",
        key: "mode",
        options: ["full", "trivial"],
        given: { kind: "ask" },
      },
    ]);
    expect(field?.choices.map((choice) => choice.hint)).toEqual([null, null]);
  });
});

describe("questions put while the human is away", () => {
  const SINCE = "2026-02-01T09:00:00.000Z";
  const about = (
    id: string,
    whenAway: AboutWorkQuestion["whenAway"],
  ): AboutWorkQuestion => ({
    id,
    topic: "work",
    question: `Question ${id}?`,
    header: { kind: "header", text: id },
    options: ["Approve", "Change it"],
    descriptions: {
      Approve: "The implementor starts now.",
      "Change it": "The planner gets your notes first.",
    },
    multiple: false,
    file: { kind: "none" },
    whenAway,
  });
  const decide: AboutWorkQuestion["whenAway"] = {
    kind: "decide",
    picked: ["Approve"],
    because: "It covers the request.",
  };
  const awayArm = (asked: WorkAsked) => {
    if (asked.kind !== "away") throw new Error("the human is away");
    return asked;
  };

  it("says no row and sends no news for a decided question", () => {
    const r = rig();
    const put = awayArm(
      r.asks.putAway(ID, r.work(), [about("a", decide)], SINCE),
    );
    expect(put.decided).toHaveLength(1);
    expect(Option.isNone(put.ask)).toBe(true);
    expect(r.said).toEqual([]);
    expect(r.news).toEqual([]);
    expect(r.rows).toEqual([]);
  });

  it("says its row for a held question", () => {
    const r = rig();
    const put = awayArm(
      r.asks.putAway(
        ID,
        r.work(),
        [about("b", { kind: "hold", why: "only-you" })],
        SINCE,
      ),
    );
    expect(r.said).toEqual([{ ask: Option.getOrThrow(put.ask), keys: ["b"] }]);
    expect(r.news).toEqual([]);
  });

  it("makes separate asks for a mixed call: one per decided, one for the held", () => {
    const r = rig();
    const put = awayArm(
      r.asks.putAway(
        ID,
        r.work(),
        [
          about("a", decide),
          about("b", { kind: "hold", why: "request" }),
          about("c", decide),
        ],
        SINCE,
      ),
    );
    const held = Option.getOrThrow(put.ask);
    const asks = new Set(r.work().decisions.map((one) => one.ask));
    expect(asks.size).toBe(3);
    expect(put.decided.map((one) => one.ask)).not.toContain(held);
    expect(r.said).toEqual([{ ask: held, keys: ["b"] }]);
  });
});

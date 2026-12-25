// @vitest-environment happy-dom
/**
 * THE CARD'S SETUP LINE, after the Conductor decided something while the
 * human was away. They answered `merge`; kolu turned it to `hand over` beside
 * that decision. The card must say so where the answer is drawn — a line that
 * only read `on green: hand over` would tell them they chose it.
 */

import {
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  openWork,
  type Question,
  type Work,
} from "kolu-work";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import WorkDecisions from "./WorkDecisions";

const NOW = Date.UTC(2026, 10, 20, 23, 0, 0);
vi.mock("../ui/shown", () => ({ useShownClock: () => () => NOW }));

const at = (minute: number): string =>
  new Date(Date.UTC(2026, 10, 20, 22, minute)).toISOString();

/** A work whose setup a PERSON answered: full, merge on green. */
const setUp = (): Work => {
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
  return answerAsk(
    askQuestions(
      openWork({
        key: {
          kind: "branch",
          host: "local",
          repo: "/srv/example",
          branch: "rename-the-badge",
          repoBy: { kind: "git" },
        },
        title: "Rename the badge",
        at: at(0),
        request: { kind: "none" },
      }),
      { ask: "setup", questions, at: at(1) },
    ),
    {
      ask: "setup",
      at: at(2),
      from: "card",
      reply: {
        kind: "answered",
        values: new Map([
          ["q-mode", ["full"]],
          ["q-green", ["merge"]],
        ]),
      },
    },
  );
};

const plan: AboutWorkQuestion = {
  id: "q-plan",
  topic: "work",
  question: "Approve the plan?",
  header: { kind: "header", text: "Plan approval" },
  options: ["Approve", "Change it"],
  descriptions: {},
  multiple: false,
  file: { kind: "none" },
  whenAway: {
    kind: "decide",
    picked: ["Approve"],
    because: "It covers the request.",
  },
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

const mount = (work: Work): HTMLElement => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <WorkDecisions work={work} />, root);
  flush();
  return root;
};

/** Everything Solid raised, graded — the mount must raise nothing. */
const drained = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

describe("the Setup line", () => {
  it("says kolu set on green, and why, after a decision made while away", () => {
    const decided = askWhileAway(setUp(), {
      ask: "held",
      questions: [plan],
      since: at(5),
      at: at(10),
    });
    const card = mount(decided.work);
    const green = card.querySelector<HTMLElement>(
      '[data-testid="work-setup-part"][data-key="on-green"]',
    );
    expect(green?.textContent).toBe("on green: hand over");
    expect(green?.dataset.from).toBe("away");
    expect(
      card.querySelector('[data-testid="work-setup-set-by-kolu"]')?.textContent,
    ).toBe(
      "set by kolu: the Conductor decided something here while you were away",
    );
    expect(drained()).toEqual([]);
  });

  it("explains nothing about an answer the person gave", () => {
    const card = mount(setUp());
    expect(
      card.querySelector('[data-testid="work-setup-part"][data-key="on-green"]')
        ?.textContent,
    ).toBe("on green: merge it");
    expect(card.querySelector('[data-testid="work-setup-set-by-kolu"]')).toBe(
      null,
    );
    expect(drained()).toEqual([]);
  });

  it("draws the decision in its own section, not among the other decisions", () => {
    const decided = askWhileAway(setUp(), {
      ask: "held",
      questions: [plan],
      since: at(5),
      at: at(10),
    });
    const card = mount(decided.work);
    const section = card.querySelector('[data-testid="work-decided"]');
    expect(section?.textContent).toContain("Plan approval");
    expect(section?.textContent).toContain("Approve");
    expect(section?.textContent).toContain("It covers the request.");
    expect(
      section?.querySelector('[data-testid="decided-row"][data-unread="true"]'),
    ).not.toBeNull();
    // Nothing is drawn twice: the Conductor's decision is not one of the
    // card's other rows.
    expect(card.querySelector('[data-testid="work-decision"]')).toBeNull();
    expect(drained()).toEqual([]);
  });
});

// @vitest-environment happy-dom
/**
 * “DECIDED FOR YOU” ON THE WORKS BOARD — the unread ones under a count, the
 * read ones under a shut fold, and the human's mark moved through the one
 * verb that writes it. The list is the shared reading's; these cases pin what
 * the group does with it.
 */

import { Option } from "effect";
import {
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  endWork,
  madeForYouOf,
  markOwnDecisions,
  openWork,
  type Question,
  type WhenAway,
  type Work,
  workIdOf,
} from "kolu-work";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import DecidedForYou from "./DecidedForYou";

const reading = vi.hoisted(() => ({ items: [] as readonly unknown[] }));
const verbs = vi.hoisted(() => ({ markDecisions: vi.fn() }));
vi.mock("./useWorks", () => ({
  useMadeForYou: () => () => reading.items,
  useWorkAt: () => undefined,
}));
vi.mock("./useConductor", () => ({ useConductor: () => verbs }));
vi.mock("./workListing", () => ({ showWork: vi.fn(), decidedWanted: () => 0 }));

const at = (minute: number): string =>
  new Date(Date.UTC(2026, 10, 20, 22, minute)).toISOString();

const key = (branch: string) =>
  ({
    kind: "branch",
    host: "local",
    repo: "/srv/example",
    branch,
    repoBy: { kind: "git" },
  }) as const;

/** A work whose setup a PERSON answered — full, hand over on green. */
const setUp = (branch: string): Work => {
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
        key: key(branch),
        title: branch,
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
          ["q-green", ["hand-over"]],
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
  header: { kind: "header", text: `Header ${id}` },
  options: ["Approve", "Change it"],
  multiple: false,
  file: { kind: "none" },
  whenAway,
});

const away = (work: Work, questions: ReadonlyArray<AboutWorkQuestion>): Work =>
  askWhileAway(work, {
    ask: "ask-away",
    questions,
    since: at(5),
    at: at(10),
  }).work;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  reading.items = [];
  verbs.markDecisions.mockClear();
});

const mount = (): HTMLElement => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <DecidedForYou />, root);
  flush();
  return root;
};

const click = (el: Element | null | undefined): void => {
  if (el === null || el === undefined) throw new Error("nothing to press");
  (el as HTMLElement).click();
  flush();
};

const drained = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

describe("Decided for you", () => {
  it("draws an unread row under the count and a read one under the shut fold", () => {
    const work = away(setUp("rename-the-badge"), [
      question("a", decide("Approve", "It covers the request.")),
      question("b", decide("Change it", "Too broad.")),
    ]);
    const read = Option.getOrThrow(
      markOwnDecisions(work, {
        decisions: ["b"],
        to: "read",
        at: at(20),
      }),
    );
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), read);
    const board = mount();
    expect(
      board.querySelector('[data-testid="decided-for-you"]')?.textContent,
    ).toContain("1 to read");
    const rows = board.querySelectorAll('[data-testid="decided-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute("data-unread")).toBe("true");
    expect(
      board.querySelector('[data-testid="decided-read-fold"]')?.textContent,
    ).toContain("Read · 1");
    // Shut by default: the read row is not drawn until the fold is pressed.
    expect(board.querySelectorAll('[data-testid="decided-row"]')).toHaveLength(
      1,
    );
    click(board.querySelector('[data-testid="decided-read-fold"]'));
    expect(board.querySelectorAll('[data-testid="decided-row"]')).toHaveLength(
      2,
    );
    expect(drained()).toEqual([]);
  });

  it("marks a row read through the one verb, with its work and decision", () => {
    const work = away(setUp("rename-the-badge"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const id = workIdOf(key("rename-the-badge"));
    reading.items = madeForYouOf(id, work);
    const board = mount();
    click(board.querySelector('[data-testid="decided-read"]'));
    expect(verbs.markDecisions).toHaveBeenCalledWith(id, ["a"], "read");
  });

  it("marks every unread row, one call per work", () => {
    const badge = away(setUp("rename-the-badge"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const login = away(setUp("fix-the-login"), [
      question("b", decide("Change it", "Too broad.")),
    ]);
    const badgeId = workIdOf(key("rename-the-badge"));
    const loginId = workIdOf(key("fix-the-login"));
    reading.items = [
      ...madeForYouOf(badgeId, badge),
      ...madeForYouOf(loginId, login),
    ];
    const board = mount();
    click(board.querySelector('[data-testid="decided-read-all"]'));
    expect(verbs.markDecisions).toHaveBeenCalledTimes(2);
    expect(verbs.markDecisions).toHaveBeenCalledWith(badgeId, ["a"], "read");
    expect(verbs.markDecisions).toHaveBeenCalledWith(loginId, ["b"], "read");
  });

  it("offers no Reverse on a finished work's row", () => {
    const ended = endWork(
      away(setUp("rename-the-badge"), [
        question("a", decide("Approve", "It covers the request.")),
      ]),
      { outcome: { kind: "stopped", by: "you" }, at: at(30) },
    );
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), ended);
    const board = mount();
    expect(board.querySelector('[data-testid="decided-row"]')).not.toBeNull();
    expect(board.querySelector('[data-testid="decided-reverse"]')).toBeNull();
  });

  it("draws nothing when nothing was decided for you", () => {
    const board = mount();
    expect(board.querySelector('[data-testid="decided-for-you"]')).toBeNull();
  });
});

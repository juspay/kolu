// @vitest-environment happy-dom
/**
 * “DECIDED FOR YOU” ON THE WORKS BOARD — the unread ones under a count, the
 * record beside the index, the human's mark moved through the one verb that
 * writes it, and the three actions each doing what the button says. With
 * nothing unread the group is not drawn at all.
 */

import { Option } from "effect";
import {
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  endWork,
  madeForYouOf,
  type MadeForYou,
  markOwnDecisions,
  openWork,
  type OwnDecisionsMarked,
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
import { composerDraftRequest } from "./drafts";

const reading = vi.hoisted(() => ({
  items: [] as ReadonlyArray<MadeForYou>,
}));
const verbs = vi.hoisted(() => ({ markDecisions: vi.fn() }));
const scope = vi.hoisted(() => ({
  aboutWork: vi.fn(),
  showAllChat: vi.fn(),
}));
const NOW = Date.UTC(2026, 10, 20, 23, 0, 0);
const request = vi.hoisted(() => ({ bump: (_: number) => {} }));
vi.mock("./useWorks", () => ({
  // THE ONE READING THE GROUP TAKES: what has not been read. The group draws
  // that list only while it has something in it.
  useUnreadDecisions: () => () =>
    reading.items.filter((one) => one.read.kind === "unread"),
}));
vi.mock("./useConductor", () => ({ useConductor: () => verbs }));
vi.mock("./chatScope", () => scope);
vi.mock("./workListing", async () => {
  // The factory is hoisted above this file's imports, so the signal it needs
  // is reached from inside it rather than by a static import.
  const solid = await import("solid-js");
  const [seq, setSeq] = solid.createSignal(0);
  request.bump = setSeq;
  return { showWork: vi.fn(), decidedWanted: seq };
});
vi.mock("../ui/shown", () => ({ useShownClock: () => () => NOW }));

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

/** A work whose setup a PERSON answered — full, with the on-green answer
 *  given. */
const setUp = (branch: string, onGreen: "merge" | "hand-over"): Work => {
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
  header: { kind: "header", text: `Header ${id}` },
  options: ["Approve", "Change it"],
  descriptions: {
    Approve: "The implementor starts now.",
    "Change it": "The planner gets your notes first.",
  },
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

/** The work a mark made; a fixture that refuses fails loudly. */
const markedWork = (marked: OwnDecisionsMarked): Work => {
  if (marked.kind !== "marked")
    throw new Error(`refused: ${marked.decisions.join(", ")}`);
  return marked.work;
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  reading.items = [];
  verbs.markDecisions.mockClear();
  scope.aboutWork.mockClear();
  scope.showAllChat.mockClear();
  request.bump(0);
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
  it("draws only the unread row, and the record is the one it says", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
      question("b", decide("Change it", "Too broad.")),
    ]);
    const read = markedWork(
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
    // THE READ ONE HAS NO PLACE HERE: its record is not what the desk shows.
    expect(
      board.querySelector('[data-testid="decided-pane"]')?.textContent,
    ).not.toContain("Question b?");
    expect(drained()).toEqual([]);
  });

  it("shows the selected decision's whole record beside the index", () => {
    const work = away(setUp("rename-the-badge", "merge"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), work);
    const board = mount();
    const pane = board.querySelector('[data-testid="decided-pane"]');
    expect(pane?.textContent).toContain("Question a?");
    expect(pane?.textContent).toContain("● Approve");
    expect(pane?.textContent).toContain("picked by the Conductor");
    // WHAT EACH OPTION MEANT, under it: the one picked and the one that was
    // not, so the record says what was turned down as well.
    expect(
      [
        ...(pane?.querySelectorAll(
          '[data-testid="decided-option-description"]',
        ) ?? []),
      ].map((one) => one.textContent),
    ).toEqual([
      "The implementor starts now.",
      "The planner gets your notes first.",
    ]);
    expect(pane?.textContent).toContain(
      "Because of this, kolu set the work to hand over on green",
    );
    // The index is the scan; the record is there without a press.
    expect(
      board.querySelector('[data-testid="decided-row"]')?.textContent,
    ).toContain("Approve");
    expect(drained()).toEqual([]);
  });

  it("moves the record with the selection, by press and by arrow, and marks with r", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
      question("b", decide("Change it", "Too broad.")),
    ]);
    const id = workIdOf(key("rename-the-badge"));
    reading.items = madeForYouOf(id, work);
    const board = mount();
    const pane = () => board.querySelector('[data-testid="decided-pane"]');
    const row = (text: string): HTMLElement => {
      const found = [
        ...board.querySelectorAll<HTMLElement>('[data-testid="decided-row"]'),
      ].find((one) => one.textContent?.includes(text));
      if (found === undefined) throw new Error(`no row saying ${text}`);
      return found;
    };
    expect(pane()?.textContent).toContain("Question a?");
    click(row("Header b"));
    expect(pane()?.textContent).toContain("Question b?");
    expect(row("Header b").getAttribute("aria-current")).toBe("true");
    row("Header b").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    flush();
    expect(pane()?.textContent).toContain("Question a?");
    row("Header a").dispatchEvent(
      new KeyboardEvent("keydown", { key: "r", bubbles: true }),
    );
    flush();
    expect(verbs.markDecisions).toHaveBeenCalledWith(id, ["a"], "read");
    expect(drained()).toEqual([]);
  });

  it("marks a row read through the one verb, with its work and decision", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const id = workIdOf(key("rename-the-badge"));
    reading.items = madeForYouOf(id, work);
    const board = mount();
    click(board.querySelector('[data-testid="decided-read"]'));
    expect(verbs.markDecisions).toHaveBeenCalledWith(id, ["a"], "read");
  });

  it("draws nothing once every decision has been read", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const read = markedWork(
      markOwnDecisions(work, { decisions: ["a"], to: "read", at: at(20) }),
    );
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), read);
    const board = mount();
    expect(board.querySelector('[data-testid="decided-for-you"]')).toBeNull();
  });

  it("marks every unread row, one call per work", () => {
    const badge = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const login = away(setUp("fix-the-login", "hand-over"), [
      question("b", decide("Change it", "Too broad.")),
    ]);
    const badgeId = workIdOf(key("rename-the-badge"));
    const loginId = workIdOf(key("fix-the-login"));
    reading.items = [
      ...madeForYouOf(badgeId, badge),
      ...madeForYouOf(loginId, login),
    ];
    const board = mount();
    expect(board.querySelectorAll('[data-testid="decided-work"]')).toHaveLength(
      2,
    );
    click(board.querySelector('[data-testid="decided-read-all"]'));
    expect(verbs.markDecisions).toHaveBeenCalledTimes(2);
    expect(verbs.markDecisions).toHaveBeenCalledWith(badgeId, ["a"], "read");
    expect(verbs.markDecisions).toHaveBeenCalledWith(loginId, ["b"], "read");
  });

  it("drafts a reverse about the same work, and sends nothing", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const id = workIdOf(key("rename-the-badge"));
    reading.items = madeForYouOf(id, work);
    const board = mount();
    click(board.querySelector('[data-testid="decided-reverse"]'));
    expect(composerDraftRequest()?.text).toBe(
      "About “Header a” on this work: while I was away, “Approve” was decided for me. I want this instead: ",
    );
    // The chat is pointed at the work the decision was on.
    expect(scope.aboutWork).toHaveBeenCalledWith(id);
  });

  it("drafts a follow-up about a new piece of work, and shows the whole chat", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const id = workIdOf(key("rename-the-badge"));
    reading.items = madeForYouOf(id, work);
    const board = mount();
    click(board.querySelector('[data-testid="decided-follow-up"]'));
    expect(composerDraftRequest()?.text).toBe(
      "Start a new piece of work that follows up on «rename-the-badge». There, “Header a: Approve” was decided for me, because “It covers the request.”. What I want done: ",
    );
    // NOT about this work: the request is for a new one, so the whole chat.
    expect(scope.showAllChat).toHaveBeenCalled();
  });

  it("drafts a whole sentence for a follow-up with no reason", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    const [one] = madeForYouOf(workIdOf(key("rename-the-badge")), work);
    if (one === undefined) throw new Error("no item");
    reading.items = [{ ...one, because: Option.none() }];
    const board = mount();
    click(board.querySelector('[data-testid="decided-follow-up"]'));
    expect(composerDraftRequest()?.text).toBe(
      "Start a new piece of work that follows up on «rename-the-badge». There, “Header a: Approve” was decided for me. What I want done: ",
    );
  });

  it("offers no Reverse on a finished work's row", () => {
    const ended = endWork(
      away(setUp("rename-the-badge", "hand-over"), [
        question("a", decide("Approve", "It covers the request.")),
      ]),
      { outcome: { kind: "stopped", by: "you" }, at: at(30) },
    );
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), ended);
    const board = mount();
    expect(board.querySelector('[data-testid="decided-row"]')).not.toBeNull();
    expect(board.querySelector('[data-testid="decided-reverse"]')).toBeNull();
    expect(
      board.querySelector('[data-testid="decided-pane"]')?.textContent,
    ).toContain("Stopped by you");
  });

  it("draws nothing when nothing was decided for you", () => {
    const board = mount();
    expect(board.querySelector('[data-testid="decided-for-you"]')).toBeNull();
  });

  it("answers a scroll request once, not on every return to the board", () => {
    const work = away(setUp("rename-the-badge", "hand-over"), [
      question("a", decide("Approve", "It covers the request.")),
    ]);
    reading.items = madeForYouOf(workIdOf(key("rename-the-badge")), work);
    const scroll = vi.fn();
    const proto = Element.prototype as unknown as {
      scrollIntoView?: unknown;
    };
    const was = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      // THE SIDEBAR'S ROW WAS PRESSED WHILE A WORK WAS PICKED: the board —
      // and this group — mount after the request.
      request.bump(1);
      mount();
      expect(scroll).toHaveBeenCalledTimes(1);
      // A work is picked and the reader comes back to the board: the request
      // was already answered, so nothing scrolls again.
      dispose?.();
      document.body.innerHTML = "";
      mount();
      expect(scroll).toHaveBeenCalledTimes(1);
      // ... and a NEW press is a new request.
      request.bump(2);
      flush();
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally {
      proto.scrollIntoView = was;
    }
  });
});

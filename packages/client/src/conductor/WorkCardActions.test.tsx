// @vitest-environment happy-dom
/**
 * THE LINE BEFORE A PR LINK — what a card says when decisions were made for
 * the human on it, and where a press takes them. The press goes through the
 * real listing, because the point is that the route carries the view: the
 * work is picked with its Details in front even when a terminal is up.
 */

import {
  ABOUT_WORK,
  type AboutWorkQuestion,
  answerAsk,
  askQuestions,
  askWhileAway,
  markOwnDecisions,
  type MergeState,
  openWork,
  type Question,
  recordEvent,
  type Work,
  workIdOf,
} from "kolu-work";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import WorkCardActions from "./WorkCardActions";
import { chosenView, pickedWork, unpickWork } from "./workListing";

const at = (minute: number): string =>
  new Date(Date.UTC(2026, 10, 20, 22, minute)).toISOString();

const KEY = {
  kind: "branch",
  host: "local",
  repo: "/srv/example",
  branch: "rename-the-badge",
  repoBy: { kind: "git" },
} as const;
const ID = workIdOf(KEY);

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
  return answerAsk(
    askQuestions(
      openWork({
        key: KEY,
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
          ["q-green", [onGreen]],
        ]),
      },
    },
  );
};

const decide = (id: string): AboutWorkQuestion => ({
  id,
  topic: "work",
  question: `Question ${id}?`,
  header: { kind: "header", text: `Header ${id}` },
  options: ["Approve", "Change it"],
  descriptions: {},
  multiple: false,
  file: { kind: "none" },
  whenAway: { kind: "decide", picked: ["Approve"], because: "Fine." },
});

const decided = (
  onGreen: "merge" | "hand-over",
  questions: ReadonlyArray<AboutWorkQuestion>,
): Work =>
  askWhileAway(setUp(onGreen), {
    ask: "ask-away",
    questions,
    since: at(5),
    at: at(10),
  }).work;

/** A green pull request, as the work's own timeline records one. */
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

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  unpickWork();
});

const mount = (work: Work): HTMLElement => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <WorkCardActions id={ID} work={work} />, root);
  flush();
  return root;
};

const strip = (el: HTMLElement): HTMLElement | null =>
  el.querySelector<HTMLElement>('[data-testid="work-decided-strip"]');

describe("the line before the PR link", () => {
  it("says 'before you merge' when the merge is the human's, for one decision", () => {
    const work = greenPr(decided("merge", [decide("a")]), 30);
    expect(strip(mount(work))?.textContent).toBe(
      "Before you merge: 1 decision was made for you here. Read it →",
    );
  });

  it("says the plain words for more than one, in the plural", () => {
    const work = decided("hand-over", [decide("a"), decide("b")]);
    expect(strip(mount(work))?.textContent).toBe(
      "2 decisions were made for you here. Read them →",
    );
  });

  it("draws nothing when everything has been read", () => {
    const work = decided("hand-over", [decide("a")]);
    const read = markOwnDecisions(work, {
      decisions: ["a"],
      to: "read",
      at: at(20),
    });
    if (read.kind !== "marked") throw new Error("the fixture refused the mark");
    expect(strip(mount(read.work))).toBeNull();
  });

  it("opens the work with its Details in front", () => {
    const work = decided("hand-over", [decide("a")]);
    const el = mount(work);
    const line = strip(el);
    if (line === null) throw new Error("the strip did not render");
    line.click();
    flush();
    expect(pickedWork()).toBe(ID);
    expect(chosenView()).toBe("details");
  });
});

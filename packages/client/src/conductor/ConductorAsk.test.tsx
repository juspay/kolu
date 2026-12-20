// @vitest-environment happy-dom
/**
 * A QUESTION THAT HAS BEEN ANSWERED IS STILL A QUESTION.
 *
 * What a settled card owes a reader is the exchange — every question, and what
 * was said to it — rather than the one word for how it ended. These hold the
 * four endings a card can be found in a day later: answered with picks and
 * typed words, declined, withdrawn, and a card settled by a kolu that kept no
 * answers at all. The last one is the compatibility case: a conversation on
 * disk from before, which must still read as the questions it asked.
 *
 * The adapter's wrapper sentence is held here too, because it is what the
 * human saw INSTEAD of their answer: a form whose fields carry their own
 * labels does not print it, and an ask whose message IS the question (a
 * permission request, a single unlabelled field) still does.
 *
 * And the form itself holds ONE ANSWER PER QUESTION: the second half of these
 * watches what the adapter is handed after a pick, after typed words, and
 * after both — a single-choice question sends one of them, a multi-choice
 * question sends the list it is.
 */

import {
  type AskAnswer,
  type AskField,
  type ConductorAskRow,
  YES_NO,
} from "kolu-common/conductor";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What the agent is told. A settled card answers nothing — its buttons are
 *  gone — but a waiting one hands this exactly what it is sending, which is
 *  the fact the exclusivity tests are about. */
const answer = vi.hoisted(() => vi.fn());

vi.mock("./useConductor", () => ({
  useConductor: () => ({ answer }),
}));

import ConductorAsk from "./ConductorAsk";
import { forgetAskDraft, setAskDraft } from "./drafts";

const choice = (
  key: string,
  label: string | null,
  values: ReadonlyArray<string>,
): AskField => ({
  key,
  label,
  hint: null,
  kind: "choice",
  choices: values.map((value) => ({
    value,
    label: value,
    hint: null,
    preview: null,
  })),
  required: true,
  attachedTo: null,
});

/** The same question asked as a LIST: `choices`, which keeps every option
 *  pressed and keeps the typed words beside them. */
const multiChoice = (
  key: string,
  label: string | null,
  values: ReadonlyArray<string>,
): AskField => ({
  ...choice(key, label, values),
  kind: "choices",
  required: false,
});

const text = (
  key: string,
  label: string | null,
  attachedTo: string | null,
): AskField => ({
  key,
  label,
  hint: null,
  kind: "text",
  choices: [],
  required: false,
  attachedTo,
});

/** The shape the Claude Code adapter sends for an `AskUserQuestion`: a wrapper
 *  sentence, labelled questions, and an "Other" box attached to one of them. */
const FIELDS: ReadonlyArray<AskField> = [
  choice("mode", "Mode", ["trivial", "thorough"]),
  choice("implementor", "Implementor", ["omp", "claude"]),
  text("implementor_other", "Other", "implementor"),
];

const askRow = (
  ask: Partial<ConductorAskRow["ask"]> = {},
  rowText = "Please answer the following questions.",
): ConductorAskRow => ({
  id: "ask:1",
  seq: 3,
  since: "2026-01-01T00:00:00.000Z",
  kind: "ask",
  text: rowText,
  ask: { fields: FIELDS, link: null, outcome: null, ...ask },
});

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

function mount(row: ConductorAskRow): HTMLElement {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <ConductorAsk row={row} />, root);
  return root;
}

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  // The drafts store outlives a mount: a half-filled form left behind would be
  // the next test's starting state.
  forgetAskDraft("ask:1");
  answer.mockClear();
});

/** Every question line as a person reads it, in order. */
const lines = (el: HTMLElement): string[] =>
  [...el.querySelectorAll('[data-testid="conductor-ask-answer"]')].map((line) =>
    (line.textContent ?? "").trim(),
  );

const outcome = (el: HTMLElement): string | undefined =>
  el
    .querySelector('[data-testid="conductor-ask-outcome"]')
    ?.textContent?.trim();

const lead = (el: HTMLElement): string | undefined =>
  el.querySelector('[data-testid="conductor-ask-text"]')?.textContent?.trim();

describe("a settled ask card", () => {
  it("reads as the record: each question with what was answered", () => {
    const el = mount(
      askRow({
        outcome: {
          how: "answered",
          answers: [
            { key: "mode", values: ["trivial"] },
            { key: "implementor", values: ["omp"] },
            {
              key: "implementor_other",
              values: ["anthropic/claude-opus-5-5"],
            },
          ],
        },
      }),
    );
    // The typed "Other" joins the question it extends rather than standing as
    // a question of its own — that is how it was asked.
    expect(lines(el)).toEqual([
      "Mode — trivial",
      "Implementor — omp · anthropic/claude-opus-5-5",
    ]);
    expect(outcome(el)).toBe("answered");
    // The form is GONE: a settled question is not answerable twice.
    expect(el.querySelector('[data-testid="conductor-ask-submit"]')).toBeNull();
  });

  it("does not print the adapter's wrapper sentence over labelled fields", () => {
    const el = mount(askRow({ outcome: { how: "answered", answers: [] } }));
    expect(lead(el)).toBeUndefined();
    expect(el.textContent).not.toContain("Please answer the following");
  });

  it("keeps the message when it IS the question", () => {
    // One unlabelled field: the question travels as the ask's own message, so
    // dropping it would leave a card asking nothing.
    const el = mount(
      askRow(
        {
          fields: [choice("days", null, ["7", "30"])],
          outcome: {
            how: "answered",
            answers: [{ key: "days", values: ["30"] }],
          },
        },
        "Retention in days for the new bucket?",
      ),
    );
    expect(lead(el)).toBe("Retention in days for the new bucket?");
    expect(lines(el)).toEqual(["Retention in days for the new bucket? — 30"]);
  });

  it("shows the questions when the person would not say", () => {
    const el = mount(askRow({ outcome: { how: "declined", answers: [] } }));
    expect(lines(el)).toEqual(["Mode", "Implementor"]);
    expect(outcome(el)).toBe("declined");
  });

  it("shows the questions when the agent took them back", () => {
    const el = mount(askRow({ outcome: { how: "withdrawn", answers: [] } }));
    expect(lines(el)).toEqual(["Mode", "Implementor"]);
    expect(outcome(el)).toBe("withdrawn");
  });

  it("shows the questions of a card answered before answers were kept", () => {
    // A conversation restored from disk: `answered`, and nothing recorded per
    // field. The questions are still the record.
    const el = mount(askRow({ outcome: { how: "answered", answers: [] } }));
    expect(lines(el)).toEqual(["Mode", "Implementor"]);
    expect(outcome(el)).toBe("answered");
  });

  it("still draws the message and the form for a question still waiting", () => {
    // A permission request: no fields, so the message is the whole ask.
    const el = mount(askRow({ fields: [] }, "Allow `rm -rf /tmp/x`?"));
    expect(lead(el)).toBe("Allow `rm -rf /tmp/x`?");
    expect(lines(el)).toEqual([]);
    expect(
      el.querySelector('[data-testid="conductor-ask-submit"]'),
    ).not.toBeNull();
  });
});

/** The chip for one option of one question. */
const option = (el: HTMLElement, field: string, value: string): HTMLElement => {
  const chip = el.querySelector<HTMLElement>(
    `[data-testid="conductor-ask-option"][data-field="${field}"][data-value="${value}"]`,
  );
  if (chip === null) throw new Error(`no option \`${value}\` for \`${field}\``);
  return chip;
};

/** Is that chip showing as pressed? The card's own mark, not its colours. */
const selected = (el: HTMLElement, field: string, value: string): boolean =>
  option(el, field, value).hasAttribute("data-active");

/** A chip pressed, and the frame the card redraws in. */
const pick = (el: HTMLElement, field: string, value: string): void => {
  option(el, field, value).click();
  flush();
};

/** The "Other" box of the question it is attached to. */
const otherBox = (el: HTMLElement, field: string): HTMLInputElement => {
  const box = el.querySelector<HTMLInputElement>(
    `[data-testid="conductor-ask-other"][data-field="${field}"]`,
  );
  if (box === null) throw new Error(`no "Other" box \`${field}\``);
  return box;
};

/** Words typed, as the browser delivers them: the value lands on the element
 *  and one `input` event follows — then the frame the card redraws in. */
const type = (box: HTMLInputElement, words: string): void => {
  box.value = words;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};

/** What the adapter was handed by the last Answer press. */
const sent = (): ReadonlyArray<AskAnswer> => {
  const call = answer.mock.calls.at(-1);
  if (call === undefined) throw new Error("the agent was told nothing");
  return call[1] as ReadonlyArray<AskAnswer>;
};

const submit = (el: HTMLElement): void => {
  el.querySelector<HTMLElement>(
    '[data-testid="conductor-ask-submit"]',
  )?.click();
  flush();
};

describe("a question still waiting", () => {
  it("sends the typed words alone when they replace a pick", () => {
    // The session that made this a bug: `OpenCode` pressed, `omp` typed, and
    // the agent told both.
    const el = mount(askRow());
    pick(el, "implementor", "omp");
    type(otherBox(el, "implementor_other"), "anthropic/claude-opus-5-5");
    // The pick let go the moment the words arrived — on screen, before Answer.
    expect(selected(el, "implementor", "omp")).toBe(false);
    submit(el);
    expect(sent()).toEqual([
      { key: "implementor_other", values: ["anthropic/claude-opus-5-5"] },
    ]);
  });

  it("sends the pick alone when it replaces typed words", () => {
    const el = mount(askRow());
    type(otherBox(el, "implementor_other"), "anthropic/claude-opus-5-5");
    pick(el, "implementor", "omp");
    expect(selected(el, "implementor", "omp")).toBe(true);
    expect(otherBox(el, "implementor_other").value).toBe("");
    submit(el);
    expect(sent()).toEqual([{ key: "implementor", values: ["omp"] }]);
  });

  it("sends one answer even if the draft somehow holds both", () => {
    // Not reachable by clicking — the writers see to that. What is pinned here
    // is that the ANSWER is derived, so a draft written by anything else still
    // leaves the agent with one answer, the words the options could not say.
    const el = mount(askRow());
    setAskDraft("ask:1", "implementor", ["omp"]);
    setAskDraft("ask:1", "implementor_other", ["opencode"]);
    flush();
    submit(el);
    expect(sent()).toEqual([
      { key: "implementor_other", values: ["opencode"] },
    ]);
  });

  it("keeps every pick and the typed words for a multi-choice question", () => {
    const el = mount(
      askRow({
        fields: [
          multiChoice("harnesses", "Harnesses", ["omp", "claude"]),
          text("harnesses_other", "Other", "harnesses"),
        ],
      }),
    );
    pick(el, "harnesses", "omp");
    pick(el, "harnesses", "claude");
    type(otherBox(el, "harnesses_other"), "opencode");
    expect(selected(el, "harnesses", "omp")).toBe(true);
    expect(selected(el, "harnesses", "claude")).toBe(true);
    submit(el);
    expect(sent()).toEqual([
      { key: "harnesses", values: ["omp", "claude"] },
      { key: "harnesses_other", values: ["opencode"] },
    ]);
  });

  it("keeps one of Yes and No, and lets typed words replace them", () => {
    const el = mount(
      askRow({
        fields: [
          {
            ...choice("green", "On green", []),
            kind: "boolean",
          },
          text("green_other", "Other", "green"),
        ],
      }),
    );
    // `YES_NO` rather than a spelling of our own: it is what a boolean's chips
    // carry and what the agent is sent.
    pick(el, "green", YES_NO.yes);
    expect(selected(el, "green", YES_NO.yes)).toBe(true);
    type(otherBox(el, "green_other"), "only if the PR is mine");
    expect(selected(el, "green", YES_NO.yes)).toBe(false);
    submit(el);
    expect(sent()).toEqual([
      { key: "green_other", values: ["only if the PR is mine"] },
    ]);
  });
});

describe("an option's preview", () => {
  const OAK = "┌──────┐\n  oak  │\n└──────┘";
  const BIRCH = "  birch\n    bark";

  /** One question whose options carry previews — all but `pine`. */
  const woods = (outcome: ConductorAskRow["ask"]["outcome"] = null) =>
    askRow({
      fields: [
        {
          ...choice("wood", "Wood", []),
          choices: [
            { value: "oak", label: "oak", hint: null, preview: OAK },
            { value: "birch", label: "birch", hint: null, preview: BIRCH },
            { value: "pine", label: "pine", hint: null, preview: null },
          ],
        },
        text("wood_other", "Other", "wood"),
      ],
      outcome,
    });

  const preview = (el: HTMLElement) =>
    el.querySelector<HTMLElement>('[data-testid="conductor-ask-preview"]');

  it("shows the first preview before anything is picked, exactly as written", () => {
    const shown = preview(mount(woods()));
    expect(shown?.dataset["field"]).toBe("wood");
    expect(shown?.dataset["value"]).toBe("oak");
    expect(shown?.querySelector("pre")?.textContent).toBe(OAK);
  });

  it("follows a pick, and goes when the pick has none", () => {
    const el = mount(woods());
    pick(el, "wood", "birch");
    expect(preview(el)?.dataset["value"]).toBe("birch");
    expect(preview(el)?.querySelector("pre")?.textContent).toBe(BIRCH);
    pick(el, "wood", "pine");
    expect(preview(el)).toBeNull();
  });

  it("is not drawn for a question whose options have none", () => {
    expect(preview(mount(askRow()))).toBeNull();
  });

  it("is not drawn on a settled card", () => {
    const el = mount(
      woods({ how: "answered", answers: [{ key: "wood", values: ["oak"] }] }),
    );
    expect(preview(el)).toBeNull();
  });
});

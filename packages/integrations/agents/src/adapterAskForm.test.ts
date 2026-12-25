/**
 * WHAT THE PINNED ADAPTER ASKS A PERSON WITH — its `AskUserQuestion` form,
 * built by the REAL, PACKAGED adapter's own `dist/elicitation.js` (under
 * `KOLU_ACP_ADAPTER`, the bare derivation `driving` wraps) and read the way
 * kolu reads it, through `@kolu/acp`'s `formOf`.
 *
 * WHY IT IS NOT A FIXTURE: the two facts a person sees on the form are the
 * adapter's, not kolu's. Each "Other" box must say which question it belongs
 * to — upstream sends that marker to JetBrains' client only, and kolu's
 * `custom-answer-says-its-question` patch is what sends it to kolu, which
 * leaves `askUserQuestionsToCreateRequest`'s `airClient` at its default. And
 * each option's `preview` must survive the trip under
 * `_meta["_claude/askUserQuestionOption"]`. A pin bump that moves either
 * fails here, not on a person's screen.
 *
 * AND WHERE THE WORDS TRAVEL, which kolu's form reads to decide what to
 * print: an option's `description` arrives as that choice's `hint`; ONE
 * question's sentence is the form's message and its field has no hint; SEVERAL
 * questions each carry their sentence as their field's hint, under a filler
 * message.
 *
 * NOTHING IS STARTED: the function is a pure builder, imported straight out of
 * the package. No subprocess, no CLI, no conversation.
 *
 * SKIPPED where `KOLU_ACP_ADAPTER` is not baked (a bare `vitest` with no nix
 * env).
 */

import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";

import { type Form, formOf, Refused } from "@kolu/acp";

const ADAPTER = process.env["KOLU_ACP_ADAPTER"] ?? "";

/** One question in the `AskUserQuestion` tool's own input shape. */
interface Question {
  readonly question: string;
  readonly header?: string;
  readonly multiSelect?: boolean;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly description?: string;
    readonly preview?: string;
  }>;
}

type Build = (
  questions: ReadonlyArray<Question>,
  sessionId: string,
  toolCallId: string,
) => Parameters<typeof formOf>[0];

describe.skipIf(ADAPTER === "")(
  "the form the packaged adapter asks a question with",
  () => {
    let build: Build;

    beforeAll(async () => {
      // A dynamic import because the module is the PACKAGED adapter's, under a
      // store path the dev shell names at run time: the packaged `dist/`,
      // patches applied, beside the adapter's `bin/`.
      const elicitation = path.join(
        path.dirname(path.dirname(ADAPTER)),
        "lib/node_modules/kolu-acp-claude/node_modules/@agentclientprotocol/claude-agent-acp/dist/elicitation.js",
      );
      const module = (await import(pathToFileURL(elicitation).href)) as {
        askUserQuestionsToCreateRequest: Build;
      };
      build = module.askUserQuestionsToCreateRequest;
    });

    /** The adapter's form for these questions, as kolu reads it. */
    const formFor = (questions: ReadonlyArray<Question>): Form => {
      const form = formOf(build(questions, "s1", "call-1"));
      if (form instanceof Refused) throw new Error(form.reason);
      return form;
    };

    const fieldOf = (form: Form, key: string) => {
      const found = form.fields.find((each) => each.key === key);
      if (found === undefined) throw new Error(`no field \`${key}\``);
      return found;
    };

    test("a single-select's Other box says which question it belongs to", () => {
      const form = formFor([
        {
          question: "Which library?",
          header: "Library",
          options: [{ label: "date-fns" }, { label: "Luxon" }],
        },
      ]);
      expect(fieldOf(form, "question_0").kind).toBe("choice");
      expect(fieldOf(form, "question_0_custom")).toMatchObject({
        kind: "text",
        attachedTo: "question_0",
      });
    });

    test("a multi-select's Other box says which question it belongs to", () => {
      const form = formFor([
        {
          question: "Which features?",
          header: "Features",
          multiSelect: true,
          options: [{ label: "Search" }, { label: "Journal" }],
        },
      ]);
      expect(fieldOf(form, "question_0").kind).toBe("choices");
      expect(fieldOf(form, "question_0_custom")).toMatchObject({
        kind: "text",
        attachedTo: "question_0",
      });
    });

    /** A mockup as the agent writes one: lines, leading spaces, columns. */
    const MOCKUP =
      "┌─ Form ──────┐\n  name   [___]\n  email  [___]\n└─────────────┘";

    test.each([
      false,
      true,
    ])("each option keeps the preview it was sent with, or has none (multi-select: %s)", (multiSelect) => {
      const form = formFor([
        {
          question: "Which layout?",
          header: "Layout",
          multiSelect,
          options: [
            { label: "Form", description: "A form", preview: MOCKUP },
            { label: "Plain" },
            { label: "Code", preview: "const x = 1;\n  // indented" },
          ],
        },
      ]);
      expect(
        fieldOf(form, "question_0").choices.map((choice) => choice.preview),
      ).toEqual([MOCKUP, null, "const x = 1;\n  // indented"]);
    });

    test.each([
      false,
      true,
    ])("each option keeps its description as its hint, or has none (multi-select: %s)", (multiSelect) => {
      const form = formFor([
        {
          question: "Which finish should the shelves get?",
          header: "Finish",
          multiSelect,
          options: [
            { label: "oil", description: "Soaks in and darkens the grain" },
            { label: "paint" },
          ],
        },
      ]);
      expect(
        fieldOf(form, "question_0").choices.map((choice) => choice.hint),
      ).toEqual(["Soaks in and darkens the grain", null]);
    });

    test("one question travels as the form's message, and its field has no hint", () => {
      const form = formFor([
        {
          question: "Which wood for the shelves?",
          header: "Wood",
          options: [{ label: "oak" }, { label: "pine" }],
        },
      ]);
      expect(form.message).toBe("Which wood for the shelves?");
      expect(fieldOf(form, "question_0")).toMatchObject({
        label: "Wood",
        hint: null,
      });
    });

    test("several questions each carry their sentence as their field's hint, under a filler message", () => {
      const form = formFor([
        {
          question: "Which wood for the shelves?",
          header: "Wood",
          options: [{ label: "oak" }, { label: "pine" }],
        },
        {
          question: "Which finish should they get?",
          header: "Finish",
          options: [{ label: "oil" }, { label: "paint" }],
        },
      ]);
      expect(form.message).toBe("Please answer the following questions.");
      expect(fieldOf(form, "question_0")).toMatchObject({
        label: "Wood",
        hint: "Which wood for the shelves?",
      });
      expect(fieldOf(form, "question_1")).toMatchObject({
        label: "Finish",
        hint: "Which finish should they get?",
      });
    });
  },
);

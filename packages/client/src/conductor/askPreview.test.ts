/**
 * WHICH OPTION'S PREVIEW A QUESTION SHOWS — every branch of the rule: focus,
 * then the last pick, then the first option that has one; nothing for an
 * option without one, a question none of whose options has one, or a question
 * that is not a choice at all.
 */

import type { AskField } from "kolu-common/conductor";
import { describe, expect, it } from "vitest";
import { askPreview } from "./askPreview";

const OAK = "┌──────┐\n  oak  │\n└──────┘";
const BIRCH = "  birch\n    bark";

const question = (
  kind: AskField["kind"],
  previews: Record<string, string | null>,
): AskField => ({
  key: "question_0",
  label: "Wood",
  hint: null,
  kind,
  choices: Object.entries(previews).map(([value, preview]) => ({
    value,
    label: value.toUpperCase(),
    hint: null,
    preview,
  })),
  required: false,
  attachedTo: null,
});

const woods = question("choice", { pine: null, oak: OAK, birch: BIRCH });

describe("the preview a question shows", () => {
  it("is the first option that has one, before anything is touched", () => {
    expect(askPreview(woods, [], null)).toEqual({
      value: "oak",
      label: "OAK",
      text: OAK,
    });
  });

  it("follows the pick", () => {
    expect(askPreview(woods, ["birch"], null)?.value).toBe("birch");
  });

  it("follows keyboard focus over the pick", () => {
    expect(askPreview(woods, ["birch"], "oak")?.value).toBe("oak");
  });

  it("is none when the option it lands on has none", () => {
    expect(askPreview(woods, ["pine"], null)).toBeNull();
    expect(askPreview(woods, ["oak"], "pine")).toBeNull();
  });

  it("is the one picked LAST on a multi-select", () => {
    const many = question("choices", { pine: null, oak: OAK, birch: BIRCH });
    expect(askPreview(many, ["birch", "oak"], null)?.value).toBe("oak");
    expect(askPreview(many, ["oak", "pine"], null)).toBeNull();
    expect(askPreview(many, [], "birch")?.text).toBe(BIRCH);
  });

  it("is none for a question none of whose options has one", () => {
    const plain = question("choice", { pine: null, fir: null });
    expect(askPreview(plain, [], null)).toBeNull();
    expect(askPreview(plain, ["fir"], "pine")).toBeNull();
  });

  it("is none for a question that is not a choice", () => {
    expect(askPreview({ ...woods, kind: "text" }, [], null)).toBeNull();
  });
});

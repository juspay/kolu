/** The words a message's mark is drawn in — one per mark, so a mark the
 *  transcript did not know about cannot read as another. */

import { Delivery } from "@kolu/acp/wire";
import { describe, expect, it } from "vitest";
import { type Mark, markWords } from "./markWords";

const MARKS: ReadonlyArray<Mark> = ["queued", ...Delivery.literals];

describe("the words of a message's mark", () => {
  it("gives every mark words of its own", () => {
    const words = MARKS.map((mark) => markWords(mark));
    expect(new Set(words).size).toBe(MARKS.length);
  });

  it("says a message a cancel ended while it waited was cancelled before it ran", () => {
    expect(markWords("cancelled")).toBe("cancelled before it ran");
  });
});

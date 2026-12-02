import { describe, expect, it } from "vitest";
import { AWAY_HEADING, awayBlock } from "./awayBlock.ts";

describe("the away block", () => {
  it("says the human is here, under its heading", () => {
    const block = awayBlock(null);
    expect(block.startsWith(`${AWAY_HEADING}\n\n`)).toBe(true);
    expect(block).toContain("The human is here.");
    expect(block).not.toContain("away since");
  });

  it("says since when the human is away, under the same heading", () => {
    const block = awayBlock({
      since: "2026-11-20T23:02:00.000Z",
      until: "2026-11-21T11:02:00.000Z",
      turnedAway: 0,
    });
    expect(block.startsWith(`${AWAY_HEADING}\n\n`)).toBe(true);
    expect(block).toContain(
      "The human is away since 2026-11-20T23:02:00.000Z, until 2026-11-21T11:02:00.000Z unless they come back sooner.",
    );
    expect(block).not.toContain("The human is here.");
  });
});

/**
 * "Is this kaval answering slowly?" — the truth table behind the notice a user
 * reads while a daemon is slow.
 *
 * `since` is the START of the first check in the spell, never the answer's
 * arrival time: the notice says when it began, and a second slow answer inside
 * the same spell must not move it (a browser that saw the value move would think
 * it was a new event).
 */
import { describe, expect, it } from "vitest";
import { makeKavalSlowness } from "./kavalSlowness.ts";

const SLOW_AFTER = 5_000;

describe("makeKavalSlowness", () => {
  it("an outstanding probe marks the spell at the probe's own start", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    expect(slowness.outstanding(1_000)).toBe(1_000);
  });

  it("a slow answer marks the spell only when it crossed the threshold", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    expect(slowness.answered(2_000, 1)).toBeUndefined();
    expect(slowness.answered(2_000, SLOW_AFTER + 1)).toBe(2_000);
  });

  it("a later slow answer keeps the FIRST start of the spell", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    expect(slowness.answered(1_000, SLOW_AFTER + 1)).toBe(1_000);
    expect(slowness.answered(9_000, SLOW_AFTER + 1)).toBe(1_000);
    expect(slowness.outstanding(20_000)).toBe(1_000);
  });

  it("an on-time answer clears the spell", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    slowness.unanswered(1_000);
    expect(slowness.answered(2_000, 1)).toBeUndefined();
  });

  it("an unanswered probe marks, and 'nothing listening' clears", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    expect(slowness.unanswered(3_000)).toBe(3_000);
    expect(slowness.gone()).toBeUndefined();
  });

  it("after a clear, a new spell gets its own start", () => {
    const slowness = makeKavalSlowness(SLOW_AFTER);
    slowness.unanswered(1_000);
    slowness.answered(2_000, 1);
    expect(slowness.unanswered(5_000)).toBe(5_000);
  });
});

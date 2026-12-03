/** The LEFT-BEHIND verdict, as a pure truth table — no reactive owner, no
 *  store, no toast. padi restores a session by itself now, so a spawn that
 *  fails during that restore leaves a PARKED row beside live tiles: invisible
 *  (a parked row is no tile) and unreachable (the restore card shows only on an
 *  empty canvas). These pin exactly when kolu says so. */

import { describe, expect, it } from "vitest";
import { leftBehindCount, leftBehindMessage } from "./leftBehind";

describe("leftBehindCount", () => {
  it("answers the parked count when terminals came back and some did not", () => {
    expect(leftBehindCount({ live: 3, parked: 2 }, false)).toBe(2);
    expect(leftBehindCount({ live: 1, parked: 1 }, false)).toBe(1);
  });

  it("says nothing when nothing is parked", () => {
    expect(leftBehindCount({ live: 3, parked: 0 }, false)).toBeNull();
  });

  it("says nothing on an ALL-parked canvas — that is the restore card's screen", () => {
    expect(leftBehindCount({ live: 0, parked: 4 }, false)).toBeNull();
  });

  it("says nothing on an empty host", () => {
    expect(leftBehindCount({ live: 0, parked: 0 }, false)).toBeNull();
  });

  it("stays silent while a restore is in flight — a mixed census is what a restore IS", () => {
    expect(leftBehindCount({ live: 2, parked: 3 }, true)).toBeNull();
    // …and speaks the moment that window closes with rows still parked.
    expect(leftBehindCount({ live: 2, parked: 3 }, false)).toBe(3);
  });
});

describe("leftBehindMessage", () => {
  it("says what is true of BOTH mixed canvases — no failure nobody had", () => {
    // "some live, some parked" is also a cold start where a person made a
    // terminal beside the restore card: nothing was tried, so nothing could
    // have failed. One sentence, true either way.
    expect(leftBehindMessage(2)).toBe(
      "2 terminals from your saved session are not back yet. They are still saved on this host.",
    );
    expect(leftBehindMessage(1)).toBe(
      "1 terminal from your saved session is not back yet. It is still saved on this host.",
    );
  });
});

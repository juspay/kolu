import { describe, expect, it } from "vitest";
import { ompSteerPane } from "./steer-pane.ts";

/** The steering pane as omp 18.20.2 drew it in an 80-column kolu terminal on
 *  2026-11-15, while an eval cell it could not interrupt held a steer. */
const HELD = [
  "│ print('EVAL2DONE')                                                           │",
  "╰──────────────────────────────────────────────────────────────────────────────╯",
  "",
  " Steering · 1 ",
  "   1. STEER-FOUR: also say the word LYCHEE. ",
  "   └ Alt+↑ to edit ",
  "",
  "  ⎋ sleep 150 again                            😴 SLEEP: Run sleep 90 echo SLEPT",
  "╰─                                                                              ",
].join("\n");
/** The same pane holding a 654-byte line (cut at the width) and a multiline
 *  paste (joined with `↵`) — both captured from the same run. */
const HELD_LONG = HELD.replace(
  "STEER-FOUR: also say the word LYCHEE. ",
  "STEER-THREE: this is a deliberately long single line, the length of a re… ",
);
const HELD_MULTILINE = HELD.replace(
  "STEER-FOUR: also say the word LYCHEE. ",
  "STEER-FIVE, a multiline steer. ↵ Line two of it. ↵ When you reply, also … ",
);
/** The words still in the INPUT BOX — typed, and no Enter has reached them. */
const TYPED_ONLY = [
  "  ⎋ sleep 150                                  😴 SLEEP: Run sleep 90 echo SLEPT",
  "╰─ STEER-FOUR: also say the word LYCHEE.                                       ",
].join("\n");

describe("ompSteerPane", () => {
  it("finds a short line, a line cut at the width, and a multiline paste in the pane", () => {
    expect(ompSteerPane(HELD, "STEER-FOUR: also say the word LYCHEE.")).toEqual(
      {
        kind: "holds",
      },
    );
    expect(
      ompSteerPane(
        HELD_LONG,
        `STEER-THREE: this is a deliberately long single line, the length of a real brief, ${"padding ".repeat(60)}`,
      ),
    ).toEqual({ kind: "holds" });
    expect(
      ompSteerPane(
        HELD_MULTILINE,
        "STEER-FIVE, a multiline steer.\nLine two of it.\nWhen you reply, also say the word GUAVA.",
      ),
    ).toEqual({ kind: "holds" });
  });

  it("words still in the input box, or another message in the pane, are ABSENT", () => {
    expect(
      ompSteerPane(TYPED_ONLY, "STEER-FOUR: also say the word LYCHEE."),
    ).toEqual({ kind: "absent" });
    expect(ompSteerPane(HELD, "a different message entirely")).toEqual({
      kind: "absent",
    });
  });

  it("a pane whose rows do not parse into the count it states is UNREADABLE", () => {
    // omp says it holds two and only one row reads as an item — a wrapped
    // item, or a layout a new omp draws differently. Not an empty pane: an
    // `absent` here would be `agent_say` reporting a non-delivery nobody saw.
    const WRAPPED = [
      " Steering · 2 ",
      "   1. the first message, which wrapped onto ",
      "      a second row the item pattern cannot read ",
      "   └ Alt+↑ to edit ",
    ].join("\n");
    const reading = ompSteerPane(WRAPPED, "ship it");
    expect(reading.kind).toBe("unreadable");
    expect(reading.kind === "unreadable" && reading.why).toContain("2");
  });

  it("a pane whose header is above the rows kolu was GIVEN is UNREADABLE", () => {
    // The caller cut the screen below the pane's header: its items are off
    // the top of what this reader got, and part of a pane is not an absence.
    const tall = [
      "   7. a message kolu never sees the header of ",
      "   └ Alt+↑ to edit ",
    ].join("\n");
    expect(ompSteerPane(tall, "ship it").kind).toBe("unreadable");
  });

  it("no pane at all is ABSENT", () => {
    expect(ompSteerPane("ordinary output\n", "ship it")).toEqual({
      kind: "absent",
    });
  });
});

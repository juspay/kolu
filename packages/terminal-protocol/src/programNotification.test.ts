import { describe, expect, it } from "vitest";
import {
  admitProgramNotification,
  cleanProgramText,
  decodeOsc9,
  decodeOsc777,
  FULL_PROGRAM_NOTIFICATION_BUDGET,
  NO_OSC99_PENDING,
  OSC99_MAX_FIELD,
  OSC99_MAX_PENDING,
  type Osc99Pending,
  PROGRAM_BELL,
  PROGRAM_NOTIFICATION_BODY_MAX,
  PROGRAM_NOTIFICATION_MAX_SEQUENCE,
  PROGRAM_NOTIFICATION_TITLE_MAX,
  type ProgramNotification,
  type ProgramNotificationBudget,
  reduceOsc99,
} from "./programNotification.ts";

const b64 = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const msg = (title: string, body: string | null = null) => ({
  type: "message" as const,
  title,
  body,
});

/** Feed a run of OSC 99 sequences from nothing pending; every notification
 *  completed along the way, and what is left pending. */
function feed99(...sequences: string[]): {
  notifications: (ProgramNotification | null)[];
  pending: Osc99Pending;
} {
  let pending = NO_OSC99_PENDING;
  const notifications: (ProgramNotification | null)[] = [];
  for (const s of sequences) {
    const step = reduceOsc99(pending, s);
    pending = step.pending;
    notifications.push(step.notification);
  }
  return { notifications, pending };
}

describe("cleanProgramText", () => {
  it.each([
    ["plain words", "build done", "build done"],
    ["C0 controls go", "a\x00b\x1bc\x07d", "abcd"],
    ["DEL and C1 go", "a\x7fb\x85c\x9bd", "abcd"],
    [
      "separators become one space",
      "one\ttwo\nthree\r\nfour",
      "one two three four",
    ],
    ["whitespace runs collapse and ends trim", "  a   b  ", "a b"],
    ["a right-to-left override goes", "safe\u202Etxt.exe", "safetxt.exe"],
    [
      "every bidi and invisible format character goes",
      "a\u061Cb\u200Bc\u200Fd\u202Ae\u2060f\u2066g\u2069h\uFEFFi",
      "abcdefghi",
    ],
    [
      "tag characters, soft hyphen, invisible times and the Mongolian vowel separator go",
      "a\u{E0041}\u{E0042}b\u00ADc\u2062d\u180Ee",
      "abcde",
    ],
    [
      "interlinear annotation marks and the Hangul filler go",
      "a\uFFF9b\uFFFBc\u3164d",
      "abcd",
    ],
    ["other text passes", "café ✓ 日本", "café ✓ 日本"],
  ])("%s", (_name, input, expected) => {
    expect(cleanProgramText(input, 80)).toBe(expected);
  });

  it("cuts past the limit to exactly the limit, ending in …", () => {
    const out = cleanProgramText("x".repeat(200), 80);
    expect(Array.from(out)).toHaveLength(80);
    expect(out.endsWith("…")).toBe(true);
  });

  it("counts code points, so an emoji is never split in half", () => {
    const out = cleanProgramText("😀".repeat(100), 10);
    expect(Array.from(out)).toEqual([...Array(9).fill("😀"), "…"]);
  });

  it("keeps text exactly at the limit whole", () => {
    expect(cleanProgramText("y".repeat(80), 80)).toBe("y".repeat(80));
  });
});

describe("decodeOsc9", () => {
  it("reads the payload as the title", () => {
    expect(decodeOsc9("hello; world")).toEqual(msg("hello; world"));
  });

  it.each(
    Array.from({ length: 12 }, (_, i) => i + 1).flatMap((n) => [
      [`${n}`],
      [`${n};`],
      [`${n};1;50`],
    ]),
  )("ignores the ConEmu sub-command %s", (payload) => {
    expect(decodeOsc9(payload)).toBeNull();
  });

  it.each([
    ["13;x"],
    ["0;x"],
    ["4x"],
    ["100"],
  ])("reads %s as a message, not a sub-command", (payload) => {
    expect(decodeOsc9(payload)).toEqual(msg(payload));
  });

  it("says nothing for an empty or all-invisible payload", () => {
    expect(decodeOsc9("")).toBeNull();
    expect(decodeOsc9(" \u200B\x07 ")).toBeNull();
    // Only invisible characters: tag characters, a soft hyphen, a filler.
    expect(decodeOsc9("\u{E0041}\u{E0042}")).toBeNull();
    expect(decodeOsc9("\u00AD\u3164\u2062")).toBeNull();
  });

  it("cleans and cuts the title", () => {
    const out = decodeOsc9(`\u202E${"z".repeat(500)}`);
    expect(out?.type).toBe("message");
    if (out?.type !== "message") return;
    expect(Array.from(out.title)).toHaveLength(PROGRAM_NOTIFICATION_TITLE_MAX);
    expect(out.title.startsWith("z")).toBe(true);
  });

  it("ignores a sequence past the length limit whole", () => {
    expect(
      decodeOsc9("a".repeat(PROGRAM_NOTIFICATION_MAX_SEQUENCE + 1)),
    ).toBeNull();
    expect(
      decodeOsc9("a".repeat(PROGRAM_NOTIFICATION_MAX_SEQUENCE)),
    ).not.toBeNull();
  });
});

describe("decodeOsc777", () => {
  it("reads notify;title;body", () => {
    expect(decodeOsc777("notify;T;B")).toEqual(msg("T", "B"));
  });

  it("keeps every `;` after the title in the body", () => {
    expect(decodeOsc777("notify;T;B;C")).toEqual(msg("T", "B;C"));
  });

  it("reads a title with no body", () => {
    expect(decodeOsc777("notify;Done")).toEqual(msg("Done"));
    expect(decodeOsc777("notify;Done;")).toEqual(msg("Done"));
  });

  it("uses the body as the title when the title is empty", () => {
    expect(decodeOsc777("notify;;only body")).toEqual(msg("only body"));
  });

  it.each([
    ["notify"],
    ["notify;"],
    ["notify;;"],
    ["preexec"],
    ["Notify;T;B"],
    ["x;notify;T"],
  ])("says nothing for %s", (payload) => {
    expect(decodeOsc777(payload)).toBeNull();
  });

  it("cuts the body to its limit", () => {
    const out = decodeOsc777(`notify;T;${"b".repeat(1000)}`);
    expect(out?.type).toBe("message");
    if (out?.type !== "message") return;
    expect(Array.from(out.body ?? "")).toHaveLength(
      PROGRAM_NOTIFICATION_BODY_MAX,
    );
  });

  it("ignores a sequence past the length limit whole", () => {
    expect(
      decodeOsc777(`notify;T;${"b".repeat(PROGRAM_NOTIFICATION_MAX_SEQUENCE)}`),
    ).toBeNull();
  });
});

describe("reduceOsc99", () => {
  it("reads a bare payload as the title", () => {
    expect(feed99(";Hello").notifications).toEqual([msg("Hello")]);
  });

  it("a payload with no metadata separator says nothing", () => {
    expect(feed99("i=1").notifications).toEqual([null]);
  });

  it("joins chunks held open with d=0, then completes", () => {
    const { notifications, pending } = feed99(
      "i=1:d=0;Hel",
      "i=1:d=0;lo",
      "i=1:p=body:d=0;the ",
      "i=1:p=body;body",
    );
    expect(notifications).toEqual([null, null, null, msg("Hello", "the body")]);
    expect(pending).toEqual(NO_OSC99_PENDING);
  });

  it("completes on any d that is not 0", () => {
    expect(feed99("i=a:d=0;T", "i=a:d=2;").notifications).toEqual([
      null,
      msg("T"),
    ]);
  });

  it("keeps separate identifiers apart", () => {
    expect(
      feed99("i=a:d=0;A", "i=b:d=0;B", "i=a;", "i=b;").notifications,
    ).toEqual([null, null, msg("A"), msg("B")]);
  });

  it("decodes base64 UTF-8 with e=1", () => {
    expect(feed99(`e=1;${b64("héllo ✓")}`).notifications).toEqual([
      msg("héllo ✓"),
    ]);
  });

  it("drops the whole notification on bad base64", () => {
    const { notifications, pending } = feed99("i=x:d=0;kept?", "i=x:e=1;@@@");
    expect(notifications).toEqual([null, null]);
    expect(pending).toEqual(NO_OSC99_PENDING);
  });

  it("drops the whole notification on bad UTF-8", () => {
    expect(feed99(`e=1;${btoa("\xff\xfe")}`).notifications).toEqual([null]);
  });

  it.each([
    ["i=bad id;T"],
    [`i=${"x".repeat(65)};T`],
    ["i=;T"],
    ["i=a/b;T"],
  ])("ignores a sequence with a bad identifier: %s", (s) => {
    expect(feed99(s)).toEqual({
      notifications: [null],
      pending: NO_OSC99_PENDING,
    });
  });

  it("uses the body as the title when no title came", () => {
    expect(feed99("p=body;just body").notifications).toEqual([
      msg("just body"),
    ]);
  });

  it("says nothing when neither title nor body came", () => {
    expect(
      feed99("i=q:p=?;", "p=icon;abc", "p=close;", "p=alive;").notifications,
    ).toEqual([null, null, null, null]);
  });

  it.each([
    ["icon"],
    ["buttons"],
    ["something-new"],
  ])("p=%s is a part with no text: it adds nothing, and its d still counts", (p) => {
    expect(
      feed99(`i=z:d=0;Title`, `i=z:p=${p}:d=0;ignored`, "i=z;").notifications,
    ).toEqual([null, null, msg("Title")]);
    expect(feed99(`i=z:d=0;Title`, `i=z:p=${p};ignored`).notifications).toEqual(
      [null, msg("Title")],
    );
  });

  it("p=close drops what is held for its id and shows nothing", () => {
    const { notifications, pending } = feed99(
      "i=c:d=0;Half a title",
      "i=c:p=close;",
      "i=c;",
    );
    expect(notifications).toEqual([null, null, null]);
    expect(pending).toEqual(NO_OSC99_PENDING);
  });

  it("p=close without an identifier changes nothing", () => {
    expect(feed99("d=0;Half", "p=close;", ";way").notifications).toEqual([
      null,
      null,
      msg("Halfway"),
    ]);
  });

  it.each([
    ["?"],
    ["alive"],
  ])("p=%s is a request that changes nothing and shows nothing", (p) => {
    const held = feed99("i=c:d=0;Half a title");
    const step = reduceOsc99(held.pending, `i=c:p=${p};`);
    expect(step).toEqual({ pending: held.pending, notification: null });
    // What was held still completes as sent.
    expect(reduceOsc99(step.pending, "i=c;ending").notification).toEqual(
      msg("Half a titleending"),
    );
  });

  it("decodes base64 split across a quad, once the notification completes", () => {
    expect(
      feed99("i=s:d=0:e=1;SGVsbG8gd2", "i=s:e=1;9ybGQ=").notifications,
    ).toEqual([null, msg("Hello world")]);
  });

  it("decodes a character split between its bytes before encoding", () => {
    // "café": `caf` + the first byte of é, then its second byte.
    expect(
      feed99("i=u:d=0:e=1;Y2Fmww==", "i=u:e=1;qQ==").notifications,
    ).toEqual([null, msg("café")]);
  });

  it("decodes chunks that each carry their own padding", () => {
    // 5 and 7 bytes: each chunk ends in `=` or `==`.
    expect(b64("Build").endsWith("=")).toBe(true);
    expect(b64(" passed").endsWith("==")).toBe(true);
    expect(
      feed99(`i=p:d=0:e=1;${b64("Build")}`, `i=p:e=1;${b64(" passed")}`)
        .notifications,
    ).toEqual([null, msg("Build passed")]);
  });

  it("joins a base64 chunk and a plain chunk in one field", () => {
    expect(
      feed99(`i=m:d=0:e=1;${b64("Build ")}`, "i=m;passed").notifications,
    ).toEqual([null, msg("Build passed")]);
  });

  it(`holds at most ${OSC99_MAX_PENDING} identifiers, dropping the oldest`, () => {
    const opens = Array.from(
      { length: OSC99_MAX_PENDING + 1 },
      (_, i) => `i=n${i}:d=0;T${i}`,
    );
    const { pending } = feed99(...opens);
    expect(pending.map((c) => c.id)).toEqual(
      Array.from({ length: OSC99_MAX_PENDING }, (_, i) => `n${i + 1}`),
    );
    // The dropped one starts again from nothing.
    expect(reduceOsc99(pending, "i=n0;").notification).toBeNull();
  });

  describe(`a field past ${OSC99_MAX_FIELD} code units as sent`, () => {
    const bytesB64 = (bytes: Uint8Array): string =>
      btoa(String.fromCharCode(...bytes));
    const chunked = (text: string, size: number): string[] =>
      Array.from({ length: Math.ceil(text.length / size) }, (_, i) =>
        text.slice(i * size, (i + 1) * size),
      );
    /** The message the last of `sequences` completed. */
    const completed = (...sequences: string[]) => {
      const last = feed99(...sequences).notifications.at(-1);
      if (last?.type !== "message")
        throw new Error(`expected a message, got ${JSON.stringify(last)}`);
      return last;
    };

    it("keeps its beginning and takes nothing after the chunk that filled it", () => {
      const last = completed(
        "i=t:d=0;Deploy ",
        `i=t:d=0;${"x".repeat(4090)}`,
        "i=t;done",
      );
      expect(last.title.startsWith("Deploy xxx")).toBe(true);
      expect(last.title).not.toContain("done");
      expect(Array.from(last.title)).toHaveLength(80);
    });

    it("cuts a base64 body sent in 4096-character chunks, keeping the title", () => {
      // 4,001 bytes of text: 2,000 two-byte characters and one more byte.
      const pieces = chunked(b64(`${"é".repeat(2000)}x`), 4096);
      const last = completed(
        "i=b:d=0;Title",
        ...pieces.map(
          (piece, at) =>
            `i=b:p=body:e=1${at < pieces.length - 1 ? ":d=0" : ""};${piece}`,
        ),
      );
      expect(last.title).toBe("Title");
      expect(last.body?.startsWith("ééé")).toBe(true);
      expect(Array.from(last.body ?? "")).toHaveLength(240);
    });

    it("cuts a body of chunks each encoded on its own, split inside characters", () => {
      // 6,000 bytes in chunks of at most 2,047 bytes, each base64'd alone, so
      // the chunks end inside a two-byte character.
      const bytes = new TextEncoder().encode("é".repeat(3000));
      const pieces = [0, 2047, 4094].map((from) =>
        bytesB64(bytes.subarray(from, from + 2047)),
      );
      const last = completed(
        "i=c:d=0;Title",
        ...pieces.map(
          (piece, at) =>
            `i=c:p=body:e=1${at < pieces.length - 1 ? ":d=0" : ""};${piece}`,
        ),
      );
      expect(last.title).toBe("Title");
      expect(last.body?.startsWith("ééé")).toBe(true);
      expect(Array.from(last.body ?? "")).toHaveLength(240);
    });

    it("drops padding the limit left dangling, and keeps the rest", () => {
      // One plain character, then a 4,096-character chunk ending in `==`:
      // the limit falls between its two `=`. 3,070 bytes encode to exactly
      // 4,096 characters with `==`.
      const chunk = b64("y".repeat(3070));
      expect(chunk).toHaveLength(4096);
      expect(chunk.endsWith("==")).toBe(true);
      const last = completed(
        "i=d:d=0;x",
        `i=d:d=0:e=1;${chunk}`,
        `i=d:e=1;${b64("more")}`,
      );
      expect(last.title.startsWith("xyyy")).toBe(true);
      expect(Array.from(last.title)).toHaveLength(80);
    });

    it("cuts a plain body of the same size", () => {
      const pieces = chunked("a".repeat(6000), 2000);
      const last = completed(
        "i=p:d=0;Title",
        ...pieces.map(
          (piece, at) =>
            `i=p:p=body${at < pieces.length - 1 ? ":d=0" : ""};${piece}`,
        ),
      );
      expect(last.body?.startsWith("aaa")).toBe(true);
      expect(Array.from(last.body ?? "")).toHaveLength(240);
    });

    it("still drops a notification whose base64 is bad inside the limit", () => {
      expect(
        feed99("i=z:d=0:e=1;@@@@", `i=z:e=1;${"QUFB".repeat(1100)}`)
          .notifications,
      ).toEqual([null, null]);
    });
  });

  it("ignores a sequence past the length limit whole", () => {
    const { notifications, pending } = feed99(
      "i=k:d=0;kept",
      `i=k;${"x".repeat(PROGRAM_NOTIFICATION_MAX_SEQUENCE)}`,
    );
    expect(notifications).toEqual([null, null]);
    expect(pending).toHaveLength(1);
  });

  it("cleans what it completes", () => {
    expect(feed99(";a\u202E\x1bb\n c").notifications).toEqual([msg("ab c")]);
  });
});

describe("admitProgramNotification", () => {
  const message = msg("hi");

  /** Feed `[at, notification]` pairs from a full budget; which got through. */
  function run(
    events: readonly (readonly [number, ProgramNotification])[],
  ): boolean[] {
    let budget: ProgramNotificationBudget = FULL_PROGRAM_NOTIFICATION_BUDGET;
    return events.map(([at, n]) => {
      const step = admitProgramNotification(budget, at, n);
      budget = step.budget;
      return step.admitted;
    });
  }

  it("lets a burst of three through, then drops", () => {
    expect(
      run([
        [100_000, message],
        [100_001, message],
        [100_002, message],
        [100_003, message],
        [100_004, message],
      ]),
    ).toEqual([true, true, true, false, false]);
  });

  it("earns one back every ten seconds, and no more than the burst", () => {
    const t = 100_000;
    expect(
      run([
        [t, message],
        [t, message],
        [t, message],
        [t + 9_999, message],
        [t + 10_000, message],
        [t + 10_001, message],
        [t + 20_000, message],
        // A long quiet refills to three, never past it.
        [t + 500_000, message],
        [t + 500_001, message],
        [t + 500_002, message],
        [t + 500_003, message],
      ]),
    ).toEqual([
      true,
      true,
      true,
      false,
      true,
      false,
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it("drops a bell within a second after a message", () => {
    expect(
      run([
        [100_000, message],
        [100_500, PROGRAM_BELL],
        [100_999, PROGRAM_BELL],
        [101_000, PROGRAM_BELL],
      ]),
    ).toEqual([true, false, false, true]);
  });

  it("lets a message through right after a bell", () => {
    expect(
      run([
        [100_000, PROGRAM_BELL],
        [100_001, message],
      ]),
    ).toEqual([true, true]);
  });

  it("a dropped bell spends nothing", () => {
    expect(
      run([
        [100_000, message],
        [100_100, PROGRAM_BELL],
        [100_200, PROGRAM_BELL],
        [100_300, message],
        [100_400, message],
      ]),
    ).toEqual([true, false, false, true, true]);
  });
});

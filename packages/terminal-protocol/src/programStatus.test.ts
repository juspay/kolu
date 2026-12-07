import { describe, expect, it } from "vitest";
import { HOST_ANSWERED_DEVICE_QUERIES } from "./deviceQueries.ts";
import {
  applyProgramStatusReport,
  NO_PROGRAM_STATUS,
  onShellPrompt,
  PROGRAM_STATUS_CHECK_REPLY,
  PROGRAM_STATUS_MAX_RECORDS,
  PROGRAM_STATUS_MSG_MAX,
  type ProgramStatusRecord,
  type ProgramStatusReport,
  parseProgramStatus,
  programStatusView,
} from "./programStatus.ts";

const b64 = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)));

/** The record a report would set, or the parse's verdict when it sets none. */
const report = (
  text: string,
): ProgramStatusRecord | ProgramStatusReport | "check" | null => {
  const parsed = parseProgramStatus(text);
  if (parsed === null) return null;
  if (parsed.type === "check") return "check";
  return parsed.type === "set" ? parsed.record : parsed;
};

const rec = (
  state: ProgramStatusRecord["state"],
  extra: Partial<ProgramStatusRecord> = {},
): ProgramStatusRecord => ({
  id: null,
  state,
  kind: null,
  app: null,
  msg: null,
  progress: null,
  ...extra,
});

describe("the reply to a support check", () => {
  it("is the protocol's `?` with the states and kinds kolu accepts", () => {
    expect(PROGRAM_STATUS_CHECK_REPLY).toBe(
      "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\",
    );
  });

  it("answers both ways a check can end, in the device-query table", () => {
    expect(HOST_ANSWERED_DEVICE_QUERIES.map((q) => q.query)).toEqual([
      "\x1b]7501;?\x07",
      "\x1b]7501;?\x1b\\",
    ]);
    for (const q of HOST_ANSWERED_DEVICE_QUERIES)
      expect(q.reply).toBe(PROGRAM_STATUS_CHECK_REPLY);
  });
});

describe("parseProgramStatus", () => {
  it("reads a check", () => {
    expect(report("?")).toBe("check");
    expect(report(" ? ")).toBe("check");
  });

  it("reads pairs separated by `:`, whitespace around each removed", () => {
    expect(report(" state = blocked : kind = permission : app = agy ")).toEqual(
      rec("blocked", { kind: "permission", app: "agy" }),
    );
  });

  it("skips a malformed pair and keeps the rest", () => {
    expect(report("state=working:nonsense:=x:BAD=1:app=a;b:app=cargo")).toEqual(
      rec("working", { app: "cargo" }),
    );
  });

  it("ignores an unknown key, and lets a repeated key's last value win", () => {
    expect(report("state=idle:future=1:state=done")).toEqual(rec("done"));
  });

  it("ignores a report with no state, or a state it does not know", () => {
    expect(report("app=cargo")).toBeNull();
    expect(report("state=paused")).toBeNull();
    expect(report("")).toBeNull();
  });

  it("reads `clear`, with and without an id", () => {
    expect(report("state=clear")).toEqual({ type: "clear", id: null });
    expect(report("state=clear:id=build")).toEqual({
      type: "clear",
      id: "build",
    });
  });

  it("takes an id of segments joined by `/`, and ignores a report whose id does not fit", () => {
    expect(report("state=idle:id=build/test.1")).toEqual(
      rec("idle", { id: "build/test.1" }),
    );
    expect(report("state=idle:id=")).toBeNull();
    expect(report("state=idle:id=a//b")).toBeNull();
    expect(report(`state=idle:id=${"x".repeat(33)}`)).toBeNull();
    expect(report(`state=idle:id=${Array(9).fill("a").join("/")}`)).toBeNull();
    expect(
      report(`state=idle:id=${Array(5).fill("y".repeat(30)).join("/")}`),
    ).toBeNull(); // 154 bytes, over 128
  });

  it("keeps `kind` with `blocked` only, and treats an unknown kind as absent", () => {
    expect(report("state=blocked:kind=question")).toEqual(
      rec("blocked", { kind: "question" }),
    );
    expect(report("state=blocked:kind=snack")).toEqual(rec("blocked"));
    expect(report("state=working:kind=permission")).toEqual(rec("working"));
  });

  it("treats an `app` outside its set as absent", () => {
    expect(report(`state=idle:app=${"a".repeat(33)}`)).toEqual(rec("idle"));
    expect(report("state=idle:app=a,b")).toEqual(rec("idle"));
  });

  it("keeps `msg` as the program's line, and checks `title` and drops it", () => {
    const parsed = report(
      `state=blocked:kind=question:msg=${b64("Red or blue?")}:title=${b64("Ask")}`,
    );
    expect(parsed).toEqual(
      rec("blocked", { kind: "question", msg: "Red or blue?" }),
    );
    expect(JSON.stringify(parsed)).not.toContain("Ask");
  });

  it("cleans `msg`: a direction override and a zero-width character go, spaces collapse", () => {
    expect(
      report(
        `state=done:msg=${b64("ok \u202Etxt.exe\u202C  zero\u200Bwidth ")}`,
      ),
    ).toEqual(rec("done", { msg: "ok txt.exe zerowidth" }));
  });

  it("throws the whole report away for a C1 control or a newline in `msg`", () => {
    expect(report(`state=blocked:msg=${b64("pay\u0085now")}`)).toBeNull();
    expect(report(`state=blocked:msg=${b64("two\nlines")}`)).toBeNull();
  });

  it(`cuts \`msg\` at ${PROGRAM_STATUS_MSG_MAX} code points, ending with \`…\``, () => {
    const whole = "é".repeat(PROGRAM_STATUS_MSG_MAX);
    expect(report(`state=done:msg=${b64(whole)}`)).toEqual(
      rec("done", { msg: whole }),
    );
    const cut = report(`state=done:msg=${b64(`${whole}é`)}`);
    expect(cut).toEqual(
      rec("done", { msg: `${"é".repeat(PROGRAM_STATUS_MSG_MAX - 1)}…` }),
    );
  });

  it("reads an empty `msg`, or one with nothing left once cleaned, as none", () => {
    expect(report("state=done:msg=")).toEqual(rec("done"));
    expect(report(`state=done:msg=${b64("   ")}`)).toEqual(rec("done"));
    expect(report(`state=done:msg=${b64("\u200B\u2066")}`)).toEqual(
      rec("done"),
    );
  });

  it("keeps `progress` beside `working` and `blocked` only", () => {
    expect(report("state=working:progress=40")).toEqual(
      rec("working", { progress: 40 }),
    );
    expect(report("state=blocked:kind=auth:progress=0")).toEqual(
      rec("blocked", { kind: "auth", progress: 0 }),
    );
    expect(report("state=working:progress=100")).toEqual(
      rec("working", { progress: 100 }),
    );
    for (const state of ["idle", "done", "error"] as const)
      expect(report(`state=${state}:progress=40`)).toEqual(rec(state));
  });

  it("treats a `progress` out of range, or not a plain integer, as absent", () => {
    for (const value of ["101", "-1", "abc", "4.5", "040", "+4", "1e2", ""])
      expect(report(`state=working:progress=${value}`), value).toEqual(
        rec("working"),
      );
  });

  it("accepts base64 without its padding", () => {
    expect(report("state=done:msg=aGk")).toEqual(rec("done", { msg: "hi" }));
  });

  it("throws the whole report away for a bad `msg` or `title`", () => {
    // Not base64 (in the value set, but it does not decode).
    expect(report("state=done:msg=a")).toBeNull();
    expect(report("state=done:msg=a=b")).toBeNull();
    // A control character once decoded.
    expect(report(`state=done:msg=${b64("two\nlines")}`)).toBeNull();
    expect(report(`state=done:title=${b64("\u0085")}`)).toBeNull();
    // Not UTF-8 once decoded.
    expect(report("state=done:msg=/w==")).toBeNull();
    // Over the limits.
    expect(report(`state=done:msg=${b64("x".repeat(2049))}`)).toBeNull();
    expect(report(`state=done:title=${b64("x".repeat(193))}`)).toBeNull();
  });

  it("throws away a sequence over 4096 bytes, or a key over 16", () => {
    expect(report(`state=done:pad=${"a".repeat(4096)}`)).toBeNull();
    expect(report("state=done:abcdefghijklmnopq=1")).toBeNull();
    expect(report("state=done:abcdefghijklmnop=1")).toEqual(rec("done"));
  });
});

describe("the records", () => {
  const apply = (
    records: readonly ProgramStatusRecord[],
    text: string,
  ): readonly ProgramStatusRecord[] => {
    const parsed = parseProgramStatus(text);
    if (parsed === null || parsed.type === "check")
      throw new Error(`not a report: ${text}`);
    return applyProgramStatusReport(records, parsed);
  };

  it("replaces a record whole", () => {
    let records = apply(
      NO_PROGRAM_STATUS,
      "state=blocked:kind=permission:app=agy",
    );
    records = apply(records, "state=working");
    expect(records).toEqual([rec("working")]);
  });

  it("keeps one record per id, the root and children side by side", () => {
    let records = apply(NO_PROGRAM_STATUS, "state=idle:app=deploy");
    records = apply(records, "state=blocked:kind=permission:id=eu-west");
    expect(records).toEqual([
      rec("idle", { app: "deploy" }),
      rec("blocked", { id: "eu-west", kind: "permission" }),
    ]);
  });

  it("`clear` with an id removes that record and every record beneath it", () => {
    let records = apply(NO_PROGRAM_STATUS, "state=working");
    records = apply(records, "state=working:id=build");
    records = apply(records, "state=working:id=build/test");
    records = apply(records, "state=working:id=builder");
    records = apply(records, "state=clear:id=build");
    expect(records.map((r) => r.id)).toEqual([null, "builder"]);
  });

  it("`clear` with no id removes every record", () => {
    let records = apply(NO_PROGRAM_STATUS, "state=working");
    records = apply(records, "state=done:id=a");
    expect(apply(records, "state=clear")).toEqual([]);
  });

  it("past the cap, the record updated least recently goes", () => {
    let records: readonly ProgramStatusRecord[] = NO_PROGRAM_STATUS;
    for (let i = 0; i < PROGRAM_STATUS_MAX_RECORDS; i++)
      records = apply(records, `state=working:id=r${i}`);
    records = apply(records, "state=done:id=r0"); // r0 is now the newest
    records = apply(records, "state=working:id=extra");
    expect(records).toHaveLength(PROGRAM_STATUS_MAX_RECORDS);
    expect(records.some((r) => r.id === "r1")).toBe(false);
    expect(records.some((r) => r.id === "r0")).toBe(true);
    expect(records.at(-1)?.id).toBe("extra");
  });

  it("a new shell prompt drops working, blocked and failed records, and keeps idle and done", () => {
    let records = apply(NO_PROGRAM_STATUS, "state=working:id=a");
    records = apply(records, "state=blocked:kind=auth:id=b");
    records = apply(records, "state=idle:id=c");
    records = apply(records, "state=done:id=d");
    records = apply(records, "state=error:id=e");
    expect(onShellPrompt(records).map((r) => r.id)).toEqual(["c", "d"]);
  });

  it("a record with no `app` takes its nearest ancestor's, in the view", () => {
    let records = apply(NO_PROGRAM_STATUS, "state=working:app=deploy");
    records = apply(records, "state=working:id=eu");
    records = apply(records, "state=working:id=eu/b:app=other");
    records = apply(records, "state=working:id=eu/b/c");
    expect(programStatusView(records).map((r) => [r.id, r.app])).toEqual([
      [null, "deploy"],
      ["eu", "deploy"],
      ["eu/b", "other"],
      ["eu/b/c", "other"],
    ]);
    // The stored records keep what each report said.
    expect(records[1]?.app).toBeNull();
  });
});

/** The reducer's three obligations: a snapshot ASSIGNS (the fence's replay must
 *  not double rows), a delta refines in place, and a streamed append splices at
 *  the offset the writer stamped. */

import type {
  ConductorAskRow,
  ConductorFrame,
  ConductorRow,
  ConductorToolRow,
} from "kolu-common/conductor";
import { describe, expect, it } from "vitest";
import {
  applyFrame,
  EMPTY_TRANSCRIPT,
  foldFailureRuns,
  foldNoticeRuns,
  foldToolRuns,
  keepItems,
  type TranscriptItem,
  transcriptText,
} from "./transcript";

const agentRow = (id: string, seq: number, text: string): ConductorRow => ({
  id,
  seq,
  since: "2026-01-01T00:00:00.000Z",
  kind: "agent",
  text,
});

const snapshot = (rows: ConductorRow[], seq = 1): ConductorFrame => ({
  kind: "snapshot",
  seq,
  rows,
});

const delta = (
  patch: Partial<Extract<ConductorFrame, { kind: "delta" }>>,
): ConductorFrame => ({
  kind: "delta",
  seq: 2,
  upserts: [],
  removes: [],
  appends: [],
  ...patch,
});

describe("applyFrame", () => {
  it("assigns on a snapshot rather than merging", () => {
    const first = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "x")]),
    );
    // What a reconnect delivers: the SAME row again, in a fresh snapshot.
    const second = applyFrame(first, snapshot([agentRow("a", 1, "x")], 7));
    expect(second.rows).toHaveLength(1);
    expect(second.seq).toBe(7);
  });

  it("orders a snapshot by seq, whatever order it arrived in", () => {
    const state = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("b", 2, "second"), agentRow("a", 1, "first")]),
    );
    expect(state.rows.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("upserts in place and inserts a new row at its seq", () => {
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "one"), agentRow("c", 3, "three")]),
    );
    const refined = applyFrame(
      base,
      delta({ upserts: [agentRow("a", 1, "ONE"), agentRow("b", 2, "two")] }),
    );
    expect(refined.rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(refined.rows[0]).toMatchObject({ text: "ONE" });
  });

  it("removes by id", () => {
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "one"), agentRow("b", 2, "two")]),
    );
    expect(applyFrame(base, delta({ removes: ["a"] })).rows).toHaveLength(1);
  });

  it("appends streamed prose at the stamped offset", () => {
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "Hel")]),
    );
    const grown = applyFrame(
      base,
      delta({ appends: [{ of: "a", at: 3, text: "lo" }] }),
    );
    expect(grown.rows[0]).toMatchObject({ text: "Hello" });
  });

  it("makes a re-delivered piece a no-op instead of a stutter", () => {
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "Hello")]),
    );
    const again = applyFrame(
      base,
      delta({ appends: [{ of: "a", at: 3, text: "lo" }] }),
    );
    expect(again.rows[0]).toMatchObject({ text: "Hello" });
  });

  it("ignores an append addressed to a row it does not have", () => {
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "x")]),
    );
    const after = applyFrame(
      base,
      delta({ appends: [{ of: "ghost", at: 0, text: "…" }] }),
    );
    expect(after.rows).toEqual(base.rows);
  });

  it("applies upserts before the appends that address them", () => {
    const state = applyFrame(
      EMPTY_TRANSCRIPT,
      delta({
        upserts: [agentRow("a", 1, "Hel")],
        appends: [{ of: "a", at: 3, text: "lo" }],
      }),
    );
    expect(state.rows[0]).toMatchObject({ text: "Hello" });
  });

  it("applies removes before the upserts that re-mint the same id", () => {
    // The canonical order is removes → upserts → appends (stated on
    // `ConductorFrameSchema`, obeyed by the host's fold too). A frame that
    // retires a row and re-states it — an ask settled and asked again — must
    // end with the row, not without it.
    const base = applyFrame(
      EMPTY_TRANSCRIPT,
      snapshot([agentRow("a", 1, "old")]),
    );
    const after = applyFrame(
      base,
      delta({ removes: ["a"], upserts: [agentRow("a", 1, "new")] }),
    );
    expect(after.rows).toEqual([agentRow("a", 1, "new")]);
  });
});

describe("foldNoticeRuns", () => {
  const notice = (id: string, seq: number, text: string): ConductorRow => ({
    id,
    seq,
    since: "2026-01-01T00:00:00.000Z",
    kind: "notice",
    text,
  });

  it("draws a run of identical notices ONCE, with its count", () => {
    // The field case: a fixed loop left eight copies of one exit notice in a
    // transcript that is already on disk. A reader rule, so they fold on read.
    const entries = foldNoticeRuns(
      Array.from({ length: 8 }, (_, i) =>
        notice(`n${i}`, i, "the agent exited"),
      ),
    );
    expect(entries).toEqual([
      { row: notice("n0", 0, "the agent exited"), repeat: 8 },
    ]);
  });

  it("keeps non-adjacent repeats apart — they are separate events", () => {
    const entries = foldNoticeRuns([
      notice("a", 1, "the agent exited"),
      agentRow("b", 2, "then it ran again"),
      notice("c", 3, "the agent exited"),
    ]);
    expect(entries.map((e) => [e.row.id, e.repeat])).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 1],
    ]);
  });

  it("folds only identical text, and only notices", () => {
    const entries = foldNoticeRuns([
      notice("a", 1, "exited (code 0)"),
      notice("b", 2, "exited (code 1)"),
      agentRow("c", 3, "same"),
      agentRow("d", 4, "same"),
    ]);
    expect(entries.map((e) => e.repeat)).toEqual([1, 1, 1, 1]);
  });
});

describe("foldToolRuns", () => {
  const SINCE = "2026-01-01T00:00:00.000Z";
  const TERMINAL = "11111111-1111-4111-8111-111111111111";
  const tool = (
    id: string,
    seq: number,
    extra: Partial<ConductorToolRow> = {},
  ): ConductorRow =>
    ({
      id,
      seq,
      since: SINCE,
      kind: "tool",
      text: id,
      status: "completed",
      ...extra,
    }) as ConductorToolRow;
  const user = (id: string, seq: number): ConductorRow => ({
    id,
    seq,
    since: SINCE,
    kind: "user",
    text: "hi",
    attachments: [],
  });
  const notice = (id: string, seq: number): ConductorRow => ({
    id,
    seq,
    since: SINCE,
    kind: "notice",
    text: "something happened",
  });
  /** What the panel draws, as `id` for a row and `[ids]` for a fold. */
  const drawn = (rows: ConductorRow[]): (string | string[])[] =>
    foldToolRuns(foldNoticeRuns(rows)).map((item: TranscriptItem) =>
      item.kind === "entry"
        ? item.entry.row.id
        : item.rows.map((row) => row.id),
    );

  it("folds the calls between two pieces of prose into ONE fold", () => {
    expect(
      drawn([
        agentRow("a", 1, "Looking."),
        tool("t1", 2),
        tool("t2", 3),
        tool("t3", 4),
        agentRow("b", 5, "Found it."),
      ]),
    ).toEqual(["a", ["t1", "t2", "t3"], "b"]);
  });

  it("starts a new fold after a compaction — the calls before it are in a context the agent no longer has", () => {
    const compaction: ConductorRow = {
      id: "kolu:compaction:c1",
      seq: 3,
      since: SINCE,
      kind: "compaction",
      state: "done",
      at: 201_000,
      summary: "Two works are open.",
      error: null,
      rules: "sent",
    };
    expect(
      drawn([
        user("u", 1),
        tool("t1", 2),
        compaction,
        tool("t2", 4),
        agentRow("b", 5, "Done."),
      ]),
    ).toEqual(["u", ["t1"], "kolu:compaction:c1", ["t2"], "b"]);
  });

  it("folds a run's settled calls while the turn is still going, and leaves the running one out", () => {
    // The Conductor has not said a word yet: what a person sees is ONE
    // "Details" and the call in flight, not a wall of finished cards.
    expect(
      drawn([
        user("u", 0),
        tool("t1", 1),
        tool("t2", 2),
        tool("t3", 3, { status: "in_progress" }),
      ]),
    ).toEqual(["u", ["t1", "t2"], "t3"]);
  });

  it("folds the calls that open the transcript, before any boundary", () => {
    expect(
      drawn([
        tool("t0", 0),
        agentRow("a", 1, "Looked."),
        user("u1", 2),
        tool("t1", 3),
        tool("t2", 4),
        agentRow("b", 5, "Done."),
      ]),
    ).toEqual([["t0"], "a", "u1", ["t1", "t2"], "b"]);
  });

  it("never folds across what the human typed", () => {
    expect(
      drawn([
        agentRow("a", 1, "Looking."),
        tool("t1", 2),
        user("u1", 3),
        tool("t2", 4),
        agentRow("b", 5, "Done."),
      ]),
    ).toEqual(["a", ["t1"], "u1", ["t2"], "b"]);
  });

  it("keeps what a reader would lose in the flow, and folds the rest around it", () => {
    const rows = [
      agentRow("a", 1, "Starting the planner."),
      tool("done", 2),
      tool("running", 3, { status: "in_progress" }),
      tool("pending", 4, { status: "pending" }),
      tool("failed", 5, { status: "failed" }),
      tool("stranded", 6, { stranded: true }),
      tool("task-out", 7, {
        armed: { task: "t", description: null, ended: null, report: null },
      }),
      tool("task-over", 8, {
        armed: {
          task: "t",
          description: null,
          ended: "completed",
          report: null,
        },
      }),
      tool("agent-line", 9, {
        kolu: {
          kind: "create",
          terminalId: TERMINAL as never,
          host: "local",
          name: "planner",
          cwd: null,
          agent: null,
        },
      }),
      tool("create-no-terminal", 10, {
        kolu: {
          kind: "create",
          terminalId: null,
          host: null,
          name: "planner",
          cwd: null,
          agent: null,
        },
      }),
      notice("n", 11),
      agentRow("b", 12, "It is up."),
    ];
    expect(drawn(rows)).toEqual([
      "a",
      ["done", "task-over", "create-no-terminal"],
      "running",
      "pending",
      "failed",
      "stranded",
      "task-out",
      "agent-line",
      "n",
      "b",
    ]);
  });

  it("draws no fold when every call in the run stays in the flow", () => {
    expect(
      drawn([
        agentRow("a", 1, "Trying."),
        tool("failed", 2, { status: "failed" }),
        agentRow("b", 3, "That failed."),
      ]),
    ).toEqual(["a", "failed", "b"]);
  });

  it("keys the fold by the boundary before its run — steady as calls join and when prose closes it", () => {
    const keyOf = (rows: ConductorRow[]) =>
      foldToolRuns(foldNoticeRuns(rows)).find((item) => item.kind === "fold")
        ?.key;
    const working = keyOf([
      user("u", 0),
      tool("t1", 1),
      tool("t2", 2, { status: "in_progress" }),
    ]);
    const settled = keyOf([user("u", 0), tool("t1", 1), tool("t2", 2)]);
    const spoken = keyOf([
      user("u", 0),
      tool("t1", 1),
      tool("t2", 2),
      agentRow("b", 3, "Done."),
    ]);
    expect(working).toBe("fold:u");
    expect(settled).toBe(working);
    expect(spoken).toBe(working);
  });

  it("never folds across a wake — the machine's line STARTS a turn", () => {
    // The calls before the wake belong to the work that was running when the
    // terminal rang; folding across it would put the answer to the wake in the
    // same closed Details as whatever came before it.
    const wake = (id: string, seq: number): ConductorRow => ({
      id,
      seq,
      since: SINCE,
      kind: "wake",
      from: "kolu",
      events: [
        {
          ref: `local/${TERMINAL}`,
          host: "local",
          terminalId: TERMINAL as never,
          hostName: "local",
          name: "planner",
          agent: "claude-code",
          level: "stopped",
          at: SINCE,
        },
      ],
      text: "planner stopped",
    });
    expect(
      drawn([
        agentRow("a", 1, "Watching."),
        tool("t1", 2),
        wake("w", 3),
        tool("t2", 4),
        agentRow("b", 5, "Done."),
      ]),
    ).toEqual(["a", ["t1"], "w", ["t2"], "b"]);
  });

  it("draws NO card for the call that asked a question — the ask row is the question", () => {
    // The call that put a question to a person and the form it produced reach
    // the panel as two independent rows, so the question was drawn twice: once
    // as grey machinery carrying the same words, immediately above the thing
    // asking it. The ask row stays, and the fold's count does not hold the call
    // either — it is not drawn anywhere. The row says WHETHER it asked through
    // a form; which tool that was is the leg's, upstream.
    const ask = (id: string, seq: number): ConductorRow =>
      ({
        id,
        seq,
        since: SINCE,
        kind: "ask",
        text: "Which database?",
        ask: { fields: [], link: null, outcome: null },
      }) as unknown as ConductorRow;
    expect(
      drawn([
        user("u", 0),
        tool("t-ask", 1, {
          asksThroughForm: true,
          text: "Which database?",
        }),
        ask("ask:1", 2),
        tool("t2", 3, { tool: "Read" }),
      ]),
    ).toEqual(["u", "ask:1", ["t2"]]);
  });
});

describe("foldFailureRuns", () => {
  const SINCE = "2026-01-01T00:00:00.000Z";
  /** A failed `screen_text` on one terminal, answered the way the MCP edge
   *  answers a terminal padi does not hold. */
  const unread = (id: string, seq: number, terminal: string): ConductorRow =>
    ({
      id,
      seq,
      since: SINCE,
      kind: "tool",
      text: "screen_text",
      status: "failed",
      tool: "screen_text",
      server: "kolu",
      progress: `\`\`\`\nsurface-mcp: Terminal ${terminal} not found\n\`\`\``,
      kolu: {
        kind: "screen",
        terminalId: terminal,
        host: "remote:srid@zest",
        name: null,
        snapshot: `surface-mcp: Terminal ${terminal} not found`,
      },
    }) as unknown as ConductorRow;
  const failed = (
    id: string,
    seq: number,
    tool: string,
    progress: string,
  ): ConductorRow =>
    ({
      id,
      seq,
      since: SINCE,
      kind: "tool",
      text: tool,
      status: "failed",
      tool,
      progress,
    }) as unknown as ConductorRow;
  const settled = (id: string, seq: number): ConductorRow =>
    ({
      id,
      seq,
      since: SINCE,
      kind: "tool",
      text: id,
      status: "completed",
    }) as unknown as ConductorRow;
  const user = (id: string, seq: number): ConductorRow => ({
    id,
    seq,
    since: SINCE,
    kind: "user",
    text: "status?",
    attachments: [],
  });
  const drawn = (rows: ConductorRow[]) =>
    foldFailureRuns(foldToolRuns(foldNoticeRuns(rows))).map(
      (item: TranscriptItem) =>
        item.kind === "failures"
          ? `${item.tool} ×${item.rows.length}: ${item.reason}`
          : item.kind === "fold"
            ? item.rows.map((row) => row.id)
            : item.entry.row.id,
    );

  it("says the same failure on six terminals ONCE, as a sentence that still reads", () => {
    expect(
      drawn([
        user("u", 0),
        ...["a", "b", "c", "d", "e", "f"].map((t, i) =>
          unread(`s${i}`, i + 1, `${t}${t}${t}-terminal`),
        ),
      ]),
    ).toEqual([
      "u",
      // The FIRST reason whole, and a count for the rest — never the stripped
      // string the six were matched by.
      "screen_text ×6: Terminal aaa-terminal not found +5 more",
    ]);
  });

  it("never draws a reason the id was cut out of — the line would start mid-sentence", () => {
    // The human's screenshot: `watch_terminal failed 2 times: is not a
    // terminal on that host`. The id is the first word of this reason, so
    // stripping it for the comparison left the drawn line headless.
    const notHere = (id: string, seq: number, terminal: string): ConductorRow =>
      ({
        id,
        seq,
        since: SINCE,
        kind: "tool",
        text: "watch_terminal",
        status: "failed",
        tool: "watch_terminal",
        server: "kolu",
        progress: `${terminal} is not a terminal on that host`,
        kolu: {
          kind: "watch",
          terminalId: terminal,
          host: "remote:srid@zest",
          name: null,
          watching: true,
        },
      }) as unknown as ConductorRow;
    const lines = drawn([
      user("u", 0),
      notHere("f1", 1, "wise-otter"),
      notHere("f2", 2, "brave-moth"),
    ]);
    // Still ONE line for the two: the id is out of the comparison.
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(
      "watch_terminal ×2: wise-otter is not a terminal on that host +1 more",
    );
  });

  it("is a run as drawn: a settled call that joined a fold drawn earlier does not split it", () => {
    expect(
      drawn([
        user("u", 0),
        settled("look", 1),
        unread("s1", 2, "t1"),
        settled("ok", 3),
        unread("s2", 4, "t2"),
      ]),
    ).toEqual([
      "u",
      ["look", "ok"],
      "screen_text ×2: Terminal t1 not found +1 more",
    ]);
  });

  it("splits on a different reason, a different tool, and anything drawn between", () => {
    expect(
      drawn([
        user("u", 0),
        unread("s1", 1, "t1"),
        failed("x", 2, "screen_text", "the host is not connected"),
        failed("y", 3, "Bash", "exit 1"),
        failed("z", 4, "Bash", "exit 1"),
        user("u2", 5),
        failed("w", 6, "Bash", "exit 1"),
      ]),
    ).toEqual(["u", "s1", "x", "Bash ×2: exit 1", "u2", "w"]);
  });

  it("keys a run by its first failure, steady as more join it", () => {
    const keyOf = (count: number) =>
      foldFailureRuns(
        foldToolRuns(
          foldNoticeRuns(
            Array.from({ length: count }, (_, i) =>
              unread(`s${i}`, i, `t${i}`),
            ),
          ),
        ),
      ).find((item) => item.kind === "failures")?.key;
    expect(keyOf(2)).toBe("failures:s0");
    expect(keyOf(6)).toBe(keyOf(2));
  });

  it("folds a generic tool's failures that differ only by a terminal inside a URI", () => {
    // The human's session: three `ReadMcpResourceTool` cards one under
    // another, each refusing a different terminal's record address. kolu has
    // no reading of that tool — there is no subject to cut out — so the only
    // thing that can match them is the reference inside the URI.
    const unresolved = (id: string, seq: number, ref: string): ConductorRow =>
      ({
        id,
        seq,
        since: SINCE,
        kind: "tool",
        text: "ReadMcpResourceTool",
        status: "failed",
        tool: "ReadMcpResourceTool",
        server: "kolu",
        progress: `unknown resource "surface://collections/terminals/${ref}"`,
      }) as unknown as ConductorRow;
    const lines = drawn([
      user("u", 0),
      unresolved(
        "r1",
        1,
        "remote:gossamer/9ab1c0de-1111-4111-8111-111111111111",
      ),
      unresolved(
        "r2",
        2,
        "remote:gossamer/9ab1c0de-2222-4222-8222-222222222222",
      ),
      unresolved("r3", 3, "local/9ab1c0de-3333-4333-8333-333333333333"),
    ]);
    expect(lines).toEqual([
      "u",
      // One line, the first reason whole — the address an agent can read.
      'ReadMcpResourceTool ×3: unknown resource "surface://collections/terminals/remote:gossamer/9ab1c0de-1111-4111-8111-111111111111" +2 more',
    ]);
  });
});

describe("keepItems", () => {
  const SINCE = "2026-01-01T00:00:00.000Z";
  const base = (id: string, seq: number) => ({ id, seq, since: SINCE });
  const user = (id: string, seq: number): ConductorRow => ({
    ...base(id, seq),
    kind: "user",
    text: "status?",
    attachments: [],
  });
  const notice = (id: string, seq: number, text: string): ConductorRow => ({
    ...base(id, seq),
    kind: "notice",
    text,
  });
  const call = (
    id: string,
    seq: number,
    status: "completed" | "in_progress",
  ): ConductorRow =>
    ({
      ...base(id, seq),
      kind: "tool",
      text: id,
      status,
    }) as unknown as ConductorRow;
  const failed = (id: string, seq: number, progress: string): ConductorRow =>
    ({
      ...base(id, seq),
      kind: "tool",
      text: "screen_text",
      status: "failed",
      tool: "screen_text",
      progress,
    }) as unknown as ConductorRow;
  const folded = (rows: readonly ConductorRow[]) =>
    foldFailureRuns(foldToolRuns(foldNoticeRuns(rows)));

  /** A conversation with one of everything the folds make: a fold of two
   *  settled calls beside one still running, a notice said twice, the same
   *  failure twice, and a reply at the end. */
  const rows: readonly ConductorRow[] = [
    user("u1", 1),
    call("t1", 2, "completed"),
    call("t2", 3, "completed"),
    call("t3", 4, "in_progress"),
    notice("n1", 5, "the agent exited"),
    notice("n2", 6, "the agent exited"),
    failed("f1", 7, "boom"),
    failed("f2", 8, "boom"),
    agentRow("a1", 9, "The answer"),
  ];
  const previous = folded(rows);
  const kinds = (items: readonly TranscriptItem[]) =>
    items.map((item) => `${item.kind}:${item.key}`);
  /** The places where `kept` holds another object than `previous` does. */
  const changedAt = (kept: readonly TranscriptItem[]): number[] =>
    kept.flatMap((item, at) => (item === previous[at] ? [] : [at]));

  it("is the conversation this file thinks it is", () => {
    expect(kinds(previous)).toEqual([
      "entry:u1",
      "fold:fold:u1",
      "entry:t3",
      "entry:n1",
      "failures:failures:f1",
      "entry:a1",
    ]);
  });

  it("answers the previous list itself when the frame changed nothing", () => {
    const next = folded([...rows]);
    // The folds built every item again.
    expect(next.every((item, at) => item !== previous[at])).toBe(true);
    expect(keepItems(previous, next)).toBe(previous);
  });

  it("keeps every item but the reply a chunk landed in", () => {
    const grown = agentRow("a1", 9, "The answer, a word longer");
    const kept = keepItems(previous, folded(rows.with(8, grown)));
    expect(kept).not.toBe(previous);
    expect(changedAt(kept)).toEqual([5]);
    const reply = kept[5];
    expect(reply?.kind === "entry" && reply.entry.row).toBe(grown);
  });

  it("hands on the fold a call settled into, and the rows it now holds", () => {
    const settled = call("t3", 4, "completed");
    const kept = keepItems(previous, folded(rows.with(3, settled)));
    // The running call's own entry is gone and the fold before it grew.
    expect(kinds(kept)).toEqual([
      "entry:u1",
      "fold:fold:u1",
      "entry:n1",
      "failures:failures:f1",
      "entry:a1",
    ]);
    const fold = kept[1];
    expect(fold).not.toBe(previous[1]);
    expect(fold?.kind === "fold" && fold.rows.map((row) => row.id)).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
    // Everything else is the object it was, wherever it now sits.
    expect(kept[0]).toBe(previous[0]);
    expect(kept.slice(2)).toEqual(previous.slice(3));
    expect(kept.slice(2).every((item, at) => item === previous[at + 3])).toBe(
      true,
    );
  });

  it("hands on a notice run that was said once more", () => {
    const again = [
      ...rows.slice(0, 6),
      notice("n3", 6.5, "the agent exited"),
      ...rows.slice(6),
    ];
    const kept = keepItems(previous, folded(again));
    // Same key, same first row, another count: it does not say the same.
    expect(changedAt(kept)).toEqual([3]);
    const run = kept[3];
    expect(run?.kind === "entry" && run.entry.repeat).toBe(3);
  });

  it("hands on a failure run that another failure joined, or whose row was replaced", () => {
    const joined = [
      ...rows.slice(0, 8),
      failed("f3", 8.5, "boom"),
      ...rows.slice(8),
    ];
    expect(changedAt(keepItems(previous, folded(joined)))).toEqual([4]);
    const replaced = rows.with(7, failed("f2", 8, "boom"));
    expect(changedAt(keepItems(previous, folded(replaced)))).toEqual([4]);
  });

  it("keeps by key, not by place: a row added above moves the rest and changes none of them", () => {
    const above = [notice("n0", 0, "connected"), ...rows];
    const kept = keepItems(previous, folded(above));
    expect(kept).toHaveLength(previous.length + 1);
    expect(kept.slice(1).every((item, at) => item === previous[at])).toBe(true);
  });

  it("answers a shorter list, not the previous one, when the last item left", () => {
    const kept = keepItems(previous, folded(rows.slice(0, 8)));
    expect(kept).not.toBe(previous);
    expect(kept).toHaveLength(previous.length - 1);
    expect(kept.every((item, at) => item === previous[at])).toBe(true);
  });

  it("keeps nothing from an empty list, and answers it for nothing", () => {
    const empty: readonly TranscriptItem[] = [];
    expect(keepItems(empty, previous)).toEqual(previous);
    expect(keepItems(empty, [])).toBe(empty);
  });
});

describe("transcriptText", () => {
  /** The adapter's filler sentence, questions that each carry their header as
   *  the label and their own sentence as the hint, and an "Other" box attached
   *  to one of them — the shape an `AskUserQuestion` of several questions
   *  arrives in. */
  const askRow = (
    outcome: ConductorAskRow["ask"]["outcome"],
  ): ConductorAskRow => ({
    id: "ask:1",
    seq: 1,
    since: "2026-01-01T00:00:00.000Z",
    kind: "ask",
    text: "Please answer the following questions.",
    ask: {
      fields: [
        {
          key: "mode",
          label: "Mode",
          hint: "How much care does this change need?",
          kind: "choice",
          choices: [
            { value: "trivial", label: "trivial", hint: null, preview: null },
          ],
          required: true,
          attachedTo: null,
        },
        {
          key: "who",
          label: "Implementor",
          hint: "Which agent should build it?",
          kind: "choice",
          choices: [{ value: "omp", label: "omp", hint: null, preview: null }],
          required: true,
          attachedTo: null,
        },
        {
          key: "who_other",
          label: "Other",
          hint: null,
          kind: "text",
          choices: [],
          required: false,
          attachedTo: "who",
        },
      ],
      link: null,
      outcome,
    },
  });

  it("carries the questions and the answers, not the word `answered`", () => {
    // What somebody pasting the conversation into an issue needs: the exchange.
    expect(
      transcriptText([
        askRow({
          how: "answered",
          answers: [
            { key: "mode", values: ["trivial"] },
            { key: "who", values: ["omp"] },
            { key: "who_other", values: ["anthropic/claude-opus-5-5"] },
          ],
        }),
      ]),
    ).toBe(
      [
        "ask:",
        "  Mode — trivial",
        "  Implementor — omp · anthropic/claude-opus-5-5",
        "  [answered]",
      ].join("\n"),
    );
  });

  it("says what was asked of a form nobody answered", () => {
    expect(transcriptText([askRow({ how: "declined", answers: [] })])).toBe(
      ["ask:", "  Mode", "  Implementor", "  [declined]"].join("\n"),
    );
  });

  it("carries a single question's own sentence beside its header", () => {
    // ONE question: its sentence is the form's message and its field carries
    // only the header. A paste that read `Wood — oak` would not say what was
    // asked.
    const several = askRow({
      how: "answered",
      answers: [{ key: "question_0", values: ["oak"] }],
    });
    const single: ConductorAskRow = {
      ...several,
      text: "Which wood for the shelves?",
      ask: {
        ...several.ask,
        fields: [
          {
            key: "question_0",
            label: "Wood",
            hint: null,
            kind: "choice",
            choices: [
              { value: "oak", label: "oak", hint: null, preview: null },
            ],
            required: false,
            attachedTo: null,
          },
        ],
      },
    };
    expect(transcriptText([single])).toBe(
      ["ask: Which wood for the shelves?", "  Wood — oak", "  [answered]"].join(
        "\n",
      ),
    );
  });

  it("carries a compaction as its line, with the summary or the reason under it", () => {
    const compaction = (
      over: Partial<Extract<ConductorRow, { kind: "compaction" }>>,
    ): ConductorRow => ({
      id: "kolu:compaction:c1",
      seq: 1,
      since: "2026-01-01T00:00:00.000Z",
      kind: "compaction",
      state: "done",
      at: 201_000,
      summary: "Two works are open.",
      error: null,
      rules: "sent",
      ...over,
    });
    expect(transcriptText([compaction({})])).toBe(
      "— compacted at 201k —\nTwo works are open.",
    );
    expect(
      transcriptText([
        compaction({
          state: "failed",
          at: null,
          summary: null,
          error: "the summary request was refused (overloaded)",
        }),
      ]),
    ).toBe(
      "— could not compact —\nthe summary request was refused (overloaded)",
    );
    expect(
      transcriptText([compaction({ state: "running", summary: null })]),
    ).toBe("— compacting at 201k —");
  });
});

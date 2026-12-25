import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RECOMPUTE_TALLY_GLOBAL,
  type RecomputeTally,
  type TallyRow,
  recomputeTallyMode,
  recomputeTallySource,
  tallyWords,
} from "./recomputeTally.ts";

/** The page-side fold, run the way the init script runs it: evaluated as page
 *  source with its own `window`, then called with a stand-in for `OBSERVE`
 *  whose `records.subscribe` keeps the listeners so a test can feed them. */
function install(mode: "counts" | "detail" = "counts") {
  const listeners = new Map<string, (event: unknown) => void>();
  const window: Record<string, { take(): RecomputeTally } | undefined> = {};
  new Function("window", `return (${recomputeTallySource(mode)});`)(window)({
    records: {
      subscribe: (kind: string, listener: (event: unknown) => void) =>
        void listeners.set(kind, listener),
    },
  });
  const emit = (kind: string, event: unknown): void => {
    const listener = listeners.get(kind);
    if (listener === undefined) throw new Error(`nothing listens for ${kind}`);
    listener(event);
  };
  return {
    rerun: (event: {
      nodeKind: "memo" | "effect";
      nodeName: string;
      nodeId: number;
      changed: boolean;
      phase: "plain" | "held" | "optimistic";
      selfMs: number;
      causes: string[];
    }) =>
      emit("rerun", {
        ...event,
        // A cause carries its own upstream causes; only the direct name counts.
        causes: event.causes.map((name) => ({
          name,
          causes: [{ name: "upstream" }],
        })),
      }),
    flush: (event: { durationMs: number; created: number }) =>
      emit("flush", event),
    create: (event: {
      nodeKind: "memo" | "effect";
      nodeName: string;
      selfMs: number;
    }) => emit("create", event),
    effect: (event: { nodeName: string; durationMs: number }) =>
      emit("effect", event),
    listensFor: (kind: string): boolean => listeners.has(kind),
    take: (): RecomputeTally => {
      const tally = window[RECOMPUTE_TALLY_GLOBAL];
      if (tally === undefined) throw new Error("the fold installed no global");
      return tally.take();
    },
  };
}

test("the fold counts runs, distinct nodes, plain unchanged runs and causes", () => {
  const page = install();
  const row = {
    nodeKind: "memo",
    nodeName: "tileRect",
    phase: "plain",
  } as const;
  page.rerun({
    ...row,
    nodeId: 1,
    changed: true,
    selfMs: 0.5,
    causes: ["zoom"],
  });
  page.rerun({
    ...row,
    nodeId: 1,
    changed: false,
    selfMs: 0.25,
    causes: ["zoom", "pan"],
  });
  page.rerun({
    ...row,
    nodeId: 2,
    changed: false,
    selfMs: 0.25,
    causes: ["pan"],
  });
  // Unchanged, but under a hold: real work that is never called waste.
  page.rerun({
    ...row,
    nodeId: 2,
    changed: false,
    phase: "held",
    selfMs: 1,
    causes: ["pan", "focus", "theme"],
  });
  // The same name on the other kind is its own row.
  page.rerun({
    nodeKind: "effect",
    nodeName: "tileRect",
    nodeId: 3,
    changed: true,
    phase: "plain",
    selfMs: 2,
    causes: [],
  });
  page.flush({ durationMs: 1.5, created: 2 });
  page.flush({ durationMs: 4, created: 0 });
  page.flush({ durationMs: 0.5, created: 1 });

  assert.deepEqual(page.take(), {
    flushes: 3,
    flushMs: 6,
    worstFlushMs: 4,
    flushDurations: [1.5, 4, 0.5],
    created: 3,
    reruns: 5,
    unchanged: 2,
    rows: [
      {
        kind: "memo",
        name: "tileRect",
        nodes: 2,
        runs: 4,
        unchanged: 2,
        selfMs: 2,
        unchangedSelfMs: 0.5,
        // Four causes named; the three most frequent are kept, a tie by name.
        causes: [
          { name: "pan", count: 3 },
          { name: "zoom", count: 2 },
          { name: "focus", count: 1 },
        ],
      },
      {
        kind: "effect",
        name: "tileRect",
        nodes: 1,
        runs: 1,
        unchanged: 0,
        selfMs: 2,
        unchangedSelfMs: 0,
        causes: [],
      },
    ],
  });
});

test("a take answers what happened since the take before it", () => {
  const page = install();
  page.rerun({
    nodeKind: "memo",
    nodeName: "activeTile",
    nodeId: 7,
    changed: true,
    phase: "plain",
    selfMs: 1,
    causes: ["activeId"],
  });
  page.flush({ durationMs: 3, created: 4 });
  assert.equal(page.take().reruns, 1);

  const empty = {
    flushes: 0,
    flushMs: 0,
    worstFlushMs: 0,
    flushDurations: [],
    created: 0,
    reruns: 0,
    unchanged: 0,
    rows: [],
  };
  assert.deepEqual(page.take(), empty);

  // The same node after a take is counted from nothing again.
  page.rerun({
    nodeKind: "memo",
    nodeName: "activeTile",
    nodeId: 7,
    changed: false,
    phase: "plain",
    selfMs: 0.5,
    causes: [],
  });
  assert.deepEqual(page.take(), {
    ...empty,
    reruns: 1,
    unchanged: 1,
    rows: [
      {
        kind: "memo",
        name: "activeTile",
        nodes: 1,
        runs: 1,
        unchanged: 1,
        selfMs: 0.5,
        unchangedSelfMs: 0.5,
        causes: [],
      },
    ],
  });
});

test("the printed block is a header of totals and the fifteen busiest rows", () => {
  const rows: TallyRow[] = Array.from({ length: 15 }, (_, index) => ({
    kind: "memo",
    // Two rows tie on runs at the cut: the name decides which one prints.
    name: `scope${String(index).padStart(2, "0")}`,
    nodes: 1,
    runs: index < 2 ? 1 : 20 - index,
    unchanged: 0,
    selfMs: 0,
    unchangedSelfMs: 0,
    causes: [],
  }));
  rows.push({
    kind: "effect",
    name: "tileChrome",
    nodes: 12,
    runs: 48,
    unchanged: 36,
    selfMs: 1.26,
    unchangedSelfMs: 0.94,
    causes: [
      { name: "agentState", count: 40 },
      { name: "activeId", count: 8 },
    ],
  });
  const words = tallyWords(
    {
      flushes: 9,
      flushMs: 12.34,
      worstFlushMs: 5.06,
      flushDurations: [5.06, 7.28],
      created: 3,
      reruns: 200,
      unchanged: 36,
      rows,
    },
    { scenario: "An agent changing state", step: "the agent is waiting" },
  ).split("\n");
  assert.equal(words.length, 16);
  assert.equal(
    words[0],
    'recompute in "An agent changing state" at step "the agent is waiting": 9 flushes, 12.3 ms (worst 5.1 ms), 200 re-runs (36 unchanged), 3 created',
  );
  assert.equal(
    words[1],
    "  48 runs (36 unchanged) on 12 node(s), 1.3 ms (0.9 ms unchanged): effect tileChrome <- agentState x40, activeId x8",
  );
  assert.equal(
    words[2],
    "  18 runs (0 unchanged) on 1 node(s), 0.0 ms (0.0 ms unchanged): memo scope02",
  );
  // Thirteen more by runs, then one of the two that ran once: the first by name.
  assert.match(words[15] ?? "", /: memo scope00$/);
});

/** Run `body` with `KOLU_E2E_RECOMPUTE` set as a run sets it (or unset). */
function withFlag(value: string | undefined, body: () => void): void {
  const saved = process.env.KOLU_E2E_RECOMPUTE;
  if (value === undefined) delete process.env.KOLU_E2E_RECOMPUTE;
  else process.env.KOLU_E2E_RECOMPUTE = value;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.KOLU_E2E_RECOMPUTE;
    else process.env.KOLU_E2E_RECOMPUTE = saved;
  }
}

test("the tally is off unless the run asks for it, and a bad value fails", () => {
  withFlag(undefined, () => assert.equal(recomputeTallyMode(), "off"));
  withFlag("1", () => assert.equal(recomputeTallyMode(), "counts"));
  withFlag("detail", () => assert.equal(recomputeTallyMode(), "detail"));
  withFlag("true", () =>
    assert.throws(() => recomputeTallyMode(), /must be "1"/),
  );
});

test("detail also folds what was built and what the effects' callbacks cost", () => {
  const page = install("detail");
  page.create({ nodeKind: "memo", nodeName: "rowPlace", selfMs: 0.25 });
  page.create({ nodeKind: "memo", nodeName: "rowPlace", selfMs: 0.5 });
  page.create({ nodeKind: "effect", nodeName: "rowMeasure", selfMs: 0.125 });
  // The callback of the effect built above, and one of a later re-run.
  page.effect({ nodeName: "rowMeasure", durationMs: 2 });
  page.effect({ nodeName: "rowMeasure", durationMs: 1.5 });
  page.flush({ durationMs: 5, created: 3 });

  const first = page.take();
  assert.deepEqual(first.built, [
    {
      kind: "memo",
      name: "rowPlace",
      created: 2,
      createdMs: 0.75,
      effectRuns: 0,
      effectMs: 0,
    },
    {
      kind: "effect",
      name: "rowMeasure",
      created: 1,
      createdMs: 0.125,
      effectRuns: 2,
      effectMs: 3.5,
    },
  ]);
  // Nothing re-ran, so the re-run rows are empty: a built scope is not one.
  assert.deepEqual(first.rows, []);
  assert.deepEqual(page.take().built, []);
});

test("counts listens for no creation and answers no built rows", () => {
  const page = install();
  // The engine times a creation only while something listens for one, so a
  // run that only counts must not subscribe.
  assert.equal(page.listensFor("create"), false);
  assert.equal(page.listensFor("effect"), false);
  page.flush({ durationMs: 1, created: 4 });
  assert.equal("built" in page.take(), false);
});

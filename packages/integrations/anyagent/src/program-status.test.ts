import {
  onShellPrompt,
  type ProgramStatusRecord,
} from "@kolu/terminal-protocol/programStatus";
import { describe, expect, it } from "vitest";
import { programStatusApps, programStatusReading } from "./program-status.ts";

type State =
  | "thinking"
  | "tool_use"
  | "waiting"
  | "awaiting_user"
  | "running_background";

interface TestInfo {
  kind: "test-agent";
  state: State;
  sessionId: string;
  model: string | null;
  summary: string | null;
  taskProgress: null;
  contextTokens: number | null;
  startedAt: number | null;
}

const info = (state: State): TestInfo => ({
  kind: "test-agent",
  state,
  sessionId: "00000000-0000-4000-8000-000000000000",
  model: "a-model",
  summary: "A title",
  taskProgress: null,
  contextTokens: 12,
  startedAt: 1,
});

const root = (
  state: ProgramStatusRecord["state"],
  extra: Partial<ProgramStatusRecord> = {},
): ProgramStatusRecord => ({
  id: null,
  state,
  kind: null,
  app: "test-agent",
  msg: null,
  progress: null,
  ...extra,
});

const reading = programStatusReading<TestInfo>("test-agent");

const STATES: readonly State[] = [
  "thinking",
  "tool_use",
  "waiting",
  "awaiting_user",
  "running_background",
];

/** What each root state shows over each transcript state; `null` = the same
 *  info object back. */
const RULE: Record<
  ProgramStatusRecord["state"],
  Record<State, State | null>
> = {
  blocked: {
    thinking: "awaiting_user",
    tool_use: "awaiting_user",
    waiting: "awaiting_user",
    awaiting_user: null,
    running_background: "awaiting_user",
  },
  idle: {
    thinking: "waiting",
    tool_use: "waiting",
    waiting: null,
    awaiting_user: "waiting",
    running_background: null,
  },
  done: {
    thinking: "waiting",
    tool_use: "waiting",
    waiting: null,
    awaiting_user: "waiting",
    running_background: null,
  },
  error: {
    thinking: "waiting",
    tool_use: "waiting",
    waiting: null,
    awaiting_user: "waiting",
    running_background: null,
  },
  working: {
    thinking: null,
    tool_use: null,
    waiting: null,
    awaiting_user: null,
    running_background: null,
  },
};

describe("programStatusReading", () => {
  for (const [reported, row] of Object.entries(RULE)) {
    for (const state of STATES) {
      const expected = row[state];
      it(`root ${reported} over ${state} → ${expected ?? "unchanged"}`, () => {
        const before = info(state);
        const after = reading.apply(before, [
          root(reported as ProgramStatusRecord["state"]),
        ]);
        if (expected === null) expect(after).toBe(before);
        else expect(after).toEqual({ ...before, state: expected });
      });
    }
  }

  it("blocked lifts whatever it is waiting for, or nothing named", () => {
    for (const kind of ["permission", "question", "auth", null] as const) {
      expect(
        reading.apply(info("tool_use"), [root("blocked", { kind })]).state,
      ).toBe("awaiting_user");
    }
  });

  const ignored: [string, readonly ProgramStatusRecord[]][] = [
    ["no records", []],
    ["another program's root", [root("blocked", { app: "terraform" })]],
    ["a root naming no program", [root("blocked", { app: null })]],
    [
      "a child record alone",
      [
        {
          id: "task-1",
          state: "blocked",
          kind: "permission",
          app: "test-agent",
          msg: null,
          progress: null,
        },
      ],
    ],
  ];
  for (const [name, records] of ignored) {
    it(`${name} changes nothing`, () => {
      for (const state of STATES) {
        const before = info(state);
        expect(reading.apply(before, records)).toBe(before);
      }
    });
  }

  it("reads the root even when a child record is blocked beside it", () => {
    const before = info("thinking");
    expect(
      reading.apply(before, [
        root("blocked", { id: "task-1", kind: "question" }),
        root("working"),
      ]),
    ).toBe(before);
  });
});

describe("a failed report the next prompt ends — the one change for a known agent", () => {
  it("with the failed record gone, every state reads as the transcript says: the reading returns its input", () => {
    // An agent that died leaving `error` on file: the next shell prompt now
    // removes it, so the next agent of the same kind reads its own transcript.
    const records = onShellPrompt([root("error")]);
    expect(records).toEqual([]);
    for (const state of STATES) {
      const before = info(state);
      expect(reading.apply(before, records), state).toBe(before);
    }
  });

  it("before this build the leftover held a working agent at rest — the exception, stated", () => {
    expect(reading.apply(info("thinking"), [root("error")]).state).toBe(
      "waiting",
    );
  });

  it("a done leftover still stands past the prompt, as before", () => {
    expect(onShellPrompt([root("done")])).toEqual([root("done")]);
  });
});

describe("programStatusApps — the names known agents report under", () => {
  it("collects each reading's declared name, skipping an agent with none", () => {
    expect([
      ...programStatusApps([
        { kind: "a", programStatus: reading },
        { kind: "b" },
        { kind: "c", programStatus: programStatusReading<TestInfo>("other") },
      ]),
    ]).toEqual(["test-agent", "other"]);
  });

  it("fails for an agent that declares a reading without a name a report can carry", () => {
    const unnamed = { apply: reading.apply } as unknown as {
      readonly app: string;
    };
    expect(() =>
      programStatusApps([{ kind: "nameless", programStatus: unnamed }]),
    ).toThrow(/nameless/);
    expect(() =>
      programStatusApps([{ kind: "empty", programStatus: { app: "" } }]),
    ).toThrow(/empty/);
    expect(() =>
      programStatusApps([{ kind: "spaced", programStatus: { app: "my app" } }]),
    ).toThrow(/spaced/);
  });
});

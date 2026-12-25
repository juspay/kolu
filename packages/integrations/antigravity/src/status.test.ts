import type { ProgramStatusRecord } from "@kolu/terminal-protocol/programStatus";
import { describe, expect, it } from "vitest";
import type { AntigravityInfo } from "./schemas.ts";
import { applyAntigravityStatus } from "./status.ts";

const info = (state: AntigravityInfo["state"]): AntigravityInfo => ({
  kind: "antigravity",
  state,
  sessionId: "00000000-0000-4000-8000-000000000000",
  model: null,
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
  app: "antigravity",
  msg: null,
  progress: null,
  ...extra,
});

/** Each records set, and what it does to a `thinking` / `tool_use` fold. */
const cases: [
  string,
  readonly ProgramStatusRecord[],
  "lift" | "settle" | "none",
][] = [
  ["no record", [], "none"],
  ["idle", [root("idle")], "settle"],
  ["working", [root("working")], "none"],
  ["blocked on permission", [root("blocked", { kind: "permission" })], "lift"],
  ["blocked on a question", [root("blocked", { kind: "question" })], "lift"],
  ["blocked on auth", [root("blocked", { kind: "auth" })], "lift"],
  ["blocked, no kind", [root("blocked")], "lift"],
  ["done", [root("done")], "none"],
  ["error", [root("error")], "none"],
  ["another program's", [root("blocked", { app: "terraform" })], "none"],
  ["a record naming no program", [root("blocked", { app: null })], "none"],
  [
    "a child record only",
    [
      {
        id: "worker",
        state: "blocked",
        kind: "permission",
        app: "antigravity",
        msg: null,
        progress: null,
      },
    ],
    "none",
  ],
];

describe("applyAntigravityStatus", () => {
  for (const state of ["thinking", "tool_use"] as const) {
    for (const [name, records, effect] of cases) {
      it(`${state} with ${name}: ${effect}`, () => {
        const before = info(state);
        const after = applyAntigravityStatus(before, records);
        if (effect === "none") expect(after).toBe(before);
        else
          expect(after).toEqual({
            ...before,
            state: effect === "lift" ? "awaiting_user" : "waiting",
          });
      });
    }
  }

  for (const [name, records] of cases) {
    it(`waiting with ${name}: never changed`, () => {
      const before = info("waiting");
      expect(applyAntigravityStatus(before, records)).toBe(before);
    });
  }

  it("reads the root record beside a child one", () => {
    const before = info("tool_use");
    expect(
      applyAntigravityStatus(before, [
        root("idle", { id: "worker" }),
        root("blocked", { kind: "permission" }),
      ]).state,
    ).toBe("awaiting_user");
  });
});

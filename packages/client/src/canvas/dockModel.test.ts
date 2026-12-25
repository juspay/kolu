import type { TerminalMetadata } from "@kolu/padi-client/surface";
import type { AgentInfo, TerminalProgram } from "@kolu/terminal-vocab/schema";
import { describe, expect, it } from "vitest";
import { metaBucket, paintBucket, workspaceSearchText } from "./dockModel";

describe("paintBucket", () => {
  it("maps absent agent to none", () => {
    expect(paintBucket(null)).toBe("none");
    expect(paintBucket(undefined)).toBe("none");
  });
});

describe("metaBucket", () => {
  it("folds a plain active shell to none", () => {
    const meta = { state: "active" } as TerminalMetadata;
    expect(metaBucket(meta)).toBe("none");
  });

  const program = (state: TerminalProgram["state"]): TerminalProgram => ({
    state,
    kind: null,
    name: "deploy",
    msg: null,
    progress: null,
  });
  const meta = (over: Partial<Record<"agent" | "program", unknown>>) =>
    ({
      state: "active",
      agent: null,
      program: null,
      ...over,
    }) as TerminalMetadata;
  const agent = (state: AgentInfo["state"]) =>
    ({ kind: "claude-code", state }) as AgentInfo;

  it("paints a program with no agent as the row reads it", () => {
    expect(
      (["blocked", "error", "working", "done", "idle"] as const).map((s) =>
        metaBucket(meta({ program: program(s) })),
      ),
    ).toEqual(["awaiting", "awaiting", "working", "linger", "none"]);
  });

  it("paints an agent exactly as before, whatever program record sits beside it", () => {
    for (const state of [
      "thinking",
      "tool_use",
      "awaiting_user",
      "waiting",
    ] as const) {
      expect(
        metaBucket(meta({ agent: agent(state), program: program("blocked") })),
      ).toBe(paintBucket(agent(state)));
    }
  });
});

describe("workspaceSearchText", () => {
  it("includes repo, branch, and intent in the corpus", () => {
    const text = workspaceSearchText({
      repoName: "kolu",
      label: "main",
      meta: {
        state: "active",
        intent: "FABLE ship it",
        cwd: "/home/u/kolu",
        git: { kind: "none" },
      } as TerminalMetadata,
    });
    expect(text).toContain("kolu");
    expect(text).toContain("main");
    expect(text).toContain("fable");
  });
});

/** The row's second line for a PROGRAM that is not an agent: its name, kolu's
 *  word for its state, and its own line — state by state. */

import {
  type ActiveTerminal,
  LOCAL_LOCATION,
  type TerminalMetadata,
} from "@kolu/padi-client/surface";
import type { TerminalProgram } from "@kolu/terminal-vocab/schema";
import { describe, expect, it } from "vitest";
import { rowSubline } from "./rowSubline.ts";

function meta(overrides: Partial<ActiveTerminal> = {}): TerminalMetadata {
  return {
    state: "active",
    cwd: "/work/repo",
    git: { kind: "none" },
    location: LOCAL_LOCATION,
    pr: { kind: "absent" },
    agent: null,
    foreground: { name: "node", title: "node deploy.js", shell: false },
    ports: { status: "unknown" },
    program: null,
    lastActivityAt: 1,
    promptedAt: null,
    ...overrides,
  };
}

const program = (
  state: TerminalProgram["state"],
  extra: Partial<TerminalProgram> = {},
): TerminalProgram => ({
  state,
  kind: null,
  name: "deploy",
  msg: "Pushing image",
  progress: null,
  ...extra,
});

describe("rowSubline — a program's line", () => {
  it("says each state in kolu's words, with the program's name and line", () => {
    const cases: [TerminalProgram, string][] = [
      [
        program("blocked", {
          kind: "permission",
          msg: "Apply 3 to add, 1 to change?",
        }),
        "deploy · Blocked, asks permission · Apply 3 to add, 1 to change?",
      ],
      [
        program("blocked", { kind: "question", progress: 60 }),
        "deploy · Blocked 60%, asks a question · Pushing image",
      ],
      [
        program("blocked", { kind: "auth" }),
        "deploy · Blocked, asks you to sign in · Pushing image",
      ],
      [
        program("working", { progress: 40 }),
        "deploy · Working 40% · Pushing image",
      ],
      [program("done", { msg: "3 deployed" }), "deploy · Done · 3 deployed"],
      [program("error", { msg: "exit 1" }), "deploy · Failed · exit 1"],
    ];
    for (const [p, text] of cases)
      expect(rowSubline(meta({ program: p })), p.state).toEqual({
        text,
        reported: true,
      });
  });

  it("leaves out what the program did not say", () => {
    expect(
      rowSubline(
        meta({ program: program("working", { name: null, msg: null }) }),
      ).text,
    ).toBe("Working");
  });

  it("an idle program has nothing to say: the line is the foreground's, and speaks no needs-you", () => {
    expect(rowSubline(meta({ program: program("idle") }))).toEqual({
      text: "node deploy.js",
      reported: false,
    });
  });
});

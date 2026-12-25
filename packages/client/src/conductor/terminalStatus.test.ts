/** The Conductor's words for a terminal whose PROGRAM (not an agent) reports
 *  its status: the level the watch reads it at, and the status line. */

import {
  type ActiveTerminal,
  LOCAL_LOCATION,
  type TerminalMetadata,
} from "@kolu/padi-client/surface";
import type { TerminalProgram } from "@kolu/terminal-vocab/schema";
import { describe, expect, it } from "vitest";
import type { FleetTerminalStanding } from "../palette/fleetTerminals";
import { terminalStatus, watchLevelOf } from "./terminalStatus";

function here(overrides: Partial<ActiveTerminal> = {}): FleetTerminalStanding {
  const meta: TerminalMetadata = {
    state: "active",
    cwd: "/work/repo",
    git: { kind: "none" },
    location: LOCAL_LOCATION,
    pr: { kind: "absent" },
    agent: null,
    foreground: { name: "node", title: null, shell: false },
    ports: { status: "unknown" },
    program: null,
    lastActivityAt: 1,
    promptedAt: null,
    ...overrides,
  };
  return { kind: "here", meta };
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

describe("watchLevelOf — a program names the level the watch reads", () => {
  it("blocked and failed ask, working works, done has stopped, idle is a shell", () => {
    const LEVEL = {
      blocked: "asking",
      error: "asking",
      working: "working",
      done: "stopped",
      idle: "shell",
    } as const;
    for (const state of Object.keys(LEVEL) as (keyof typeof LEVEL)[])
      expect(watchLevelOf(here({ program: program(state) })), state).toBe(
        LEVEL[state],
      );
  });
});

describe("terminalStatus — a program's status line", () => {
  it("names the program, kolu's word for its state, how far, and its own line", () => {
    expect(
      terminalStatus(here({ program: program("working", { progress: 40 }) })),
    ).toEqual({
      tone: "busy",
      state: "deploy · Working",
      progress: { text: "40%", title: "40% done, as the program reports" },
      doing: "Pushing image",
    });
    expect(terminalStatus(here({ program: program("error") }))).toMatchObject({
      tone: "alert",
      state: "deploy · Failed",
    });
    expect(terminalStatus(here({ program: program("done") }))).toMatchObject({
      tone: "alert-linger",
      state: "deploy · Done",
    });
    // What a blocked program waits for is said as the row says it; the
    // percentage stays in its own slot.
    expect(
      terminalStatus(
        here({
          program: program("blocked", { kind: "permission", progress: 60 }),
        }),
      ),
    ).toMatchObject({
      tone: "alert",
      state: "deploy · Blocked, asks permission",
      progress: { text: "60%" },
    });
  });

  it("an idle program says what a shell says", () => {
    expect(terminalStatus(here({ program: program("idle") })).state).toBe(
      "no agent",
    );
  });
});

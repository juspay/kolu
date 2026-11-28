/**
 * An adapter's `programStatus` reading, driven through the real
 * `startAgentSensor`: the agent a tile shows is `apply(latest watcher info,
 * latest records)`, re-derived when either changes — no clock, no screen.
 */

import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { AgentAdapter, AgentInfoShape } from "anyagent";
import { inMemoryChannel } from "@kolu/surface/server";
import type { ProgramStatusRecord } from "@kolu/terminal-protocol";
import type { ForegroundSample } from "kaval";
import type {
  TerminalEvent,
  TerminalGrid,
  TerminalId,
  TerminalPorts,
} from "@kolu/terminal-vocab/schema";
import {
  type SensorSignals,
  freshAgentEngineState,
  startAgentSensor,
} from "./sensors.ts";

const log = pino({ level: "silent" });
const SHELL_PID = 100;
const AGENT_PID = 999;
const agentSample: ForegroundSample = {
  process: "agy",
  foregroundPid: AGENT_PID,
};

/** A whole Antigravity info: the publish gate compares against the kind's own
 *  wire schema, so the fake must be a valid value of it. */
const INFO: AgentInfoShape = {
  kind: "antigravity",
  state: "tool_use",
  sessionId: "S1",
  model: null,
  summary: null,
  taskProgress: null,
  contextTokens: null,
  startedAt: null,
};

const BLOCKED: readonly ProgramStatusRecord[] = [
  { id: null, state: "blocked", kind: "permission", app: "fake" },
];
const WORKING: readonly ProgramStatusRecord[] = [
  { id: null, state: "working", kind: null, app: "fake" },
];

/** The rule under test's stand-in: a blocked root record lifts a working state. */
const programStatus: NonNullable<
  AgentAdapter<number, AgentInfoShape>["programStatus"]
> = {
  apply: (info, records) =>
    records.some((r) => r.id === null && r.state === "blocked") &&
    info.state === "tool_use"
      ? { ...info, state: "awaiting_user" }
      : info,
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

function signalsFor(): SensorSignals {
  return {
    cwd: inMemoryChannel<string>(),
    title: inMemoryChannel<string>(),
    commandRun: inMemoryChannel<string>(),
    programStatus: inMemoryChannel<readonly ProgramStatusRecord[]>(),
    foreground: inMemoryChannel<ForegroundSample>(),
    ports: inMemoryChannel<TerminalPorts>(),
    grid: inMemoryChannel<TerminalGrid>(),
    screenSettled: inMemoryChannel<void>(),
    submitted: inMemoryChannel<void>(),
  };
}

function start(
  adapter: AgentAdapter<number, AgentInfoShape>,
  signals: SensorSignals,
  readScreenText?: (tailLines: number) => Promise<string>,
) {
  const states: string[] = [];
  const stop = startAgentSensor(
    adapter,
    freshAgentEngineState(),
    SHELL_PID,
    "/w",
    "term-1" as TerminalId,
    signals,
    readScreenText,
    (o: TerminalEvent) => {
      if (o.kind === "agent" && o.agent !== "unknown" && o.agent.value)
        states.push(o.agent.value.info.state);
    },
    log,
    false,
    () => {},
  );
  return { states, stop };
}

/** A fake agent whose watcher the test drives. */
function fakeAdapter(extra: Partial<AgentAdapter<number, AgentInfoShape>>): {
  adapter: AgentAdapter<number, AgentInfoShape>;
  watcher: (info: AgentInfoShape) => void;
} {
  let onChange: ((info: AgentInfoShape) => void) | undefined;
  const adapter: AgentAdapter<number, AgentInfoShape> = {
    kind: "antigravity",
    resolveSessions: (state) =>
      state.foregroundPid === AGENT_PID ? [AGENT_PID] : [],
    sessionKey: (session) => String(session),
    sessionStartedAt: () => null,
    createWatcher: (_session, cb) => {
      onChange = cb;
      cb(INFO);
      return { destroy() {} };
    },
    ...extra,
  };
  return {
    adapter,
    watcher: (info) => {
      if (!onChange) throw new Error("no watcher yet");
      onChange(info);
    },
  };
}

describe("an adapter's programStatus reading", () => {
  it("a records frame alone changes the shown agent, both ways", async () => {
    const signals = signalsFor();
    const { adapter } = fakeAdapter({ programStatus });
    const { states, stop } = start(adapter, signals);
    try {
      signals.foreground.publish(agentSample);
      await flush();
      expect(states).toEqual(["tool_use"]);
      signals.programStatus.publish(BLOCKED);
      await flush();
      expect(states).toEqual(["tool_use", "awaiting_user"]);
      // The same set again changes nothing shown, so nothing is published.
      signals.programStatus.publish(BLOCKED);
      await flush();
      expect(states).toEqual(["tool_use", "awaiting_user"]);
      signals.programStatus.publish(WORKING);
      await flush();
      expect(states).toEqual(["tool_use", "awaiting_user", "tool_use"]);
    } finally {
      stop();
    }
  });

  it("records that arrive before the conversation is matched are kept: the first state shown is already lifted", async () => {
    // The ordinary order: `agy` reports before its first prompt creates a
    // conversation, and after a padi restart the held set arrives before the
    // watcher's first value.
    const signals = signalsFor();
    const { adapter } = fakeAdapter({ programStatus });
    const { states, stop } = start(adapter, signals);
    try {
      signals.programStatus.publish(BLOCKED);
      await flush();
      expect(states).toEqual([]);
      signals.foreground.publish(agentSample);
      await flush();
      expect(states[0]).toBe("awaiting_user");
    } finally {
      stop();
    }
  });

  it("a watcher event while blocked keeps the lift", async () => {
    const signals = signalsFor();
    const { adapter, watcher } = fakeAdapter({ programStatus });
    const { states, stop } = start(adapter, signals);
    try {
      signals.foreground.publish(agentSample);
      await flush();
      signals.programStatus.publish(BLOCKED);
      await flush();
      watcher({ ...INFO, summary: "Edit the README" });
      await flush();
      expect(states.at(-1)).toBe("awaiting_user");
    } finally {
      stop();
    }
  });

  it("reads no screen and runs no poll", async () => {
    const signals = signalsFor();
    const readScreenText = vi.fn(async () => "");
    const { adapter } = fakeAdapter({ programStatus });
    const { stop } = start(adapter, signals, readScreenText);
    try {
      signals.foreground.publish(agentSample);
      await flush();
      signals.programStatus.publish(BLOCKED);
      await flush();
      expect(readScreenText).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("is refused beside screenScrape", () => {
    const { adapter } = fakeAdapter({
      programStatus,
      screenScrape: {
        tailLines: 1,
        isPollable: () => false,
        promote: (info) => info,
      },
    });
    expect(() => start(adapter, signalsFor())).toThrow(
      /both screenScrape and programStatus/,
    );
  });
});

/**
 * An adapter's `programStatus` reading, driven through the real
 * `startAgentSensor`: the agent a tile shows is `apply(latest watcher info,
 * latest records)`, re-derived when either changes — no clock.
 */

import pino from "pino";
import { describe, expect, it } from "vitest";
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
  {
    id: null,
    state: "blocked",
    kind: "permission",
    app: "fake",
    msg: null,
    progress: null,
  },
];
const WORKING: readonly ProgramStatusRecord[] = [
  {
    id: null,
    state: "working",
    kind: null,
    app: "fake",
    msg: null,
    progress: null,
  },
];

/** The rule under test's stand-in: a blocked root record lifts a working state. */
const programStatus: NonNullable<
  AgentAdapter<number, AgentInfoShape>["programStatus"]
> = {
  app: "fake",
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
) {
  const states: string[] = [];
  /** The states shown and the first pass, in the order they happened. */
  const events: string[] = [];
  const stop = startAgentSensor(
    adapter,
    freshAgentEngineState(),
    SHELL_PID,
    "/w",
    "term-1" as TerminalId,
    signals,
    (o: TerminalEvent) => {
      if (o.kind === "agent" && o.agent !== "unknown" && o.agent.value) {
        states.push(o.agent.value.info.state);
        events.push(o.agent.value.info.state);
      }
    },
    log,
    false,
    () => events.push("first pass"),
  );
  return { states, events, stop };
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
  describe("the first pass waits for the first records frame", () => {
    // After a redeploy padi re-reads every survivor and then says it has
    // looked; anything after that is news. An agent already blocked on you
    // must read as blocked BEFORE the first pass, whichever of the two
    // streams — foreground or records — lands first.
    it("foreground first, then a blocked report: the lift comes before the first pass", async () => {
      const signals = signalsFor();
      const { adapter } = fakeAdapter({ programStatus });
      const { events, stop } = start(adapter, signals);
      try {
        signals.foreground.publish(agentSample);
        await flush();
        expect(events).toEqual(["tool_use"]);
        signals.programStatus.publish(BLOCKED);
        await flush();
        expect(events).toEqual(["tool_use", "awaiting_user", "first pass"]);
      } finally {
        stop();
      }
    });

    it("a blocked report first, then the foreground: the first state shown is already lifted", async () => {
      const signals = signalsFor();
      const { adapter } = fakeAdapter({ programStatus });
      const { events, stop } = start(adapter, signals);
      try {
        signals.programStatus.publish(BLOCKED);
        await flush();
        signals.foreground.publish(agentSample);
        await flush();
        expect(events).toEqual(["awaiting_user", "first pass"]);
      } finally {
        stop();
      }
    });

    it("an empty first frame ends the wait", async () => {
      const signals = signalsFor();
      const { adapter } = fakeAdapter({ programStatus });
      const { events, stop } = start(adapter, signals);
      try {
        signals.foreground.publish(agentSample);
        await flush();
        signals.programStatus.publish([]);
        await flush();
        expect(events).toEqual(["tool_use", "first pass"]);
      } finally {
        stop();
      }
    });

    it("an adapter that reads no records does not wait for them", async () => {
      const signals = signalsFor();
      const { adapter } = fakeAdapter({});
      const { events, stop } = start(adapter, signals);
      try {
        signals.foreground.publish(agentSample);
        await flush();
        expect(events).toEqual(["tool_use", "first pass"]);
      } finally {
        stop();
      }
    });
  });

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

  it("the shown state depends only on the latest set: a set replaced before it was read changes nothing", async () => {
    // kaval keeps only the newest set for a subscriber that lags, so a set
    // can be replaced before this sensor reads it. What a tile shows must not
    // depend on having seen it.
    const finalStates = async (sets: ReadonlyArray<typeof BLOCKED>) => {
      const signals = signalsFor();
      const { adapter, watcher } = fakeAdapter({ programStatus });
      const { states, stop } = start(adapter, signals);
      try {
        signals.foreground.publish(agentSample);
        await flush();
        for (const set of sets) {
          signals.programStatus.publish(set);
          await flush();
        }
        const afterSets = states.at(-1);
        watcher({ ...INFO, summary: "next" });
        await flush();
        return [afterSets, states.at(-1)];
      } finally {
        stop();
      }
    };
    // Every set seen, or only the last: the same state shown, before and
    // after the next watcher event.
    expect(await finalStates([BLOCKED, WORKING, BLOCKED])).toEqual(
      await finalStates([BLOCKED]),
    );
    expect(await finalStates([BLOCKED, WORKING])).toEqual(
      await finalStates([WORKING]),
    );
  });
});

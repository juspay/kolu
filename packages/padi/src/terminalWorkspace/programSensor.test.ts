/**
 * The program sensor: which record is a PROGRAM's, the gate that bounds how
 * often a program may ring (counts, with `now` passed in), and what the
 * running sensor emits.
 */

import {
  composeTerminalMetadata,
  LOCAL_LOCATION,
  type PadiTerminal,
} from "@kolu/padi-client/surface";
import {
  PROGRAM_NOTIFICATION_BURST,
  PROGRAM_NOTIFICATION_REFILL_MS,
  type ProgramStatusRecord,
} from "@kolu/terminal-protocol";
import { createAttentionTransitions } from "@kolu/terminal-vocab/attentionTransitions";
import type { TerminalId, TerminalProgram } from "@kolu/terminal-vocab/schema";
import { seedSnapshot } from "@kolu/terminal-vocab/schema";
import { inMemoryChannel } from "@kolu/surface/server";
import type { TerminalEvent } from "@kolu/terminal-vocab/schema";
import { AGENT_STATUS_APPS } from "kolu-agents";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { recomputeUrgency } from "../activity/urgency.ts";
import {
  OPEN_PROGRAM_GATE,
  type ProgramGate,
  programOfRecords,
  startProgramSensor,
  stepProgramGate,
} from "./programSensor.ts";

const record = (
  state: ProgramStatusRecord["state"],
  extra: Partial<ProgramStatusRecord> = {},
): ProgramStatusRecord => ({
  id: null,
  state,
  kind: null,
  app: "deploy",
  msg: null,
  progress: null,
  ...extra,
});

const program = (state: TerminalProgram["state"]): TerminalProgram => ({
  state,
  kind: null,
  name: "deploy",
  msg: null,
  progress: null,
});

describe("programOfRecords", () => {
  it("reads the main record of a program, with its words and progress", () => {
    expect(
      programOfRecords(
        [
          record("blocked", {
            kind: "permission",
            msg: "Apply 3 to add?",
            progress: 40,
          }),
        ],
        AGENT_STATUS_APPS,
      ),
    ).toEqual({
      state: "blocked",
      kind: "permission",
      name: "deploy",
      msg: "Apply 3 to add?",
      progress: 40,
    });
  });

  it("reads a main record with no name as a program's, and a child alone as nothing", () => {
    expect(
      programOfRecords([record("working", { app: null })], AGENT_STATUS_APPS)
        ?.name,
    ).toBeNull();
    expect(
      programOfRecords([record("blocked", { id: "eu" })], AGENT_STATUS_APPS),
    ).toBeNull();
  });

  it("never reads a record under a known agent's name as a program", () => {
    // The names come off the registry: seven agents read their own reports.
    expect([...AGENT_STATUS_APPS].sort()).toEqual([
      "antigravity",
      "claude-code",
      "codex",
      "grok",
      "omp",
      "opencode",
      "pi",
    ]);
    for (const app of AGENT_STATUS_APPS)
      for (const state of ["blocked", "error", "done", "working"] as const)
        expect(
          programOfRecords([record(state, { app })], AGENT_STATUS_APPS),
          `${app}/${state}`,
        ).toBeNull();
  });

  it("an agent that quits leaving its done record leaves no program, and nothing finished", () => {
    const leftover = programOfRecords(
      [record("done", { app: "claude-code" })],
      AGENT_STATUS_APPS,
    );
    expect(leftover).toBeNull();
    const terminal = composeTerminalMetadata(
      {
        state: "active",
        location: LOCAL_LOCATION,
        lastActivityAt: 0,
        promptedAt: null,
      },
      { ...seedSnapshot("/w"), program: leftover },
    );
    const urgency = recomputeUrgency(
      new Map([["t" as TerminalId, terminal]]),
      () => true,
    );
    expect(urgency.finishedIds).toEqual([]);
    expect(urgency.awaitingIds).toEqual([]);
  });
});

describe("stepProgramGate — how often a program may ring", () => {
  const T = "t" as TerminalId;
  /** Offer `states` back to back at one instant, publishing each step's
   *  record, and count the attention entries a client would ring for. */
  function ringsFor(
    states: readonly (TerminalProgram["state"] | null)[],
    now = 1_000_000,
  ): { rings: number; gate: ProgramGate; held: number } {
    const transitions = createAttentionTransitions();
    let gate = OPEN_PROGRAM_GATE;
    let rings = 0;
    let held = 0;
    const observe = () => {
      const terminal: PadiTerminal = composeTerminalMetadata(
        {
          state: "active",
          location: LOCAL_LOCATION,
          lastActivityAt: 0,
          promptedAt: null,
        },
        { ...seedSnapshot("/w"), program: gate.shown },
      );
      const u = recomputeUrgency(new Map([[T, terminal]]), () => true);
      rings += transitions.observe({
        asking: u.awaitingIds,
        finished: u.finishedIds,
      }).candidates.length;
    };
    observe(); // the baseline frame
    for (const state of states) {
      const step = stepProgramGate(
        gate,
        state === null ? null : program(state),
        now,
      );
      gate = step.gate;
      if (step.retryAt !== null) held++;
      observe();
    }
    return { rings, gate, held };
  }

  it("lets the first entries through, up to the burst", () => {
    expect(ringsFor(["blocked", "working", "done"]).rings).toBe(2);
  });

  it("rings at most the burst for N rapid flips, and holds the rest", () => {
    const flips = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0 ? ("blocked" as const) : ("working" as const),
    );
    const { rings, held } = ringsFor(flips);
    expect(rings).toBe(PROGRAM_NOTIFICATION_BURST);
    // 20 entries into "needs you"; the burst went through, the rest waited.
    expect(held).toBe(20 - PROGRAM_NOTIFICATION_BURST);
  });

  it("blocked then failed is one entry into needs-you: one ring, one token", () => {
    const { rings, gate } = ringsFor(["working", "blocked", "error"]);
    expect(rings).toBe(1);
    expect(gate.shown?.state).toBe("error");
    expect(gate.budget.tokens).toBe(PROGRAM_NOTIFICATION_BURST - 1);
  });

  it("a held entry keeps the program as last admitted, and goes through once a token is earned", () => {
    let gate = OPEN_PROGRAM_GATE;
    const now = 5_000_000;
    // Spend the burst on entries.
    for (let i = 0; i < PROGRAM_NOTIFICATION_BURST; i++) {
      gate = stepProgramGate(gate, program("blocked"), now).gate;
      gate = stepProgramGate(gate, program("working"), now).gate;
    }
    const held = stepProgramGate(gate, program("done"), now);
    expect(held.gate.shown?.state).toBe("working");
    expect(held.retryAt).toBe(now + PROGRAM_NOTIFICATION_REFILL_MS);
    // Offered again at the instant it named, the newest report goes through.
    const retried = stepProgramGate(
      held.gate,
      program("done"),
      held.retryAt ?? 0,
    );
    expect(retried.gate.shown?.state).toBe("done");
    expect(retried.retryAt).toBeNull();
  });

  it("passes what is no entry at once, over the limit too: new words, back to work, cleared", () => {
    let gate = OPEN_PROGRAM_GATE;
    const now = 9_000_000;
    for (let i = 0; i < PROGRAM_NOTIFICATION_BURST; i++) {
      gate = stepProgramGate(gate, program("blocked"), now).gate;
      gate = stepProgramGate(gate, program("working"), now).gate;
    }
    expect(gate.budget.tokens).toBe(0);
    const working40 = { ...program("working"), progress: 40 };
    expect(stepProgramGate(gate, working40, now).gate.shown).toEqual(working40);
    expect(stepProgramGate(gate, null, now).gate.shown).toBeNull();
  });

  it("passes blocked or failed to done at once over the limit, and spends nothing: it rings for nobody", () => {
    let gate = OPEN_PROGRAM_GATE;
    const now = 11_000_000;
    for (let i = 0; i < PROGRAM_NOTIFICATION_BURST - 1; i++) {
      gate = stepProgramGate(gate, program("blocked"), now).gate;
      gate = stepProgramGate(gate, program("working"), now).gate;
    }
    gate = stepProgramGate(gate, program("error"), now).gate;
    expect(gate.shown?.state).toBe("error");
    expect(gate.budget.tokens).toBe(0);
    const done = stepProgramGate(gate, program("done"), now);
    expect(done.gate.shown?.state).toBe("done");
    expect(done.retryAt).toBeNull();
    expect(done.gate.budget).toEqual(gate.budget);
  });

  it("never leaves the row on blocked after done, however often working → blocked → done repeats", () => {
    const cycle = ["working", "blocked", "done"] as const;
    let gate = OPEN_PROGRAM_GATE;
    const now = 13_000_000;
    for (let i = 0; i < 4 * PROGRAM_NOTIFICATION_BURST; i++) {
      for (const state of cycle)
        gate = stepProgramGate(gate, program(state), now).gate;
      expect(gate.shown?.state).not.toBe("blocked");
    }
    // And it rings no more than the burst over the whole run.
    const run = Array.from(
      { length: 4 * PROGRAM_NOTIFICATION_BURST },
      () => cycle,
    ).flat();
    expect(ringsFor(run).rings).toBeLessThanOrEqual(PROGRAM_NOTIFICATION_BURST);
  });
});

describe("startProgramSensor", () => {
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it("emits the program when it changes, nothing for an agent's record, and offers it again on request", async () => {
    const programStatus = inMemoryChannel<readonly ProgramStatusRecord[]>();
    const emitted: TerminalEvent[] = [];
    const sensor = startProgramSensor(
      "t" as TerminalId,
      { programStatus },
      AGENT_STATUS_APPS,
      (o) => emitted.push(o),
      pino({ level: "silent" }),
    );
    programStatus.publish([record("working", { progress: 10 })]);
    await flush();
    programStatus.publish([record("working", { progress: 10 })]);
    await flush();
    programStatus.publish([record("done", { app: "claude-code" })]);
    await flush();
    programStatus.publish([record("working", { progress: 20 })]);
    await flush();
    sensor.reoffer();
    sensor.stop();
    expect(emitted).toEqual([
      { kind: "program", program: { ...program("working"), progress: 10 } },
      // The agent's leftover is no program: the record goes to none.
      { kind: "program", program: null },
      { kind: "program", program: { ...program("working"), progress: 20 } },
      // Offered again — what the host asks for when an agent leaves.
      { kind: "program", program: { ...program("working"), progress: 20 } },
    ]);
  });

  describe("a held entry, on a clock the test moves", () => {
    const start = () => {
      const programStatus = inMemoryChannel<readonly ProgramStatusRecord[]>();
      const emitted: TerminalEvent[] = [];
      const sensor = startProgramSensor(
        "t" as TerminalId,
        { programStatus },
        AGENT_STATUS_APPS,
        (o) => emitted.push(o),
        pino({ level: "silent" }),
      );
      const send = async (r: ProgramStatusRecord) => {
        programStatus.publish([r]);
        await flush();
      };
      return { emitted, sensor, send };
    };
    /** Spend the burst on entries, ending at working, and forget what that
     *  emitted. */
    const spendBurst = async (
      send: (r: ProgramStatusRecord) => Promise<void>,
      emitted: TerminalEvent[],
    ) => {
      for (let i = 0; i < PROGRAM_NOTIFICATION_BURST; i++) {
        await send(record("blocked"));
        await send(record("working"));
      }
      emitted.length = 0;
    };

    it("emits nothing for an entry over the limit, then the newest report exactly once when a token is earned", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const { emitted, sensor, send } = start();
        await spendBurst(send, emitted);
        await send(record("blocked", { msg: "first" }));
        await send(record("blocked", { msg: "newest" }));
        expect(emitted).toEqual([]);
        vi.advanceTimersByTime(PROGRAM_NOTIFICATION_REFILL_MS - 1);
        expect(emitted).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(emitted).toEqual([
          {
            kind: "program",
            program: { ...program("blocked"), msg: "newest" },
          },
        ]);
        vi.advanceTimersByTime(3 * PROGRAM_NOTIFICATION_REFILL_MS);
        expect(emitted).toHaveLength(1);
        sensor.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stop cancels a pending retry", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const { emitted, sensor, send } = start();
        await spendBurst(send, emitted);
        await send(record("blocked"));
        sensor.stop();
        vi.advanceTimersByTime(3 * PROGRAM_NOTIFICATION_REFILL_MS);
        expect(emitted).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

import {
  LOCAL_LOCATION,
  type PadiProgramNotification,
  type ProgramNotification,
} from "@kolu/padi-client/surface";
import type { TerminalId, TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ActiveTerminalProcess,
  onActiveTerminalLeft,
  registerTerminal,
  terminalEntries,
  unregisterTerminal,
} from "../terminal-registry.ts";
import {
  createProgramNotificationLedger,
  liveWithoutAgent,
} from "./programNotifications.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001" as TerminalId;
const B = "bbbbbbbb-0000-4000-8000-000000000002" as TerminalId;
const bell: ProgramNotification = { type: "bell" };
const done: ProgramNotification = {
  type: "message",
  title: "build done",
  body: null,
};

/** A ledger over a fake world: which terminals run an agent, a settable
 *  clock, and every list it published. */
function world() {
  const withAgent = new Set<TerminalId>();
  let clock = 1_000;
  const published: (readonly PadiProgramNotification[])[] = [];
  const ledger = createProgramNotificationLedger({
    admits: (id) => !withAgent.has(id),
    publish: (records) => published.push(records),
    now: () => clock,
  });
  return {
    ledger,
    published,
    withAgent,
    setClock: (t: number) => {
      clock = t;
    },
  };
}

describe("program notification ledger", () => {
  it("keeps the latest notification per terminal, stamped on arrival", () => {
    const w = world();
    w.ledger.arrive(A, bell);
    w.setClock(2_000);
    w.ledger.arrive(B, done);
    w.setClock(3_000);
    w.ledger.arrive(A, done);
    expect(w.ledger.records()).toEqual([
      { id: A, at: 3_000, notification: done },
      { id: B, at: 2_000, notification: done },
    ]);
    expect(w.published).toHaveLength(3);
  });

  it("drops a notification from a terminal running an agent", () => {
    const w = world();
    w.withAgent.add(A);
    w.ledger.arrive(A, bell);
    expect(w.ledger.records()).toEqual([]);
    expect(w.published).toEqual([]);
  });

  it("never brings back a notification dropped for an agent once the agent exits", () => {
    // The trap: filtering kept records by "has no agent" at READ time would
    // let this one appear (and ring) the moment the agent leaves.
    const w = world();
    w.withAgent.add(A);
    w.ledger.arrive(A, done);
    w.withAgent.delete(A);
    w.ledger.arrive(B, bell);
    expect(w.ledger.records().map((r) => r.id)).toEqual([B]);
    expect(w.published.flat().some((r) => r.id === A)).toBe(false);
  });

  it("keeps a record taken before an agent started", () => {
    const w = world();
    w.ledger.arrive(A, bell);
    w.withAgent.add(A);
    w.ledger.arrive(A, done);
    // The second arrived under an agent, so the first stands, unchanged.
    expect(w.ledger.records()).toEqual([
      { id: A, at: 1_000, notification: bell },
    ]);
  });

  it("stamps `at` strictly increasing per terminal, even on one clock tick or a clock stepped back", () => {
    const w = world();
    w.ledger.arrive(A, bell);
    w.ledger.arrive(A, done);
    w.setClock(500);
    w.ledger.arrive(A, bell);
    const ats = w.published.map((list) => list.find((r) => r.id === A)?.at);
    expect(ats).toEqual([1_000, 1_001, 1_002]);
  });

  it("forgets a terminal's record when its PTY ends", () => {
    const w = world();
    w.ledger.arrive(A, bell);
    w.ledger.arrive(B, bell);
    w.ledger.forget(A);
    expect(w.ledger.records().map((r) => r.id)).toEqual([B]);
    // Forgetting what is not kept publishes nothing.
    const before = w.published.length;
    w.ledger.forget(A);
    expect(w.published).toHaveLength(before);
  });

  it("a terminal whose PTY ended starts from nothing on a new one", () => {
    const w = world();
    w.ledger.arrive(A, done);
    w.ledger.forget(A);
    w.setClock(900);
    w.ledger.arrive(A, bell);
    expect(w.ledger.records()).toEqual([
      { id: A, at: 900, notification: bell },
    ]);
  });
});

/** The real arrival gate and the real "PTY ended" signal, over the real
 *  registry: what the feed wires together, minus kaval. */
describe("program notifications against the terminal registry", () => {
  const snapshot = (
    agent: TerminalSnapshot["agent"] = null,
  ): TerminalSnapshot => ({
    cwd: "/w",
    git: { kind: "none" },
    pr: { kind: "absent" },
    agent,
    foreground: null,
    ports: { status: "unknown" },
    program: null,
  });
  const active = (agent: TerminalSnapshot["agent"] = null) =>
    registerTerminal(A, {
      info: { id: A, pid: 1 },
      meta: {
        state: "active",
        location: LOCAL_LOCATION,
        lastActivityAt: 1,
        promptedAt: null,
      },
      snapshot: snapshot(agent),
      // A fresh object per call: a new PTY is a new handle.
      handle: {} as ActiveTerminalProcess["handle"],
    });
  const sleeping = () =>
    registerTerminal(A, {
      info: { id: A, pid: 1 },
      meta: {
        state: "sleeping",
        location: LOCAL_LOCATION,
        lastActivityAt: 1,
        promptedAt: null,
        sleptAt: 1,
      },
      snapshot: snapshot(),
    });
  const anAgent = {
    kind: "claude-code",
    state: "waiting",
  } as unknown as TerminalSnapshot["agent"];

  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    for (const [id] of [...terminalEntries()]) unregisterTerminal(id);
  });

  /** A ledger behind the real gate, forgetting on the real signal. */
  function wired() {
    const ledger = createProgramNotificationLedger({
      admits: liveWithoutAgent,
      publish: () => {},
      now: () => 1_000,
    });
    stop = onActiveTerminalLeft((id) => ledger.forget(id));
    return ledger;
  }

  it("the gate admits a live terminal with no agent", () => {
    active();
    expect(liveWithoutAgent(A)).toBe(true);
  });

  it("the gate refuses a live terminal running an agent", () => {
    active(anAgent);
    expect(liveWithoutAgent(A)).toBe(false);
  });

  it("the gate refuses a sleeping terminal and an unknown one", () => {
    expect(liveWithoutAgent(A)).toBe(false);
    sleeping();
    expect(liveWithoutAgent(A)).toBe(false);
  });

  it("a record goes when its terminal is removed", () => {
    const ledger = wired();
    active();
    ledger.arrive(A, bell);
    unregisterTerminal(A);
    expect(ledger.records()).toEqual([]);
  });

  it("a record goes when its terminal sleeps, and a woken one starts empty", () => {
    const ledger = wired();
    active();
    ledger.arrive(A, done);
    sleeping();
    expect(ledger.records()).toEqual([]);
    // Woken: a new PTY under the same id. Nothing old comes back.
    active();
    expect(ledger.records()).toEqual([]);
    ledger.arrive(A, bell);
    expect(ledger.records()).toEqual([
      { id: A, at: 1_000, notification: bell },
    ]);
  });

  it("a record stays while the same PTY's entry is re-registered", () => {
    const ledger = wired();
    active();
    ledger.arrive(A, bell);
    const [, entry] = [...terminalEntries()][0] ?? [];
    if (entry) registerTerminal(A, entry);
    expect(ledger.records().map((r) => r.id)).toEqual([A]);
  });
});

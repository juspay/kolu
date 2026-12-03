import type {
  PadiProgramNotification,
  ProgramNotification,
} from "@kolu/padi-client/surface";
import type { TerminalId } from "@kolu/terminal-vocab/schema";
import { describe, expect, it } from "vitest";
import { createProgramNotificationLedger } from "./programNotifications.ts";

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

  it("a fresh inventory snapshot drops the records of PTYs no longer alive", () => {
    const w = world();
    w.ledger.arrive(A, bell);
    w.ledger.arrive(B, bell);
    w.ledger.retainOnly(new Set([B]));
    expect(w.ledger.records().map((r) => r.id)).toEqual([B]);
    const before = w.published.length;
    w.ledger.retainOnly(new Set([A, B]));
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

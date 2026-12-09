/**
 * Pins the DERIVED-count invariant on `PadiUrgency`: the wire type carries only
 * `awaitingIds`, never a parallel `awaiting` count that could disagree with it
 * (see `PadiUrgencySchema` in `./surface.ts`). `recomputeUrgency` folds the
 * composed `terminals` collection — the value the derived `urgency` cell reads
 * via `$.terminals()` — into ids only; every reader derives the count as
 * `.length` at its own read site (`HostSelectorStrip.tsx`'s `awaiting()`).
 *
 * EF2: `finishedIds` is gated on `isEpisodeFinished` — sticky-aware quiet for
 * waiting agents. Tests below pass an explicit predicate so the pure fold is
 * pinned without the tracker.
 */

import {
  composeTerminalMetadata,
  LOCAL_LOCATION,
  type PadiTerminal,
  urgencyEqual,
} from "@kolu/padi-client/surface";
import type {
  AgentInfo,
  TerminalId,
  TerminalProgram,
  TerminalSnapshot,
} from "@kolu/terminal-vocab/schema";
import { describe, expect, it } from "vitest";
import { recomputeUrgency } from "./urgency.ts";

function makeAgent(state: AgentInfo["state"]): AgentInfo {
  return {
    kind: "claude-code",
    state,
    sessionId: "s1",
    model: null,
    summary: null,
    taskProgress: null,
    workflow: null,
    contextTokens: null,
    startedAt: null,
  };
}

/** A composed ACTIVE `PadiTerminal` — the exact collection value the derived
 *  `urgency` cell folds over (what `servePadi`'s `terminals.readAll` serves), so
 *  the test exercises the same discriminant the fold narrows on. */
function activeTerminal(agent: AgentInfo | null): PadiTerminal {
  const snapshot: TerminalSnapshot = {
    cwd: "/tmp",
    git: { kind: "none" },
    pr: { kind: "pending" },
    agent,
    foreground: null,
    ports: { status: "unknown" },
    program: null,
  };
  return composeTerminalMetadata(
    {
      state: "active",
      location: LOCAL_LOCATION,
      lastActivityAt: 0,
      promptedAt: null,
    },
    snapshot,
  );
}

function terminalsMap(
  entries: Array<[string, AgentInfo | null]>,
): ReadonlyMap<TerminalId, PadiTerminal> {
  return new Map(
    entries.map(([id, agent]) => [id as TerminalId, activeTerminal(agent)]),
  );
}

/** A composed SLEEPING `PadiTerminal` — a DIFFERENT arm of the union than active.
 *  Its agent identity survives the release, so `.agent` is present, but the fold
 *  must exclude it because it narrows on `state === "active"`. This is the twin of
 *  the old registry gate on `entry.meta.state`, now expressed as the composed
 *  discriminant. */
function sleepingTerminal(agent: AgentInfo | null): PadiTerminal {
  const snapshot: TerminalSnapshot = {
    cwd: "/tmp",
    git: { kind: "none" },
    pr: { kind: "pending" },
    agent,
    foreground: null,
    ports: { status: "unknown" },
    program: null,
  };
  return composeTerminalMetadata(
    {
      state: "sleeping",
      location: LOCAL_LOCATION,
      lastActivityAt: 0,
      promptedAt: null,
      sleptAt: 0,
    },
    snapshot,
  );
}

const ID_A = "urg-a";
const ID_B = "urg-b";

/** Episode finished — every id has crossed quiet (or is sticky). */
const finished = (): boolean => true;
/** Still in the first-finish quiet window — not episode-finished yet. */
const stillDebouncing = (): boolean => false;

describe("recomputeUrgency", () => {
  it("carries id lists only (no separate count field) for both attention buckets", () => {
    const urgency = recomputeUrgency(
      terminalsMap([
        [ID_A, makeAgent("awaiting_user")],
        [ID_B, makeAgent("thinking")],
      ]),
      finished,
    );

    expect(urgency).toEqual({
      awaitingIds: [ID_A],
      finishedIds: [],
      workingIds: [ID_B],
      lingerIds: [],
      settled: true,
      programs: [],
    });
    // Each count is derived at the read site (`.length`), never carried on the value.
    expect(Object.keys(urgency).sort()).toEqual([
      "awaitingIds",
      "finishedIds",
      "lingerIds",
      "programs",
      "settled",
      "workingIds",
    ]);
  });

  it("folds episode-finished (`waiting`) agents into finishedIds, separate from awaiting", () => {
    const urgency = recomputeUrgency(
      terminalsMap([
        [ID_A, makeAgent("awaiting_user")],
        [ID_B, makeAgent("waiting")],
        ["urg-c", makeAgent("thinking")],
      ]),
      finished,
    );
    // `awaiting_user` → asking (ungated); episode-finished `waiting` → finished;
    // `thinking` → working.
    expect(urgency).toEqual({
      awaitingIds: [ID_A],
      finishedIds: [ID_B],
      workingIds: ["urg-c"],
      lingerIds: [],
      settled: true,
      programs: [],
    });
  });

  it("holds a still-debouncing waiting agent OUT of finishedIds (first-finish quiet)", () => {
    const urgency = recomputeUrgency(
      terminalsMap([
        [ID_A, makeAgent("awaiting_user")],
        [ID_B, makeAgent("waiting")],
      ]),
      stillDebouncing,
    );
    // Asking still ungated; waiting gated by isEpisodeFinished — and the gated
    // agent is not dropped on the floor, it is LINGERING (still settling), which
    // is what keeps the host tab's activity count agreeing with its still-moving
    // pip.
    expect(urgency).toEqual({
      awaitingIds: [ID_A],
      finishedIds: [],
      workingIds: [],
      lingerIds: [ID_B],
      settled: true,
      programs: [],
    });
  });

  it("gates finish per-id: only episode-finished waiting ids land in finishedIds", () => {
    const done = new Set<string>([ID_A]);
    const urgency = recomputeUrgency(
      terminalsMap([
        [ID_A, makeAgent("waiting")],
        [ID_B, makeAgent("waiting")],
      ]),
      (id) => done.has(id),
    );
    expect(urgency).toEqual({
      awaitingIds: [],
      finishedIds: [ID_A],
      workingIds: [],
      // The un-finished twin partitions into linger, never into both lists.
      lingerIds: [ID_B],
      settled: true,
      programs: [],
    });
  });

  it("folds ids in the map's insertion order, and an agentless entry contributes 0", () => {
    const urgency = recomputeUrgency(
      terminalsMap([
        [ID_B, makeAgent("awaiting_user")],
        ["urg-c", null],
        [ID_A, makeAgent("awaiting_user")],
      ]),
      finished,
    );
    expect(urgency).toEqual({
      awaitingIds: [ID_B, ID_A],
      finishedIds: [],
      workingIds: [],
      lingerIds: [],
      settled: true,
      programs: [],
    });
  });

  it("is empty for a map with no agent-bearing terminals", () => {
    expect(
      recomputeUrgency(terminalsMap([[ID_A, null]]), stillDebouncing),
    ).toEqual({
      awaitingIds: [],
      finishedIds: [],
      workingIds: [],
      lingerIds: [],
      settled: true,
      programs: [],
    });
  });

  it("EXCLUDES a SLEEPING terminal even when its agent reads as awaiting_user", () => {
    // The migrated fold gates on the COMPOSED record's `state === "active"`
    // discriminant (previously the raw registry's `entry.meta.state`). A sleeping
    // terminal is a different arm of the union — its agent identity survives, so it
    // could read `awaiting_user`, but it must NOT count toward urgency. This pins
    // the behavioral-parity claim in `urgency.ts` (a terminal slept mid-await is not
    // urgent) as an executable invariant, not just prose.
    const map = new Map<TerminalId, PadiTerminal>([
      [ID_A as TerminalId, sleepingTerminal(makeAgent("awaiting_user"))],
      [ID_B as TerminalId, activeTerminal(makeAgent("awaiting_user"))],
    ]);
    // Only the ACTIVE awaiting terminal counts; the sleeping one is excluded.
    expect(recomputeUrgency(map, finished)).toEqual({
      awaitingIds: [ID_B],
      finishedIds: [],
      workingIds: [],
      lingerIds: [],
      settled: true,
      programs: [],
    });
  });
});

describe("urgencyEqual", () => {
  it("is true for two readings with the same ids in the same order", () => {
    expect(
      urgencyEqual(
        {
          awaitingIds: ["a", "b"],
          finishedIds: ["c"],
          workingIds: ["d"],
          lingerIds: ["e"],
          settled: true,
          programs: [],
        },
        {
          awaitingIds: ["a", "b"],
          finishedIds: ["c"],
          workingIds: ["d"],
          lingerIds: ["e"],
          settled: true,
          programs: [],
        },
      ),
    ).toBe(true);
  });

  it("is false when the awaiting set differs", () => {
    expect(
      urgencyEqual(
        {
          awaitingIds: ["a"],
          finishedIds: [],
          workingIds: [],
          lingerIds: [],
          settled: true,
          programs: [],
        },
        {
          awaitingIds: ["a", "b"],
          finishedIds: [],
          workingIds: [],
          lingerIds: [],
          settled: true,
          programs: [],
        },
      ),
    ).toBe(false);
  });

  it("is false when ONLY the finished set differs — a finish must still publish", () => {
    expect(
      urgencyEqual(
        {
          awaitingIds: ["a"],
          finishedIds: [],
          workingIds: [],
          lingerIds: [],
          settled: true,
          programs: [],
        },
        {
          awaitingIds: ["a"],
          finishedIds: ["b"],
          workingIds: [],
          lingerIds: [],
          settled: true,
          programs: [],
        },
      ),
    ).toBe(false);
  });

  it("is false when ONLY the linger set differs — the activity count must move", () => {
    // working → linger is the same terminal moving lists: the host tab's
    // activity count stays at 1, but the frame must still publish or a later
    // linger → finished (which DOES change the count) has no baseline to
    // diff against.
    expect(
      urgencyEqual(
        {
          awaitingIds: [],
          finishedIds: [],
          workingIds: ["a"],
          lingerIds: [],
          settled: true,
          programs: [],
        },
        {
          awaitingIds: [],
          finishedIds: [],
          workingIds: [],
          lingerIds: ["a"],
          settled: true,
          programs: [],
        },
      ),
    ).toBe(false);
  });
});

describe("a program that is not an agent", () => {
  const program = (state: TerminalProgram["state"]): TerminalProgram => ({
    state,
    kind: state === "blocked" ? "question" : null,
    name: "deploy",
    msg: "Apply 3 to add?",
    progress: null,
  });
  /** An active terminal carrying `agent` and `program` side by side — a
   *  record padi never publishes (the fold takes the program out when an
   *  agent is detected), built here to show the partition ignores it. */
  const withProgram = (
    agent: AgentInfo | null,
    p: TerminalProgram | null,
  ): PadiTerminal => {
    const base = activeTerminal(agent);
    return { ...base, program: p } as PadiTerminal;
  };
  const urgencyOf = (terminal: PadiTerminal) =>
    recomputeUrgency(new Map([[ID_A as TerminalId, terminal]]), finished);
  const lists = (terminal: PadiTerminal) => {
    const u = urgencyOf(terminal);
    return {
      awaiting: u.awaitingIds,
      working: u.workingIds,
      finished: u.finishedIds,
      linger: u.lingerIds,
    };
  };
  const none = { awaiting: [], working: [], finished: [], linger: [] };

  it("lands by its state: blocked and failed need you, working works, done is finished, idle nowhere", () => {
    expect(lists(withProgram(null, program("blocked")))).toEqual({
      ...none,
      awaiting: [ID_A],
    });
    expect(lists(withProgram(null, program("error")))).toEqual({
      ...none,
      awaiting: [ID_A],
    });
    expect(lists(withProgram(null, program("working")))).toEqual({
      ...none,
      working: [ID_A],
    });
    expect(lists(withProgram(null, program("done")))).toEqual({
      ...none,
      finished: [ID_A],
    });
    expect(lists(withProgram(null, program("idle")))).toEqual(none);
  });

  it("beside an agent, lands where the agent alone does", () => {
    for (const state of ["thinking", "waiting", "awaiting_user"] as const)
      for (const p of ["blocked", "error"] as const)
        expect(
          urgencyOf(withProgram(makeAgent(state), program(p))),
          `${state}/${p}`,
        ).toEqual(urgencyOf(withProgram(makeAgent(state), null)));
  });

  it("in a sleeping terminal, lands nowhere", () => {
    const asleep = {
      ...sleepingTerminal(null),
      program: program("blocked"),
    } as PadiTerminal;
    expect(lists(asleep)).toEqual(none);
  });

  it("keeps the lists disjoint across a fleet of programs and agents", () => {
    const fleet = new Map<TerminalId, PadiTerminal>(
      [
        withProgram(null, program("blocked")),
        withProgram(null, program("error")),
        withProgram(null, program("working")),
        withProgram(null, program("done")),
        withProgram(null, program("idle")),
        withProgram(makeAgent("awaiting_user"), program("done")),
        withProgram(makeAgent("thinking"), program("blocked")),
        withProgram(makeAgent("waiting"), null),
      ].map((t, i) => [`p-${i}` as TerminalId, t]),
    );
    const u = recomputeUrgency(fleet, finished);
    const all = [
      ...u.awaitingIds,
      ...u.workingIds,
      ...u.finishedIds,
      ...u.lingerIds,
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(u.awaitingIds).toEqual(["p-0", "p-1", "p-5"]);
    expect(u.workingIds).toEqual(["p-2", "p-6"]);
    expect(u.finishedIds).toEqual(["p-3", "p-7"]);
  });

  it("says which listed terminals are a program's, with exactly the state each reported — never an agent's, never a sleeping one", () => {
    const fleet = new Map<TerminalId, PadiTerminal>([
      ["p-blocked" as TerminalId, withProgram(null, program("blocked"))],
      ["p-error" as TerminalId, withProgram(null, program("error"))],
      ["p-working" as TerminalId, withProgram(null, program("working"))],
      ["p-done" as TerminalId, withProgram(null, program("done"))],
      // In no list, so in no program entry either.
      ["p-idle" as TerminalId, withProgram(null, program("idle"))],
      // An agent decides these, whatever the record carries beside it.
      [
        "a-asking" as TerminalId,
        withProgram(makeAgent("awaiting_user"), program("error")),
      ],
      [
        "a-working" as TerminalId,
        withProgram(makeAgent("thinking"), program("blocked")),
      ],
      [
        "asleep" as TerminalId,
        {
          ...sleepingTerminal(null),
          program: program("blocked"),
        } as PadiTerminal,
      ],
    ]);
    expect(recomputeUrgency(fleet, finished).programs).toEqual([
      { id: "p-blocked", state: "blocked" },
      { id: "p-error", state: "error" },
      { id: "p-working", state: "working" },
      { id: "p-done", state: "done" },
    ]);
  });
});

/**
 * WHAT A HOST'S FRAMES MEAN — the whole of the watch that is a function, with
 * no stream anywhere in it.
 *
 * Two halves: the rules that read padi's records directly (what a terminal is
 * CALLED, where it is working and what PR it carries), and the reading itself:
 * what padi's urgency lists, its roster and those records say each member
 * terminal is DOING.
 *
 * The records are REAL ones — composed through padi's own
 * `composeTerminalMetadata`, the join that produces every record this watch
 * ever reads. A hand-built object cast to the record type would make this file
 * prove something about a shape it invented.
 */

import {
  type PadiTerminal,
  PadiTerminalSchema,
  type PadiUrgency,
} from "@kolu/padi-client/surface";
import {
  composeTerminalMetadata,
  LOCAL_LOCATION,
} from "@kolu/padi-client/vocab";
import { type AgentPresence, agentPresence } from "kolu-agents/vocab";
import type { TerminalProgram } from "@kolu/terminal-vocab/schema";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  type HostView,
  type PrRead,
  prReading,
  readingsOf,
  recordName,
} from "./readings.ts";
import { wakeEventOf } from "./wakes.ts";
import { wakeText } from "./wakeText.ts";

const HOST = "local";
const PLANNER = "11111111-1111-4111-8111-111111111111";
const SPLIT = "22222222-2222-4222-8222-222222222222";
/** The start stamp of the host's kaval, as the leg reads it. */
const KAVAL = 1_700_000_000_000;

interface Over {
  parentId?: string;
  intent?: string;
  asleep?: boolean;
  /** kolu typed this agent's resume command: the record holds an `exact`
   *  restore target. */
  resumeTarget?: boolean;
  agent?: boolean;
  shellInFront?: boolean;
  /** padi's PRESENCE for an agent that is in the foreground with no session
   *  yet — the record a terminal has between the agent program appearing and
   *  its transcript landing. Mutually exclusive with `agent`, which is an
   *  agent that HAS a session. */
  presence?: AgentPresence["state"];
  /** Where git says the terminal is: the top folder of its worktree, and the
   *  directory the reading was asked about. */
  inRepo?: { top: string; at: string };
  /** A program that is not an agent, reporting its status (OSC 7501). */
  program?: TerminalProgram;
}

/** One record, the way padi composes one: the authored half (where it is, what
 *  it is called, the parent it hangs off) joined with an observation. */
const record = (over: Over): PadiTerminal =>
  composeTerminalMetadata(
    {
      location: LOCAL_LOCATION,
      lastActivityAt: 0,
      promptedAt: null,
      ...(over.parentId === undefined ? {} : { parentId: over.parentId }),
      ...(over.intent === undefined ? {} : { intent: over.intent }),
      ...(over.resumeTarget === true
        ? {
            restoreTarget: {
              kind: "exact" as const,
              agent: {
                kind: "claude-code",
                sessionId: "ses-A",
                resumeRef: "ses-A",
              },
              argv: [],
            },
          }
        : {}),
      ...(over.asleep === true
        ? ({ state: "sleeping", sleptAt: 1 } as const)
        : ({ state: "active" } as const)),
    },
    {
      cwd: over.inRepo?.at ?? "/tmp",
      git:
        over.inRepo === undefined
          ? { kind: "none" }
          : {
              kind: "repo",
              info: {
                repoRoot: over.inRepo.top,
                repoName: "tidepool",
                worktreePath: over.inRepo.at,
                branch: "feat/csv-export",
                isWorktree: true,
                mainRepoRoot: "/srv/code/tidepool",
                remoteUrl: null,
                isBare: false,
              },
            },
      pr: { kind: "pending" },
      // The PRESENCE arm is built by the registry's own constructor, so a
      // field added to that shape reaches this fixture rather than letting it
      // compose a record padi could never publish.
      agent:
        over.presence !== undefined
          ? agentPresence("claude-code", over.presence, null)
          : over.agent === true
            ? {
                kind: "claude-code",
                state: "thinking",
                sessionId: "ses-A",
                model: null,
                summary: null,
                taskProgress: null,
                workflow: null,
                contextTokens: null,
                startedAt: null,
              }
            : null,
      foreground:
        over.shellInFront === undefined
          ? null
          : { name: "bash", title: null, shell: over.shellInFront },
      ports: { status: "unknown" },
      program: over.program ?? null,
    },
  );

const records = (
  entries: Record<string, Over>,
): ReadonlyMap<string, PadiTerminal> =>
  new Map(Object.entries(entries).map(([id, over]) => [id, record(over)]));

/** A PARKED record — the arm padi publishes for a terminal a terminal-host
 *  restart killed, which `composeTerminalMetadata` never produces: decoded
 *  through padi's own wire schema, so it is a record padi could publish. */
const parked: PadiTerminal = Schema.decodeUnknownSync(PadiTerminalSchema)({
  cwd: "/tmp",
  git: { kind: "none" },
  pr: { kind: "absent" },
  location: LOCAL_LOCATION,
  lastActivityAt: null,
  promptedAt: null,
  state: "parked",
  parkedAt: 1,
});

const QUIET: PadiUrgency = {
  awaitingIds: [],
  finishedIds: [],
  workingIds: [],
  lingerIds: [],
  settled: true,
  programs: [],
};

/** One READY host's last word, as a leg accumulates it: the watched ids, padi's
 *  fold, the roster (every watched id, unless the case says otherwise) and the
 *  records read on the leg. Ready because padi said its roster is a census —
 *  the arm the two cases below prove is the only one a level comes from. */
const reading = (over: {
  watched: readonly string[];
  urgency?: Partial<PadiUrgency>;
  roster?: readonly string[];
  records?: Record<string, Over>;
}): HostView => ({
  kind: "ready",
  host: HOST,
  hostName: "this machine",
  watched: over.watched,
  urgency: { ...QUIET, ...over.urgency },
  roster: new Set(over.roster ?? over.watched),
  records: records(over.records ?? {}),
  kaval: KAVAL,
});

describe("what a terminal is called", () => {
  it("is the name a person gave it", () => {
    expect(recordName(record({ intent: "plan the cutover" }))).toBe(
      "plan the cutover",
    );
  });

  it("is EMPTY when nothing is known, rather than invented", () => {
    // The conversation keeps whatever its entry already remembered; a reading
    // that made something up would overwrite it.
    expect(recordName(record({}))).toBe("");
    expect(recordName(undefined)).toBe("");
  });
});

describe("a member terminal whose program, not an agent, reports", () => {
  const program = (state: TerminalProgram["state"]): TerminalProgram => ({
    state,
    kind: null,
    name: "deploy",
    msg: null,
    progress: null,
  });

  /** What the Conductor is told about one reading, at its own level. */
  const told = (
    seen: ReturnType<typeof readingsOf>[number],
    agent: string | null,
  ): string => {
    if (seen.level !== "asking" && seen.level !== "stopped")
      throw new Error(`no wake at ${seen.level}`);
    return wakeText(
      [wakeEventOf({ name: "ship it", agent }, seen, seen.level, "at")],
      () => null,
    );
  };

  it("reads as asking when padi's lists say a program put it there, with no agent named", () => {
    const seen = readingsOf(
      reading({
        watched: [SPLIT],
        urgency: {
          awaitingIds: [SPLIT],
          programs: [{ id: SPLIT, state: "error" }],
        },
        records: { [SPLIT]: { program: program("error") } },
      }),
    );
    expect(seen.map((one) => [one.level, one.agent, one.program])).toEqual([
      ["asking", null, { name: "deploy", state: "error" }],
    ]);
  });

  it("reads as stopped from the finished list, and working from the working list — naming only the program that rings", () => {
    expect(
      readingsOf(
        reading({
          watched: [SPLIT, PLANNER],
          urgency: {
            finishedIds: [SPLIT],
            workingIds: [PLANNER],
            programs: [
              { id: SPLIT, state: "done" },
              { id: PLANNER, state: "working" },
            ],
          },
          records: {
            [SPLIT]: { program: program("done") },
            [PLANNER]: { program: program("working") },
          },
        }),
      ).map((one) => [one.level, one.program]),
    ).toEqual([
      ["stopped", { name: "deploy", state: "done" }],
      ["working", null],
    ]);
  });

  it("takes the program's state from the lists when the record has not caught up, and says a program reported", () => {
    // The server merges the lists and the records as separate streams: here
    // the lists already say a program is blocked, and the record carries no
    // program yet. An agent ran in this terminal earlier, so the member
    // still remembers one — and the wake must not fall back to it.
    const [seen] = readingsOf(
      reading({
        watched: [SPLIT],
        urgency: {
          awaitingIds: [SPLIT],
          programs: [{ id: SPLIT, state: "blocked" }],
        },
        records: { [SPLIT]: {} },
      }),
    );
    expect([seen?.level, seen?.program]).toEqual([
      "asking",
      { name: null, state: "blocked" },
    ]);
    if (seen === undefined) throw new Error("no reading");
    const text = told(seen, "claude-code");
    expect(text).toContain(
      "no agent in it, a program reporting its status: the program reports it is BLOCKED",
    );
    expect(text).not.toContain("running claude-code");
    expect(text).not.toContain("ASKING someone");
  });

  it("names no program on an agent's reading — the lists name no program for it — and its wake reads exactly as before", () => {
    // An agent's terminal in the asking list, with no `programs` entry,
    // whatever record sits beside it.
    const [seen] = readingsOf(
      reading({
        watched: [SPLIT],
        urgency: { awaitingIds: [SPLIT] },
        records: { [SPLIT]: { agent: true, program: program("blocked") } },
      }),
    );
    expect([seen?.level, seen?.agent, seen?.program]).toEqual([
      "asking",
      "claude-code",
      null,
    ]);
    if (seen === undefined) throw new Error("no reading");
    expect(told(seen, "claude-code")).toContain(
      `- ${seen.ref} — no longer a member of any work in progress, “ship it” on this machine, running claude-code: its agent is ASKING someone — it is waiting on an answer (seen at).`,
    );
  });
});

describe("what a host's frames say about each watched terminal", () => {
  it("carries the host's kaval stamp onto every reading", () => {
    const seen = readingsOf(
      reading({
        watched: [SPLIT, PLANNER],
        roster: [PLANNER],
        records: { [PLANNER]: { shellInFront: true } },
      }),
    );
    expect(seen.map((one) => [one.level, one.kaval])).toEqual([
      ["gone", KAVAL],
      ["shell", KAVAL],
    ]);
  });

  it("is GONE when the host's roster no longer has it", () => {
    const seen = readingsOf(reading({ watched: [SPLIT], roster: [] }));
    expect(seen.map((one) => one.level)).toEqual(["gone"]);
    expect(seen[0]?.ref).toBe(`${HOST}/${SPLIT}`);
    expect(seen[0]?.hostName).toBe("this machine");
  });

  it("says NOTHING about a host whose roster has not been established", () => {
    // #2376, as a type rather than a rule: a padi that has not finished
    // adopting has no roster on its arm, so there is no empty list to read an
    // absence off. Every member of every work on that host used to be recorded
    // `gone` on the one information-free frame a fresh padi serves.
    expect(
      readingsOf({
        kind: "settling",
        host: HOST,
        hostName: "this machine",
        watched: [SPLIT, PLANNER],
      }),
    ).toEqual([]);
  });

  it("says NOTHING about a host that is not answering", () => {
    expect(
      readingsOf({
        kind: "unreachable",
        host: HOST,
        hostName: "this machine",
        watched: [SPLIT, PLANNER],
      }),
    ).toEqual([]);
  });

  it("is ASLEEP for a terminal padi still lists with its PTY released", () => {
    // The one reading that never rings on its own: a slept terminal has no
    // agent in it, so it is in none of the four lists — and "no agent" must
    // not read as a shell that just finished something.
    expect(
      readingsOf(
        reading({
          watched: [SPLIT],
          records: { [SPLIT]: { asleep: true } },
        }),
      ).map((one) => one.level),
    ).toEqual(["asleep"]);
  });

  it("is CUT OFF for a terminal padi parked, and asleep for one it slept", () => {
    // The record's own arm says which: a parked terminal was taken by a
    // terminal-host restart, a sleeping one by a person.
    const seen = readingsOf({
      kind: "ready",
      host: HOST,
      hostName: "this machine",
      watched: [SPLIT, PLANNER],
      urgency: QUIET,
      roster: new Set([SPLIT, PLANNER]),
      kaval: KAVAL,
      records: new Map([
        [SPLIT, parked],
        [PLANNER, record({ asleep: true })],
      ]),
    });
    expect(seen.map((one) => one.level)).toEqual(["cut-off", "asleep"]);
  });

  it("is RESUMING for a live terminal with no agent yet and an exact restore target, else a SHELL", () => {
    const seen = readingsOf(
      reading({
        watched: [SPLIT, PLANNER],
        records: {
          [SPLIT]: { shellInFront: true, resumeTarget: true },
          [PLANNER]: { shellInFront: true },
        },
      }),
    );
    expect(seen.map((one) => one.level)).toEqual(["resuming", "shell"]);
    // The prompt is reported either way; what it means is the members' rule.
    expect(seen[0]?.foregroundShell).toBe(true);
  });

  it("takes ASKING and STOPPED straight off padi's own two lists", () => {
    expect(
      readingsOf(
        reading({
          watched: [SPLIT, PLANNER],
          urgency: { awaitingIds: [SPLIT], finishedIds: [PLANNER] },
          records: { [SPLIT]: {}, [PLANNER]: {} },
        }),
      ).map((one) => one.level),
    ).toEqual(["asking", "stopped"]);
  });

  it("counts a LINGERING agent as still working", () => {
    // padi splits a waiting agent into "lingering" and "finished" on its own
    // quiet rule, and only the second half is the end of a turn.
    expect(
      readingsOf(
        reading({
          watched: [SPLIT, PLANNER],
          urgency: { workingIds: [SPLIT], lingerIds: [PLANNER] },
          records: { [SPLIT]: {}, [PLANNER]: {} },
        }),
      ).map((one) => one.level),
    ).toEqual(["working", "working"]);
  });

  it("is a SHELL when no agent is in it, and REPORTS what is in front of it", () => {
    const seen = readingsOf(
      reading({
        watched: [SPLIT],
        records: { [SPLIT]: { shellInFront: true } },
      }),
    );
    expect(seen.map((one) => one.level)).toEqual(["shell"]);
    // Reported, never concluded from: whether this is the end of a command
    // kolu typed is two readings of it, and that rule lives in `watching.ts`.
    expect(seen[0]?.foregroundShell).toBe(true);
  });

  it("reads an agent that is COMING UP and one that is FRESH off the record", () => {
    // Neither is in any of padi's four lists — there is no transcript yet to
    // put them there — and before presence the watch said nothing at all about
    // this terminal, which is exactly the moment the Conductor is waiting for.
    const seen = readingsOf(
      reading({
        watched: [SPLIT, PLANNER],
        records: {
          [SPLIT]: { presence: "starting" },
          [PLANNER]: { presence: "fresh" },
        },
      }),
    );
    expect(seen.map((one) => one.level)).toEqual(["starting", "fresh"]);
    // The agent is NAMED on both, which is what makes the entry's agent stick
    // from the moment the program appears.
    expect(seen.map((one) => one.agent)).toEqual([
      "claude-code",
      "claude-code",
    ]);
  });

  it("says NOTHING about a terminal in no list whose record has not arrived", () => {
    // Either there is no agent in it or there is one in a state padi puts in
    // no list, and the frames so far cannot tell those apart. The next one
    // says more; a silence is the answer that never misleads.
    expect(readingsOf(reading({ watched: [SPLIT] }))).toEqual([]);
  });

  it("says NOTHING about an agent in no list whose state is not a presence", () => {
    // It has a session, so it is past the two presence states, and padi puts
    // it in none of the four lists: there is nothing honest to say about it,
    // and that is unchanged by presence existing.
    expect(
      readingsOf(
        reading({ watched: [SPLIT], records: { [SPLIT]: { agent: true } } }),
      ),
    ).toEqual([]);
  });

  it("carries the name, the agent and where it is working onto every reading", () => {
    const seen = readingsOf(
      reading({
        watched: [SPLIT],
        urgency: { awaitingIds: [SPLIT] },
        records: {
          [PLANNER]: { intent: "plan the cutover" },
          [SPLIT]: {
            parentId: PLANNER,
            intent: "write the migration",
            agent: true,
          },
        },
      }),
    );
    expect(seen).toEqual([
      {
        ref: `${HOST}/${SPLIT}`,
        host: HOST,
        terminalId: SPLIT,
        hostName: "this machine",
        name: "write the migration",
        agent: "claude-code",
        program: null,
        // No git fact on this record: it is said as `null` rather than
        // invented, so the timeline records nothing about where it works. The
        // PULL REQUEST is not on a reading at all — it belongs to the work's
        // branch, and the watch reads it once for the work.
        git: null,
        foregroundShell: null,
        kaval: KAVAL,
        level: "asking",
      },
    ]);
  });

  it("says where it works as the top folder of its worktree, read from a subfolder", () => {
    const [seen] = readingsOf(
      reading({
        watched: [PLANNER],
        urgency: { awaitingIds: [PLANNER] },
        records: {
          [PLANNER]: {
            agent: true,
            inRepo: {
              top: "/srv/worktrees/csv-export",
              at: "/srv/worktrees/csv-export/packages/reports",
            },
          },
        },
      }),
    );
    expect(seen?.git).toEqual({ worktree: "/srv/worktrees/csv-export" });
  });
});

describe("what a pull request reading says about checks and merging", () => {
  /** One resolved PR, as padi's `pullRequest` stream carries it. */
  const resolved = (
    checks: "pending" | "pass" | "fail" | null,
    mergeStateStatus:
      | "BEHIND"
      | "BLOCKED"
      | "CLEAN"
      | "DIRTY"
      | "DRAFT"
      | "HAS_HOOKS"
      | "UNKNOWN"
      | "UNSTABLE"
      | null,
    reviewDecision:
      | "APPROVED"
      | "CHANGES_REQUESTED"
      | "REVIEW_REQUIRED"
      | null = null,
    isDraft = false,
  ) => {
    const read = prReading({
      kind: "ok",
      value: {
        number: 2388,
        title: "Mermaid diagrams",
        url: "https://github.com/juspay/kolu/pull/2388",
        state: "open",
        checks,
        checkRuns: [],
        reviewDecision,
        mergeStateStatus,
        headSha: "4c3f17ea2",
        isDraft,
        closedAt: null,
      },
    });
    if (read.kind !== "pr") throw new Error(`no PR: ${read.kind}`);
    return read.pr;
  };
  /** The merge answer of a PR that is not a draft. */
  const mergeOfReady = (...args: Parameters<typeof resolved>) => {
    const readiness = resolved(...args).readiness;
    if (readiness.kind !== "ready") throw new Error("a draft");
    return readiness.merge;
  };

  it("keeps the checks as the rollup says them, whatever the merge state", () => {
    // THE CASE THAT WOKE THE HUMAN TOO EARLY: the checks that had reported
    // passed, twenty-three required ones had not started. The checks say
    // passed — nothing is running — and the merge state says blocked.
    expect(resolved("pass", "BLOCKED").checks).toEqual({
      kind: "rollup",
      rollup: "pass",
    });
    expect(resolved(null, "CLEAN").checks).toEqual({ kind: "unreported" });
    expect(resolved("fail", "CLEAN").checks).toEqual({
      kind: "rollup",
      rollup: "fail",
    });
  });

  it("says the PR can merge only when GitHub says so", () => {
    for (const state of ["CLEAN", "HAS_HOOKS", "UNSTABLE"] as const)
      expect(mergeOfReady("pass", state)).toEqual({ kind: "can" });
    expect(mergeOfReady("pass", "BLOCKED")).toEqual({
      kind: "cannot",
      why: "blocked",
    });
    expect(mergeOfReady("pass", "BLOCKED", "APPROVED")).toEqual({
      kind: "cannot",
      why: "blocked",
    });
    expect(mergeOfReady("pass", "BEHIND")).toEqual({
      kind: "cannot",
      why: "behind",
    });
    expect(mergeOfReady("pass", "DIRTY")).toEqual({
      kind: "cannot",
      why: "conflicts",
    });
    expect(mergeOfReady("pass", "DRAFT")).toEqual({
      kind: "cannot",
      why: "draft",
    });
  });

  it("reads a draft as a draft, whatever GitHub's merge state says", () => {
    // GitHub works a draft's merge state out as if it were ready: a draft
    // with green checks says CLEAN. A draft carries no merge answer at all.
    for (const state of [
      "CLEAN",
      "HAS_HOOKS",
      "UNSTABLE",
      "BLOCKED",
      "DIRTY",
      "UNKNOWN",
    ] as const)
      expect(resolved("pass", state, null, true).readiness).toEqual({
        kind: "draft",
      });
    expect(resolved("pass", "CLEAN", null, false).readiness).toEqual({
      kind: "ready",
      merge: { kind: "can" },
    });
  });

  it("names a required review as the block, never as CI", () => {
    for (const review of ["REVIEW_REQUIRED", "CHANGES_REQUESTED"] as const)
      expect(mergeOfReady("pass", "BLOCKED", review)).toEqual({
        kind: "cannot",
        why: "review",
      });
  });

  it("tells GitHub not having worked it out apart from a host that did not say", () => {
    expect(mergeOfReady("pass", "UNKNOWN")).toEqual({ kind: "unsettled" });
    expect(mergeOfReady("pass", null)).toEqual({ kind: "unreported" });
  });

  it("carries the address the forge gave", () => {
    expect(resolved("pass", "CLEAN").url).toBe(
      "https://github.com/juspay/kolu/pull/2388",
    );
  });

  /** A reading of `state`, with `closedAt` as the forge spells it. */
  const ending = (
    state: "open" | "closed" | "merged",
    closedAt: string | null,
  ): PrRead =>
    prReading({
      kind: "ok",
      value: {
        number: 2388,
        title: "Mermaid diagrams",
        url: "https://github.com/juspay/kolu/pull/2388",
        state,
        checks: null,
        checkRuns: [],
        reviewDecision: null,
        mergeStateStatus: null,
        headSha: null,
        isDraft: false,
        closedAt,
      },
    });

  it("says a merged PR ended when the forge says, in kolu's spelling", () => {
    expect(ending("merged", "2026-09-11T23:15:28Z")).toMatchObject({
      kind: "pr",
      pr: {
        state: {
          kind: "merged",
          ended: { kind: "at", at: "2026-09-11T23:15:28.000Z" },
        },
      },
    });
  });

  it("says an open PR is open whatever closing time rides with it", () => {
    expect(ending("open", "2026-09-11T23:15:28Z")).toMatchObject({
      kind: "pr",
      pr: { state: { kind: "open" } },
    });
  });

  it("says unreported for a host that did not say", () => {
    expect(ending("merged", null)).toMatchObject({
      kind: "pr",
      pr: { state: { kind: "merged", ended: { kind: "unreported" } } },
    });
  });

  it("answers an ending it cannot read as broken, not as a PR", () => {
    expect(ending("merged", "last Tuesday")).toMatchObject({
      kind: "broken",
    });
  });
});

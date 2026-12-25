/**
 * The ONE test for the renderer-agnostic agent-state projection — the bucketing,
 * urgency fold, recency format, short name, idle-label fork, and needs-you-first
 * ordering both pulam-tui and pulam-web import. Replaces the hand-mirrored copies
 * that used to live in BOTH `render.test.ts` and `fleet.test.ts`; those now keep
 * only their renderer-specific bits.
 */

import { describe, expect, it } from "vitest";
import {
  agentBucket,
  agentLive,
  agentPaintClass,
  agentShortName,
  agentStatusLabel,
  agentUrgency,
  alertClass,
  attentionActive,
  ATTENTION_CLASSES,
  type AttentionClass,
  attentionClass,
  attentionCounted,
  compareAgents,
  DASH,
  fleetStateLabel,
  isWaitState,
  relativeTime,
  programAttentionClass,
  URGENCY_RANK,
  type Urgency,
  WATCH_DEFAULT_STATES,
} from "./agentProjection.ts";
import type { AgentInfo, TerminalProgram, TerminalSnapshot } from "./schema.ts";

/** A minimal agent for the projection (it reads only `kind`/`state`). */
const agentVal = (
  state: AgentInfo["state"],
  kind = "claude-code",
): TerminalSnapshot["agent"] => ({ kind, state }) as TerminalSnapshot["agent"];

describe("agentBucket", () => {
  it("maps the working states", () => {
    expect(agentBucket("thinking")).toBe("working");
    expect(agentBucket("tool_use")).toBe("working");
    expect(agentBucket("running_background")).toBe("working");
  });
  it("maps awaiting and waiting", () => {
    expect(agentBucket("awaiting_user")).toBe("awaiting");
    expect(agentBucket("waiting")).toBe("waiting");
  });
  it("surfaces an unknown state verbatim as `other` (fail-loud, not miscoloured)", () => {
    expect(agentBucket("brand_new_state" as AgentInfo["state"])).toBe("other");
  });
});

describe("agentLive", () => {
  it("is live while working or blocked on you; a finished agent is not", () => {
    for (const st of [
      "thinking",
      "tool_use",
      "running_background",
      "awaiting_user",
    ] as const)
      expect(agentLive(st)).toBe(true);
    expect(agentLive("waiting")).toBe(false);
  });
});

describe("agentStatusLabel", () => {
  it("buckets working / awaiting / waiting", () => {
    expect(agentStatusLabel("thinking")).toBe("working");
    expect(agentStatusLabel("tool_use")).toBe("working");
    expect(agentStatusLabel("running_background")).toBe("working");
    expect(agentStatusLabel("awaiting_user")).toBe("awaiting");
    expect(agentStatusLabel("waiting")).toBe("waiting");
  });
  it("falls through unknown states verbatim", () => {
    expect(agentStatusLabel("brand_new_state" as AgentInfo["state"])).toBe(
      "brand_new_state",
    );
  });
});

describe("agentPaintClass", () => {
  it("paints the working states", () => {
    expect(agentPaintClass("thinking")).toBe("working");
    expect(agentPaintClass("tool_use")).toBe("working");
    expect(agentPaintClass("running_background")).toBe("working");
  });
  it("splits the two violet states: awaiting_user is full needs-you, waiting is the dim linger", () => {
    // The split IS the fucknotif fix: conflating these under one paint name is
    // how an agent blocked for 20 h rendered at 55% linger strength.
    expect(agentPaintClass("awaiting_user")).toBe("awaiting");
    expect(agentPaintClass("waiting")).toBe("linger");
  });
  it("paints an unknown state as none (no glow)", () => {
    expect(agentPaintClass("brand_new_state" as AgentInfo["state"])).toBe(
      "none",
    );
  });
});

describe("alertClass", () => {
  it("notifies on the two attention states", () => {
    expect(alertClass("awaiting_user")).toBe("notify");
    expect(alertClass("waiting")).toBe("notify");
  });
  it("stays quiet on working states and unknowns", () => {
    expect(alertClass("thinking")).toBe("quiet");
    expect(alertClass("tool_use")).toBe("quiet");
    expect(alertClass("running_background")).toBe("quiet");
    expect(alertClass("brand_new_state" as AgentInfo["state"])).toBe("quiet");
  });
});

describe("agentUrgency", () => {
  it("buckets awaiting → need, working → work, the rest → idle", () => {
    expect(agentUrgency(agentVal("awaiting_user"), null)).toBe("need");
    expect(agentUrgency(agentVal("thinking"), null)).toBe("work");
    expect(agentUrgency(agentVal("tool_use"), null)).toBe("work");
    expect(agentUrgency(agentVal("running_background"), null)).toBe("work");
    expect(agentUrgency(agentVal("waiting"), null)).toBe("idle");
    expect(
      agentUrgency(agentVal("brand_new" as AgentInfo["state"]), null),
    ).toBe("idle");
    expect(agentUrgency(null, null)).toBe("idle");
  });
});

describe("agentShortName", () => {
  it("shortens claude-code, passes others through", () => {
    expect(agentShortName("claude-code")).toBe("claude");
    expect(agentShortName("codex")).toBe("codex");
    expect(agentShortName("opencode")).toBe("opencode");
  });
});

describe("relativeTime", () => {
  const now = 1_700_000_000_000;
  it("0 / never → em-dash", () => {
    expect(relativeTime(0, now)).toBe(DASH);
  });
  it("formats seconds / minutes / hours / days", () => {
    expect(relativeTime(now - 5_000, now)).toBe("5s");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d");
  });

  it("says the dash for a host running AHEAD of this clock, not a confident 0s", () => {
    // The clamp this lost. A remote host a minute ahead puts its event in this
    // clock's future: the reading is provably wrong, and `0s` is a number
    // nobody should act on. Every other kolu duration already said the dash
    // here — this one now agrees with them rather than with itself.
    expect(relativeTime(now + 60_000, now)).toBe(DASH);
  });
});

describe("fleetStateLabel (idle three-way fork, renderer labels passed in)", () => {
  // Two label sets — the TUI's ("awaiting you") and the web's ("needs you") —
  // so the test pins that the ONLY renderer difference is the label words.
  const tui: Record<Urgency, string> = {
    need: "awaiting you",
    work: "working",
    idle: "idle",
  };
  const web: Record<Urgency, string> = {
    need: "needs you",
    work: "working",
    idle: "idle",
  };
  it("need / work read the renderer's urgency label", () => {
    expect(fleetStateLabel(agentVal("awaiting_user"), tui)).toBe(
      "awaiting you",
    );
    expect(fleetStateLabel(agentVal("awaiting_user"), web)).toBe("needs you");
    expect(fleetStateLabel(agentVal("thinking"), web)).toBe("working");
  });
  it("an idle agent shows its own state; an unknown state shows verbatim", () => {
    expect(fleetStateLabel(agentVal("waiting"), web)).toBe("waiting");
    expect(
      fleetStateLabel(agentVal("brand_new_state" as AgentInfo["state"]), web),
    ).toBe("brand_new_state");
  });
  it("no agent reads the idle label", () => {
    expect(fleetStateLabel(null, web)).toBe("idle");
  });
});

describe("URGENCY_RANK", () => {
  it("ranks need < work < idle", () => {
    expect(URGENCY_RANK.need).toBeLessThan(URGENCY_RANK.work);
    expect(URGENCY_RANK.work).toBeLessThan(URGENCY_RANK.idle);
  });
});

describe("compareAgents (needs-you-first)", () => {
  const e = (id: string, state: AgentInfo["state"] | null, at: number) => ({
    id,
    lastActivityAt: at,
    agent: state === null ? null : agentVal(state),
  });

  it("a blocked agent floats above a MORE-RECENT working agent (urgency beats recency)", () => {
    const need = e("1", "awaiting_user", 1_000); // older
    const work = e("2", "thinking", 9_999); // newer
    expect([work, need].sort(compareAgents).map((x) => x.id)).toEqual([
      "1",
      "2",
    ]);
  });

  it("within equal urgency, the most-recently-active sorts first", () => {
    const stale = e("1", "thinking", 1_000);
    const fresh = e("2", "thinking", 9_000);
    expect([stale, fresh].sort(compareAgents).map((x) => x.id)).toEqual([
      "2",
      "1",
    ]);
  });

  it("ties on urgency + recency break by id", () => {
    const a = e("a", "thinking", 5_000);
    const b = e("b", "thinking", 5_000);
    expect([b, a].sort(compareAgents).map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("orders a full mix need < work < idle", () => {
    const need = e("3", "awaiting_user", 100);
    const work = e("2", "thinking", 100);
    const idle = e("1", "waiting", 100);
    expect(
      [idle, work, need]
        .sort(compareAgents)
        .map((x) => agentUrgency(x.agent, null)),
    ).toEqual(["need", "work", "idle"]);
  });
});

describe("an agent present with no session yet (starting / fresh)", () => {
  const PRESENCE = ["starting", "fresh"] as const;

  it("keeps buckets of its own — neither the end of a turn nor work", () => {
    expect(agentBucket("starting")).toBe("starting");
    expect(agentBucket("fresh")).toBe("fresh");
    expect(agentStatusLabel("fresh")).toBe("fresh");
  });

  it("is QUIET for a person's attention: no list, no badge, no count, no paint", () => {
    for (const state of PRESENCE) {
      const agent = agentVal(state, "omp");
      // The EF2 verdict cannot drag it into `finished` either.
      expect(attentionClass(agent, false, null)).toBe("idle");
      expect(attentionClass(agent, true, null)).toBe("idle");
      expect(attentionCounted(attentionClass(agent, true, null), false)).toBe(
        false,
      );
      expect(alertClass(state)).toBe("quiet");
      expect(agentPaintClass(state)).toBe("none");
      expect(agentUrgency(agent, null)).toBe("idle");
      expect(agentLive(state)).toBe(false);
    }
  });

  it("moves only while its screen is drawn — the bytes are the only evidence", () => {
    const klass = attentionClass(agentVal("starting", "omp"), false, null);
    expect(attentionActive(klass, true)).toBe(true);
    expect(attentionActive(klass, false)).toBe(false);
  });

  it("is a wait target a driver can name, and not in the default watch", () => {
    expect(isWaitState("fresh")).toBe(true);
    expect(isWaitState("starting")).toBe(true);
    expect(WATCH_DEFAULT_STATES).not.toContain("fresh");
    expect(WATCH_DEFAULT_STATES).not.toContain("starting");
  });
});

describe("a program that is not an agent", () => {
  /** Every agent state, fenced: a state added to `AgentInfo` stops this
   *  compiling, so the proof below can never skip one. */
  const AGENT_STATES = Object.keys({
    thinking: null,
    tool_use: null,
    running_background: null,
    awaiting_user: null,
    waiting: null,
    starting: null,
    fresh: null,
    prompted: null,
  } satisfies Record<AgentInfo["state"], null>) as AgentInfo["state"][];
  /** Every program state, fenced the same way. */
  const PROGRAM_STATES = Object.keys({
    idle: null,
    working: null,
    done: null,
    blocked: null,
    error: null,
  } satisfies Record<
    TerminalProgram["state"],
    null
  >) as TerminalProgram["state"][];
  const program = (state: TerminalProgram["state"]): TerminalProgram => ({
    state,
    kind: state === "blocked" ? "permission" : null,
    name: "deploy",
    msg: "Apply 3 to add?",
    progress: state === "working" || state === "blocked" ? 40 : null,
  });
  const programs = [null, ...PROGRAM_STATES.map(program)];

  it("never moves an agent: every agent state × every program × finished gives the agent's own answer", () => {
    let checked = 0;
    for (const state of AGENT_STATES) {
      const agent = agentVal(state);
      for (const finished of [false, true]) {
        const alone = attentionClass(agent, finished, null);
        for (const p of programs) {
          expect(
            attentionClass(agent, finished, p),
            `${state}/${p?.state}`,
          ).toBe(alone);
          expect(agentUrgency(agent, p), `${state}/${p?.state}`).toBe(
            agentUrgency(agent, null),
          );
          checked++;
        }
      }
    }
    expect(checked).toBe(AGENT_STATES.length * 2 * programs.length);
  });

  it("with no agent, a program's state picks its class and its urgency", () => {
    const table: Record<TerminalProgram["state"], [AttentionClass, Urgency]> = {
      blocked: ["asking", "need"],
      error: ["asking", "need"],
      working: ["working", "work"],
      done: ["finished", "idle"],
      idle: ["idle", "idle"],
    };
    for (const state of PROGRAM_STATES) {
      const [klass, urgency] = table[state];
      expect(programAttentionClass(state), state).toBe(klass);
      // The quiet-window verdict is an agent's; a program says done itself.
      expect(attentionClass(null, false, program(state)), state).toBe(klass);
      expect(attentionClass(undefined, true, program(state)), state).toBe(
        klass,
      );
      expect(agentUrgency(null, program(state)), state).toBe(urgency);
    }
    // No agent and no program: nothing to tell.
    expect(attentionClass(null, true, null)).toBe("idle");
    expect(agentUrgency(undefined, undefined)).toBe("idle");
  });

  it("adds no class: the partition is still five", () => {
    expect([...ATTENTION_CLASSES]).toEqual([
      "asking",
      "working",
      "linger",
      "finished",
      "idle",
    ]);
  });
});

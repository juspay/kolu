/** Registry invariants — the ONE list of agents, and the facts that must hold
 *  across its halves (vocab ↔ plugin ↔ CLI registry). These are what make
 *  "adding an agent is one package plus one row" safe: a mis-wired row fails
 *  here rather than in the field. */

import {
  applyProgramStatusReport,
  NO_PROGRAM_STATUS,
  type ProgramStatusRecord,
  parseProgramStatus,
} from "@kolu/terminal-protocol/programStatus";
import { Result, Schema } from "effect";
import { type AgentInfoShape, buildCliRegistry } from "anyagent";
import type { OmpInfo } from "kolu-omp/schemas";
import type { PiInfo } from "kolu-pi/schemas";
import { describe, expect, it } from "vitest";
import { AGENT_DIR_ENV_KEYS, AGENT_PLUGINS } from "./index.ts";
import {
  AGENT_CLI,
  AGENT_VOCABS,
  AgentPresenceSchema,
  type AgentInfo,
  AgentInfoSchema,
  AgentKindSchema,
  type AgentKind,
  agentCliGrammar,
  agentVocab,
  isAgentKind,
  isAgentPresence,
} from "./vocab.ts";

const KINDS = Object.keys(AGENT_VOCABS) as AgentKind[];

describe("AGENT_VOCABS ↔ AGENT_PLUGINS", () => {
  it("every kind has a plugin whose vocab IS the vocab (reference equality)", () => {
    for (const kind of KINDS) {
      // Reference equality, not deep — so a plugin cannot be built from
      // hand-copied vocab fields that then drift.
      expect(AGENT_PLUGINS[kind].vocab).toBe(AGENT_VOCABS[kind]);
    }
  });

  it("every vocab's kind and every adapter's kind agree with its registry key", () => {
    for (const kind of KINDS) {
      expect(AGENT_VOCABS[kind].kind).toBe(kind);
      expect(AGENT_PLUGINS[kind].adapter.kind).toBe(kind);
    }
  });

  it("AgentKindSchema accepts exactly the registered kinds", () => {
    const decode = Schema.decodeUnknownResult(AgentKindSchema);
    for (const kind of KINDS) {
      expect(Result.isSuccess(decode(kind))).toBe(true);
    }
    expect(Result.isFailure(decode("not-an-agent"))).toBe(true);
    expect(Result.isFailure(decode("claude"))).toBe(true);
  });
});

describe("AgentInfoSchema — a closed discriminated union", () => {
  it("has one member per vocab, plus the one kind-agnostic presence", () => {
    const [session, presence] = AgentInfoSchema.members;
    expect(session.members.length).toBe(KINDS.length);
    expect(presence).toBe(AgentPresenceSchema);
  });

  it("decodes a presence state of any kind as a presence, never as that kind's transcript info", () => {
    for (const kind of KINDS) {
      const decoded = Schema.decodeUnknownSync(AgentInfoSchema)({
        kind,
        state: "fresh",
        sessionId: null,
        model: null,
        summary: null,
        taskProgress: null,
        contextTokens: null,
        startedAt: null,
      });
      expect(isAgentPresence(decoded)).toBe(true);
    }
  });

  it("narrows on `kind` per member (kind ↔ Info correlation survives)", () => {
    // Compile-time pin: the `pi` arm of the union IS `PiInfo`. If the registry
    // ever widened to a bare `Schema<AgentInfo>`, this stops compiling.
    const check: Extract<AgentInfo, { kind: "pi" }> extends PiInfo
      ? true
      : false = true;
    expect(check).toBe(true);
    // …and the `omp` arm IS `OmpInfo`.
    const ompCheck: Extract<AgentInfo, { kind: "omp" }> extends OmpInfo
      ? true
      : false = true;
    expect(ompCheck).toBe(true);
  });

  it("decodes an oh-my-pi payload through the union on its `kind`", () => {
    const decoded = Schema.decodeUnknownSync(AgentInfoSchema)({
      kind: "omp",
      state: "awaiting_user",
      sessionId: "01a0a0e3-1843-701b-bfde-c9c816e3e92f",
      sessionPath:
        "/home/u/.omp/agent/sessions/-code-proj/2026-09-14T17-07-12-579Z_01a0a0e3-1843-701b-bfde-c9c816e3e92f.jsonl",
      model: "deepseek-v4.1-flash",
      summary: "Run echo hello bash command",
      taskProgress: null,
      contextTokens: 30676,
      startedAt: 1787509701451,
      lastPromptId: "686ac209",
      lastPromptText: "Run echo hello bash command",
    });
    expect(decoded).toMatchObject({
      kind: "omp",
      state: "awaiting_user",
      summary: "Run echo hello bash command",
    });
  });
});

describe("the CLI registry", () => {
  it("resolves every vocab by KIND", () => {
    for (const kind of KINDS) {
      expect(AGENT_CLI.byKind(kind)).toBe(AGENT_VOCABS[kind]);
    }
    expect(AGENT_CLI.byKind("not-an-agent")).toBeUndefined();
  });

  it("THROWS on a duplicate kind (the load-time fence)", () => {
    const a = agentVocab("claude-code");
    const b = { ...a, cli: { ...a.cli, basename: "other" } };
    expect(() => buildCliRegistry([a, b])).toThrow(/duplicate agent kind/);
  });

  it("basenames are unique across vocabs", () => {
    const names = KINDS.map((k) => AGENT_VOCABS[k].cli.basename);
    expect(new Set(names).size).toBe(names.length);
  });

  it("agentCliGrammar crashes loudly on an unknown kind; isAgentKind does not narrow it", () => {
    expect(agentCliGrammar("opencode")).toBe(AGENT_VOCABS.opencode.cli);
    expect(() => agentCliGrammar("not-an-agent")).toThrow(/unknown agent kind/);
    expect(isAgentKind("not-an-agent")).toBe(false);
  });
});

describe("AGENT_DIR_ENV_KEYS", () => {
  it("is the unique, KOLU_-prefixed union of every plugin's env keys", () => {
    // Structural invariants, NOT a pinned list: a pinned list is the old
    // padiBinding table moved into a test, and the next agent with a
    // `KOLU_<AGENT>_DIR` key would have to edit it — the per-agent edit the
    // registry exists to remove.
    const keys = [...AGENT_DIR_ENV_KEYS];
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key.startsWith("KOLU_")).toBe(true);
    for (const kind of KINDS) {
      const pluginKeys = AGENT_PLUGINS[kind].envKeys;
      // Every agent contributes at least one detection dir/db override.
      expect(pluginKeys.length).toBeGreaterThan(0);
      for (const key of pluginKeys) expect(keys).toContain(key);
    }
  });
});

describe("program status — each agent's own report reaches its tile", () => {
  /** A report body per agent, in the shape that agent's own source or docs
   *  show (key order, `kind`, a base64 `msg`). The `app` is the fact that, if
   *  wrong, silently switches the whole reading off for that agent. */
  const REPORTS: readonly [AgentKind, string][] = [
    ["claude-code", "state=blocked:app=claude-code:kind=question"],
    ["codex", "state=blocked:app=codex:kind=permission"],
    ["devin", "state=blocked:app=devin:kind=permission"],
    ["opencode", "state=blocked:kind=permission:app=opencode"],
    ["pi", "state=blocked:app=pi:kind=permission:msg=QWxsb3cgYmFzaD8="],
    [
      "omp",
      "state=blocked:kind=permission:app=omp:msg=QXBwcm92ZSB0aGUgY29tbWFuZD8=",
    ],
    ["grok", "state=blocked:kind=permission:app=grok"],
  ];

  /** A kind's reading, over the fields every agent's info shares. */
  const readingOf = (
    kind: AgentKind,
  ):
    | {
        apply(
          info: AgentInfoShape,
          records: readonly ProgramStatusRecord[],
        ): AgentInfoShape;
      }
    | undefined => AGENT_PLUGINS[kind].adapter.programStatus;

  const thinking = (kind: AgentKind): AgentInfoShape => ({
    kind,
    state: "thinking",
    sessionId: "00000000-0000-4000-8000-000000000000",
    model: null,
    summary: "A title",
    taskProgress: null,
    contextTokens: null,
    startedAt: 1,
  });

  // One test with a fixed name, so the e2e coverage ledger can cite it; each
  // agent's row is its own soft assertion, so every wrong name is reported.
  it("a blocked report in each agent's own shape shows awaiting_user through its adapter", () => {
    for (const [kind, body] of REPORTS) {
      const report = parseProgramStatus(body);
      if (report === null || report.type === "check")
        throw new Error(`not a report: ${body}`);
      const records = applyProgramStatusReport(NO_PROGRAM_STATUS, report);
      const reading = readingOf(kind);
      if (reading === undefined) throw new Error(`${kind} has no reading`);
      expect
        .soft(reading.apply(thinking(kind), records).state, kind)
        .toBe("awaiting_user");
    }
  });

  it("Xyne, which sends no report, is the only kind without a reading", () => {
    expect(KINDS.filter((kind) => readingOf(kind) === undefined)).toEqual([
      "xyne",
    ]);
  });
});

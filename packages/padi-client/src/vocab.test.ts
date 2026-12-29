/**
 * `composeTerminalMetadata` (in `./vocab.ts`) — the ONE join of a terminal's
 * two halves, the AUTHORED record + its OBSERVATION, into the unified
 * `TerminalMetadata`. Applied at the client read and at disk persist, never
 * served.
 *
 * These pin the load-bearing sleeping-arm invariants AFTER the awareness-derive-
 * store cutover: a sleeping terminal carries only the restore-relevant projection
 * of its snapshot (`cwd · git · pr` — `pr` rides it, restore-relevant now, no
 * frozen-pr special case), the churny `foreground` and lie-when-dead agent detail
 * are dropped, and the resume target rides the authored record's `restoreTarget`
 * (the discriminated resume value), joined with `location` + memory + client fields.
 */

import type { AgentInfo, TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  backfillAgentsStamp,
  backfillGitFact,
  backfillSavedTerminal,
  backfillWorktreePath,
  type AuthoredActiveTerminal,
  type AuthoredSleepingTerminal,
  composeTerminalMetadata,
  decodeHostLocation,
  encodeHostLocation,
  HostLocationSchema,
  LOCAL_LOCATION,
  PersistedSnapshotSchema,
} from "./vocab.ts";

/** zod's `.safeParse(x).success`, in Effect terms. */
const accepts = (
  schema: Parameters<typeof Schema.decodeUnknownResult>[0],
  value: unknown,
): boolean => Result.isSuccess(Schema.decodeUnknownResult(schema)(value));

const claude = (sessionId: string): AgentInfo => ({
  kind: "claude-code",
  state: "thinking",
  sessionId,
  model: null,
  summary: null,
  taskProgress: null,
  workflow: null,
  contextTokens: null,
  startedAt: null,
});

/** A full live snapshot with a resolved PR, a live agent, and a foreground
 *  process. `pr` is restore-relevant (survives onto a dormant tile); the agent
 *  DETAIL + `foreground` are lie-when-dead / churny and must not reach the
 *  sleeping wire. */
const snapshot = (over: Partial<TerminalSnapshot> = {}): TerminalSnapshot => ({
  cwd: "/repo",
  git: { kind: "none" },
  pr: { kind: "absent" },
  agent: claude("ses-A"),
  foreground: { name: "vim", title: null, shell: false },
  ports: { status: "unknown" },
  program: null,
  ...over,
});

describe("composeTerminalMetadata — the sleeping arm is the restore-relevant projection", () => {
  it("the sleeping arm's pr comes from the OBSERVATION (restore-relevant, no frozen-pr special case)", () => {
    const authored: AuthoredSleepingTerminal = {
      location: LOCAL_LOCATION,
      lastActivityAt: 7,
      promptedAt: null,
      state: "sleeping",
      sleptAt: 123,
    };
    const wire = composeTerminalMetadata(
      authored,
      snapshot({ pr: { kind: "absent" } }),
    );
    if (wire.state !== "sleeping") throw new Error("expected sleeping arm");
    expect(wire.pr).toEqual({ kind: "absent" });
  });

  it("drops the live half (agent detail + foreground), keeping memory + the restore target", () => {
    const authored: AuthoredSleepingTerminal = {
      location: LOCAL_LOCATION,
      lastActivityAt: 7,
      promptedAt: null,
      restoreTarget: {
        kind: "exact",
        agent: { kind: "claude-code", sessionId: "ses-A", resumeRef: "ses-A" },
        argv: ["--model", "sonnet"],
      },
      state: "sleeping",
      sleptAt: 123,
    };
    const wire = composeTerminalMetadata(authored, snapshot());
    if (wire.state !== "sleeping") throw new Error("expected sleeping arm");
    // cwd survives; the live agent detail + foreground are gone.
    expect(wire.cwd).toBe("/repo");
    expect("agent" in wire).toBe(false);
    expect("foreground" in wire).toBe(false);
    // memory + the restore target rode the authored record onto the joined value.
    expect(wire.lastActivityAt).toBe(7);
    expect(wire.restoreTarget).toEqual({
      kind: "exact",
      agent: { kind: "claude-code", sessionId: "ses-A", resumeRef: "ses-A" },
      argv: ["--model", "sonnet"],
    });
  });

  it("saves no program: a sleeping terminal has none, and the persisted projection drops it", () => {
    const program = {
      state: "blocked" as const,
      kind: "permission" as const,
      name: "deploy",
      msg: "Apply 3 to add?",
      progress: 60,
    };
    const wire = composeTerminalMetadata(
      {
        location: LOCAL_LOCATION,
        lastActivityAt: 7,
        promptedAt: null,
        state: "sleeping",
        sleptAt: 123,
      },
      snapshot({ program }),
    );
    expect("program" in wire).toBe(false);
    const persisted = Schema.decodeUnknownSync(PersistedSnapshotSchema)(
      snapshot({ program }),
    );
    expect("program" in persisted).toBe(false);
  });

  it("a quit-to-shell sleeping record carries a `none` restore target (bare shell)", () => {
    const authored: AuthoredSleepingTerminal = {
      location: LOCAL_LOCATION,
      lastActivityAt: 7,
      promptedAt: null,
      restoreTarget: { kind: "none" },
      state: "sleeping",
      sleptAt: 123,
    };
    const wire = composeTerminalMetadata(authored, snapshot({ agent: null }));
    if (wire.state !== "sleeping") throw new Error("expected sleeping arm");
    expect(wire.restoreTarget).toEqual({ kind: "none" });
  });

  it("the active arm carries the FULL snapshot — full agent detail + foreground", () => {
    const authored: AuthoredActiveTerminal = {
      location: LOCAL_LOCATION,
      lastActivityAt: 0,
      promptedAt: null,
      state: "active",
    };
    const wire = composeTerminalMetadata(authored, snapshot());
    if (wire.state !== "active") throw new Error("expected active arm");
    expect(wire.pr).toEqual({ kind: "absent" });
    expect(wire.agent).toEqual(claude("ses-A"));
    expect(wire.foreground).toEqual({ name: "vim", title: null, shell: false });
  });
});

describe("encodeHostLocation / decodeHostLocation — the daemon-status key codec", () => {
  it("round-trips the local variant through LOCAL_LOCATION", () => {
    expect(encodeHostLocation(LOCAL_LOCATION)).toBe("local");
    expect(decodeHostLocation(encodeHostLocation(LOCAL_LOCATION))).toEqual(
      LOCAL_LOCATION,
    );
  });

  it("round-trips a remote variant through the `remote:` prefix", () => {
    const remote = { kind: "remote", hostId: "zest" } as const;
    expect(encodeHostLocation(remote)).toBe("remote:zest");
    expect(decodeHostLocation(encodeHostLocation(remote))).toEqual(remote);
  });

  it('a remote hostId literally "local" encodes to "remote:local" — never confused with the local variant', () => {
    const remote = { kind: "remote", hostId: "local" } as const;
    expect(encodeHostLocation(remote)).toBe("remote:local");
    expect(decodeHostLocation("remote:local")).toEqual(remote);
    expect(decodeHostLocation("remote:local")).not.toEqual(LOCAL_LOCATION);
  });

  it("decodeHostLocation throws loudly on a non-canonical string", () => {
    expect(() => decodeHostLocation("")).toThrow();
    expect(() => decodeHostLocation("zest")).toThrow();
    expect(() => decodeHostLocation("remote:")).toThrow();
    expect(() => decodeHostLocation("Local")).toThrow();
  });

  it("HostLocationSchema rejects an empty remote hostId — the shape the codec can't round-trip", () => {
    expect(accepts(HostLocationSchema, { kind: "local" })).toBe(true);
    expect(
      accepts(HostLocationSchema, { kind: "remote", hostId: "zest" }),
    ).toBe(true);
    expect(accepts(HostLocationSchema, { kind: "remote", hostId: "" })).toBe(
      false,
    );
    // PIN: an empty hostId is exactly what `encodeHostLocation` would turn into
    // the bare "remote:" prefix, which `decodeHostLocation` already throws on —
    // the schema now refuses to mint the value in the first place. (`hostId:
    // string` is unrefined at the TYPE level — a min-length CHECK is a runtime
    // gate — so this literal still typechecks as a `HostLocation`; the schema is
    // the one guard that actually rejects it.)
    const emptyRemote = { kind: "remote" as const, hostId: "" };
    expect(encodeHostLocation(emptyRemote)).toBe("remote:");
    expect(() => decodeHostLocation(encodeHostLocation(emptyRemote))).toThrow();
  });
});

describe("backfillGitFact — the old nullable git becomes the three-case fact", () => {
  const info = {
    repoRoot: "/r",
    repoName: "r",
    worktreePath: "/r",
    branch: "main",
    isWorktree: false,
    mainRepoRoot: "/r",
    remoteUrl: null,
  };

  it("a bare GitInfo was a resolved repo", () => {
    expect(backfillGitFact({ id: "t", git: info })).toEqual({
      id: "t",
      git: { kind: "repo", info },
    });
  });

  it("null said nothing about which — it becomes unresolved", () => {
    expect(backfillGitFact({ id: "t", git: null })).toEqual({
      id: "t",
      git: { kind: "unresolved" },
    });
  });

  it("is idempotent: a fact already carrying `kind` passes through", () => {
    for (const git of [
      { kind: "none" },
      { kind: "unresolved" },
      { kind: "repo", info },
    ]) {
      const t = { id: "t", git };
      expect(backfillGitFact(t)).toBe(t);
    }
  });

  it("runs after the remoteUrl backfill in the saved-terminal ladder", () => {
    const { remoteUrl: _, ...preRemoteUrl } = info;
    const { worktreePath: _dropped, ...current } = info;
    expect(backfillSavedTerminal({ id: "t", git: preRemoteUrl }).git).toEqual({
      kind: "repo",
      info: current,
    });
  });
});

describe("backfillWorktreePath — the git fact stops naming the folder the terminal stood in", () => {
  const old = {
    repoRoot: "/r/.worktrees/feat",
    repoName: "r",
    worktreePath: "/r/.worktrees/feat/src",
    branch: "feat",
    isWorktree: true,
    mainRepoRoot: "/r",
    remoteUrl: null,
    isBare: false,
  };
  const { worktreePath: _dropped, ...current } = old;

  it("drops the key from a resolved repo and keeps every other field", () => {
    const repaired = backfillWorktreePath({
      id: "t",
      git: { kind: "repo", info: old },
    });
    expect(repaired).toEqual({ id: "t", git: { kind: "repo", info: current } });
  });

  it("leaves none, unresolved and an already-clean repo untouched", () => {
    for (const git of [
      { kind: "none" },
      { kind: "unresolved" },
      { kind: "repo", info: current },
    ]) {
      const t = { id: "t", git };
      expect(backfillWorktreePath(t)).toBe(t);
    }
  });

  it("is idempotent", () => {
    const once = backfillWorktreePath({
      id: "t",
      git: { kind: "repo", info: old },
    });
    expect(backfillWorktreePath(once)).toBe(once);
  });

  it("runs in the saved-terminal ladder, after an old bare GitInfo becomes a fact", () => {
    expect(backfillSavedTerminal({ id: "t", git: old }).git).toEqual({
      kind: "repo",
      info: current,
    });
  });
});

describe("backfillAgentsStamp — a per-profile bundle stamp is dropped, not translated", () => {
  const current = {
    bundle: "/nix/store/aaa-agent-distro",
    profiles: [
      {
        reference: "github:juspay/skills",
        name: "juspay",
        rev: "a1b2c3d",
        path: "/nix/store/bbb-profile-juspay",
      },
    ],
  };

  it("drops the old `{ profile, bundle }` stamp whole: the respawn re-stamps it", () => {
    const legacy = {
      id: "t",
      agents: { profile: "juspay", bundle: "/nix/store/ccc-juspay" },
    };
    const repaired = backfillAgentsStamp(legacy);
    expect(repaired).toEqual({ id: "t" });
    expect("agents" in repaired).toBe(false);
  });

  it("is idempotent: a current stamp, an empty stack, or no stamp passes through", () => {
    for (const t of [
      { id: "t", agents: current },
      { id: "t", agents: { bundle: "/nix/store/aaa", profiles: [] } },
      { id: "t" },
    ])
      expect(backfillAgentsStamp(t)).toBe(t);
  });

  it("runs in the saved-terminal ladder", () => {
    expect(
      backfillSavedTerminal({
        id: "t",
        git: { kind: "unresolved" },
        agents: { profile: "vanilla", bundle: "/nix/store/ddd" },
      }),
    ).not.toHaveProperty("agents");
    expect(
      backfillSavedTerminal({
        id: "t",
        git: { kind: "unresolved" },
        agents: current,
      }).agents,
    ).toEqual(current);
  });
});

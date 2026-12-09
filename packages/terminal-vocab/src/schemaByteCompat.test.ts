/**
 * BYTE-level fixtures for the terminal vocabulary — the formats on the
 * migration's byte-compatibility hit list that THIS package owns.
 *
 * `TerminalSnapshot` is persisted (padi seeds terminals from stored records on
 * cold boot) and served on `terminalWorkspace.snapshots`; `AgentMemory` is the
 * flat on-disk memory pair. Both cross a wire between processes of DIFFERENT
 * builds, so the assertions here are on the encoded JSON **string**, not on
 * decode-equality: a schema change that reorders keys, renames a discriminant,
 * or starts omitting a key would pass a `toEqual` and still break a rolling
 * deploy.
 *
 * The three properties pinned:
 *   1. ENCODED BYTES — `JSON.stringify(encodeSync(...))` character for character.
 *   2. LEGACY DECODE — a record written before `lastActivityAt` existed decodes
 *      to the honest `null` (the documented backfill e2e steps rely on), and a
 *      record written before the launch line was retired decodes without it.
 *   3. DISCRIMINANTS — every arm of the five unions keeps its field name and its
 *      literal values.
 */

import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { PortInfoSchema, TcpPortSchema } from "./ports.ts";
import {
  AgentMemorySchema,
  ForegroundSchema,
  HostListenersSchema,
  ProcessRssSchema,
  PrResultSchema,
  PrUnavailableSourceSchema,
  RepoChangePulseSchema,
  seedMemory,
  seedSnapshot,
  TerminalIdSchema,
  TerminalPortsSchema,
  TerminalSnapshotSchema,
} from "./schema.ts";

/** Encode through the schema and serialize — the only assertion that catches a
 *  key reorder, a dropped key, or a renamed discriminant. */
const encodeJson = <T, E>(schema: Schema.Codec<T, E>) => {
  const encode = Schema.encodeSync(schema);
  return (value: T): string => JSON.stringify(encode(value));
};

describe("AgentMemory — the flat on-disk memory pair", () => {
  it("encodes lastActivityAt=null and promptedAt=null with the keys PRESENT", () => {
    // The `null` is a value on disk, not an absence: `withDecodingDefaultKey`
    // passes through on encode, so a fresh writer emits exactly what every
    // previous kolu wrote.
    expect(encodeJson(AgentMemorySchema)(seedMemory())).toBe(
      '{"lastActivityAt":null,"promptedAt":null}',
    );
  });

  it("encodes a live memory with every key, in declaration order", () => {
    expect(
      encodeJson(AgentMemorySchema)({
        lastActivityAt: 1_712_345_678_901,
        promptedAt: 1_712_345_600_000,
      }),
    ).toBe('{"lastActivityAt":1712345678901,"promptedAt":1712345600000}');
  });

  it("has NO remembered launch line — a captured command is not memory", () => {
    // The forgery fence, expressed as a byte: there is no `lastAgentCommand`
    // key left to persist, so no PTY mark can become one.
    const decoded = Schema.decodeUnknownSync(AgentMemorySchema)({
      lastActivityAt: 1,
      lastAgentCommand: "LD_PRELOAD=/x claude --settings '{}'",
    });
    expect(encodeJson(AgentMemorySchema)(decoded)).toBe(
      '{"lastActivityAt":1,"promptedAt":null}',
    );
  });

  it("BACKFILLS a legacy record with no lastActivityAt / promptedAt key to null", () => {
    // The documented rolling-deploy/backfill tolerance: a record persisted
    // before the field existed must still load, reading as "never active"
    // rather than a forged Unix-epoch 0.
    expect(Schema.decodeUnknownSync(AgentMemorySchema)({})).toEqual({
      lastActivityAt: null,
      promptedAt: null,
    });
  });

  it("round-trips a stored record byte-for-byte", () => {
    const stored =
      '{"lastActivityAt":1712345678901,"promptedAt":1712345600000}';
    const decoded = Schema.decodeUnknownSync(AgentMemorySchema)(
      JSON.parse(stored),
    );
    expect(encodeJson(AgentMemorySchema)(decoded)).toBe(stored);
  });

  it("rejects a non-numeric lastActivityAt instead of quietly defaulting", () => {
    expect(
      Schema.decodeUnknownResult(AgentMemorySchema)({ lastActivityAt: "5" })
        ._tag,
    ).toBe("Failure");
  });
});

describe("TerminalSnapshot — the persisted + served producer emission", () => {
  it("encodes a seed snapshot to the exact stored bytes", () => {
    expect(
      encodeJson(TerminalSnapshotSchema)(seedSnapshot("/home/u/code")),
    ).toBe(
      '{"cwd":"/home/u/code","git":{"kind":"unresolved"},"pr":{"kind":"pending"},"agent":null,' +
        '"foreground":null,"ports":{"status":"unknown"},"program":null}',
    );
  });

  it("encodes a fully populated snapshot to the exact stored bytes", () => {
    const full = {
      cwd: "/home/u/code/kolu",
      git: {
        kind: "repo",
        info: {
          repoRoot: "/home/u/code/kolu",
          repoName: "kolu",
          worktreePath: "/home/u/code/kolu",
          branch: "effect",
          isWorktree: false,
          mainRepoRoot: "/home/u/code/kolu",
          remoteUrl: "https://github.com/juspay/kolu",
          isBare: false,
        },
      },
      pr: {
        kind: "ok",
        value: {
          number: 2100,
          title: "Wave 3",
          url: "https://github.com/juspay/kolu/pull/2100",
          state: "open",
          checks: "pass",
          checkRuns: [{ name: "unit", outcome: "pass" }],
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          headSha: "4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3",
          isDraft: false,
          closedAt: null,
        },
      },
      agent: {
        kind: "claude-code",
        state: "thinking",
        sessionId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        model: "claude-opus-5",
        summary: null,
        taskProgress: null,
        workflow: null,
        contextTokens: 47_000,
        startedAt: 1_712_345_678_901,
      },
      foreground: { name: "claude", title: "user@host: ~/code", shell: false },
      ports: {
        status: "known",
        list: [
          {
            port: 5173,
            name: "node",
            command: "node vite",
            scope: "loopback",
            family: "v4",
          },
        ],
      },
      program: null,
    } as const satisfies typeof TerminalSnapshotSchema.Type;

    expect(encodeJson(TerminalSnapshotSchema)(full)).toBe(
      '{"cwd":"/home/u/code/kolu",' +
        '"git":{"kind":"repo","info":{"repoRoot":"/home/u/code/kolu","repoName":"kolu","worktreePath":"/home/u/code/kolu",' +
        '"branch":"effect","isWorktree":false,"mainRepoRoot":"/home/u/code/kolu",' +
        '"remoteUrl":"https://github.com/juspay/kolu","isBare":false}},' +
        '"pr":{"kind":"ok","value":{"number":2100,"title":"Wave 3",' +
        '"url":"https://github.com/juspay/kolu/pull/2100","state":"open","checks":"pass",' +
        '"checkRuns":[{"name":"unit","outcome":"pass"}],' +
        '"reviewDecision":"APPROVED","mergeStateStatus":"CLEAN",' +
        '"headSha":"4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3","isDraft":false,' +
        '"closedAt":null}},' +
        '"agent":{"kind":"claude-code","state":"thinking",' +
        '"sessionId":"f47ac10b-58cc-4372-a567-0e02b2c3d479","model":"claude-opus-5",' +
        '"summary":null,"taskProgress":null,"workflow":null,"contextTokens":47000,' +
        '"startedAt":1712345678901},' +
        '"foreground":{"name":"claude","title":"user@host: ~/code","shell":false},' +
        '"ports":{"status":"known","list":[{"port":5173,"name":"node","command":"node vite","scope":"loopback","family":"v4"}]},' +
        '"program":null}',
    );
  });

  it("decodes a payload whose PR carries no checkRuns / review / merge / head keys, and refuses one with no isDraft", () => {
    // Rolling deploy: the anyforge leaf's field backfills have to survive
    // being composed into this snapshot, not just decoded standalone. Its
    // required `isDraft` has no backfill: the 7.11 minor drains a sender that
    // cannot say it, and a payload without it is refused here too.
    const minimal = {
      number: 1,
      title: "t",
      url: "u",
      state: "open",
      checks: null,
    };
    expect(() =>
      Schema.decodeUnknownSync(TerminalSnapshotSchema)({
        cwd: "/w",
        git: { kind: "none" },
        pr: { kind: "ok", value: minimal },
        agent: null,
        foreground: null,
        ports: { status: "unknown" },
      }),
    ).toThrow();
    const decoded = Schema.decodeUnknownSync(TerminalSnapshotSchema)({
      cwd: "/w",
      git: { kind: "none" },
      pr: {
        kind: "ok",
        value: { ...minimal, isDraft: false },
      },
      agent: null,
      foreground: null,
      ports: { status: "unknown" },
    });
    expect(decoded.pr).toEqual({
      kind: "ok",
      value: {
        number: 1,
        title: "t",
        url: "u",
        state: "open",
        checks: null,
        checkRuns: [],
        reviewDecision: null,
        // No merge state said — not GitHub's own UNKNOWN (anyforge's
        // `PrInfoSchema` backfills `null` for a sender older than the field).
        mergeStateStatus: null,
        headSha: null,
        isDraft: false,
        closedAt: null,
      },
    });
  });

  it("carries a program whole, and reads a record without one as none", () => {
    // A program's record, after `ports`: what a viewer's row and the
    // partition read.
    expect(
      encodeJson(TerminalSnapshotSchema)({
        ...seedSnapshot("/w"),
        program: {
          state: "blocked",
          kind: "permission",
          name: "deploy",
          msg: "Apply 3 to add?",
          progress: 40,
        },
      }),
    ).toBe(
      '{"cwd":"/w","git":{"kind":"unresolved"},"pr":{"kind":"pending"},"agent":null,' +
        '"foreground":null,"ports":{"status":"unknown"},' +
        '"program":{"state":"blocked","kind":"permission","name":"deploy","msg":"Apply 3 to add?","progress":40}}',
    );
    // Rolling deploy: a padi that predates the field omits the key, and its
    // record reads as "no program" rather than failing the whole frame.
    const { program: _, ...older } = seedSnapshot("/w");
    expect(
      Schema.decodeUnknownSync(TerminalSnapshotSchema)(older).program,
    ).toBeNull();
  });

  it("omits an ABSENT grid and appends a PRESENT one, key last", () => {
    // The record's grid is what a viewer that lost last-attach-wins observes to
    // learn it lost — so both spellings are load-bearing across a rolling
    // deploy. ABSENT is the older padi and the terminal nobody has resized yet;
    // it must stay off the bytes entirely (the seed fixture above pins that),
    // never a null a consumer would read as a fact. PRESENT appends after
    // `program`, the last required key, so an older consumer's decode is
    // unchanged.
    expect(
      encodeJson(TerminalSnapshotSchema)({
        ...seedSnapshot("/w"),
        grid: { cols: 120, rows: 40 },
      }),
    ).toBe(
      '{"cwd":"/w","git":{"kind":"unresolved"},"pr":{"kind":"pending"},"agent":null,' +
        '"foreground":null,"ports":{"status":"unknown"},"program":null,' +
        '"grid":{"cols":120,"rows":40}}',
    );
  });

  it("refuses half a grid and refuses a grid no pty can have", () => {
    // ONE composite, both sides positive integers: half a grid is not a size,
    // and a consumer sizing a renderer by a zero or a fraction renders nothing
    // or garbage. The refusal is the boundary's, so no consumer re-checks it.
    const decode = (grid: unknown) =>
      Schema.decodeUnknownExit(TerminalSnapshotSchema)({
        ...seedSnapshot("/w"),
        grid,
      })._tag;
    expect(decode({ cols: 120 })).toBe("Failure");
    expect(decode({ cols: 120, rows: 0 })).toBe("Failure");
    expect(decode({ cols: 120.5, rows: 40 })).toBe("Failure");
    expect(decode({ cols: 120, rows: 40 })).toBe("Success");
  });

  it("drops unknown keys rather than carrying a newer producer's fields through", () => {
    const decoded = Schema.decodeUnknownSync(TerminalSnapshotSchema)({
      ...seedSnapshot("/w"),
      somethingNewer: 1,
    });
    expect(Object.keys(decoded)).toEqual([
      "cwd",
      "git",
      "pr",
      "agent",
      "foreground",
      "ports",
      "program",
    ]);
  });
});

describe("discriminants — the five unions keep their field and values", () => {
  it("PrResult: kind ∈ pending|ok|absent|unsupported|unavailable", () => {
    const encode = encodeJson(PrResultSchema);
    expect(encode({ kind: "pending" })).toBe('{"kind":"pending"}');
    expect(encode({ kind: "absent" })).toBe('{"kind":"absent"}');
    expect(encode({ kind: "unsupported" })).toBe('{"kind":"unsupported"}');
    expect(
      encode({
        kind: "unavailable",
        source: { provider: "gh", code: "timed-out" },
      }),
    ).toBe(
      '{"kind":"unavailable","source":{"provider":"gh","code":"timed-out"}}',
    );
  });

  it("PrUnavailableSource: provider is the tag, gh is the only arm today", () => {
    expect(
      encodeJson(PrUnavailableSourceSchema)({
        provider: "gh",
        code: "not-installed",
      }),
    ).toBe('{"provider":"gh","code":"not-installed"}');
    expect(
      Schema.decodeUnknownResult(PrUnavailableSourceSchema)({
        provider: "gitlab",
        code: "unknown",
      })._tag,
    ).toBe("Failure");
  });

  it("TerminalPorts: status ∈ known|unknown, and known carries `list`", () => {
    const encode = encodeJson(TerminalPortsSchema);
    expect(encode({ status: "unknown" })).toBe('{"status":"unknown"}');
    expect(encode({ status: "known", list: [] })).toBe(
      '{"status":"known","list":[]}',
    );
    expect(
      encode({
        status: "known",
        list: [
          {
            port: 8080,
            name: "node",
            command: "node server.js",
            scope: "any",
            family: "v6",
          },
        ],
      }),
    ).toBe(
      '{"status":"known","list":[{"port":8080,"name":"node","command":"node server.js","scope":"any","family":"v6"}]}',
    );
  });

  it("ProcessRss: status ∈ ok|absent|error, and ok carries `rssBytes`", () => {
    const encode = encodeJson(ProcessRssSchema);
    expect(encode({ status: "ok", rssBytes: 123_456 })).toBe(
      '{"status":"ok","rssBytes":123456}',
    );
    expect(encode({ status: "absent" })).toBe('{"status":"absent"}');
    expect(encode({ status: "error" })).toBe('{"status":"error"}');
  });

  it("AgentInfo: `kind` selects the per-agent arm inside a snapshot", () => {
    const decoded = Schema.decodeUnknownSync(TerminalSnapshotSchema)({
      ...seedSnapshot("/w"),
      agent: {
        kind: "codex",
        state: "thinking",
        sessionId: "s",
        model: null,
        summary: null,
        taskProgress: null,
        contextTokens: null,
        startedAt: null,
      },
    });
    expect(decoded.agent?.kind).toBe("codex");
  });
});

describe("leaf schemas", () => {
  it("Foreground keeps a nullable title and says whether it is the shell", () => {
    const encode = encodeJson(ForegroundSchema);
    expect(encode({ name: "vim", title: "vim file.ts", shell: false })).toBe(
      '{"name":"vim","title":"vim file.ts","shell":false}',
    );
    expect(encode({ name: "bash", title: null, shell: true })).toBe(
      '{"name":"bash","title":null,"shell":true}',
    );
  });

  it("TerminalId accepts a UUID and refuses anything else", () => {
    const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    expect(Schema.decodeUnknownSync(TerminalIdSchema)(id)).toBe(id);
    expect(Schema.decodeUnknownResult(TerminalIdSchema)("t1")._tag).toBe(
      "Failure",
    );
  });

  it("PortInfo encodes its five fields in declaration order", () => {
    expect(
      encodeJson(PortInfoSchema)({
        port: 1,
        name: "sshd",
        command: "sshd -D",
        scope: "interface",
        family: "v4",
      }),
    ).toBe(
      '{"port":1,"name":"sshd","command":"sshd -D","scope":"interface","family":"v4"}',
    );
  });

  it("HostListeners: status ∈ known|unknown, known carries claimed + an unclaimed two-way", () => {
    const encode = encodeJson(HostListenersSchema);
    expect(encode({ status: "unknown" })).toBe('{"status":"unknown"}');
    expect(
      encode({
        status: "known",
        claimed: [],
        unclaimed: { status: "unknown" },
      }),
    ).toBe('{"status":"known","claimed":[],"unclaimed":{"status":"unknown"}}');
    expect(
      encode({
        status: "known",
        claimed: [],
        unclaimed: {
          status: "known",
          list: [{ port: 631, scope: "loopback", family: "v6" }],
        },
      }),
    ).toBe(
      '{"status":"known","claimed":[],"unclaimed":{"status":"known","list":[{"port":631,"scope":"loopback","family":"v6"}]}}',
    );
  });

  it("TcpPort holds the 1..65535 range", () => {
    const parse = Schema.decodeUnknownResult(TcpPortSchema);
    expect(parse(1)._tag).toBe("Success");
    expect(parse(65_535)._tag).toBe("Success");
    expect(parse(0)._tag).toBe("Failure");
    expect(parse(65_536)._tag).toBe("Failure");
    expect(parse(80.5)._tag).toBe("Failure");
  });

  it("RepoChangePulse holds seq as a non-negative integer", () => {
    expect(encodeJson(RepoChangePulseSchema)({ seq: 0 })).toBe('{"seq":0}');
    expect(
      Schema.decodeUnknownResult(RepoChangePulseSchema)({ seq: -1 })._tag,
    ).toBe("Failure");
    expect(
      Schema.decodeUnknownResult(RepoChangePulseSchema)({ seq: 1.5 })._tag,
    ).toBe("Failure");
  });
});

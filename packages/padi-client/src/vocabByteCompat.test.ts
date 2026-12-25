/**
 * BYTE fixtures for padi's two hit-list formats (PLAN #17 / `recon/zod.md`).
 *
 * `SavedSession` is padi's conf-store blob AND the user-exportable
 * `kolu-session.json` the client's import hatch ingests, so its encoded bytes
 * are a compatibility surface in BOTH directions: a blob written by a previous
 * release must decode here, and a blob written here must decode there. Decode
 * EQUALITY cannot see that — it is blind to key presence, key order, and to a
 * default that accepts a missing key but then fails to emit it. So every
 * assertion below is on the encoded JSON STRING.
 *
 * `DaemonStatus` is the other half: eleven ANTI-FIELDS make a payload field
 * structurally unspellable on the arms that must not carry it. Review #11 asked
 * for exactly one thing — verify the Effect construct actually REJECTS a present
 * value rather than quietly ignoring it — so each arm is tested in both
 * directions.
 */

import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  backfillRestoreTargetArgv,
  backfillSavedSession,
  backfillSnapshotCutover,
  DaemonStatusSchema,
  DEFAULT_PADI_PROCESS_MEMORY,
  type PadiProcessMemory,
  PadiProcessMemorySchema,
  PersistedSnapshotSchema,
  SavedSessionSchema,
  SavedTerminalSchema,
} from "./vocab.ts";

const decodeSession = Schema.decodeUnknownSync(SavedSessionSchema);
const encodeSession = Schema.encodeUnknownSync(SavedSessionSchema);
const accepts = (
  schema: Parameters<typeof Schema.decodeUnknownResult>[0],
  value: unknown,
): boolean => Result.isSuccess(Schema.decodeUnknownResult(schema)(value));

/** The ids these fixtures are saved under. A saved record's `id` is a
 *  `TerminalId` by schema — restore re-spawns the terminal under it, so it is a
 *  registry key and a PTY id, not a label — hence real UUIDs here. */
const SAVED_ID_1 = "11111111-1111-4111-8111-111111111111";
const SAVED_ID_2 = "22222222-2222-4222-8222-222222222222";
const SAVED_PARENT_ID = "00000000-0000-4000-8000-000000000000";

/** A minimal ACTIVE saved terminal, spelled as it appears on disk. Field order
 *  is the schema's declaration order: the persisted observation, then the
 *  authored record (server fields, then client chrome), then the discriminant,
 *  then the id — exactly what the zod `.merge` chain produced. */
const MINIMAL_ACTIVE =
  '{"cwd":"/repo","git":{"kind":"none"},"pr":{"kind":"absent"},"location":{"kind":"local"},"restoreTarget":{"kind":"none"},"lastActivityAt":null,"promptedAt":null,"state":"active","id":"' +
  `${SAVED_ID_1}"}`;

/** The same record with every optional authored + chrome field populated. */
const FULL_SLEEPING =
  '{"cwd":"/repo","git":{"kind":"none"},"pr":{"kind":"absent"},"location":{"kind":"remote","hostId":"zest"},' +
  '"restoreTarget":{"kind":"exact","agent":{"kind":"claude-code","sessionId":"s-1","resumeRef":"s-1"},"argv":["--model","sonnet"]},' +
  `"lastActivityAt":1700000000000,"promptedAt":1699999999000,"themeName":"nord","parentId":"${SAVED_PARENT_ID}",` +
  '"canvasLayout":{"x":0,"y":1,"w":2,"h":3},"subPanel":{"collapsed":false,"panelSize":40},' +
  '"rightPanel":{"collapsed":true,"activeTab":"code","codeMode":"branch"},"intent":"ship it",' +
  `"state":"sleeping","sleptAt":1700000001000,"id":"${SAVED_ID_2}"}`;

describe("SavedSession — the conf store + the exported kolu-session.json", () => {
  const roundTrip = (json: string): string =>
    JSON.stringify(encodeSession(decodeSession(JSON.parse(json))));

  it("a MINIMAL active record round-trips byte-for-byte", () => {
    const stored = `{"terminals":[${MINIMAL_ACTIVE}],"activeTerminalId":"${SAVED_ID_1}","savedAt":1700000000000}`;
    expect(roundTrip(stored)).toBe(stored);
  });

  it("a FULLY-POPULATED sleeping record round-trips byte-for-byte", () => {
    const stored = `{"terminals":[${FULL_SLEEPING}],"activeTerminalId":null,"savedAt":1700000000000,"resumableIds":["${SAVED_ID_2}"]}`;
    expect(roundTrip(stored)).toBe(stored);
  });

  it("promptedAt: a LEGACY terminal that OMITS the key decodes to null AND re-encodes WITH it", () => {
    const legacy = MINIMAL_ACTIVE.replace('"promptedAt":null,', "");
    const stored = (t: string) =>
      `{"terminals":[${t}],"activeTerminalId":"${SAVED_ID_1}","savedAt":1700000000000}`;
    expect(
      decodeSession(JSON.parse(stored(legacy))).terminals[0]?.promptedAt,
    ).toBeNull();
    expect(roundTrip(stored(legacy))).toBe(stored(MINIMAL_ACTIVE));
  });

  it('git: a LEGACY stored `"git":null` backfills to unresolved AND re-encodes in the new shape', () => {
    // The bytes a previous release wrote: `git` was `GitInfo | null`, and there
    // was no `promptedAt`. The schema alone refuses `null`; the backfill (which
    // the 1.1.0 state migration and the import hatch both run) is what turns
    // it into "never checked" — never "not a repo".
    const legacy = MINIMAL_ACTIVE.replace('"git":{"kind":"none"}', '"git":null')
      .replace('"promptedAt":null,', "")
      // …and it predates the restore target, which the backfill must supply.
      .replace('"restoreTarget":{"kind":"none"},', "");
    // Absence stays absent: the ladder does not invent a `{ kind: "none" }` where
    // the record simply never had a target.
    const migrated = MINIMAL_ACTIVE.replace(
      '"git":{"kind":"none"}',
      '"git":{"kind":"unresolved"}',
    ).replace('"restoreTarget":{"kind":"none"},', "");
    const stored = (t: string) =>
      `{"terminals":[${t}],"activeTerminalId":"${SAVED_ID_1}","savedAt":1700000000000}`;
    expect(accepts(SavedSessionSchema, JSON.parse(stored(legacy)))).toBe(false);
    expect(
      JSON.stringify(
        encodeSession(
          decodeSession(backfillSavedSession(JSON.parse(stored(legacy)))),
        ),
      ),
    ).toBe(stored(migrated));
  });

  it("activeTerminalId: a LEGACY blob that OMITS the key decodes to null AND re-encodes WITH it", () => {
    // The whole reason the field carries a decoding default: keep decoding TOTAL
    // over a blob that pre-dates it. The emit half is what a decode-equality test
    // cannot see — and it is what keeps a record written here readable as a
    // current record by the next release, rather than as another legacy one.
    const legacy = `{"terminals":[],"savedAt":1700000000000}`;
    expect(decodeSession(JSON.parse(legacy)).activeTerminalId).toBeNull();
    expect(roundTrip(legacy)).toBe(
      '{"terminals":[],"activeTerminalId":null,"savedAt":1700000000000}',
    );
  });

  it("activeTerminalId: an EXPLICIT undefined is REJECTED — absence is the only spelling", () => {
    // Stricter than zod's `.default(null)` on in-memory `undefined` (PLAN #17),
    // deliberately: a disk blob omits a key, it never stores `undefined`. Any
    // in-process caller building a session object must OMIT the key.
    expect(
      accepts(SavedSessionSchema, {
        terminals: [],
        activeTerminalId: undefined,
        savedAt: 1,
      }),
    ).toBe(false);
  });

  it("resumableIds: the WIRE-ONLY enrichment stays ABSENT when unstamped, never null", () => {
    // `optionalKey`, never `optional`: a conf blob and an e2e fixture parse
    // without it, and a decoded record that lacked it re-encodes without it.
    // `Schema.optional` would have round-tripped it through an explicit `null`,
    // which no writer ever produced.
    const encoded = encodeSession(
      decodeSession({ terminals: [], activeTerminalId: null, savedAt: 1 }),
    ) as Record<string, unknown>;
    expect("resumableIds" in encoded).toBe(false);
  });

  it("id: a record whose id is NOT a TerminalId is REFUSED at the decode", () => {
    // The one field that is a REGISTRY KEY. Restore re-spawns each saved record
    // under its own id, so a blob that names a terminal "0" asks padi to open a
    // PTY called "0" and to publish it on a `roster` census whose ids encode as
    // `TerminalIdSchema` — an outbound encode failure, which tears padi's whole
    // RPC server down rather than failing one request (#2376). The refusal
    // therefore belongs HERE, at the door, not downstream of the spawn.
    const terminal = {
      cwd: "/repo",
      git: { kind: "none" },
      pr: { kind: "absent" },
      location: { kind: "local" },
      lastActivityAt: null,
      state: "active",
    };
    expect(
      accepts(SavedSessionSchema, {
        terminals: [{ ...terminal, id: "0" }],
        activeTerminalId: null,
        savedAt: 1,
      }),
    ).toBe(false);
    // …and the backfill ladder does NOT invent one: an id is not a field a
    // migration can repair, so a blob carrying a bad one stays refused.
    expect(
      accepts(
        SavedSessionSchema,
        backfillSavedSession({
          terminals: [{ ...terminal, id: "not-a-uuid" }],
          savedAt: 1,
        }),
      ),
    ).toBe(false);
    expect(
      accepts(SavedSessionSchema, {
        terminals: [{ ...terminal, id: SAVED_ID_1 }],
        activeTerminalId: null,
        savedAt: 1,
      }),
    ).toBe(true);
  });

  it("an unknown key is DROPPED, not rejected — the tolerant-read policy, preserved", () => {
    const withJunk = {
      terminals: [],
      activeTerminalId: null,
      savedAt: 1,
      somethingNewer: 42,
    };
    expect(JSON.stringify(encodeSession(decodeSession(withJunk)))).toBe(
      '{"terminals":[],"activeTerminalId":null,"savedAt":1}',
    );
  });

  it("a record with NO state discriminant is REJECTED — which is what the backfill exists to repair", () => {
    const legacyTerminal = {
      cwd: "/repo",
      git: null,
      pr: { kind: "absent" },
      location: { kind: "local" },
      lastActivityAt: null,
      id: SAVED_ID_1,
    };
    expect(accepts(SavedTerminalSchema, legacyTerminal)).toBe(false);
    // ...and the composed backfill ladder makes it decodable again, which is the
    // property both the migration ladder and the client's import hatch rest on.
    const repaired = backfillSavedSession({
      terminals: [legacyTerminal],
      savedAt: 1,
    });
    expect(accepts(SavedSessionSchema, repaired)).toBe(true);
  });

  it("the backfill ladder rebuilds a PRE-CUTOVER record from its STRUCTURED identity", () => {
    const preCutover = {
      cwd: "/repo",
      git: null,
      location: { kind: "local" },
      lastActivityAt: 7,
      // Captured text: dropped, NEVER parsed into a target.
      lastAgentCommand: "LD_PRELOAD=/x claude --settings '{}'",
      agentSession: { kind: "claude-code", id: "s-9" },
      state: "active",
      id: SAVED_ID_1,
    };
    const repaired = backfillSavedSession({
      terminals: [preCutover],
      savedAt: 1,
    }) as { terminals: Record<string, unknown>[] };
    const decoded = decodeSession(repaired).terminals[0];
    expect(decoded?.pr).toEqual({ kind: "absent" });
    expect(decoded?.restoreTarget).toEqual({
      kind: "exact",
      agent: { kind: "claude-code", sessionId: "s-9", resumeRef: "s-9" },
      argv: [],
    });
    // The old sticky ref is DROPPED, not carried alongside its successor, and
    // so is the captured command text.
    expect("agentSession" in (repaired.terminals[0] ?? {})).toBe(false);
    expect("lastAgentCommand" in (repaired.terminals[0] ?? {})).toBe(false);
  });

  it("a record that ONLY remembered a launch line restores NOTHING — the text is never re-parsed", () => {
    const repaired = backfillSavedSession({
      terminals: [
        {
          cwd: "/repo",
          git: null,
          location: { kind: "local" },
          lastActivityAt: 7,
          lastAgentCommand: "LD_PRELOAD=/x claude --settings '{}'",
          state: "active",
          id: SAVED_ID_1,
        },
      ],
      savedAt: 1,
    });
    expect(decodeSession(repaired).terminals[0]?.restoreTarget).toEqual({
      kind: "none",
    });
  });

  it("a CORRUPT agentSession yields `none` instead of dropping the terminal", () => {
    // The `safeParse` → `Result` translation, pinned where it bites: a bad
    // on-disk `kind` must be a BRANCH, never a throw that loses the record.
    const repaired = backfillSavedSession({
      terminals: [
        {
          cwd: "/repo",
          git: null,
          location: { kind: "local" },
          lastActivityAt: 7,
          lastAgentCommand: "claude",
          agentSession: { kind: "not-an-agent", id: 42 },
          state: "active",
          id: SAVED_ID_1,
        },
      ],
      savedAt: 1,
    });
    expect(decodeSession(repaired).terminals[0]?.restoreTarget).toEqual({
      kind: "none",
    });
  });

  it("migrates an old exact{command} target to exact{argv:[]} without reading the command", () => {
    const repaired = backfillSavedSession({
      terminals: [
        {
          cwd: "/repo",
          git: null,
          pr: { kind: "absent" },
          location: { kind: "local" },
          lastActivityAt: 7,
          restoreTarget: {
            kind: "exact",
            command: "LD_PRELOAD=/x claude --settings '{}'",
            agent: {
              kind: "claude-code",
              sessionId: "s-9",
              resumeRef: "s-9",
            },
          },
          state: "active",
          id: SAVED_ID_1,
        },
      ],
      savedAt: 1,
    });
    const target = decodeSession(repaired).terminals[0]?.restoreTarget;
    expect(target).toEqual({
      kind: "exact",
      agent: { kind: "claude-code", sessionId: "s-9", resumeRef: "s-9" },
      argv: [],
    });
    // The forged text is gone, not converted into a flag list.
    expect(JSON.stringify(target)).not.toContain("LD_PRELOAD");
  });

  it("leaves an ABSENT restore target absent — absence is its own spelling", () => {
    // The #1621 rung must not materialize `{ kind: "none" }` where the record
    // simply had no target: the t1.3 shape keeps absence, so there is one owner
    // per transition and no invented value to review.
    const repaired = backfillSavedSession({
      terminals: [
        {
          cwd: "/repo",
          git: null,
          location: { kind: "local" },
          lastActivityAt: 7,
          state: "active",
          id: SAVED_ID_1,
        },
      ],
      savedAt: 1,
    }) as { terminals: Record<string, unknown>[] };
    expect("restoreTarget" in (repaired.terminals[0] ?? {})).toBe(false);
    expect(decodeSession(repaired).terminals[0]?.restoreTarget).toBeUndefined();
  });

  it("splits the transition across rungs: #1621 emits its era's shape, 1.3.0 converts", () => {
    // One owner per transition. The #1621 rung COPIES the remembered line into
    // its era's `{ command, agent }` target and leaves `lastAgentCommand` in
    // place; the 1.3.0 rung deletes the text and installs `argv: []`.
    const command = "LD_PRELOAD=/x claude --settings '{}'";
    const cutover = backfillSnapshotCutover({
      cwd: "/repo",
      git: null,
      lastAgentCommand: command,
      agentSession: { kind: "claude-code", id: "s-9" },
      state: "active",
      id: SAVED_ID_1,
    });
    expect(cutover.restoreTarget).toEqual({
      kind: "exact",
      command,
      agent: { kind: "claude-code", sessionId: "s-9", resumeRef: "s-9" },
    });
    expect(cutover.lastAgentCommand).toBe(command);
    const converted = backfillRestoreTargetArgv(cutover);
    expect(converted.restoreTarget).toEqual({
      kind: "exact",
      agent: { kind: "claude-code", sessionId: "s-9", resumeRef: "s-9" },
      argv: [],
    });
    expect("lastAgentCommand" in converted).toBe(false);
  });

  it("migrates legacyMostRecent to none — it named no conversation", () => {
    const repaired = backfillSavedSession({
      terminals: [
        {
          cwd: "/repo",
          git: null,
          pr: { kind: "absent" },
          location: { kind: "local" },
          lastActivityAt: 7,
          restoreTarget: { kind: "legacyMostRecent", command: "claude" },
          state: "active",
          id: SAVED_ID_1,
        },
      ],
      savedAt: 1,
    });
    expect(decodeSession(repaired).terminals[0]?.restoreTarget).toEqual({
      kind: "none",
    });
  });

  describe("pr: a resolved PR saved before the forge said draft", () => {
    /** A resolved PR as a previous release wrote it: every field but
     *  `isDraft`. */
    const OLD_OK_PR =
      '{"kind":"ok","value":{"number":7,"title":"Fix the parser",' +
      '"url":"https://github.example/o/r/pull/7","state":"open","checks":"pass",' +
      '"checkRuns":[],"reviewDecision":null,"mergeStateStatus":"CLEAN",' +
      '"headSha":"4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3"}}';
    /** The same PR as this release writes it. */
    const NEW_OK_PR = OLD_OK_PR.replace(
      "}}",
      ',"isDraft":true,"closedAt":null}}',
    );
    const withPr = (record: string, pr: string) =>
      record.replace('"pr":{"kind":"absent"}', `"pr":${pr}`);
    const stored = (...terminals: string[]) =>
      `{"terminals":[${terminals.join(",")}],"activeTerminalId":null,"savedAt":1700000000000}`;
    const PENDING = '{"kind":"pending"}';

    it("is refused by the schema alone, and becomes pending on BOTH arms through the backfill", () => {
      const legacy = stored(
        withPr(MINIMAL_ACTIVE, OLD_OK_PR),
        withPr(FULL_SLEEPING, OLD_OK_PR),
      );
      expect(accepts(SavedSessionSchema, JSON.parse(legacy))).toBe(false);
      // `pending`, PrResult's "not known right now": not `absent` (the branch
      // may well have a PR) and not `isDraft: false` (a guess).
      expect(
        JSON.stringify(
          encodeSession(
            decodeSession(backfillSavedSession(JSON.parse(legacy))),
          ),
        ),
      ).toBe(
        stored(withPr(MINIMAL_ACTIVE, PENDING), withPr(FULL_SLEEPING, PENDING)),
      );
    });

    it("is idempotent: a second pass over the backfilled session changes nothing", () => {
      const once = backfillSavedSession(
        JSON.parse(stored(withPr(MINIMAL_ACTIVE, OLD_OK_PR))),
      );
      expect(backfillSavedSession(once)).toEqual(once);
    });

    it("leaves a PR that says draft, and every other kind, as found — and saves isDraft in bytes", () => {
      const current = stored(
        withPr(MINIMAL_ACTIVE, NEW_OK_PR),
        withPr(FULL_SLEEPING, '{"kind":"unsupported"}'),
      );
      expect(
        JSON.stringify(
          encodeSession(
            decodeSession(backfillSavedSession(JSON.parse(current))),
          ),
        ),
      ).toBe(current);
      expect(roundTrip(current)).toContain(
        '"headSha":"4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3","isDraft":true,"closedAt":null}}',
      );
    });
  });
});

describe("PersistedSnapshot — the restore-relevant projection, in bytes", () => {
  it("keeps exactly cwd · git · pr, in that order, and drops the live half", () => {
    const decoded = Schema.decodeUnknownSync(PersistedSnapshotSchema)({
      cwd: "/repo",
      git: { kind: "none" },
      pr: { kind: "absent" },
      // The live half a full `TerminalSnapshot` carries — dropped structurally,
      // so a future live field can never silently ride to disk.
      agent: { kind: "claude-code" },
      foreground: { name: "vim", title: null, shell: false },
      ports: { status: "unknown" },
    });
    expect(
      JSON.stringify(
        Schema.encodeUnknownSync(PersistedSnapshotSchema)(decoded),
      ),
    ).toBe('{"cwd":"/repo","git":{"kind":"none"},"pr":{"kind":"absent"}}');
  });
});

describe("PadiProcessMemory — the processMemory cell's wire bytes", () => {
  // The gap this fills: `ProcessRss` has a byte fixture in `@kolu/terminal-vocab`
  // and `PortInfo` has one beside it, but the STRUCT that carries two of them
  // over padi's `processMemory` cell had none — so key order and the shape of
  // each arm rested on decode equality, which is blind to both. It matters here
  // because `samplePadiMemory` is the only writer and it now composes the arms
  // from an Effect fold rather than an async try/catch: the fold is free to
  // reorder or widen a field without any decode test noticing.
  const encode = (value: PadiProcessMemory): string =>
    JSON.stringify(Schema.encodeUnknownSync(PadiProcessMemorySchema)(value));

  it("keeps padi BEFORE kaval, each an independent three-way arm", () => {
    expect(
      encode({
        padi: { status: "ok", rssBytes: 10_485_760 },
        kaval: { status: "absent" },
      }),
    ).toBe(
      '{"padi":{"status":"ok","rssBytes":10485760},"kaval":{"status":"absent"}}',
    );
  });

  it("the three arms of each side survive the round trip byte-for-byte", () => {
    // A raced-away kaval beside a readable padi, and the whole-read failure —
    // the two arms `samplePadiMemory`'s fold must never collapse into each other.
    expect(
      encode({
        padi: { status: "ok", rssBytes: 1 },
        kaval: { status: "error" },
      }),
    ).toBe('{"padi":{"status":"ok","rssBytes":1},"kaval":{"status":"error"}}');
    expect(
      encode({ padi: { status: "error" }, kaval: { status: "error" } }),
    ).toBe('{"padi":{"status":"error"},"kaval":{"status":"error"}}');
    expect(encode(DEFAULT_PADI_PROCESS_MEMORY)).toBe(
      '{"padi":{"status":"absent"},"kaval":{"status":"absent"}}',
    );
  });

  it("an `ok` arm without rssBytes is REJECTED — the number is the whole fact", () => {
    expect(
      accepts(PadiProcessMemorySchema, {
        padi: { status: "ok" },
        kaval: { status: "absent" },
      }),
    ).toBe(false);
  });

  it("a stale rssBytes on a NON-ok arm never reaches the wire", () => {
    // The read is tolerant, as everywhere else here: the extra key decodes
    // rather than failing the frame. What must not happen is the number
    // SURVIVING — an `absent` that still carried an rssBytes would let a
    // consumer read a dead process's last RSS as current. The bytes are where
    // that is visible; decode equality is not.
    const encoded = Schema.encodeUnknownSync(PadiProcessMemorySchema)(
      Schema.decodeUnknownSync(PadiProcessMemorySchema)({
        padi: { status: "absent", rssBytes: 1 },
        kaval: { status: "error", rssBytes: 2 },
      }),
    );
    expect(JSON.stringify(encoded)).toBe(
      '{"padi":{"status":"absent"},"kaval":{"status":"error"}}',
    );
  });
});

// ── review #11: the eleven anti-fields ────────────────────────────────────

describe("DaemonStatus anti-fields — a present value is REJECTED, not ignored", () => {
  const CONNECTED = {
    state: "connected",
    contractVersion: "7.0",
    startedAt: 1_700_000_000_000,
  };
  const INCOMPATIBLE = {
    state: "incompatible",
    daemonVersion: "6.0",
    requiredVersion: "7.0",
  };
  const DOWN = { state: "dead" };

  it("the baseline arms decode", () => {
    expect(accepts(DaemonStatusSchema, CONNECTED)).toBe(true);
    expect(accepts(DaemonStatusSchema, INCOMPATIBLE)).toBe(true);
    expect(accepts(DaemonStatusSchema, DOWN)).toBe(true);
  });

  it("the CONNECTED arm cannot spell the skew fields", () => {
    // This is the check review #11 asked to VERIFY rather than assume:
    // `Schema.optionalKey(Schema.Never)` must REFUSE a present value, or the
    // eleven anti-fields are decoration.
    for (const field of ["daemonVersion", "requiredVersion"]) {
      expect(
        accepts(DaemonStatusSchema, { ...CONNECTED, [field]: "6.0" }),
      ).toBe(false);
      // An explicit `undefined` is refused too — the key must be ABSENT.
      expect(
        accepts(DaemonStatusSchema, { ...CONNECTED, [field]: undefined }),
      ).toBe(false);
    }
  });

  it("the INCOMPATIBLE arm cannot spell the connected payload", () => {
    const present: Record<string, unknown> = {
      identity: { staleKey: "k", navigableCommit: "c" },
      contractVersion: "7.0",
      startedAt: 1,
      adopted: 1,
      adoptedAt: 1,
      lifetime: { kind: "forever" },
    };
    for (const [field, value] of Object.entries(present)) {
      expect(
        accepts(DaemonStatusSchema, { ...INCOMPATIBLE, [field]: value }),
      ).toBe(false);
    }
    // ...but `socketPath` IS spellable on this arm (it is a real field here).
    expect(
      accepts(DaemonStatusSchema, { ...INCOMPATIBLE, socketPath: "/run/k" }),
    ).toBe(true);
  });

  it("a NON-CONNECTED arm cannot spell either payload", () => {
    const present: Record<string, unknown> = {
      identity: { staleKey: "k", navigableCommit: "c" },
      contractVersion: "7.0",
      startedAt: 1,
      adopted: 1,
      adoptedAt: 1,
      lifetime: { kind: "forever" },
      slowSince: 1,
      autoRecoveredWhy: "no-answer",
      daemonVersion: "6.0",
      requiredVersion: "7.0",
    };
    for (const [field, value] of Object.entries(present)) {
      expect(accepts(DaemonStatusSchema, { ...DOWN, [field]: value })).toBe(
        false,
      );
    }
    expect(accepts(DaemonStatusSchema, { ...DOWN, socketPath: "/run/k" })).toBe(
      true,
    );
  });

  it("the connected arm round-trips the slow and restart facts, and still decodes without them", () => {
    // An older padi omits both — the absence is what keeps the frame decodable.
    expect(accepts(DaemonStatusSchema, CONNECTED)).toBe(true);

    const marked = {
      ...CONNECTED,
      slowSince: 1_700_000_000_000,
      autoRecoveredAt: 1_700_000_000_001,
      autoRecoveredWhy: "not-listening",
    };
    expect(accepts(DaemonStatusSchema, marked)).toBe(true);
    const bytes = Schema.encodeUnknownSync(DaemonStatusSchema)(
      Schema.decodeUnknownSync(DaemonStatusSchema)(marked),
    );
    expect(JSON.stringify(bytes)).toContain('"slowSince":1700000000000');
    expect(JSON.stringify(bytes)).toContain(
      '"autoRecoveredWhy":"not-listening"',
    );
    // The reason is a CLOSED set, not a free string.
    expect(
      accepts(DaemonStatusSchema, {
        ...CONNECTED,
        autoRecoveredWhy: "it was slow",
      }),
    ).toBe(false);
  });

  it("BYTES: the connected arm emits its optional fields only when present", () => {
    const encode = Schema.encodeUnknownSync(DaemonStatusSchema);
    const decode = Schema.decodeUnknownSync(DaemonStatusSchema);
    expect(JSON.stringify(encode(decode(CONNECTED)))).toBe(
      '{"state":"connected","contractVersion":"7.0","startedAt":1700000000000}',
    );
    expect(JSON.stringify(encode(decode(INCOMPATIBLE)))).toBe(
      '{"state":"incompatible","daemonVersion":"6.0","requiredVersion":"7.0"}',
    );
  });
});

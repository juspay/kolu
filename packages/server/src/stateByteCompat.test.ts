/**
 * BYTE-LEVEL fixtures for the conf store — `~/.config/kolu/state.json`, the
 * DISK-highest-compat-risk format in the repo (`recon/zod.md` hit list).
 *
 * The zod→Effect Schema swap must not move one byte of it. `kolu-common` already
 * pins each DOMAIN schema's encoded form (`surfaceByteCompat.test.ts` for
 * `preferences` / `viewerMode`, `hostKey.test.ts` for `hosts`). What lives HERE is
 * what only `state.ts` owns:
 *
 *  1. the AGGREGATE bytes — the exact `state.json` `conf` writes for a full
 *     persisted state, asserted as a literal STRING (not decode-equality), against
 *     a real `Conf` under a temp dir rather than a schema round trip, because the
 *     file is the artifact a user's install actually carries;
 *  2. the MIGRATION LADDER — a legacy 1.30 / 1.32 / 1.34-era blob walked through
 *     the exported ladder bodies, with the resulting bytes pinned AND the result
 *     proved decodable by the live `PreferencesSchema`. A ladder step that stopped
 *     producing a schema-valid record used to surface as a wire validation failure
 *     at the first client connect (#1237); here it is a unit failure.
 *
 * `PersistedStateSchema` is deliberately unexported (`dev/skills/state/SKILL.md`), so
 * nothing below reaches for it: the aggregate is pinned at the FILE, and the
 * per-domain decode is pinned through the same exported schemas `state.ts`
 * composes.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Conf from "conf";
import { Result, Schema, type SchemaAST } from "effect";
import { PersistedHostsSchema } from "kolu-common/hostKey";
import {
  DEFAULT_PREFERENCES,
  PreferencesPatchSchema,
  PreferencesSchema,
  ViewerModeSchema,
} from "kolu-common/surface";
import { afterEach, describe, expect, it } from "vitest";
import {
  migratePreferences_1_30_0,
  migratePreferences_1_32_0,
  migratePreferences_1_34_0,
  migratePreferences_1_37_0,
  migratePreferences_1_38_0,
  migratePreferences_1_39_0,
  migratePreferences_1_40_0,
  migratePreferences_1_41_0,
  migratePreferences_1_43_0,
  migratePreferences_1_66_0,
} from "./stateLadder.ts";
import {
  EMPTY_PERSISTED_CONDUCTOR,
  PersistedConductorSchema,
  PersistedMembersSchema,
  PersistedWorksSchema,
} from "kolu-conductor";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A real `Conf` with `state.ts`'s own construction options, under a fresh temp
 *  dir — so the bytes asserted are the ones conf really writes, key order and
 *  indentation included. */
function makeStore(): Conf<Record<string, unknown>> {
  const dir = mkdtempSync(join(tmpdir(), "kolu-state-bytes-"));
  dirs.push(dir);
  return new Conf<Record<string, unknown>>({
    cwd: dir,
    projectVersion: "1.49.0",
    configFileMode: 0o600,
    defaults: {
      preferences: DEFAULT_PREFERENCES,
      hosts: [],
      viewerMode: "dark",
      conductor: EMPTY_PERSISTED_CONDUCTOR,
      works: {},
      members: {},
    },
  });
}

const accepts = <T, E>(schema: Schema.Codec<T, E>, value: unknown): boolean =>
  Result.isSuccess(Schema.decodeUnknownResult(schema)(value));

describe("the persisted state file — aggregate bytes", () => {
  it("a fresh install writes exactly the default state", () => {
    const store = makeStore();
    // Touch the store so conf materializes the file with its merged defaults.
    store.set("viewerMode", "dark");
    expect(readFileSync(store.path, "utf8")).toBe(
      `{
\t"preferences": {
\t\t"seenTips": [],
\t\t"startupTips": true,
\t\t"newTerminalTheme": "shuffle",
\t\t"newTerminalCollapsed": false,
\t\t"shuffleBehavior": "auto",
\t\t"scrollLock": true,
\t\t"attentionAlerts": true,
\t\t"colorScheme": "dark",
\t\t"terminalRenderer": "auto",
\t\t"rightPanel": {
\t\t\t"size": 0.25,
\t\t\t"codeTabTreeSize": 0.35
\t\t},
\t\t"agentDistro": null,
\t\t"agentProfilesRecent": [],
\t\t"tipBarCollapsed": false,
\t\t"hostOrder": [],
\t\t"conductorCompactsAt": 200000
\t},
\t"hosts": [],
\t"viewerMode": "dark",
\t"conductor": {
\t\t"sessionId": null,
\t\t"cwd": "",
\t\t"model": null,
\t\t"fleet": [],
\t\t"taught": false,
\t\t"away": null
\t},
\t"works": {},
\t"members": {}
}`,
    );
  });

  it("a POPULATED state round-trips byte-for-byte through every domain schema", () => {
    const store = makeStore();
    store.set("preferences", {
      ...DEFAULT_PREFERENCES,
      seenTips: ["shuffle", "ports"],
      colorScheme: "light",
      terminalRenderer: "webgl",
      rightPanel: { size: 0.4, codeTabTreeSize: 0.5 },
    });
    store.set("hosts", ["remote:zest", "remote:srid@box"]);
    store.set("viewerMode", "light");
    // A conversation with something in it: the two halves of a resume (the
    // session and the fleet it was working with), a chosen model, whether the
    // standing prompt has already gone out in that session, whether the human
    // is away, and a row carrying the fields every transcript row has. The
    // fleet entry is a FLEET REF — one conversation spans every host, so a
    // bare id would be the one shape this record must never go back to.
    store.set("conductor", {
      sessionId: "sess-live",
      cwd: "/home/tester",
      model: "claude-sonnet-4",
      fleet: ["local/11111111-1111-4111-8111-111111111111"],
      taught: true,
      away: {
        since: "2026-01-01T23:00:00.000Z",
        until: "2026-01-02T11:00:00.000Z",
        turnedAway: 1,
      },
    });
    // ... and the terminals kolu wakes it about: their own key since 1.50.0,
    // keyed by fleet ref — which work the terminal is in and what part it
    // plays, beside what was last seen of it: the level the conversation has
    // already been told, how it joined, whether it has been spoken to and
    // whether a command was seen running in it.
    store.set("works", {
      "branch:local/%2Fsrv%2Frepo/fix-the-parser": {
        key: {
          kind: "branch",
          host: "local",
          repo: "/srv/repo",
          branch: "fix-the-parser",
          repoBy: { kind: "git" },
        },
        title: "fix the parser",
        startedAt: "2026-01-01T00:00:00.000Z",
        decisions: [],
        events: [],
        state: { kind: "open" },
        // Where it works, on its own record: git's last answer for its key
        // (1.68.0), with no host of its own.
        worktree: { kind: "at", path: "/srv/repo" },
      },
    });
    store.set("members", {
      "local/11111111-1111-4111-8111-111111111111": {
        work: "branch:local/%2Fsrv%2Frepo/fix-the-parser",
        role: "implementor",
        joinedAt: "2026-01-01T00:00:00.000Z",
        watch: {
          name: "fix the parser",
          agent: "claude-code",
          told: "stopped",
          joined: "created-run",
          spoken: true,
          ran: true,
          cut: null,
          kaval: null,
        },
      },
    });

    const onDisk = JSON.parse(readFileSync(store.path, "utf8")) as Record<
      string,
      unknown
    >;
    // Every domain value the file carries DECODES, and re-encodes to the SAME
    // bytes it was read as — the round trip the migration is allowed to change
    // nothing about.
    for (const [key, schema] of [
      ["preferences", PreferencesSchema],
      ["hosts", PersistedHostsSchema],
      ["viewerMode", ViewerModeSchema],
      ["conductor", PersistedConductorSchema],
      ["works", PersistedWorksSchema],
      ["members", PersistedMembersSchema],
    ] as const) {
      const decoded = Schema.decodeUnknownSync(schema)(onDisk[key]);
      expect(JSON.stringify(Schema.encodeUnknownSync(schema)(decoded))).toBe(
        JSON.stringify(onDisk[key]),
      );
    }
    expect(JSON.stringify(onDisk.hosts)).toBe(
      '["remote:zest","remote:srid@box"]',
    );
    expect(JSON.stringify(onDisk.viewerMode)).toBe('"light"');
    // The record's own bytes, pinned: the two halves of a resume, the model a
    // person chose, whether the session has been taught and whether (and
    // until when) the human is away — with the fleet as a list of `host/id`
    // strings. The rows left for the transcript FILE at 1.50.0, the watch
    // list became the `works` and `members` keys beside this one, `taught`
    // joined at 1.60.0, `away` joined with a decoding default (no rung), and
    // `until` joined it at 1.69.0 with a rung that wrote one onto every saved
    // Away.
    expect(JSON.stringify(onDisk.conductor)).toBe(
      '{"sessionId":"sess-live","cwd":"/home/tester","model":"claude-sonnet-4",' +
        '"fleet":["local/11111111-1111-4111-8111-111111111111"],"taught":true,' +
        '"away":{"since":"2026-01-01T23:00:00.000Z",' +
        '"until":"2026-01-02T11:00:00.000Z","turnedAway":1}}',
    );
    expect(JSON.stringify(onDisk.members)).toBe(
      '{"local/11111111-1111-4111-8111-111111111111":' +
        '{"work":"branch:local/%2Fsrv%2Frepo/fix-the-parser",' +
        '"role":"implementor","joinedAt":"2026-01-01T00:00:00.000Z",' +
        '"watch":{"name":"fix the parser",' +
        '"agent":"claude-code","told":"stopped","joined":"created-run",' +
        '"spoken":true,"ran":true,"cut":null,"kaval":null}}}',
    );
  });

  it("REJECTS a store whose preferences lost a required field", () => {
    // conf is fail-fast on an unparseable file but NOT on a parseable-invalid one;
    // that is precisely what the boot-time decode in `state.ts` logs, and what
    // `getPersistedHosts` throws on. A missing field must not be tolerated into a
    // silent default — `Schema.Struct` has no optional key anywhere in this shape.
    const { colorScheme: _dropped, ...missing } = DEFAULT_PREFERENCES;
    expect(accepts(PreferencesSchema, missing)).toBe(false);
    // …and a hand-edited `hosts` that names the never-persisted local default
    // still fails LOUD rather than normalizing.
    expect(accepts(PersistedHostsSchema, ["local"])).toBe(false);
  });
});

describe("the migration ladder over legacy on-disk blobs", () => {
  it("a 1.30-era blob (shuffleTheme) migrates to bytes the live schema decodes", () => {
    // The literal shape a pre-1.30 install carries on disk: the retired
    // `shuffleTheme` boolean, no `newTerminalTheme` / `shuffleBehavior`, and the
    // pre-1.32 `rightPanel.collapsed` still sitting beside the geometry.
    const legacy = JSON.parse(
      `{"seenTips":["shuffle"],"startupTips":true,"shuffleTheme":false,` +
        `"scrollLock":true,"activityAlerts":false,"colorScheme":"dark",` +
        `"terminalRenderer":"auto","rightPanel":{"collapsed":true,"size":0.25,"codeTabTreeSize":0.35}}`,
    ) as Record<string, unknown>;

    // The ladder, in order — the same ten bodies `state.ts`'s `migrations`
    // map calls at 1.30.0 / 1.32.0 / 1.34.0 / 1.37.0 / 1.38.0 / 1.39.0 / 1.40.0 /
    // 1.41.0 / 1.43.0 / 1.66.0.
    const migrated = migratePreferences_1_66_0(
      migratePreferences_1_43_0(
        migratePreferences_1_41_0(
          migratePreferences_1_40_0(
            migratePreferences_1_39_0(
              migratePreferences_1_38_0(
                migratePreferences_1_37_0(
                  migratePreferences_1_34_0(
                    migratePreferences_1_32_0(
                      migratePreferences_1_30_0(legacy),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    // The BYTES the ladder produces, key order included (the 1.32 step's
    // `...DEFAULT_PREFERENCES, ...current` spread fixes it). Pinned as OBSERVED,
    // which is the whole job of a byte fixture: the Effect Schema swap must move
    // none of it.
    expect(JSON.stringify(migrated)).toBe(
      `{"seenTips":["shuffle"],"startupTips":true,"newTerminalTheme":"inherit",` +
        `"newTerminalCollapsed":true,"shuffleBehavior":"auto","scrollLock":true,` +
        `"attentionAlerts":false,"colorScheme":"dark","terminalRenderer":"auto",` +
        `"rightPanel":{"size":0.25,"codeTabTreeSize":0.35},` +
        `"agentDistro":null,"agentProfilesRecent":[],"tipBarCollapsed":false,` +
        `"hostOrder":[],"conductorCompactsAt":200000}`,
    );
    // …and it DECODES. This is the assertion a drifted zod→Schema mapping breaks:
    // under zod a stray/missing key surfaced only at the first client connect
    // (#1237's EVENT_ITERATOR_VALIDATION_FAILED).
    expect(accepts(PreferencesSchema, migrated)).toBe(true);
    const decoded = Schema.decodeUnknownSync(PreferencesSchema)(migrated);
    // All three carry-forwards survive the walk.
    expect(decoded.newTerminalTheme).toBe("inherit");
    expect(decoded.newTerminalCollapsed).toBe(true);
    // The cross-rung one, and the only assertion here whose bytes moved off the
    // shipped zod-era fixture: the 1.32 step spreads today's
    // `DEFAULT_PREFERENCES`, which carries `attentionAlerts: true`, so the 1.34
    // rename is handed a new key the user never chose. It must still take its
    // answer from the legacy `activityAlerts: false` — a pre-1.30 install that
    // silenced alerts must not have them re-enabled by an upgrade.
    expect(decoded.attentionAlerts).toBe(false);
  });

  it("a 1.32-era blob (pre-rename alerts) migrates to decodable bytes", () => {
    const legacy = JSON.parse(
      `{"seenTips":[],"startupTips":true,"newTerminalTheme":"shuffle",` +
        `"newTerminalCollapsed":false,"shuffleBehavior":"auto","scrollLock":true,` +
        `"activityAlerts":true,"colorScheme":"dark","terminalRenderer":"dom",` +
        `"rightPanel":{"size":0.25,"codeTabTreeSize":0.35}}`,
    ) as Record<string, unknown>;
    const migrated = migratePreferences_1_66_0(
      migratePreferences_1_43_0(
        migratePreferences_1_41_0(
          migratePreferences_1_40_0(
            migratePreferences_1_39_0(
              migratePreferences_1_38_0(
                migratePreferences_1_37_0(migratePreferences_1_34_0(legacy)),
              ),
            ),
          ),
        ),
      ),
    );
    expect(JSON.stringify(migrated)).toBe(
      `{"seenTips":[],"startupTips":true,"newTerminalTheme":"shuffle",` +
        `"newTerminalCollapsed":false,"shuffleBehavior":"auto","scrollLock":true,` +
        `"colorScheme":"dark","terminalRenderer":"dom","rightPanel":{"size":0.25,` +
        `"codeTabTreeSize":0.35},"attentionAlerts":true,` +
        `"agentDistro":null,"tipBarCollapsed":false,"agentProfilesRecent":[],` +
        `"hostOrder":[],"conductorCompactsAt":200000}`,
    );
    expect(accepts(PreferencesSchema, migrated)).toBe(true);
  });

  it("the 1.37 rung seeds the Agents default (off) and never resets a stored choice", () => {
    const pre = JSON.parse(JSON.stringify(DEFAULT_PREFERENCES)) as Record<
      string,
      unknown
    >;
    // A record from before 1.37: no Agents value, and no later field either.
    delete pre.agentDistro;
    delete pre.tipBarCollapsed;
    expect(JSON.stringify(migratePreferences_1_37_0(pre))).toBe(
      JSON.stringify({
        ...pre,
        agentDistro: { enabled: false, profile: "vanilla" },
      }),
    );
    // An existing install is upgraded to OFF: nobody's PATH changes.
    expect(
      (migratePreferences_1_37_0(pre).agentDistro as { enabled: boolean })
        .enabled,
    ).toBe(false);
    const chosen = {
      ...DEFAULT_PREFERENCES,
      agentDistro: { enabled: true, profile: "juspay" },
    };
    expect(migratePreferences_1_37_0(chosen)).toEqual(chosen);
  });

  it("the 1.38 rung turns an Off record into never chosen, keeps On, and decodes", () => {
    const off = {
      ...DEFAULT_PREFERENCES,
      agentDistro: { enabled: false, profile: "vanilla" },
    };
    expect(JSON.stringify(migratePreferences_1_38_0(off))).toBe(
      JSON.stringify(DEFAULT_PREFERENCES),
    );
    expect(accepts(PreferencesSchema, migratePreferences_1_38_0(off))).toBe(
      true,
    );
    const on = {
      ...DEFAULT_PREFERENCES,
      agentDistro: { enabled: true, profile: "juspay" },
    };
    expect(migratePreferences_1_38_0(on)).toEqual(on);
    // The rest of the ladder carries it into a shape the live schema decodes.
    expect(
      accepts(
        PreferencesSchema,
        migratePreferences_1_41_0(
          migratePreferences_1_40_0(migratePreferences_1_39_0(on)),
        ),
      ),
    ).toBe(true);
  });

  it("a 1.34-era blob is already current — the ladder is a no-op on its bytes", () => {
    const current = JSON.parse(JSON.stringify(DEFAULT_PREFERENCES)) as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(migratePreferences_1_34_0(current))).toBe(
      JSON.stringify(DEFAULT_PREFERENCES),
    );
    expect(accepts(PreferencesSchema, migratePreferences_1_34_0(current))).toBe(
      true,
    );
  });

  it("the ladder is fed RAW stored JSON, which cannot carry an explicit `undefined`", () => {
    // PLAN #17's obligation for in-process decode callers is to strip explicit
    // `undefined` keys first, because `Schema.optionalKey` REJECTS a present
    // `undefined` where zod's `.optional()` accepted it. It has no site on this
    // format, and that is a property of the schema rather than an omission: the
    // disk shape has NO optional key at any level. This test is what makes that
    // claim falsifiable — add an `optionalKey` field to the persisted shape and it
    // fails, pointing at the strip that then becomes necessary.
    const optionalKeysOf = (fields: Record<string, { ast: SchemaAST.AST }>) =>
      Object.entries(fields)
        .filter(([, field]) => field.ast.context?.isOptional === true)
        .map(([name]) => name);
    expect(optionalKeysOf(PreferencesSchema.fields)).toEqual([]);
    // NON-VACUOUS: the same probe over the WIRE patch schema — the one place the
    // repo does use `optionalKey` — reports its keys, so an `[]` above is a fact
    // about the disk shape rather than a broken reflection.
    expect(
      optionalKeysOf(PreferencesPatchSchema.fields).length,
    ).toBeGreaterThan(0);
    // …and a value that DOES spell `undefined` is rejected rather than tolerated,
    // so a future in-process writer cannot slip one past the decode unnoticed.
    expect(
      accepts(PreferencesSchema, {
        ...DEFAULT_PREFERENCES,
        colorScheme: undefined,
      }),
    ).toBe(false);
  });
});

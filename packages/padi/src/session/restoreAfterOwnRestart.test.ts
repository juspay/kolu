/**
 * `restoreAfterOwnRestart` waits until this host knows what a new terminal
 * gets. A padi that replaced its kaval at boot (or was repaired before anyone
 * bound it) runs the restore before kolu-server has pushed the Agents setting,
 * which padi holds as OFF until then; a terminal spawned in that window would
 * come back with no agents on its PATH while its agent's resume command is
 * typed into it. So the restore parks the saved actives and is OWED until the
 * setting is pushed and its set is on the host; already settled, it restores in
 * the same tick, as it always did. A restore, forfeit or second call while it
 * is owed duplicates and resurrects nothing.
 *
 * The pty-host is stubbed (no kaval, no fork): `buildTerminalSpawnInput` hands
 * the REAL `composeSpawnInput` the layer padi resolved and records the env it
 * composed. Everything on padi's side of that seam is the real code:
 * `restoreAfterOwnRestart` → `restoreSession` → `respawnActive` →
 * `restoreSpawn` → `registerActiveAndSpawn` → `newTerminalLayer`. A push is
 * the `agentDistro` cell's own wire `set`, wired as padi serves it.
 */

import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DeliveredProfile } from "@kolu/agent-distro/landing";
import {
  type AgentDistroSetting,
  DEFAULT_AGENT_DISTRO_SETTING,
} from "@kolu/agent-distro/schema";
import { builtProfileFiles } from "@kolu/agent-distro/testing";
import {
  LOCAL_LOCATION,
  padiSurface,
  type SavedActiveTerminal,
  type SavedSession,
} from "@kolu/padi-client/surface";
import {
  type CellStore,
  cellHandlers,
  inMemoryChannel,
} from "@kolu/surface/server";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetAgentDistroPushForTest,
  agentDistroSettingStore,
  assessAgentDistro,
  onAgentDistroReport,
} from "../agentDistro/agentDistro.ts";
import {
  __setAgentDistroBakeForTest,
  type AgentDistroBake,
} from "../agentDistro/bake.ts";
import {
  __resetAgentDistroDeliveriesForTest,
  landDelivery,
} from "../agentDistro/deliveries.ts";
import { setDaemonProcessId } from "../koluRoot.ts";
import {
  __resetPadiSurfaceCtxForTest,
  noopPadiSurfaceCtxForTest,
  setPadiSurfaceCtx,
} from "../padiSurfaceCtx.ts";
import { buildPadiSurfaceDeps } from "../servePadi.ts";
import {
  fakeEndpoint,
  stubLog,
  testDiagnostics,
} from "../servePadi.testlib.ts";
import {
  getTerminal,
  terminalEntries,
  unregisterTerminal,
} from "../terminal-registry.ts";
import { getSavedSession, setSavedSession } from "./session.ts";
import {
  forfeitSession,
  restoreAfterOwnRestart,
  restoreSession,
} from "./sessionRestore.ts";

const calls = vi.hoisted(() => ({
  /** Every spawn, by terminal id, in order. */
  spawns: [] as string[],
  /** The env `composeSpawnInput` produced, per terminal id. */
  envs: {} as Record<string, Record<string, string>>,
  /** Bytes written into each PTY, in order. */
  writes: [] as string[],
}));

/** kolu's own tools dir — what `tools/0` is on a real host. */
const TOOLS = "/run/padi-test/tools/0";

vi.mock("../ptyHost/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ptyHost/index.ts")>();
  const { Effect } = await import("effect");
  const { emptySensorTaps } = await import(
    "../terminalEndpoint/sensorTaps.testlib.ts"
  );
  return {
    ...actual,
    buildTerminalSpawnInput: (args: {
      id: string;
      cwd?: string;
      agents?: Parameters<typeof actual.agentSpawnEnv>[0];
    }) =>
      Effect.sync(() => {
        const input = actual.composeSpawnInput(
          { id: args.id, cwd: args.cwd },
          {
            shell: "/bin/sh",
            home: "/home/test",
            platform: "linux",
            rcDir: "/run/kaval-test/rc",
          } as never,
          {
            kavalSocket: "/run/kaval-test/pty-host.sock",
            toolsPath: [TOOLS],
            ...(args.agents !== undefined
              ? { agents: actual.agentSpawnEnv(args.agents) }
              : {}),
            serverVersion: "9.9.9-test",
          },
        );
        calls.spawns.push(args.id);
        calls.envs[args.id] = input.env;
        return input;
      }),
    ptyHostClient: {
      surface: {
        terminal: {
          kill: () => Effect.void,
          list: () => Effect.sync(() => ({ entries: [] })),
          write: ({ data }: { data: string }) =>
            Effect.sync(() => {
              calls.writes.push(data);
            }),
          spawn: () => Effect.succeed({ pid: 9191, cwd: "/work/repo" }),
        },
        ...emptySensorTaps(),
      },
    },
  };
});

setDaemonProcessId(`own-restart-test-${randomUUID()}`);

const ID = "a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e5e5";
const JUSPAY = "github:juspay/skills";
const AGENTS_ON: AgentDistroSetting = { enabled: true, profiles: [JUSPAY] };

let root: string;
let savedStateHome: string | undefined;

const deliveredPackage = () => join(root, "store", "delivered-package");
const deliveredSet = () => ({
  bundle: deliveredPackage(),
  profiles: [juspay()],
});
const juspay = (): DeliveredProfile => ({
  reference: JUSPAY,
  name: "juspay",
  rev: "0123456789ab",
  path: join(root, "store", "profile-juspay"),
});

/** The files a delivered set is made of, on this host. */
function writeDeliveredFiles(): void {
  mkdirSync(join(deliveredPackage(), "bin"), { recursive: true });
  for (const [path, text] of Object.entries(
    builtProfileFiles(juspay().path, { name: "juspay", description: "" }),
  )) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

function bakeIn(state: string, floor?: string): AgentDistroBake {
  return {
    floor:
      floor === undefined ? undefined : { dir: floor, bin: join(floor, "bin") },
    plugins: "/p/plugin",
    stateDir: join(state, "agent-distro", "package"),
    historyFile: join(state, "agent-distro", "history.log"),
    landedFile: join(state, "kolu", "agent-distro-landed.json"),
    gcRootsDir: join(root, "home", "gcroots"),
  };
}

/** A baked padi whose host ALREADY holds the set for the juspay stack — the
 *  host a padi restart finds after an earlier delivery. */
function bakeWithSetLanded(): AgentDistroBake {
  const floor = join(root, "store", "floor-package");
  mkdirSync(join(floor, "bin"), { recursive: true });
  const floorLink = join(root, "floor");
  symlinkSync(floor, floorLink);
  writeDeliveredFiles();
  const b = bakeIn(join(root, "state"), floorLink);
  landDelivery(b, deliveredSet());
  return b;
}

/** A remote host's bake: no floor, and nothing landed yet. */
function bakeWithNothingLanded(): AgentDistroBake {
  writeDeliveredFiles();
  return bakeIn(join(root, "state-empty"));
}

/** kolu-server's push: the wire `set` of the `agentDistro` cell, served from
 *  the deps padi's surface is built from (`buildPadiSurfaceDeps`) with the
 *  spec's own `equals` — the cell's real order (`onMutate`, the dedup,
 *  `onWrite`, the store write), and the real wiring of its hooks. */
function push(next: AgentDistroSetting): void {
  const cell = buildPadiSurfaceDeps({
    endpoint: fakeEndpoint,
    log: stubLog,
    diagnostics: testDiagnostics,
    startedAt: 0,
    commit: "",
    lifetime: { kind: "forever" },
    stateRoot: join(root, "padi-state"),
  }).cells?.agentDistro as
    | {
        store: CellStore<AgentDistroSetting>;
        onMutate?: (
          patch: AgentDistroSetting,
          current: AgentDistroSetting,
        ) => void;
        onWrite?: (next: AgentDistroSetting) => void;
      }
    | undefined;
  if (cell === undefined) throw new Error("padi deps must serve agentDistro");
  const handlers = cellHandlers(padiSurface.descriptors.cells.agentDistro, {
    store: cell.store,
    bus: inMemoryChannel<AgentDistroSetting>(),
    equals: padiSurface.spec.cells.agentDistro.equals,
    onMutate: cell.onMutate,
    onWrite: cell.onWrite,
  });
  Effect.runSync(handlers.set(next));
}

/** The saved record of a terminal that was running omp with agents on its
 *  PATH. */
const savedOmpTerminal = (): SavedActiveTerminal =>
  ({
    git: { kind: "none" },
    pr: { kind: "absent" },
    location: LOCAL_LOCATION,
    id: ID,
    state: "active",
    cwd: "/work/repo",
    lastActivityAt: 1,
    promptedAt: 1,
    agents: deliveredSet(),
    restoreTarget: {
      kind: "exact",
      agent: {
        kind: "omp",
        sessionId: "ses_ownRestartTestConversation",
        resumeRef: "/home/test/.omp/agent/sessions/x/ses_ownRestartTest.jsonl",
      },
      argv: ["--model", "sonnet"],
    },
  }) as SavedActiveTerminal;

const saved = (): SavedSession => ({
  terminals: [savedOmpTerminal()],
  activeTerminalId: ID,
  savedAt: 1,
});

const RESUME_LINE = /^omp --resume .* --model sonnet\r$/;

/** A padi ctx whose `session` cell round-trips. */
function sessionBackedPadiCtx(): ReturnType<typeof noopPadiSurfaceCtxForTest> {
  const base = noopPadiSurfaceCtxForTest();
  let session: SavedSession | null = null;
  return {
    ...base,
    cells: new Proxy({} as never, {
      get: (_t, name) =>
        name === "session"
          ? {
              get: () => session,
              set: (v: SavedSession | null) => {
                session = v;
              },
              patch: () => {},
            }
          : (base.cells as Record<string, unknown>)[name as string],
    }),
  } as ReturnType<typeof noopPadiSurfaceCtxForTest>;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const state = () => getTerminal(ID)?.meta.state;

function activeMeta() {
  const entry = getTerminal(ID);
  if (entry?.meta.state !== "active") throw new Error("expected active");
  return entry.meta;
}

/** Restored with agents: the record stamped, the package's `bin` on the
 *  tools path and on PATH, the plugins and profile set, and the agent's
 *  conversation resumed — once. */
function expectRestoredWithAgents(): void {
  expect(activeMeta().agents?.bundle).toBe(deliveredPackage());
  const env = calls.envs[ID];
  expect(env?.KOLU_TERMINAL_TOOLS_PATH).toBe(
    `${TOOLS}:${join(deliveredPackage(), "bin")}`,
  );
  expect(env?.PATH?.split(":").slice(0, 2)).toEqual([
    TOOLS,
    join(deliveredPackage(), "bin"),
  ]);
  expect(env?.AGENT_DISTRO_PLUGINS).toBe("/p/plugin");
  expect(env?.AI_PROFILE).toBe(juspay().path);
  expect(calls.spawns).toEqual([ID]);
  expect(calls.writes).toEqual([expect.stringMatching(RESUME_LINE)]);
}

/** Owed: the saved active is listed parked, nothing spawned or typed. */
function expectOwed(): void {
  expect(state()).toBe("parked");
  expect(calls.spawns).toEqual([]);
  expect(calls.writes).toEqual([]);
}

beforeEach(() => {
  setPadiSurfaceCtx(sessionBackedPadiCtx());
  root = realpathSync(mkdtempSync(join(tmpdir(), "own-restart-")));
  savedStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(root, "state");
  __setAgentDistroBakeForTest(bakeWithSetLanded());
  calls.spawns = [];
  calls.envs = {};
  calls.writes = [];
});

afterEach(async () => {
  await settle();
  for (const id of [...terminalEntries()].map(([id]) => id))
    unregisterTerminal(id);
  rmSync(root, { recursive: true, force: true });
  if (savedStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = savedStateHome;
  __setAgentDistroBakeForTest(undefined);
  __resetAgentDistroDeliveriesForTest();
  __resetAgentDistroPushForTest();
  agentDistroSettingStore.set(DEFAULT_AGENT_DISTRO_SETTING);
  __resetPadiSurfaceCtxForTest();
});

describe("restoreAfterOwnRestart before kolu-server has pushed the Agents setting", () => {
  it("parks every saved active and spawns nothing", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    await settle();
    expectOwed();
  });

  it("the cell's first `set`, turning agents on, restores with the agents on PATH and the conversation resumed", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    await settle();
    expectOwed();

    push(AGENTS_ON);
    await settle();
    expectRestoredWithAgents();
  });

  it("the cell's first `set` equal to the default (agents off) counts: restored as a plain shell, resume line still typed", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    await settle();
    expectOwed();

    push(DEFAULT_AGENT_DISTRO_SETTING);
    await settle();
    expect(activeMeta().agents).toBeUndefined();
    const env = calls.envs[ID];
    expect(env?.KOLU_TERMINAL_TOOLS_PATH).toBe(TOOLS);
    expect(env?.AGENT_DISTRO_PLUGINS).toBeUndefined();
    expect(env?.AI_PROFILE).toBeUndefined();
    expect(calls.spawns).toEqual([ID]);
    expect(calls.writes).toEqual([expect.stringMatching(RESUME_LINE)]);
  });
});

describe("restoreAfterOwnRestart while the setting's set is not on the host", () => {
  beforeEach(() => {
    __setAgentDistroBakeForTest(bakeWithNothingLanded());
  });

  it("waits while the host is undelivered, and restores with agents once the set lands", async () => {
    push(AGENTS_ON);
    expect(assessAgentDistro(AGENTS_ON).kind).toBe("undelivered");
    setSavedSession(saved());
    restoreAfterOwnRestart();
    await settle();
    expectOwed();

    onAgentDistroReport({ kind: "delivering", profiles: [JUSPAY] });
    await settle();
    expectOwed();

    onAgentDistroReport({ kind: "landed", set: deliveredSet() });
    await settle();
    expectRestoredWithAgents();
  });

  it("a delivery that fails leaves the terminals parked for the card, and a later landing restores them", async () => {
    push(AGENTS_ON);
    setSavedSession(saved());
    restoreAfterOwnRestart();
    onAgentDistroReport({
      kind: "failed",
      profiles: [JUSPAY],
      message: "the build failed",
    });
    expect(assessAgentDistro(AGENTS_ON).kind).toBe("error");
    await settle();
    expectOwed();

    onAgentDistroReport({ kind: "landed", set: deliveredSet() });
    await settle();
    expectRestoredWithAgents();
  });
});

describe("restoreAfterOwnRestart once the setting is known", () => {
  it("restores in the same tick, as it always did", async () => {
    push(AGENTS_ON);
    await settle();
    setSavedSession(saved());
    restoreAfterOwnRestart();
    expect(state()).toBe("active");
    await settle();
    expectRestoredWithAgents();
  });
});

describe("restoreAfterOwnRestart on a padi built without the agent package", () => {
  it("has nothing to wait for: restored in the same tick with nothing pushed", async () => {
    __setAgentDistroBakeForTest(null);
    setSavedSession(saved());
    restoreAfterOwnRestart();
    expect(state()).toBe("active");
    await settle();
    expect(activeMeta().agents).toBeUndefined();
    expect(calls.envs[ID]?.KOLU_TERMINAL_TOOLS_PATH).toBe(TOOLS);
    expect(calls.envs[ID]?.AGENT_DISTRO_PLUGINS).toBeUndefined();
    expect(calls.spawns).toEqual([ID]);
    expect(calls.writes).toEqual([expect.stringMatching(RESUME_LINE)]);
  });
});

describe("an owed restore against the other session verbs", () => {
  it("the card's Restore restores now, and the push afterwards spawns nothing more", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    await restoreSession();
    await settle();
    expect(state()).toBe("active");
    expect(calls.spawns).toEqual([ID]);

    push(AGENTS_ON);
    await settle();
    expect(calls.spawns).toEqual([ID]);
    expect(calls.writes).toHaveLength(1);
  });

  it("a forfeit discards the session, and the push afterwards brings nothing back", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    forfeitSession(join(root, "padi-state"));
    expect(getTerminal(ID)).toBeUndefined();
    expect(getSavedSession()).toBeNull();

    push(AGENTS_ON);
    await settle();
    expect(getTerminal(ID)).toBeUndefined();
    expect(calls.spawns).toEqual([]);
    expect(calls.writes).toEqual([]);
  });

  it("a second call while owed adds nothing: one restore after the push", async () => {
    setSavedSession(saved());
    restoreAfterOwnRestart();
    restoreAfterOwnRestart();
    await settle();
    expectOwed();
    expect([...terminalEntries()].map(([id]) => id)).toEqual([ID]);

    push(AGENTS_ON);
    await settle();
    expectRestoredWithAgents();
  });
});

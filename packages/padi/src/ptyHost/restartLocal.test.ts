/**
 * The in-app **Restart kaval** path (`restartLocalDaemon` → capture → drain →
 * recycle → reattach/park) must NOT lose the session — the zest regression.
 *
 * The trace from the deployed diagnostic build: the drain (`killAllTerminals` → the
 * PTYs exit → `notifyDirty`) arms the 500 ms autosave; it fires in the
 * drain→park GAP (the daemon recycle), when the registry is empty AND no parked
 * entries exist yet — so the `hasParkedTerminals()` guard is inert and
 * `saveSession([])` nulls the just-captured session before park runs; park then reads
 * null and no-ops. Session lost.
 *
 * This drives the REAL `restartLocalDaemon` (via `__setEndpointForTest`, a fake
 * daemon standing in for the recycle) with the REAL `AutosaveGate` loop and
 * the REAL `terminals:dirty` channel, and lets the autosave timer actually fire in
 * the drain→park window. The interleave is the whole bug, so it is pinned
 * explicitly (the recycle gap outlasts the 500 ms autosave).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger as silentLog } from "@kolu/log/loggerStubs.testutil";
import type {
  AuthoredActiveTerminal,
  PadiRoster,
  SavedActiveTerminal,
  SavedSession,
} from "@kolu/padi-client/surface";
import { KavalNotReplaced, LOCAL_LOCATION } from "@kolu/padi-client/surface";
import {
  destructiveRecycleSteps,
  recycle,
} from "@kolu/surface-daemon-supervisor";
import { createEndpointForKoluTest as createEndpoint } from "@kolu/surface-daemon-supervisor/createEndpoint.kolu.testlib";
import type { TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { Cause, Effect, Exit, Stream } from "effect";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createFleetGate,
  setServingFleetGate,
} from "../attention/fleetGate.ts";
import { setAgentToolsLinkDirs } from "../agentToolsBake.ts";
import { setDaemonProcessId } from "../koluRoot.ts";
import {
  __resetPadiSurfaceCtxForTest,
  noopPadiSurfaceCtxForTest,
  setPadiSurfaceCtx,
} from "../padiSurfaceCtx.ts";
import { terminalsDirtyChannel } from "../publisher.ts";
import {
  cancelPendingAutosave,
  captureFinalSession,
  initAutosaveGate,
  unfreezeAutosave,
} from "../session/autosaveGate.ts";
import {
  getSavedSession,
  saveActiveTerminalId,
  saveSession,
  setSavedSession,
  setSavedSessionFromSnapshot,
} from "../session/session.ts";
import {
  type ActiveTerminalProcess,
  getTerminal,
  hasParkedTerminals,
  registerTerminal,
  terminalEntries,
  terminalIds,
  unregisterTerminal,
} from "../terminal-registry.ts";
import { seedSleepingTerminal } from "../terminalEndpoint/local.ts";
import { parkSavedSession } from "../terminalEndpoint/reattach.ts";
import { snapshotSession } from "../terminals.ts";
import type { SurfaceDispatch } from "@kolu/surface/link";
import { setLocalSocketPath } from "./daemonStatus.ts";
import { __setEndpointForTest, setSpawnServerVersion } from "./index.ts";
import { restartLocalDaemon } from "./restartLocal.ts";

setDaemonProcessId("restartlocal-test-server");
// The boot facts every spawn's input reads — the restore spawns for real here.
setSpawnServerVersion("9.9.9-test");
setAgentToolsLinkDirs([]);

const A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const S_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Every id the fake daemon was asked to spawn, in order — reset per test. */
const spawned: string[] = [];
/** How many times the fake daemon was told to kill every terminal (the drain). */
let killAllCalls = 0;

// The restart's autosave freeze, observed: the real gate, with `freezeAutosave`
// counted on its way through.
const freezes = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../session/autosaveGate.ts", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../session/autosaveGate.ts")>();
  return {
    ...real,
    freezeAutosave: (...args: Parameters<typeof real.freezeAutosave>) => {
      freezes.calls += 1;
      return real.freezeAutosave(...args);
    },
  };
});

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Let the restore's background spawns settle (their RPC answers, then their
 *  sensor install), so a test reads what the restore ended on. A real delay,
 *  like the rest of this file: the restore runs behind the restart the test
 *  awaits, and exposes no promise of its own to await. */
const spawnsSettled = () => delay(20);

function activeMeta(): AuthoredActiveTerminal {
  return {
    state: "active",
    location: LOCAL_LOCATION,
    lastActivityAt: 1,
    promptedAt: null,
  };
}
function activeSnapshot(cwd: string): TerminalSnapshot {
  return {
    cwd,
    git: { kind: "none" },
    pr: { kind: "absent" },
    agent: null,
    foreground: null,
    ports: { status: "unknown" },
    program: null,
  };
}
function seedActive(id: string, cwd: string): void {
  registerTerminal(id, {
    info: { id, pid: 1 },
    meta: activeMeta(),
    snapshot: activeSnapshot(cwd),
    handle: {} as ActiveTerminalProcess["handle"],
  });
}

/** One saved ACTIVE record — the on-disk shape a restore card offers, and what
 *  `parkSavedSession` stands up as a parked entry. */
function savedActiveRec(id: string, cwd: string): SavedActiveTerminal {
  return {
    id,
    state: "active",
    cwd,
    lastActivityAt: 5,
    promptedAt: null,
    restoreTarget: { kind: "none" },
    git: { kind: "none" },
    pr: { kind: "absent" },
    location: LOCAL_LOCATION,
  };
}

/** A padi ctx whose `session` cell is a real in-memory store so
 *  capture/park/autosave round-trip; every other member no-op. */
function sessionBackedCtx(): ReturnType<typeof noopPadiSurfaceCtxForTest> {
  const b = noopPadiSurfaceCtxForTest();
  let session: SavedSession | null = null;
  return {
    ...b,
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
          : (b.cells as Record<string, unknown>)[name as string],
    }),
  } as ReturnType<typeof noopPadiSurfaceCtxForTest>;
}

const epTmpDirs: string[] = [];
const epServers: Server[] = [];

/**
 * A genuine createEndpoint standing in for the daemon recycle. Its `ensure()`
 * (the recycle) OUTLASTS the 500 ms autosave — timing via the driver.spawn seam
 * (second spawn delays). No forged binds (F12). The held client's killAll
 * publishes terminals:dirty so the drain arms autosave.
 *
 * No live gate pid is written, so recycle never SIGTERMs this vitest process and
 * no sleep child is needed (daemon-test-gate hygiene). What makes the restart
 * take the free→spawn path is the fake's listener being CLOSED before the
 * restart runs, exactly as a reaped daemon's socket stops accepting: the
 * restart's proof and its kill both find a free socket, and the recycle spawns
 * (the window this whole fixture exists to open). A real recycle gets a free
 * socket from reaping the gate holder; this fake writes no gate, so it closes
 * the socket itself. The held connection is the fake's own dispatch, so the
 * drain still reaches it. Left serving, an in-process listener is a compatible
 * daemon no gate names whose pid this spec cannot read — a restart refuses it,
 * which is what `daemonStaysUp` and `daemonAppearsAtDrain` pin.
 */
async function realEndpoint(
  recycleMs: number,
  opts: {
    /** The daemon keeps serving across the drain — what a refused restart meets. */
    daemonStaysUp?: boolean;
    /** The socket is free when the restart's proof looks, and a daemon that
     *  cannot be proven replaceable is serving it by the time the kill's own
     *  proof does: the drain itself brings it up. A refusal AFTER the drain. */
    daemonAppearsAtDrain?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "restart-local-ep-"));
  epTmpDirs.push(dir);
  const socketPath = join(dir, "k.sock");
  // What boot records before any spawn reads it: a restore's spawn input names
  // the kaval socket its terminals talk to.
  setLocalSocketPath(socketPath);
  // `system.info` is what a spawn's input is composed against.
  const info = { shell: "/bin/sh", home: dir, platform: "linux", rcDir: dir };
  const gatePath = join(dir, "k.pid");
  let spawnN = 0;

  const listen = async (): Promise<void> => {
    // Close prior server if re-spawning at the same path.
    for (const s of epServers.splice(0)) {
      try {
        s.close();
      } catch {
        // already closed
      }
    }
    try {
      rmSync(socketPath, { force: true });
    } catch {
      // absent
    }
    const s = createServer((c) => c.on("error", () => {}));
    epServers.push(s);
    await new Promise<void>((resolve, reject) => {
      s.once("error", reject);
      s.listen(socketPath, () => resolve());
    });
    // Leave the gate empty: free→spawn path only (no SIGTERM of a holder).
  };

  // The drain reaches this fake through `ptyHostClient`, which is ONE face over
  // the current connection's DISPATCH — so the fake answers by member tag rather
  // than by handing back a nested object. `killAll` is the drain; `spawn` is the
  // restore kolu runs by itself once the fresh daemon is up, answered with the
  // pid of a PTY that is never anything but there (its taps stay silent). Any
  // other member is an unscripted call and dies loudly.
  const makeDispatch = (): SurfaceDispatch => ({
    unary: (tag, payload) => {
      if (tag.endsWith("terminal/killAll")) return Effect.promise(killAll);
      if (tag.endsWith("system/info")) return Effect.succeed(info);
      if (tag.endsWith("terminal/spawn")) {
        const input = payload as { readonly id: string; readonly cwd: string };
        spawned.push(input.id);
        return Effect.succeed({
          id: input.id,
          pid: 5000 + spawned.length,
          cwd: input.cwd,
        });
      }
      return Effect.die(new Error(`unscripted member ${tag}`));
    },
    stream: () => Stream.never,
  });

  const killAll = async () => {
    killAllCalls += 1;
    // The PTYs die with the daemon → a genuine dirty arms the autosave.
    terminalsDirtyChannel.publish({});
    if (opts.daemonAppearsAtDrain) await listen();
    return { killed: 2 };
  };

  const ep = createEndpoint({
    hostId: "local-kaval-test",
    home: { dir, gatePath, socketPath },
    policy: {
      capability: "not-drainable" as const,
      baked: {
        contractVersion: "test",
        build: { kind: "off-nix" as const },
      },
      onContractSkew: { kind: "recycle" as const },
      onBuildMismatch: { kind: "nudge-human" as const },
    },
    probe: () => Effect.succeed(null),
    driver: {
      spawn: Effect.promise(async () => {
        spawnN += 1;
        // First spawn warms the endpoint; subsequent ensure (recycle) is the gap.
        if (spawnN > 1) await delay(recycleMs);
        await listen();
      }),
    },
    connect: () =>
      Effect.promise(async () => ({
        // The spine's per-dial typed face is unused by the restart path (every
        // call the drain makes goes through `ptyHostClient`, i.e. the metadata
        // dispatch below), so the fake connection carries an empty one.
        client: {},
        identity: { staleKey: "", navigableCommit: "" },
        startedAt: Date.now(),
        metadata: {
          contractVersion: "test",
          pid: 4242,
          dispatch: makeDispatch(),
        },
        dispose: () => {},
        onClose: () => {},
      })),
    log: silentLog,
    onStatus: () => {},
    socketReadyMs: 200,
    socketPollMs: 5,
    adoptConnectAttempts: 1,
    adoptConnectRetryMs: 1,
  });

  // Warm so current() is held before restart (drain's killAll needs it).
  await Effect.runPromise(recycle(ep, destructiveRecycleSteps()));
  if (!opts.daemonStaysUp) {
    // Nothing serves the socket when the restart's proof looks (see above).
    for (const s of epServers.splice(0)) s.close();
    rmSync(socketPath, { force: true });
  }
  // Minimal client shape for the restart path; production Endpoint is wider.
  // biome-ignore lint/suspicious/noExplicitAny: test stand-in for recycle timing
  return ep as any;
}

// When set (by the ordering test), every autosave-callback evaluation records the
// terminal count `snapshotSession()` returned at that instant — so we can PROVE the
// autosave actually fired in the empty-registry (snapshot=0) drain→park window, not
// that the test passed because the timer never fired.
let autosaveEvals: number[] | null = null;

beforeAll(() => {
  // One real autosave loop for the whole file (module-level subscription). The
  // callback calls this every time it fires (for its diagnostic log), BEFORE the
  // freeze/parked guards, so recording here observes the fire regardless of skip.
  initAutosaveGate({
    snapshot: () => {
      const s = snapshotSession();
      if (autosaveEvals) autosaveEvals.push(s.terminals.length);
      return s;
    },
    isRestorePending: hasParkedTerminals,
    orphanedParkedIds: () => [],
    persist: saveSession,
    persistFinal: setSavedSessionFromSnapshot,
    persistActiveId: saveActiveTerminalId,
  });
});

beforeEach(async () => {
  autosaveEvals = null;
  spawned.length = 0;
  killAllCalls = 0;
  freezes.calls = 0;
  cancelPendingAutosave();
  setPadiSurfaceCtx(sessionBackedCtx());
  seedActive(A_ID, "/a");
  seedActive(B_ID, "/b");
  __setEndpointForTest(await realEndpoint(700));
});

afterEach(async () => {
  unfreezeAutosave();
  cancelPendingAutosave();
  await delay(0);
  for (const [id] of [...terminalEntries()]) unregisterTerminal(id);
  __resetPadiSurfaceCtxForTest();
  for (const s of epServers.splice(0)) s.close();
  for (const d of epTmpDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
});

afterAll(() => {
  cancelPendingAutosave();
});

describe("restartLocalDaemon — a REFUSED restart", () => {
  it("refused before anything is touched: no terminal killed or spawned, no autosave freeze, the roster never settling — and it says the terminals are untouched", async () => {
    // A daemon that stays up and cannot be proven replaceable (this endpoint's
    // spec has no way to read the daemon's own pid): the restart's proof refuses
    // before `capture`.
    __setEndpointForTest(await realEndpoint(0, { daemonStaysUp: true }));
    spawned.length = 0;
    freezes.calls = 0;
    const rosters: PadiRoster[] = [];
    const gate = createFleetGate({
      publish: (roster) => rosters.push(roster),
      census: terminalIds,
    });
    setServingFleetGate(gate);
    try {
      gate.establish();
      const exit = await Effect.runPromiseExit(restartLocalDaemon());

      expect(Exit.isFailure(exit)).toBe(true);
      if (!Exit.isFailure(exit)) return;
      const err = Cause.squash(exit.cause);
      expect(err).toBeInstanceOf(KavalNotReplaced);
      expect(err).toMatchObject({
        reason: "no-self-report",
        terminals: "untouched",
      });
      await spawnsSettled();
      expect(killAllCalls).toBe(0);
      expect(spawned).toEqual([]);
      expect(freezes.calls).toBe(0);
      expect(rosters.some((r) => r.kind === "settling")).toBe(false);
      // The two terminals were never touched: the same live entries as before.
      expect(getTerminal(A_ID)?.meta.state).toBe("active");
      expect(getTerminal(B_ID)?.meta.state).toBe("active");
    } finally {
      setServingFleetGate(null);
      gate.dispose();
    }
  });

  it("refused after the drain: the captured terminals are started again on the daemon that kept running, and the autosave freeze is released", async () => {
    __setEndpointForTest(await realEndpoint(0, { daemonAppearsAtDrain: true }));
    spawned.length = 0;

    const exit = await Effect.runPromiseExit(restartLocalDaemon());

    expect(Exit.isFailure(exit)).toBe(true);
    if (!Exit.isFailure(exit)) return;
    const err = Cause.squash(exit.cause);
    expect(err).toBeInstanceOf(KavalNotReplaced);
    expect(err).toMatchObject({
      reason: "no-self-report",
      terminals: "restarted",
    });
    await spawnsSettled();
    expect(killAllCalls).toBe(1);
    // The drain cleared them; the refusal put them back, each under its own id.
    expect(getTerminal(A_ID)?.meta.state).toBe("active");
    expect(getTerminal(B_ID)?.meta.state).toBe("active");
    expect([...spawned].sort()).toEqual([A_ID, B_ID].sort());
    expect(hasParkedTerminals()).toBe(false);
    // The restart's lease is gone: the gate decides on its own terms again.
    expect(captureFinalSession("refused-restart test").kind).not.toBe("frozen");
  });
});

describe("restartLocalDaemon — the in-app Restart kaval path must not lose the session", () => {
  it("preserves the captured session across the drain→recycle→restore window (autosave fires in the gap)", async () => {
    // 2 live terminals; the restart captures them, drains (arming the autosave with an
    // empty registry), recycles (the autosave fires here), then restores.
    await Effect.runPromise(restartLocalDaemon());
    await spawnsSettled();

    // The saved session must SURVIVE the restart — on the current head the autosave
    // fires in the drain→restore gap with snapshot=0 and nulls it before the restore.
    expect(getSavedSession()?.terminals.length).toBe(2);
    // …and kolu restored it by itself: each terminal live again under its own id.
    expect(getTerminal(A_ID)?.meta.state).toBe("active");
    expect(getTerminal(B_ID)?.meta.state).toBe("active");
  });

  it("ORDERING GUARD: the autosave DOES fire in the empty-registry (snapshot=0) drain→park window, and the freeze keeps the session unnulled", async () => {
    autosaveEvals = [];
    await Effect.runPromise(restartLocalDaemon());

    // The interleave is REAL, not skipped by luck: the autosave callback fired during
    // the restart with an EMPTY registry (snapshot=0) — the exact drain→park window
    // the freeze exists to cover. If a refactor reordered park before drain, or made
    // the recycle shorter than the 500ms autosave, this window would not be hit and
    // this assertion would fail.
    expect(autosaveEvals).toContain(0);
    // And DESPITE the autosave firing on that empty registry, the freeze kept the
    // session intact for the restore. Drop the freeze and this (and the test above)
    // go red.
    await spawnsSettled();
    expect(getSavedSession()?.terminals.length).toBe(2);
    expect(getTerminal(A_ID)?.meta.state).toBe("active");
    expect(getTerminal(B_ID)?.meta.state).toBe("active");
  });

  it("NO-SHRINK: a restart with a restore ALREADY pending (parked) + a live terminal preserves the UNION (N+1), never the shrunken 1-record blob", async () => {
    // Rebuild the precondition from scratch — the beforeEach's two live actives are
    // not part of this scenario.
    for (const [id] of [...terminalEntries()]) unregisterTerminal(id);

    // Restore PENDING: two saved ACTIVE records on disk, stood up as two PARKED
    // registry entries — exactly what padi's boot/park produces while a restore
    // card is showing (`snapshotSession` deliberately EXCLUDES the parked pair).
    const P1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const P2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    setSavedSession({
      terminals: [
        savedActiveRec(P1, "/pending-1"),
        savedActiveRec(P2, "/pending-2"),
      ],
      activeTerminalId: null,
      savedAt: 1,
    });
    parkSavedSession(); // seed the two parked entries from that saved session
    expect(getTerminal(P1)?.meta.state).toBe("parked");
    expect(getTerminal(P2)?.meta.state).toBe("parked");

    // The user then creates ONE fresh live terminal (create no longer forfeits the
    // parked set — PATH B): the restore stays pending AND a live terminal exists.
    seedActive(A_ID, "/live");
    // The parked-excluding snapshot names ONLY the live terminal — the shrink hazard.
    expect(snapshotSession().terminals.map((t) => t.id)).toEqual([A_ID]);

    // Restart kaval: capture MERGES (2 pending ∪ 1 live = 3), drain clears the
    // registry, and the restore re-seeds all 3 from the merged blob.
    await Effect.runPromise(restartLocalDaemon());
    await spawnsSettled();

    // No shrink: the saved blob holds ALL three — the two pending PLUS the live one
    // — not the 1-record blob an un-merged capture would have written (which
    // parkSavedSession would then read, dropping the two pending terminals forever).
    expect(
      getSavedSession()
        ?.terminals.map((t) => t.id)
        .sort(),
    ).toEqual([P1, P2, A_ID].sort());
    // …and the restore brought back exactly those three, live, with none parked.
    const liveIds = [...terminalEntries()]
      .filter(([, e]) => e.meta.state === "active")
      .map(([id]) => id)
      .sort();
    expect(liveIds).toEqual([P1, P2, A_ID].sort());
    expect(hasParkedTerminals()).toBe(false);
  });

  it("restores BY ITSELF: every captured terminal is live under its own id, a sleeper stays dormant, and no roster ever drops one", async () => {
    seedSleepingTerminal({
      id: S_ID,
      state: "sleeping",
      sleptAt: 3,
      cwd: "/slept",
      lastActivityAt: 3,
      promptedAt: null,
      git: { kind: "none" },
      pr: { kind: "absent" },
      location: LOCAL_LOCATION,
    });
    const rosters: PadiRoster[] = [];
    const gate = createFleetGate({
      publish: (roster) => rosters.push(roster),
      census: terminalIds,
    });
    setServingFleetGate(gate);
    try {
      gate.establish();
      await Effect.runPromise(restartLocalDaemon());
      await spawnsSettled();

      expect(getTerminal(A_ID)?.meta.state).toBe("active");
      expect(getTerminal(B_ID)?.meta.state).toBe("active");
      expect(getTerminal(S_ID)?.meta.state).toBe("sleeping");
      expect(hasParkedTerminals()).toBe(false);
      // A sleeper comes back dormant: nothing was spawned for it.
      expect([...spawned].sort()).toEqual([A_ID, B_ID].sort());
      // The drain empties the registry while the roster SETTLES; every roster
      // published as established holds every captured id.
      const established = rosters.filter((r) => r.kind === "established");
      expect(established.length).toBeGreaterThan(0);
      for (const roster of established)
        expect(roster.ids).toEqual(expect.arrayContaining([A_ID, B_ID, S_ID]));
    } finally {
      setServingFleetGate(null);
      gate.dispose();
    }
  });
});

/**
 * The daemon skeleton's lifecycle — driven entirely in-process, no real signals
 * and no forked children: the gate short-circuit, the serve→abort path, the
 * idle-timeout path, and the readiness hook. (A real spawned `kaval` over its
 * socket is exercised in kaval's e2e; this pins the mechanism in isolation,
 * including the `idleTimeout` lifetime that kaval itself never uses — the proof
 * the skeleton is parameterized, not a single program's internals.)
 */

import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertDaemonSpawnAllowed,
  describeDaemon,
} from "@kolu/daemon-test-gate";
import { defineSurface } from "@kolu/surface/define";
import { implementSurface } from "@kolu/surface/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type DaemonSpec,
  daemonExitCode,
  daemonLifetimeFromEnv,
  daemonMain as daemonMainCore,
  lifetimeInfo,
} from "./daemonMain.ts";
import type { Logger } from "./logger.ts";
import {
  isHolderLive,
  liveHolderPid,
  type ReadProcessIdentity,
  socketServeState,
} from "./pidGate.ts";
import { DAEMON_BIND_PID_ENV } from "./runTie.ts";

const SELF_IDENTITY = { pid: process.pid, startUnixUs: 1_000_000 };
const startTime = (pid: number) => pid * 1_000;
/** A stand-in for osfacts: this process is {@link SELF_IDENTITY}, any other
 *  live pid started at {@link startTime}, a gone pid resolves to nothing. */
const readIdentity: ReadProcessIdentity = (pid) =>
  pid === process.pid
    ? SELF_IDENTITY
    : isHolderLive(pid)
      ? { pid, startUnixUs: startTime(pid) }
      : undefined;
const daemonMain = (
  spec: Omit<DaemonSpec, "processIdentity" | "readProcessIdentity">,
  readProcessIdentity: ReadProcessIdentity = readIdentity,
) =>
  daemonMainCore({
    ...spec,
    processIdentity: SELF_IDENTITY,
    readProcessIdentity,
  });

/** The supervisor's read, composed from the shared primitives: the live
 *  holder's pid, or `undefined` (absent, malformed, or stale). */
function liveHolder(gatePath: string): number | undefined {
  return liveHolderPid(gatePath, readIdentity);
}

const silentLog: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

// No RPC is made in these tests — the spine only has to hand a real
// `{ group, handlers }` pair to the listener — so the smallest honest surface
// stands in: one with no members at all, which still mints (and binds) the three
// reserved `system/*` tags. A real runtime rather than a cast: `serveOverUnixSocket`
// builds its serving layer from these values, so a stub would only prove that
// nothing dialled.
const served = implementSurface(defineSurface({}), {});
const noSurface = { group: served.group, handlers: served.handlers };

// The honest "no on-disk identity" anchor for tests exercising OTHER triggers:
// `undefined` means "not anchored right now", which never counts toward a reap.
const unanchored = (): undefined => undefined;

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
});

function liveChild(): ChildProcess & { pid: number } {
  assertDaemonSpawnAllowed("a short-lived liveness-probe child");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  children.push(child);
  if (child.pid === undefined) throw new Error("child failed to start");
  return child as ChildProcess & { pid: number };
}

/** A pid that is DEFINITELY gone: spawn a process, kill it, and await its exit so
 *  the reap is complete before the pid is handed back. */
async function deadPid(): Promise<number> {
  const child = liveChild();
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.kill("SIGKILL");
  await exited;
  return child.pid;
}

/** A fresh private (0700) dir with gate + socket paths under it. */
function paths(): {
  dir: string;
  gatePath: string;
  socketPath: string;
  home: { dir: string; gatePath: string; socketPath: string };
} {
  const dir = mkdtempSync(join(tmpdir(), "kaval-daemon-"));
  const gatePath = join(dir, "daemon.pid");
  const socketPath = join(dir, "daemon.sock");
  return {
    dir,
    gatePath,
    socketPath,
    home: { dir, gatePath, socketPath },
  };
}

describeDaemon("daemonMain", () => {
  it("yields to a live instance without serving (already-running)", async () => {
    const { home } = paths();
    const otherPid = liveChild().pid;
    writeFileSync(home.gatePath, `${otherPid}\n`);

    const exit = await daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
    });

    expect(exit).toEqual({ kind: "already-running", pid: otherPid });
    // It never bound a socket of its own.
    expect(existsSync(home.socketPath)).toBe(false);
  });

  it("serves, then shuts down on abort — releasing the gate and socket", async () => {
    const { home } = paths();
    const ac = new AbortController();
    // Arm-before-announce, pinned in-process: by the time `onReady` fires, the
    // shutdown triggers must ALREADY be installed — a supervisor that reacts to
    // the announcement by signaling must find the daemon signal-safe, never the
    // kernel-default-disposition window (`waitForShutdown` installs its handlers
    // synchronously BEFORE the announcement in `daemonMain`).
    const sigtermBaseline = process.listenerCount("SIGTERM");
    let sigtermAtReady: number | undefined;
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
      onReady: () => {
        sigtermAtReady = process.listenerCount("SIGTERM");
        ready();
      },
    });

    await readyP;
    expect(sigtermAtReady).toBe(sigtermBaseline + 1); // armed BEFORE announced
    expect(liveHolder(home.gatePath)).toBe(process.pid); // gate held while serving
    ac.abort();

    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
    expect(liveHolder(home.gatePath)).toBeUndefined(); // gate released
    expect(existsSync(home.socketPath)).toBe(false); // socket removed
  });

  it("a RUNTIME FAULT ends the tenure through the same teardown — reason `runtime-fault`, exit non-zero (#2101 G2)", async () => {
    // The fault arm exists so an owned surface-runtime death is a CRASH the
    // supervisor can see, not a zombie: the socket closes, the gate releases, and
    // the exit code says "that was not a graceful stop". Pre-#2101 there was no
    // arm at all — the daemon simply kept serving with a dead runtime behind it.
    const { home } = paths();
    const fault = new AbortController();
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
      faultSignal: fault.signal,
      onReady: () => ready(),
    });

    await readyP;
    expect(liveHolder(home.gatePath)).toBe(process.pid);
    fault.abort(); // what `armRuntimeFaultExit` does when `done` rejects

    const exit = await exitP;
    expect(exit).toEqual({ kind: "shutdown", reason: "runtime-fault" });
    // The orderly half — a respawn finds a clean rendezvous, not a stale socket
    // and a gate held by a dead pid.
    expect(liveHolder(home.gatePath)).toBeUndefined();
    expect(existsSync(home.socketPath)).toBe(false);
    // …and the loud half: the ONE shutdown reason that is not success.
    expect(daemonExitCode(exit)).toBe(1);
  });

  it("a runtime fault ALREADY faulted at arm time never announces readiness (a daemon whose runtime died mid-boot)", async () => {
    const { home } = paths();
    const fault = new AbortController();
    fault.abort();
    let announced = false;

    const exit = await daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
      faultSignal: fault.signal,
      onReady: () => {
        announced = true;
      },
    });

    expect(exit).toEqual({ kind: "shutdown", reason: "runtime-fault" });
    expect(announced).toBe(false);
    expect(liveHolder(home.gatePath)).toBeUndefined();
    expect(existsSync(home.socketPath)).toBe(false);
  });

  it("shuts down on continuous idleness (idleTimeout)", async () => {
    const { home } = paths();
    const exit = await daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "idleTimeout", ms: 30, isIdle: () => true },
      log: silentLog,
    });
    expect(exit).toEqual({ kind: "shutdown", reason: "idle" });
    expect(liveHolder(home.gatePath)).toBeUndefined();
  });

  it("does not time out while activity keeps it busy", async () => {
    const { home } = paths();
    let busy = true;
    const ac = new AbortController();
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "idleTimeout", ms: 20, isIdle: () => !busy },
      log: silentLog,
      signal: ac.signal,
      onReady: () => ready(),
    });

    await readyP;
    // Stay busy well past the idle window, then confirm it is still serving.
    await new Promise((r) => setTimeout(r, 80));
    expect(liveHolder(home.gatePath)).toBe(process.pid);
    busy = false; // now let it go idle
    expect(await exitP).toEqual({ kind: "shutdown", reason: "idle" });
  });

  it("shuts down within one poll tick of the watched pid dying (boundToPid)", async () => {
    const { home } = paths();
    const watched = liveChild();
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: {
        kind: "boundToPid",
        run: { pid: watched.pid, startUnixUs: startTime(watched.pid) },
        pollMs: 20,
      },
      log: silentLog,
      onReady: () => ready(),
    });

    await readyP;
    expect(liveHolder(home.gatePath)).toBe(process.pid); // serving while the run lives
    watched.kill("SIGKILL"); // the run dies

    expect(await exitP).toEqual({ kind: "shutdown", reason: "pid-gone" });
    expect(liveHolder(home.gatePath)).toBeUndefined(); // gate released
    expect(existsSync(home.socketPath)).toBe(false); // socket removed
  });

  it("shuts down when the watched pid comes to name another process (boundToPid, pid reuse)", async () => {
    // The field case: the run is gone but its number answers `kill(pid, 0)` —
    // the kernel handed it to another process, or a thread. The number stays
    // live here; only its start instant moves, which is all a reuse looks like.
    const { home } = paths();
    const watched = liveChild();
    let reused = false;
    const ready = Promise.withResolvers<void>();

    const exitP = daemonMain(
      {
        home,
        ...noSurface,
        anchor: unanchored,
        lifetime: {
          kind: "boundToPid",
          run: { pid: watched.pid, startUnixUs: startTime(watched.pid) },
          pollMs: 20,
        },
        log: silentLog,
        onReady: () => ready.resolve(),
      },
      (pid) =>
        reused && pid === watched.pid
          ? { pid, startUnixUs: startTime(pid) + 60_000_000 }
          : readIdentity(pid),
    );

    await ready.promise;
    expect(liveHolder(home.gatePath)).toBe(process.pid); // serving while the run lives
    reused = true; // the number now names a process that started a minute later
    expect(isHolderLive(watched.pid)).toBe(true);

    expect(await exitP).toEqual({ kind: "shutdown", reason: "pid-gone" });
    expect(liveHolder(home.gatePath)).toBeUndefined();
  });

  it("exits immediately when bound to an already-dead pid (boundToPid) — WITHOUT announcing readiness", async () => {
    const { home } = paths();
    let announced = 0;
    const exit = await daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      // A large poll would prove nothing here: the immediate check must fire
      // BEFORE the first tick, so a slow poll must not be able to mask it.
      lifetime: {
        kind: "boundToPid",
        run: { pid: await deadPid(), startUnixUs: 1 },
        pollMs: 60_000,
      },
      log: silentLog,
      // Shutdown won during arming, so the daemon was never meaningfully up:
      // announcing it would advertise an UNARMED process (the triggers
      // already stood down) — a readiness-triggered SIGTERM would take the
      // kernel's default disposition (exit 143) instead of the orderly path.
      onReady: () => {
        announced += 1;
      },
    });
    expect(exit).toEqual({ kind: "shutdown", reason: "pid-gone" });
    expect(announced).toBe(0);
    expect(liveHolder(home.gatePath)).toBeUndefined();
    expect(existsSync(home.socketPath)).toBe(false);
  });

  it("resolves an already-aborted external signal as a clean abort — WITHOUT announcing readiness", async () => {
    const { home } = paths();
    const ac = new AbortController();
    ac.abort(); // aborted before the daemon ever arms
    let announced = 0;
    const exit = await daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
      onReady: () => {
        announced += 1;
      },
    });
    expect(exit).toEqual({ kind: "shutdown", reason: "abort" });
    expect(announced).toBe(0);
    expect(liveHolder(home.gatePath)).toBeUndefined();
    expect(existsSync(home.socketPath)).toBe(false);
  });

  it("rejects a boundToPid lifetime with an invalid pid — releasing the gate (fail-fast at consumption)", async () => {
    // A direct caller can construct any `pid`; an out-of-range value must crash
    // loudly, NOT be swallowed by a liveness read into a clean "pid-gone" exit.
    for (const pid of [0, -1, 2.5, 2 ** 31]) {
      const { home } = paths();
      await expect(
        daemonMain({
          home,
          ...noSurface,
          anchor: unanchored,
          lifetime: { kind: "boundToPid", run: { pid, startUnixUs: 1 } },
          log: silentLog,
        }),
      ).rejects.toThrow(/boundToPid\.run\.pid/);
      // The gate + socket the daemon bound before the throw are released by the
      // `finally`, so a retry is never blocked.
      expect(liveHolder(home.gatePath)).toBeUndefined();
      expect(existsSync(home.socketPath)).toBe(false);
    }
  });

  it("disarms the lifetime when onReady throws — rejecting, releasing gate + socket, leaving no listeners", async () => {
    const { home } = paths();
    // Baselines BEFORE the call: the armed handlers must be gone afterwards, or
    // a test running many daemons accumulates SIGTERM/SIGINT listeners — the
    // exact leak `disarm` exists to prevent on this one non-resolving path.
    const baseline = {
      SIGTERM: process.listenerCount("SIGTERM"),
      SIGINT: process.listenerCount("SIGINT"),
    };
    const boom = new Error("announce failed");

    await expect(
      daemonMain({
        home,
        ...noSurface,
        anchor: unanchored,
        lifetime: { kind: "forever" },
        log: silentLog,
        onReady: () => {
          throw boom;
        },
      }),
    ).rejects.toBe(boom);

    // The `finally` released the real side effects…
    expect(liveHolder(home.gatePath)).toBeUndefined();
    expect(existsSync(home.socketPath)).toBe(false);
    // …and `disarm` removed the signal handlers without resolving.
    expect(process.listenerCount("SIGTERM")).toBe(baseline.SIGTERM);
    expect(process.listenerCount("SIGINT")).toBe(baseline.SIGINT);
  });

  it("fires onReady with the socket path and pid once listening", async () => {
    const { home } = paths();
    const ac = new AbortController();
    const seen: Array<{ socketPath: string; pid: number }> = [];

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
      onReady: (info) => seen.push(info),
    });

    // Give the bind a beat, then tear down.
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    await exitP;

    expect(seen).toEqual([{ socketPath: home.socketPath, pid: process.pid }]);
  });
});

// ── The anchor self-reap (juspay/kolu#2010) ────────────────────────────────
// Migrated from kaval's private `watchStateRoot` (#1713), now the spine's own
// required invariant: a daemon whose anchor dir is PROVEN gone (ENOENT) for two
// consecutive polls reaps itself through the normal teardown. A PLAIN describe,
// not `describeDaemon`: nothing here forks — the daemon runs in-process against
// a tmpdir socket (kaval's own self-exit test's precedent) — so the unit lane
// runs these everywhere, not just the gated daemon lane.
describe("daemonMain — anchor self-reap", () => {
  it("reaps itself once its anchor dir has been gone two consecutive polls (anchor-gone)", async () => {
    const { home } = paths();
    const anchorDir = mkdtempSync(join(tmpdir(), "daemon-anchor-"));
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });

    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => anchorDir,
      anchorPollMs: 20,
      lifetime: { kind: "forever" },
      log: silentLog,
      onReady: () => ready(),
    });

    await readyP;
    expect(liveHolder(home.gatePath)).toBe(process.pid); // serving while anchored
    rmSync(anchorDir, { recursive: true, force: true }); // the worktree removal

    expect(await exitP).toEqual({ kind: "shutdown", reason: "anchor-gone" });
    expect(liveHolder(home.gatePath)).toBeUndefined(); // gate released
    expect(existsSync(home.socketPath)).toBe(false); // socket removed
  });

  it("a returning anchor resets the miss count — a single transient miss never reaps", async () => {
    const { home } = paths();
    const dir = home.dir;
    const gone = join(dir, "never-existed");
    // First poll sees the anchor missing (one miss), every later poll sees the
    // live dir — deterministic via the thunk, no fs race: the count must reset,
    // so the daemon stays up well past many polls.
    let calls = 0;
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => {
        calls += 1;
        return calls === 1 ? gone : dir;
      },
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
    });

    await vi.waitFor(() => expect(calls).toBeGreaterThan(4));
    expect(liveHolder(home.gatePath)).toBe(process.pid); // still serving
    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
  });

  it("only ENOENT is proof — an unreadable anchor (ENOTDIR) never counts toward a reap", async () => {
    const { home } = paths();
    const dir = home.dir;
    // `<regular file>/child` lstats to ENOTDIR: "I could not read whether it
    // exists", the opposite of proof — the daemon must keep serving.
    const file = join(dir, "a-file");
    writeFileSync(file, "x");
    const unreadable = join(file, "child");
    let polls = 0;
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => {
        polls += 1;
        return unreadable;
      },
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
    });

    await vi.waitFor(() => expect(polls).toBeGreaterThan(4));
    expect(liveHolder(home.gatePath)).toBe(process.pid); // still serving
    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
  });

  it("an undefined anchor — 'not anchored right now' — is never reaped", async () => {
    const { home } = paths();
    let polls = 0;
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => {
        polls += 1;
        return undefined;
      },
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
    });

    await vi.waitFor(() => expect(polls).toBeGreaterThan(4));
    expect(liveHolder(home.gatePath)).toBe(process.pid); // still serving
    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
  });
});

// ── The gate re-assert ──────────────────────────────────────────────────────
// A serving daemon keeps its record: when the gate FILE goes (an age-based temp
// cleaner) while the socket lives, the daemon links its own identity back on
// the anchor poll's cadence. A present file is never touched.
describe("daemonMain — a serving daemon keeps its pid record", () => {
  /** A logger that keeps every line, so a pin can count what it said. */
  function recording(): {
    log: Logger;
    lines: Array<{ level: string; msg: string }>;
  } {
    const lines: Array<{ level: string; msg: string }> = [];
    const at = (level: string) => (_obj: unknown, msg: string) => {
      lines.push({ level, msg });
    };
    return {
      lines,
      log: {
        debug: at("debug"),
        info: at("info"),
        warn: at("warn"),
        error: at("error"),
      },
    };
  }

  it("a removed gate file is linked back, naming this same process — and the daemon keeps serving", async () => {
    const { home } = paths();
    const { log, lines } = recording();
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: unanchored,
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log,
      signal: ac.signal,
      onReady: () => ready(),
    });
    await readyP;

    rmSync(home.gatePath);
    await vi.waitFor(() => expect(liveHolder(home.gatePath)).toBe(process.pid));
    expect(
      lines.filter(
        (l) => l.level === "warn" && l.msg.includes("gate file was removed"),
      ),
    ).toHaveLength(1);
    expect(await socketServeState(home.socketPath)).toBe("serving");

    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
    expect(existsSync(home.gatePath)).toBe(false); // released as its own
  });

  it("re-creates nothing when the whole home is gone (the socket went with it)", async () => {
    const { home } = paths();
    let polls = 0;
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => {
        polls += 1;
        return undefined;
      },
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log: silentLog,
      signal: ac.signal,
      onReady: () => ready(),
    });
    await readyP;

    rmSync(home.dir, { recursive: true, force: true });
    const seen = polls;
    await vi.waitFor(() => expect(polls).toBeGreaterThan(seen + 4));
    expect(existsSync(home.dir)).toBe(false);
    expect(existsSync(home.gatePath)).toBe(false);

    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
  });
});

describeDaemon("daemonMain — a present record is never overwritten", () => {
  it("leaves a gate naming another live process untouched, and says so once", async () => {
    const { home } = paths();
    const lines: Array<{ level: string; msg: string }> = [];
    const at = (level: string) => (_obj: unknown, msg: string) => {
      lines.push({ level, msg });
    };
    let polls = 0;
    let ready!: () => void;
    const readyP = new Promise<void>((r) => {
      ready = r;
    });
    const ac = new AbortController();
    const exitP = daemonMain({
      home,
      ...noSurface,
      anchor: () => {
        polls += 1;
        return undefined;
      },
      anchorPollMs: 10,
      lifetime: { kind: "forever" },
      log: {
        debug: at("debug"),
        info: at("info"),
        warn: at("warn"),
        error: at("error"),
      },
      signal: ac.signal,
      onReady: () => ready(),
    });
    await readyP;

    const other = liveChild().pid;
    const body = `${other}\t${startTime(other)}\n`;
    writeFileSync(home.gatePath, body);
    const seen = polls;
    await vi.waitFor(() => expect(polls).toBeGreaterThan(seen + 4));
    expect(readFileSync(home.gatePath, "utf8")).toBe(body);
    expect(lines.filter((l) => l.level === "error")).toHaveLength(1);

    ac.abort();
    expect(await exitP).toEqual({ kind: "shutdown", reason: "abort" });
    expect(readFileSync(home.gatePath, "utf8")).toBe(body); // not ours to release
  });
});

describe("daemonLifetimeFromEnv — the run tie", () => {
  afterEach(() => vi.unstubAllEnvs());

  const forever = { kind: "forever" } as const;
  /** A reader that must not be asked: a pinned or absent tie resolves nothing. */
  const unasked: ReadProcessIdentity = (pid) => {
    throw new Error(`resolved pid ${pid}, which this read must not do`);
  };

  it("selects the fallback ONLY when the bind var is truly absent/unset (production untouched)", () => {
    vi.stubEnv(DAEMON_BIND_PID_ENV, undefined);
    expect(daemonLifetimeFromEnv(forever, unasked)).toBe(forever);
  });

  it("crashes loudly on an empty bind var (present-but-invalid, not absence)", () => {
    // A broken harness/systemd expansion of `$SOMEPID` yields `""`: PRESENT and
    // invalid, not unset. Treating it as absence is exactly how the daemon leak
    // creeps back, so it must throw like any other malformed value — only a truly
    // unset var is absence.
    vi.stubEnv(DAEMON_BIND_PID_ENV, "");
    expect(() => daemonLifetimeFromEnv(forever, unasked)).toThrow(
      DAEMON_BIND_PID_ENV,
    );
  });

  it("binds a bare pid to its run's identity and pins it for what this process starts", () => {
    vi.stubEnv(DAEMON_BIND_PID_ENV, "4321");
    expect(
      daemonLifetimeFromEnv(forever, (pid) => ({ pid, startUnixUs: 777 })),
    ).toEqual({ kind: "boundToPid", run: { pid: 4321, startUnixUs: 777 } });
    // A child spawned with this env later — a respawned padi, its kaval —
    // inherits the identity, never the bare number.
    expect(process.env[DAEMON_BIND_PID_ENV]).toBe("4321:777");
  });

  it("takes a pinned tie as written — a forwarded identity is never re-resolved", () => {
    vi.stubEnv(DAEMON_BIND_PID_ENV, "4321:777");
    expect(daemonLifetimeFromEnv(forever, unasked)).toEqual({
      kind: "boundToPid",
      run: { pid: 4321, startUnixUs: 777 },
    });
  });

  it("crashes loudly on a bare pid whose run is already gone", () => {
    // A run names itself only on what it is starting, so a bare pid nothing
    // answers for means this process was started for a run that is over.
    vi.stubEnv(DAEMON_BIND_PID_ENV, "4321");
    expect(() => daemonLifetimeFromEnv(forever, () => undefined)).toThrow(
      /not running/,
    );
  });

  it("lifetimeInfo projects each arm to its serializable shape (drops the closure/start/pollMs)", () => {
    expect(lifetimeInfo({ kind: "forever" })).toEqual({ kind: "forever" });
    // idleTimeout keeps `ms`, drops the `isIdle` closure.
    expect(
      lifetimeInfo({ kind: "idleTimeout", ms: 5000, isIdle: () => true }),
    ).toEqual({ kind: "idleTimeout", ms: 5000 });
    // boundToPid keeps `pid`, drops the start instant and test-only `pollMs`.
    expect(
      lifetimeInfo({
        kind: "boundToPid",
        run: { pid: 4321, startUnixUs: 777 },
        pollMs: 20,
      }),
    ).toEqual({ kind: "boundToPid", pid: 4321 });
  });

  it("crashes loudly on a malformed bind var (no silent degrade to fallback, no coercion)", () => {
    // Beyond the obvious garbage: non-canonical numeric spellings `Number()` would
    // silently coerce to the WRONG pid (`1e3`→1000, `0x10`→16, ` 10 `→10, `010`→10),
    // a fractional pid, a value past `pid_t` range, and a broken pinned form must
    // all throw, not bind.
    for (const bad of [
      "nope",
      "0",
      "-5",
      "12.5",
      "1e3",
      "0x10",
      " 10 ",
      "010",
      "3000000000", // > 2**31 - 1
      "4321:",
      ":777",
      "4321:0",
      "4321:077",
      "4321:777:1",
      "4321:99999999999999999999", // past a safe integer
    ]) {
      vi.stubEnv(DAEMON_BIND_PID_ENV, bad);
      expect(() => daemonLifetimeFromEnv(forever, unasked)).toThrow(
        DAEMON_BIND_PID_ENV,
      );
    }
  });
});

describe("daemonExitCode", () => {
  it("scores `runtime-fault` — and ONLY it — a failure among the shutdowns (#2101 G2)", () => {
    // A supervisor's only channel for "that was a crash, not a stop" is the exit
    // code, and every other shutdown reason IS a legitimate stop.
    expect(daemonExitCode({ kind: "shutdown", reason: "runtime-fault" })).toBe(
      1,
    );
    for (const reason of [
      "signal",
      "abort",
      "idle",
      "pid-gone",
      "anchor-gone",
    ] as const) {
      expect(daemonExitCode({ kind: "shutdown", reason })).toBe(0);
    }
    // The pre-existing classification is untouched.
    expect(daemonExitCode({ kind: "already-running", pid: 1 })).toBe(0);
    expect(
      daemonExitCode({ kind: "serve-failed", detail: "dir-not-private" }),
    ).toBe(1);
  });
});

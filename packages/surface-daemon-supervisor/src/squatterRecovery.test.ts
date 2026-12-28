/**
 * SQUAT1 — the gate-less socket-squatter recovery pins.
 *
 * The wedge: a kaval orphan whose gate file is gone but which still HOLDS the
 * rendezvous socket. `liveServingHolder` is gate-only, so recycle never targets
 * it; the fresh spawn cannot bind and handshakes the orphan into an endless
 * `incompatible` (field case: sincereintent 25494). These pins manufacture the
 * exact state with a REAL child process holding a REAL unix socket — the only way
 * to truthfully exercise the OS socket-holder lookup, the identity cross-check,
 * and the actual SIGTERM + `waitForPidGone`.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { isHolderLive } from "@kolu/surface-daemon";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import {
  assertDaemonSpawnAllowed,
  describeDaemon,
} from "@kolu/daemon-test-gate";
import {
  type DaemonConnection,
  DaemonContractSkewError,
  type EndpointStatus,
  isDaemonNotReplacedError,
  isSocketSquatterForeignError,
} from "./endpoint.ts";
import {
  createEndpointForKoluTest as createEndpoint,
  readProcessStateForKoluTests,
  readSocketHoldersForKoluTests,
} from "./createEndpoint.kolu.testlib.ts";
// The ONE pin in this file that does not want kolu's real osfacts reader: it
// fakes the OS answer, so it reaches past the kolu adapter for the general
// helper and supplies `readSocketHolders` itself.
import {
  createEndpointForTest,
  fromAsync,
  testRunningProcessState,
  testStartUnixUs,
} from "./createEndpoint.testlib.ts";

import { endpointPrivate } from "./endpoint.private.ts";
import {
  destructiveRecycleSteps,
  recycle,
  serializeRestart,
} from "./restart.ts";

const silentLog = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

type Identity = { staleKey: string };
type Meta = { contractVersion: string };

const servers: Server[] = [];
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const children: number[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) s.close();
  for (const pid of children.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  // Give SIGKILLed children a tick to actually leave before the next case.
  await new Promise((r) => setTimeout(r, 20));
});

function dir(): string {
  return mkdtempSync(join(tmpdir(), "sds-squat-"));
}

/** Spawn a REAL child process that binds `socketPath` and idles until killed —
 *  the gate-less squatter. Resolves its pid once the socket is accepting. The pid
 *  is tracked for teardown. */
function spawnSocketHolder(socketPath: string): Promise<number> {
  // The runtime spawn leash at the fork site itself (F5): this helper forks a real,
  // long-lived child, so a gate-off vitest worker that reached it through indirection
  // throws here rather than forking. A no-op under the gate (where these tests run).
  assertDaemonSpawnAllowed("a gate-less socket squatter");
  const script = `
    const net = require("node:net");
    const srv = net.createServer(() => {});
    srv.listen(process.argv[1], () => process.stdout.write("READY\\n"));
    setInterval(() => {}, 1 << 30);
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script, socketPath], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.on("error", reject);
    child.stdout?.on("data", (b: Buffer) => {
      if (b.toString().includes("READY") && child.pid !== undefined) {
        children.push(child.pid);
        resolve(child.pid);
      }
    });
  });
}

/** A fresh in-process daemon the driver "spawns" once the squatter is gone — it
 *  clears any stale socket file first (as `serveOverUnixSocket` does), then binds.
 *  This is the successor that must survive: the squatter is already reaped, so no
 *  later `close()` can unlink it (F1 dissolved by removal). */
function freshDaemon(socketPath: string): {
  spawn: Effect.Effect<void, Error>;
} {
  return {
    spawn: fromAsync(async () => {
      try {
        unlinkSync(socketPath);
      } catch {
        // nothing stale to clear
      }
      const server = createServer(() => {});
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, () => resolve());
      });
    }),
  };
}

const compatibleConn = (): DaemonConnection<string, Identity, Meta> => ({
  client: "FRESH",
  identity: { staleKey: "fresh" },
  startedAt: 222,
  metadata: { contractVersion: "5.2" },
  dispose() {},
  onClose() {},
});

describeDaemon("SQUAT1 — gate-less socket-squatter recovery", () => {
  it("THE squatter: a skewed gate-less holder is identified, recycled, and the fresh daemon binds", async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid"); // deliberately NEVER created → gate-less

    const holderPid = await spawnSocketHolder(socketPath);
    expect(isHolderLive(holderPid)).toBe(true);

    // The injected handshake models reality by the holder's LIVENESS: while the
    // skewed orphan is alive it skews on EVERY dial (the identify AND the fresh
    // re-attestation immediately before the kill, self-reporting its real pid);
    // once it's SIGTERM'd, the fresh spawn's dial is compatible.
    const statuses: EndpointStatus<Identity, Meta>[] = [];
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: (_socketPath) =>
        fromAsync(async () => {
          if (isHolderLive(holderPid)) {
            throw new DaemonContractSkewError({
              subject: "pty-host",
              daemonVersion: "5.0",
              requiredVersion: "5.2",
              pid: holderPid, // the orphan names its own pid over the socket
            });
          }
          return compatibleConn();
        }),
      log: silentLog,
      onStatus: (_h, s) => statuses.push(s),
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    await Effect.runPromise(endpointPrivate(endpoint).ensure);

    // The squatter is GONE (SIGTERM + waitForPidGone actually reaped it).
    expect(isHolderLive(holderPid)).toBe(false);
    // The endpoint converged to a live connection — never stuck at incompatible.
    expect(statuses.map((s) => s.state)).toEqual(["connecting", "connected"]);
    expect(endpoint.current()?.client).toBe("FRESH");
  });

  // 15s — under a saturated localhost CI fanout the OS socket-holder scan +
  // ensure path can exceed vitest's default 5s without being wrong (reran red
  // twice on bd72d3d@x86_64-linux localhost). Keep the pin strict on behaviour.
  it("Foreign holder: a non-kaval process is NEVER killed — loud typed error naming it", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");

    const holderPid = await spawnSocketHolder(socketPath);

    const statuses: EndpointStatus<Identity, Meta>[] = [];
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      // Never completes the kaval handshake — a plain (non-skew) failure, the way
      // a foreign speaker (or a schema-invalid version response) presents.
      connect: (_socketPath) =>
        fromAsync(async () => {
          throw new Error("not kaval: connection reset");
        }),
      log: silentLog,
      onStatus: (_h, s) => statuses.push(s),
      socketPollMs: 5,
      adoptConnectAttempts: 2,
      adoptConnectRetryMs: 5,
    });

    const err = await Effect.runPromise(endpointPrivate(endpoint).ensure).then(
      () => {
        throw new Error("expected the foreign socket holder to be rejected");
      },
      (caught: unknown) => caught,
    );
    expect(isSocketSquatterForeignError(err)).toBe(true);
    if (!isSocketSquatterForeignError(err)) return;

    // The foreign process is LEFT ALIVE — we never kill what we can't prove is ours.
    expect(isHolderLive(holderPid)).toBe(true);
    // And the endpoint reported `dead`, not a silent hang.
    expect(statuses.map((s) => s.state)).toContain("dead");
    // The error names the culprit's pid + command.
    expect(err.holders.some((h: { pid: number }) => h.pid === holderPid)).toBe(
      true,
    );
  });

  /**
   * The DARWIN NORMAL PATH, forced on any platform: the socket is accepting and
   * the OS will not say who holds it.
   *
   * A descriptor walk denied another user's processes is the ordinary result on
   * macOS, so `unattributed` is not an edge case there — it is the usual answer.
   * The refusal must therefore carry the reading's `detail` all the way to the
   * operator. Before this pin the three-way was folded exhaustively for the
   * DECISION and then flattened for the EXPLANATION, so the message read "an
   * unidentifiable process" — the exact sentence this feature's changelog entry
   * promises is gone.
   */
  it("Unattributable holder: the refusal says WHY the OS would not name it", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    const holderPid = await spawnSocketHolder(socketPath);
    const blind =
      "the holder search could not complete (darwin_proc_fds: BLIND_OR_EMPTY)";

    const endpoint = createEndpointForTest<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      // The OS answers `unattributed`, exactly as darwin's denied fd walk does.
      readSocketHolders: () =>
        Effect.succeed({ kind: "unattributed" as const, detail: blind }),
      readProcessState: testRunningProcessState,
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: () =>
        fromAsync(async () => {
          throw new Error("not kaval: connection reset");
        }),
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectAttempts: 1,
      adoptConnectRetryMs: 5,
    });

    const err = await Effect.runPromise(endpointPrivate(endpoint).ensure).then(
      () => {
        throw new Error("expected an unattributable holder to be refused");
      },
      (caught: unknown) => caught,
    );

    expect(isSocketSquatterForeignError(err)).toBe(true);
    if (!isSocketSquatterForeignError(err)) return;
    expect(err.holders).toEqual([]);
    expect(err.detail).toBe(blind);
    expect(err.message).toContain(blind);
    expect(err.message).not.toContain("an unidentifiable process");
    // And nothing was killed on the way to saying so.
    expect(isHolderLive(holderPid)).toBe(true);
  });

  it("Pid-absent speaker: a version that fails schema (no self-reported pid) is FOREIGN, not killed", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    const holderPid = await spawnSocketHolder(socketPath);

    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      // A schema-invalid version response surfaces as a plain handshake error
      // (oRPC output validation throws) — the same non-skew path as foreign.
      connect: (_socketPath) =>
        fromAsync(async () => {
          throw new Error(
            "pty-host handshake failed — could not read system.version",
          );
        }),
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectAttempts: 1,
      adoptConnectRetryMs: 5,
    });

    await expect(
      Effect.runPromise(endpointPrivate(endpoint).ensure),
    ).rejects.toSatisfy(isSocketSquatterForeignError);
    expect(isHolderLive(holderPid)).toBe(true); // never killed
  });

  const skew = (pid: number): DaemonContractSkewError =>
    new DaemonContractSkewError({
      subject: "pty-host",
      daemonVersion: "5.0",
      requiredVersion: "5.2",
      pid,
    });

  // Real SIGTERM + waitForPidGone under a busy CI host can exceed vitest's
  // default 5s; pin a 15s budget so the OS path, not the timer, is the gate.
  it("F4 seq-1: a gate-less PRIMARY squatter is recovered BEFORE the legacy hint is consulted (not masked)", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const primarySock = join(d, "primary.sock");
    const hintSock = join(d, "hint.sock");
    const primaryPid = await spawnSocketHolder(primarySock); // gate-less skew at primary
    let hintDialed = false;
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: {
        dir: d,
        gatePath: join(d, "primary.pid"), // gate-less
        socketPath: primarySock,
      },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(primarySock),
      connect: (_socketPath) =>
        fromAsync(async () =>
          isHolderLive(primaryPid)
            ? Promise.reject(skew(primaryPid))
            : compatibleConn(),
        ),
      adoptHint: {
        home: {
          dir: dirname(hintSock),
          gatePath: join(d, "hint.pid"),
          socketPath: hintSock,
        },
        connect: (_socketPath) =>
          fromAsync(async () => {
            hintDialed = true;
            return compatibleConn();
          }),
      },
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    const adopted = await Effect.runPromise(
      endpointPrivate(endpoint).adoptOrEnsure,
    );
    expect(isHolderLive(primaryPid)).toBe(false); // primary squatter recycled...
    expect(hintDialed).toBe(false); // ...before the hint was ever consulted (not masked)
    expect(adopted.kind).toBe("spawned-fresh"); // fresh spawn at the primary
    expect(endpoint.current()?.client).toBe("FRESH");
  });

  it("F4 seq-2: a gate-less HINT holder is recovered, not abandoned (primary free)", async () => {
    const d = dir();
    const primarySock = join(d, "primary.sock"); // free — nothing holds it
    const hintSock = join(d, "hint.sock");
    const hintPid = await spawnSocketHolder(hintSock); // gate-less skew at the hint
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: {
        dir: dirname(primarySock),
        gatePath: join(d, "primary.pid"),
        socketPath: primarySock,
      },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(primarySock),
      connect: (_socketPath) => fromAsync(async () => compatibleConn()), // the fresh primary spawn
      adoptHint: {
        home: {
          dir: dirname(hintSock),
          gatePath: join(d, "hint.pid"),
          socketPath: hintSock,
        },
        connect: (_socketPath) =>
          fromAsync(async () =>
            isHolderLive(hintPid)
              ? Promise.reject(skew(hintPid))
              : compatibleConn(),
          ),
      },
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    await Effect.runPromise(endpointPrivate(endpoint).adoptOrEnsure);
    // The gate-less hint skew is RECYCLED (kaval policy) — not left abandoned; the
    // follow-on spawn lands at the primary, converging the migration.
    expect(isHolderLive(hintPid)).toBe(false);
    expect(endpoint.current()?.client).toBe("FRESH");
  });

  // Two real recycle waits (adopt + ensure); same 15s budget as F4 seq-1 under
  // parallel CI load on a shared host.
  it("F4: a COMPATIBLE gate-less hint is adopted AND recorded as `held` — a later ensure() targets the hint, not the primary", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const primarySock = join(d, "primary.sock"); // free
    const hintSock = join(d, "hint.sock");
    const hintPid = await spawnSocketHolder(hintSock); // gate-less holder at the hint
    let hintSkews = false; // after adoption it becomes a skew for the ensure recycle
    let onAdoptedCalled = false;
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: {
        dir: dirname(primarySock),
        gatePath: join(d, "primary.pid"),
        socketPath: primarySock,
      },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(primarySock),
      connect: (_socketPath) => fromAsync(async () => compatibleConn()), // the primary fresh spawn
      adoptHint: {
        home: {
          dir: dirname(hintSock),
          gatePath: join(d, "hint.pid"),
          socketPath: hintSock,
        },
        connect: (_socketPath) =>
          fromAsync(async () =>
            hintSkews && isHolderLive(hintPid)
              ? Promise.reject(skew(hintPid))
              : compatibleConn(),
          ),
        onAdopted: () => {
          onAdoptedCalled = true;
        },
      },
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    // 1) adopt the compatible gate-less hint (primary is free).
    const adopted = await Effect.runPromise(
      endpointPrivate(endpoint).adoptOrEnsure,
    );
    expect(adopted.kind).toBe("adopted-resident");
    expect(onAdoptedCalled).toBe(true);
    expect(isHolderLive(hintPid)).toBe(true); // adopted, not killed

    // 2) the hint holder is now a skew; ensure() must operate on the HELD hint and
    //    recycle it — killing the hint child. If `held` had wrongly stayed the
    //    primary, ensure would spawn at the free primary and ABANDON the hint daemon.
    hintSkews = true;
    await Effect.runPromise(endpointPrivate(endpoint).ensure);
    expect(isHolderLive(hintPid)).toBe(false);
  });

  it("REFUSE policy (adoptOrSpawnOrRefuse / padi): a gate-less skew is left standing + incompatible, NEVER killed (#1313)", async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid"); // gate-less
    const holderPid = await spawnSocketHolder(socketPath);

    const statuses: EndpointStatus<Identity, Meta>[] = [];
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: (_socketPath) =>
        fromAsync(async () => {
          throw new DaemonContractSkewError({
            subject: "padiSurface",
            daemonVersion: "5.0",
            requiredVersion: "5.2",
            pid: holderPid,
          });
        }),
      log: silentLog,
      onStatus: (_h, s) => statuses.push(s),
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    const adopted = await Effect.runPromise(
      endpointPrivate(endpoint).adoptOrSpawnOrRefuse,
    );
    expect(adopted.kind).not.toBe("adopted-resident");
    // A client NEVER SIGTERMs a running (padi) daemon, even a skewed gate-less one.
    expect(isHolderLive(holderPid)).toBe(true);
    // The proven skew is named, not collapsed to dead/degraded.
    expect(statuses.map((s) => s.state)).toContain("incompatible");
    const incompat = statuses.find((s) => s.state === "incompatible");
    expect(incompat?.daemonVersion).toBe("5.0");
    expect(incompat?.requiredVersion).toBe("5.2");
  });

  it("adoptOrEnsure REPORTS adopted (true) for a compatible gate-less holder — so converge reconciles, not parks (F1)", async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid"); // gate-less
    const holderPid = await spawnSocketHolder(socketPath);

    const statuses: EndpointStatus<Identity, Meta>[] = [];
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: dirname(socketPath), gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      // Never spawns — the recovery adopts the proven connection directly.
      driver: {
        spawn: fromAsync(async () => {
          throw new Error(
            "should not spawn: compatible holder is adopted in place",
          );
        }),
      },
      connect: (_socketPath) => fromAsync(async () => compatibleConn()),
      log: silentLog,
      onStatus: (_h, s) => statuses.push(s),
      socketPollMs: 5,
    });

    const adopted = await Effect.runPromise(
      endpointPrivate(endpoint).adoptOrEnsure,
    );
    expect(adopted.kind).toBe("adopted-resident"); // NOT a blind false → converge reconciles the session
    expect(isHolderLive(holderPid)).toBe(true); // never killed
    expect(statuses.map((s) => s.state)).toEqual(["connecting", "connected"]);
    expect(endpoint.current()?.client).toBe("FRESH");
  });
});

/** Spawn a REAL idle child that holds nothing — a live pid that is NOT a holder
 *  of any socket the test cares about. Tracked for teardown like the holders. */
function spawnIdle(): Promise<number> {
  assertDaemonSpawnAllowed("an idle process");
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        'process.stdout.write("READY\\n"); setInterval(() => {}, 1 << 30);',
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    child.on("error", reject);
    child.stdout?.on("data", (b: Buffer) => {
      if (b.toString().includes("READY") && child.pid !== undefined) {
        children.push(child.pid);
        resolve(child.pid);
      }
    });
  });
}

/** Every line a logger was handed, as `{ level, obj, msg }` — so a pin can say
 *  WHICH path the endpoint took by the journal it wrote. */
function recordingLog() {
  const lines: Array<{
    level: "debug" | "info" | "warn" | "error";
    obj: Record<string, unknown>;
    msg: string;
  }> = [];
  const at =
    (level: "debug" | "info" | "warn" | "error") =>
    (obj: Record<string, unknown>, msg: string) => {
      lines.push({ level, obj, msg });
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

/** A connection that carries the daemon's own pid in its metadata, the way
 *  padi's kaval connection does, and records what is done to it. Disposing it
 *  closes it, as a real link does, so "its close fired" is observable. */
type PidMeta = { contractVersion: string; pid: number };
type PidConn = DaemonConnection<string, Identity, PidMeta> & {
  disposed: () => number;
  closed: () => boolean;
};
function pidConn(client: string, pid: number): PidConn {
  let disposals = 0;
  let closed = false;
  const onClose: Array<() => void> = [];
  return {
    client,
    identity: { staleKey: client },
    startedAt: 111,
    metadata: { contractVersion: "5.2", pid },
    dispose() {
      disposals += 1;
      if (closed) return;
      closed = true;
      for (const cb of onClose) cb();
    },
    onClose(cb) {
      onClose.push(cb);
    },
    disposed: () => disposals,
    closed: () => closed,
  };
}

const NOT_DRAINABLE = {
  capability: "not-drainable",
  baked: {
    contractVersion: "test",
    build: { kind: "known", id: "test-build" },
  },
  onContractSkew: { kind: "recycle" },
  onBuildMismatch: { kind: "nudge-human" },
} as const;

describeDaemon(
  "restart is the REPLACE verb — it never adopts the daemon it was asked to replace",
  () => {
    /** A compatible gate-less holder the endpoint already holds a connection to
     *  (adopted at boot, exactly as padi does at start-up), and the knobs each
     *  pin turns: what the daemon reports as its pid, and whether the spec can
     *  read that report at all. */
    async function heldCompatibleHolder(opts: {
      reportedPid?: (holderPid: number) => number;
      withSelfReport?: boolean;
      /** The spec reads the daemon's own pid, and the daemon reports none. */
      reportsNoPid?: boolean;
      gate?: string;
      /** After boot, the holder reading answers `unattributed` (no process the
       *  reader may inspect holds the socket), while the daemon keeps serving. */
      blindAfterBoot?: boolean;
      /** The daemon exits during the restart's first probe — between passes. */
      exitsAtFirstRestartProbe?: boolean;
    }) {
      const d = dir();
      const socketPath = join(d, "pty.sock");
      const gatePath = join(d, "kaval.pid");
      if (opts.gate !== undefined) writeFileSync(gatePath, opts.gate);
      const holderPid = await spawnSocketHolder(socketPath);
      const reported = opts.reportedPid?.(holderPid) ?? holderPid;
      const statuses: EndpointStatus<Identity, PidMeta>[] = [];
      const probes: PidConn[] = [];
      let spawns = 0;
      const fresh = freshDaemon(socketPath);
      const { lines, log } = recordingLog();
      // Both knobs act only once boot has adopted the holder.
      let booted = false;
      let exitArmed = opts.exitsAtFirstRestartProbe === true;
      const endpoint = createEndpointForTest<string, Identity, PidMeta>({
        hostId: "local",
        home: { dir: d, gatePath, socketPath },
        readSocketHolders: (path) =>
          booted && opts.blindAfterBoot
            ? Effect.succeed({
                kind: "unattributed" as const,
                detail: "the holder search could not complete",
              })
            : readSocketHoldersForKoluTests(path),
        readProcessState: readProcessStateForKoluTests,
        policy: NOT_DRAINABLE,
        probe: () => fromAsync(async () => null),
        driver: {
          spawn: Effect.suspend(() => {
            spawns += 1;
            return fresh.spawn;
          }),
        },
        connect: () =>
          fromAsync(async () => {
            if (!isHolderLive(holderPid)) return pidConn("FRESH", 424242);
            if (booted && exitArmed) {
              // This probe still answers as the old daemon — and the daemon is
              // gone before anything can act on the answer.
              exitArmed = false;
              process.kill(holderPid, "SIGKILL");
              while (isHolderLive(holderPid)) await delay(5);
            }
            const c = pidConn(`OLD-${probes.length}`, reported);
            probes.push(c);
            return c;
          }),
        ...(opts.withSelfReport === false
          ? {}
          : {
              selfReportedPid: (
                c: DaemonConnection<string, Identity, PidMeta>,
              ): number | undefined =>
                opts.reportsNoPid ? undefined : c.metadata.pid,
            }),
        log,
        onStatus: (_h, s) => statuses.push(s),
        socketPollMs: 5,
        adoptConnectRetryMs: 5,
      });
      // Boot: the gate-less compatible holder is ADOPTED (the boot verb keeps
      // doing that) — this is the connection a refused restart must leave alone.
      const boot = await Effect.runPromise(
        endpointPrivate(endpoint).adoptOrEnsure,
      );
      expect(boot.kind).toBe("adopted-resident");
      const held = endpoint.current() as PidConn;
      expect(held.client).toBe("OLD-0");
      booted = true;
      return {
        endpoint,
        holderPid,
        held,
        probes,
        statuses,
        lines,
        spawns: () => spawns,
      };
    }

    /** Run the restart's `ensure` expecting a refusal, and check the refusal
     *  left everything as it was: the daemon running, nothing spawned, the held
     *  connection still held and open. Answers the refusal. */
    async function refused(
      f: Awaited<ReturnType<typeof heldCompatibleHolder>>,
    ) {
      const err = await Effect.runPromise(
        endpointPrivate(f.endpoint).ensure,
      ).then(
        () => {
          throw new Error("expected the restart to be refused");
        },
        (caught: unknown) => caught,
      );
      expect(isHolderLive(f.holderPid)).toBe(true);
      expect(f.spawns()).toBe(0);
      expect(f.endpoint.current()).toBe(f.held);
      expect(f.held.closed()).toBe(false);
      expect(isDaemonNotReplacedError(err)).toBe(true);
      if (!isDaemonNotReplacedError(err)) throw err;
      return err;
    }

    it("refuses by name when the OS will not say who holds the socket", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ blindAfterBoot: true });
      const err = await refused(f);
      expect(err.reason).toBe("holders-unattributed");
      expect(err.pid).toBe(f.holderPid);
    });

    it("refuses by name when the daemon reports no pid of its own", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ reportsNoPid: true });
      const err = await refused(f);
      expect(err.reason).toBe("no-pid");
      expect(err.pid).toBeUndefined();
    });

    it("refuses by name when a compatible daemon reports THIS process's pid — this process is never signalled", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ reportedPid: () => process.pid });
      const err = await refused(f);
      expect(err.reason).toBe("holder-is-self");
      expect(err.pid).toBe(process.pid);
    });

    it("ends on `free` and spawns fresh when the daemon exits between passes", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ exitsAtFirstRestartProbe: true });

      await Effect.runPromise(endpointPrivate(f.endpoint).ensure);

      expect(isHolderLive(f.holderPid)).toBe(false);
      expect(f.spawns()).toBe(1);
      expect(f.statuses.at(-1)?.state).toBe("connected");
      expect(f.endpoint.current()?.client).toBe("FRESH");
      // Nothing was stopped by the recovery: the daemon left on its own.
      expect(f.lines.some((l) => l.msg.includes("stopping it"))).toBe(false);
    });

    it("a compatible gate-less holder is STOPPED and a fresh daemon spawned in its place", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({});

      await Effect.runPromise(endpointPrivate(f.endpoint).ensure);

      expect(isHolderLive(f.holderPid)).toBe(false);
      expect(f.spawns()).toBe(1);
      expect(f.statuses.at(-1)?.state).toBe("connected");
      expect(f.endpoint.current()?.client).toBe("FRESH");
      // Every probe connection the recovery opened is closed again — only the
      // boot's held one was ever handed to the endpoint.
      for (const probe of f.probes.slice(1)) {
        expect(probe.disposed()).toBeGreaterThan(0);
      }
    });

    it("refuses by name when the daemon's own pid is not a holder of the socket — nothing killed, the held connection untouched", {
      timeout: 15_000,
    }, async () => {
      const stranger = await spawnIdle();
      const f = await heldCompatibleHolder({ reportedPid: () => stranger });

      const err = await Effect.runPromise(
        endpointPrivate(f.endpoint).ensure,
      ).then(
        () => {
          throw new Error("expected the restart to be refused");
        },
        (caught: unknown) => caught,
      );

      expect(isHolderLive(f.holderPid)).toBe(true);
      expect(isHolderLive(stranger)).toBe(true);
      expect(f.spawns()).toBe(0);
      expect(f.endpoint.current()).toBe(f.held);
      expect(f.held.disposed()).toBe(0);
      expect(f.held.closed()).toBe(false);
      expect(f.statuses.at(-1)?.state).not.toBe("dead");
      expect(isDaemonNotReplacedError(err)).toBe(true);
      if (!isDaemonNotReplacedError(err)) return;
      expect(err.reason).toBe("pid-not-a-holder");
      expect(err.pid).toBe(stranger);
    });

    it("refuses by name when the spec cannot read the daemon's own pid", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ withSelfReport: false });

      const err = await Effect.runPromise(
        endpointPrivate(f.endpoint).ensure,
      ).then(
        () => {
          throw new Error("expected the restart to be refused");
        },
        (caught: unknown) => caught,
      );

      expect(isHolderLive(f.holderPid)).toBe(true);
      expect(f.spawns()).toBe(0);
      expect(f.endpoint.current()).toBe(f.held);
      expect(f.held.disposed()).toBe(0);
      expect(f.statuses.at(-1)?.state).not.toBe("dead");
      expect(isDaemonNotReplacedError(err)).toBe(true);
      if (!isDaemonNotReplacedError(err)) return;
      expect(err.reason).toBe("no-self-report");
    });

    it("recycle() on a refusal never captures, drains or reattaches — the proof refuses first — and hands the error to its caller", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ withSelfReport: false });
      const ran: string[] = [];
      const statusesBefore = f.statuses.length;

      const err = await Effect.runPromise(
        recycle(f.endpoint, {
          capture: Effect.sync(() => {
            ran.push("capture");
          }),
          drain: () =>
            Effect.sync(() => {
              ran.push("drain");
            }),
          reattach: () =>
            Effect.sync(() => {
              ran.push("reattach");
            }),
        }),
      ).then(
        () => {
          throw new Error("expected the recycle to fail");
        },
        (caught: unknown) => caught,
      );

      expect(ran).toEqual([]);
      expect(isHolderLive(f.holderPid)).toBe(true);
      expect(isDaemonNotReplacedError(err)).toBe(true);
      // The proof reports no state of its own, leaves the held connection
      // alone, and closes every probe connection it opened.
      expect(f.statuses.length).toBe(statusesBefore);
      expect(f.endpoint.current()).toBe(f.held);
      expect(f.held.disposed()).toBe(0);
      for (const probe of f.probes.slice(1)) {
        expect(probe.disposed()).toBeGreaterThan(0);
      }
    });

    it("a refused restart under the restart hold ends on the true state — still connected", {
      timeout: 15_000,
    }, async () => {
      const f = await heldCompatibleHolder({ withSelfReport: false });

      await expect(
        Effect.runPromise(
          serializeRestart(f.endpoint)(
            destructiveRecycleSteps<string, Identity, PidMeta>(),
          ),
        ),
      ).rejects.toSatisfy(isDaemonNotReplacedError);

      expect(f.statuses.at(-1)?.state).toBe("connected");
      expect(f.endpoint.current()).toBe(f.held);
    });

    it("the journal says what the record read was: an absent gate, then a malformed one", {
      timeout: 15_000,
    }, async () => {
      const absent = await heldCompatibleHolder({});
      const adoptingAbsent = absent.lines.find((l) =>
        l.msg.includes("adopting it"),
      );
      expect(adoptingAbsent?.obj.gateRecord).toBe("absent");

      const malformed = await heldCompatibleHolder({ gate: "" });
      const adoptingMalformed = malformed.lines.find((l) =>
        l.msg.includes("adopting it"),
      );
      expect(adoptingMalformed?.obj.gateRecord).toBe("malformed");
    });
  },
);

describeDaemon("a gate whose start instant cannot match", () => {
  it("names its daemon when the kernel shows that pid holding the socket — restart takes the ORDINARY recycle path", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    const holderPid = await spawnSocketHolder(socketPath);
    writeFileSync(gatePath, `${holderPid}\t1\n`);
    const { lines, log } = recordingLog();
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: "local",
      home: { dir: d, gatePath, socketPath },
      policy: NOT_DRAINABLE,
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: () => fromAsync(async () => compatibleConn()),
      log,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    await Effect.runPromise(endpointPrivate(endpoint).ensure);

    expect(isHolderLive(holderPid)).toBe(false);
    expect(endpoint.current()?.client).toBe("FRESH");
    expect(lines.some((l) => l.msg.includes("gate-less"))).toBe(false);
    expect(
      lines.some(
        (l) =>
          l.level === "warn" &&
          l.msg.includes("clock moved") &&
          l.obj.holderPid === holderPid,
      ),
    ).toBe(true);
  });

  it("never names a live pid the kernel does NOT show holding the socket — that pid is never signalled", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    const recorded = await spawnIdle();
    const holderPid = await spawnSocketHolder(socketPath);
    writeFileSync(gatePath, `${recorded}\t1\n`);
    const endpoint = createEndpoint<string, Identity, PidMeta>({
      hostId: "local",
      home: { dir: d, gatePath, socketPath },
      policy: NOT_DRAINABLE,
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: () =>
        fromAsync(async () =>
          isHolderLive(holderPid)
            ? pidConn("OLD", holderPid)
            : pidConn("FRESH", 424242),
        ),
      selfReportedPid: (c) => c.metadata.pid,
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    await Effect.runPromise(endpointPrivate(endpoint).ensure);

    expect(isHolderLive(recorded)).toBe(true);
    expect(isHolderLive(holderPid)).toBe(false);
    expect(endpoint.current()?.client).toBe("FRESH");
  });
});

describeDaemon("the restart never acts on this process", () => {
  it("a skew served by THIS process ends on `incompatible` and refuses as `holder-is-self`", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    // An in-process serve: the socket's one holder is this test process.
    const server = createServer(() => {});
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve());
    });
    const statuses: EndpointStatus<Identity, Meta>[] = [];
    let spawns = 0;
    const endpoint = createEndpointForTest<string, Identity, Meta>({
      hostId: "local",
      home: { dir: d, gatePath, socketPath },
      readSocketHolders: () =>
        Effect.succeed({
          kind: "held" as const,
          holders: [{ pid: process.pid }],
        }),
      readProcessState: testRunningProcessState,
      policy: NOT_DRAINABLE,
      probe: () => fromAsync(async () => null),
      driver: {
        spawn: Effect.sync(() => {
          spawns += 1;
        }),
      },
      connect: () =>
        fromAsync(async () => {
          throw new DaemonContractSkewError({
            subject: "pty-host",
            daemonVersion: "5.0",
            requiredVersion: "5.2",
            pid: process.pid,
          });
        }),
      log: silentLog,
      onStatus: (_h, s) => statuses.push(s),
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    const err = await Effect.runPromise(endpointPrivate(endpoint).ensure).then(
      () => {
        throw new Error("expected the restart to be refused");
      },
      (caught: unknown) => caught,
    );

    expect(isDaemonNotReplacedError(err)).toBe(true);
    if (!isDaemonNotReplacedError(err)) return;
    expect(err.reason).toBe("holder-is-self");
    expect(err.pid).toBe(process.pid);
    expect(statuses.at(-1)?.state).toBe("incompatible");
    expect(spawns).toBe(0);
  });

  it("a record naming this process with a start that cannot match is never witnessed by the kernel reading — no holder is named, nothing is signalled", {
    timeout: 15_000,
  }, async () => {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    writeFileSync(gatePath, `${process.pid}\t1\n`);
    const { lines, log } = recordingLog();
    const endpoint = createEndpointForTest<string, Identity, Meta>({
      hostId: "local",
      home: { dir: d, gatePath, socketPath },
      // The reading names this very process holding the socket.
      readSocketHolders: () =>
        Effect.succeed({
          kind: "held" as const,
          holders: [{ pid: process.pid }],
        }),
      readProcessState: testRunningProcessState,
      policy: NOT_DRAINABLE,
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: () => fromAsync(async () => compatibleConn()),
      log,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });

    // Reaching the assertions at all says this process was not signalled.
    await Effect.runPromise(endpointPrivate(endpoint).ensure);

    expect(lines.some((l) => l.msg.includes("clock moved"))).toBe(false);
    expect(lines.some((l) => l.msg.includes("stopping it"))).toBe(false);
    expect(endpoint.current()?.client).toBe("FRESH");
  });
});

describeDaemon("a restart reaches only the endpoint it was asked of", () => {
  /** One endpoint over its OWN home, with a real holder whose gate names it —
   *  the shape every host's kaval has. Each `connect` mints a fresh object, so
   *  "the same connection" is an identity question, not a value one. */
  async function hostWithHolder(name: string) {
    const d = dir();
    const socketPath = join(d, "pty.sock");
    const gatePath = join(d, "kaval.pid");
    const holderPid = await spawnSocketHolder(socketPath);
    writeFileSync(gatePath, `${holderPid}\t${testStartUnixUs(holderPid)}\n`);
    let dials = 0;
    const endpoint = createEndpoint<string, Identity, Meta>({
      hostId: name,
      home: { dir: d, gatePath, socketPath },
      policy: {
        capability: "not-drainable",
        baked: {
          contractVersion: "test",
          build: { kind: "known", id: "test-build" },
        },
        onContractSkew: { kind: "recycle" },
        onBuildMismatch: { kind: "nudge-human" },
      },
      probe: () => fromAsync(async () => null),
      driver: freshDaemon(socketPath),
      connect: () =>
        fromAsync(async () => {
          dials += 1;
          return { ...compatibleConn(), client: `${name}-${dials}` };
        }),
      log: silentLog,
      onStatus: () => {},
      socketPollMs: 5,
      adoptConnectRetryMs: 5,
    });
    const adopted = await Effect.runPromise(
      endpointPrivate(endpoint).adoptOrEnsure,
    );
    expect(adopted.kind).toBe("adopted-resident");
    return { endpoint, holderPid };
  }

  it("recycling B replaces B's daemon and leaves A's daemon and connection untouched", {
    timeout: 15_000,
  }, async () => {
    const a = await hostWithHolder("A");
    const b = await hostWithHolder("B");
    const aBefore = a.endpoint.current();
    const bBefore = b.endpoint.current();
    expect(aBefore).toBeDefined();
    expect(bBefore).toBeDefined();

    await Effect.runPromise(recycle(b.endpoint, destructiveRecycleSteps()));

    expect(isHolderLive(b.holderPid)).toBe(false);
    const bAfter = b.endpoint.current();
    expect(bAfter).toBeDefined();
    expect(bAfter).not.toBe(bBefore);
    expect(bAfter?.client).toBe("B-2");

    expect(isHolderLive(a.holderPid)).toBe(true);
    expect(a.endpoint.current()).toBe(aBefore);
  });
});

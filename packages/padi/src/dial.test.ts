/**
 * The padi-process e2e — the W2.2 stage-1 acceptance gate.
 *
 * A REAL spawned `padi` process (under tsx's loader, the shipped launcher shape),
 * anchored to a private state-root, dialed over its digest-keyed unix socket:
 *   - the frozen CONTROL CORE handshakes for real (`control.hello` echoes the
 *     state-root + versions; `control.clockNow` answers);
 *   - a terminal ROUND-TRIPS through `padiSurface` over the socket — padi
 *     spawns-or-adopts its OWN kaval under `kaval-<digest>/`, so `lifecycle.create`
 *     → `terminalAttach` (a snapshot frame) → `sendInput` → `screen.state` shows
 *     the echoed output; and
 *   - two padis at DISTINCT state-roots NEVER touch each other's kaval (the #1313
 *     property, by construction): distinct digests → distinct kaval sockets, and a
 *     terminal live on one is NOT_FOUND on the other.
 *
 * Every padi runs on a shared per-file temp `$XDG_RUNTIME_DIR` (so the digest —
 * not the runtime root — is what isolates them), with its own private state-root,
 * and every test reaps the padi AND the detached kaval it spawned.
 *
 * The spawn/dial/reap helpers and the hooks live in `./dial.testlib.ts`. Four
 * tests of this suite that each wait out a real kaval deadline sit in three
 * files of their own, under the same suite name:
 * `dial.kavalComatose.test.ts`, `dial.kavalAnswersLate.test.ts` and
 * `dial.kavalSilent.test.ts`.
 */

import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { describeDaemon } from "@kolu/daemon-test-gate";
import { assertPadiSurfaceCompatible } from "@kolu/padi-client/dial";
import { padiGatePath } from "@kolu/padi-client/rendezvous";
import {
  PADI_SURFACE_VERSION,
  TOPLEVEL_PLACEMENT,
} from "@kolu/padi-client/surface";
import { isContractVersionCompatible } from "@kolu/surface/define";
import { isHolderLive } from "@kolu/surface-daemon";
import { DaemonContractSkewError } from "@kolu/surface-daemon-supervisor";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
  connect,
  gatePid,
  makeStateRoot,
  reap,
  reapStdioFront,
  registerDialHooks,
  sleep,
  spawnPadi,
  spawnPadiStdioFront,
  startPadi,
  stdioClient,
  waitForPadi,
  waitUntil,
} from "./dial.testlib.ts";
import type { TerminalAttachFrame } from "./endpoint.ts";
import { padiKavalSocketPath } from "./stateRoot.ts";

registerDialHooks();

describeDaemon("padi the process — dial acceptance", () => {
  it("handshakes the frozen control core over its socket", async () => {
    const stateRoot = makeStateRoot();
    const p = await startPadi(stateRoot);
    const conn = await connect(p.socketPath);

    const hello = await Effect.runPromise(
      conn.client.control.surface.core.hello(),
    );
    // padi echoes its own identity — the resolved state-root it anchored to.
    expect(hello.stateRoot).toBe(resolve(stateRoot));
    expect(hello.surfaceVersion).toBe(PADI_SURFACE_VERSION);
    expect(hello.controlCoreVersion).toBe("1.0");
    // …and its boot time, stamped once at daemon init (honest uptime source).
    expect(hello.startedAt).toBeGreaterThan(0);

    const clock = await Effect.runPromise(
      conn.client.control.surface.core.clockNow(),
    );
    expect(clock.epochMs).toBeGreaterThan(0);

    await conn.dispose();
    await reap(p);
  }, 40000);

  it("round-trips a terminal through padiSurface over the socket", async () => {
    const stateRoot = makeStateRoot();
    const p = await startPadi(stateRoot);
    const conn = await connect(p.socketPath);

    const { id } = await Effect.runPromise(
      conn.client.padi.surface.lifecycle.create({
        placement: TOPLEVEL_PLACEMENT,
        cwd: makeStateRoot(),
      }),
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    // terminalAttach is the per-subscriber byte stream — its first frame is the
    // snapshot, straight through the socket (proving the delta/fail-through hop).
    const attach = Stream.toAsyncIterable(
      conn.client.padi.surface.terminalAttach.get({ id }),
    )[Symbol.asyncIterator]();
    const first = await attach.next();
    // The first frame is a `snapshot` (contract 3.0 union): the snapshot bytes
    // plus the absolute backfill seed `topLine` the snapshot frame carries.
    // The stream iterator's value type erases to `{}`, so name the REAL frame
    // union (not a hand-rolled shape) and narrow on its discriminant: the
    // `snapshot` arm carries `data` + the absolute `topLine` seed.
    const firstFrame = first.value as TerminalAttachFrame;
    if (firstFrame.kind !== "snapshot")
      throw new Error(`expected a snapshot frame, got ${firstFrame.kind}`);
    expect(typeof firstFrame.data).toBe("string");
    expect(typeof firstFrame.topLine).toBe("number");

    // Drive the PTY through the lifecycle procedure and read it back off the
    // screen procedure — a full round-trip through padi's OWN kaval.
    await Effect.runPromise(
      conn.client.padi.surface.lifecycle.sendInput({
        id,
        data: "echo DIALMARK\r",
      }),
    );
    let screen = "";
    for (let i = 0; i < 120 && !screen.includes("DIALMARK"); i++) {
      screen = await Effect.runPromise(
        conn.client.padi.surface.screen.state({ id }),
      );
      if (!screen.includes("DIALMARK")) await sleep(50);
    }
    expect(screen).toContain("DIALMARK");

    await conn.dispose();
    await reap(p);
  }, 40000);

  it("two padis at distinct state-roots never touch each other's kaval", async () => {
    const srA = makeStateRoot();
    const srB = makeStateRoot();
    // Distinct state-roots → distinct digests → distinct kaval sockets, under the
    // SAME runtime root. This is the #1313 isolation, by construction.
    expect(padiKavalSocketPath(srA)).not.toBe(padiKavalSocketPath(srB));

    const a = await startPadi(srA);
    const b = await startPadi(srB);
    const connA = await connect(a.socketPath);
    const connB = await connect(b.socketPath);

    const { id } = await Effect.runPromise(
      connA.client.padi.surface.lifecycle.create({
        placement: TOPLEVEL_PLACEMENT,
        cwd: makeStateRoot(),
      }),
    );
    // A's terminal is live on A…
    expect(
      typeof (await Effect.runPromise(
        connA.client.padi.surface.screen.state({ id }),
      )),
    ).toBe("string");
    // …and INVISIBLE to B — its own kaval never saw it (a typed NOT_FOUND).
    await expect(
      Effect.runPromise(connB.client.padi.surface.screen.state({ id })),
    ).rejects.toThrow();

    await connA.dispose();
    await connB.dispose();
    await reap(a);
    await reap(b);
  }, 60000);

  it("the frozen control core stays reachable UNDER a padiSurface version skew", async () => {
    // THE reason the control core exists: when a binder and padi disagree on the
    // `padiSurface` version, the ONE moment you need "restart the other side" is
    // the moment the versioned surface can't be trusted. So the frozen core must
    // be reachable on the SAME socket regardless of the surface-version verdict —
    // if a versioned handshake gated the whole connection, the upgrade path would
    // dead-end and the core would be frozen in name only.
    const stateRoot = makeStateRoot();
    const p = await startPadi(stateRoot);
    const conn = await connect(p.socketPath);

    // A binder NEWER than this padi — it requires the major ABOVE whatever this
    // build serves — reads the running version from the FROZEN control-core
    // `hello` (the call that must work at a mismatch) and finds it INCOMPATIBLE,
    // so it REFUSES to bind the versioned surface. The required version is
    // DERIVED from `PADI_SURFACE_VERSION` rather than spelled as a literal,
    // because a literal rots the day the constant catches up to it and silently
    // becomes an assertion that compatibility HOLDS — which is what the old
    // "5.0" spelling did, and then what "6.0" did the day padi reached 6.0.
    const oneMajorUp = `${Number(PADI_SURFACE_VERSION.split(".")[0]) + 1}.0`;
    const hello = await Effect.runPromise(
      conn.client.control.surface.core.hello(),
    );
    expect(hello.surfaceVersion).toBe(PADI_SURFACE_VERSION);
    expect(isContractVersionCompatible(hello.surfaceVersion, oneMajorUp)).toBe(
      false,
    );

    // …yet the newer binder can DRAIN this padi on that same socket to converge on
    // the newer closure (persist + exit; the PTYs survive in kaval). This is the
    // upgrade path the frozen core guarantees. The contract is "the caller observes
    // the socket CLOSE", so the drain call may resolve OR reject as the socket tears
    // down mid-response — either way the load-bearing proof is that padi exits
    // cleanly (0), i.e. drain reached the frozen core and did its job.
    await Effect.runPromise(conn.client.control.surface.core.drain()).catch(
      () => {},
    );
    expect(await p.exited).toBe(0);

    try {
      await conn.dispose();
    } catch {
      // padi has already drained + closed the socket — nothing to dispose.
    }
    // padi exited via drain (not our SIGTERM), so afterEach skips it; reap here to
    // SIGKILL the detached kaval it left behind.
    await reap(p);
  }, 40000);

  it("reaps padi AND its kaval when the bound run pid dies (boundToPid, cross-process)", async () => {
    // The class-wide leak fix, proven across the process boundary: a sentinel process
    // stands in for the run/harness, so we can kill IT and watch padi + kaval self-reap
    // without taking vitest down. This is the end-to-end proof the manual verification
    // showed — env → `daemonLifetimeFromEnv` → `boundToPid` reaches a REAL spawned padi,
    // AND padi forwards the bind into the kaval it spawns, so ONE kill of the run pid
    // fells BOTH daemons even when no teardown hook runs.
    const sentinel = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 600000)"],
      { stdio: "ignore" },
    );
    if (sentinel.pid === undefined) throw new Error("sentinel failed to start");
    try {
      const stateRoot = makeStateRoot();
      const p = spawnPadi(stateRoot, sentinel.pid);
      await waitForPadi(p.socketPath);
      const padiGate = padiGatePath(p.socketPath);
      const kavalGate = join(dirname(p.kavalSocket), "kaval.pid");
      // Both daemons are up, gated by their OWN pids (not the sentinel's).
      await waitUntil(
        () => gatePid(kavalGate) !== undefined,
        15000,
        "kaval never came up under the bound padi",
      );
      expect(gatePid(padiGate)).toBeGreaterThan(0);

      // Kill the bound run: both poll it gone (production ~2s cadence) and exit
      // cleanly, RELEASING their gate + socket — nothing left behind a skipped hook.
      sentinel.kill("SIGKILL");
      expect(await p.exited).toBe(0);
      await waitUntil(
        () => gatePid(kavalGate) === undefined,
        15000,
        "kaval did not self-reap after the bound run pid died",
      );
      expect(gatePid(padiGate)).toBeUndefined();
    } finally {
      // If an assertion above threw before the kill, don't leak the sentinel.
      try {
        sentinel.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }, 60000);

  it("reaps a SIGSTOP'd kaval after the bound run pid dies — TERM is not enough (#2178)", async () => {
    // The in-process poll + SIGTERM handler live on kaval's event loop. A
    // comatose kaval (SIGSTOP here; fd exhaustion in the field) can neither
    // poll the bind pid nor honour SIGTERM — TERM left all five petit
    // orphans up; KILL reaped them. The sibling watchdog must still fell it.
    const sentinel = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 600000)"],
      { stdio: "ignore" },
    );
    if (sentinel.pid === undefined) throw new Error("sentinel failed to start");
    let kavalPid: number | undefined;
    try {
      const stateRoot = makeStateRoot();
      const p = spawnPadi(stateRoot, sentinel.pid);
      await waitForPadi(p.socketPath);
      const kavalGate = join(dirname(p.kavalSocket), "kaval.pid");
      await waitUntil(
        () => gatePid(kavalGate) !== undefined,
        15000,
        "kaval never came up under the bound padi",
      );
      kavalPid = gatePid(kavalGate);
      if (kavalPid === undefined) throw new Error("no kaval pid to wedge");
      expect(isHolderLive(kavalPid)).toBe(true);

      process.kill(kavalPid, "SIGSTOP");
      // Reproduce the field: SIGTERM is a no-op while the process is stopped.
      process.kill(kavalPid, "SIGTERM");
      await sleep(400);
      expect(
        isHolderLive(kavalPid),
        "SIGTERM must not reap a stopped kaval",
      ).toBe(true);

      sentinel.kill("SIGKILL");
      await waitUntil(
        () => kavalPid !== undefined && !isHolderLive(kavalPid),
        15000,
        "wedged kaval survived the bound run pid dying — #2178, SIGKILL never landed",
      );
    } finally {
      try {
        sentinel.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      if (kavalPid !== undefined) {
        try {
          process.kill(kavalPid, "SIGCONT");
        } catch {
          // Already reaped — the happy path.
        }
        try {
          process.kill(kavalPid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  }, 60000);
});

describeDaemon(
  "padi the process — dialed over a stdio front (the ssh transport, minus ssh)",
  () => {
    // These prove the SAME control-core handshake + terminal round-trip the socket
    // tests above prove, but through `padi --stdio` + `frontDaemonOverStdio` +
    // `stdioLink` — the exact byte path kolu-server's remote binding rides over ssh
    // (`getHostSession({ binary: "padi", extraArgs: ["--stdio"] })`). No ssh here:
    // the front's own piped stdio is the wire, so the relay is exercised on its own.

    it("handshakes the frozen control core through the byte relay", async () => {
      const stateRoot = makeStateRoot();
      const front = spawnPadiStdioFront(stateRoot);
      // The durable padi comes up behind the front (which adopt-or-spawns it); wait
      // on its digest socket directly, then drive the front's relayed client.
      await waitForPadi(front.socketPath);
      const { client } = await stdioClient(front);

      const hello = await Effect.runPromise(
        client.control.surface.core.hello(),
      );
      expect(hello.stateRoot).toBe(resolve(stateRoot));
      expect(hello.surfaceVersion).toBe(PADI_SURFACE_VERSION);
      expect(hello.controlCoreVersion).toBe("1.0");
      expect(hello.startedAt).toBeGreaterThan(0);

      const clock = await Effect.runPromise(
        client.control.surface.core.clockNow(),
      );
      expect(clock.epochMs).toBeGreaterThan(0);

      await reapStdioFront(front);
    }, 40000);

    it("round-trips a terminal through padiSurface over the byte relay", async () => {
      const stateRoot = makeStateRoot();
      const front = spawnPadiStdioFront(stateRoot);
      await waitForPadi(front.socketPath);
      const { client } = await stdioClient(front);

      const { id } = await Effect.runPromise(
        client.padi.surface.lifecycle.create({
          placement: TOPLEVEL_PLACEMENT,
          cwd: makeStateRoot(),
        }),
      );
      expect(id).toMatch(/^[0-9a-f-]{36}$/);

      // terminalAttach is the per-subscriber byte stream (delta/fail-through) — its
      // first frame is the snapshot, relayed straight through the front.
      const attach = Stream.toAsyncIterable(
        client.padi.surface.terminalAttach.get({ id }),
      )[Symbol.asyncIterator]();
      const first = await attach.next();
      // `snapshot` union frame (contract 3.0) relayed straight through the front.
      // The stream iterator's value type erases to `{}`, so name the REAL frame
      // union (not a hand-rolled shape) and narrow on its discriminant: the
      // `snapshot` arm carries `data` + the absolute `topLine` seed.
      const firstFrame = first.value as TerminalAttachFrame;
      if (firstFrame.kind !== "snapshot")
        throw new Error(`expected a snapshot frame, got ${firstFrame.kind}`);
      expect(typeof firstFrame.data).toBe("string");
      expect(typeof firstFrame.topLine).toBe("number");

      await Effect.runPromise(
        client.padi.surface.lifecycle.sendInput({
          id,
          data: "echo FRONTMARK\r",
        }),
      );
      let screen = "";
      for (let i = 0; i < 120 && !screen.includes("FRONTMARK"); i++) {
        screen = await Effect.runPromise(
          client.padi.surface.screen.state({ id }),
        );
        if (!screen.includes("FRONTMARK")) await sleep(50);
      }
      expect(screen).toContain("FRONTMARK");

      await reapStdioFront(front);
    }, 40000);

    it("the durable daemon SURVIVES the front dropping (detach → reattach)", async () => {
      // The mosh/dtach property the remote binding leans on: a front is a proxy, so
      // killing it must leave the padi + its kaval + a live PTY standing, and a
      // FRESH front must adopt the same daemon and find the terminal still there.
      const stateRoot = makeStateRoot();
      const front1 = spawnPadiStdioFront(stateRoot);
      await waitForPadi(front1.socketPath);
      const { client: client1 } = await stdioClient(front1);
      const { id } = await Effect.runPromise(
        client1.padi.surface.lifecycle.create({
          placement: TOPLEVEL_PLACEMENT,
          cwd: makeStateRoot(),
        }),
      );
      await Effect.runPromise(
        client1.padi.surface.lifecycle.sendInput({
          id,
          data: "echo SURVIVOR\r",
        }),
      );

      // Drop the first front (SIGTERM the proxy only) — the detached daemon lives.
      front1.child.kill("SIGTERM");
      await front1.exited;

      // A second front adopts the SAME durable daemon (its socket is still bound),
      // and the terminal created through the first front is still there.
      const front2 = spawnPadiStdioFront(stateRoot);
      await waitForPadi(front2.socketPath);
      const { client: client2 } = await stdioClient(front2);
      let screen = "";
      for (let i = 0; i < 120 && !screen.includes("SURVIVOR"); i++) {
        screen = await Effect.runPromise(
          client2.padi.surface.screen.state({ id }),
        );
        if (!screen.includes("SURVIVOR")) await sleep(50);
      }
      expect(screen).toContain("SURVIVOR");

      await reapStdioFront(front2);
    }, 60000);
  },
);

/**
 * The dial kit's ONE compatibility judgement — pure, no process. Both transports
 * run it: `connectPadi` after the local-socket handshake, and `padi-tui --host`'s
 * ssh probe after the remote control-core `hello`. Testing it here pins the shared
 * gate so the two transports can't drift.
 */
describe("assertPadiSurfaceCompatible", () => {
  const parts = PADI_SURFACE_VERSION.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;

  it("passes an exactly-matching padiSurface version", () => {
    expect(() =>
      assertPadiSurfaceCompatible(PADI_SURFACE_VERSION),
    ).not.toThrow();
  });

  it("passes a newer MINOR (a padi ahead this client can still speak)", () => {
    expect(() =>
      assertPadiSurfaceCompatible(`${major}.${minor + 1}`),
    ).not.toThrow();
  });

  it("REFUSES a newer MAJOR with a loud DaemonContractSkewError", () => {
    expect(() => assertPadiSurfaceCompatible(`${major + 1}.0`)).toThrow(
      DaemonContractSkewError,
    );
    expect(() => assertPadiSurfaceCompatible(`${major + 1}.0`)).toThrow(
      /contract skew/,
    );
  });

  it("REFUSES an older version (a padi too old for this client)", () => {
    // "Too old" is an earlier minor within the same major, or an earlier major
    // entirely. At a `.0` build (this major's floor) only the earlier-major form
    // is expressible, so pick whichever is genuinely older than this build — this
    // keeps the older-skew covered even at a fresh major (4.0), where an in-major
    // older minor doesn't exist.
    const older = minor > 0 ? `${major}.${minor - 1}` : `${major - 1}.0`;
    expect(() => assertPadiSurfaceCompatible(older)).toThrow(
      DaemonContractSkewError,
    );
  });

  it("REFUSES an unparseable version string", () => {
    expect(() => assertPadiSurfaceCompatible("not-a-version")).toThrow(
      DaemonContractSkewError,
    );
  });
});

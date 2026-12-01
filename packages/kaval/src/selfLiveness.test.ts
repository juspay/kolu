/**
 * kaval's self-liveness falsifier (juspay/kolu#2101 N2).
 *
 * Drives the REAL mechanism end to end below the process boundary: a real
 * `serveOverUnixSocket` listener carrying the real kaval daemon surface, and the
 * real `startKavalSelfLiveness` loop dialing that socket and reading
 * `system.version` over it. The wedge is applied by taking the listener away —
 * the daemon's own address stops answering while the loop keeps running, which is
 * the shape the loop exists to notice.
 *
 * The exit ITSELF (the G2 fault arm ending the tenure non-zero) is pinned across
 * the process boundary in `socketDaemon.test.ts`; here we pin the decision the
 * arm is wired to.
 */
import { mkdtempSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@kolu/log/loggerStubs.testutil";
import {
  serveOverUnixSocket,
  type UnixSocketListener,
} from "@kolu/surface/unix-socket";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serveKavalDaemonSurface } from "./daemonSurface.ts";
import { createInProcessPtyHost } from "./inProcessPtyHost.ts";
import {
  isResumeAfterSuspension,
  SELF_PROBE_CEILING,
  SELF_PROBE_INTERVAL_MS,
  SUSPENSION_GAP_MS,
  startKavalSelfLiveness,
} from "./selfLiveness.ts";

/** The loop's cadence under test. Small so a streak is milliseconds, not
 *  half a minute; the CEILING under test is the production one. */
const POLL_MS = 20;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function freshSocketPath(): string {
  return join(mkdtempSync(join(tmpdir(), "kaval-selfprobe-")), "pty-host.sock");
}

/** A unix-socket relay in front of a real daemon socket: the shape a busy
 *  machine produces — the peer is alive, the answer is just late.
 *
 *  `delay` holds every server→client chunk for `ms` and then forwards it;
 *  `blackhole` accepts the connection and never says anything at all. */
type RelayMode = { kind: "delay"; ms: number } | { kind: "blackhole" };

async function startRelay(
  target: string,
  mode: RelayMode,
): Promise<{
  path: string;
  accepted: Socket[];
  close: () => Promise<void>;
}> {
  const path = freshSocketPath();
  const accepted: Socket[] = [];
  const server = createServer((client) => {
    accepted.push(client);
    client.on("error", () => {});
    if (mode.kind === "blackhole") {
      // Never answer. Drained all the same, so the peer's own close reaches
      // this socket's 'close' instead of sitting behind an unread buffer.
      client.resume();
      return;
    }
    const upstream = createConnection(target);
    upstream.on("error", () => client.destroy());
    client.pipe(upstream);
    upstream.on("data", (chunk) =>
      setTimeout(() => {
        if (!client.destroyed) client.write(chunk);
      }, mode.ms),
    );
    client.on("close", () => upstream.destroy());
  });
  const listening = Promise.withResolvers<void>();
  server.listen(path, () => listening.resolve());
  await listening.promise;
  return {
    path,
    accepted,
    close: () => {
      for (const socket of accepted) socket.destroy();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      return closed.promise;
    },
  };
}

async function serveRealKaval(socketPath: string): Promise<{
  listener: UnixSocketListener;
  close: () => Promise<void>;
}> {
  const ptyHost = createInProcessPtyHost({
    log: silentLogger,
    rcDir: mkdtempSync(join(tmpdir(), "kaval-selfprobe-rc-")),
    lifetime: { kind: "forever" },
  });
  const surface = serveKavalDaemonSurface({
    ptyHost,
    stateRoot: mkdtempSync(join(tmpdir(), "kaval-selfprobe-sr-")),
  });
  const listener = await serveOverUnixSocket({
    socketPath,
    group: surface.group,
    handlers: surface.handlers,
    log: silentLogger,
  });
  return {
    listener,
    close: async () => {
      listener.close();
      await surface.close();
    },
  };
}

describe("isResumeAfterSuspension — the wall-clock-jump rule", () => {
  it("an on-time tick is not a resume", () => {
    expect(isResumeAfterSuspension(0)).toBe(false);
  });

  it("a tick late by less than the gap is a busy box, not a resume", () => {
    expect(isResumeAfterSuspension(SUSPENSION_GAP_MS)).toBe(false);
  });

  it("a tick late by more than two cadences is a resume", () => {
    expect(isResumeAfterSuspension(SUSPENSION_GAP_MS + 1)).toBe(true);
    expect(isResumeAfterSuspension(3 * 60 * 60 * 1000)).toBe(true);
  });

  it("the gap is derived from the cadence, not picked", () => {
    expect(SUSPENSION_GAP_MS).toBe(SELF_PROBE_INTERVAL_MS * 2);
  });
});

describe("startKavalSelfLiveness — the daemon proves it can serve, or exits", () => {
  const stops: (() => void)[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) stop();
    for (const close of closers.splice(0)) await close();
  });

  it("a HEALTHY daemon never self-exits, over many cadences", async () => {
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    closers.push(served.close);
    const onExhausted = vi.fn();
    stops.push(
      startKavalSelfLiveness({
        socketPath,
        log: silentLogger,
        onExhausted,
        pollMs: POLL_MS,
      }),
    );
    // Many times the ceiling: a loop that mis-classified a healthy round-trip
    // would have exhausted several budgets over this window.
    await sleep(POLL_MS * SELF_PROBE_CEILING * 8);
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it("EXITS when its own address stops answering, and only at the ceiling", async () => {
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    const onExhausted = vi.fn();
    const warn = vi.fn();
    stops.push(
      startKavalSelfLiveness({
        socketPath,
        log: { ...silentLogger, warn },
        onExhausted,
        pollMs: POLL_MS,
      }),
    );
    // Prove it was healthy first, so the exhaustion below is attributable to the
    // wedge and not to a loop that was failing all along.
    await sleep(POLL_MS * 3);
    expect(onExhausted).not.toHaveBeenCalled();

    // The wedge: the daemon's own address stops answering while the loop runs on.
    await served.close();

    await vi.waitFor(() => expect(onExhausted).toHaveBeenCalledTimes(1), {
      timeout: POLL_MS * SELF_PROBE_CEILING * 20,
    });
    // Fires ONCE and then stands down — the fault arm is not re-armed per tick.
    await sleep(POLL_MS * SELF_PROBE_CEILING * 4);
    expect(onExhausted).toHaveBeenCalledTimes(1);
    // A REFUSED dial is "nothing is listening", not "accepted and mute": the
    // journal must not call a gone listener unanswered (item 6). A probe that
    // was already IN FLIGHT when the listener closed fails first with the
    // broken connection — an accepted dial, so `unanswered` is the true word
    // for it — and then the loop's next dial is refused. What is pinned is
    // that the refused dials are classified, not which failure came first.
    const outcomes = warn.mock.calls.map((call) => call[0].outcome as string);
    expect(outcomes).toContain("not-listening");
  });

  it("a DISARMED loop never fires — a clean shutdown cannot race a fault exit", async () => {
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    const onExhausted = vi.fn();
    const stop = startKavalSelfLiveness({
      socketPath,
      log: silentLogger,
      onExhausted,
      pollMs: POLL_MS,
    });
    // The shutdown order the daemon uses: disarm, THEN take the listener down.
    stop();
    await served.close();
    await sleep(POLL_MS * SELF_PROBE_CEILING * 8);
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it("a daemon that answers LATE is never ended", async () => {
    // The field incident: a serving kaval answering in 8–14 s, on a machine
    // under heavy load. The relay holds every answer for 150 ms, well inside the
    // seamed deadline and far past nothing — a probe abandoned on a short
    // deadline would count three of these and exit.
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    closers.push(served.close);
    const relay = await startRelay(socketPath, { kind: "delay", ms: 150 });
    closers.push(relay.close);
    const onExhausted = vi.fn();
    stops.push(
      startKavalSelfLiveness({
        socketPath: relay.path,
        log: silentLogger,
        onExhausted,
        pollMs: POLL_MS,
        deadlineMs: 2_000,
      }),
    );
    // Many times the ceiling: a late answer is an answer.
    await sleep(3_000);
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it("a daemon that accepts and never answers is ended, at the ceiling", async () => {
    // The #2101 coma shape: the dial is accepted, then silence for the whole
    // deadline, three times.
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    closers.push(served.close);
    const relay = await startRelay(socketPath, { kind: "blackhole" });
    closers.push(relay.close);
    const onExhausted = vi.fn();
    stops.push(
      startKavalSelfLiveness({
        socketPath: relay.path,
        log: silentLogger,
        onExhausted,
        pollMs: POLL_MS,
        deadlineMs: 100,
      }),
    );
    await vi.waitFor(() => expect(onExhausted).toHaveBeenCalledTimes(1), {
      timeout: 10_000,
    });
    // "At the ceiling" is the whole claim: exactly one dial per probe, and no
    // fourth probe after the exit was decided.
    expect(relay.accepted.length).toBe(SELF_PROBE_CEILING);
    await sleep(1_000);
    expect(onExhausted).toHaveBeenCalledTimes(1);
    expect(relay.accepted.length).toBe(SELF_PROBE_CEILING);
  });

  it("a failed self-probe is one line, with its run and its latency", async () => {
    // The journal must show a streak building towards the exit — the thing this
    // module could not answer in the field.
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    closers.push(served.close);
    const relay = await startRelay(socketPath, { kind: "blackhole" });
    closers.push(relay.close);
    const warn = vi.fn();
    stops.push(
      startKavalSelfLiveness({
        socketPath: relay.path,
        log: { ...silentLogger, warn },
        onExhausted: vi.fn(),
        pollMs: POLL_MS,
        deadlineMs: 100,
      }),
    );
    await vi.waitFor(() => expect(warn).toHaveBeenCalled(), {
      timeout: 10_000,
    });
    const line = warn.mock.calls[0]![0];
    expect(line).toMatchObject({
      probe: "self",
      outcome: "unanswered",
      run: 1,
      ceiling: SELF_PROBE_CEILING,
    });
    expect(typeof line.tookMs).toBe("number");
  });

  it("stopping the loop ends an in-flight probe", async () => {
    // A disarmed daemon must not be held open for the coma deadline by its own
    // probe: the connection the probe opened has to close.
    const socketPath = freshSocketPath();
    const served = await serveRealKaval(socketPath);
    closers.push(served.close);
    const relay = await startRelay(socketPath, { kind: "blackhole" });
    closers.push(relay.close);
    const onExhausted = vi.fn();
    const stop = startKavalSelfLiveness({
      socketPath: relay.path,
      log: silentLogger,
      onExhausted,
      pollMs: POLL_MS,
      deadlineMs: 60_000,
    });
    stops.push(stop);
    await vi.waitFor(() => expect(relay.accepted.length).toBeGreaterThan(0), {
      timeout: 5_000,
    });
    const probe = relay.accepted.at(0);
    if (probe === undefined) throw new Error("relay never accepted the probe");
    const closed = Promise.withResolvers<void>();
    probe.on("close", () => closed.resolve());
    stop();
    await vi.waitFor(() => expect(probe.destroyed).toBe(true), {
      timeout: 1_000,
    });
    await closed.promise;
    expect(onExhausted).not.toHaveBeenCalled();
  });
});

/**
 * `unixSocketConnector` against a REAL unix socket in a temp dir. No surface
 * server is stood up: the facts under test are the transport's — what absence
 * classifies as, and that the connection's `closed` is the socket's own close —
 * and a bare `net.createServer` produces all three honestly.
 *
 * Every wait here is a real event (`listening`, `close`, the connection's own
 * `closed` promise). A timer would make the suite's verdict depend on a guess.
 */
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as breathe } from "node:timers/promises";
import { defineSurface } from "@kolu/surface/define";
import {
  RPC_PING_FATAL_SILENCE_MS,
  RPC_PING_TIMEOUT_MS,
} from "@kolu/surface/keepAlive";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type ClosedInfo,
  ConnectError,
  type ConnectContext,
  EndpointAbsentError,
} from "./session";
import { unixSocketConnector } from "./unixSocketConnector";

/** Any real surface will do — the suite never issues a call, it only needs a
 *  group the link can be built over. */
const probeSurface = defineSurface({
  cells: { ping: { schema: Schema.String, default: "" } },
});

/** The loop's context, reduced to what a dial reads. `connecting` is recorded so
 *  the success case can assert the connector announced the transport. */
function fakeCtx(): ConnectContext & { connectingCalls: number } {
  const ctx = {
    connectingCalls: 0,
    localProgress: () => {},
    remoteProgress: () => {},
    activity: () => {},
    provisioning: () => {},
    connecting: () => {
      ctx.connectingCalls += 1;
    },
    signal: new AbortController().signal,
    campaignEpoch: 0,
  };
  return ctx;
}

const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "unix-connector-"));
  dirs.push(dir);
  return dir;
}

function connectorFor(socketPath: string) {
  return unixSocketConnector({
    socketPath: () => socketPath,
    group: probeSurface.group,
    client: (dispatch) => ({ dispatch }),
    describe: "probe daemon",
  });
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("unixSocketConnector", () => {
  it("throws EndpointAbsentError when no socket file exists (ENOENT)", async () => {
    const connect = connectorFor(join(tempDir(), "absent.sock"));
    const err = await connect(fakeCtx()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(EndpointAbsentError);
    // The absence arm must still classify through every existing ConnectError path.
    expect(err).toBeInstanceOf(ConnectError);
    expect((err as ConnectError).failureCause).toBe("network");
    expect((err as Error).message).toContain("absent.sock");
  });

  it("throws EndpointAbsentError when the path exists but refuses (ECONNREFUSED)", async () => {
    const dir = tempDir();
    const socketPath = join(dir, "stale.sock");
    // A SOCKET file nobody is bound to — exactly the leftover a crashed daemon
    // leaves. A regular file is NOT that: on darwin, connecting to one is
    // ENOTSOCK, not ECONNREFUSED, so the fixture must be a real socket. Bind
    // one, move it out from under libuv's remembered name, then close the
    // listener — the file survives, listenerless, at `socketPath`.
    const bound = join(dir, "bound.sock");
    const server = createServer();
    servers.push(server);
    server.listen(bound);
    await once(server, "listening");
    renameSync(bound, socketPath);
    server.close();
    await once(server, "close");

    const err = await connectorFor(socketPath)(fakeCtx()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(EndpointAbsentError);
    expect(err).toBeInstanceOf(ConnectError);
  });

  it("a live socket yields a Connection whose closed resolves endpoint-down, with an idempotent teardown", async () => {
    const socketPath = join(tempDir(), "live.sock");
    let accepted: Socket | undefined;
    const acceptedOnce = new Promise<Socket>((resolve) => {
      const server = createServer((sock) => {
        accepted = sock;
        resolve(sock);
      });
      servers.push(server);
      server.listen(socketPath);
    });
    await once(servers[0] as Server, "listening");

    const ctx = fakeCtx();
    const connection = await connectorFor(socketPath)(ctx);
    expect(ctx.connectingCalls).toBe(1);
    expect(connection.dispatch).toBeDefined();

    // The server hangs up: the endpoint went away, which is the ONE closed verdict
    // this transport can produce.
    (await acceptedOnce).destroy();
    expect(await connection.closed).toEqual({ kind: "endpoint-down" });

    // Teardown runs on overlapping paths (recheck, destroy); twice must be safe.
    connection.teardown();
    connection.teardown();
    expect(accepted?.destroyed).toBe(true);
  });

  it("a daemon that accepts and then never writes is ended by the link's keep-alive: closed resolves link-ended in 60–65s and the socket is gone", async () => {
    // A virtual clock for the pinger, real bytes for the socket. `setImmediate`
    // and the socket's own events stay real; the steps below breathe so they
    // run between ticks.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
        "performance",
      ],
    });
    const accepted: Socket[] = [];
    try {
      const socketPath = join(tempDir(), "mute.sock");
      const server = createServer((sock) => {
        accepted.push(sock);
        // Read and dropped, never answered: draining is what lets the far
        // end's EOF (and so this socket's `close`) be seen at all.
        sock.resume();
      });
      servers.push(server);
      server.listen(socketPath);
      await once(server, "listening");

      const connection = await connectorFor(socketPath)(fakeCtx());
      let closedWith: ClosedInfo | undefined;
      let closedAt: number | undefined;
      void connection.closed.then((info) => {
        closedWith = info;
        closedAt = Date.now();
      });
      // One parked call starts the link's run, and with it the keep-alive.
      let parkedSettled = false;
      const parked = Effect.runPromise(
        Effect.flip(
          connection.dispatch?.unary("surface/system/live", {}) ??
            Effect.die("no dispatch"),
        ),
      ).finally(() => {
        parkedSettled = true;
      });
      await breathe(20);
      expect(accepted).toHaveLength(1);
      let peerClosed = false;
      (accepted[0] as Socket).once("close", () => {
        peerClosed = true;
      });
      const silentFrom = Date.now();

      // Step until the connection has closed, the parked call has been failed
      // and the far end has seen its socket go. Effect's own scheduling rides
      // the faked timers, so the clock keeps moving while anything is pending.
      for (
        let walked = 0;
        (closedWith === undefined || !parkedSettled || !peerClosed) &&
        walked <= 2 * RPC_PING_FATAL_SILENCE_MS;
        walked += 1_000
      ) {
        await vi.advanceTimersByTimeAsync(1_000);
        await breathe(2);
      }
      expect(closedWith).toEqual({
        kind: "link-ended",
        death: "keepAliveUnanswered",
      });
      const silence = (closedAt ?? Number.NaN) - silentFrom;
      expect(silence).toBeGreaterThan(RPC_PING_TIMEOUT_MS);
      expect(silence).toBeLessThanOrEqual(RPC_PING_FATAL_SILENCE_MS + 1_000);
      // The parked call is failed, not left hanging on a dead link…
      expect(parkedSettled).toBe(true);
      await parked;
      // …and the far end sees the socket go: the connector did not leave it
      // open beside a dead link.
      expect(peerClosed).toBe(true);
      connection.teardown();
    } finally {
      vi.useRealTimers();
      // The server's `close` waits on every accepted socket.
      for (const sock of accepted) sock.destroy();
    }
  });
});

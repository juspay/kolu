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
import { SurfaceStdioTransportClosed } from "@kolu/surface/errors";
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

  /** A daemon that accepts and then never writes, dialled through the
   *  connector on a virtual clock (real bytes, real socket events; the steps
   *  breathe so they run between ticks). With `park`, one call is left waiting
   *  on the link. Walks until the connection has closed, the parked call (if
   *  any) has been failed and the far end has seen its socket go. */
  async function muteDaemon(opts: { park: boolean }) {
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
      const silentFrom = Date.now();
      let closedWith: ClosedInfo | undefined;
      let closedAt: number | undefined;
      void connection.closed.then((info) => {
        closedWith = info;
        closedAt = Date.now();
      });
      let parkedFailure: unknown;
      let parkedSettled = !opts.park;
      if (opts.park) {
        void Effect.runPromise(
          Effect.flip(
            connection.dispatch?.unary("surface/system/live", {}) ??
              Effect.die("no dispatch"),
          ),
        ).then((failure) => {
          parkedFailure = failure;
          parkedSettled = true;
        });
      }
      await breathe(20);
      expect(accepted).toHaveLength(1);
      let peerClosed = false;
      (accepted[0] as Socket).once("close", () => {
        peerClosed = true;
      });

      // Effect's own scheduling rides the faked timers, so the clock keeps
      // moving while anything is pending.
      for (
        let walked = 0;
        (closedWith === undefined || !parkedSettled || !peerClosed) &&
        walked <= 2 * RPC_PING_FATAL_SILENCE_MS;
        walked += 1_000
      ) {
        await vi.advanceTimersByTimeAsync(1_000);
        await breathe(2);
      }
      connection.teardown();
      return {
        closedWith,
        silence: (closedAt ?? Number.NaN) - silentFrom,
        parkedSettled,
        parkedFailure,
        peerClosed,
      };
    } finally {
      vi.useRealTimers();
      // The server's `close` waits on every accepted socket.
      for (const sock of accepted) sock.destroy();
    }
  }

  it("a daemon that accepts and then never writes is ended by the link's keep-alive with no call parked: closed resolves link-ended in 60–65s and the socket is gone", async () => {
    // The bound on a peer that is really gone must not rest on anyone sending
    // a request: the link's keep-alive runs from the moment the link is built.
    const r = await muteDaemon({ park: false });
    expect(r.closedWith).toEqual({
      kind: "link-ended",
      death: "keepAliveUnanswered",
    });
    expect(r.silence).toBeGreaterThan(RPC_PING_TIMEOUT_MS);
    expect(r.silence).toBeLessThanOrEqual(RPC_PING_FATAL_SILENCE_MS + 1_000);
    // The far end sees the socket go: the connector did not leave it open
    // beside a dead link.
    expect(r.peerClosed).toBe(true);
  });

  it("a call parked on that link is told the keep-alive's death, not the teardown's", async () => {
    // The connector tears the link down when it ends itself. A call cut by
    // that teardown must still read why the link ended — `keepAliveUnanswered`
    // — not "disposed by its owner", which a consumer reads as its own doing.
    const r = await muteDaemon({ park: true });
    expect(r.closedWith).toEqual({
      kind: "link-ended",
      death: "keepAliveUnanswered",
    });
    expect(r.parkedSettled).toBe(true);
    expect(r.parkedFailure).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((r.parkedFailure as SurfaceStdioTransportClosed).death).toBe(
      "keepAliveUnanswered",
    );
  });

  it("a daemon whose first line is not a frame is closed as link-ended / undecodableFrame, with nothing logged", async () => {
    // The line can land before the connector has finished building its link:
    // the end must still close the connection and release the link.
    const socketPath = join(tempDir(), "garbled.sock");
    const accepted: Socket[] = [];
    const server = createServer((sock) => {
      accepted.push(sock);
      sock.resume();
      sock.write("not a protocol frame\n");
    });
    servers.push(server);
    server.listen(socketPath);
    await once(server, "listening");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const firstPeer = once(server, "connection");
      const connection = await connectorFor(socketPath)(fakeCtx());
      const [peer] = (await firstPeer) as [Socket];
      const peerClosed = peer.closed ? Promise.resolve() : once(peer, "close");
      expect(await connection.closed).toEqual({
        kind: "link-ended",
        death: "undecodableFrame",
      });
      await peerClosed;
      expect(logged).not.toHaveBeenCalled();
      connection.teardown();
    } finally {
      logged.mockRestore();
      for (const sock of accepted) sock.destroy();
    }
  });
});

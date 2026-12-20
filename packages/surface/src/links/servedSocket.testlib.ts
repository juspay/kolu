/**
 * A `websocketLink` whose sockets land on a REAL served surface, without a
 * server process — shared by `socketRedialLaws.test.ts` and the tab's
 * second-connection tests (`../solid/secondConnection.test.ts`).
 *
 * `FakeWebSocket` is enough of the `WebSocket` API for `Socket.fromWebSocket`;
 * two of them can be PAIRED so a client↔server round trip really happens.
 * `servedHarness()` pairs every socket a link dials with a server-side twin
 * running its own `RpcServer` over ONE shared server state, and leaves each
 * client socket CONNECTING until the test opens it. Per pair the test can
 * `cut(n)` (silence for good), or `stall(n)` / `resume(n)` (hold every frame in
 * both directions, then release them in order — nothing is closed).
 */

import { NetAddress } from "effect/net";
import { Effect, Exit, Layer, Schema, Scope, Stream } from "effect";
import { RpcServer } from "effect/rpc";
import { Socket, SocketServer } from "effect/socket";
import { expect } from "vitest";
import { defineSurface } from "../define";
import { rpcSerializationLayer } from "../frameLimit";
import { implementSurface, surfaceRpcServerLayer } from "../server";
import { websocketLink } from "./websocket";

export const surface = defineSurface({
  streams: { ticks: { inputSchema: Schema.Void, outputSchema: Schema.String } },
  procedures: { probe: { ask: { output: Schema.String } } },
});
export const TICKS_TAG = "surface/ticks/get";
export const ASK_TAG = "surface/probe/ask";

/** Enough of the `WebSocket` API for `Socket.fromWebSocket`. Two sockets can be
 *  PAIRED (`peer`), which is what makes a real client↔server round trip possible
 *  without a server process — law 3's post-fix arm has to prove that a re-drive
 *  renders CURRENT truth, which needs something that answers. The unpaired shape
 *  is still what laws 1 and 2 use: they are about which failures reach a
 *  registered entry, and a response would only add nondeterminism. */
export class FakeWebSocket extends EventTarget {
  readyState = 0; // CONNECTING
  readonly sent: (string | Uint8Array)[] = [];
  /** When set, everything this socket sends arrives as a `message` on the peer. */
  peer?: FakeWebSocket;
  /** While set, frames this socket SENDS are held here instead of reaching the
   *  peer — a stalled connection: nothing lost, nothing closed. */
  private held: (string | Uint8Array)[] | undefined;
  /** Frames that arrived before anything was listening for `message`. The two
   *  sides are not in the same tick — the RPC server attaches its listener inside
   *  an Effect run, while a client sends the moment its socket opens — so a
   *  buffer is the difference between a test about re-dialing and a test about
   *  scheduling luck. (`@kolu/surface-app`'s `bufferedSocketView` exists for the
   *  same reason on the real serving path.) */
  private buffered: (string | Uint8Array)[] = [];
  private listening = false;
  constructor(readonly url: string) {
    super();
  }
  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    super.addEventListener(type, listener, options);
    if (type !== "message" || this.listening) return;
    this.listening = true;
    const queued = this.buffered;
    this.buffered = [];
    // A microtask, so the flush never re-enters the caller's own registration.
    queueMicrotask(() => {
      for (const data of queued) this.deliver(data);
    });
  }
  /** Start holding every frame this socket sends. */
  hold(): void {
    this.held ??= [];
  }
  /** Release the held frames, in order, and stop holding. */
  release(): void {
    const queued = this.held ?? [];
    this.held = undefined;
    const peer = this.peer;
    if (peer === undefined) return;
    for (const data of queued) queueMicrotask(() => peer.receive(data));
  }
  send(data: string | Uint8Array): void {
    this.sent.push(data);
    if (this.held !== undefined) {
      this.held.push(data);
      return;
    }
    const peer = this.peer;
    // A microtask, not a synchronous hand-off: a real socket never re-enters its
    // sender, and the RPC protocol's own fibers must get a turn between frames.
    if (peer !== undefined) queueMicrotask(() => peer.receive(data));
  }
  receive(data: string | Uint8Array): void {
    if (this.readyState !== 1) return;
    if (!this.listening) {
      this.buffered.push(data);
      return;
    }
    this.deliver(data);
  }
  private deliver(data: string | Uint8Array): void {
    if (this.readyState !== 1) return;
    const event = new Event("message") as Event & {
      data: string | Uint8Array;
    };
    event.data = data;
    this.dispatchEvent(event);
  }
  open(): void {
    if (this.readyState === 3) return;
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  // 1000 is `websocketLink`'s FORCE_RECONNECT_CLOSE_CODE — an ORDINARY closure,
  // on purpose: the link is recovering, so the schedule must re-dial.
  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    const event = new Event("close") as Event & {
      code: number;
      reason: string;
    };
    event.code = code;
    event.reason = reason;
    this.dispatchEvent(event);
    // A close is a fact about the CONNECTION, so it reaches the far end too.
    this.peer?.close(code, reason);
  }
}

/** How many SUBSCRIBE requests for `TICKS_TAG` this socket carried. `sent` also
 *  carries the protocol's own pings, which is exactly why "one re-drive, not two"
 *  cannot be asserted on a raw length. */
export function requestsOn(ws: FakeWebSocket, tag: string): number {
  return ws.sent.filter((frame) => String(frame).includes(tag)).length;
}

/** The `SocketServer` Effect's server-side socket protocol wants, whose whole
 *  population is ONE already-open socket — the in-test twin of
 *  `@kolu/surface-app`'s `oneConnectionSocketServer`. */
function oneConnectionSocketServer(
  ws: FakeWebSocket,
): Layer.Layer<SocketServer.SocketServer> {
  return Layer.effect(SocketServer.SocketServer)(
    Effect.map(
      Socket.fromWebSocket(
        Effect.acquireRelease(
          Effect.succeed(ws as unknown as WebSocket),
          (socket) =>
            Effect.sync(() => {
              if (socket.readyState <= 1) socket.close();
            }),
        ),
      ),
      (accepted) =>
        SocketServer.SocketServer.of({
          address: NetAddress.inetAddressUnsafe(NetAddress.ipv4Loopback, 0),
          run: (handler) =>
            Effect.flatMap(
              handler(accepted),
              () => Effect.never,
            ) as unknown as Effect.Effect<
              never,
              SocketServer.SocketServerError,
              never
            >,
        }),
    ),
  );
}

/** The dial runs on the protocol's own fiber. */
export async function nthSocket(
  dialled: FakeWebSocket[],
  n: number,
  timeout = 5_000,
): Promise<FakeWebSocket> {
  await expect
    .poll(() => dialled.length, { timeout })
    .toBeGreaterThanOrEqual(n);
  const ws = dialled[n - 1];
  if (ws === undefined) throw new Error(`no socket #${n}`);
  return ws;
}

/** A `websocketLink` whose every dial lands on a REAL served surface: each dialled
 *  socket is paired with a server-side twin running its own `RpcServer` over ONE
 *  shared, mutable server state.
 *
 *  Sharing the state across connections is the point (the reviewer's post-script):
 *  a re-drive must render the CURRENT truth off a fresh subscribe, with no
 *  session-side action at all — exactly what a hard reload of the stuck tab did
 *  in the field. */
export function servedHarness(opts?: {
  /** The link's terminal-close classifier. Default: nothing is terminal. */
  readonly isTerminalClose?: (code: number) => boolean;
}) {
  /** The one fact the served surface publishes; the incident's `connecting` →
   *  `connected` in miniature. Every write is timestamped so the test can prove
   *  nothing server-side happened after the wire came back. */
  let state = "provisioning";
  const serverWrites: { at: number; value: string }[] = [];

  const runtime = implementSurface(surface, {
    streams: {
      // Snapshot-then-nothing: the whole claim is that a FRESH subscribe renders
      // current truth, so the snapshot IS the payload under test.
      ticks: {
        source: () =>
          Stream.suspend(() => Stream.concat(Stream.make(state), Stream.never)),
      },
    },
    procedures: { probe: { ask: () => Effect.succeed(state) } },
  });

  const dialled: FakeWebSocket[] = [];
  const servers: FakeWebSocket[] = [];
  const scopes: Scope.Closeable[] = [];

  const link = websocketLink({
    group: surface.group,
    url: () => "ws://localhost/rpc",
    isTerminalClose: opts?.isTerminalClose ?? (() => false),
    connect: (url) => {
      const client = new FakeWebSocket(url);
      const server = new FakeWebSocket(url);
      client.peer = server;
      server.peer = client;
      // The server side is ALREADY accepted, so `fromWebSocket`'s open-wait
      // short-circuits; the CLIENT side stays CONNECTING until the test opens it.
      server.readyState = 1;
      dialled.push(client);
      servers.push(server);
      const scope = Scope.makeUnsafe();
      scopes.push(scope);
      void Effect.runPromise(
        Scope.provide(
          Layer.build(
            surfaceRpcServerLayer(runtime.group, runtime.handlers).pipe(
              Layer.provide(RpcServer.layerProtocolSocketServer),
              Layer.provide(rpcSerializationLayer),
              Layer.provide(oneConnectionSocketServer(server)),
            ),
          ),
          scope,
        ),
      );
      return client as unknown as WebSocket;
    },
  });

  const pair = (n: number) => {
    const client = dialled[n - 1];
    const server = servers[n - 1];
    if (client === undefined || server === undefined) {
      throw new Error(`no socket pair #${n}`);
    }
    return { client, server };
  };

  return {
    link,
    dialled,
    /** Every server-side socket, in dial order — what the server SENT. */
    servers,
    /** Hold every frame in both directions of pair `n`. Nothing is closed:
     *  both sockets stay `open`, and the frames wait. */
    stall: (n: number) => {
      const { client, server } = pair(n);
      client.hold();
      server.hold();
    },
    /** Release pair `n`'s held frames, in order, both directions. */
    resume: (n: number) => {
      const { client, server } = pair(n);
      client.release();
      server.release();
    },
    /** Sever the wire SILENTLY — no close frame in either direction, which is
     *  what a laptop lid or a wifi roam actually does. The socket stays `open` at
     *  both ends and only the RPC pinger will ever notice. */
    cut: (n: number) => {
      const { client, server } = pair(n);
      client.peer = undefined;
      server.peer = undefined;
    },
    setState: (value: string) => {
      state = value;
      serverWrites.push({ at: Date.now(), value });
    },
    serverWrites: () => serverWrites,
    dispose: async () => {
      await runtime.close();
      for (const scope of scopes) {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
    },
  };
}

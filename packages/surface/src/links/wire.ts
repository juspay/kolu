/**
 * Shared internals for the **wire** links — every link that crosses a
 * transport (`websocketLink`, `stdioLink`, `unixSocketLink`). The in-process
 * `directLink` is deliberately NOT built here: it has no transport, no
 * protocol layer and no scope, so it neither needs this machinery nor may
 * inherit the half-open brand.
 *
 * ONE job: turn an Effect RPC **protocol layer** into the transport-neutral
 * {@link SurfaceDispatch} the client face consumes (`../link.ts` — the seam
 * both W2 stages compile against), owning the scope that keeps the protocol's
 * fibers alive and handing back the `dispose` that releases it.
 *
 * The machinery here is package-internal. The `@kolu/surface/links/wire`
 * subpath exists so a consumer that holds a link can name its type
 * ({@link WireLink}). The keep-alive numbers, and their account, live in
 * `../keepAlive.ts` under its own subpath.
 *
 * ## What this file deliberately does NOT do
 *
 * - **No retry fence.** PLAN D3 / review #12: `retryTransientErrors` does not
 *   resurrect in-flight calls, so the per-subscription re-subscribe fence is
 *   the FACE's job, layered on top of the raw `Stream` this dispatch returns.
 *   A link that retried internally would hide the failure the fence must see.
 * - **No typing of members.** The group is assembled by a runtime spec walk,
 *   so a flat client over `RpcGroup<Rpc.Any>` carries no trustworthy per-tag
 *   types (review #16). Precision lives in the face's spec-derived types; here
 *   the dispatch is erased, exactly as `SurfaceDispatch` declares.
 */

import type { Duplex } from "node:stream";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Result,
  Schedule,
  Scope,
  Stream,
} from "effect";
import { RpcClient } from "effect/rpc";
import type { Rpc, RpcGroup } from "effect/rpc";
import { RpcClientError } from "effect/rpc/RpcClientError";
import { Socket } from "effect/socket";
import { SurfaceStdioTransportClosed } from "../errors";
import { RPC_PING_INTERVAL_MS, RPC_PING_TIMEOUT_MS } from "../keepAlive";
import { brandHalfOpenDispatch, type SurfaceDispatch } from "../link";
import { type UndecodableFrame, undecodableAware } from "./undecodableFrames";

/** The retry schedule for a link bound to one stream pair: halt on the first
 *  failure. Not a policy knob — a re-dial would re-acquire the SAME dead fds,
 *  so the only honest schedule is "never".
 *
 *  MEASURED, not assumed (`stdioPingStall.test.ts`): flipping this to
 *  `retryTransientErrors: true` + a spaced schedule — the obvious "let a slow
 *  peer recover" fix, and the one the WEBSOCKET leg really does take — does not
 *  work here and cannot. `fromDuplex` acquires the duplex inside the socket
 *  RUN's scope, whose finaliser destroys it when the run ends; the retry then
 *  re-acquires that destroyed duplex and dies on its first write. The stall test
 *  fails either way, only with a less honest error (`SocketWriteError`). Anyone
 *  reaching for that flag here should re-run that test first. */
const neverReconnect: Schedule.Schedule<number, Socket.SocketError> =
  Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<Socket.SocketError>) =>
      Cause.done(meta.attempt),
    ),
  );

/** What every wire link factory returns: the dispatch the face binds against,
 *  plus the release of the scope the link opened. `dispose` is idempotent and
 *  is the ONLY way a link's protocol fibers (dialing, ping/pong, response
 *  pump) are released — a link that is dropped without it leaks them. */
export interface WireLink {
  /** The branded, half-openable dispatch (see `../link.ts`). */
  readonly dispatch: SurfaceDispatch;
  /** Release the link's scope: interrupt the protocol fibers and close the
   *  transport. Idempotent. A call IN FLIGHT when it runs, and every call
   *  after it, fails with the leg's own disposed error — never an interrupt,
   *  and never parked on a dead protocol. */
  dispose(): Promise<void>;
}

/** Why a duplex link ended ON ITS OWN JUDGMENT — the duplex twin of
 *  `websocketLink`'s `SelfSever`. Closed, and these two are all of it: a
 *  stream that ended (`streamEnded`) was the peer or the pipe, and a
 *  `dispose` was the owner's own call; neither is reported. */
export type SelfEnd =
  | { readonly death: "keepAliveUnanswered" }
  | { readonly death: "undecodableFrame"; readonly frame: UndecodableFrame };

/** True for the transport failure channel Effect RPC unions into EVERY call
 *  (socket open/close/read/write, protocol decode defects) — as opposed to a
 *  member's DECLARED tagged error, which must reach the caller untouched. */
export function isRpcClientError(error: unknown): error is RpcClientError {
  return error instanceof RpcClientError;
}

/** The erased flat dispatch fn `RpcClient.make(group, { flatten: true })`
 *  returns for a dynamically assembled group. `RpcClient.Flat` resolves its
 *  per-tag payload/success types by matching the tag against the group's Rpc
 *  union — which, for the `Rpc.Any`-erased group `defineSurface` mints, yields
 *  `never`. So the honest local type is this one, and precision stays where
 *  review #16 put it: in the face's spec-derived types. */
type FlatDispatch = (
  tag: string,
  payload: unknown,
  // biome-ignore lint/suspicious/noExplicitAny: the return is Effect for a unary tag and Stream for a streaming one — a distinction only the spec knows, which is exactly why `SurfaceDispatch` splits `unary` from `stream` at this seam.
) => any;

/** Build a wire link over `protocol`.
 *
 *  `transportError` is the leg's READING of a transport death (D4): whenever the
 *  transport channel fails, the raw `RpcClientError` is replaced by whatever this
 *  returns. The stdio/unix legs mint `SurfaceStdioTransportClosed`; the websocket
 *  leg mints `SurfaceTransportRetired` once its terminal-close classifier has
 *  fired and otherwise passes the `RpcClientError` through, because THAT is the
 *  shape the face's retry fence retries on. Returning the error unchanged is
 *  therefore a legitimate answer, not a no-op.
 *
 *  `disposedError` is the OTHER channel, and it is split out because it is not a
 *  reading of anything: a call issued after {@link WireLink.dispose} never
 *  reached a protocol, and a call in flight when it ran was cut by the close,
 *  not by a transport — so no transport reported. THIS function owns that fact
 *  — it owns `dispose` — and stamps it, so a leg cannot re-derive "was it
 *  disposed?" from a `kind` field and cannot get the answer different from the
 *  bookkeeping that decided it. The leg supplies only the value, because the two
 *  legs' vocabularies are different classes. */
export async function openWireLink(opts: {
  readonly group: RpcGroup.RpcGroup<Rpc.Any>;
  readonly protocol: Layer.Layer<RpcClient.Protocol, never, never>;
  readonly transportError: (error: RpcClientError) => unknown;
  readonly disposedError: () => unknown;
}): Promise<WireLink> {
  // The link's own scope. It outlives `openWireLink` by construction — the
  // protocol layer forks its dial/ping/pump fibers INTO it — which is why the
  // layer cannot be provided with `Effect.provide` (that scopes the build to
  // the effect that consumes it, tearing the transport down the instant the
  // client is constructed).
  const scope = Scope.makeUnsafe();

  // RpcClient.Flat<Rpc.Any> gives its payload parameter type `never` because
  // ExtractTag cannot recover members from the erased group. Cast only the
  // payload at the call boundary; leave the construction Effect's
  // error/environment types checked (the face restores per-member types).
  const typedClient = await Effect.runPromise(
    Effect.gen(function* () {
      const context = yield* Layer.build(opts.protocol);
      // BETA-ASSUMPTION(4.1.5): Effect RPC's client delivers a stream Chunk off the socket reader only on a protocol with acks.
      // In effect@4.1.5 `RpcClient.make`'s `run` handler forks each decoded
      // `Chunk`'s delivery (`Effect.forkIn(deliver, scope, { startImmediately:
      // true })`) when the protocol supports acks, and delivers it INLINE on the
      // reader when it does not. Inline, a consumer that stops pulling fills its
      // bounded queue, the offer parks the reader, and every other stream and
      // call on the link waits on that one consumer until the keep-alive ends
      // the link. So a protocol without acks is refused here, at the one seam
      // every leg crosses, before the client is built.
      // `streamConsumerStall.test.ts` measures both halves: a stalled or
      // interrupted consumer holds up only its own stream (A, B, C), and this
      // refusal (D).
      if (Context.get(context, RpcClient.Protocol).supportsAck !== true) {
        throw new Error(
          "openWireLink: the client protocol does not support acks — without them Effect RPC delivers each stream chunk on the socket reader, so one stalled consumer would block every other stream and call on the link",
        );
      }
      return yield* Effect.provideContext(
        RpcClient.make(opts.group, { flatten: true }),
        context,
      );
    }).pipe(
      Scope.provide(scope),
      // A refused build (a protocol without acks) must not leave the
      // protocol's dial/ping fibers running in a scope nobody will dispose.
      Effect.onError(() => Scope.close(scope, Exit.void)),
    ),
  );
  const client: FlatDispatch = (tag, payload) =>
    typedClient(tag, payload as never);

  let disposed = false;

  /** Translate a call's cause into the leg's vocabulary. Four kinds arrive
   *  here and two are ours:
   *
   *  - an INTERRUPT-ONLY cause after {@link WireLink.dispose} — closing the
   *    link's scope interrupts the protocol fibers a call IN FLIGHT is waiting
   *    on, and that interrupt surfaces here as the call's own cause. It is the
   *    link being closed, so it ends the call with `disposedError` — the same
   *    answer a call issued after the close gets — rather than an interrupt
   *    the caller never asked for: a hold-open relay or a `retry` sees a
   *    failure, and an interrupt walks straight past both. A caller's OWN
   *    interruption never reaches this handler (an interrupted fiber does not
   *    run `catchCause`), so a torn-down subscriber stays torn down.
   *  - a FAILURE carrying `RpcClientError` — the transport channel: mapped.
   *  - a DEFECT carrying `Socket.SocketError` — also the transport channel,
   *    only arriving as a defect because Effect's socket protocol `orDie`s a
   *    failed WRITE. A send that dies because the pipe is gone is a transport
   *    death like any other, so it is normalised into the same
   *    `RpcClientError` shape rather than escaping as a defect that no
   *    consumer can narrow (it would crash a Promise-edge caller instead of
   *    failing its call).
   *  - anything else — a member's DECLARED tagged error, an undeclared
   *    handler defect, an interrupt on a link still open: passed through
   *    UNTOUCHED (D4). */
  const rescue = (cause: Cause.Cause<unknown>): Cause.Cause<unknown> => {
    if (disposed && Cause.hasInterruptsOnly(cause)) {
      return Cause.fail(opts.disposedError());
    }
    const failure = Cause.findError(cause);
    if (Result.isSuccess(failure)) {
      return isRpcClientError(failure.success)
        ? Cause.fail(opts.transportError(failure.success))
        : cause;
    }
    const defect = Cause.findDefect(cause);
    if (Result.isSuccess(defect) && Socket.isSocketError(defect.success)) {
      return Cause.fail(
        opts.transportError(
          new RpcClientError({ reason: defect.success.reason }),
        ),
      );
    }
    return cause;
  };

  const dispatch: SurfaceDispatch = brandHalfOpenDispatch({
    unary: (tag: string, payload: unknown) =>
      Effect.suspend(
        (): Effect.Effect<unknown, unknown> =>
          disposed ? Effect.fail(opts.disposedError()) : client(tag, payload),
      ).pipe(Effect.catchCause((cause) => Effect.failCause(rescue(cause)))),
    stream: (tag: string, payload: unknown) =>
      Stream.unwrap(
        Effect.suspend(
          (): Effect.Effect<Stream.Stream<unknown, unknown>> =>
            disposed
              ? Effect.succeed(Stream.fail(opts.disposedError()))
              : Effect.succeed(client(tag, payload)),
        ),
      ).pipe(Stream.catchCause((cause) => Stream.failCause(rescue(cause)))),
  });

  return {
    dispatch,
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}

/** Build a wire link over an already-open Node `Duplex` — the ONE place the
 *  stdio and unix-socket legs share, so their framing, their retry schedule and
 *  their error vocabulary cannot drift (which is the whole basis of the
 *  byte-splice guarantee, review #10).
 *
 *  `describe` names the transport in the `SurfaceStdioTransportClosed` reason,
 *  because that string is what an operator reads when a daemon vanishes.
 *
 *  **Package-internal, and that is load-bearing** (juspay/kolu#2101). This is
 *  the raw attach: it builds the protocol layer — and with it Effect RPC's
 *  pinger — over whatever duplex it is handed, with no proof that the far end is
 *  of this protocol epoch. Every PUBLIC way to reach it must therefore carry its
 *  own epoch argument: `stdioLink` demands a `StdioReadinessProof`,
 *  `socketDuplexLink` is a documented local-rendezvous residual, and
 *  `unixSocketLink` is the same rendezvous by another spelling. Exporting this
 *  body through a subpath would restore the blind attach the gate abolishes,
 *  which is why it moved out of `./stdio` (an exported subpath) and into this
 *  file (which is not one). */
export async function duplexWireLink(opts: {
  readonly group: RpcGroup.RpcGroup<Rpc.Any>;
  readonly duplex: Duplex;
  readonly describe: string;
  readonly onSelfEnd?: (end: SelfEnd) => void;
}): Promise<WireLink> {
  // A destroyed pipe emits 'error' on the stream, and an 'error' with no
  // listener is a hard process crash — not a rejection a consumer can catch.
  // Effect's socket attaches its own listeners only WHILE running, so this
  // permanent one covers the windows either side (an EPIPE felled a
  // consumer's coordinator on teardown before the oRPC-era link grew the same
  // guard). The transport death itself is handled by the socket run failing.
  opts.duplex.on("error", () => {});

  const socket = await Effect.runPromise(
    NodeSocket.fromDuplex(
      Effect.acquireRelease(Effect.succeed(opts.duplex), (duplex) =>
        Effect.sync(() => {
          if (!duplex.destroyed) duplex.destroy();
        }),
      ),
    ),
  );

  /**
   * WHICH death ended this link, when it was not the pipe breaking. Set by the
   * two signals the link owns, before any call fails, and read by
   * `transportError` below. One value for the link's whole life: a duplex leg
   * never reconnects ({@link neverReconnect}), so there is exactly one
   * connection for the flag to describe. The FIRST death wins.
   */
  let death: SelfEnd["death"] | undefined;

  /** The error a call reads once the link has ended itself, whichever way the
   *  call was cut: by Effect failing it, or by the owner's dispose that
   *  followed. `detail` is the failing call's own transport message, when it
   *  has one. */
  const selfEndError = (
    ended: SelfEnd["death"],
    detail: string | undefined,
  ): SurfaceStdioTransportClosed =>
    ended === "keepAliveUnanswered"
      ? new SurfaceStdioTransportClosed({
          death: ended,
          reason: `${opts.describe}: nothing was read from the peer for over ${RPC_PING_TIMEOUT_MS / 1_000}s, not even a reply to the keep-alive ping, so the link was ended`,
        })
      : new SurfaceStdioTransportClosed({
          death: ended,
          reason: `${opts.describe}: the peer wrote a line that is not a protocol frame${detail === undefined ? "" : ` (${detail})`}; the link was ended because the stream after it cannot be trusted`,
        });

  /**
   * The link ending ITSELF, told to its owner — the duplex twin of
   * `websocketLink`'s `onSelfSever`. Act first, report second: each caller has
   * recorded `death` (and ended the duplex) before it reports, so a reporter
   * that throws cannot undo the end. Each caller reports only the death it set,
   * and `death` is set once, so the owner hears at most one end.
   */
  const reportSelfEnd = (end: SelfEnd): void => {
    if (opts.onSelfEnd === undefined) return;
    try {
      opts.onSelfEnd(Object.freeze(end));
    } catch (error) {
      console.error(
        `duplexWireLink (${opts.describe}): onSelfEnd reporter threw; the link was still ended`,
        error,
      );
    }
  };

  /**
   * THE KEEP-ALIVE. The numbers, the rule they encode (a backstop above ssh's
   * dead-peer check and the browser heartbeat) and the Effect behaviour they
   * rest on are argued once, in `../keepAlive.ts`; what the death means about
   * the peer is the `keepAliveUnanswered` literal's own docstring in
   * `../errors.ts`. This leg does one thing beyond passing the numbers: it
   * NAMES the death through `onPingTimeout`, which Effect runs before it fails
   * a single call, and reports it to the owner (`onSelfEnd`). Matching
   * the error the pinger raises would not work, because it is a
   * `SocketReadError` like any ordinary read failure.
   */
  const protocol = Layer.effect(RpcClient.Protocol)(
    RpcClient.makeProtocolSocket({
      retryPolicy: neverReconnect,
      pingInterval: RPC_PING_INTERVAL_MS,
      pingTimeout: RPC_PING_TIMEOUT_MS,
      onPingTimeout: Effect.sync(() => {
        if (death !== undefined) return;
        death = "keepAliveUnanswered";
        reportSelfEnd({ death });
      }),
    }),
  ).pipe(
    Layer.provide([
      Layer.succeed(Socket.Socket)(socket),
      // An undecodable frame ENDS the link: named first, then the stream is
      // severed, so the in-flight calls Effect fails for the bad line and every
      // later call read the same death (`./undecodableFrames.ts`).
      undecodableAware((frame) => {
        const first = death === undefined;
        death ??= "undecodableFrame";
        if (!opts.duplex.destroyed) opts.duplex.destroy();
        if (first) reportSelfEnd({ death: "undecodableFrame", frame });
      }),
    ]),
  );

  const link = await openWireLink({
    group: opts.group,
    protocol,
    // The classification is DATA (`death`); `reason` is only the sentence beside
    // it. What each death means about the peer belongs to the literal's own
    // docstring in `errors.ts`, so this framework mints no operator paragraph
    // and a consumer that owns the user-facing words can brand its own.
    //
    // `describe` is a noun phrase naming the TRANSPORT — `padi on myhost`,
    // `unix socket /run/padi.sock`, `loopback` — and none of those is something
    // a peer sits "on". So it takes the LABEL position that `readiness.ts`
    // already puts the same string in, and the peer gets its own noun after the
    // colon.
    transportError: (error) =>
      death === undefined
        ? new SurfaceStdioTransportClosed({
            death: "streamEnded",
            reason: `${opts.describe} transport closed (${error.message}); the peer process exited or its stream ended`,
          })
        : selfEndError(death, error.message),
    // The first death wins here too. A link that has already ended itself is
    // usually disposed by its owner straight after — a connector tears its
    // transport down on the report — and a call that dispose cuts must still
    // read why the link ended, not "disposed by its owner", which a consumer
    // reads as its own doing.
    disposedError: () =>
      death === undefined
        ? new SurfaceStdioTransportClosed({
            death: "disposed",
            reason: `${opts.describe} link disposed by its owner`,
          })
        : selfEndError(death, undefined),
  });

  return {
    dispatch: link.dispatch,
    /** Close the protocol's scope, THEN sever the duplex this function was
     *  handed.
     *
     *  The second half is not redundant, and the case it covers is the ordinary
     *  one for a short-lived client: a link disposed having placed NO request
     *  left its descriptor open after the scope closed, keeping the process
     *  alive with nothing left to do. (A CLI that dials, answers from a
     *  hand-authored verb that touches no member, and exits, hung forever.)
     *  `unix-socket.test.ts` pins that the descriptor is gone. The protocol's
     *  run itself, and its keep-alive with it, starts when the link is built,
     *  not with a first request: `@kolu/surface-remote`'s
     *  `unixSocketConnector.test.ts` measures a link that carried no call
     *  ended by its keep-alive 60–65s after it was built.
     *
     *  Guarded and idempotent: when the protocol's own release has already
     *  destroyed the duplex, this is a no-op. `dispose` on `openWireLink` is
     *  itself idempotent, so calling this twice is safe. */
    dispose: async () => {
      await link.dispose();
      if (!opts.duplex.destroyed) opts.duplex.destroy();
    },
  };
}

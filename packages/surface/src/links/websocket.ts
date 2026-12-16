/**
 * WebSocket link — the BROWSER leg of the link family (`stdioLink` for
 * subprocess/ssh, `unixSocketLink` for a local daemon, `directLink` in-process).
 *
 * It owns the dial, not just the socket: PLAN D5 makes the surface responsible
 * for the three affordances Effect's own socket layer does not expose to a
 * caller, each of which is a recorded incident rather than a nicety:
 *
 *  1. **A URL thunk re-evaluated on EVERY (re)dial** (review #6c). The connect
 *     URL carries the server's process id, and a reconnect that re-presents a
 *     stale pid is closed again immediately. `Socket.fromWebSocket` acquires
 *     its socket per run and the run is retried, so calling `opts.url()` inside
 *     the acquire is precisely "re-evaluated on every dial".
 *  2. **A terminal-close classifier** (review #5). A close code the app calls
 *     terminal (kolu: surface-app's `STALE_PROCESS_CLOSE_CODE`, 4001) RETIRES
 *     the wire: the retry schedule stops, and every in-flight and future call
 *     fails with `SurfaceTransportRetired`. Without it, connection-level
 *     infinite retry turns the stale-tab retirement into a reconnect storm that
 *     re-presents the same stale pid forever. The classifier is a REQUIRED
 *     option, not a default: the close-code vocabulary belongs to the app that
 *     serves the socket (`@kolu/surface-app` — a package this one may not
 *     depend on, the dependency arrow points the other way), and a link that
 *     guessed it would be guessing about when to stop retrying.
 *  3. **A {@link WatchableWire}** (review #4). `createLiveSignal`'s half-open
 *     watchdog needs open/close observability, and on a missed probe a way to
 *     tell a dead connection from a slow server: `trySecondConnection` (below)
 *     tries another connection before the first is dropped. A websocket can sit
 *     `open` at the OS level with no bytes flowing, which is why the dispatch is
 *     branded half-open at the seam and why the watchdog — not the socket — is
 *     what notices.
 *  4. **Dial history and open-edge count.** These diagnostics record failed
 *     attempts as well as successful reconnects. Effect broadcasts
 *     heartbeat failures itself, so dispatch needs no additional epoch fence.
 *
 * There is NO partysocket: reconnect is Effect's socket retry, driven by the
 * schedule below.
 */

import { Cause, Duration, Effect, Exit, Layer, Result, Schedule } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";
import { RpcClient } from "effect/rpc";
import { Socket } from "effect/socket";
import { SurfaceTransportRetired } from "../errors";
import { RPC_PING_INTERVAL_MS, RPC_PING_TIMEOUT_MS } from "../keepAlive";
import type {
  SecondConnectionVerdict,
  WireStatus,
  WireTransport,
} from "../link";
import { reservedLivenessTag } from "../define";
import { monotonicNow } from "../time";
import { type UndecodableFrame, undecodableAware } from "./undecodableFrames";
import { isRpcClientError, openWireLink, type WireLink } from "./wire";

export {
  type FrameRead,
  PARSER_MESSAGE_MAX_CHARS,
  type UndecodableFrame,
} from "./undecodableFrames";

/** Close code the link itself uses when it severs a socket —
 *  {@link WatchableWire.forceReconnect}, a second connection that was answered
 *  while this one stayed silent, its own judgment. A NORMAL closure (1000) on
 *  purpose: the link is recovering, so the classifier must see an ordinary
 *  close and the schedule must re-dial. */
const FORCE_RECONNECT_CLOSE_CODE = 1000;

/** `WebSocket.OPEN`, spelled out because a test's socket has no statics. */
const WS_OPEN = 1;

/** Reconnect backoff, reproducing Effect's own socket default (exponential
 *  from 500ms, factor 1.5, capped at 5s) with ONE addition: the schedule HALTS
 *  the moment the wire is retired, which is what makes "a terminal close ⇒
 *  exactly one close, zero re-dials" a property of the mechanism rather than of
 *  a caller remembering to tear the link down. */
function reconnectSchedule(
  isRetired: () => boolean,
): Schedule.Schedule<number, Socket.SocketError> {
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<Socket.SocketError>) =>
      isRetired()
        ? Cause.done(meta.attempt)
        : Effect.succeed([
            meta.attempt,
            Duration.millis(Math.min(500 * 1.5 ** (meta.attempt - 1), 5000)),
          ] as [number, Duration.Duration]),
    ),
  );
}

/** Why the link ended a socket ON ITS OWN JUDGMENT.
 *  Closed, and these two are all of it: every other close the link makes was asked for by
 *  a caller (`forceReconnect`, `dispose`), who already knows why. */
export type SelfSever =
  | { readonly cause: "undecodableFrame"; readonly frame: UndecodableFrame }
  | {
      readonly cause: "keepAliveUnanswered";
      /** Monotonic ms from this socket's last inbound message (or from its open, if it
       *  heard none) to this report. In a tab that kept running it lies in
       *  (RPC_PING_TIMEOUT_MS, RPC_PING_FATAL_SILENCE_MS]. The pinger measures on the wall
       *  clock, so a smaller value means the runtime was suspended for part of the window. */
      readonly silentMs: number;
    };

export interface WebsocketLinkOptions {
  /** The served surface's flat `RpcGroup` (`surface.group`). */
  readonly group: RpcGroup.RpcGroup<Rpc.Any>;
  /** The connect URL, re-evaluated on EVERY (re)dial — see (1) above. */
  readonly url: () => string;
  /** Does this close code RETIRE the wire? See (2) above. */
  readonly isTerminalClose: (code: number) => boolean;
  /** The platform's WebSocket constructor — the same seam Effect models as
   *  `Socket.WebSocketConstructor`, in the plain-function shape this
   *  Promise-facing API can accept. Omitted in a browser; supplied by a test
   *  (or a Node host) that has no `globalThis.WebSocket`. */
  readonly connect?: (url: string) => WebSocket;
  /** Told once per socket, when the link ends it on its own judgment. `socket` is the
   *  object `connect` returned for that dial. Runs after the link has called `close()` on
   *  it and before the link dials again. */
  readonly onSelfSever?: (sever: SelfSever, socket: WebSocket) => void;
}

/** How many dial attempts the link remembers (kolu#2101 J1). Twenty covers a
 *  whole wake-window flap — a handful of failed dials and the one that stuck —
 *  and is small enough that a tab left open for a week cannot grow it. */
const DIAL_HISTORY_LIMIT = 20;

/** How one dial attempt ended, as the link itself observed it.
 *
 *  `"ended-without-open"` is the one the field was blind to: a dial that failed
 *  BEFORE its socket opened is swallowed by `retryTransientErrors` (law 2 of
 *  `socketRedialLaws.test.ts`) — no broadcast, no status value of its own, no
 *  console line, nothing in the server's log either, because the server never
 *  saw a connection. It is recorded here so a client-side diagnostic can say it
 *  happened.
 *
 *  `"in-flight"` is the attempt currently dialing or connected; it has no
 *  verdict yet, and saying so is more honest than leaving the field absent. */
export type DialClassification =
  | "in-flight"
  | "opened-then-closed"
  | "ended-without-open"
  | "terminal";

/** One dial attempt, timestamped with `Date.now()` (wall clock: these values
 *  are read beside a SERVER log, so they must be comparable to one). */
export interface DialAttempt {
  /** When the acquire ran — before the URL thunk was even evaluated, so a
   *  throwing thunk still leaves a record. */
  readonly startedAt: number;
  /** When the PROTOCOL reported the connection usable (`onConnect`), not when
   *  the raw socket fired `open` — the difference is the poisoned-send window
   *  documented below. Absent ⇒ this dial never opened. */
  readonly openedAt?: number;
  /** When the attempt's run ended (`onDisconnect`, which fires on EVERY attempt
   *  end — including the swallowed ones). Absent ⇒ still in flight. */
  readonly endedAt?: number;
  /** The close code this attempt's OWN socket's `close` event carried. Absent
   *  for a dial that failed before any socket existed (a throwing URL thunk),
   *  and until that event arrives: a socket the link ended can report its
   *  close after the next attempt has begun, and the code still lands here. */
  readonly closeCode?: number;
  readonly classification: DialClassification;
  /** Present when the link ended this socket on its own judgment. Absent otherwise: the
   *  peer or the network closed it, a caller asked, or it is still in flight. */
  readonly selfSever?: SelfSever;
}

/** What the link knows about its own dialing, for a client-side diagnostic
 *  snapshot (kolu#2101 J1/J2).
 *
 *  Deliberately NOT part of {@link WatchableWire}: that interface is implemented
 *  by hand in tests and by consumers (`fakeWire`), and widening it would break
 *  every such implementation for a fact only a real link can produce. This rides
 *  on the FACTORY-BUILT link object instead, where it is additive. */
export interface WireDiagnostics {
  /** The last {@link DIAL_HISTORY_LIMIT} dial attempts, oldest first. The final
   *  entry is the current one while a dial is in flight or connected. */
  readonly dialHistory: () => readonly DialAttempt[];
  /** How many times this wire has reached `open`. */
  readonly epoch: () => number;
}

/** A {@link WireTransport} (the `{ dispatch, wire }` pair `createLiveSignal`
 *  takes as ONE value, so the watchdog cannot probe a different socket than it
 *  reconnects) plus the link's own `dispose` and its dial {@link WireDiagnostics}. */
export interface WebsocketLink extends WireLink, WireTransport {
  readonly diagnostics: WireDiagnostics;
}

/** Open a websocket link to `url()`, returning the branded dispatch, the
 *  watchable wire, and the `dispose` that closes the socket for good. */
export async function websocketLink(
  opts: WebsocketLinkOptions,
): Promise<WebsocketLink> {
  // The one question a second connection is asked (`trySecondConnection`).
  // Resolved here, so a group that carries no reserved liveness member is
  // refused where the link is built rather than on the first missed probe.
  const livenessTag = reservedLivenessTag(opts.group);
  const connect =
    opts.connect ??
    ((url: string) => {
      const ctor = globalThis.WebSocket;
      if (ctor === undefined) {
        throw new Error(
          "websocketLink: no globalThis.WebSocket in this runtime — pass `connect` (the platform's WebSocket constructor).",
        );
      }
      return new ctor(url);
    });

  let status: WireStatus = "connecting";
  const watchers = new Set<(s: WireStatus) => void>();

  let epoch = 0;
  const setStatus = (next: WireStatus): void => {
    if (next === status) return;
    status = next;
    if (next === "open") epoch++;
    for (const watcher of watchers) watcher(next);
  };

  // ── The dial history (kolu#2101 J1) ─────────────────────────────────────
  // A ring buffer of the last DIAL_HISTORY_LIMIT attempts. Built mutably and
  // handed out as `readonly DialAttempt[]`, because an attempt is written in
  // several places at several moments: the acquire (started), `onConnect`
  // (opened), the socket's own `close` listener (the code), a self-sever (why
  // the link ended it) and `onDisconnect` (ended).
  type OpenDialAttempt = {
    -readonly [K in keyof DialAttempt]: DialAttempt[K];
  };
  /** One dial, private to the link: its public attempt, the socket it made
   *  (absent when the URL thunk or `connect` threw), and when the protocol
   *  reported that socket usable, on the monotonic clock. A socket's own
   *  listeners capture THEIR dial, so an event that arrives late — after the
   *  next attempt has begun — still describes the socket that fired it. The
   *  protocol hooks have no socket in hand; they reach the current dial
   *  through `dial`. */
  interface Dial {
    readonly attempt: OpenDialAttempt;
    socket?: WebSocket;
    openedMono?: number;
  }
  const dialHistory: OpenDialAttempt[] = [];
  let dial: Dial | undefined;
  const beginDial = (): Dial => {
    const attempt: OpenDialAttempt = {
      startedAt: Date.now(),
      classification: "in-flight",
    };
    dialHistory.push(attempt);
    if (dialHistory.length > DIAL_HISTORY_LIMIT) dialHistory.shift();
    dial = { attempt };
    return dial;
  };
  /** Called from `onDisconnect`, which Effect RPC runs with `Effect.ensuring`
   *  on EVERY attempt end — including the ones whose failure it then swallows,
   *  which is precisely what makes `"ended-without-open"` recordable at all. */
  const endDial = (retiredNow: boolean): void => {
    if (dial === undefined) return;
    const { attempt } = dial;
    attempt.endedAt = Date.now();
    attempt.classification = retiredNow
      ? "terminal"
      : attempt.openedAt === undefined
        ? "ended-without-open"
        : "opened-then-closed";
    dial = undefined;
  };

  // Set by the close classifier, read by the retry schedule AND by the error
  // vocabulary — ONE flag, so "stopped retrying" and "fails with
  // SurfaceTransportRetired" can never disagree about whether the wire is
  // retired. It is set from the socket's own 'close' listener, registered when
  // the socket is CONSTRUCTED (before Effect adds its own), so it is already
  // true by the time the run's failure reaches an in-flight call.
  let retired = false;
  let retiredCode: number | undefined;
  // When this transport last received an inbound frame, on the monotonic clock —
  // the "liveness is PROGRESS" reading the watchdog folds a timed-out probe
  // against (`@kolu/surface/heartbeat`'s `lastActivity`, threaded here as
  // {@link WireTransport.lastInboundAt}). A frame on this socket is proof the
  // peer is alive and the link is flowing, however slowly, so a probe whose answer
  // is queued behind a big snapshot must be voided rather than read as half-open.
  // `-Infinity` until the first frame, which is honestly "no liveness observed
  // yet" and can never beat a probe launched at a real monotonic reading.
  let lastInbound = Number.NEGATIVE_INFINITY;

  const socket = await Effect.runPromise(
    Socket.fromWebSocket(
      Effect.acquireRelease(
        // `Effect.try`, not `Effect.sync` (kolu#2101 G8c). Both callbacks in here
        // are the CALLER's: `opts.url()` is a thunk an app re-evaluates per dial
        // (kolu's carries the server's pid, read out of live state), and
        // `connect` is a platform constructor that throws on a malformed URL.
        // Run bare, either throw is a DEFECT — and a defect is not what the
        // reconnect schedule retries, so the re-dial promised at the top of this
        // file ("the run is retried, so calling `opts.url()` inside the acquire
        // is precisely re-evaluated on every dial") would stop dead at the first
        // one, leaving a link that reports `connecting` forever and never dials
        // again. As a FAILURE it is an ordinary dial failure: the schedule backs
        // off and re-evaluates the thunk, and a retired wire still halts.
        //
        // `SocketOpenError` is the framework's OWN word for "the dial did not
        // happen", and `fromWebSocket` already types its acquire on
        // `SocketError` — so this classifies into the existing vocabulary rather
        // than minting a surface error nobody downstream would match on.
        Effect.try({
          try: () => {
            // BEFORE the thunk: a thunk that throws is still a dial that
            // happened, and `"ended-without-open"` is exactly the class the
            // field could not see.
            const own = beginDial();
            setStatus("connecting");
            const ws = connect(opts.url());
            own.socket = ws;
            // Stamp every inbound frame (see `lastInbound` above). Registered
            // alongside Effect's own reader — a plain `message` listener, so it
            // observes the same events the socket layer reads and adds nothing the
            // protocol can contend with.
            ws.addEventListener("message", () => {
              lastInbound = monotonicNow();
            });
            // The socket's own `close` is where the terminal-close CLASSIFIER runs —
            // the close CODE is only on this event, and this listener is registered
            // before Effect's, so `retired` is already decided by the time the
            // protocol reports the disconnect. It does NOT publish the status: that
            // is the protocol's job (see `connectionHooks` below). It is also the
            // only place the dial history can learn a close code, for the same
            // reason: nothing downstream carries it. The code is written to THIS
            // socket's own attempt (`own`), never to whichever is current: a
            // socket the link ended itself can fire `close` after the next dial
            // has begun.
            ws.addEventListener(
              "close",
              (event: Event) => {
                const code = (event as CloseEvent).code;
                if (typeof code !== "number") return;
                own.attempt.closeCode = code;
                if (opts.isTerminalClose(code)) {
                  retired = true;
                  retiredCode = code;
                }
              },
              { once: true },
            );
            return ws;
          },
          catch: (cause) =>
            new Socket.SocketError({
              reason: new Socket.SocketOpenError({ kind: "Unknown", cause }),
            }),
        }),
        (ws) =>
          Effect.sync(() => {
            // Release runs before `onDisconnect`, so `dial` still names this
            // socket afterwards; `readyState` is what makes a later sever a no-op.
            // 0 CONNECTING / 1 OPEN — anything else is already closing.
            if (ws.readyState <= 1) ws.close(FORCE_RECONNECT_CLOSE_CODE);
          }),
      ),
    ),
  );

  // `WireStatus` is published from the PROTOCOL's connect/disconnect hooks, not
  // from the raw socket's `open`/`close` events — and the difference is a real
  // reconnect bug, not a nicety.
  //
  // Effect's socket protocol latches a `currentError` when a run ends and clears it
  // in its own connect hook; until that clear, every `send` fails IMMEDIATELY with
  // the previous close. The raw `open` listener fires BEFORE that clear (this
  // module registers it inside `acquire`, ahead of the protocol's), so a consumer
  // that acts on the `open` EDGE — surface-app's `createServerLifecycle`, which
  // probes the server's identity there — issued its probe into a protocol that was
  // still poisoned, got the stale `SocketCloseError`, and (correctly) declined to
  // transition. Nothing else ever fires `open` again, so the app sat "disconnected"
  // after every successful reconnect.
  //
  // Publishing from `onConnect` makes `open` MEAN "the protocol can send", which is
  // what every edge consumer already assumed. `onDisconnect` runs on every run end
  // (including a CLEAN 1000 close, which the protocol turns into a failure), so the
  // closed/retired edge stays exactly as observable as before — and it reads the
  // `retired` flag the socket's own `close` listener has already set.
  //
  // BETA-ASSUMPTION(4.1.5): `onDisconnect` runs on EVERY attempt end, including
  // the ones whose failure `retryTransientErrors` then swallows — Effect RPC applies
  // `Effect.ensuring(hooks.onDisconnect)` to the whole attempt, OUTSIDE the `tapCause`
  // that returns early for a `SocketOpenError`. Two things below rest on it and on
  // nothing else: the open-edge count and the DIAL HISTORY's
  // `"ended-without-open"` row. Moving the hook inside the swallow would hide
  // failed attempts from both diagnostics.
  // MEASURED by `socketRedialLaws.test.ts` — law 2's status pin and law 3.
  const connectionHooks = Layer.succeed(RpcClient.ConnectionHooks)(
    RpcClient.ConnectionHooks.of({
      onConnect: Effect.sync(() => {
        // Stamped BEFORE the status publish, so an epoch watcher (or a consumer
        // reading `diagnostics` off the `open` edge) never sees an open wire
        // whose current dial claims it never opened.
        if (dial !== undefined) {
          dial.attempt.openedAt = Date.now();
          dial.openedMono = monotonicNow();
        }
        setStatus("open");
      }),
      // `retired` is TERMINAL and is raised INSTEAD of `closed`: the schedule below
      // will not re-dial, so a watchdog that saw `closed` would sit waiting for a
      // reconnect that can never come.
      onDisconnect: Effect.sync(() => {
        endDial(retired);
        setStatus(retired ? "retired" : "closed");
      }),
    }),
  );

  // Sever the socket the protocol currently holds; its run fails with a close,
  // the schedule re-dials, and the acquire re-evaluates the URL thunk. (Effect's
  // socket layer exposes no re-dial handle, and interrupting the protocol fiber
  // would kill the transport rather than recycle it — closing the socket IS the
  // re-dial, review #4.) A no-op while a re-dial is already in flight: there is
  // no socket to sever.
  const severCurrentSocket = (): void => {
    const ws = dial?.socket;
    if (ws !== undefined && ws.readyState <= 1) {
      ws.close(FORCE_RECONNECT_CLOSE_CODE);
    }
  };

  // The link ending a socket ON ITS OWN JUDGMENT, as opposed to a caller asking
  // (`forceReconnect`, `dispose`): record why on that socket's attempt, close
  // it, then tell the host — act first, report second, so a reporter that
  // throws cannot stop the redial. At most once per socket: the first judgment
  // is the one recorded and reported. The ONE place a sever is stored and
  // handed out, so it is frozen here: the record and the host share the value,
  // and neither may change it for the other.
  const severOnOwnJudgment = (
    own: Dial,
    ws: WebSocket,
    judged: SelfSever,
  ): void => {
    if (own.attempt.selfSever !== undefined) return;
    const sever = Object.freeze(judged);
    own.attempt.selfSever = sever;
    if (ws.readyState <= 1) ws.close(FORCE_RECONNECT_CLOSE_CODE);
    if (opts.onSelfSever === undefined) return;
    try {
      opts.onSelfSever(sever, ws);
    } catch (error) {
      console.error(
        "websocketLink: onSelfSever reporter threw; the socket was still ended and will be redialled",
        error,
      );
    }
  };

  // The two protocol-side moments have no socket in hand, so they reach the
  // current dial. Each asks only for what it uses. Both run inside a connected
  // run on Effect 4.1.5, so a missing piece means an Effect assumption broke,
  // and each path contains that differently:
  //
  //  - A bad frame needs the dial and its socket, nothing more: while the link
  //    holds a socket, the frame cycles it. With no socket there is nothing to
  //    cycle, and the handler throws. `undecodableAware` logs that with
  //    `console.error`, and the parser's own error still reaches Effect.
  //  - The keep-alive also needs when that socket connected. Missing any of
  //    it, the hook throws. Effect contains a defect from `onPingTimeout` and
  //    logs it through its own logger ("RpcClient onPingTimeout hook failed").
  //    Effect has already released the socket and still fails the run, so the
  //    redial happens; only the report and the record are lost.
  const dialledSocket = (moment: string): { own: Dial; ws: WebSocket } => {
    const own = dial;
    if (own?.socket === undefined) {
      throw new Error(
        `websocketLink: ${moment} with no dialled socket current — Effect's socket protocol no longer runs it inside a connected run`,
      );
    }
    return { own, ws: own.socket };
  };

  const protocol = Layer.effect(RpcClient.Protocol)(
    RpcClient.makeProtocolSocket({
      // Suppresses the failure broadcast while a socket that never OPENED is
      // being re-dialled (`SocketOpenError`); a live socket CLOSING still
      // broadcasts, which is what the face's retry fence needs to see.
      retryTransientErrors: true,
      retryPolicy: reconnectSchedule(() => retired),
      // The framework's own numbers, not Effect's defaults: the pinger is a
      // BACKSTOP above the wake-aware watchdog (`createLiveSignal`), which is
      // the authority on this leg (`../keepAlive.ts` has the account). Its
      // death fails calls as the same retryable `RpcClientError` as any other
      // close; what it NAMES is the socket's end, to the host, through
      // `onPingTimeout`.
      //
      // BETA-ASSUMPTION(4.1.5): `onPingTimeout` runs only for a connected run, after the socket's release and before `onDisconnect`.
      // In effect@4.1.5 `rpc/RpcClient.ts` `makeProtocolSocket` races the
      // scoped read loop against the pinger and runs the hook only when
      // `connected`, inside the attempt that `onDisconnect` ensures. So `dial`
      // still names the socket that went silent, and that socket is already
      // closed. Measured by `websocket.test.ts` ("silence past the backstop
      // names the socket").
      pingInterval: RPC_PING_INTERVAL_MS,
      pingTimeout: RPC_PING_TIMEOUT_MS,
      onPingTimeout: Effect.sync(() => {
        const { own, ws } = dialledSocket("the keep-alive gave up");
        if (own.openedMono === undefined) {
          throw new Error(
            "websocketLink: the keep-alive gave up on a dial that never connected — Effect's socket protocol no longer runs it only for a connected run",
          );
        }
        severOnOwnJudgment(own, ws, {
          cause: "keepAliveUnanswered",
          silentMs: monotonicNow() - Math.max(own.openedMono, lastInbound),
        });
      }),
    }),
  ).pipe(
    Layer.provide([
      Layer.succeed(Socket.Socket)(socket),
      // An undecodable frame cycles the socket: the calls it failed are
      // `RpcClientError`s the face's fence retries, and they land on a fresh
      // socket instead of the one whose stream can no longer be trusted
      // (`./undecodableFrames.ts`). The duplex legs END the link for the same
      // reason; this leg's way of ending a socket is to redial it, and it
      // names that end to the host.
      undecodableAware((frame) => {
        const { own, ws } = dialledSocket("a frame failed to decode");
        severOnOwnJudgment(own, ws, { cause: "undecodableFrame", frame });
      }),
      connectionHooks,
    ]),
  );

  const link = await openWireLink({
    group: opts.group,
    protocol,
    transportError: (error) =>
      retired
        ? new SurfaceTransportRetired({
            death: "retiredByServer",
            // The close CODE is the whole fact, and the failing call's own
            // `RpcClientError` message is not part of it. Interpolating that
            // message rendered `SocketOpenError`'s fixed `timeout waiting for
            // "open"` whenever a ping timeout coincided with retirement — the
            // one sentence `stdioPingStall.test.ts` exists to keep off an
            // operator's screen, pasted under a verdict that had nothing to do
            // with it. `death` carries WHICH terminal fact this was; the code
            // says which retirement.
            reason: `the server closed this socket with code ${retiredCode}`,
          })
        : // NOT retired: hand the transport failure through unchanged. It is
          // the `RpcClientError` the face's per-subscription retry fence
          // (D3/#12) retries on — translating it here would silently make
          // every reconnect permanent. Its ping timeout is a RETRYABLE orphan,
          // not a terminal fact, so the CALL's error stays a different fact
          // from the duplex leg's and correctly wears a different tag; why the
          // SOCKET ended is named separately, to the host (`onSelfSever`).
          error,
    disposedError: () =>
      new SurfaceTransportRetired({
        death: "disposed",
        reason: retired
          ? "the link was disposed after the server retired this socket"
          : "the link was disposed by its owner",
      }),
  });

  // ── The second connection ───────────────────────────────────────────────
  // A tab cannot tell a dead connection from a slow server by waiting: both
  // are silence. Another connection can. If it is ANSWERED while the first
  // stays silent, the first is dead; if the first speaks first, it was slow.
  //
  // An OPEN second socket is not evidence. A server waking from a stall
  // accepts the new connection in the same turn it answers the old one, so
  // `open` and the first socket's backlog race. The answer to a question sent
  // after `open` is a full round trip later, and the backlog has landed by
  // then — which is why only the answer counts.
  //
  // No timer of ours: if the second never answers, the first socket's own
  // keep-alive ends it, and that is `"ended"`.
  let secondAttempt: Promise<SecondConnectionVerdict> | undefined;
  /** Ends the attempt in flight as `"ended"` — the link's own `dispose`. */
  let endSecondAttempt: (() => void) | undefined;

  const runSecondConnection = (): Promise<SecondConnectionVerdict> => {
    const first = dial;
    const ws = first?.socket;
    if (
      first === undefined ||
      ws === undefined ||
      ws.readyState !== WS_OPEN ||
      status !== "open"
    ) {
      // Nothing current to keep or drop: the first has already ended.
      return Promise.resolve("ended");
    }
    const letGo = (link: WebsocketLink): void => {
      link.dispose().catch((error: unknown) => {
        console.error(
          "websocketLink: the second connection did not dispose cleanly",
          error,
        );
      });
    };
    return new Promise<SecondConnectionVerdict>((resolve) => {
      let settled = false;
      let second: WebsocketLink | undefined;
      const detach: (() => void)[] = [];
      const settle = (verdict: SecondConnectionVerdict): void => {
        if (settled) return;
        settled = true;
        endSecondAttempt = undefined;
        for (const off of detach) off();
        // Always let the second go — on every verdict. A second still being
        // built is let go the moment it exists (below).
        if (second !== undefined) letGo(second);
        resolve(verdict);
      };
      endSecondAttempt = () => settle("ended");

      // The first ends some other way: its own close, its keep-alive, a
      // caller's `forceReconnect`.
      const onFirstClose = (): void => settle("ended");
      ws.addEventListener("close", onFirstClose, { once: true });
      detach.push(() => ws.removeEventListener("close", onFirstClose));
      // The first speaks: it was slow, not dead.
      const onFirstMessage = (): void => settle("spoke");
      ws.addEventListener("message", onFirstMessage);
      detach.push(() => ws.removeEventListener("message", onFirstMessage));

      // The second was answered. Sever the first only if it is still the
      // current dial. Anything the first received since the attempt began has
      // already settled it as "spoke" (its `message` listener above).
      const answered = (): void => {
        if (settled) return;
        if (dial !== first || ws.readyState > WS_OPEN) {
          settle("ended");
          return;
        }
        // Settled BEFORE the sever: the sever fires the first's `close`, which
        // would otherwise read as "ended some other way".
        settle("replaced");
        severCurrentSocket();
      };

      void websocketLink({
        group: opts.group,
        url: opts.url,
        isTerminalClose: opts.isTerminalClose,
        connect: opts.connect,
      }).then(
        (built) => {
          second = built;
          if (settled) {
            letGo(built);
            return;
          }
          // One question per open. A transport failure is no answer: the
          // second link redials by itself, and is asked again on its next open.
          const ask = (): void => {
            void Effect.runPromiseExit(
              built.dispatch.unary(livenessTag, {}),
            ).then((exit) => {
              if (Exit.isFailure(exit)) {
                const failure = Cause.findError(exit.cause);
                if (
                  Result.isSuccess(failure) &&
                  isRpcClientError(failure.success)
                ) {
                  return;
                }
              }
              answered();
            });
          };
          // A second link the server RETIRES (the stale-tab close) has been
          // answered too: the ordinary redial then meets the same close and
          // retires this wire.
          detach.push(
            built.wire.onStatus((next) => {
              if (next === "open") ask();
              else if (next === "retired") answered();
            }),
          );
          if (built.wire.status() === "open") ask();
          else if (built.wire.status() === "retired") answered();
        },
        (error: unknown) => {
          // Building a second link over the options this one was built from
          // cannot fail short of a broken runtime. Say so; the first socket's
          // own keep-alive still decides.
          console.error(
            "websocketLink: the second connection could not be built; the first is left to its own keep-alive",
            error,
          );
        },
      );
    });
  };

  const trySecondConnection = (): Promise<SecondConnectionVerdict> => {
    if (secondAttempt !== undefined) return secondAttempt;
    const attempt = runSecondConnection();
    secondAttempt = attempt;
    void attempt.then(() => {
      if (secondAttempt === attempt) secondAttempt = undefined;
    });
    return attempt;
  };

  return {
    dispatch: link.dispatch,
    dispose: async () => {
      endSecondAttempt?.();
      await link.dispose();
    },
    // "Liveness is PROGRESS": the watchdog voids a timed-out probe when a frame
    // has arrived since the probe launched (see `./link.ts` / `../heartbeat.ts`).
    lastInboundAt: () => lastInbound,
    diagnostics: {
      dialHistory: () => dialHistory.map((attempt) => ({ ...attempt })),
      epoch: () => epoch,
    },
    wire: {
      status: () => status,
      onStatus: (cb) => {
        watchers.add(cb);
        return () => {
          watchers.delete(cb);
        };
      },
      forceReconnect: severCurrentSocket,
      trySecondConnection,
    },
  };
}

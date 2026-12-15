/**
 * `makeSession` — the reconnect-mirror SESSION appliance (S9).
 *
 * A **session** is a durable, supervised relationship to one remote surface: it
 * dials the far end, notices when the link dies, redials with exponential backoff,
 * gives up loudly after too many *remote* rejections, and hands `reServeSurface`'s
 * pump a fresh client per (re)bind. That reconnect/backoff/give-up/state-merge loop
 * is the ELECTRICITY — extracted ONCE here, transport-agnostic.
 *
 * The transport is a **connector**: a `connectOnce` plug the loop calls per (re)dial.
 * It owns everything transport-specific — provisioning, spawning, the byte channel,
 * the per-attempt liveness probe — and hands back one {@link Connection} (a live
 * `client`, a `closed` signal, an `isAlive` probe). The ssh transport is
 * {@link sshConnector}; kolu-server's local padi arm supplies an endpoint connector.
 * Two transports, one loop; `reServeSurface` can't tell them apart.
 *
 * Connection-state lifecycle (snapshot-then-delta on `onState`). A session opens at
 * its connector's OPENING phase — `connecting` for a non-provisioning endpoint, or
 * the connector's first provisioning phase (the ssh connector's `probing`) — and
 * advances through the connector's own provisioning vocabulary before `connecting`:
 *
 *     <open>       ──connectOnce ok──────▶ connecting   (ssh: probing → [provisioning] → connecting)
 *     <open>       ──connectOnce reject──▶ disconnected (backoff, then retry)
 *     connecting   ──markConnected ──────▶ connected
 *     connecting   ──watchdog timeout ───▶ disconnected (tear down, then retry)
 *     connected    ──link died ──────────▶ disconnected ──reconnect──▶ <open>
 *     disconnected ──gave up (N *remote* fails, OR a budget-exhausted silent step)──▶ failed
 *                                                          (terminal; `reconnect()` re-arms)
 *
 * The give-up budget is a CLASSIFIED ledger (`@kolu/surface`'s `makeFailureLedger`),
 * one run per failure class, so no class can spend another's budget:
 *
 *   - `"remote"` (reached the host, it rejected us) — BOUNDED at
 *     `MAX_CONSECUTIVE_FAILURES`; five consecutive remote rejections are terminal.
 *   - `"network"` (transport-class: unreachable host, or a wedged/killed transport) —
 *     UNBOUNDED: it retries forever at capped backoff so a roaming laptop self-heals,
 *     and it RESETS the remote run. An unreachable gap means the host WENT AWAY, so
 *     the next remote blip is fresh evidence of a sleeping host, not accumulation of a
 *     persisting fault (juspay/kolu#2101: a night of unreachable attempts must not
 *     make one dark-wake handshake failure terminal).
 *
 * The give-up message is derived from the ledger's verdict, so it can only ever name
 * the remote run that actually tripped the ceiling. ONE terminal exception rides
 * beside the budget (#1908): a budget-exhausted silent provisioning step gives up
 * terminally regardless of any run, surfacing `failed` + `"network"` (the honest
 * cause; terminality is the phase, orthogonal to the transport class). `recheck()`
 * force-cycles even a seemingly-connected link (wake/network change); `reconnect()`
 * only re-arms a `failed`/idle session. Both refill the whole ledger.
 *
 * Every server auto-answers the framework-reserved `system.identity` (see
 * `@kolu/surface/identity`), so `identity()` reports the bound server's contract
 * version / uptime / build off the live client — `null` only transiently before
 * the first successful connect, never null-forever.
 */

import type { Logger } from "@kolu/log";
import {
  ClockNowUnavailableError,
  measureSurfaceClockOffset,
} from "@kolu/surface/clock-now";
import { isDeadTransportError } from "@kolu/surface/errors";
import { makeFailureLedger } from "@kolu/surface/failure-ledger";
import {
  createHeartbeat,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_HEARTBEAT_TIMEOUT_MS,
} from "@kolu/surface/heartbeat";
import {
  probeSurfaceIdentity,
  type ServedIdentity,
  type SurfaceIdentity,
} from "@kolu/surface/identity";
import { RPC_PING_TIMEOUT_MS } from "@kolu/surface/keepAlive";
import type { SurfaceDispatch } from "@kolu/surface/link";
import type { SelfEnd } from "@kolu/surface/links/wire";
import { probeSurfaceLive } from "@kolu/surface/liveness";
import type { SurfaceClientLike } from "@kolu/surface/project";
import { inMemoryCell } from "@kolu/surface/server";
import { Effect } from "effect";
import type { LogEntry } from "./connection";

/** One framework policy for diagnostic progress retained in memory on a session's
 *  log tail. A bounded tail keeps a noisy Nix subprocess from growing the
 *  long-lived server heap without hiding its latest evidence. */
const MAX_PROGRESS_LINES = 20;

/**
 * THE session's probe edge — the ONE place a framework-reserved probe becomes a
 * Promise.
 *
 * The three reserved round-trips this module fires (`system.identity`,
 * `system.clockNow`, `system.live`) are Effects, because a member call is one.
 * Everything that consumes them here is not: the session's dial/reconnect
 * machinery is Promise- and timer-shaped BY CONTRACT — `Connector` hands back a
 * `Promise<Connection>`, `Connection.isAlive()` is a `() => Promise<void>` the
 * heartbeat races against a timer, and the clock probe is a deadline armed with
 * `setTimeout`. That layer is this campaign's recorded residual and is
 * deliberately not converted here, so this is the one seam where the two meet,
 * named once instead of three times.
 *
 * `signal`, when given, is the probe's own `AbortController`: `Effect.runPromise`
 * turns an abort into fiber INTERRUPTION, which tears the in-flight request down
 * rather than merely stopping us waiting for it. That is strictly stronger than
 * the `signal` these probes used to take as a parameter — an interrupt is not
 * refusable, and a plug that ignored a threaded signal could leave a request
 * stacked behind the retry.
 *
 * Package-internal (it is NOT in `./index`'s export list): `dialAgentOnce` reaches
 * it for the same reserved probe, so the package has one such edge rather than one
 * per file.
 */
export function runProbe<A>(
  effect: Effect.Effect<A, unknown>,
  signal?: AbortSignal,
): Promise<A> {
  return Effect.runPromise(effect, signal ? { signal } : undefined);
}

/** The `"remote"` class's ceiling — the ONE place the number lives, fed to the
 *  failure ledger's spec below. Not a knob. */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Default pre-connected LIVENESS backstop bound (#1908 R8b) — 20min. Exported so the
 *  cross-module ordering invariant (this MUST exceed the ssh connector's max budgeted
 *  step silence, `PROVISION_STEP_SILENCE_BASE_MS × 2^(PROVISION_STEP_MAX_EXPIRIES − 1)`,
 *  so the per-step budget always fires first on copy/build) can be asserted by a test
 *  that binds the REAL value rather than a copy. See the baked `DEFAULT_PRE_CONNECTED_LIVENESS_MS`. */
export const DEFAULT_PRE_CONNECTED_LIVENESS_MS = 1_200_000;

/** How long a session outlives its LAST pin before it lets the connection go.
 *
 *  A constant, never an option: a consumer whose subscriptions re-key — the
 *  Inspector following the focused terminal across a click — drops to zero pins
 *  and back within one tick, and the grace is what makes that crossing free.
 *  30s is past any such cadence and far short of "nobody is looking any more".
 *  Exported so a test binds the REAL value rather than a copy of the number. */
export const RELEASE_GRACE_MS = 30_000;

/** The reconnect ladder's CEILING — the longest a backoff ever waits, and the
 *  floor on how slowly a down link re-probes. */
const RECONNECT_CEILING_MS = 60_000;

/** How often an ABSENT endpoint is re-probed. The reconnect ladder's own ceiling
 *  rather than a second number — the constant itself, so the two cannot drift:
 *  an absence is not a transient to ramp through, so it starts where the ramp
 *  would end. A `connect(2)` to a path with nothing on it is a syscall rather
 *  than a process, so the cost of the cadence is not the cost of a dial. */
const ABSENT_PROBE_MS = RECONNECT_CEILING_MS;

/** The observable link state a session publishes (snapshot-then-delta on
 *  `onState`) — ONE framework type. A `log` tail every arm carries, intersected
 *  with a discriminated union over `phase`'s UP/DOWN split, so "down with no
 *  reason", "live with a stale error", and "gave up on a transport blip" are all
 *  UNREPRESENTABLE:
 *
 *   - UP (`connecting`/`connected`/a connector-declared provisioning `Prov`, e.g.
 *     the ssh connector's `"probing"`/`"provisioning"`) — no `error`/`cause`
 *     FIELDS at all (there is nothing to report). The `connected` arm ALONE also
 *     carries `clockOffset` — the far-end host's wall-clock offset (ms) vs THIS
 *     process, measured off the framework-reserved `system.clockNow` at the admit
 *     handshake (see {@link measureSurfaceClockOffset}) — `null` until that first probe stamps
 *     it (offset-at-hello is the contract). Readiness is LINK-liveness: a connected
 *     session STAYS `connected` with `clockOffset: null` (honest single-meaning
 *     not-yet-measured; the reader renders "—"), never demoted to `connecting` and
 *     never a `0` placeholder — the offset is a separate fact riding this arm.
 *   - `disconnected` — `error` + `cause` are REQUIRED, never nullable: a down link
 *     ALWAYS has a real reason, so a consumer needs no `?? "disconnected"`
 *     invented-text fallback. `cause` is `"network"` (transport-class: unreachable, or a
 *     wedged/killed transport — normally retries at capped backoff) or `"remote"` (host
 *     reached, rejected us — bounded). `cause` is the transport CLASS, not the retry
 *     policy: a budget-exhausted silent provisioning step publishes `disconnected` +
 *     `"network"` and then gives up terminally (`failed` + `"network"`) without retrying
 *     (#1908) — the retry decision lives in `scheduleReconnect`, not in the cause.
 *   - `failed` — TERMINAL. `cause` is `"network" | "remote"` — the HONEST transport
 *     class, orthogonal to terminality: a give-up on `MAX_CONSECUTIVE_FAILURES` bounded
 *     remote rejections is `"remote"`, but a give-up from a budget-EXHAUSTED silent
 *     provisioning step (#1908 — a wedged transport killed enough times) is honestly
 *     `"network"`. Terminality is the `failed` PHASE; the cause never lies to satisfy it
 *     (a silent copy that gave up was never "reached and rejected"). (`"network"` no
 *     longer means "retries forever" — it means "transport-class fault"; the budget is
 *     what bounds a silent transport, #1908 codex-debate F3.)
 *
 *   - `absent` — NOTHING IS SERVING, and that is a steady state rather than a
 *     fault. Only a connector that can TELL (a unix path: `connect(2)` answers
 *     ENOENT/ECONNREFUSED, which a websocket dial cannot distinguish from a
 *     network that swallowed the SYN) may produce it, by throwing
 *     {@link EndpointAbsentError}. It carries `error` (what the dial said) and
 *     NO `cause`, because nothing failed: the endpoint is simply not there. It
 *     retries at the CEILING rather than from the floor (a daemon nobody has
 *     started is not getting started by polling it), records nothing in the
 *     give-up ledger (so an absence can never age into a terminal `failed`),
 *     and logs at `debug` (a machine that has never run the neighbouring daemon
 *     must not fill an operator's error log). A consumer renders it as NOTHING
 *     — which is why it must not be spelled `disconnected`, the arm that means
 *     "there IS one and we lost it".
 *
 *  `Prov` is the connector's OWN provisioning-phase vocabulary (`= never` for a
 *  non-provisioning endpoint — the local arm, whose up phases are exactly
 *  `connecting`/`connected`, so `"provisioning"` is unspellable there; `=
 *  "probing" | "provisioning"` for the ssh connector). The browser cell `ConnectionInfo`
 *  (`./connection`) IS this sum at `Prov = SshProv` on the wire. */
export type SessionState<Prov extends string = never> = {
  /** The link's provenance-tagged log tail (last {@link MAX_PROGRESS_LINES}) —
   *  provisioning output, transport start, agent fatal-error tails, each tagged
   *  `local` (the parent's own chatter) or `remote` (the far agent's forwarded
   *  stderr). Provenance is a FIELD (`source`), not an in-band `[local] `/`[remote] `
   *  string prefix. Scoped to the CURRENT episode: it grows across the phase-flips
   *  WITHIN one dial→up episode, but is RESET when a fresh episode begins (a down→up
   *  crossing — a reconnect after disconnect/failed), so the overlay never shows a
   *  prior episode's stale lines under a fresh timer (see {@link sinceMs}). */
  log: readonly LogEntry[];
  /** How long the CURRENT episode has been running, in ms, computed on the SERVER's
   *  single clock at the moment this frame was published (`now − episodeStart`, where
   *  the episode begins on a down→up crossing). A DURATION, never a raw epoch — a
   *  browser must NOT subtract a foreign clock, so it reads this and extends it
   *  locally with its own ticker. Resets toward `0` on each fresh episode. The one
   *  source both per-episode elapsed AND per-episode log scoping derive from. */
  sinceMs: number;
  /** Monotonic campaign generation (bumped at each fresh episode — first dial,
   *  user reconnect/recheck, post-connected drop). Carried on every frame so a
   *  client elapsed timer can re-baseline when the same host starts a new campaign
   *  that reopens at `sinceMs: 0` after a quiet multi-minute stretch (wall extension
   *  alone leaves the prior baseline at `ms: 0`). */
  campaignEpoch: number;
} & (
  | { phase: "connecting" | Prov }
  | { phase: "connected"; clockOffset: number | null }
  | { phase: "absent"; error: string }
  | { phase: "disconnected"; error: string; cause: "network" | "remote" }
  | { phase: "failed"; error: string; cause: "network" | "remote" }
);

/** The DOWN arms of {@link SessionState} (`disconnected`/`failed`) — the frames
 *  carrying `error`/`cause`. `Prov`-independent (the up arm carries them on no
 *  connector), so a projection that has runtime-checked `phase ∈ {disconnected,
 *  failed}` narrows by asserting THIS shape: a GENERIC `Prov` defeats TS's
 *  discriminated-union narrowing (for an unconstrained `Prov`, the up arm's `phase`
 *  could itself be `"disconnected"`), so control-flow narrowing can't reach
 *  `error`/`cause` — the assertion can. */
export type DownSessionState = Extract<
  SessionState,
  { phase: "disconnected" | "failed" }
>;

/** The minimal session slot a fleet registry stores (S1): it only ever calls
 *  `destroy()` (add-rollback, remove, destroyAll), so the slot demands exactly
 *  that. `Session` satisfies it; a registry keyed on `DestroyableSession` never
 *  names a richer session type it doesn't use. Fleet verbs (reconnect/recheck) are
 *  declared separately via `buildRemotePool`'s `controls` (S2). */
export interface DestroyableSession {
  destroy(): void;
}

/** The reconnect-mirror receptacle's SESSION role — everything `reServeSurface` /
 *  `pumpRemoteSurface` and the fleet registry consume. `makeSession` returns this;
 *  kolu-server's padi arms are this plus the daemon members (added by object
 *  spread). Parameterized by the CLIENT the transport yields (default the opaque
 *  `SurfaceClientLike` the mirror forwards structurally) — NOT by the contract, so a
 *  specific-contract session stays assignable to the general receptacle (the
 *  covariance `session.variance.test-d.ts` pins). */
export interface Session<
  Client = SurfaceClientLike,
  Prov extends string = never,
> {
  /** Pin the session open for as long as the parent process runs (bumps a ref so
   *  the reconnect loop keeps retrying across transient callers reaching zero).
   *  Resolves with the first client.
   *
   *  NOT a process hold: a pinned session's internal timers are `unref()`'d
   *  (docs/atlas session-timer-unref) — except the bounded admit-handshake
   *  timeout, which stays ref'd precisely so a pending `pin()` is settled
   *  rather than the process exiting silently mid-await — so once its link is
   *  down, an abandoned session cannot keep an otherwise-finished process
   *  running (a LIVE link's child/socket is a real hold while it lasts). A
   *  consumer whose sole purpose is waiting on a session must hold the process
   *  by its own means (a server socket, stdin, a live transport). Consequently
   *  a parked onState-derived wait (`ClientCursor.next()` across a reconnect
   *  gap) is not a process hold either: if nothing else holds the loop, it can
   *  go silently unsettled as the process exits. */
  pin(): Promise<Client>;
  /** Give the pin back. The mirror of {@link pin}: it decrements the same ref
   *  count, and when the count reaches zero the session lets its CONNECTION go
   *  after a fixed grace — then re-arms on the next `pin()` with a fresh dial.
   *
   *  The GRACE is why this is not "disconnect": a consumer whose subscriptions
   *  re-key (the Inspector following the focused terminal) unsubscribes and
   *  resubscribes within one tick, and a session that dropped its link on every
   *  such crossing would answer the new subscription from a link it had not
   *  finished opening. The window is a constant ({@link RELEASE_GRACE_MS}), not
   *  a knob: "how long after nobody is looking" is one answer for the framework,
   *  and a per-consumer value would be a second one nobody could reconcile.
   *
   *  Idempotent per pin, not globally: N pins need N releases. The count floors
   *  at zero rather than going negative — a negative count would let a later
   *  `pin()` believe the session was already held and never dial.
   *
   *  DISTINCT from {@link destroy}, which is terminal: a released session is
   *  dormant and dials again the moment somebody wants it. */
  release(): void;
  /** The in-flight/current client promise, or `null` between a link death and the
   *  next dial. Each dial reassigns it, so a pump detects a respawn by identity
   *  drift.
   *
   *  NOT a liveness gate. This is legitimately NON-NULL while merely DIALING — an
   *  in-flight `attempt()` during `connecting`/provisioning, and (per
   *  `scheduleReconnect`) a RETAINED rejected promise across a whole backoff wait.
   *  The pump / `markConnected` handshake depends on that "dialing-or-connected"
   *  meaning, so `currentClient() !== null` is NEVER "the far end is live" — read
   *  {@link currentState} (`.phase === "connected"`) for honest liveness. */
  currentClient(): Promise<Client> | null;
  /** The CURRENT connection's {@link Connection.dispatch}, or `undefined` when
   *  there is no live connection or its connector supplied none. Synchronous, and
   *  read at the instant of the call — a reconnect replaces it, so a consumer that
   *  builds a second face off it must re-read rather than cache across a drop.
   *
   *  OPTIONAL on the role so a hand-built session (a test stand-in, a consumer's
   *  own receptacle) stays assignable; `makeSession` always implements it. */
  currentDispatch?(): SurfaceDispatch | undefined;
  /** The current published connection frame — the SYNCHRONOUS point-read twin of
   *  {@link onState}'s snapshot-then-delta. Returns exactly `stateCell.current()`,
   *  the same value `onState` publishes, so honest liveness is
   *  `currentState().phase === "connected"`.
   *
   *  FRESHNESS BY DESIGN: `onState`'s *delta* delivery is microtask-deferred (a
   *  fire-and-forget `for await` per subscriber; the initial snapshot on subscribe
   *  fires synchronously), and a synchronous frame can drive TWO transitions
   *  (e.g. `disconnected` → give-up `failed`). So a listener that was delivered one
   *  delta frame may, at the same turn, read a LATER frame here — `currentState()` always
   *  returns the freshest cell truth, never the frame that woke the reader. That is
   *  the point: a deferred reader gated on `currentClient()` observes a stale pointer
   *  reassigned mid-frame; a reader gated on `currentState().phase` cannot. */
  currentState(): SessionState<Prov>;
  /** The STANDING refusal's sentence — the far end answered and this build will
   *  not speak to it — or `null` when there is no such quarrel. A `disconnected`
   *  frame alone cannot tell a consumer which of the two it is looking at, and
   *  the difference decides whether waiting is the right thing to do: a dropped
   *  link comes back, a version skew does not.
   *
   *  OPTIONAL on the role for the same reason {@link Session.currentDispatch} is
   *  — a hand-built session stays assignable; `makeSession` always implements
   *  it. A consumer that does not ask simply keeps waiting, as it always did. */
  refusal?(): string | null;
  /** Has `destroy()` been called? */
  isDestroyed(): boolean;
  /** Snapshot-then-delta listener: fires the current state synchronously, then on
   *  every change. Returns an unsubscribe. */
  onState(cb: (s: SessionState<Prov>) => void): () => void;
  /** Called by the consumer's router/pump after the first RPC roundtrips — the
   *  `connecting → connected` cue the loop can't infer generically. */
  markConnected(): void;
  /** Immediately drop the session regardless of ref count (server shutdown). */
  destroy(): void;
  /** Re-arm a session that gave up (`phase === "failed"`); no-op on a live
   *  link. The manual "Reconnect" trigger. Universal — every session reconnects. */
  reconnect(): void;
  /** Force a fresh link probe (wake / network change) — force-cycles even a
   *  seemingly-`connected` link whose socket may have gone stale across a sleep. */
  recheck(): void;
  /** A SCHEDULED reconnect fires NOW; every other state is a no-op (H2,
   *  juspay/kolu#2101). The signal a consumer sends when the world plausibly
   *  changed under a down session — kolu-server fires it on every websocket
   *  client accept, because a waking laptop's first observable act is its
   *  browser reconnecting, and the alternative is up to a full capped backoff
   *  (60s) of dead remote panes.
   *
   *  Deliberately NARROWER than {@link recheck} on every axis, which is why it
   *  is its own verb rather than a second caller of that one. It fires the SAME
   *  attempt the backoff had already scheduled — same attempt number, same
   *  position in the give-up budget (it records NOTHING in the failure ledger) —
   *  where `recheck()` calls `failures.success()` (refilling every class's run,
   *  so a permanently-broken host nudged often enough would never reach its
   *  terminal verdict) and stamps a fresh campaign. Three no-op arms, each for
   *  its own reason:
   *
   *   - **a live link** (`connecting`/`connected`, or a standing admit refuse):
   *     there is no scheduled reconnect to fast-forward, and a client connecting
   *     is no evidence THIS link is stale. Cycling it is `recheck()`'s job and
   *     costs a real reconnect; a nudge must be free.
   *   - **a dial in flight**: the probe this would ask for is already running.
   *     This no-op IS the coalescing — an N-client wake storm collapses to the
   *     one dial already underway, with no lock or debounce of its own.
   *   - **`failed`** (terminal): the budget is spent and the verdict stands.
   *     Reviving it is `reconnect()`'s job — the user's explicit re-arm — never
   *     an ambient wake signal.
   *
   *  NO NEW UNBOUNDEDNESS: `nudge()` only fast-forwards an ALREADY-armed timer,
   *  so it cannot create an attempt the existing schedule would not have made —
   *  it only makes that attempt happen sooner. The attempt count, the backoff
   *  progression, and the terminal give-up are all untouched. */
  nudge(): void;
  /** The bound server's identity off its reserved `system.identity` — a TOTAL,
   *  null-free {@link SurfaceIdentity} sum. `disconnected` before the first successful
   *  connect / between dials; `anonymous`/`identified` once connected (never
   *  null-forever — every server answers `system.identity`). */
  identity(): SurfaceIdentity;
  /** Does this session's transport PROVISION an agent closure before
   *  connecting? The runtime twin of the `Prov` TYPE parameter, which is erased at
   *  runtime: `false` for a non-provisioning arm (`Prov = never`, whose
   *  `initialConnection` is always `"connecting"` — it can never legitimately reach
   *  a provisioning phase), `true` for a provisioning arm (ssh, whose
   *  `initialConnection` is its first provisioning phase, `"probing"`). Derived once
   *  at construction from `initialConnection` (`!== "connecting"`), so a generic
   *  consumer (e.g. `serveHostMap`'s juspay/kolu#1716 belt) can ask ANY session
   *  directly — no app-nominated "the local one" key required, and a pool with more
   *  than one non-provisioning member is covered, not just a single key. */
  readonly provisions: boolean;
}

/** How a live connection ended — the RAW transport signal the loop classifies (it
 *  alone knows whether the link was `connected`, and whether it initiated the
 *  teardown). A CLOSED union over the ways a transport dies, so each cause has ONE
 *  honest shape — no magic exit-code sentinel, no both-null `exit` overload:
 *
 *   - `exit`             — a real PROCESS death: the child exited with a numeric
 *                           `code` (`signal` null) or was killed by a `signal`
 *                           (`code` null). Exactly one of the pair is non-null,
 *                           per Node's `exit` event.
 *   - `transport-failed` — the ssh TRANSPORT itself failed (connection error / a
 *                           dropped link): ssh exits 255 for its OWN connection
 *                           failures, so `sshConnector` maps a REMOTE 255 to this
 *                           variant rather than leaking a magic `code === 255`
 *                           literal into this transport-agnostic loop. Classified
 *                           `"network"` (retry forever). Localhost has no ssh, so a
 *                           localhost 255 stays an honest `exit` (→ bounded
 *                           `"remote"`), fixing the old uniform-255 misread.
 *   - `endpoint-down`    — a NON-process endpoint link death: an in-process daemon
 *                           endpoint reported degraded/dead with NO child process,
 *                           so neither a code nor a signal exists. Its own variant
 *                           so "endpoint down" is not the both-null `exit`
 *                           inhabitant (which described an exit that never happened).
 *   - `spawn-error`      — the transport couldn't even START (a local/config fault);
 *                           always terminal-ish `"remote"`.
 *   - `link-ended`       — the LINK ended itself (`onSelfEnd` from
 *                           `@kolu/surface/links/stdio`): nothing was read for its
 *                           keep-alive window, or the peer wrote a line that is not
 *                           a frame. The process or socket under it may still be
 *                           up, so the connector reports this and then tears its
 *                           transport down. */
export type ClosedInfo =
  | { kind: "exit"; code: number | null; signal: NodeJS.Signals | null }
  | { kind: "transport-failed" }
  | { kind: "endpoint-down" }
  | { kind: "spawn-error"; message: string }
  | { kind: "link-ended"; death: SelfEnd["death"] };

/**
 * Classify a link death into the loop's `(reason, cause)` — the SINGLE authority
 * on what a `ClosedInfo` means, shared by the reconnect loop and by any connector
 * that must answer the same question BEFORE it has a `Connection` to hand back.
 *
 * That second caller is why this is exported (juspay/kolu#2101): the ssh
 * connector's readiness gate races the banner against the child's own exit, and
 * when the exit wins there is no connection for `handleClosed` to classify. It
 * must therefore reach the same verdict — a child that exits before it greets is
 * exactly the child-exits-before-the-first-RPC case, which is BOUNDED (`"remote"`),
 * not a network fault. Restating that rule at the connector is how the two would
 * drift, and drifting here means either an unbounded retry loop or a host that is
 * merely asleep going terminal.
 *
 * `wasConnected` distinguishes a LIVE link dropping (transport → retry forever)
 * from a death before the session ever connected (the far end refusing to come
 * up → bounded). A connector calling this pre-connection passes `false`.
 */
export function classifyClosed(
  info: ClosedInfo,
  wasConnected: boolean,
): { reason: string; cause: "network" | "remote" } {
  switch (info.kind) {
    case "spawn-error":
      // The transport couldn't even start — a local/config problem. Bounded.
      return {
        reason: `transport failed to spawn: ${info.message}`,
        cause: "remote",
      };
    case "transport-failed":
      // The ssh TRANSPORT itself failed (a connection error, ssh's own exit 255,
      // or a dropped link — the connector classified it, so no magic literal
      // lives here). Transport → retry forever.
      return {
        reason:
          "ssh transport connection failed — host unreachable or link dropped",
        cause: "network",
      };
    case "endpoint-down":
      // A non-process endpoint link death (no child, so no exit code/signal). A
      // dropped LIVE link retries as transport; a death BEFORE we ever connected
      // is the endpoint refusing to come up — bounded.
      return {
        reason: "endpoint link down (no process exit)",
        cause: wasConnected ? "network" : "remote",
      };
    case "link-ended":
      // The link ended itself. Same rule as `endpoint-down`: a live link that
      // went silent or garbled is the wire — retry forever; one that never
      // connected is the far end not coming up — bounded. The sentence is built
      // here from `death`, so none crosses as data.
      return {
        reason:
          info.death === "keepAliveUnanswered"
            ? `link ended: nothing was read from the peer for over ${RPC_PING_TIMEOUT_MS / 1_000}s, not even a reply to the keep-alive ping`
            : "link ended: the peer wrote a line that is not a protocol frame",
        cause: wasConnected ? "network" : "remote",
      };
    case "exit":
      // A live link that dropped is transport — retry forever. An exit BEFORE we
      // ever connected means the transport ran the agent and IT exited (bad path,
      // missing exe, startup crash) — bounded. (An ssh transport-255 arrives as
      // `transport-failed` above, not here, so 255 is no longer magic-matched: a
      // real agent that exits 255 is now honestly bounded, and a localhost 255 —
      // which has no ssh transport — no longer misreads as a network fault.)
      return {
        reason: `agent exited (code=${info.code}, signal=${info.signal})`,
        cause: wasConnected ? "network" : "remote",
      };
  }
}

/** A single live connection attempt, handed back by a connector once the transport
 *  is up (the `connecting` phase — client built, first RPC not yet seen). */
export interface Connection<Client> {
  /** The live client for THIS attempt. */
  client: Client;
  /** The link's tag-keyed dispatch behind {@link Connection.client}, when the
   *  connector has one to give.
   *
   *  A connector builds ONE typed face from ONE surface, which is all most
   *  consumers want — but a daemon that serves SIBLING surfaces (padi's versioned
   *  surface beside the frozen control core) is one wire with two faces, and the
   *  second face can only be built over the same dispatch. Handing it back is what
   *  lets a consumer build it without re-dialing.
   *
   *  OPTIONAL because it is a property of the TRANSPORT, not of the role: an
   *  in-process endpoint connector (padi's local arm) has a client with no wire
   *  behind it at all, and must stay a valid `Connection`. */
  dispatch?: SurfaceDispatch;
  /** Resolves when THIS attempt's link dies. The loop awaits it to reconnect. */
  closed: Promise<ClosedInfo>;
  /** Probe THIS connection's liveness — the watchdog's per-transport probe. A
   *  rejection still counts as alive (the round-trip completed); only a true
   *  non-answer (timeout) is stale. Defaults to `system.live` for a plain client. */
  isAlive(): Promise<void>;
  /** OPTIONAL same-box life-oracle — the arm-structural distinction a LOCAL
   *  (stdio/endpoint) arm has that a REMOTE (ssh) arm cannot (P5: the guarantee
   *  belongs at the knowing endpoint). When the watchdog's {@link isAlive} round-trip
   *  goes SILENT, a remote arm has no recourse but to read silence as death — the
   *  network can die silently. A local arm can do better: it reads the same-box
   *  process table directly. So the LOCAL endpoint connector supplies this synchronous
   *  predicate (the padi process is alive) BY CONSTRUCTION; the ssh connector OMITS it
   *  (absent ≡ "no oracle better than the heartbeat" — today's semantics, exactly). On
   *  a heartbeat timeout the watchdog consults it: alive → the link is merely SLOW
   *  under load, not dead, so it keeps probing instead of force-cycling; dead →
   *  force-cycle at once. This is arm STRUCTURE, never a tuning knob — the distinction
   *  rides which connector built the connection, not a mode flag. */
  processAlive?: () => boolean;
  /** Force-tear-down THIS connection (recheck / connect-timeout / destroy). Routes
   *  through `closed` — so the loop's reconnect/give-up machinery runs once. */
  teardown(): void;
}

/** The per-attempt context the loop hands a connector: emit provenance-tagged
 *  progress lines, advance the connector's OWN provisioning phases, and signal the
 *  transport is up. The loop owns the state cell; the connector only pushes lines
 *  and drives its phase. Parameterized by the connector's provisioning-phase
 *  vocabulary `Prov` (`= never` for a non-provisioning endpoint — `provisioning`
 *  is then uncallable). */
export interface ConnectContext<Prov extends string = never> {
  /** Push a `local`-tagged progress line — the parent's own provisioning output,
   *  spawn errors, transport start. */
  localProgress(line: string): void;
  /** Push a `remote`-tagged forwarded remote-agent stderr line. */
  remoteProgress(line: string): void;
  /** A liveness signal with no log line: the connector's child produced output it
   *  deliberately does not narrate (a structured log's build lines, transfer
   *  progress). Resets the pre-connected backstop exactly as a progress line does,
   *  so the backstop keeps dominating the connector's own per-step silence bound
   *  (#1908 C1) even when most of a step's output is filtered from the log. */
  activity(): void;
  /** Advance to one of the connector's OWN provisioning phases (e.g. the ssh
   *  connector's `probing → provisioning`, each at its real command boundary). The
   *  session opens at the connector's first provisioning phase; this moves it
   *  forward through the rest. Uncallable for `Prov = never`. */
  provisioning(phase: Prov): void;
  /** The transport is up and the client is built — move to `connecting`. Called by
   *  the connector before it returns the {@link Connection}. */
  connecting(): void;
  /** Per-dial ABORT (#1908 R6b). The lifetime policies of every child the connector
   *  spawns MUST subscribe to this — an abort group-kills the in-flight children so a
   *  `recheck()` can redial NOW instead of waiting out a wedged dial. Aborted at
   *  `recheck()` during an in-flight dial, on the pre-connected backstop, and on
   *  `destroy()`. A connector with a non-child await (e.g. `resolveDrvPath`) should
   *  wire it in too where it can; whatever it can't cover is caught by the session's
   *  pre-connected liveness backstop (see the baked `DEFAULT_PRE_CONNECTED_LIVENESS_MS` backstop). */
  signal: AbortSignal;
  /** Monotonic CAMPAIGN generation, bumped at each campaign birth (a user verb, a
   *  post-connected drop, the first/re-pin dial). A connector holding per-campaign
   *  state — the ssh connector's provisioning step budgets (#1908 C5) — resets it when
   *  this value changes, so a fresh campaign starts with fresh budgets. The same fact
   *  drives the session's episode clock (D3). */
  campaignEpoch: number;
}

/** A transport plug: dial ONCE and return a live {@link Connection}, or REJECT with
 *  a {@link ConnectError} classifying a provisioning/resolve failure (`network` =
 *  retry forever, `remote` = bounded → give up). The loop owns everything after.
 *  Parameterized by the connector's provisioning-phase vocabulary `Prov`.
 *
 *  LIVENESS CONTRACT (#1908 R8b): a dial must keep making progress — emit a
 *  `localProgress`/`remoteProgress` line or advance a `provisioning` phase — or reach
 *  `connecting`, within the session's the baked `DEFAULT_PRE_CONNECTED_LIVENESS_MS` backstop
 *  bound. A dial that goes fully silent past it (a wedge in a non-child await like
 *  `resolveDrvPath`, which `ctx.signal` cannot group-kill) is cycled by the session's
 *  pre-connected backstop. This is liveness, not a deadline: a chatty minutes-long
 *  build never trips it. */
export type Connector<Client, Prov extends string = never> = (
  ctx: ConnectContext<Prov>,
) => Promise<Connection<Client>>;

/** A connector's rejection: a provisioning/resolve failure it classified itself
 *  (the connector knows the transport). A plain Error rejection is read as
 *  `"network"` (an unreachable-host default). */
export class ConnectError extends Error {
  constructor(
    message: string,
    // NB: NOT `cause` — that shadows the built-in `Error.cause`, which a strict
    // downstream tsconfig (drishti's `noImplicitOverride`) rejects (TS4115). This is
    // the connector's own transport classification, so it gets its own honest name.
    readonly failureCause: "network" | "remote",
    /** A GENUINELY-TERMINAL fault: the session gives up NOW, regardless of the
     *  consecutive-failure counter (#1908 C5). A budget-exhausted silent provisioning
     *  step sets this so a permanently-silent copy/build reaches `failed` in a bounded
     *  number of attempts — the retry counter alone can't, because the pre-connected
     *  backstop resets it first. Default `false` (a normal bounded `"remote"` fault). */
    readonly terminal: boolean = false,
    /** The app's own TYPED verdict for this failure, carried OPAQUELY (#2101).
     *
     *  The framework neither reads nor validates it — it only moves it from the
     *  connector that classified the fault to the binder that renders it. The ssh
     *  connector's epoch gate puts the remote front's encoded convergence anomaly
     *  here; kolu-server decodes it with its own schema and stands it up as the
     *  host's convergence verdict.
     *
     *  This exists so a binder never has to STRING-PARSE `message` to tell "this
     *  daemon speaks a previous protocol epoch" from "this host is down" — the
     *  exact ambiguity the #2101 incident log had nothing to break. `null` for
     *  every fault with no structured evidence, which is most of them. */
    readonly anomaly: unknown = null,
  ) {
    super(message);
    this.name = "ConnectError";
  }
}

/** "There is nothing serving there" — a connector's claim that the endpoint is
 *  ABSENT rather than broken, which puts the session in its `absent` arm.
 *
 *  Only a connector that can genuinely TELL may throw it. A unix-path
 *  `connect(2)` answers ENOENT (no socket file) or ECONNREFUSED (a stale file
 *  nobody is bound to), and both mean the same thing: the daemon is not here. A
 *  websocket or ssh dial has no such answer — an unopened connection is equally
 *  "down", "firewalled" and "slow" — so those connectors never produce this, and
 *  a session over them can never reach the `absent` arm.
 *
 *  It is a {@link ConnectError} subclass so every existing `instanceof
 *  ConnectError` path still classifies it (`"network"`, non-terminal) if it ever
 *  reaches one: the absence handling is an EARLIER branch, never a second
 *  classification of the same error. */
export class EndpointAbsentError extends ConnectError {
  constructor(message: string) {
    super(message, "network", false);
    this.name = "EndpointAbsentError";
  }
}

/** The degraded frame a {@link Admit} `refuse` overlays onto the session state —
 *  the transport is up but the session won't serve this far end (a contract skew a
 *  binder won't speak). Merged into `onState` as a `disconnected` down arm, so a
 *  refusal is a visible cell state, never a swallowed log line; its fields mirror
 *  that arm (`error`/`cause`). */
export interface AdmitRefusal {
  error: string;
  /** Mirrors the down arm's `cause` — pinned to {@link DownSessionState}'s so the "its fields
   *  mirror that arm" promise above is compiler-enforced, not a hand-kept copy (resolves
   *  identically to `"network" | "remote"`, no API change). */
  cause: DownSessionState["cause"];
}

/** An {@link Admit} hook's verdict on a connector's fresh connection — a CLOSED
 *  union (every outcome named; no boolean flags):
 *   - `adopt`         — the far end is who we want; use this connection (the admit
 *                        handshake proved the link live, so the session marks
 *                        connected without waiting for the consumer's first frame).
 *   - `refuse(state)` — reject it and OVERLAY `state` (a degraded frame) onto
 *                        `onState`; the transport stays up (a persistent skew doesn't
 *                        spin a reconnect loop), the client is withheld, and the loop
 *                        re-admits only if the link later dies on its own.
 *   - `replaced`      — this connection was replaced by the admit hook itself (a
 *                        supervisor drained the far end → it exits); reconnect brings
 *                        up the successor. */
export type AdmitVerdict =
  | { kind: "adopt" }
  | { kind: "refuse"; state: AdmitRefusal }
  | { kind: "replaced"; reason: string };

/** Admit (or reject) a connector's fresh connection before the session adopts it —
 *  the SUPERVISION seam a daemon session plugs its convergence into (padi's
 *  control-core hello + skew/build decision + drain enactment). Runs once per dial,
 *  after the transport is up (the client is live). Omitted → every connection is
 *  adopted (the plain ssh/agent case). The hook may itself act on the far end (drain
 *  it) before returning `replaced`; a rejection FROM the hook is treated as a link
 *  failure (the handshake RPC died mid-flight) → reconnect. */
export type Admit<Client> = (client: Client) => Promise<AdmitVerdict>;

export interface MakeSessionOptions<Client, Prov extends string = never> {
  /** The transport plug — dial once, hand back a live {@link Connection}. */
  connectOnce: Connector<Client, Prov>;
  /** The connector's OPENING phase — the fact only the connector knows (P5). Its
   *  TYPE is `[Prov] extends [never] ? "connecting" : Prov` — EXACTLY the
   *  connector's own TRUE first-dial state, never a state that means "gave up
   *  before ever dialing": the local endpoint connector provisions NOTHING (the
   *  daemon is already here) and opens straight into `"connecting"`, so
   *  `Prov = never` narrows `initialConnection` to EXACTLY `"connecting"` — a
   *  provisioning phase, `"connected"`, `"disconnected"`, and `"failed"` are all
   *  COMPILE errors there (a session that hasn't dialed yet cannot legally BOOT
   *  already live, already given up, or in a phase its connector can never enter —
   *  that would publish a LYING first frame and could misclassify `provisions`
   *  below). An ssh `sshConnector` PROVISIONS (evaluates the exact source, builds
   *  into the target store, and commits the GC root), so
   *  `Prov = "probing" | "provisioning"` and `initialConnection` narrows to
   *  EXACTLY `Prov` — the connector opens at its FIRST provisioning phase (`"probing"`) and
   *  advances the rest via `ctx.provisioning`. A provisioning session can no longer
   *  be constructed with a non-provisioning opening phase (juspay/kolu#1808): that
   *  constructible contradiction let `provisions` below (the runtime read of this
   *  same fact, since `Prov` itself is erased) misclassify it. Both the first dial
   *  and every reconnect re-arm at this SAME phase. */
  initialConnection: [Prov] extends [never] ? "connecting" : Prov;
  /** Optional SUPERVISION hook run once per dial after the transport is up — a
   *  daemon session's convergence (padi: control-core hello + skew/build decision +
   *  drain). Omit for a plain session (every connection adopted). See {@link Admit}. */
  admit?: Admit<Client>;
  /** Delay between disconnect and the first reconnect attempt (exponential from
   *  here, capped at 60s). Default 2s. */
  reconnectDelayMs?: number;
  /** How long to wait for `markConnected` after the transport comes up before
   *  treating `connecting` as wedged and tearing the connection down (routes
   *  through the normal reconnect path). Default 30s. */
  connectTimeoutMs?: number;
  /** Disable the periodic liveness watchdog (default ON). While `connected`, the
   *  watchdog races the connection's `isAlive` probe against a timeout; a true
   *  non-answer force-cycles the link (a silently half-open socket). An object
   *  tunes the cadence — so the illegal "tune a disabled watchdog" state is
   *  unrepresentable. */
  liveness?: false | { intervalMs?: number; timeoutMs?: number };
  /** Where the session's diagnostic lines go — default `process.stderr` (raw
   *  lines, the plain-CLI case). An alt-screen or daemon consumer passes its
   *  structured logger so lines never corrupt the render; the session calls
   *  `log[severity]({ line }, label)` — a RECEIVER-BOUND indexed call, so the
   *  consumer never dispatches severity over extracted method references (the
   *  unbound-`this` pino crash class,
   *  docs/atlas/src/content/atlas/bug-remote-kaval-contract-skew.mdx defect C,
   *  has no spellable form here). Per-host context rides child bindings:
   *  `log.child({ host })`.
   *
   *  The session classifies each line itself (genuine
   *  failed I/O logs at `error`, expected-absent conditions at `debug`) — a
   *  GENUINE failure (a wedged `system.clockNow` probe that hit its deadline, a
   *  transport fault) is `"error"`, an expected-absent condition (a dial whose
   *  client carries no reserved `system.clockNow`) is `"debug"` ("tool not
   *  installed", not a fault), and ordinary progress is `"info"`.
   *
   *  A THROWING logger crashes the session loop — deliberately (fail fast): a
   *  broken logger is a defect to surface, not to swallow per line. */
  log?: Logger;
  /** Label for diagnostic lines (`[<label>] …`) — e.g. the host. Default `session`. */
  label?: string;
}

/**
 * Build a reconnect-mirror session over a transport connector. Owns the whole
 * durable lifecycle: pin/ref-count, backoff + give-up, the connect watchdog, the
 * liveness watchdog, `recheck`/`reconnect`, the state cell, and the `system.identity`
 * poll. Returns the {@link Session} role — a plain object (closures), so a daemon
 * flavor is derived by spreading supervision members onto it (no wrapper class).
 */
export function makeSession<
  Client = SurfaceClientLike,
  Prov extends string = never,
>(opts: MakeSessionOptions<Client, Prov>): Session<Client, Prov> {
  const label = opts.label ?? "session";
  const reconnectDelayMs = opts.reconnectDelayMs ?? 2000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 30_000;
  // The pre-connected liveness backstop bound (#1908 R8b) — BAKED (not a knob): 20min,
  // safely above the ssh connector's 960s max budgeted step-silence (C1) so the per-step
  // budget always fires first on copy/build and this only bites a genuinely silent
  // campaign. It is NOT a `MakeSessionOptions` override: a consumer setting it below the
  // connector's max budgeted silence would let the backstop cycle (and reset the budget)
  // before the step budget ever terminalises — a permanently-silent copy would loop
  // forever, defeating the terminal guarantee. The invariant is unbreakable by
  // construction (F8); `livenessOrdering.test.ts` asserts the constant relationship.
  const preConnectedLivenessMs = DEFAULT_PRE_CONNECTED_LIVENESS_MS;
  // Cadence for re-attempting a FAILED `system.clockNow` offset probe while the
  // session stays connected. Readiness is link-liveness (a failed probe leaves the
  // link `connected` with an honest `clockOffset: null`), so the probe is not on the
  // connect critical path — it retries loudly on its own timer until it lands or the
  // session drops, never silently stranding a null offset with no signal.
  const clockProbeRetryMs = 10_000;
  // A hard DEADLINE on a single `system.clockNow` probe. Without it, a clock RPC that
  // never settles (a half-open transport that answers nothing, a server wedged only on
  // this member) would reach neither `.then` nor `.catch` — so it would emit no
  // diagnostic, schedule no cadence retry, and strand the connected frame at
  // `clockOffset: null` FOREVER, silently defeating the loud-retry promise. Bounding the
  // probe turns "never settles" into a timeout rejection that flows through the SAME
  // catch → loud-line → cadence-retry path a normal failure takes. Shorter than the
  // connect watchdog (this is a periodic probe on an already-live link, not the dial
  // critical path) and comfortably under the retry cadence so a hung probe can't stack.
  const clockProbeTimeoutMs = 8_000;
  // The runtime twin of `Prov` (erased at runtime, so this is the only witness
  // left standing at construction time). This is no GUESS from the initial state's
  // incidental value: `MakeSessionOptions.initialConnection`'s TYPE
  // (`[Prov] extends [never] ? "connecting" : Prov`) makes a NON-provisioning arm's
  // `initialConnection` EXACTLY `"connecting"` and a provisioning arm's EXACTLY its
  // first provisioning phase (juspay/kolu#1808) — so "opens at anything but
  // `connecting`" is precisely "provisions", and a provisioning session with a
  // non-provisioning opening phase is a COMPILE error this test could never be
  // fooled by.
  const provisions = opts.initialConnection !== "connecting";

  let refCount = 0;
  let destroyed = false;
  /** The CLASSIFIED give-up budget (juspay/kolu#2101). One run per failure class,
   *  so the increment predicate and the ceiling predicate are the same predicate by
   *  construction — no shared counter exists for the terminal gate to misread. The
   *  interleaving rule is declared here as DATA, with its rationale beside it. */
  const failures = makeFailureLedger({
    // An unreachable gap means the host WENT AWAY; the next remote blip is fresh
    // evidence of a sleeping host, not accumulation of a persisting fault. So a
    // network failure restarts the remote run — a laptop asleep overnight must not
    // spend the budget that exists for a host which is up and rejecting us.
    network: { ceiling: null, resets: ["remote"] },
    remote: { ceiling: MAX_CONSECUTIVE_FAILURES },
  });
  /** The single pending phase-transition timer — either the reconnect-backoff delay
   *  (armed in `disconnected`) or the connect watchdog (armed in `connecting`). The
   *  two are never live at once, so folding them into one slot makes "at most one
   *  timer pending" a structural invariant. */
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  /** The pending `system.clockNow` retry timer (a SEPARATE cadence from
   *  `pendingTimer`'s connect/reconnect one — the two run concurrently, so this can't
   *  fold into that slot). Non-null only while a failed offset probe is waiting to
   *  re-attempt; cleared on success, on the next poll, and on destroy. */
  let clockProbeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The IN-FLIGHT clock probe's deadline timer + abort handle (distinct from the
   *  retry timer above: this fires WHILE a probe is running, that one WHILE it waits
   *  to re-fire). The deadline rejects a probe whose clock RPC never settles; the
   *  controller's `signal` is threaded into `measureSurfaceClockOffset` so aborting it
   *  CANCELS the underlying request, not merely a wrapper promise. Both are torn down
   *  together by {@link cancelInFlightClockProbe} — so a deadline, a superseding poll,
   *  and `destroy()` each leave NO stacked pending RPC and NO orphaned deadline timer
   *  (the concrete leak a bare wrapper-only deadline left behind). */
  let clockProbeDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let clockProbeAbort: AbortController | null = null;
  /** The in-flight/current client promise (or `null` between a link death and the
   *  backoff timer firing). Each dial reassigns it, so the pump's cursor advances on
   *  identity. */
  let clientPromise: Promise<Client> | null = null;
  /** The live connection handle for the current spawn (its `teardown` + `isAlive`),
   *  or `null` when no link is up. */
  let current: Connection<Client> | null = null;
  /** Set by `recheck()` before it tears down a live connection, so the closed
   *  handler labels that self-inflicted teardown a `"network"` retry (recovery, not
   *  a budget-consuming fault). Consumed in the closed handler. */
  let cyclingForRecheck = false;
  /** Set by the connect watchdog when it tears down a wedged `connecting`, so the
   *  closed handler reports a bounded `"remote"` timeout (a broken handshake fails
   *  loudly instead of spinning). */
  let connectTimedOut = false;
  /** Monotonic dial generation, bumped per (re)dial. The async `system.identity` probe
   *  captures it and refuses to write `cachedIdentity` once superseded — so a slow
   *  probe from a dead link can't clobber a newer dial's identity if it resolves late
   *  (rather than rejecting). */
  let dialEpoch = 0;
  /** Monotonic CAMPAIGN generation (#1908 R7/C5), bumped by {@link startEpisode} at each
   *  campaign birth (first/re-pin dial, user `reconnect`/`recheck`, post-connected drop).
   *  Passed to the connector (fresh budgets on change) and compared by `setUp` to reset
   *  the log ONCE per campaign (not per retry dial — the log survives retries so D2's
   *  attempt display has a tail). */
  let campaignEpoch = 0;
  /**
   * The STANDING refusal's sentence, or `null` when this build has no quarrel
   * with the far end.
   *
   * A fact of its own rather than a reading of the down state, because the two
   * `disconnected` frames a consumer can see are opposites: one is a link that
   * is coming back and must be waited out, the other is a daemon this build
   * cannot speak to, which no amount of waiting changes. Only the admit verdict
   * knows which, so it says so here — and anything holding for a spawn (the
   * per-subscriber relays) stops holding and fails loud instead of drawing the
   * blank an absent daemon draws.
   *
   * Deliberately NOT on {@link SessionState}: that sum is the wire's
   * `ConnectionInfo`, and a refusal is a parent-side routing fact, not a new
   * shape for every browser to learn.
   */
  let standingRefusal: string | null = null;
  /** The `campaignEpoch` the last `setUp` published under — a change means a fresh
   *  campaign, so `setUp` drops the prior campaign's log tail exactly once. */
  let lastSetUpEpoch = -1;
  /** The CURRENT dial's abort controller (#1908 R6b). Aborting it group-kills the
   *  in-flight provisioning children so `recheck()`/the backstop can redial NOW.
   *  Recreated per `attempt()`; `null` before the first dial. */
  let dialAbort: AbortController | null = null;
  /** The pre-connected liveness backstop timer (#1908 R8b) — armed while a campaign is
   *  coming up, reset on every progress line / phase advance, cleared on `connected` /
   *  down / destroy. `null` when not armed. */
  let preConnectedTimer: ReturnType<typeof setTimeout> | null = null;
  /** The periodic liveness watchdog handle (ONE `@kolu/surface/heartbeat`), or
   *  `null` until first connect / after teardown. */
  let liveness: { dispose: () => void } | null = null;
  /** The CURRENT connection's liveness EPISODE, born and retired WITH `current`
   *  (created by {@link setCurrent}, nulled wherever `current` is nulled). Its
   *  `inFlight` member caps concurrency to ONE probe per connection: while a local padi
   *  is slow, the heartbeat timer re-fires, but a fresh `hello()` would pile onto the
   *  already-struggling process. Reusing the pending probe avoids that feedback loop.
   *  Keeping the record connection-bound also prevents a never-settling probe from a
   *  dead link leaking onto its replacement. */
  let episode: {
    inFlight: Promise<void> | null;
  } | null = null;
  /** The bound server's served identity off its `system.identity`, or `null` before
   *  the first successful poll / after a link death (re-polled on the next connect,
   *  so a respawned server's fresh identity lands). `null` here is the INTERNAL
   *  "not-yet-polled" state; the public `identity()` maps it to the `disconnected`
   *  arm of the null-free {@link SurfaceIdentity} sum. */
  let cachedIdentity: ServedIdentity | null = null;
  /** When the CURRENT episode began (server clock), re-stamped on every down→up
   *  crossing (a fresh dial after disconnect/failed). The single source `sinceMs`
   *  (the published DURATION) and the per-episode `log` reset both derive from it;
   *  it stays server-INTERNAL — only the duration crosses the wire (P3: no foreign
   *  epoch for a browser to subtract). */
  let episodeStartedAt = Date.now();
  /** `now − episodeStartedAt` — the duration stamped on every published frame. */
  const since = (): number => Date.now() - episodeStartedAt;

  /** Begin a fresh CAMPAIGN (#1908 R7/D3) — the ONE place the episode clock re-stamps
   *  and the campaign generation bumps. Called at the four campaign-birth sites (first /
   *  re-pin dial, `reconnect()`, `recheck()`, and `handleClosed` when a *connected* link
   *  dropped), each of which already knows structurally that a new campaign begins.
   *  `setUp` INFERS nothing — a backoff RETRY within an ongoing connect campaign does NOT
   *  call this, so `sinceMs` spans the whole campaign (a 10-minute wedge reads 10
   *  minutes, not the per-attempt ~1s the incident showed). The `campaignEpoch` bump also
   *  resets the connector's step budgets and — via `setUp`'s epoch compare — drops the
   *  prior campaign's log. Pure state (no publish); the imminent `setUp` publishes. */
  const startEpisode = (): void => {
    episodeStartedAt = Date.now();
    campaignEpoch += 1;
  };

  /** Adopt `conn` as the live connection and open a FRESH liveness episode for it.
   *  `current` and its `episode` share ONE lifetime, so every adopt site goes through
   *  here — no episode is ever left over from the prior link, and the three set-sites
   *  don't triplicate the init. */
  const setCurrent = (conn: Connection<Client>): void => {
    current = conn;
    episode = { inFlight: null };
  };

  /** The connections THIS session has decided to close, marked BEFORE the
   *  teardown that closes them. Weak, and never cleared: a connection is never
   *  un-closed, and a retired handle must stay collectable.
   *
   *  Tearing a link down fails every call still in flight on it with that leg's
   *  own death. Such a rejection is this session's own decision coming back —
   *  it says nothing about the far end — so the liveness probe, which reads a
   *  dead transport as "the link is gone, cycle it", must not act on one. */
  const closedByUs = new WeakSet<Connection<Client>>();

  /** Close `conn` because the SESSION decided to: a recheck cycle, a superseded
   *  or drained dial, the connect watchdog, the release grace, `destroy()`. The
   *  ONE teardown path, so no site can forget the mark above. A null `conn` is
   *  no live link, which is nothing to close. */
  const closeConnection = (
    conn: Connection<Client> | null | undefined,
  ): void => {
    if (conn === null || conn === undefined) return;
    closedByUs.add(conn);
    conn.teardown();
  };

  // The opening frame is ALWAYS an up arm (`initialConnection`'s type now
  // guarantees this — never a state that means "gave up before dialing"), so it
  // carries no error fields to begin with. `initialConnection` is a valid up phase
  // for THIS `Prov` by its type; the cast lets the generic construct the up arm.
  const stateCell = inMemoryCell<SessionState<Prov>>({
    phase: opts.initialConnection,
    log: [],
    sinceMs: 0,
    campaignEpoch: 0,
  } as SessionState<Prov>);

  const emit = (
    line: string,
    severity: "debug" | "info" | "error" = "info",
  ): void => {
    if (opts.log) {
      // An INDEXED call on the receiver — `this` bound by construction, so a
      // pino(-child) logger works as-is. No compensating try/catch: a throwing
      // logger is a consumer defect that must crash loudly, not spam stderr
      // per line while every diagnostic is dropped (the defect-C shape).
      opts.log[severity]({ line }, label);
    } else {
      process.stderr.write(`${line}\n`);
    }
  };

  const clearTimer = (): void => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  const clearClockProbeTimer = (): void => {
    if (clockProbeTimer !== null) {
      clearTimeout(clockProbeTimer);
      clockProbeTimer = null;
    }
  };

  /** Tear down the IN-FLIGHT clock probe (if any): clear its deadline timer AND abort
   *  its request (cancelling the underlying RPC via the threaded `signal`). Called at
   *  the top of every fresh poll (a superseding probe must not stack behind the prior
   *  one) and on `destroy()` (so no deadline timer outlives the session and no pending
   *  RPC is left registered). Idempotent — safe when nothing is in flight. */
  const cancelInFlightClockProbe = (): void => {
    if (clockProbeDeadlineTimer !== null) {
      clearTimeout(clockProbeDeadlineTimer);
      clockProbeDeadlineTimer = null;
    }
    if (clockProbeAbort !== null) {
      clockProbeAbort.abort();
      clockProbeAbort = null;
    }
  };

  const clearPreConnected = (): void => {
    if (preConnectedTimer !== null) {
      clearTimeout(preConnectedTimer);
      preConnectedTimer = null;
    }
  };

  /** (Re)arm the pre-connected liveness backstop (#1908 R8b). Called on every progress
   *  line and every phase change: a still-coming-up campaign that goes fully silent past
   *  `preConnectedLivenessMs` is cycled. Self-guards on phase — a `connected` or down
   *  frame clears it (nothing to back-stop) — so callers needn't pre-check. Because the
   *  bound dominates the connector's per-step silence budget (C1), a healthy chatty
   *  build resets it every line and it only bites a genuine wedge (e.g. `resolveDrvPath`
   *  never resolving). */
  // The backstop only guards a still-COMING-UP campaign; a `connected` or down frame has
  // nothing to back-stop. One predicate, checked both at arm time and when the timer fires
  // (state can change in between).
  const backstopInert = (): boolean => {
    const ph = stateCell.current().phase;
    return ph === "connected" || ph === "disconnected" || ph === "failed";
  };
  const armPreConnected = (): void => {
    if (backstopInert()) {
      clearPreConnected();
      return;
    }
    // Re-arming on every line of a large transfer (hundreds of thousands of
    // `activity()` calls) restarts the existing timer rather than allocating one.
    if (preConnectedTimer !== null) {
      preConnectedTimer.refresh();
      return;
    }
    preConnectedTimer = armInternalTimer(preConnectedLivenessMs, () => {
      preConnectedTimer = null;
      if (destroyed || backstopInert()) return;
      forceCycle(
        `no provisioning progress for ${preConnectedLivenessMs}ms — cycling the attempt (pre-connected backstop)`,
      );
    });
  };

  /** Arm a session-INTERNAL timer: always unref'd — a session's internal timers
   *  must never be what keeps the host process alive (full census: docs/atlas
   *  session-timer-unref). An unref'd timer still fires normally in any process
   *  something else holds up (a server socket, stdin, a live transport), so a
   *  HELD session behaves exactly as before; only an ABANDONED session —
   *  dropped without destroy() in a process with nothing else keeping the loop
   *  alive — stops immortalizing its process. Every timer in this file goes
   *  through here EXCEPT {@link withHandshakeTimeout}'s, the one must-fire
   *  timer (it settles a caller-awaited `pin()`). */
  const armInternalTimer = (delayMs: number, fn: () => void): NodeJS.Timeout =>
    setTimeout(fn, delayMs).unref();

  const armTimer = (delayMs: number, fn: () => void): void => {
    // The one caller wait this timer alone settles — a pump parked on
    // `ClientCursor.next()` across a reconnect gap — is by contract not a
    // process hold; see `pin()`. Exit safety when this fires: see `attempt`'s
    // invariant note.
    pendingTimer = armInternalTimer(delayMs, () => {
      pendingTimer = null;
      fn();
    });
  };

  /** The pending RELEASE grace, armed when the ref count reaches zero. Its own
   *  slot rather than `pendingTimer`'s: a session can legitimately be waiting on
   *  a reconnect backoff AND counting down its release at the same time (the
   *  link died while the last subscriber was leaving), and folding them would
   *  make one silently cancel the other. */
  let releaseTimer: NodeJS.Timeout | null = null;

  const clearReleaseTimer = (): void => {
    if (releaseTimer === null) return;
    clearTimeout(releaseTimer);
    releaseTimer = null;
  };

  /** The grace expired with nobody holding a pin: drop the link and go dormant.
   *
   *  NOT a teardown of the session — every verb still works and the next `pin()`
   *  dials again (`ensureSpawned` sees a null `clientPromise`). What goes is the
   *  CONNECTION and everything keeping it alive: an in-flight dial is aborted, a
   *  scheduled reconnect is disarmed, and a live connection is torn down. The
   *  teardown's own `closed` routes through `handleClosed`, which publishes the
   *  down arm and — because the ref count is zero — schedules no reconnect, so
   *  the state transition has ONE author here as everywhere else. */
  const letTheLinkGo = (): void => {
    releaseTimer = null;
    if (destroyed || refCount > 0) return;
    emit(
      `[${label}] released — nothing is subscribed; letting the link go`,
      "debug",
    );
    clearTimer();
    // SUPERSEDE the in-flight dial, don't merely abort it. A connector past its
    // own abort point still RESOLVES — an admit hello already on the wire, a
    // provisioning step with no more cancellation points — and the late
    // connection is adopted unless the epoch moved. Adopted here it would enter
    // a session with no pins and a grace that has already fired, so nothing
    // would ever let it go again.
    dialEpoch += 1;
    dialAbort?.abort();
    stopLiveness();
    clearPreConnected();
    const live = current;
    current = null;
    episode = null;
    clientPromise = null;
    closeConnection(live);
  };

  /** Bound the `admit` handshake by the SAME `connectTimeoutMs` the non-admit path's
   *  connect watchdog uses. `admit` does a control-core `hello()` over the transport; a
   *  wedged daemon (process up but the first `hello()` never settles) would otherwise
   *  hang this `await` forever — hanging `pin()` and leaking `conn` with no watchdog to
   *  trip. On timeout, reject a `"network"` {@link ConnectError} so `attempt`'s
   *  admit-catch tears `conn` down and reconnects — the admit-path twin of the
   *  `connecting`-phase watchdog (S9 parity). Clears its own timer on settle (its own
   *  slot, NOT the shared `pendingTimer` — the phase timer isn't armed yet here). */
  const withHandshakeTimeout = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      // Deliberately NOT unref'd (the one ref'd timer here — docs/atlas
      // session-timer-unref): its firing rejects a promise `attempt` →
      // `clientPromise` → `pin()` propagates to an AWAITING caller, and a
      // pending await holds no event-loop handle of its own — unref'd, a
      // process whose only handle is this timer would exit silently mid-await
      // instead of delivering the settle the API promised. It cannot
      // immortalize anything: bounded (≤connectTimeoutMs), self-clearing,
      // armed at most once per dial — and the moment it fires, the next hold
      // is the unref'd backoff, which is the process's exit window. Pinned by
      // `processExit.test.ts`.
      const timer = setTimeout(() => {
        reject(
          new ConnectError(
            `admit handshake timed out after ${connectTimeoutMs}ms (transport up, hello never settled)`,
            "network",
          ),
        );
      }, connectTimeoutMs);
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });

  const logTransition = (from: string, to: string): void => {
    if (from !== to) emit(`[${label} local] connection: ${from} → ${to}`);
  };

  // Leaving `connecting` by any path disarms the connect watchdog — one
  // choke-point both arm-transition helpers below call through, so the
  // closed/markConnected paths don't each clear it.
  const disarmConnectWatchdog = (from: string, to: string): void => {
    logTransition(from, to);
    if (from === "connecting" && to !== "connecting") clearTimer();
  };

  /** Append a provenance-tagged line to the CURRENT episode's log tail (last
   *  {@link MAX_PROGRESS_LINES}) — the ONE place the tail grows, so `local` and
   *  `remote` origins share the cap. Re-stamps `sinceMs` so each log line also
   *  freshens the published duration. */
  const pushLog = (source: LogEntry["source"], line: string): void => {
    const prev = stateCell.current();
    stateCell.set({
      ...prev,
      log: [...prev.log, { source, line }].slice(-MAX_PROGRESS_LINES),
      sinceMs: since(),
      campaignEpoch,
    } as SessionState<Prov>);
  };

  /** Transition to an UP arm (`connecting`/`connected`/a provisioning `Prov`, e.g.
   *  `"probing"`/`"provisioning"`) — constructed with EXACTLY its fields: no
   *  `error`/`cause` (the up arm has none to carry, stale or otherwise). The episode
   *  CLOCK is stamped by {@link startEpisode} at campaign birth, never here — so `setUp`
   *  infers nothing (#1908 R7). The `log` drops ONCE per campaign: a `campaignEpoch`
   *  change (a fresh campaign) resets it, so the overlay never shows a prior campaign's
   *  stale lines under a fresh timer; WITHIN a campaign (retry dials and up→up
   *  phase-flips) the log CARRIES FORWARD (capped), which D2's attempt display depends on. */
  const setUp = (phase: "connecting" | "connected" | Prov): void => {
    const prev = stateCell.current();
    disarmConnectWatchdog(prev.phase, phase);
    const fresh = campaignEpoch !== lastSetUpEpoch;
    lastSetUpEpoch = campaignEpoch;
    stateCell.set({
      phase,
      log: fresh ? [] : prev.log,
      sinceMs: since(),
      campaignEpoch,
      // The `connected` arm ALONE carries `clockOffset`, born `null` here (offset-at-
      // hello: the frame is honest that it hasn't measured yet) and re-stamped by
      // `pollClockNow` once the reserved `system.clockNow` probe resolves. Other up
      // arms have no such field.
      ...(phase === "connected" ? { clockOffset: null } : {}),
    } as SessionState<Prov>);
    // R8b: reset the pre-connected backstop on a coming-up phase (self-clears on
    // `connected`) — a phase advance is a liveness signal.
    armPreConnected();
  };

  /** Transition to a DOWN arm (`disconnected`/`failed`) — `error` + `cause` are
   *  REQUIRED parameters, supplied EXPLICITLY by the caller (never spread-inherited
   *  from `prev`, which may itself be an up arm with no error fields to inherit, or
   *  carry a stale reason from an earlier episode) — so a down transition can never
   *  omit or invent a reason. Both `disconnected` and `failed` carry the HONEST
   *  `cause` the caller supplies — `failed` no longer forces `"remote"` (terminality
   *  is the phase, not the cause: a budget-exhausted silent copy fails `"network"`,
   *  #1908 F3); the `log` tail carries forward (the failed episode's lines stay
   *  readable until the next dial resets them). */
  const setDown = (
    phase: "disconnected" | "failed",
    error: string,
    cause: "network" | "remote",
  ): void => {
    const prev = stateCell.current();
    disarmConnectWatchdog(prev.phase, phase);
    // A down arm has nothing to back-stop — the reconnect/backoff machinery owns it now.
    clearPreConnected();
    // A terminal `failed` (gave up) is a GENUINE failure → `"error"` severity, so an
    // error-filtered operator sees it (the `errors-must-log-at-error` rule);
    // a `disconnected` is transient (retrying) → `"info"`.
    emit(`[${label}] error: ${error}`, phase === "failed" ? "error" : "info");
    // Both down arms are `Prov`-independent; the cast lets the generic construct the arm
    // (an unconstrained `Prov` defeats discriminated-union narrowing on `phase`).
    stateCell.set({
      phase,
      error,
      cause,
      log: prev.log,
      sinceMs: since(),
      campaignEpoch,
    } as SessionState<Prov>);
  };

  /** Publish the ABSENT arm — nothing is serving, and nothing failed.
   *
   *  At `debug`, deliberately: the whole point of this arm is a machine where
   *  the neighbouring daemon was never installed, and a line per probe at `info`
   *  or above would be an operator's log filling with the news that software
   *  they do not run is not running. It carries no `cause`, because there is no
   *  transport fault to classify. */
  const setAbsent = (error: string): void => {
    const prev = stateCell.current();
    disarmConnectWatchdog(prev.phase, "absent");
    clearPreConnected();
    emit(`[${label}] absent: ${error}`, "debug");
    stateCell.set({
      phase: "absent",
      error,
      log: prev.log,
      sinceMs: since(),
      campaignEpoch,
    } as SessionState<Prov>);
  };

  /** Re-probe an ABSENT endpoint — at the ceiling, and forever.
   *
   *  Its own scheduler rather than {@link scheduleReconnect}: that one records a
   *  failure, paces a ramp off the recordings, and can reach a terminal verdict —
   *  an absence must do none of the three. What it shares is the timer slot and
   *  the ref-count gate, so an absent session parks exactly like a disconnected
   *  one and wakes the same way. */
  const scheduleAbsentProbe = (): void => {
    if (destroyed || pendingTimer !== null) return;
    clientPromise = null;
    armTimer(ABSENT_PROBE_MS, () => {
      if (destroyed) return;
      if (refCount === 0) {
        clientPromise = null;
        return;
      }
      launchAttempt();
    });
  };

  const localProgress = (line: string): void => {
    emit(`[${label} local] ${line}`);
    pushLog("local", line);
    // A progress line is a liveness signal — reset the pre-connected backstop (R8b).
    armPreConnected();
  };

  const remoteProgress = (line: string): void => {
    emit(`[${label} remote] ${line}`);
    pushLog("remote", line);
    armPreConnected();
  };

  /** The watchdog's force-cycle action — the ONE "give up on this link" step:
   *  announce `reason` on the local log, then `recheck()` (tear the link down and
   *  redial). The three `onStale` cycling branches differ only in their reason
   *  string, so log-then-recheck lives here once. Touches NO episode state — the
   *  connection-boundary reset in `handleClosed` owns that. */
  const forceCycle = (reason: string): void => {
    localProgress(reason);
    session.recheck();
  };

  const startLiveness = (): void => {
    if (opts.liveness === false || liveness !== null) return;
    const tuning = typeof opts.liveness === "object" ? opts.liveness : {};
    liveness = createHeartbeat({
      intervalMs: tuning.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      timeoutMs: tuning.timeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
      isLive: () => {
        const conn = current;
        return (
          !destroyed &&
          stateCell.current().phase === "connected" &&
          conn !== null &&
          // Stop probing the moment we decide to close this link: the close is
          // already under way, so a fresh probe can only be answered by our own
          // teardown.
          !closedByUs.has(conn)
        );
      },
      probe: () => {
        const conn = current;
        // `conn` and `episode` share one lifetime (both set by `setCurrent`, both
        // nulled together), so a non-null `conn` implies a non-null `episode`; the
        // combined guard narrows the type without inventing an impossible branch.
        if (conn === null || episode === null)
          return Promise.reject(new Error("no connection"));
        const ep = episode;
        // Cap concurrency to ONE outstanding round-trip: while a probe is still in
        // flight (a genuinely slow padi, mid hold-off), the heartbeat re-fires its timer
        // each cycle — reuse the pending probe rather than piling a fresh `hello()` onto
        // the already-struggling process every ~25s. The reused promise still times out
        // against the heartbeat each cycle so the process oracle is re-checked.
        if (ep.inFlight !== null) return ep.inFlight;
        const probe: Promise<void> = conn
          .isAlive()
          .catch((err: unknown) => {
            // A rejection normally counts as ALIVE — the round-trip completed and the
            // far end answered, even if it answered "no". A DEAD-TRANSPORT rejection is
            // the one rejection that is not an answer at all: the link itself reported
            // that it is gone. The link ends itself on a stray undecodable line, and
            // its keep-alive backstop ends a silently wedged peer (process alive, app
            // hung — no stdio EOF) once 60s pass with no frame; after either, every
            // later call rejects with `SurfaceStdioTransportClosed`. Reading that as
            // "alive" would park the session `connected` over a corpse forever, since
            // a stdio leg never reconnects itself and no `closed` fires while the
            // child lives — the green-dot-over-a-dead-link lie, one hop out.
            //
            // So force-cycle NOW instead of waiting out a timeout the link can no longer
            // meet. This is the SAME verdict `onStale` reaches for a wedged remote, taken
            // one signal earlier and on harder evidence — and it needs no process oracle:
            // a dead transport cannot be reused whether or not the far process is alive.
            if (!isDeadTransportError(err)) return;
            // Two guards, both asking WHOSE death this is. A reject that lands
            // after this connection was replaced must not cycle its successor.
            // And a connection the session itself decided to close fails every
            // call in flight with the leg's own death — that is our own teardown
            // coming back, not evidence about the far end. `current !== conn`
            // alone does not cover it: between `teardown()` and the `closed`
            // being handled, the connection we are closing is still `current`,
            // which is exactly the window a force-cycle opens. Membership says
            // WHO closed the link, which is the question being asked; reading
            // `death === "disposed"` would only guess at the answer, and a leg
            // disposed by its own owner one hop out IS evidence about the link.
            if (destroyed || current !== conn || closedByUs.has(conn)) return;
            // Carry the leg's OWN words through. This is the one path written to
            // recognise this class of death, and it is the path a starved-but-alive
            // remote takes — so swallowing `err` here is exactly where the link's
            // "it stopped answering, it did not necessarily exit" would stop
            // reaching the operator who needs it. `err` is already narrowed to the
            // two dead-transport tags and both declare `reason`, so this needs no
            // `instanceof` ladder and skips the `message` getter's prefix; WHICH
            // death it was rides `death` for anything that has to branch.
            forceCycle(
              `liveness probe hit a dead transport (${err.reason}) — force-cycling the link`,
            );
          })
          .finally(() => {
            // Clear only if still OURS — a stale settle must not null out a newer probe's
            // in-flight tracking. `ep` is this connection's episode record; once the
            // connection is retired the record is detached, so writing it is inert.
            if (ep.inFlight === probe) ep.inFlight = null;
          });
        ep.inFlight = probe;
        return probe;
      },
      onStale: () => {
        if (destroyed) return;
        const oracle = current?.processAlive;
        // REMOTE arm (no same-box oracle): a silent heartbeat is its ONLY life-signal,
        // and the network can die silently — so silence means death: force-cycle.
        // Today's semantics, provably untouched.
        if (oracle === undefined) {
          forceCycle(
            "liveness probe timed out — remote wedged, force-cycling the link",
          );
          return;
        }
        // Consult the same-box process table — the superior oracle (P5).
        if (!oracle()) {
          // The padi process is genuinely gone → force-cycle now; reconnect heals.
          forceCycle(
            "liveness probe timed out and the local padi process has exited — force-cycling the link",
          );
          return;
        }
        // Alive but heartbeat-silent means SLOW under load, not dead. Keep probing.
        // Link teardown cannot restart this same-box process, so force-cycling here
        // would discard a usable transport without healing a genuinely hung daemon.
        localProgress(
          "liveness probe slow but the local padi process is alive — not cycling (load, not death)",
        );
      },
    });
  };

  const stopLiveness = (): void => {
    if (liveness !== null) {
      liveness.dispose();
      liveness = null;
    }
  };

  const scheduleReconnect = (
    cause: "network" | "remote",
    reason: string,
    how: {
      // A GENUINELY-TERMINAL fault gives up NOW, regardless of any run (#1908 C5) —
      // a budget-exhausted silent provisioning step, which the pre-connected backstop
      // would otherwise reset before the remote run ever reached its ceiling. The flag
      // stays ORTHOGONAL to the ledger: the recording still happens (matching the
      // increment-then-gate order), only the message comes from the terminal arm.
      readonly terminal?: boolean;
      // The session tore the link down ON PURPOSE (a recheck cycle, a
      // replace-after-drain): nothing failed, so the narration must not say so.
      readonly selfInitiated?: boolean;
    } = {},
  ): void => {
    const { terminal = false, selfInitiated = false } = how;
    if (destroyed || pendingTimer !== null) return;
    // A stale (rejected) `clientPromise` during backoff keeps `launchAttempt`
    // idempotent — an acquire/pin during the wait won't start a second concurrent
    // dial. The terminal give-up branch clears it (no timer to act as the guard).
    const verdict = failures.record(cause);
    // PACING reads `attempts()` (the display/pacing tier — every class's recordings
    // since the last success, which is what the ramp has always paced on); VERDICTS
    // never do. That split is the whole point of the ledger.
    const attemptsSoFar = failures.attempts() - 1;
    if (terminal || verdict.exhausted) {
      localProgress(
        terminal
          ? `gave up — ${reason}`
          : // Derived from the verdict, so it can only ever name the true remote
            // run — the incident's "gave up after 5 consecutive failures" after ONE
            // remote failure is now unspellable. It names the LAST failure's own
            // reason and nothing else: a remedy guessed here ("often: trusted-users")
            // is a claim about a cause this loop cannot see, and it once sent an
            // operator to fix trust for a host whose crate fetch got a 403.
            `gave up after ${verdict.run} consecutive remote failures — last: ${reason}`,
      );
      clientPromise = null;
      // `failed` carries the HONEST transport cause, orthogonal to terminality (F3): a
      // remote-ceiling give-up arrives here as `"remote"` (bounded remote
      // rejections), a budget-EXHAUSTED silent step as `"network"` (a wedged transport
      // killed enough times — never "reached and rejected"). Pass the incoming `cause`
      // straight through; terminality is the `failed` phase, not a rewrite of the cause.
      setDown("failed", reason, cause);
      return;
    }
    const delay = Math.min(
      reconnectDelayMs * 2 ** attemptsSoFar,
      RECONNECT_CEILING_MS,
    );
    // Both arms say what the attempt ran into — its own `reason` — rather than a
    // fixed label. `"network"` is a RETRY class, not proof the host is gone: a
    // wake cycle, a replace-after-drain and a silence kill all ride it, and a
    // fixed "host unreachable" printed for those is false.
    localProgress(
      selfInitiated
        ? `${reason} — reconnecting in ${delay}ms…`
        : cause === "network"
          ? `attempt ${failures.attempts()} failed: ${reason} — retrying in ${delay}ms…`
          : // The remote arm reports the REMOTE run — the number the ceiling actually
            // reads — not the cross-class attempt total.
            `attempt ${verdict.run}/${MAX_CONSECUTIVE_FAILURES} failed: ${reason} — retrying in ${delay}ms…`,
    );
    armTimer(delay, () => {
      if (destroyed) return;
      if (refCount === 0) {
        // Nobody is holding the session any more (every subscriber left while
        // it was down). Do NOT dial — and DROP the stale rejected promise, so
        // the next `pin()` starts a fresh attempt instead of being handed this
        // dead one. Retaining it is what keeps `launchAttempt` idempotent DURING
        // a backoff; past the backoff, with no holder, it is a corpse.
        clientPromise = null;
        return;
      }
      launchAttempt();
    });
  };

  const handleClosed = (conn: Connection<Client>, info: ClosedInfo): void => {
    // Stale close from a connection we already replaced/tore down — ignore.
    if (conn !== current) return;
    // Retire this connection's liveness EPISODE with the connection itself. The
    // heartbeat is session-scoped (born once at the first connect, disposed only at
    // `destroy`), so the per-connection concurrency-capped `inFlight` probe MUST go
    // down with the connection. Otherwise a probe that never settled on the dead link
    // would be handed to the fresh connection instead of calling its own `isAlive()`,
    // force-cycling a healthy successor. A late settle from the retired probe is inert
    // because its captured episode record is detached.
    current = null;
    episode = null;
    const wasConnected = stateCell.current().phase === "connected";
    // A CONNECTED link dropping begins a fresh reconnect CAMPAIGN (#1908 R7) — stamp a
    // new episode so the clock/log start clean. Skip when `recheck()` drove this teardown
    // (it already stamped the campaign at its entry — no double-bump).
    if (wasConnected && !cyclingForRecheck) startEpisode();
    let reason: string;
    let cause: "network" | "remote";
    const selfInitiated = cyclingForRecheck;
    if (cyclingForRecheck) {
      // We tore this down ourselves to re-probe after a wake/network change — a
      // transient recovery, retry as `"network"` so it never counts toward the
      // bounded give-up budget (even mid-`connecting`). Since #2101 that sentence
      // is finally TRUE by construction: `"network"` is recorded on its own
      // unbounded run in the failure ledger, and it RESETS the bounded remote run
      // rather than extending it. It was a lie for a month.
      cyclingForRecheck = false;
      reason = "rechecking link after wake/network change — cycled the link";
      cause = "network";
    } else if (connectTimedOut) {
      // Transport came up but the agent never answered the first RPC — wedged, not
      // unreachable. Bounded (`"remote"`) so a broken startup fails loudly.
      connectTimedOut = false;
      reason = `connect handshake timed out after ${connectTimeoutMs}ms (transport up, no first RPC)`;
      cause = "remote";
    } else {
      ({ reason, cause } = classifyClosed(info, wasConnected));
    }
    localProgress(reason);
    setDown("disconnected", reason, cause);
    clientPromise = null;
    // The link is down — identity() must report `disconnected`, and the next
    // connect re-polls (a respawned server may be a different build).
    cachedIdentity = null;
    if (!destroyed && refCount > 0) {
      scheduleReconnect(cause, reason, { selfInitiated });
    }
  };

  /** EXIT-SAFETY INVARIANT (docs/atlas session-timer-unref): the reconnect
   *  backoff is unref'd, so when it fires as the last handle this chain must
   *  reach the transport's first event-loop handle without parking on a
   *  handle-free await — `attempt` → `connectOnce` is microtask-chained to its
   *  first spawn, and a caller-supplied resolve step that does real work holds
   *  its own handle. An async-dial refactor that parks on a bare promise before
   *  the first spawn reopens a silent mid-dial exit for a held session. */
  const attempt = async (): Promise<Client> => {
    dialEpoch += 1;
    // A fresh dial re-asks the admit question, so the last verdict's refusal is
    // no longer this session's answer — whatever this dial decides replaces it.
    standingRefusal = null;
    const myEpoch = dialEpoch;
    // A fresh per-dial abort (#1908 R6b) — `recheck()`/the pre-connected backstop abort
    // THIS controller to group-kill the in-flight provisioning children, so a redial
    // starts NOW instead of waiting out a wedged dial.
    const abort = new AbortController();
    dialAbort = abort;
    // Is THIS dial still the current one? A `recheck()`/backstop abort bumps `dialEpoch`
    // and launches a fresh dial, so a superseded dial must be INERT on every write it can
    // still make — not only the reject path (the pre-connection analog of `handleClosed`'s
    // `conn !== current` guard). (#1908 C2 + arch-gate finding.)
    // …still current means the epoch hasn't moved AND the session isn't destroyed:
    // `destroy()` aborts the dial but a connector/admit await that loses the abort could
    // still resolve after teardown, and adopting then would orphan a child past destroy
    // (F4). Treating destroyed as not-current routes every late settle through the inert
    // teardown path.
    const isCurrent = (): boolean => myEpoch === dialEpoch && !destroyed;
    // Gate a ctx callback on `isCurrent`: a superseded dial's straggling progress line /
    // phase advance must not paint the live session's state. One wrapper for all four.
    const gated = <A extends unknown[]>(fn: (...a: A) => void) => {
      return (...a: A): void => {
        if (isCurrent()) fn(...a);
      };
    };
    // A fresh dial reopens at the connector's opening phase — always an up arm
    // (no stale error to clear: there is no field for one).
    setUp(opts.initialConnection);
    let conn: Connection<Client>;
    try {
      conn = await opts.connectOnce({
        localProgress: gated(localProgress),
        remoteProgress: gated(remoteProgress),
        activity: gated(armPreConnected),
        provisioning: gated((phase: Prov) => setUp(phase)),
        connecting: gated(() => setUp("connecting")),
        signal: abort.signal,
        campaignEpoch,
      });
    } catch (err) {
      // A SUPERSEDED dial's late rejection must NOT `setDown` over the new dial or arm a
      // spurious backoff — return inert.
      if (!isCurrent()) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      const cause: "network" | "remote" =
        err instanceof ConnectError ? err.failureCause : "network";
      const reason = err instanceof Error ? err.message : String(err);
      // ABSENCE comes first, and is not a failure: nothing is serving the
      // endpoint, which is the ordinary state of a machine where the
      // neighbouring daemon was never started. It publishes its own arm, records
      // NOTHING in the give-up ledger (an absence that aged into a terminal
      // `failed` would make "that daemon was never installed here"
      // indistinguishable from "that daemon is broken here"), and re-probes at
      // the CEILING — nobody's daemon gets started by polling for it.
      if (err instanceof EndpointAbsentError) {
        setAbsent(reason);
        scheduleAbsentProbe();
        throw err;
      }
      const terminal = err instanceof ConnectError ? err.terminal : false;
      setDown("disconnected", reason, cause);
      scheduleReconnect(cause, reason, { terminal });
      throw err instanceof Error ? err : new Error(reason);
    }
    // "This dial was superseded while an await ran" — a `recheck()`/backstop abort the
    // connector couldn't reject (e.g. the admit `hello()` was in flight, or a provision
    // finished just as the abort fired), or a `destroy()`. Drop the connection WITHOUT
    // adopting: tear it down and REJECT this attempt so it can't clobber the fresh dial's
    // `current` or orphan this connection's child. It REJECTS rather than resolving with
    // `conn.client` because that client's transport was just torn down — a caller still
    // awaiting this dial's `pin()` promise must not fulfil with a dead client (F5); a
    // rejection is the honest "this dial produced nothing usable". Superseded ⇒ no
    // `setDown`/`scheduleReconnect` (the fresh dial owns the state). One definition,
    // shared by both async resumption points below.
    const bailIfSuperseded = (): void => {
      if (isCurrent()) return;
      closeConnection(conn);
      throw new ConnectError(
        "dial superseded (aborted/destroyed while resolving)",
        "network",
      );
    };
    // The dial RESOLVED.
    bailIfSuperseded();
    // Wire this connection's death once, up front, so every path below (adopt /
    // refuse) routes a later link drop through the same reconnect machinery.
    const wireClosed = (): void => {
      conn.closed
        .then((info) => handleClosed(conn, info))
        .catch(() => {
          /* `closed` never rejects — the handler owns the outcome */
        });
    };

    // Supervision gate (S9): a daemon session ADMITS the fresh connection — padi's
    // control-core hello + skew/build convergence. No admit → adopt every connection.
    if (opts.admit !== undefined) {
      let verdict: AdmitVerdict;
      try {
        verdict = await withHandshakeTimeout(opts.admit(conn.client));
      } catch (err) {
        // The admit handshake RPC itself died (a link blip mid-hello) OR timed out (a
        // wedged daemon — see `withHandshakeTimeout`). Treat as a link failure and
        // reconnect (`network` — recovery, never a give-up spiral).
        const reason = err instanceof Error ? err.message : String(err);
        closeConnection(conn);
        // A superseded dial (aborted mid-admit) must not `setDown`/backoff over the fresh
        // dial — the connection is already torn down; just return inert.
        if (isCurrent()) {
          setDown("disconnected", reason, "network");
          scheduleReconnect("network", reason);
        }
        throw err instanceof Error ? err : new Error(reason);
      }
      // The admit `hello()` can take as long as `connectTimeoutMs`; if a `recheck()`/
      // backstop superseded this dial while it ran, adopting/refusing now would clobber
      // the fresh dial's `current` and orphan this connection's child. Tear it down + reject.
      bailIfSuperseded();
      if (verdict.kind === "refuse") {
        // The transport is up but we won't serve this far end (a skew). KEEP the
        // connection (a later death re-admits), OVERLAY the degraded frame onto
        // `onState`, WITHHOLD the client (the cursor waits on the rejected promise),
        // and DON'T reconnect — a persistent skew holds degraded, it doesn't spin.
        // Reset the give-up budget: the hello proved the transport, this is not a
        // failure spiral. (Dissolves the old wrapper's separate state-overlay.)
        //
        // INVARIANT (a downstream projection rides on it — `@kolu/surface-map`'s
        // `projectStatus` discriminates a STANDING refuse from a TRANSIENT reconnect on
        // cause-specificity): this `disconnected` is a STANDING degraded state that will
        // NOT come back on its own (redialing can't unmake a skew / a foreign
        // supervisor). A refuse MUST therefore be accompanied by a SPECIFIC domain cause
        // on the down state (the daemon binder's `entryFailedDetail()` — cross-supervisor
        // / contract-skew-refused / unconverged), whereas a plain TRANSIENT link drop
        // (`setDown("disconnected", …)` from `handleClosed`/reconnect) carries NONE and
        // falls back to `"other"`. Keep that split intact: a refuse without a specific
        // cause would be mis-projected as warming (a lying "coming back up"). Pinned in
        // `remotePadiBinding.test.ts` (the "PROJECTION INVARIANT" tests).
        //
        // The down frame alone cannot carry this: it is a `disconnected` like any
        // other, and a relay holding for the next spawn would wait out a condition
        // no spawn is coming to fix. So the refusal is ALSO stated as its own fact
        // (`refusal()`), which is what every per-subscriber relay reads before it
        // decides to hold.
        setCurrent(conn);
        wireClosed();
        failures.success();
        standingRefusal = verdict.state.error;
        setDown("disconnected", verdict.state.error, verdict.state.cause);
        throw new Error(verdict.state.error);
      }
      if (verdict.kind === "replaced") {
        // The admit hook drained the far end (it exits); tear the old link down and
        // reconnect to bring up the successor (`network` — a converge, not a fault).
        // The admit hello proved the transport live, so refill the give-up budget —
        // a bounded drain→respawn treadmill (fenced by the arm) must not grow the
        // backoff toward give-up, matching the pre-S9 markConnected-before-drain.
        failures.success();
        closeConnection(conn);
        setDown("disconnected", verdict.reason, "network");
        scheduleReconnect("network", verdict.reason, { selfInitiated: true });
        throw new Error(verdict.reason);
      }
      // adopt: the hello proved the link live. Take the connection, wire its death,
      // and enter `connected` NOW — no connect-watchdog needed (the link is proven).
      // Call `enterConnected` DIRECTLY, never `markConnected`: its `connecting`-only
      // guard would SILENTLY no-op — stranding this proven-live link — if the connector
      // returned without first calling `ctx.connecting()`. The connector IS contracted
      // to signal `connecting`; a breach is surfaced loudly here, but the transition
      // still completes (the admit hello proved the link, so `connected` is correct).
      // A later consumer `markConnected` is a harmless no-op (state is `connected`).
      setCurrent(conn);
      wireClosed();
      if (stateCell.current().phase !== "connecting") {
        emit(
          `adopt: connector returned a live link without signalling 'connecting' ` +
            `(state was '${stateCell.current().phase}') — forcing 'connected'; ` +
            "fix the connector to call ctx.connecting() before returning",
        );
      }
      enterConnected();
      return conn.client;
    }

    setCurrent(conn);
    // Defer `connected` until the first RPC roundtrips — the consumer signals that
    // via `markConnected()`; the connector's client has no synchronous "open".
    wireClosed();
    // Connect watchdog: transport up, but the first RPC may never roundtrip
    // (handshake wedges, process never exits). `markConnected`/`closed` are the only
    // other exits from `connecting`; without this the session hangs there forever.
    armTimer(connectTimeoutMs, () => {
      if (stateCell.current().phase !== "connecting") return;
      connectTimedOut = true;
      closeConnection(current);
    });
    return conn.client;
  };

  const launchAttempt = (): void => {
    clientPromise = attempt();
    clientPromise.catch(() => {
      /* failure surfaces via the state cell; we just clear the promise */
    });
  };

  const ensureSpawned = (): Promise<Client> => {
    if (clientPromise !== null) return clientPromise;
    // A reconnect may already be ARMED: `handleClosed` clears the client promise
    // and `scheduleReconnect` arms the backoff, so between those two a `pin()`
    // finds nothing and would start a dial of its own — a SECOND dial racing the
    // one the backoff is about to make. Over a connector that SPAWNS its far end
    // (the local padi binder) that race is two daemons: one wins the gate, the
    // mirror binds the loser, and its subscriptions end the moment that link
    // closes. So TAKE OVER the armed attempt rather than running beside it —
    // same attempt, same give-up budget, just now instead of after the delay.
    //
    // `clientPromise === null` is what makes this unambiguous: the other user of
    // `pendingTimer`, the connect watchdog, is only ever armed once a dial has
    // resolved, and a dial that resolved left its promise behind.
    clearTimer();
    // The first dial — or a re-pin after the ref count returned to zero and back
    // (C8) — begins a fresh campaign (#1908 R7).
    startEpisode();
    clientPromise = attempt();
    return clientPromise;
  };

  const pollIdentity = (client: Client): void => {
    // Poll the reserved `system.identity` off the fresh client (like the liveness
    // probe reads `system.live`). A rejection (an older server, a link blip) leaves
    // the last-known identity in place — an honest degrade, never a fabricated one.
    const epoch = dialEpoch; // this dial's generation — a later dial supersedes it
    runProbe(probeSurfaceIdentity(client))
      .then((id) => {
        // Drop a probe that resolved AFTER its dial was superseded (a slow probe from a
        // now-dead link landing after a reconnect) — writing it would clobber the live
        // dial's identity with a stale one. Usually the dead transport rejects instead,
        // but nothing guarantees that, so guard the write on the generation.
        if (destroyed || epoch !== dialEpoch) return;
        cachedIdentity = id;
        // The identity probe resolves on its OWN clock — a separate RPC fired from
        // `markConnected`, decoupled from the `connected` frame that was already
        // published (which sampled the pre-probe `disconnected` identity). Republish
        // the current state (no field change) to wake `onState` listeners, so a
        // consumer that derives PUBLISHED state from `identity()` inside `onState`
        // (kolu-server's padi uptime / surface version / build commit) resamples the
        // now-`identified` value. Without this, that readout would stay stale until an
        // unrelated transition. The pre-S9 binding set identity SYNCHRONOUSLY on the
        // `connected` frame (its `onState` fired with identity already in hand), so
        // this restores that parity across the async-probe boundary.
        stateCell.set({ ...stateCell.current() });
      })
      .catch(() => {
        /* no identity this cycle — keep the last-known; never fabricate one */
      });
  };

  const pollClockNow = (client: Client): void => {
    // Measure the far-end clock offset off the framework-reserved `system.clockNow`
    // (the clock twin of the `system.identity` poll above) and stamp it onto the LIVE
    // `connected` frame. Fired at admit and re-attempted on `clockProbeRetryMs` cadence
    // until it lands — offset-at-hello IS the contract, no continuous drift correction.
    // This replaces the app-side hand-measurement the padi binders did
    // (`measureClockOffset` over the padi-specific `control.core.clockNow`): the offset
    // now rides the session's OWN connected state, so a keyed `SurfaceMap` reads it there
    // with no injected `offsetOf`.
    //
    // Only ONE poll+retry chain runs at a time — clear any pending retry AND cancel any
    // in-flight probe before firing, so a fresh admit (or a manual re-poll) supersedes a
    // stale one rather than racing it or stacking a second pending RPC behind it.
    clearClockProbeTimer();
    cancelInFlightClockProbe();
    const epoch = dialEpoch; // this dial's generation — a later dial supersedes it
    // Bound this probe by a hard DEADLINE and thread an abort `signal` into the RPC.
    // Without it, a clock RPC that never settles (a half-open transport that answers
    // nothing, a server wedged only on this member) would reach neither `.then` nor
    // `.catch` — emitting no diagnostic, scheduling no retry, and stranding the frame at
    // `clockOffset: null` forever. On the deadline we do BOTH: `abort()` the controller
    // (which CANCELS the underlying request via the threaded `signal`, so no
    // permanently-pending call is left stacked behind the retry) AND `reject` the
    // OBSERVED promise directly (so the state machine proceeds to the catch → loud-line →
    // cadence-retry path even if a transport ignores the signal). The two are
    // belt-and-suspenders: abort reclaims the resource, reject guarantees the diagnostic.
    const ac = new AbortController();
    clockProbeAbort = ac;
    // Clear this probe's deadline timer / abort handle once it settles (either way) —
    // but only if it is still the CURRENT probe (a superseding poll or `destroy()` may
    // have already swapped/aborted it, and this late settle must not clobber the new one).
    const settleClockProbe = (): void => {
      if (clockProbeAbort !== ac) return;
      if (clockProbeDeadlineTimer !== null) {
        clearTimeout(clockProbeDeadlineTimer);
        clockProbeDeadlineTimer = null;
      }
      clockProbeAbort = null;
    };
    // The stale-probe guard shared by all three settle sites (success / failure / retry
    // tick): a probe result — or a scheduled retry — is stale if the session was destroyed,
    // its dial was SUPERSEDED (epoch bumped by a reconnect), or the link is no longer
    // `connected` (a drop without a redial). Speaking or rescheduling on a stale probe would
    // write against a dead dial or lie about a now-disconnected session.
    const probeStale = (probeEpoch: number): boolean =>
      destroyed ||
      probeEpoch !== dialEpoch ||
      stateCell.current().phase !== "connected";
    new Promise<number>((resolve, reject) => {
      // Internal probe state, never a caller-awaited settle; whenever the probe
      // can matter the in-flight RPC's own transport holds the loop, so the
      // deadline still fires.
      clockProbeDeadlineTimer = armInternalTimer(clockProbeTimeoutMs, () => {
        clockProbeDeadlineTimer = null;
        const err = new Error(
          `system.clockNow probe exceeded ${clockProbeTimeoutMs}ms deadline (transport up, clock RPC never settled)`,
        );
        ac.abort(err);
        reject(err);
      });
      runProbe(measureSurfaceClockOffset(client), ac.signal).then(
        resolve,
        reject,
      );
    })
      .then((clockOffset) => {
        settleClockProbe();
        // Drop a probe that resolved AFTER its dial was superseded (a slow probe from a
        // now-dead link landing after a reconnect) — mirrors `pollIdentity`'s epoch
        // guard. The `connected` guard covers a terminal `failed` (no redial, so no
        // epoch bump): a non-connected frame has no `clockOffset` to write.
        if (probeStale(epoch)) return;
        const cur = stateCell.current();
        stateCell.set({
          phase: "connected",
          clockOffset,
          log: cur.log,
          sinceMs: since(),
          campaignEpoch,
        } as SessionState<Prov>);
      })
      .catch((err) => {
        settleClockProbe();
        // Drop a rejection from a SUPERSEDED / destroyed / now-disconnected dial (the same
        // guard the success path carries): a slow probe rejecting after a reconnect, or a
        // link that dropped without a redial, must not log a spurious failure against the
        // live session. A fresh `enterConnected` re-fires the probe, so returning strands
        // nothing.
        if (probeStale(epoch)) return;
        // No offset this cycle — the link STAYS `connected` (readiness is link-liveness,
        // not clock-measured) with an honest `clockOffset: null` (never fabricate a 0; the
        // reader renders "—"). It is deliberately NOT pushed onto the state `log` overlay
        // tail (`localProgress`) — a structural absence must not paint the connect overlay.
        //
        // EXPECTED-ABSENT vs GENUINE FAILURE (genuine failed I/O
        // at `error`, expected-absent at `info`). EXPECTED-ABSENT is the missing-member dial:
        // the client in THIS process's own hand has no `system.clockNow` — the route is
        // STRUCTURALLY absent, so `probeSurfaceClockNow` threw a TYPED
        // `ClockNowUnavailableError`. Detected by an `instanceof` check — NEVER by
        // string-matching a `TypeError` message (which differs by which navigation step is
        // undefined and by JS engine; a genuine transient `TypeError` must not be misfiled as
        // permanent-absent and silently stop the probe).
        //
        // The SERVER-side twin is gone (PLAN D6). It used to be an oRPC `NOT_FOUND`: a
        // pre-`clockNow` agent answered the rest of the surface and 404'd this one route,
        // which was a real rolling-upgrade state worth tolerating. Under the flag day a
        // peer either speaks THIS protocol epoch — in which case its group carries the
        // reserved `system/clockNow` tag, because `defineSurface` mints it and
        // `implementSurface` asserts route-set identity at boot (D1) — or it cannot decode
        // a frame at all and the dial never reaches a probe. So a far-end refusal of this
        // tag is no longer an older-server condition to expect: it is a framework defect or
        // a genuine transport fault, and both belong in the loud, retried arm below. Reading
        // it as "expected-absent" would silently stop probing a peer that should answer.
        // That condition is PERMANENT on this dial (the member will never
        // appear), so retrying it every cadence forever is pure waste: emit ONCE at `debug`
        // (the "tool not installed" analogue — not a fault), leave the honest `null` standing,
        // and STOP. A fresh `enterConnected` on the next reconnect re-fires the probe, so a
        // later upgrade is still picked up. EVERYTHING else — the deadline timeout (a wedged
        // clock RPC), a transport fault, an unexpected server error — is a GENUINE,
        // plausibly-transient failure → `error` (an error-filtered operator sees a clock that
        // never lands) AND retried on `clockProbeRetryMs` cadence while connected, until it
        // lands or the link drops. On the padi bindings `system.clockNow` is framework-reserved
        // and always present, so every rejection there is genuine.
        const expectedAbsent = err instanceof ClockNowUnavailableError;
        const reason = err instanceof Error ? err.message : String(err);
        if (expectedAbsent) {
          emit(
            `[${label}] clock offset probe: reserved system.clockNow absent on this dial ` +
              `(staying connected, offset unmeasured, not retrying — a reconnect re-probes): ${reason}`,
            "debug",
          );
          return;
        }
        emit(
          `[${label}] clock offset probe failed (staying connected, offset unmeasured; ` +
            `retrying in ${clockProbeRetryMs}ms): ${reason}`,
          "error",
        );
        // Retry on cadence for a genuine transient failure. Guard the callback the same way
        // the probe body is — a later dial or a dropped link cancels this chain, and
        // `destroy()` clears the timer outright.
        // Internal retry cadence — docs/atlas session-timer-unref.
        clockProbeTimer = armInternalTimer(clockProbeRetryMs, () => {
          clockProbeTimer = null;
          if (probeStale(epoch)) return;
          pollClockNow(client);
        });
      });
  };

  /** The `connecting` → `connected` transition body — factored out so BOTH the
   *  consumer-facing {@link markConnected} (which GUARDS on the current state) and
   *  the adopt path (which has ALREADY proven the link live via the admit hello)
   *  share ONE definition. The adopt path calls this DIRECTLY: routing it through
   *  `markConnected`'s `connecting`-only guard would SILENTLY no-op — and strand a
   *  proven-live link in its pre-connecting state forever — whenever a connector
   *  skipped `ctx.connecting()`. Idempotent across reconnects (`setUp`/`startLiveness`
   *  both are). */
  const enterConnected = (): void => {
    // THE success event: a connect clears every class's run and the attempt count.
    failures.success();
    setUp("connected");
    // Birth the liveness watchdog at the FIRST successful connect (so it can never
    // probe before the first RPC), and poll the server's identity off the fresh
    // client. Both idempotent across later reconnects.
    startLiveness();
    const p = clientPromise;
    if (p !== null) {
      // Clear a stale identity so a respawned server's fresh one lands (never a
      // stale mix from the old process); re-poll off the current client. The clock
      // offset needs no separate reset — `setUp("connected")` just stamped the frame
      // `clockOffset: null`, and `pollClockNow` re-measures it off the same client.
      cachedIdentity = null;
      // `p` already resolved; `pollIdentity`/`pollClockNow` own their own probe-failure
      // catches, so this catch only absorbs a `p` rejection from a torn-down-mid-
      // microtask link.
      p.then((client) => {
        pollIdentity(client);
        pollClockNow(client);
      }).catch(() => {});
    }
  };

  const session: Session<Client, Prov> = {
    pin() {
      // A pin inside the grace window reclaims the SAME link: the release timer is
      // disarmed and nothing was torn down, so the subscription that re-keyed is
      // answered from the connection that was already open.
      clearReleaseTimer();
      refCount += 1;
      return ensureSpawned();
    },
    release() {
      if (refCount === 0) return;
      refCount -= 1;
      if (refCount > 0) return;
      clearReleaseTimer();
      releaseTimer = armInternalTimer(RELEASE_GRACE_MS, letTheLinkGo);
    },
    currentClient() {
      return destroyed ? null : clientPromise;
    },
    currentDispatch() {
      return destroyed ? undefined : (current?.dispatch ?? undefined);
    },
    currentState() {
      // The freshest cell truth — the same value `onState` publishes, read
      // synchronously (`onState`'s DELTA delivery is microtask-deferred, so a deferred
      // reader gets the CURRENT frame, never the one that woke it).
      return stateCell.current();
    },
    refusal() {
      return standingRefusal;
    },
    isDestroyed() {
      return destroyed;
    },
    onState(cb) {
      return stateCell.consume({
        onEvent: cb,
        onError: () => {
          /* the cell never errors — onError is required by Channel<T> shape */
        },
      });
    },
    markConnected() {
      // Consumer-facing: the connector's client has no synchronous "open", so the
      // consumer signals the first successful roundtrip here. GUARDED to `connecting`
      // — a later/duplicate call once already `connected` is a deliberate no-op. The
      // adopt path does NOT come through here (it calls `enterConnected` directly).
      if (stateCell.current().phase !== "connecting") return;
      enterConnected();
    },
    destroy() {
      destroyed = true;
      clearTimer();
      clearReleaseTimer();
      clearClockProbeTimer();
      cancelInFlightClockProbe();
      clearPreConnected();
      // Abort any in-flight dial so its provisioning children are group-killed on
      // teardown (no leaked ssh/nix child outliving the session).
      dialAbort?.abort();
      stopLiveness();
      closeConnection(current);
      current = null;
      episode = null;
      clientPromise = null;
      cachedIdentity = null;
      // Re-publish (no field change) purely to wake `onState` listeners so a cursor
      // blocked on the next client observes `isDestroyed()` and unblocks (the F7 bug).
      stateCell.set({ ...stateCell.current() });
    },
    reconnect() {
      if (destroyed || refCount === 0) return;
      if (clientPromise !== null || pendingTimer !== null) return;
      // The user's explicit re-arm DELIBERATELY refills the whole ledger (H2: this is
      // the stronger verb — `nudge()` is the one that records nothing and refills
      // nothing).
      failures.success();
      startEpisode(); // user verb ⇒ fresh campaign (#1908 R7)
      launchAttempt();
    },
    recheck() {
      if (destroyed || refCount === 0) return;
      // A user verb (or the pre-connected backstop) ⇒ ALWAYS a fresh campaign — fresh
      // clock AND fresh connector budgets (#1908 R7/C5) — stamped before any dial.
      startEpisode();
      // DELIBERATE refill of the whole ledger — every class's run and the attempt
      // count (H2: `recheck()` is the stronger verb; `nudge()` refills nothing).
      failures.success();
      if (current !== null) {
        // A live (connecting/connected) link whose socket may be stale after a
        // sleep. Clear the connect-watchdog and cycle it; `cyclingForRecheck` tells
        // the closed handler to schedule a `"network"` retry (a wake cycle is
        // recovery, never a budget-consuming fault — even mid-`connecting`) and to
        // skip a second campaign stamp (we already stamped above).
        clearTimer();
        cyclingForRecheck = true;
        closeConnection(current);
        return;
      }
      if (pendingTimer !== null) {
        // In backoff: cancel the wait, drop the stale (rejected) client handle, and
        // dial now.
        clearTimer();
        clientPromise = null;
        launchAttempt();
        return;
      }
      // No live link, no backoff timer: a dial is IN FLIGHT
      // (`probing`/`provisioning`, `clientPromise` pending) OR the session is idle/`failed`
      // (`clientPromise` null). Either way ABORT any in-flight dial — group-killing its
      // provisioning children (#1908 R6b) — and dial fresh NOW with no backoff (C4). The
      // aborted dial's late rejection is made inert by `attempt`'s C2 epoch guard, so it
      // cannot `setDown` or arm a backoff over the fresh dial. This is the abort-path
      // analog of `cyclingForRecheck` — a recheck during an in-flight dial no longer
      // silently no-ops (the documented bug this fixes).
      dialAbort?.abort();
      clientPromise = null;
      launchAttempt();
    },
    nudge() {
      if (destroyed || refCount === 0) return;
      // The ONE actionable arm: a reconnect backoff is armed and waiting. That is
      // exactly `pendingTimer !== null` WHILE `disconnected` — `pendingTimer` is a
      // shared slot (backoff in `disconnected`, connect watchdog in `connecting`),
      // so the phase is what tells the two apart. Every other state falls through
      // to the no-op the docblock argues for: a live/connecting link, an in-flight
      // dial (no timer armed — this no-op IS the wake-storm coalescing), a
      // standing admit refuse (down but deliberately not scheduled), and terminal
      // `failed`.
      if (pendingTimer === null) return;
      if (stateCell.current().phase !== "disconnected") return;
      // Narrate BEFORE the dial so the journal reads nudge → probing, and say the
      // budget did not move — the whole point of not spelling this `recheck()`.
      // `failures.attempts()` is the DISPLAY/pacing tier: the attempt this backoff
      // was already waiting to make. Firing it early does not renumber it, and a
      // nudge records nothing, so the promise "give-up budget unchanged" is literally
      // true — no class's run moves here.
      localProgress(
        `nudged — firing the scheduled retry now instead of waiting out the backoff ` +
          `(attempt ${failures.attempts()}, give-up budget unchanged)`,
      );
      // The `recheck()` backoff arm MINUS its campaign stamp and its budget reset:
      // cancel the wait, drop the stale (rejected) client handle, dial now.
      clearTimer();
      clientPromise = null;
      launchAttempt();
    },
    identity(): SurfaceIdentity {
      // TOTAL — never null. No live poll (destroyed, or between dials) is the
      // `disconnected` arm; a polled value is `anonymous`/`identified` verbatim.
      return destroyed || cachedIdentity === null
        ? { kind: "disconnected" }
        : cachedIdentity;
    },
    provisions,
  };

  return session;
}

/** The default `isAlive` probe for a plain surface client — the reserved
 *  `system.live` round-trip. A connector that yields a raw surface client uses this;
 *  a transport with its own liveness (an endpoint) supplies its own. */
export function surfaceLiveProbe(client: unknown): () => Promise<void> {
  return () => runProbe(probeSurfaceLive(client)).then(() => undefined);
}

/**
 * `connectSurfaceMap` — the CLIENT half. A typed map client whose `entries` is
 * the ONE membership authority (a bound `Collection<Key, EntryStatus>`), whose
 * `entry(key)` is a PURE lens (partial application of the key — no owner, no I/O,
 * total), and whose `useEntry(accessor)` is the Solid reactive lens that owns
 * swap disposal (a key change disposes the old key's subscriptions and rebuilds
 * on the flush that key change schedules).
 *
 * The per-key subtree is the runtime-keyed analogue of the compile-time sibling
 * client: a per-key `SurfaceClient<ES>` built over a {@link keyInjectingDispatch} —
 * a `SurfaceDispatch` wrapper that folds `{ mapKey }` into every call's payload and
 * re-tags it onto the map's own prefix, so the base client (typed against `ES`, with
 * no `mapKey` in the consumer API) makes wire calls the server reads as
 * `{ mapKey, input }`. The base client's ref-counted dedup gives per-key
 * within-entry dedup for free (each per-key client has its own cache).
 *
 * The oRPC-era `keyInjectingLink` was a Proxy-of-Proxy over a nested client tree —
 * the deepest structural dependency on oRPC's client shape in the codebase. Under the
 * flat, string-tagged wire (W2 / PLAN D2) it collapses to a two-line wrapper over the
 * erased `{ unary, stream }` seam: there is no tree to walk, so there is no proxy to
 * write.
 */

import type { Surface, SurfaceSpec, WireSchemaAny } from "@kolu/surface/define";
import { defineSurface } from "@kolu/surface/define";
import { isDirectDispatch, type SurfaceDispatch } from "@kolu/surface/link";
import {
  buildSurfaceClient,
  createKeyedRoot,
  isLiveSignalHandle,
  joinChunks,
  type ReadOnlyBoundCollection,
  resolveTransport,
  type Subscription,
  type SurfaceClient,
} from "@kolu/surface/solid";
import { Schema } from "effect";
import {
  type Accessor,
  createEffect,
  createRoot,
  getOwner,
  runWithOwner,
  untrack,
} from "solid-js";
import { match } from "ts-pattern";
import type {
  EntryState,
  EntryStatus,
  KeyCodec,
  MembershipId,
  ObservedEntryStatus,
  SurfaceMap,
  SurfaceMapSiblings,
  UnobservableEntry,
} from "./define";
import { mapRetag, mapSiblingRetag, PENDING_MEMBERSHIP_ID } from "./define";
import { fold } from "./envelope";

// ── Entry & client shapes ───────────────────────────────────────────────

/** The map's total displayed-entry state — a total existence-as-a-value fold over `entries`
 *  (the {@link ObservedEntryStatus} when a member + the explicit `not-a-member` value `state()`
 *  returns when not). DEFINED in `./define` (the solid-free contract module) so a node consumer
 *  that re-exports it type-only via `index.ts` never pulls the Solid client; re-exported here so
 *  `@kolu/surface-map/client` importers keep resolving it. {@link ObservedEntryStatus} and
 *  {@link UnobservableEntry} ride along for the same reason. */
export type { EntryState, ObservedEntryStatus, UnobservableEntry };

/** One nested SIBLING's face on an entry — the same bound subtrees {@link Entry}
 *  exposes for the entry surface itself, generated from the SIBLING's own spec. It
 *  carries no `state`/`clock`: those are the ENTRY's (one membership authority per
 *  key), and a sibling served under that entry has no second membership of its own. */
export type EntrySibling<S extends SurfaceSpec> = Pick<
  SurfaceClient<S>,
  "cells" | "collections" | "streams" | "events" | "procedures" | "rpc"
>;

/** The named sibling faces an entry carries, typed from the map's `siblings`
 *  declaration — `entry(key).odu.streams.checkout.use(…)` is typed from odu's OWN spec,
 *  never `any`. Empty for a map that declares none, so an entry face with no siblings
 *  gains not one property. */
export type EntrySiblings<Sibs extends SurfaceMapSiblings> = {
  readonly [K in keyof Sibs]: Sibs[K] extends Surface<infer S>
    ? EntrySibling<S>
    : never;
};

/** The ENTRY surface's own half of an entry lens — its typed subtree plus a total
 *  existence-as-a-value fold over `entries`. Reuses the base `SurfaceClient<ES>`'s
 *  bound subtrees verbatim (`.cells`/`.collections`/`.streams`/`.events`/
 *  `.procedures`). The full lens a consumer holds is {@link Entry}, which adds the
 *  declared siblings. */
export interface EntryFace<
  ES extends SurfaceSpec,
  Failure = unknown,
  Conn = unknown,
> extends Pick<
    SurfaceClient<ES>,
    "cells" | "collections" | "streams" | "events"
  > {
  /** The entry surface's declared PROCEDURES, bound and typed from the entry spec
   *  — `entry(k).procedures.<ns>.<verb>(input)`. The per-key link folds `{ mapKey }`
   *  into every call, so the consumer never passes the key. A NARROW mapped type over
   *  the entry's `spec.procedures`, so it types WITHOUT the TS2590 "union too complex"
   *  the full `rpc` contract-client union trips under a generic `ES` — which is exactly
   *  why the declared procedures moved off the raw `.rpc` onto this typed face (no
   *  consumer casts a procedure client any more). */
  readonly procedures: SurfaceClient<ES>["procedures"];
  /** The raw nested member FACE (`rpc.surface.<ns>.<verb>`) — the addressing-layer
   *  escape hatch for a member the bound shapes can't model, NOT the declared
   *  procedures (those ride `procedures` above). Typed as the base `SurfaceClient`'s
   *  `rpc` (`SurfaceFace`, structural by D2), so a consumer that must reach a raw
   *  member narrows it itself.
   *
   *  NOTE the map does NOT fold the three reserved framework members
   *  (`system.live` / `system.identity` / `system.clockNow`) — they are not entry-spec
   *  members, so `defineSurfaceMap` mints no folded tag for them and the served map
   *  binds no handler. Reaching one through this face fails at the map hop, exactly as
   *  it did over the oRPC contract. Per-entry liveness rides the `entries` membership
   *  authority instead. */
  readonly rpc: SurfaceClient<ES>["rpc"];
  /** The clock-translation lens — reproject a far-end (remote-host) timestamp into THIS
   *  process's local clock using the entry's measured `clockOffset`. The ONE generic
   *  translation the map exposes; WHICH fields are host-stamped is the consumer's domain
   *  knowledge (it routes its known host-stamped reads through this). */
  readonly clock: EntryClock;
  /** The {@link ObservedEntryStatus} when a member, an explicit `not-a-member` value when not
   *  — a client fold over `entries`, total and never nullable. Read it inside a
   *  reactive scope (it subscribes to the membership collection). Carries the fine
   *  `connection` payload (SR9) so a consumer derives the word from the SAME entry the
   *  dot reads — no second subscription. */
  state(): EntryState<Failure, Conn>;
}

/** An entry lens: the entry surface's own face, plus ONE named face per nested sibling
 *  the map declares. A sibling is a NAMED PROPERTY rather than more members on the
 *  entry surface because it is a second daemon's contract — its own clock, its own
 *  version, its own release cadence — and folding it into the entry spec would make
 *  that contract part of the entry's. `defineSurfaceMap` refuses a sibling key that
 *  collides with an {@link EntryFace} member ({@link ENTRY_FACE_MEMBERS}), so a sibling
 *  can never shadow the entry's own subtree. */
export type Entry<
  ES extends SurfaceSpec,
  Failure = unknown,
  Conn = unknown,
  Sibs extends SurfaceMapSiblings = Record<never, never>,
> = EntryFace<ES, Failure, Conn> & EntrySiblings<Sibs>;

/** The entry's clock translation (see {@link Entry.clock}). */
export interface EntryClock {
  /** A remote-host epoch-ms → this process's LOCAL-clock epoch-ms, via the entry's
   *  offset-at-hello `clockOffset`. Returns `null` when the entry has no offset yet
   *  (`warming` / `failed` / `unobservable` / `not-a-member`, OR `connected` with a not-yet-measured
   *  `clockOffset: null` — readiness is link-liveness, so an entry is connected before
   *  the probe lands) — the caller MUST handle it (render a pending "—"), NEVER falling
   *  back to the raw remote value (that is the silent foreign-clock identity this lens
   *  exists to prevent). Read inside a reactive scope: it folds the membership
   *  collection, so it re-answers as the entry's offset lands. */
  toLocal(remoteMs: number): number | null;
}

/** The liveness floor `foldState` applies to a per-key status, extracted PURE so the
 *  decision is unit-pinnable without a half-openable transport (a `directLink` is
 *  constant-live and a `LiveSignalHandle` is un-forgeable, so the dead-link branch is
 *  otherwise unreachable from a test). This is the ONE floor and the ONE liveness
 *  decision — both the coarse dot (`kind`) AND the fine word (`connection`) are floored
 *  HERE, so every consumer (kolu + drishti) inherits them by construction, matching the
 *  server's one-authority guarantee.
 *
 *  A server-published claim is only as trustworthy as OUR link to the publisher: with that
 *  link dead (`live === false`) we can no longer hear a demotion, so a stale `connected` must
 *  NOT keep presenting as connected (#1568: no status renders green over a dead transport).
 *  And the domain-opaque `connection` word is just as stale (a frozen in-progress word keeps
 *  narrating work that is no longer live). Both live arms therefore leave the published union
 *  entirely for {@link UnobservableEntry} — an arm that carries neither `clockOffset` nor
 *  `connection`, so "no green, no frozen word" is a property of its SHAPE rather than of two
 *  fields this function remembers to clear. Membership identity rides through untouched (the
 *  floor is about liveness, not identity), so it is still the SAME membership, keyed the same
 *  way (PR3). `not-a-member` carries neither word nor identity and passes through as-is, and a
 *  live link is a no-op. Making `live` a REQUIRED argument is the point: `foldState` cannot
 *  forget to floor.
 *
 *  WHAT THE DEMOTION USED TO COST, and no longer does. The floor originally demoted a
 *  `connected` entry to `warming`, which made "the publisher says it is coming up" and "we
 *  cannot see the publisher" the SAME value — fine for a consumer that merely spins, a false
 *  claim for one that TIMES the entry. kolu#2129 is the recorded failure: a backgrounded tab's
 *  dropped socket demoted a healthy local host to `warming`, and a 30s boot deadline certified
 *  a twelve-hour-old daemon dead. The fix is structural, not a warning: the floored value now
 *  has its OWN arm, so every `.exhaustive()` in kolu and drishti must state a policy for it,
 *  and `{@link isSettling}` gives the spin-only consumer its one call back. There is no
 *  documented obligation left to forget — hence none stated here.
 *
 *  The `failed` arm has NOTHING for the floor to do, and structurally so: the arm carries
 *  no `connection` at all, so its record is not a liveness payload — see
 *  {@link FailureEvidence}. Note this is NOT a claim that a failed entry is terminal: a
 *  standing refuse also publishes `failed`, and its session HOLDS degraded rather than
 *  redialing (`session.ts` — "a persistent skew holds degraded, it doesn't spin"), so the
 *  record is superseded by a later link death or an operator recheck, never by a retry loop
 *  grinding underneath it. The guarantee is that its two halves move TOGETHER. Nor is it an
 *  exception to the rule above: `failed` is a POST-MORTEM, and a post-mortem does not go stale
 *  the way a live claim does — which is why `published` on the new arm has no `failed`
 *  inhabitant. */
export function floorOnLiveness<Failure = unknown, Conn = unknown>(
  status: EntryState<Failure, Conn>,
  live: boolean,
): EntryState<Failure, Conn> {
  // A live link is a no-op — the server's word stands. `not-a-member` carries no
  // `connection`/`membershipId`, so there is nothing to floor.
  if (live || status.kind === "not-a-member") return status;
  // Every remaining arm states its own floor policy, spelled EXPLICITLY rather than as a
  // catch-all. `.exhaustive()` is the compile-time version of the repo's `never` fence: a
  // new `EntryStatus` arm that lands here without a `.with(...)` for it is a TYPE ERROR at
  // this call site, not a silent mis-floor discovered only when the new arm is actually
  // hit in production — the same failure mode the republish gate was rewritten to remove.
  return (
    match(status)
      // The two LIVE arms leave the published union for the one blind arm, each RECORDING what
      // it was — the demotion is now lossless, so a consumer that wants the last-known shape
      // reads `published` instead of inferring it (or, worse, mistaking `warming` for a real
      // campaign). Rebuilding rather than spreading also keeps `connection` an ABSENT key
      // rather than a present-`undefined` (#17), which is what the published schema's
      // `Schema.optionalKey` accepts — and this arm has no such field at all, so a floored
      // value can no longer reach an encode by any route.
      .with(
        { kind: "connected" },
        (s): EntryState<Failure, Conn> => ({
          kind: "unobservable",
          membershipId: s.membershipId,
          published: "connected",
        }),
      )
      .with(
        { kind: "warming" },
        (s): EntryState<Failure, Conn> => ({
          kind: "unobservable",
          membershipId: s.membershipId,
          published: "warming",
        }),
      )
      // `failed` has no `connection` field to drop — its record is already floor-proof by
      // construction, so it passes through whole rather than being rebuilt.
      .with({ kind: "failed" }, (s) => s)
      // Already blind — flooring an unobservable value is idempotent. It cannot arise from the
      // real fold (`foldState` floors the RAW published status exactly once), but the signature
      // is `EntryState → EntryState`, so the arm is stated rather than left to a catch-all.
      .with({ kind: "unobservable" }, (s) => s)
      .exhaustive()
  );
}

/** Floor a per-key `Subscription<EntryStatus>` on liveness with the SAME
 *  {@link floorOnLiveness} that floors `entry(key).state()` — applied here to the
 *  `entries` PROJECTION (the public membership collection), which otherwise re-exposes
 *  the server's RAW `connected` untouched (the #1568 green-over-dead lie, relocated
 *  from the per-entry lens to the membership collection a consumer actually reads,
 *  e.g. the host selector strip). `sub()` is `undefined` before the first frame lands
 *  — passed through as-is (there is no status yet to floor, and `byKey`'s contract is
 *  "undefined while pending", never a synthesized value).
 *
 *  The WIDENING here is the point, not an inconvenience: what comes IN is the published
 *  `EntryStatus`, what goes OUT is {@link ObservedEntryStatus} — the publisher's word as
 *  floored by our ability to hear it. A consumer of the membership collection therefore
 *  cannot read a floored value as if it were a published one, which is the same guarantee
 *  `state()` gives. `floorOnLiveness` never introduces `not-a-member` (it only ever demotes
 *  a value it is handed), so the cast back is sound. `pending`/`error`/`complete` pass
 *  through untouched — only the VALUE the subscription reports is floored. */
function floorEntrySubscription<Failure = unknown, Conn = unknown>(
  sub: Subscription<EntryStatus<Failure, Conn>>,
  live: Accessor<boolean>,
): Subscription<ObservedEntryStatus<Failure, Conn>> {
  return Object.assign(
    () => {
      const v = sub();
      return v === undefined
        ? undefined
        : (floorOnLiveness(v, live()) as ObservedEntryStatus<Failure, Conn>);
    },
    { pending: sub.pending, error: sub.error, complete: sub.complete },
  ) as Subscription<ObservedEntryStatus<Failure, Conn>>;
}

/** Build an {@link EntryClock} over a `state()` reader. `measureClockOffset` stamps
 *  `clockOffset = remoteEpoch − localEpoch` (same instant), so a remote-clock timestamp
 *  maps to this process's local clock by subtracting it. No `connected` status ⇒ no
 *  measured offset ⇒ `null` (never a silent identity). A `connected` status whose
 *  `clockOffset` is `null` (not-yet-measured — readiness is link-liveness, so the
 *  entry is connected before the probe lands) ALSO yields `null`: no reprojection yet,
 *  the reader renders "—". Failure-agnostic: it only ever reads `.kind`, never
 *  `.failure`, so it takes no `Failure` type param of its own. */
function makeEntryClock(getState: () => EntryState): EntryClock {
  return {
    toLocal(remoteMs: number): number | null {
      const s = getState();
      if (s.kind !== "connected" || s.clockOffset === null) return null;
      return remoteMs - s.clockOffset;
    },
  };
}

export interface SurfaceMapClient<
  KS extends WireSchemaAny,
  ES extends SurfaceSpec,
  Failure = unknown,
  Conn = unknown,
  Sibs extends SurfaceMapSiblings = Record<never, never>,
> {
  /** The ONE membership authority, consumed as a normal bound collection. Its value is
   *  {@link ObservedEntryStatus}, NOT the published `EntryStatus`: every value it hands out
   *  has already been through {@link floorOnLiveness}, so a member we cannot currently see
   *  reads as `unobservable` rather than as a stale published claim. */
  readonly entries: ReadOnlyBoundCollection<
    KS["Type"],
    ObservedEntryStatus<Failure, Conn>
  >;
  /** The app-transport liveness leg (resolved from the link once). A per-key chip
   *  must FLOOR its status claim on this — a stale `connected` over a silently
   *  half-open link is the #1568 lie. Constant-`true` for an in-process `directLink`;
   *  a websocket's watchdog otherwise. The per-key clients already fold it into their
   *  own `health().live`; this exposes it for the membership-strip UI. */
  readonly live: Accessor<boolean>;
  /** The map's key codec — the ONE key-identity authority. `scopedByEntry` (and
   *  any consumer keying its own per-entry structure off membership) folds a key
   *  to its canonical wire string through this rather than trusting `===`
   *  reference identity, which the client cannot guarantee across independent
   *  decodes of the same logical key (the map client's own cache vs. the caller's). */
  readonly codec: KeyCodec<KS["Type"]>;
  /** PURE lens — partial application of the key. No owner, no I/O, safe
   *  anywhere. Total. Carries the map's declared siblings as named faces
   *  (`entry(key).odu.…`), each typed from that sibling's own spec. */
  entry(key: KS["Type"]): Entry<ES, Failure, Conn, Sibs>;
  /** Solid reactive lens — owns swap disposal (a keyed root disposes the old
   *  key's subscriptions on switch and rebuilds on the flush the key change
   *  schedules). THROWS outside a reactive owner. Sibling faces re-key with the
   *  entry's own. */
  useEntry(key: Accessor<KS["Type"]>): Entry<ES, Failure, Conn, Sibs>;
  dispose(): void;
}

// ── The key-injecting dispatch ──────────────────────────────────────────

// The map's tag rewrites (`mapRetag` / `mapSiblingRetag`) live in the solid-free
// `./define`, beside the fold walk that MINTS the tags they rewrite onto — one
// authority, read by the contract, the server and this client.

/** A tag rewrite: a standalone surface tag onto the one the map advertises for it. */
type Retag = (tag: string) => string;

/** Wrap a dispatch so every call carries the uniform fold envelope
 *  `{ mapKey, input }` and lands on the map's own tag — the map server reads `mapKey`
 *  and forwards `input` verbatim. Uniform across object, primitive, and void inputs
 *  (a void-input member carries NO `input` field — just `{ mapKey }`), and an entry
 *  input carrying its own `mapKey` field can't collide with the folded key (it rides
 *  `input`, nested). `mapKey` is ALWAYS the canonical wire string here — the caller
 *  (`clientFor`) already ran the key through `map.codec.encode`.
 *
 *  The payload side is the DECODED one on both legs (`@kolu/surface/link`'s contract):
 *  the entry face hands this wrapper the member's decoded input, and the folded
 *  envelope schema's decoded type is `{ mapKey: string, input: <decoded member input> }`
 *  — so the fold is a plain value wrap, with no second encode/decode to keep in step. */
function keyInjectingDispatch(
  dispatch: SurfaceDispatch,
  mapKey: string,
  retag: (tag: string) => string,
): SurfaceDispatch {
  return {
    unary: (tag, payload) => dispatch.unary(retag(tag), fold(mapKey, payload)),
    stream: (tag, payload) =>
      dispatch.stream(retag(tag), fold(mapKey, payload)),
  };
}

/** Re-tag a dispatch WITHOUT folding a key — what the unfolded `entries` membership
 *  collection rides (its key IS the map key, so there is nothing to fold). */
function retaggedDispatch(
  dispatch: SurfaceDispatch,
  retag: (tag: string) => string,
): SurfaceDispatch {
  return {
    unary: (tag, payload) => dispatch.unary(retag(tag), payload),
    stream: (tag, payload) => dispatch.stream(retag(tag), payload),
  };
}

/** Delegate a reactive result that IS a canonical {@link Subscription} — callable
 *  (the primary read path) AND carrying `.pending`/`.error`/`.complete` accessor
 *  properties. Typed AS `Subscription<T>` (not re-spelled by ad-hoc `pending`/`error`
 *  string literals guessed independently), so a future field the upstream type gains is a
 *  compile error HERE too, not a silent drop. Shared by `reactiveDelegate`'s `.sub`
 *  case (a cell/collection's nested Subscription) and a stream's WHOLE `.use()`
 *  result (`makeReactiveEntry`'s `prim === "streams"` branch below) — the two
 *  places a `useEntry` consumer can hit a re-keyed Subscription.
 *
 *  `complete` is OPTIONAL on `Subscription<T>` (a hand-assembled non-factory
 *  Subscription can legitimately omit it), so forwarding it can't be a bare
 *  `current().complete()` — that would throw the instant a re-key lands on one
 *  that omits it. `?.() ?? false` is not a fallback for a MISSING fact (every
 *  Subscription this delegate actually re-keys — cells/collections/streams built
 *  through `@kolu/surface/solid` — populates it), it is the SHAPE `Accessor<boolean>`
 *  demands: the property, once present, must always resolve to a real boolean. */
function delegateSubscription<T>(
  current: Accessor<Subscription<T>>,
): Subscription<T> {
  return Object.assign(() => current()(), {
    pending: () => current().pending(),
    error: () => current().error(),
    complete: () => current().complete?.() ?? false,
    // NO `updated` here — deliberately left absent (it is OPTIONAL on
    // `Subscription<T>`, so the type is still satisfied). `updated` carries a hard
    // law (a differing frame fires exactly once with the true `prev`); a delegated
    // re-keyed sub CANNOT honor it — across a re-key the registration ends on the
    // old sub and the fresh sub's first frame is a value, not a change, so a
    // genuine host-switch value change would be silently dropped. A present-but-
    // law-violating `updated` is worse than its absence: absence steers any
    // consumer that needs honest change pairs onto the `entry(key)` path (what
    // `watchByEntry` does), which hands back the base sub untouched. If
    // "changes of the currently-viewed entry" is ever genuinely wanted, give it a
    // distinct documented name rather than overloading the law-bearing `updated`.
  }) as Subscription<T>;
}

/** A reactive object whose every member delegates through `current()` — so a
 *  bound-primitive `.use()` result (all accessors/methods) re-reads the current
 *  key's result after a swap. */
function reactiveDelegate<R extends object>(current: Accessor<R>): R {
  return new Proxy(
    {},
    {
      get(_t, prop: string | symbol) {
        // `.sub` is itself a `Subscription` — an accessor that ALSO carries `.pending`
        // /`.error` accessor PROPERTIES (createSubscription). The blanket method-wrapper
        // below would model it as a bare callable and DROP those nested accessors, so
        // `entry.cells.X.use().sub.pending()` would throw. Delegate `.sub` AS a
        // Subscription (callable + `.pending`/`.error`) so its full shape survives the
        // re-key, matching the `Entry` type the outer cast promises.
        if (prop === "sub") {
          return delegateSubscription(
            () => (current() as unknown as { sub: Subscription<unknown> }).sub,
          );
        }
        return (...args: unknown[]) => {
          // biome-ignore lint/suspicious/noExplicitAny: delegating to the current result's accessor/method
          const target = current() as any;
          return target[prop](...args);
        };
      },
    },
  ) as R;
}

/** One bound member as a reactive walk sees it: its `use` hook plus its imperative
 *  verbs. Member and verb names are SPEC data (runtime strings), so the walk is dynamic
 *  by construction — spelled as callables rather than `any`, so the proxy's own reads
 *  stay checked and a name the spec never declared is a stated crash instead of a
 *  `undefined is not a function`. */
interface BoundMember {
  use(...args: unknown[]): unknown;
  readonly [verb: string]: (...args: unknown[]) => unknown;
}

/** A bound FACE as a reactive walk sees it — one surface's subtrees, whether the entry
 *  surface's own or a nested sibling's. */
interface WalkedFace {
  readonly cells: Record<string, BoundMember>;
  readonly collections: Record<string, BoundMember>;
  readonly streams: Record<string, BoundMember>;
  readonly events: Record<string, BoundMember>;
  readonly procedures: unknown;
  readonly rpc: unknown;
}

/** The reactive form of ONE surface's bound subtrees: each bound-primitive `.use()`
 *  runs inside a keyed root over `reKeyIdentity` — the `{enc, membershipId}` identity —
 *  so its subscriptions re-key on an active-key SWITCH *and* on a same-key re-add /
 *  authority restart (a new membershipId), the two paths PR3 makes rebuild by
 *  construction. Imperative collection members (`upsert`/`delete`) and procedures
 *  delegate to the current key (one-shot — no membership-fresh client needed).
 *
 *  `face` selects WHICH face of the pure entry lens is walked — the entry surface's own
 *  or one nested sibling's — so a sibling's members re-key by exactly the entry's rule
 *  rather than through a second copy of this machinery. */
function reactiveFace<
  ES extends SurfaceSpec,
  K,
  Failure,
  Conn,
  Sibs extends SurfaceMapSiblings,
>(
  entryFor: (key: K) => Entry<ES, Failure, Conn, Sibs>,
  keyAccessor: Accessor<K>,
  reKeyIdentity: (key: K) => string,
  face: (entry: Entry<ES, Failure, Conn, Sibs>) => WalkedFace,
): Record<string, unknown> {
  const primProxy = (prim: "cells" | "collections" | "streams" | "events") =>
    new Proxy(
      {},
      {
        get(_t, member: string) {
          return new Proxy(
            {},
            {
              get(_t2, verb: string) {
                // `use` is the reactive-hook verb for these descriptor primitives
                // (cells/collections/streams/events) — it is ALWAYS the subscription
                // hook here. Imperative procedures do NOT ride this proxy (they route
                // through `faceDelegate`), so a procedure legally named `use` can never
                // reach this branch and be mis-wrapped in a keyed root.
                if (verb === "use") {
                  return (...args: unknown[]) => {
                    const current = createKeyedRoot(
                      // The keyed root re-keys on the {enc, membershipId} identity: an
                      // active-key switch changes `enc`, a re-add/restart changes the id —
                      // either disposes the old sub and opens a fresh one (over the fresh
                      // per-key client `entryFor` selects for the current id).
                      () => reKeyIdentity(keyAccessor()),
                      () => {
                        const key = untrack(keyAccessor);
                        const node = face(entryFor(key))[prim][member];
                        if (node === undefined) {
                          throw new Error(
                            `surface-map: no bound "${prim}.${member}" on this face — the walk asked for a member the spec never declared.`,
                          );
                        }
                        return node.use(...args) as object;
                      },
                    );
                    // Events' `.use()` returns void — keep the keyed root live
                    // (and re-keying) even when the caller never reads a result.
                    if (prim === "events") {
                      createEffect(
                        () => current(),
                        () => {},
                      );
                      return undefined;
                    }
                    // `BoundStream.use()`'s WHOLE result IS a `Subscription<T>` (unlike
                    // cells/collections, whose `.use()` result is a plain object with a
                    // NESTED `.sub` Subscription) — `reactiveDelegate`'s blanket wrapper
                    // only handles property reads, never making the delegate itself
                    // callable, so `entry.streams.<s>.use()()` would throw. Delegate the
                    // top-level result the same way `.sub` is delegated above.
                    if (prim === "streams") {
                      return delegateSubscription(
                        current as unknown as Accessor<Subscription<unknown>>,
                      );
                    }
                    return reactiveDelegate(current);
                  };
                }
                // Imperative, lifecycle-free members: a collection's
                // `upsert`/`delete`, and the raw un-enrolled stream/keys refs
                // (`streams.<k>.unenrolled`, `collections.<k>.unenrolledKeys`).
                //
                // The key is resolved with `untrack`, for the same reason
                // `faceDelegate` resolves it that way: a call here is a
                // point-in-time act that goes to the key active WHEN IT IS
                // MADE, and never a dependency of whoever made it. Two things
                // rest on that. A call made from a memo or an effect's compute
                // must not subscribe that computation to the active key — the
                // key change already re-keys this walk's `.use()` subscriptions
                // through the keyed root, and a second, accidental dependency
                // would re-run the caller as well. And a raw ref handed to
                // `unenrolledStreamCall` is re-read inside its `Stream.suspend`
                // on every subscribe and every retry, which runs under the
                // effect-ts fiber of whichever effect callback opened it: a
                // bare read there is a strict-read window, and the sample must
                // not enrol the stream's key accessor as a dependency of it
                // either.
                return (...args: unknown[]) => {
                  const fn = untrack(
                    () => face(entryFor(keyAccessor()))[prim][member]?.[verb],
                  );
                  if (fn === undefined) {
                    throw new Error(
                      `surface-map: no bound "${prim}.${member}.${verb}" on this face — the walk asked for a verb the spec never declared.`,
                    );
                  }
                  return fn(...args);
                };
              },
            },
          );
        },
      },
    );
  return {
    cells: primProxy("cells"),
    collections: primProxy("collections"),
    streams: primProxy("streams"),
    events: primProxy("events"),
    // Procedures and the raw `.rpc` are BOTH current-key imperative point-calls
    // (`procedures.<ns>.<verb>(input)` / `rpc.surface.<ns>.<verb>(input)`) — the same
    // arbitrary-depth path-walk that reads the active key per call. They route through
    // the SAME `faceDelegate`, differing only in WHICH face they walk, so a procedure's
    // second-level verb (including one named `use`) is a plain call, never an
    // interception — the mis-route the old shared proxy had to guard is unspellable.
    procedures: faceDelegate(entryFor, keyAccessor, (e) => face(e).procedures),
    rpc: faceDelegate(entryFor, keyAccessor, (e) => face(e).rpc),
  };
}

/** Build the reactive `Entry` `useEntry` returns: the entry surface's own reactive
 *  face, one reactive face per DECLARED sibling, and the two map-only lenses
 *  (`clock`/`state`, which belong to the entry's membership and have no sibling twin).
 *  The sibling names come from the map declaration, and `defineSurfaceMap` has already
 *  refused any that collides with an entry face member — so spreading them alongside is
 *  total, with nothing to shadow. */
function makeReactiveEntry<
  ES extends SurfaceSpec,
  K,
  Failure,
  Conn,
  Sibs extends SurfaceMapSiblings,
>(
  entryFor: (key: K) => Entry<ES, Failure, Conn, Sibs>,
  keyAccessor: Accessor<K>,
  reKeyIdentity: (key: K) => string,
  siblingKeys: readonly string[],
): Entry<ES, Failure, Conn, Sibs> {
  const siblings: Record<string, unknown> = {};
  for (const sibling of siblingKeys) {
    siblings[sibling] = reactiveFace(
      entryFor,
      keyAccessor,
      reKeyIdentity,
      // The pure lens carries a face at every DECLARED sibling name by construction
      // (`entry()` builds one per `map.siblings` key), which an index read cannot
      // prove — hence the assertion rather than a branch on a case that cannot occur.
      (e) =>
        (e as unknown as Record<string, WalkedFace>)[sibling] as WalkedFace,
    );
  }
  // Cast the whole proxy-backed object at once (`as unknown as Entry<ES>`): the fields
  // are structurally satisfied by the proxies at runtime, and casting the object avoids
  // expanding `Entry<ES>["rpc"]`'s full contract-client union (a TS2590 "union too
  // complex" if cast per-field).
  return {
    ...reactiveFace(
      entryFor,
      keyAccessor,
      reKeyIdentity,
      (e) => e as unknown as WalkedFace,
    ),
    ...siblings,
    clock: makeEntryClock(() => entryFor(keyAccessor()).state()),
    state: () => entryFor(keyAccessor()).state(),
  } as unknown as Entry<ES, Failure, Conn, Sibs>;
}

/** A path-walking proxy over a chosen entry FACE (`e.procedures` or `e.rpc`) that reads
 *  the CURRENT key per call — so an imperative point-call through `useEntry` routes to
 *  the active host at call time. The `face` selector is the ONLY axis of variation
 *  between the two imperative subtrees; both are the same arbitrary-depth walk (rare for
 *  `.rpc`: procedures usually use the pure `entry()`, but this keeps the face total).
 *
 *  The key is resolved with `untrack`: a call is a point-in-time act that goes to the
 *  key active when it is made, never a dependency. A call made from a memo or an
 *  effect's compute must not subscribe that computation to the active key, and a call
 *  made from an effect callback (where reads are not tracked at all) is the same act —
 *  so the resolution reads the key once, untracked, wherever the call comes from. */
function faceDelegate<
  ES extends SurfaceSpec,
  K,
  Failure,
  Conn,
  Sibs extends SurfaceMapSiblings,
>(
  entryFor: (key: K) => Entry<ES, Failure, Conn, Sibs>,
  keyAccessor: Accessor<K>,
  face: (entry: Entry<ES, Failure, Conn, Sibs>) => unknown,
): unknown {
  const walk = (path: string[]): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) => walk([...path, prop as string]),
      apply: (_t, _this, args) => {
        // biome-ignore lint/suspicious/noExplicitAny: walk the current entry's face by the accumulated path
        let node: any = untrack(() => face(entryFor(keyAccessor())));
        for (const p of path) node = node[p];
        return node(...args);
      },
    });
  return walk([]);
}

// ── connectSurfaceMap ───────────────────────────────────────────────────

/** Options for {@link connectSurfaceMap} — the keyed-map counterpart to
 *  `ConnectSurfacesOptions.onClientError`. */
export interface ConnectSurfaceMapOptions<K> {
  /** The app's client error interpreter, with the surface-map `origin` INJECTED per
   *  key. `@kolu/surface-map` is where a `{ key: K }` origin exists (a per-key entry
   *  client's builder holds the decoded key), so THIS interpreter — unlike the
   *  origin-free base `OnClientError` — carries it (design §B/§C). A per-key entry
   *  member's declared `client.onError` policy fires with `origin = { key }`; the
   *  membership `entries` collection (no per-key origin) fires with `origin` OMITTED.
   *  So an origin-requiring policy arm is only reachable where the key exists (F8),
   *  and the base `buildSurfaceClient` stays origin-agnostic (the per-key wrapper
   *  closes the key over the origin-free interpreter it hands down).
   *
   *  Required in practice when the map's entry surface carries a non-`never` policy:
   *  `buildSurfaceClient` THROWS at construction if a declared policy has no
   *  interpreter (design §D / F5). Omit it only for a policy-free map. */
  onClientError?: (policy: unknown, err: Error, origin?: { key: K }) => void;
}

/** Connect a `SurfaceMap` over a transport, producing the typed map client. The
 *  transport is resolved ONCE (via `resolveTransport`, the ONLY liveness source — there
 *  is NO `{ live }` override seam): the resolved `live` threads into the `entries` client
 *  AND every per-key client (each built over a key-injecting wrapper of the resolved
 *  link), so a per-key chip floors its status on real transport liveness.
 *
 *  `transport` is either a BRANDED `LiveSignalHandle` (a websocket's watchdog live — for
 *  a combined socket, the map's sibling is sliced by `map.name` from the WHOLE handle), or
 *  a bare in-process `directLink` (constant-`true`). A bare half-open wire link THROWS — a
 *  raw `{ live: () => true }` over a dead transport is unspellable (#1564).
 *
 *  The transport-slice key is `map.name` (PR3): a map DECLARED with a mount name (kolu's
 *  `"padi"`, drishti's `"hosts"`) is sliced from the combined transport by that name, so
 *  the connection site passes NO stringly sibling key — the key derives from the
 *  declaration. A nameless map (the in-process harness) is served at the transport root
 *  and is not sliced. */
export function connectSurfaceMap<
  KS extends WireSchemaAny,
  ES extends SurfaceSpec,
  Failure = unknown,
  Conn = unknown,
  Sibs extends SurfaceMapSiblings = Record<never, never>,
>(
  map: SurfaceMap<KS, ES, Failure, Conn, Sibs>,
  transport: unknown,
  opts?: ConnectSurfaceMapOptions<KS["Type"]>,
): SurfaceMapClient<KS, ES, Failure, Conn, Sibs> {
  type K = KS["Type"];
  const decodeKeyValue = Schema.decodeUnknownSync(map.keySchema);

  // Resolve the transport ONCE — the guard is the ONLY way in: a branded
  // `LiveSignalHandle` yields its watchdog `live` + link; a bare half-open wire link
  // THROWS; an in-process `directLink` yields constant-`true`. For framework composition
  // over a SIBLING of a combined transport (kolu's `padi` sibling of `conn.transport`),
  // pass the whole branded handle: the sibling is sliced by `map.name` from the resolved
  // link AFTER the guard, so it inherits the PARENT's watchdog `live` by construction —
  // there is no bare slice paired with a fabricated accessor.
  // connectSurfaceMap OWNS the scoping (by `map.name`), so `transport` must be the
  // BRANDED parent handle (a `LiveSignalHandle`, whose watchdog `live` the scoped sibling
  // inherits) or an in-process `directDispatch` (sound constant-`true`). Any other
  // unbranded wire dispatch is a MISUSE: its liveness would fall to `resolveTransport`'s
  // by-exclusion constant-`true` and floor every chip GREEN over a genuinely half-openable
  // socket (#1564). Reject it loudly so THIS api cannot express that lie.
  //
  // The old "pre-sliced link" half of this hazard is now structurally gone: scoping is a
  // TAG rewrite over the resolved dispatch (`mapRetag`), never a re-wrap of the transport
  // value, so there is no re-wrapping step left that could strip the brand (#1580).
  if (!isLiveSignalHandle(transport) && !isDirectDispatch(transport)) {
    throw new Error(
      "connectSurfaceMap: pass the BRANDED parent transport handle (e.g. `conn.transport` " +
        "from connectSurfaces) — or an in-process `directDispatch`. A pre-sliced " +
        "or bare wire link cannot carry the half-open watchdog live; its by-exclusion " +
        "constant-`true` liveness would floor a green chip over a dead transport (#1564 / #1580).",
    );
  }
  const { dispatch: fullDispatch, live } = resolveTransport(transport);
  // The tag scope derives from the map DECLARATION (`map.name`), never a caller-passed
  // string (PR3). A named map is a sibling of the combined transport and its members are
  // re-tagged under that name; a nameless map is served at the root and is not scoped.
  const retag = mapRetag(map);
  const baseDispatch = retaggedDispatch(fullDispatch, retag);

  // THE CLIENT'S OWN ROOT, opened here at construction. Everything this client
  // builds — the membership client, the per-key dedup caches, the departed-
  // member prune, the membership fold below — is built under it, so each lives
  // the client's life rather than the transient `.use()`/mapArray owner that
  // first touches a key (a first-consumer owner is the leak class the cache
  // kills), and `dispose()` can end all of it at once.
  //
  // A ROOT, not the bare `getOwner()` this used to capture: a client built
  // outside any owner captured `null`, and `runWithOwner(null, …)` around a
  // LAZY build is refused inside an effect's callback
  // (`PRIMITIVE_IN_EFFECT_CALLBACK` — "parent it explicitly with
  // runWithOwner"), which is exactly where the first `entry(key)` or
  // membership question of a chip often lands. The root is created under the
  // caller's owner when there is one, so it still dies with the caller.
  const clientRoot = createRoot((disposeRoot) => {
    const owner = getOwner();
    if (!owner)
      throw new Error(
        "connectSurfaceMap: createRoot produced no owner for the client's root",
      );
    return { owner, dispose: disposeRoot };
  });
  const build = <R>(fn: () => R): R => runWithOwner(clientRoot.owner, fn) as R;

  // The membership collection's WIRE shape is ALWAYS string-keyed (`map.entriesSpec`,
  // define.ts) — `rawEntries` is that raw bound collection. The map's OWN `K` may be a
  // non-primitive (kolu's `HostKey`), so every membership/dedup/cache operation below
  // works in STRING space (via `map.codec.encode`) and only decodes to `K` at the
  // external `entries` field consumers read for `.kind`-switching (below).
  const entriesSurface: Surface<{
    collections: { entries: typeof map.entriesSpec };
  }> = defineSurface({ collections: { entries: map.entriesSpec } });
  // Hoist the RAW app interpreter. Forward it (or `undefined`) to every
  // `buildSurfaceClient` below — NEVER an always-defined `(policy, err) => opts?…?.(…)`
  // wrapper: an arrow literal is never `=== undefined`, so wrapping would make
  // buildSurfaceClient's fail-fast construction throw (surfaceClient.ts, design §D/F5)
  // UNREACHABLE on the map path, and a policy-bearing entry surface connected with no
  // interpreter would silently swallow every subscription error (the exact
  // caught-error-must-not-collapse-to-empty defect the throw exists to prevent).
  const appOnError = opts?.onClientError;
  const entriesClient = build(() =>
    // The membership `entries` collection has NO per-key origin — it is the whole
    // map's membership authority — so its client's interpreter forwards to the app
    // interpreter with `origin` OMITTED (design §C). `appOnError`'s optional 3rd
    // `origin` param is already assignable to the base ORIGIN-FREE `OnClientError`, so
    // pass it straight through (it is itself `undefined` for a policy-free map, keeping
    // the construction-time fail-fast reachable — no always-defined wrapper). The
    // base `buildSurfaceClient` stays origin-agnostic; the `{ key }` origin lives only
    // where keys exist (below).
    buildSurfaceClient(entriesSurface, baseDispatch, live, appOnError),
  );
  const rawEntries = entriesClient.collections
    .entries as ReadOnlyBoundCollection<string, EntryStatus<Failure, Conn>>;

  // THE MEMBERSHIP KEYSET, FOLDED ONCE AND IN CHUNKS — the one place this client
  // walks the membership collection's keys.
  //
  // `rawEntries.use().keys()` hands back a Solid STORE-PROXY array (the per-key
  // delivery path holds its value in a store), and walking one is a reactive read
  // PER INDEX. Every membership question below used to walk it: `foldState` and
  // `membershipIdOf` asked `.includes(enc)`, the external `entries` view mapped it
  // to decode, and the departed-member prune spread it. So ONE `state()` read
  // subscribed its scope to every member in the pool, and a scope folding over the
  // pool was quadratic in it — which Solid's `WIDE_SCOPE_DEPS` judge caught over a
  // pool nothing caps (the threshold itself is stated once, on
  // `@kolu/surface/solid`'s chunked fold).
  //
  // The walk lives here now, through `joinChunks` (`@kolu/surface/solid`, the
  // repo's one chunked fold): one chunk memo per 128 consecutive slots and a
  // join over the chunks. What comes out is a PLAIN array, so every question
  // above it costs ONE source and keeps its own answer.
  //
  // LAZY, and the `.use()` is taken once INSIDE a root of the client's own: the
  // first membership question opens the membership subscription (as the prune
  // effect below already did at client build), no question opens a second one
  // or re-registers a view on a re-fold, and `dispose()` ends both the fold
  // and the view it opened by ending the client's root.
  //
  // ITS OWN HOME, made up front under the client's root, not `build`: the
  // prune effect below runs under the client's root and asks first, and a
  // build placed on the client's root from inside it would create a node on an
  // ancestor of the running code, which Solid refuses
  // (`RUN_WITH_ANCESTOR_OWNER`: "make the owner up front … and create lazily
  // under it"). This home is a child of that root, so it still ends with it,
  // and no asker's ancestor.
  const membersHome = build(() => createRoot(() => getOwner()));
  let memberKeysFold: Accessor<readonly string[]> | undefined;
  const memberKeys = (): readonly string[] => {
    memberKeysFold ??= runWithOwner(membersHome, () => {
      const view = rawEntries.use();
      return joinChunks<string>(
        "surfaceMap.members",
        () => view.keys().length,
        (start, end) => {
          const all = view.keys();
          const reading: string[] = [];
          for (let at = start; at < end; at++) {
            const one = all[at];
            if (one !== undefined) reading.push(one);
          }
          return reading;
        },
      );
    });
    return memberKeysFold();
  };

  // A key object has NO reference identity of its own (two independent decodes of
  // the same wire string are logically equal but never `===` — a schema decode
  // mints a fresh object even for an already-valid input). Every consumer that
  // needs IDENTITY-keyed reconciliation (Solid's `<For>` over `entries.use().keys()`,
  // `useEntry`'s `createKeyedRoot` swap-root, which `mapArray`-keys by `===`) leans
  // on ONE canonical reference per encoded string instead of re-deriving its own —
  // so a same-key new-reference write (e.g. re-parsing "local" into a fresh HostKey
  // object) can never look like a key CHANGE. Evicted alongside the departed-member
  // prune below so a long-lived client doesn't accumulate one entry per distinct
  // key ever seen.
  const keyCache = new Map<string, K>();
  const canonicalizeKey = (key: K): K => {
    const enc = map.codec.encode(key);
    const cached = keyCache.get(enc);
    if (cached !== undefined) return cached;
    keyCache.set(enc, key);
    return key;
  };

  /** Decode + re-validate a wire string into `K` — the P5 gate (a foreign string a
   *  server somehow published must fail here, not silently become a trusted `K`) —
   *  then canonicalize it to the one stable reference for its encoded string. */
  const decodeKey = (wire: string): K =>
    canonicalizeKey(decodeKeyValue(map.codec.decode(wire)) as K);

  // The external, OBJECT-keyed membership view (`SurfaceMapClient.entries`) — a thin
  // projection of `rawEntries` that encodes a caller's `keys` override going in and
  // decodes the string keyset coming out, so a consumer (kolu's host-reconcile effect,
  // the selector strip) can `.kind`-switch the members it reads. `decodeKey`'s
  // canonicalization means an UNCHANGED member yields the SAME `K` reference across
  // calls, so a reference-keyed `<For>` reconciles only a genuinely changed row.
  const entries: ReadOnlyBoundCollection<
    K,
    ObservedEntryStatus<Failure, Conn>
  > = {
    use(opts) {
      const rawKeys = opts?.keys
        ? () => opts.keys?.().map((k) => map.codec.encode(k)) ?? []
        : undefined;
      const result = rawEntries.use({ keys: rawKeys, onError: opts?.onError });
      // The WHOLE-collection view reads the bounded fold rather than the raw
      // store-proxy keyset: decoding is a walk, and a walk of the proxy charges
      // this view's CALLER one source per member. A NARROWED view's keyset is
      // the caller's own plain array (it is what they passed in, encoded), so
      // there is nothing to terminate there.
      const encoded = rawKeys === undefined ? memberKeys : result.keys;
      return {
        keys: () => encoded().map(decodeKey),
        byKey: (key: K) => {
          const sub = result.byKey(map.codec.encode(key));
          return sub === undefined
            ? undefined
            : floorEntrySubscription(sub, live);
        },
      };
    },
  };

  // The published `membershipId` for a key, read off the membership collection
  // (PR3). TRACKED when read inside a reactive scope (the re-key driver in
  // `makeReactiveEntry`); `undefined` before the first status frame lands, or for a
  // key that is not a member. Callers that must stay non-reactive (`entry`'s pure
  // lens) read it through `untrack`.
  //
  // The membership question goes to the bounded fold, so a re-key driver tracks
  // ONE source for "is this still a member" however large the pool is.
  const membershipIdOf = (key: K): MembershipId | undefined => {
    const enc = map.codec.encode(key);
    if (!memberKeys().includes(enc)) return undefined;
    return (
      rawEntries.use().byKey(enc)?.() as EntryStatus<Failure, Conn> | undefined
    )?.membershipId;
  };

  // The opaque re-key identity composite — an INJECTIVE `[enc, membershipId]` pairing.
  // It NO LONGER keys the client cache (that is now the nested `clients` map below, keyed
  // structurally by enc then id): it only builds the string `reKeyIdentity` a keyed root
  // diffs to decide when to rebuild its sub, and is NEVER re-parsed. A `null` id is the
  // PENDING slot (no status frame yet / a non-reactive pure-lens caller). `JSON.stringify`
  // of the 2-tuple is injective in both fields (JSON quoting length-delimits each string),
  // so it CANNOT alias — a naive `${enc}<sep>${id}` join with ANY fixed separator would
  // collide whenever a schema-valid `enc`/`id` contains that separator byte (`KeyCodec.encode`
  // and the opaque `membershipId` contract forbid no byte, NUL included), wrongly suppressing
  // a keyed-root rebuild and retaining another entry's subscription.
  const clientCacheKey = (
    enc: string,
    membershipId: MembershipId | undefined,
  ): string => JSON.stringify([enc, membershipId ?? null]);

  // The pure lens' get-or-create: the per-key clients cached by
  // `{encodedKey, membershipId}` (PR3) — NEVER the enc alone. The identity pair is held
  // STRUCTURALLY as a nested `Map<enc, Map<membershipId, clients>>` (`PENDING_MEMBERSHIP_ID`
  // slots the not-yet-known id), so enc-departure pruning and same-enc eviction are map
  // operations, not substring
  // surgery on a delimited key. A same-key remove/re-add mints a NEW id server-side, and
  // an authority restart mints new ids for every member, so either way this cache MISSES
  // and builds a FRESH client (fresh dedup cache → fresh subscriptions) rather than
  // resurrecting the stale one — the rebuild kolu's hand-rolled `createRejoinKeyedSub`
  // used to force, now by construction. The enc (not the raw `K`) is the outer string
  // key because a JS `Map`/`===` compares objects by reference, so two logically-equal
  // `HostKey`s from independent decodes would otherwise never dedup to one client.
  //
  // What is cached is the ENTRY surface's client PLUS one per DECLARED nested sibling.
  // They share one identity and one lifetime — a sibling face is reached through the
  // same entry lens, folds the same key and dies with the same membership — so they are
  // cached and disposed as ONE value, never as a second parallel cache that could
  // outlive the entry's.
  type KeyedClients = {
    readonly entry: SurfaceClient<ES>;
    /** Keyed by sibling name — a static table derived from the declaration, so a plain
     *  record. Held as the erased `SurfaceClient<SurfaceSpec>`: the per-sibling types
     *  are restored at the `Entry` boundary (`EntrySiblings`), and here they are only
     *  read and disposed. */
    readonly siblings: Readonly<Record<string, SurfaceClient<SurfaceSpec>>>;
  };
  const disposeKeyed = (c: KeyedClients): void => {
    c.entry.dispose();
    for (const s of Object.values(c.siblings)) s.dispose();
  };
  // One build plan per declared sibling, derived ONCE from the declaration: the surface
  // and its retag never vary by key, so re-deriving them inside `clientFor` would mint a
  // closure per entry for a value that is the same for every one of them.
  const siblingPlans: ReadonlyArray<
    readonly [sibling: string, surface: Surface<SurfaceSpec>, retag: Retag]
  > = Object.entries(map.siblings).map(([sibling, surface]) => [
    sibling,
    surface,
    mapSiblingRetag(map, sibling),
  ]);
  const siblingKeys = siblingPlans.map(([sibling]) => sibling);
  const clients = new Map<string, Map<string, KeyedClients>>();
  const clientFor = (
    key: K,
    membershipId: MembershipId | undefined,
  ): KeyedClients => {
    const enc = map.codec.encode(key);
    const id = membershipId ?? PENDING_MEMBERSHIP_ID;
    let inner = clients.get(enc);
    if (inner === undefined) {
      inner = new Map<string, KeyedClients>();
      clients.set(enc, inner);
    }
    let c = inner.get(id);
    if (!c) {
      // INJECT the origin PER KEY: this builder holds the decoded `key: K`, so it
      // wraps the app interpreter to close `{ key }` over it and hands the base
      // ORIGIN-FREE `(policy, err)` shape to `buildSurfaceClient` (design §C). So an
      // origin-bearing policy arm (kolu's hostToast/scopedSub) is only reachable
      // here, where the key exists — the base stays origin-agnostic.
      const onError = appOnError
        ? (policy: unknown, err: Error) => appOnError(policy, err, { key })
        : undefined;
      c = build(() => ({
        // The per-key dispatch folds `{ mapKey: enc }` into every payload AND
        // re-tags onto the map's own prefix in ONE wrapper over the resolved
        // dispatch — so the entry face, built from the STANDALONE `map.entry`,
        // never learns that it is keyed or scoped.
        entry: buildSurfaceClient(
          map.entry,
          keyInjectingDispatch(fullDispatch, enc, retag),
          live,
          onError,
        ) as SurfaceClient<ES>,
        // A sibling's face is built from its OWN standalone surface over the SAME key,
        // differing from the entry's in one thing only: the retag lands it one segment
        // deeper. So it is exactly as unaware of the map as the entry face is.
        siblings: Object.fromEntries(
          siblingPlans.map(([sibling, surface, siblingRetag]) => [
            sibling,
            buildSurfaceClient(
              surface,
              keyInjectingDispatch(fullDispatch, enc, siblingRetag),
              live,
              onError,
            ),
          ]),
        ),
      }));
      inner.set(id, c);
      // A REAL id supersedes every prior client for THIS enc — the `#pending` slot AND
      // any older-id client left by a re-add / authority restart — so dispose them the
      // instant the authoritative client is built (the keyed root has already re-keyed its
      // sub onto this one). A PENDING build (undefined id) supersedes nothing: it must
      // never kill the authoritative real-id client. Reaping a superseded-id client HERE is
      // what lets the departed-membership effect below read only the KEYSET, never opening
      // a per-key status sub for every member just to notice an id changed.
      //
      // Disposing the pending client does NOT strand a RETAINED `entry(key)` consumer
      // (`createHostWire`, `watchByEntry`) that opened `.use()` subs on it during the
      // pre-frame gap: `SurfaceClient.dispose()` tears down only the client's build-time
      // `liveWhen` standing roots, never a consumer-owned `.use()` subscription (that
      // rides the CONSUMER's reactive owner and its subs route by enc, identical to the
      // real-id client). The `mapHarness` "RETAINED entry() sub … survives a concurrent
      // useEntry pending→real re-key" test pins exactly that.
      if (membershipId !== undefined) {
        for (const [otherId, otherClient] of [...inner]) {
          if (otherId !== id) {
            disposeKeyed(otherClient);
            inner.delete(otherId);
          }
        }
      }
    }
    return c;
  };

  // Prune cached per-key clients whose ENC has DEPARTED membership (PR3) — the
  // client-side twin of the server's `reServeEviction.pruneToMembers`. A key that leaves
  // membership has had its subs typed-ended by the server, so disposing every cached
  // client under that enc (across all its membershipIds) is safe cleanup; the next
  // entry(key)/useEntry rebuilds on demand. SUPERSEDED-id cleanup for a STILL-present enc
  // (a re-add without an intervening departure, an authority restart) is NOT done here —
  // `clientFor`'s real-id eviction above reaps it — so this effect reads only the KEYSET
  // (`keys()`), never per-key `byKey`, and therefore does NOT eagerly open a status sub
  // for every member (which would change laziness and light every member's stream). The
  // `keyCache` (the per-enc canonical reference for `<For>` stability) is likewise pruned
  // on enc departure ONLY: a re-add reuses the same wire spelling and keeps the same row
  // reference, so it is deliberately NOT tied to the membershipId. Runs in the client
  // owner (client-lifetime, like the caches); compares RAW encoded strings, side-stepping
  // the object-identity trap `K` itself would set.
  build(() => {
    let prevMembers: readonly string[] = [];
    createEffect(
      // MATERIALIZED here, in the tracked compute: the fold's own array is held
      // across re-folds when membership did not move, and the untracked effect
      // phase must not be handed the SAME reference `prevMembers` already holds
      // (the `keyCache` prune below compares the two and would find them equal
      // by construction). The copy is the frame. The fold it copies is the
      // bounded keyset, so this effect tracks one source rather than one per
      // member — and, as before, it reads only the KEYSET and never a per-key
      // `byKey`, so no member's status stream is lit by the prune.
      () => [...memberKeys()],
      (members) => {
        const present = new Set(members);
        for (const enc of [...clients.keys()]) {
          if (!present.has(enc)) {
            for (const c of clients.get(enc)?.values() ?? []) disposeKeyed(c);
            clients.delete(enc);
          }
        }
        for (const enc of prevMembers) {
          if (!present.has(enc)) keyCache.delete(enc);
        }
        prevMembers = members;
      },
    );
  });

  const foldState = (key: K): EntryState<Failure, Conn> => {
    const enc = map.codec.encode(key);
    // The membership question first, off the bounded fold: a chip that paints
    // one key tracks ONE source for "is it a member", not one per member.
    if (!memberKeys().includes(enc)) return { kind: "not-a-member" };
    const view = rawEntries.use();
    const v = view.byKey(enc)?.() as EntryStatus<Failure, Conn> | undefined;
    // A member whose per-key status frame hasn't landed yet is honestly warming; then
    // FLOOR the claim on the map's OWN transport liveness via {@link floorOnLiveness}: a
    // server-published claim over a dead/half-open link (`live() === false`) can no longer
    // hear a demotion, so it leaves the published union for `unobservable` rather than
    // presenting green over a dead transport (#1568 — the per-key chip that paints `state()`
    // inherits the floor for free) and rather than impersonating a real campaign (#2129 — a
    // consumer that times the entry now has to say what it does while blind). An in-process
    // `directLink` can't half-open so its `live()` is a constant true and never floors. This
    // is the flooring `hostChipTone`'s docstring asserts, in code.
    //
    // The pre-frame synthesized warming carries `PENDING_MEMBERSHIP_ID` (PR3): the id
    // rides ON the status, so a member seen in the keyset before its first status frame
    // has none yet. It is DISPLAY-ONLY, never used for keying — the per-key client keys
    // off `membershipIdOf` (the RAW status, `undefined` here), not this value — and no
    // consumer reads `membershipId` off `state()`; it is the arm's required field filled
    // with the ONE sanctioned pending marker (never a bare literal — `""` and any
    // fabricated id are now type errors), replaced by the real id on the next frame.
    return floorOnLiveness(
      v ?? { kind: "warming", membershipId: PENDING_MEMBERSHIP_ID },
      live(),
    );
  };

  const entry = (key: K): Entry<ES, Failure, Conn, Sibs> => {
    // Key the per-key client on the CURRENT {enc, membershipId} (PR3). Read the id only
    // inside a reactive owner — the `useEntry` / reactive-`.use()` path, whose keyed root
    // (`reKeyIdentity`) drives the rebuild on a re-add/restart — and read it UNTRACKED, so
    // this build adds no second dependency to the sub's owner (the keyed identity is the
    // one tracked read). A non-reactive pure-lens caller (an imperative procedure
    // point-call) stays owner-free and total: `undefined` selects the `#pending` client,
    // which routes identically since the wire folds the key by `enc`, never the id.
    const membershipId = getOwner()
      ? untrack(() => membershipIdOf(key))
      : undefined;
    const c = clientFor(key, membershipId);
    return {
      cells: c.entry.cells,
      collections: c.entry.collections,
      streams: c.entry.streams,
      events: c.entry.events,
      // The per-key client's bound, declaration-typed procedures — its key-injecting
      // dispatch folds `{ mapKey }` into every call, so the consumer never passes the key.
      procedures: c.entry.procedures,
      // The raw nested member face — the addressing-layer escape hatch.
      rpc: c.entry.rpc as EntryFace<ES, Failure, Conn>["rpc"],
      clock: makeEntryClock(() => foldState(key)),
      state: () => foldState(key),
      // One named face per DECLARED sibling, each the same six bound subtrees over that
      // sibling's own client. `defineSurfaceMap` refused any sibling name that collides
      // with the entry face above, so this spread shadows nothing. The cast restores the
      // per-sibling types the runtime record erases — `EntrySiblings` is the authority
      // on what each name resolves to.
      ...(Object.fromEntries(
        Object.entries(c.siblings).map(([sibling, client]) => [
          sibling,
          {
            cells: client.cells,
            collections: client.collections,
            streams: client.streams,
            events: client.events,
            procedures: client.procedures,
            rpc: client.rpc,
          },
        ]),
      ) as EntrySiblings<Sibs>),
    };
  };

  const useEntry = (
    keyAccessor: Accessor<K>,
  ): Entry<ES, Failure, Conn, Sibs> => {
    if (!getOwner()) {
      throw new Error(
        "connectSurfaceMap: useEntry(accessor) must run inside a reactive owner " +
          "— it owns swap disposal via a keyed root that disposes the old key's " +
          "subscriptions on switch. For a pure, owner-free lens use entry(key).",
      );
    }
    // Canonicalize the accessor's key by its encoded string BEFORE it reaches
    // `createKeyedRoot` — `mapArray` keys its single-element array by `===`, so a
    // same-key new-reference write (a no-op click re-parsing "local" into a fresh
    // HostKey object) would otherwise dispose and rebuild every subscription under
    // this swap-root for no membership change at all. `canonicalizeKey` guarantees
    // one reference per encoded string map-wide, so the read below is a no-op read,
    // never a key change.
    //
    // ONE DIRECTION, and it is worth naming because this callback is handed
    // across a boundary (into `makeReactiveEntry`, and from there into every
    // proxy the walk mints): `stableKey` is read STRICTLY DOWNSTREAM of the
    // caller's own key accessor and of nothing else. It reads `keyAccessor()`
    // and a map-wide reference cache, and it reads no value any of its readers
    // publishes — not the keyed root's view, not a bound member's subscription,
    // not an entry's `state()`. So the lens cannot close a cycle back onto
    // itself, and two `useEntry` lenses whose keys are peers (one lens's key
    // derived from the other's entry, or an imperative call made from the
    // other's compute) are still a DAG: each key flows one way into the walk
    // that uses it. A cycle here would be a throw inside Solid's flush rather
    // than a diagnostic, so it is pinned by a test
    // (`imperativeKeyFromApplyArm.test.ts`, the peer-lens case) and not just by
    // this paragraph.
    const stableKey = () => canonicalizeKey(keyAccessor());
    // The re-key identity the keyed root switches on: the per-key client's
    // `{enc, membershipId}` cache key. Reads `membershipIdOf` TRACKED (this runs inside
    // the keyed root's key accessor, a tracking scope), so the root re-keys on an
    // active-key switch (enc changes) AND on a same-key re-add / authority restart (the
    // published id changes) — the two rebuild paths PR3 guarantees.
    //
    // A sub opened BEFORE its first membership frame keys on the `#pending` id, then
    // re-keys once when the real id lands — one extra subscribe+teardown at cold start.
    // That is on-screen-neutral (the cell reads warming throughout the gap either way) and
    // the price of a single, uniform rule that also rebuilds correctly on remove/re-add;
    // keying it away would take a generation counter whose bookkeeping fights the
    // departed-membership prune for no user-visible gain.
    const reKeyIdentity = (key: K): string =>
      clientCacheKey(map.codec.encode(key), membershipIdOf(key));
    return makeReactiveEntry(entry, stableKey, reKeyIdentity, siblingKeys);
  };

  /** End this client: every per-key client, the membership client, and the
   *  client's own root — which is what the membership fold, the view it
   *  opened and the departed-member prune live in. The fold's slot is cleared
   *  with them, so nothing reads a computation whose root is gone; a question
   *  asked after `dispose()` rebuilds against a disposed owner and Solid says
   *  so (RUN_WITH_DISPOSED_OWNER) rather than answering off a dead fold. */
  const dispose = () => {
    entriesClient.dispose();
    for (const inner of clients.values())
      for (const c of inner.values()) disposeKeyed(c);
    clients.clear();
    memberKeysFold = undefined;
    clientRoot.dispose();
  };

  return { entries, live, codec: map.codec, entry, useEntry, dispose };
}

// `scopedByEntry` (lazy per-key state owned by membership) and `watchByEntry`
// (the eager per-member attention watcher) — one shared membership kernel, two
// laziness policies. Both live here on the inherently-Solid
// `@kolu/surface-map/client` entrypoint (the package has no separate `/solid`
// subpath by design — see index.ts).
export {
  type ScopedByEntry,
  scopedByEntry,
  type WatchByEntry,
  type WatchedValue,
  watchByEntry,
} from "./scoped";

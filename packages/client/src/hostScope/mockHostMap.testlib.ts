/** Test helper — a synchronous, signal-backed mock `padiMap` for unit tests that
 *  exercise the per-host `scopedByEntry` owner (`hostScopes`) through the hooks
 *  that window onto it (`useViewState`, `useSessionRestore`, `createHostWire`).
 *
 *  `scopedByEntry` reads only `client.entries.use().keys()` + `client.codec.encode`,
 *  so those two are the whole real surface it needs; `useEntry`/`live`/`dispose` stay
 *  unused stubs. `entry(host)` is INSTRUMENTED (W9): it hands back per-host cell /
 *  collection stubs whose `.use()` records an open + registers an `onCleanup`, so
 *  `createHostWire`'s retained subscriptions have a lifecycle a test can read via
 *  {@link wireLifecycle} — proving they open once per host, survive switch-away, and
 *  dispose only on membership exit. Membership is a plain `createSignal` (the
 *  code-under-test's OWN solid instance — the client vitest config inlines `solid-js`,
 *  so the owner's membership memo actually tracks it) driven with {@link addHost} /
 *  {@link removeHost} / {@link resetHosts}.
 *
 *  Use it from a test's `vi.mock("./wire", …)` factory (`padiMap: mockPadiMap`) and
 *  call {@link resetHosts} in `beforeEach`: emptying membership DISPOSES the prior
 *  test's per-host owners (membership exit), so each test gets FRESH owners
 *  (lazy-again-after-re-add) — the isolation a module-level cached owner otherwise
 *  can't give. `.testlib.ts` is test-only: dropped from the build fileset and not
 *  matched by the vitest `*.test.ts` include. */

import {
  type DaemonStatus,
  encodeHostLocation,
  LOCAL_LOCATION,
  type PadiTerminal,
} from "@kolu/padi-client/surface";
import { Stream } from "effect";
import {
  decodeHostKey,
  encodeHostKey,
  type HostKey,
} from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { groundActiveHost } from "../host/groundActive";

// Encoded host strings — the membership set the owner's disposal authority reads.
const [members, setMembers] = createSignal<string[]>([]);

/** Open / dispose tallies for ONE host's retained wire subscriptions. `opened`
 *  counts `entry(host).<member>.use()` calls (a build opens each once); `disposed`
 *  counts their `onCleanup` firings (a membership-exit owner teardown). */
export interface WireLifecycle {
  opened: number;
  disposed: number;
}
const wireLog = new Map<string, WireLifecycle>();

/** The lifecycle tally for `host` — created on first read. Assert `opened === 1`
 *  after an A→B→A switch (retained, not rebuilt) and `disposed === opened` after
 *  the host leaves membership (disposed with its owner). */
export function wireLifecycle(host: HostKey): WireLifecycle {
  const k = encodeHostKey(host);
  let e = wireLog.get(k);
  if (!e) {
    e = { opened: 0, disposed: 0 };
    wireLog.set(k, e);
  }
  return e;
}

/** Clear the wire-lifecycle tallies — call in `beforeEach` so each test counts
 *  fresh opens/disposes rather than the prior test's accumulated total. */
export function resetWireLog(): void {
  wireLog.clear();
}

/** What one host's wire SERVES, when a case seeds it ({@link seedCensus}): the
 *  terminal ids, each a live top-level record. Empty for a host nothing seeded
 *  — the inert default the retention cases pin. */
const censuses = new Map<string, readonly TerminalId[]>();

/** Give `host` a census: these ids, in this order, each an ACTIVE top-level
 *  terminal, served the moment the host's wire opens. A seeded host also reads
 *  SETTLED (`pending()` false), so its boot pick can answer — which is what
 *  makes its view state fold a derived landing. Seed BEFORE
 *  {@link addHost}: the keys stream serves one frame when the scope opens it.
 *  Cleared by {@link resetHosts}. */
export function seedCensus(host: HostKey, ids: readonly TerminalId[]): void {
  censuses.set(encodeHostKey(host), ids);
}

/** The key the `daemonStatus` collection holds a host's LOCAL kaval under —
 *  the one `createHostWire` subscribes and the hydration effect reads. */
const LOCAL_DAEMON_KEY = encodeHostLocation(LOCAL_LOCATION);

/** Each host's kaval START STAMP, the per-process identity of the daemon its
 *  terminals' programs live in — a SIGNAL, because moving it is the fact a
 *  replaced kaval publishes, and the readers that fold it must re-run. */
const [kavalStarts, setKavalStarts] = createSignal<Record<string, number>>({});

/** Serve `host` a `connected` kaval status with this start stamp. Call it
 *  again with a different number to spell what padi does when kolu replaced
 *  the daemon: the terminals' programs are gone and the host is bringing them
 *  back under their own ids. Cleared by {@link resetHosts}. */
export function seedKavalStart(host: HostKey, startedAt: number): void {
  const k = encodeHostKey(host);
  setKavalStarts((m) => ({ ...m, [k]: startedAt }));
}

/** One seeded terminal as the wire carries it — ACTIVE (not parked, so
 *  `tileTerminalOf` keeps it) and top-level (`parentId` null, so it is a
 *  tile). The three fields every census reading in this fixture's path
 *  touches; the rest of `PadiTerminal` is not read here. */
const seededRecord = (id: TerminalId): PadiTerminal =>
  ({ id, state: "active", parentId: null }) as unknown as PadiTerminal;

/** A stubbed cell/collection subscription, instrumented for lifecycle. Called
 *  during `createHostWire`, i.e. INSIDE the host's `scopedByEntry` owner, so its
 *  `onCleanup` counts a real membership-exit teardown. Carries the tiny read
 *  surface `createHostWire`'s consumers touch (`byKey`/`value`/`pending`/…):
 *  benign no-ops for an unseeded host — this fixture pins the retention
 *  lifecycle, not wire values — and this host's seeded census for a seeded one.
 *
 *  `sub` is a function carrying a `pending`, because both faces are read
 *  through it: `wire.<member>.sub(…)` subscribes, and the boot pick asks
 *  `wire.session.sub.pending()`. */
function instrumentedSub(hostKey: string): Record<string, unknown> {
  wireLifecycle(decodeHostKey(hostKey)).opened++;
  onCleanup(() => {
    wireLifecycle(decodeHostKey(hostKey)).disposed++;
  });
  const seeded = censuses.get(hostKey);
  return {
    byKey: (id: TerminalId) => {
      // The daemon-status row — served for every host, reading the stamp
      // signal so a replacement re-runs its readers. `undefined` until a case
      // seeds one, which is the pre-first-status frame.
      if (id === (LOCAL_DAEMON_KEY as unknown as TerminalId)) {
        return () => {
          const startedAt = kavalStarts()[hostKey];
          return startedAt === undefined
            ? undefined
            : ({
                state: "connected",
                contractVersion: "test",
                startedAt,
              } as DaemonStatus);
        };
      }
      return seeded?.includes(id) === true ? () => seededRecord(id) : undefined;
    },
    value: () => undefined,
    sub: Object.assign(() => () => {}, { pending: () => seeded === undefined }),
    pending: () => seeded === undefined,
    error: () => undefined,
    complete: () => false,
    keys: () => seeded ?? [],
  };
}

/** The mock `padiMap` (a minimal `SurfaceMapClient`) — assign it to the `./wire`
 *  mock's `padiMap` export. */
export const mockPadiMap = {
  entries: {
    use: () => ({
      keys: () => members().map(decodeHostKey),
      byKey: () => undefined,
    }),
  },
  codec: { encode: encodeHostKey, decode: decodeHostKey },
  live: () => true,
  // Instrumented point lens — `createHostWire` opens the host's retained cells +
  // collections through `entry(host)`, so each `.use()` records its lifecycle.
  entry: (host: HostKey) => {
    const k = encodeHostKey(host);
    const cell = { use: () => instrumentedSub(k) };
    // The `terminals` collection also exposes the un-enrolled keys-stream ref
    // `createHostWire` now reaches (`entry.collections.terminals.unenrolledKeys`,
    // fed to `unenrolledStreamCall`) — this host's seeded census as one frame,
    // then open forever; a `Stream` that never yields at all for a host no
    // case seeded, like the old `mockPadiRpcOf`'s `terminals.keys` stub it
    // replaces.
    const collection = {
      use: () => instrumentedSub(k),
      unenrolledKeys: () => keysStream(k),
    };
    return {
      cells: { session: cell, roster: cell, activityFeed: cell },
      collections: { terminals: collection, daemonStatus: collection },
      // The entry's BOUND PROCEDURES face — where `createViewState`'s `writeActive`
      // reports the active tile (`padiMap.entry(host).procedures.chrome.setActive`).
      // A benign no-op: no per-host test asserts on the fire-and-forget report, they
      // only need it not to throw when a tile activates.
      procedures: { chrome: { setActive: async () => {} } },
    };
  },
  useEntry: () => {
    throw new Error("mockPadiMap: useEntry() is unused by scopedByEntry");
  },
  dispose: () => {},
  // biome-ignore lint/suspicious/noExplicitAny: a minimal SurfaceMapClient stub — scopedByEntry touches entries + codec; entry() is the instrumented per-host lens
} as any;

/** The GROUNDED active-host accessor the per-host scope reads (juspay/kolu#1763) —
 *  mirrors production's `wire.groundedActiveHost` (`groundActiveHost` composed against
 *  live membership) over THIS mock's membership: the active host IFF a member, else
 *  null (so an emptied `resetHosts` disposes the owner with no removal-race warn). The
 *  composition lives HERE so a wiring-shape change lands once, not in every `vi.mock`
 *  factory. Pass the test's `activeHost` accessor (or `() => LOCAL_HOST` for a static
 *  single-host test). */
export const mockGroundedActiveHost = (active: Accessor<HostKey>) => () =>
  groundActiveHost(active(), mockPadiMap.entries.use().keys());

/** The mock `terminals.keys` stream `createHostWire` opens through
 *  `unenrolledStreamCall`. For a host no case seeded it yields nothing and
 *  stays OPEN, so the subscription neither carries ids nor ENDS. Staying open
 *  matters — a stream that reached its typed end here would latch `complete`
 *  on the retained sub, which is a different fact from the one those tests pin
 *  (lifecycle: opened once, disposed on membership exit). A SEEDED host gets
 *  its census as one frame and then the same open tail. */
const keysStream = (hostKey: string): Stream.Stream<TerminalId[]> => {
  const seeded = censuses.get(hostKey);
  if (seeded === undefined) return Stream.never;
  const frame: TerminalId[] = [...seeded];
  return Stream.concat(Stream.succeed(frame), Stream.never);
};

/** Add a host to `entries` (idempotent) — a switch's ADD-AS-MEMBER half. */
export function addHost(host: HostKey): void {
  const k = encodeHostKey(host);
  setMembers((m) => (m.includes(k) ? m : [...m, k]));
}

/** Remove ONE host from `entries` — a single-host membership exit (its owner, and
 *  every retained subscription in it, disposes) while other hosts stay put. */
export function removeHost(host: HostKey): void {
  const k = encodeHostKey(host);
  setMembers((m) => m.filter((x) => x !== k));
}

/** Empty `entries` — disposes every per-host owner (membership exit) — and drop
 *  every seeded census. Call it in `beforeEach` for clean per-test isolation. */
export function resetHosts(): void {
  setMembers([]);
  setKavalStarts({});
  censuses.clear();
}

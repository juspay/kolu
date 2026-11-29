/** `hostScopes` — the per-host client-state owner. THE thing padi W7 exists to
 *  build: a `scopedByEntry(padiMap, groundedActiveHost, …)` over the host map, so every
 *  per-host CLIENT fact (focus, MRU, attention, camera, the restore latch) is
 *  born inside a per-host reactive root — per-host BY CONSTRUCTION, not by a
 *  hand-keyed record a new field can be forgotten in.
 *
 *  Lifetime (the ratified contract, from `scopedByEntry`): a host's owner is
 *  created LAZILY on first activation, RETAINED across every switch-away (its
 *  focus + MRU + camera survive in memory — the "cheap, client-owned" state),
 *  and DISPOSED only when the host leaves `padiMap.entries`. `ctx.isActive` is
 *  the owner's "am I the shown host" accessor.
 *
 *  The wire subscriptions (K1, completed by W9): the per-host readouts —
 *  `terminalKeys`, the `terminals` collection, saved session, activity feed, and
 *  daemon status — now live here too, in the `wire` member (`createHostWire`),
 *  RETAINED across switch-away so a switch-back has no resubscribe and no pending
 *  window. (W7 deliberately left them keyed on `activeHost`; W9 moves them in — the
 *  atlas W7/W9 stamps.) The byte streams stay OUT: xterm/WebGL and the terminal
 *  attach stream are active-host-only (a sub-second re-attach paint remains), so no
 *  GL context is retained per host.
 *
 *  The `scopedByEntry` call is built through `createSharedRoot` — the in-repo
 *  primitive for a lazy-once value inside a never-disposed `createRoot` (the
 *  sanctioned app-lifetime owner); `wire.ts`'s `hostScoped` is the EAGER twin that
 *  can't be lazy (it must establish its re-keying owner at import). Lazy — rather
 *  than a module-const built at import — so the owner's `padiMap` read is decoupled
 *  from module-import ORDER: a unit test can stand up a mock `padiMap` (via
 *  `./wire`) before the owner first reads it, and production builds it on the first
 *  canvas render with no functional difference.
 *  The facades (`useViewState`, `useCanvasViewport`, `useSessionRestore`,
 *  `TerminalCanvas`) read `activeScope()` as a WINDOW onto the owner. */

import { type ScopedByEntry, scopedByEntry } from "@kolu/surface-map/client";
import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import { type Accessor, createSignal, onSettled } from "solid-js";
import { createSharedRoot } from "../createSharedRoot";
import { lendDerivedLandings, type VisitEntry } from "../terminal/visitRecency";
import { groundedActiveHost, padiMap } from "../wire";
import { createBootPick } from "./createBootPick";
import { createCamera, type HostCamera } from "./createCamera";
import { createHostPrefs, type HostPrefs } from "./createHostPrefs";
import { createHostWire, type HostWire } from "./createHostWire";
import {
  createSessionRestore,
  type HostRestoreLatch,
} from "./createSessionRestore";
import { createViewState, type HostViewState } from "./createViewState";

/** One host's owned client-state world. */
export interface HostScope {
  view: HostViewState;
  prefs: HostPrefs;
  camera: HostCamera;
  restore: HostRestoreLatch;
  /** The host's retained wire subscriptions (W9) — read through
   *  `activeScope().wire` by the exported facades and the metadata/daemon readers. */
  wire: HostWire;
}

/** Every LIVE host scope's folded landings, by encoded host — the registry
 *  the join below reads. STATE, not a plain map: the trail's readers (the
 *  persistence effect at `visitRecency`, and every palette/⌃⇥ read) must be
 *  TOLD when a host's fold joins or leaves, and a map mutated behind their
 *  backs tells a reader that already ran nothing at all — a second host's
 *  landings then never reach the disk, and the next boot ranks its tiles as
 *  if that host had never been opened.
 *
 *  Copy-on-write, so the join below answers a new list only when membership
 *  actually moves (a pool is a handful of hosts). Written from the scope's
 *  own `onSettled`, cleared by the cleanup that callback returns. */
const [landingFolds, setLandingFolds] = createSignal<
  ReadonlyMap<string, Accessor<readonly VisitEntry[]>>
>(new Map());

const scopes: () => ScopedByEntry<HostKey, HostScope> = createSharedRoot(() =>
  scopedByEntry(
    padiMap,
    // GROUNDED against membership (juspay/kolu#1763) — never raw `activeHost`; a
    // not-yet-grounded boot host reads as `null`, not a non-member. See `wire.groundedActiveHost`.
    groundedActiveHost,
    (host: HostKey): HostScope => {
      // The focus fold reads parentId from this host's retained collection. Build
      // the wire first so `createViewState` gets a pure, host-fixed lookup rather
      // than reaching through the active-host facade or a seeding UI store — and
      // so the BOOT PICK, a memo over that same retained census, is the answer
      // the focus fact falls back to instead of a value an effect seeds into it.
      const wire = createHostWire(host);
      // …and the restore LATCH before the pick, because the pick is `null` for
      // the whole window a restore-from-card is in flight (`restoreInFlight`):
      // mid-restore the census is half re-spawned, and a pick taken from it —
      // answered once, and then the tile the camera and focus follow — would be
      // the wrong one for the rest of the session.
      const restore = createSessionRestore(wire.terminalKeys);
      const view = createViewState(
        host,
        wire.placementOf,
        createBootPick(wire, restore),
        wire.tileIds,
        wire.terminalKeys,
        // ONE authority fact for one list, read off this host's own wire.
        // The removal reconcile suppresses its eviction writes while the
        // list is not a census (`useActiveReconcile`, through
        // `listIsAuthoritative`); the focus derivation's auto-switch gates
        // on the same fact, so a supervised recycle's drain cannot clamp
        // the selection to an explicit `null` behind the reconcile's back.
        wire.listIsCensus,
      );
      // Join this host's folded landings to the registry the trail's derived
      // half is read from, for as long as this owner lives. Registered from
      // `onSettled`, NOT here in the build: `build` runs inside the keyed
      // root's compute, where writing reactive state is
      // REACTIVE_WRITE_IN_OWNED_SCOPE. The callback's RETURN is its cleanup,
      // which runs on this owner's disposal — the host leaving the pool
      // (`codeQueries`'s lease registry is the same pair).
      onSettled(() => {
        const key = encodeHostKey(host);
        setLandingFolds((prev) => new Map(prev).set(key, view.derivedLandings));
        return () =>
          setLandingFolds((prev) => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
      });
      return {
        view,
        prefs: createHostPrefs(host),
        camera: createCamera(),
        restore,
        // SR11: `createHostWire` no longer needs `ctx.isActive` — the retained subs'
        // active-toasts / background-logs split now lives in `interpretClientError`'s
        // `scopedSub` arm (grounded enc-compare), so the wire owner opens them bare.
        wire,
      };
    },
  ),
);

/** The ACTIVE host's owned world — `undefined` while nothing is grounded: the boot
 *  window before the `entries` snapshot lands (`groundedActiveHost` is `null`,
 *  juspay/kolu#1763) and the removal race (the active host left the pool; `wire.ts`'s
 *  membership reconcile re-points `activeHost` to LOCAL a tick later). Every facade
 *  floors this `undefined` to the empty view, exactly as the pre-W7
 *  `hosts[hostKey()] ?? empty` did. */
export const activeScope: Accessor<HostScope | undefined> = () =>
  scopes().active();

/** A specific host's owned world if its owner has been born (lazy on first
 *  activation) and not yet disposed. `undefined` for a never-activated host —
 *  callers floor prefs to defaults. Used by the fleet terminal index so each
 *  host's activity-window filter is that host's preference, not the active one's. */
export function hostScopeOf(host: HostKey): HostScope | undefined {
  return scopes().get(host);
}

// THE TRAIL'S DERIVED HALF, LENT TO THE ONE STORE THAT KEEPS IT. Every live
// host folds the landings its own derivation made (`createViewState`'s
// `derivedLandings`), and `useVisitRecency` merges them with the gestures
// this browser wrote — so a boot pick and an auto-switch rank on the next
// boot exactly as a click does, with nothing written from an effect to say
// so.
//
// A JOIN WITH NO NODE OF ITS OWN, over a registry that is itself a tracked
// fact: whoever reads the trail tracks both the registry and the folds in
// it, so a scope born after that reader last ran wakes it. A memo here would
// cache the list, and the edge that invalidates it is the scopes index — the
// keyed root this registry is written from, which reading here would
// re-enter.
lendDerivedLandings(() =>
  [...landingFolds().values()].flatMap((fold) => fold()),
);

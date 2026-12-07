/** The shared per-host attention MARKS store — the ONE place kolu keeps what it
 *  knows about who needs you and what is happening, for EVERY host, and the
 *  only place any surface reads it from.
 *
 *  Each host's record is that host's whole attention frame: the class-keyed id
 *  lists padi's `urgency` cell publishes (`attentionClass`'s partition), the set
 *  kaval says is currently moving bytes, whether the host's link is up, and the
 *  engine's unseen-finished tally. Everything a surface renders is DERIVED from
 *  that frame at the read site — counts as `.length`, a terminal's class via
 *  `frameClassOf`, activity via the shared `attentionCounted` predicate — so a
 *  count can never disagree with the ids it summarises, and a host tab can never
 *  disagree with the pips in the dock beneath it.
 *
 *  NOTHING is mirrored here. The store itself holds only MEMBERSHIP — which
 *  hosts have a record at all; every reading is leased from the per-host
 *  reactive owner that derives it (`useAttentionFacts` for the frame,
 *  `useAttention`'s per-host fold for the unseen-finished tally) and read
 *  through its accessor. A tally mirrored into this store would be a WRITE
 *  downstream of the frame it is folded from, and the host chip, which reads
 *  both in one computation, would answer every finish twice. */

import {
  emptyByClass,
  type HostAttentionFrame,
  hostActiveIds,
  frameClassOf,
  type TerminalAttention,
} from "@kolu/padi-client/attention";
import type {
  PadiProgramNotification,
  PadiUrgency,
} from "@kolu/padi-client/surface";
import type { AttentionClass, TerminalId } from "kolu-common/surface";
import { createStore } from "solid-js";

export interface HostMarks extends HostAttentionFrame {
  /** Finished-but-unvisited terminals on this host — the amber count. */
  unseenFinished: number;
  /** Host link + urgency cell are up — a dead host's `asking` must not count. */
  live: boolean;
  /** Has this host's `urgency` cell delivered a frame yet? An empty frame from
   *  a host that has not spoken is NOT the same fact as a host with nothing
   *  happening, and collapsing the two would let the attention engine take
   *  silence as its baseline and then chime for every agent that was already
   *  finished when the app bound — a discovery, not a transition. */
  reported: boolean;
}

/** A host whose facts owner has not registered yet. */
function emptyMarks(): HostMarks {
  return {
    byClass: emptyByClass(),
    liveIds: [],
    unseenFinished: 0,
    live: false,
    reported: false,
  };
}

/** The reading for a host with no record at all — returned, never stored.
 *  Built through `emptyMarks()` so it gets its own nested lists rather than a
 *  spread that would leave `byClass` pointing at another reading's node. */
const NO_MARKS: HostMarks = emptyMarks();

const [marks, setMarks] = createStore<Record<string, true>>({});

/** Record — or drop — a host's MEMBERSHIP in the marks store. Dropping deletes
 *  the key, so repeated host add/remove cannot grow the store. Reading a key
 *  that is not there still tracks it, which is what lets a reader that asked
 *  before a host's owner mounted re-run when it does. */
export function setHostMarked(encHost: string, marked: boolean): void {
  setMarks((m) => {
    if (marked) m[encHost] = true;
    else delete m[encHost];
  });
}

/** A host's frame in INDEXED form — the same three answers `@kolu/padi-client/attention`
 *  defines, precomputed once per invalidation instead of re-folded per read.
 *
 *  The pure folds in `@kolu/padi-client/attention` remain the DEFINITION (and what the tests
 *  pin); this is an index over the same answer, never a second rule. It exists
 *  because both folds are O(frame) for ONE question: `frameClassOf` scans four
 *  class lists through the store proxy per id — and three readers ask it per
 *  dock row on every urgency frame (the rank's `classOf`, each row's pip memo,
 *  `useSectionAttention`) — while `hostActiveIds` builds a Map, two Sets and an
 *  array per call, which `hostMarks().active` did ~10× per host per byte tick
 *  (five reactive reads inside `AttentionTriplet`, and the visible chip plus its data-free width-measuring shell both read it).
 *
 *  The three legs are SEPARATE accessors on purpose, and the separation is the
 *  load-bearing part — see `useAttentionFacts`, which builds them. */
export interface HostAttentionIndex {
  /** This terminal's class. Derived from `byClass` ONLY — a class read must
   *  never subscribe to `liveIds`. */
  classOf: (id: TerminalId) => AttentionClass;
  /** Is this terminal moving bytes? Derived from `liveIds` ONLY. */
  isLive: (id: TerminalId) => boolean;
  /** How many terminals this host's tab counts. Depends on BOTH legs — which is
   *  why it is its own accessor rather than folded into either of them. */
  activeCount: () => number;
}

/** EVERY PER-HOST LEASE, in one entry per host, keyed the same way the marks
 *  store is. A lease is one reading a host's own owner publishes here so a
 *  reader on any surface can take it without opening a second subscription:
 *
 *  - `facts` and `index` — `useAttentionFacts`' per-host root (the one place
 *    with a reactive owner AND a disposal path), dropped by that root's
 *    `onCleanup`, so nothing here outlives the memos it holds;
 *  - `unseen` — the quiet dot, from `useAttention`'s per-host fold, which
 *    derives it from that host's frames. A number mirrored into the store
 *    instead would be a write the host chip reads beside the frame it was
 *    folded from.
 *
 *  A host whose owner has not mounted yet simply holds no slot: the readers
 *  below fall back to the pure fold (the honest answer computed the slow way,
 *  never a wrong one) and to 0 unseen, which is what a host nothing has been
 *  observed on means anyway. One owner per slot, so no two writers race. */
interface HostLease {
  facts?: () => Omit<HostMarks, "unseenFinished">;
  index?: HostAttentionIndex;
  unseen?: () => number;
  /** The host's `programNotifications` cell, copied off the wire — `null`
   *  before its first frame. From `useAttentionFacts`' per-host root. */
  programNotifications?: () => readonly PadiProgramNotification[] | null;
  /** Which of the host's listed terminals are a PROGRAM's, with the state it
   *  reported — the `urgency` cell's `programs`, held with the lists. From
   *  `useAttentionFacts`' per-host root. */
  programStates?: () => ReadonlyMap<TerminalId, ProgramState>;
}

/** A state a program reports (OSC 7501), as the urgency cell carries it. */
export type ProgramState = PadiUrgency["programs"][number]["state"];

const NO_PROGRAM_STATES: ReadonlyMap<TerminalId, ProgramState> = new Map();

/** Which of a host's listed terminals are a program's, and what each
 *  reported — every host's, on screen or not. Empty before the host's owner
 *  mounts, which is what an older padi (agents only) says too. */
export function hostProgramStates(
  encHost: string,
): ReadonlyMap<TerminalId, ProgramState> {
  void marks[encHost]; // Membership arrival/removal invalidates an early reader.
  return leases.get(encHost)?.programStates?.() ?? NO_PROGRAM_STATES;
}

const leases = new Map<string, HostLease>();

/** Publish the slots an owner holds for `encHost`. */
export function leaseHost(encHost: string, lease: HostLease): void {
  const held = leases.get(encHost);
  if (held) Object.assign(held, lease);
  else leases.set(encHost, { ...lease });
}

/** Give `slots` back — the owner behind them is being disposed. The entry
 *  goes when its last slot does, so repeated host add/remove cannot grow the
 *  map. */
export function dropHostLease(
  encHost: string,
  ...slots: readonly (keyof HostLease)[]
): void {
  const held = leases.get(encHost);
  if (held === undefined) return;
  for (const slot of slots) delete held[slot];
  if (Object.keys(held).length === 0) leases.delete(encHost);
}

/** The encoded keys of every host the store holds a record for — the membership
 *  the attention engine's per-host state follows, so the engine consumes the
 *  mirror rather than opening a second subscription of its own. */
export function markedHosts(): readonly string[] {
  return Object.keys(marks);
}

/** A host's program notifications — the latest bell or message of each of its
 *  terminals that runs no agent — or `null` while the host has not reported
 *  them yet, which is not the same fact as an empty list. */
export function hostProgramNotifications(
  encHost: string,
): readonly PadiProgramNotification[] | null {
  void marks[encHost]; // Membership arrival/removal invalidates an early reader.
  return leases.get(encHost)?.programNotifications?.() ?? null;
}

/** A host's whole attention frame, reactively — the value every fold below
 *  reads, and the one the attention diagnostics compare against the client's
 *  per-terminal metadata. */
export function hostFrame(encHost: string): HostMarks {
  void marks[encHost]; // Membership arrival/removal invalidates an early reader.
  const frame = leases.get(encHost)?.facts?.();
  return frame
    ? {
        get byClass() {
          return frame.byClass;
        },
        get liveIds() {
          return frame.liveIds;
        },
        get live() {
          return frame.live;
        },
        get reported() {
          return frame.reported;
        },
        get unseenFinished() {
          return hostUnseenFinished(encHost);
        },
      }
    : NO_MARKS;
}

/** A host's asking count as a reactive read — derived from the id list at the
 *  read site, never carried separately (the urgency cell's own law). */
export function hostAsking(encHost: string): number {
  return hostAskingIds(encHost).length;
}

/** The terminals blocked on you on a host — the violet count's jump targets. */
export function hostAskingIds(encHost: string): readonly TerminalId[] {
  return hostFrame(encHost).byClass.asking;
}

/** A host's unseen-finished count as a reactive read — the amber count fodder.
 *  Reads the host's own fold through {@link registerHostUnseen}; the membership
 *  key is touched so a reader that asked before that fold existed re-runs when
 *  the host's record lands. */
export function hostUnseenFinished(encHost: string): number {
  void marks[encHost];
  return leases.get(encHost)?.unseen?.() ?? 0;
}

/** All of a host's attention marks as reactive accessors in one call — the
 *  triplet every surface renders (active · needs-you · unseen) — so a chip
 *  reads them from ONE place (desktop chip, narrow switcher row, mobile chip). */
export function hostMarks(encHost: string): {
  active: () => number;
  asking: () => number;
  unseenFinished: () => number;
} {
  return {
    // Counts are DERIVED from the id lists at the read site — the same
    // no-second-source law the urgency cell itself follows, so a count can
    // never disagree with the ids it summarizes. `active` is the SAME predicate
    // the pips' motion runs on (`@kolu/padi-client/attention`), which is why the number on a
    // host tab always matches the number of moving marks under it.
    //
    // Read through the host's index when there is one: `hostActiveIds` builds a
    // Map, two Sets and an array per call, and this thunk is read from five
    // independent reactive computations inside `AttentionTriplet` on a chip that
    // is mounted twice per host — ~10 full folds per host on every ~1 s byte
    // tick. The index memoizes the identical fold; the fallback is that same
    // fold, so a host whose root has not mounted yet is slow, never wrong.
    active: () =>
      leases.get(encHost)?.index?.activeCount() ??
      hostActiveIds(hostFrame(encHost)).length,
    asking: () => hostAsking(encHost),
    unseenFinished: () => hostUnseenFinished(encHost),
  };
}

/** One terminal's attention facts, read off the host frame it lives on — the
 *  ONE way any surface obtains them.
 *
 *  It takes the HOST KEY the store is keyed by, and reads that one record.
 *  Both facts therefore come from the same source accessors: padi
 *  computed the class, shipped the answer, and this reads the answer back (the
 *  two-subscriptions argument against re-deriving it lives in
 *  `@kolu/padi-client/attention`'s header). Taking the host key is the site-specific
 *  half: a reader without it had to scan every host's arrays for the id, so
 *  correctness rested on "TerminalIds never collide across hosts", a rule
 *  written nowhere and enforced by nothing, and any host's ~1 s activity tick
 *  invalidated every pip memo in the dock rather than only that host's.
 *
 *  There is deliberately no way to build a `TerminalAttention` by hand at a
 *  call site: the ⌘K palette used to fabricate one for background hosts, which
 *  is why every terminal on a host you weren't looking at read as idle there. */
export function terminalAttention(
  encHost: string,
  id: TerminalId,
): TerminalAttention {
  // Two SEPARATE index legs, not one fused lookup: the pair a caller receives
  // is one value, but the two dependencies must stay apart so `terminalClass`
  // below can take the class leg alone without dragging `liveIds` in.
  const index = leases.get(encHost)?.index;
  if (index) return { klass: index.classOf(id), live: index.isLive(id) };
  const frame = hostFrame(encHost);
  return {
    klass: frameClassOf(frame, id),
    live: frame.liveIds.includes(id),
  };
}

/** A terminal's attention CLASS alone, without reading the live set.
 *
 *  The dock's rank-and-paint memo needs the class and nothing else, and the
 *  separation is load-bearing rather than tidy: `liveIds` churns on kaval's
 *  ~1 s idle window, so a reader that took the whole `TerminalAttention` would
 *  re-sort and re-group every dock row every time any terminal on the host
 *  printed a line. The class moves on agent transitions, which is the cadence
 *  the row order already follows.
 *
 *  The index's `classOf` leg is derived from `byClass` ALONE for exactly that
 *  reason, and the fallback fold reads only `byClass` too — so neither path can
 *  quietly acquire a dependency on the live set. */
export function terminalClass(encHost: string, id: TerminalId): AttentionClass {
  return (
    leases.get(encHost)?.index?.classOf(id) ??
    frameClassOf(hostFrame(encHost), id)
  );
}

/** The app-badge fold: Σ `asking` over LIVE hosts — read reactively inside the
 *  badge effect. A dead host's held count never inflates it. */
export function liveAskingTotal(): number {
  let count = 0;
  for (const enc of Object.keys(marks)) {
    const m = hostFrame(enc);
    if (m.live) count += m.byClass.asking.length;
  }
  return count;
}

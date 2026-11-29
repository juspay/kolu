/** Client-side visit MRU — "which terminal did the USER just activate?"
 *
 *  A visit is recorded when a terminal becomes the **active tile** — every
 *  landing that moves the selection: a gesture (canvas, dock, palette,
 *  Ctrl+Tab), the boot pick a cold boot lands on, and the survivor the focus
 *  derivation hands the slot to when the active tile exits. Server activity
 *  clocks (agent output, etc.) do not count, and neither does a landing that
 *  RE-STATES the pane already focused.
 *
 *  That last one is a trade, not a free drop. Within one host it changes no
 *  ranking — the tile is already this host's newest stamp — but the trail is
 *  ONE cross-host list and ⌘K's Recent band is fleet-wide, so a stamp that is
 *  not refreshed can be outranked by a tile visited on ANOTHER host in
 *  between: stay on X here, visit Y there, and X ranks below Y though you
 *  never left X. What is bought is the relay: the callers that re-land most
 *  are effect apply arms (the canvas's placement pass, a dock row landing on
 *  the pane it is already on), and a refresh from there is a trail write out
 *  of an effect that had just read the census, which tears every reader of
 *  the trail. The alternative — refreshing from a non-relaying path — buys a
 *  rank nobody asked for at the price of a write per placement pass.
 *
 *  The store holds host+terminal keys and timestamps only; labels are joined
 *  live from the fleet index so nothing denormalizes.
 *
 *  Consumers:
 *  - ⌘K Recent ranks by max(visitedAt, serverActivityAt)
 *  - Ctrl+Tab cycles the active host's slice of this same list
 *
 *  Persistence is device-local (`localStorage`); visits never leave the
 *  browser. */

import {
  isEncodedHostKey,
  encodeHostKey,
  type HostKey,
} from "kolu-common/hostKey";
import { Result, Schema } from "effect";
import {
  TerminalIdSchema,
  type TerminalId,
} from "@kolu/terminal-vocab/terminalId";
import { type Accessor, createEffect, createSignal, untrack } from "solid-js";
import { createSharedRoot } from "../createSharedRoot";
import {
  defaultInvalidWarning,
  isSaneStamp,
  monotonicStamp,
  parseTolerantList,
  readWithFallback,
} from "../persistedPref";

/** Hard cap on the MRU — enough trail for Recent + Ctrl+Tab, bounded storage. */
export const VISIT_MRU_CAP = 50;

/** zod's `safeParse` in Effect terms — a `Result`, so a corrupt persisted row is
 *  a BRANCH (drop the row) rather than a throw at read time. */
const decodeTerminalId = Schema.decodeUnknownResult(TerminalIdSchema);

export type VisitEntry = {
  /** Canonical host wire key (`encodeHostKey`). */
  hostKey: string;
  terminalId: TerminalId;
  visitedAt: number;
};

function isVisitEntry(v: unknown, now: number): v is VisitEntry {
  if (v === null || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (typeof o.hostKey !== "string" || !isEncodedHostKey(o.hostKey))
    return false;
  if (typeof o.terminalId !== "string") return false;
  if (Result.isFailure(decodeTerminalId(o.terminalId))) return false;
  if (!isSaneStamp(o.visitedAt, now)) return false;
  return true;
}

/**
 * Validate persisted JSON. Well-formed entries are kept; corrupt rows and
 * duplicates are dropped — the shared {@link parseTolerantList} cassette, so the
 * "how a persisted list degrades" policy is spelled once for both trails. Throws
 * only when the top-level value is not an array, so {@link persistedPref} can
 * fall back to [].
 */
export function parseVisitList(
  raw: string,
  now: number = Date.now(),
): VisitEntry[] {
  return parseTolerantList<VisitEntry>(
    raw,
    "visit recency",
    (item) =>
      isVisitEntry(item, now)
        ? {
            hostKey: item.hostKey,
            terminalId: item.terminalId,
            visitedAt: item.visitedAt,
          }
        : undefined,
    (e) => visitLiveKey(e.hostKey, e.terminalId),
    VISIT_MRU_CAP,
  );
}

/** Upsert one visit to the front of the MRU, dedupe by (hostKey, terminalId),
 *  drop this host's `dead` ids, cap length. Timestamps are forced strictly
 *  monotonic so same-ms activations still rank later-before-earlier. Pure —
 *  unit-tested without Solid.
 *
 *  `dead` is the PRUNE, carried by the gesture that writes rather than applied
 *  at the persistence boundary, which cannot know liveness for a host that is
 *  offline and would throw away real history. Without it the 50 slots fill
 *  with killed terminals — each kill leaves the most RECENT entry, which holds
 *  a slot ahead of older live ones — and a browser's long-lived tiles lose
 *  their stamps after about that many open-visit-kill cycles. They read as
 *  never visited then, which is Ctrl+Tab's order, the palette's `rankOf`
 *  tie-break, the no-query Enter target and the Recent band's reserved seat.
 *  Host-scoped, because an id is only dead on the host that lost it. */
export function upsertVisit(
  prev: readonly VisitEntry[],
  hostKey: string,
  terminalId: TerminalId,
  visitedAt: number,
  dead: readonly TerminalId[] = [],
  cap: number = VISIT_MRU_CAP,
): VisitEntry[] {
  const gone = new Set(dead);
  const rest = prev.filter(
    (e) =>
      e.hostKey !== hostKey ||
      (e.terminalId !== terminalId && !gone.has(e.terminalId)),
  );
  const at = monotonicStamp(rest, visitedAt, (e) => e.visitedAt);
  const next: VisitEntry = { hostKey, terminalId, visitedAt: at };
  return [next, ...rest].slice(0, cap);
}

/** Drop all visits for one host (close-all / host reset). */
export function clearHostVisits(
  prev: readonly VisitEntry[],
  hostKey: string,
): VisitEntry[] {
  return prev.filter((e) => e.hostKey !== hostKey);
}

/** Active-host visit ids (most-recent first) for Ctrl+Tab / WebGL budget. */
export function mruIdsForHost(
  visits: readonly VisitEntry[],
  hostKey: string,
): TerminalId[] {
  return visits.filter((e) => e.hostKey === hostKey).map((e) => e.terminalId);
}

/** Look up a stored visit timestamp (0 if never visited). Trail-only — ranking
 *  policy lives next to the palette. */
export function visitedAtOf(
  visits: readonly VisitEntry[],
  hostKey: string,
  terminalId: TerminalId,
): number {
  return (
    visits.find((e) => e.hostKey === hostKey && e.terminalId === terminalId)
      ?.visitedAt ?? 0
  );
}

export function visitLiveKey(hostKey: string, terminalId: TerminalId): string {
  return `${hostKey}\0${terminalId}`;
}

const STORAGE_KEY = "kolu-visit-recency";

/** THE TRAIL'S DERIVED HALF. A landing the user did not make — this browser's
 *  boot pick, and the survivor an auto-switch hands a departing tile's slot to
 *  — is a FOLD over the host's focus fact (`hostScope/createViewState`'s
 *  `derivedLandings`), not a write: writing it meant an effect whose compute
 *  had just read the terminal census wrote the very list that census's readers
 *  fold with it, and every one of them ran twice for one change.
 *
 *  Every live host scope joins its own fold here, keyed by encoded host.
 *  STATE, not a plain map: the trail's readers (the persistence effect below,
 *  and every palette/⌃⇥ read) must be TOLD when a host's fold joins or
 *  leaves, and a map mutated behind their backs tells a reader that already
 *  ran nothing at all — a second host's landings would then never reach the
 *  disk, and the next boot would rank its tiles as if that host had never
 *  been opened. Copy-on-write, so the join answers a new list only when
 *  membership actually moves (a pool is a handful of hosts).
 *
 *  A reader of {@link VisitRecencyApi.visits} therefore depends on which
 *  hosts are joined as well as on what each one folded: a scope born after
 *  that reader last ran wakes it. A graph with no host scopes in it (a unit
 *  test of the palette's ranking) answers the written trail alone. */
const [landingFolds, setLandingFolds] = createSignal<
  ReadonlyMap<string, Accessor<readonly VisitEntry[]>>
>(new Map());

/** Join a host's folded landings to the trail for as long as the caller's
 *  owner lives; the returned cleanup drops it again. Register it from
 *  `onSettled` — writing this registry from a keyed root's build is
 *  `REACTIVE_WRITE_IN_OWNED_SCOPE`, and the callback's RETURN is the
 *  cleanup that owner disposal runs. */
export function joinDerivedLandings(
  hostKey: string,
  fold: Accessor<readonly VisitEntry[]>,
): () => void {
  setLandingFolds((prev) => new Map(prev).set(hostKey, fold));
  return () =>
    setLandingFolds((prev) => {
      const next = new Map(prev);
      next.delete(hostKey);
      return next;
    });
}


/** The written half as the last session left it on disk. A corrupt or absent
 *  value floors to an empty trail, with the same warning every pref gives. */
function hydrateVisits(): VisitEntry[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return [];
  return readWithFallback(
    raw,
    parseVisitList,
    [],
    defaultInvalidWarning(STORAGE_KEY, []),
  );
}

/** The written trail and the derived landings as ONE list: one entry per
 *  (host, terminal), the newer stamp winning — a gesture on a tile the
 *  derivation had already landed on is the same visit, said twice — most
 *  recent first, capped. Pure.
 *
 *  A DERIVED landing leads a tie, which the millisecond clock produces often
 *  enough to matter: it is the landing that is happening NOW, and the written
 *  entry it ties with is one this browser already had. `sort` is stable, so
 *  listing the folds first is the whole of that rule. */
export function mergeVisits(
  written: readonly VisitEntry[],
  derived: readonly VisitEntry[],
  cap: number = VISIT_MRU_CAP,
): VisitEntry[] {
  if (derived.length === 0) return [...written];
  const best = new Map<string, VisitEntry>();
  for (const entry of [...derived, ...written]) {
    const key = visitLiveKey(entry.hostKey, entry.terminalId);
    const held = best.get(key);
    if (held === undefined || entry.visitedAt > held.visitedAt)
      best.set(key, entry);
  }
  return [...best.values()]
    .sort((a, b) => b.visitedAt - a.visitedAt)
    .slice(0, cap);
}

/** What one activation writes: when it happened, and which of this host's
 *  trailed ids are gone. The caller samples `dead` — it is the only layer
 *  that can ask the live census without subscribing a write verb to it. */
export type NoteVisitOptions = {
  at?: number;
  dead?: readonly TerminalId[];
};

export type VisitRecencyApi = {
  /** The cross-host trail: the GESTURES this browser wrote, merged with the
   *  landings the hosts' derivations folded (see {@link lendDerivedLandings}).
   *  A kill writes nothing of its own: a dead id is dropped where the trail is
   *  READ (`hostScope/createViewState.mruOrder` narrows it to the host's live
   *  census, and the fold drops what the census no longer lists), and PRUNED
   *  from storage by the next gesture on that host, which carries the dead ids
   *  it saw ({@link upsertVisit}'s `dead`) — so the {@link VISIT_MRU_CAP}
   *  slots hold live history rather than the last 50 terminals to die. */
  visits: Accessor<VisitEntry[]>;
  noteVisit: (
    host: HostKey,
    terminalId: TerminalId,
    opts?: NoteVisitOptions,
  ) => void;
  clearHost: (host: HostKey) => void;
  mruForHost: (host: HostKey) => TerminalId[];
  /** The newest stamp the WRITTEN half carries — the last reading of the
   *  clock this browser took at a handler. A host's fold ranks its derived
   *  landings above it without reading a clock of its own (see
   *  `hostScope/createViewState`'s `derivedLandings`). */
  writtenCeiling: Accessor<number>;
};

/** App-lifetime visit store. */
export const useVisitRecency = createSharedRoot((): VisitRecencyApi => {
  // ONE AUTHOR FOR THE KEY. The whole trail is what the next boot reads, so
  // the MERGED list is what goes to storage — hydrated here by hand rather
  // than through `persistedPref`, because a pref would persist the written
  // half to the same key on its own storage effect and the two writers would
  // then be ordered only by which effect was created first.
  const [written, setWritten] = createSignal<VisitEntry[]>(hydrateVisits());
  /** The one trail, merged AT THE READ rather than cached in a memo of its
   *  own: the merge is a fold over at most {@link VISIT_MRU_CAP} entries, and
   *  a node of its own would buy nothing but a second place for the trail to
   *  live. The join over the registry has no node of its own for the same
   *  reason, and for one more: the edge that would invalidate such a memo is
   *  the scopes index — the keyed root the registry is written from, which
   *  reading there would re-enter. Every reader tracks the written half, the
   *  registry of joined folds and each fold in it, so a host scope born later
   *  wakes the readers that already ran. */
  const visits = (): VisitEntry[] =>
    mergeVisits(
      written(),
      [...landingFolds().values()].flatMap((fold) => fold()),
    );

  // An effect, and one that writes NO reactive state: `localStorage` is not a
  // node in the graph, so a landing the fold recorded reaches the disk with
  // nothing re-running for it.
  createEffect(visits, (entries) => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  });

  const writtenCeiling = (): number => written()[0]?.visitedAt ?? 0;

  function noteVisit(
    host: HostKey,
    terminalId: TerminalId,
    opts: NoteVisitOptions = {},
  ): void {
    // THE CLOCK IS READ HERE, in the handler whose gesture caused the visit,
    // and floored above the WHOLE trail — the derived half included, because
    // a fold ranks its landings above the newest written stamp it can see
    // and a gesture made after one of those must still outrank it. Sampled:
    // a write verb may not subscribe its caller to the trail.
    const ceiling = untrack(visits)[0]?.visitedAt ?? 0;
    setWritten((prev) =>
      upsertVisit(
        prev,
        encodeHostKey(host),
        terminalId,
        opts.at ?? Math.max(Date.now(), ceiling + 1),
        opts.dead,
      ),
    );
  }

  function clearHost(host: HostKey): void {
    setWritten((prev) => clearHostVisits(prev, encodeHostKey(host)));
  }

  function mruForHost(host: HostKey): TerminalId[] {
    return mruIdsForHost(visits(), encodeHostKey(host));
  }

  return {
    visits,
    noteVisit,
    clearHost,
    mruForHost,
    writtenCeiling,
  };
});

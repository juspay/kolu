/** Client-side host switch trail — "which host did the USER just switch to?"
 *
 *  The host-level twin of {@link ../terminal/visitRecency}: that trail answers
 *  "which TERMINAL did the user just activate?"; this one answers it for
 *  machines, so ⌘⇧H opens HIGHLIGHTED on the host you came from and Enter
 *  toggles back — the same gesture, one kind up. Both feed the ONE selection
 *  policy in `palette/rootIndex.defaultSelectionIndex`.
 *
 *  It decides the HIGHLIGHT, not the order: the Hosts list itself keeps pool
 *  order, because a machine list that reshuffles under the cursor is
 *  unlearnable — the same reason the dock stopped sorting on a clock (#2141).
 *
 *  TRAIL-ONLY, like its sibling: what a host row's stamp *means* to the palette
 *  — the ranking policy — lives at the call site, not behind this store's
 *  socket, which would drag the persistence module along every time that
 *  question moves. Publishing a LOOKUP is not publishing a policy, which is
 *  exactly what `visitRecency` already demonstrates with `visitedAtOf`; see
 *  {@link switchedAtOf} below.
 *
 *  Persistence is per TAB (`sessionStorage`), matching the `activeHost` pref
 *  this trail shadows: two tabs view two different hosts, so a shared trail
 *  would let one tab's switch decide the other tab's toggle target. */

import { isEncodedHostKey } from "kolu-common/hostKey";
import { type Accessor, createMemo, createRoot, onCleanup } from "solid-js";
import {
  defaultInvalidWarning,
  isSaneStamp,
  monotonicStamp,
  parseTolerantList,
  persistedPref,
} from "../persistedPref";
import { encBootHost } from "../wire";
import { onHostSeated } from "./hostSeat";

/** Hard cap on the trail — a pool is a handful of hosts; this only bounds a
 *  corrupt or long-lived list. */
export const HOST_MRU_CAP = 20;

export type HostVisit = {
  /** Canonical host wire key (`encodeHostKey`). */
  hostKey: string;
  /** Wall clock of the switch, in the SAME unit a terminal visit carries. */
  switchedAt: number;
};

/** Move `hostKey` to the front, deduped and capped, on the shared strictly-
 *  monotonic clock ({@link monotonicStamp}).
 *
 *  Already at the front → returns `prev` UNCHANGED, identity and all. Nothing
 *  about the trail differs, and preserving identity lets Solid's `===` equality
 *  swallow the write: no re-stamp, no re-serialize, no `sessionStorage.setItem`,
 *  no downstream recompute. That case is not hypothetical — it is every page
 *  load (the recording effect runs immediately, on a host already at the head)
 *  and every re-assertion of the host you are already on.
 *
 *  Pure — unit-tested without Solid. */
export function promoteHost(
  prev: readonly HostVisit[],
  hostKey: string,
  at: number,
  cap: number = HOST_MRU_CAP,
): readonly HostVisit[] {
  if (prev[0]?.hostKey === hostKey) return prev;
  const rest = prev.filter((e) => e.hostKey !== hostKey);
  const switchedAt = monotonicStamp(rest, at, (e) => e.switchedAt);
  return [{ hostKey, switchedAt }, ...rest].slice(0, cap);
}

/** When YOU last switched to this host (0 = never). The mirror of
 *  `visitRecency`'s `visitedAtOf`; both trails publish their own lookup.
 *
 *  It used to live in `palette/fleetActions` as `hostVisitedAt`, beside
 *  `hostRankScore`/`terminalRankScore` — and it earned that home while it was a
 *  ranking POLICY. #2141 deleted the policy (a host's warmth degenerates to its
 *  visit stamp), leaving a bare `find` over this store's own entries sitting in
 *  a palette module while its identical twin sat inside its store. One question,
 *  two homes; the asymmetry was the tell. */
export function switchedAtOf(
  mru: readonly HostVisit[],
  hostKey: string,
): number {
  return mru.find((e) => e.hostKey === hostKey)?.switchedAt ?? 0;
}

function isHostVisit(v: unknown, now: number): v is HostVisit {
  if (v === null || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (typeof o.hostKey !== "string" || !isEncodedHostKey(o.hostKey))
    return false;
  if (!isSaneStamp(o.switchedAt, now)) return false;
  return true;
}

/** Validate the persisted JSON. Well-formed entries are kept; corrupt entries
 *  and duplicates are dropped — the shared {@link parseTolerantList} cassette,
 *  so both trails degrade the same way. Throws only when the top-level value is
 *  not an array, so {@link persistedPref} can fall back to []. */
export function parseHostMru(
  raw: string,
  now: number = Date.now(),
): HostVisit[] {
  return parseTolerantList<HostVisit>(
    raw,
    "host recency",
    (item) =>
      isHostVisit(item, now)
        ? { hostKey: item.hostKey, switchedAt: item.switchedAt }
        : undefined,
    (e) => e.hostKey,
    HOST_MRU_CAP,
  );
}

const STORAGE_KEY = "kolu-host-recency";

/** Build one host trail — the trail accessor itself, nothing wrapped around it.
 *  Exported apart from the app-lifetime instance below so a test can stand up a
 *  FRESH trail per case instead of driving (and undoing) a shared singleton. */
export function createHostRecency(): Accessor<readonly HostVisit[]> {
  const [mru, setMru] = persistedPref<readonly HostVisit[]>({
    name: STORAGE_KEY,
    fallback: [],
    parse: parseHostMru,
    serialize: (v) => JSON.stringify(v),
    storage: sessionStorage,
    onInvalid: defaultInvalidWarning(STORAGE_KEY, []),
  });

  // THE BOOT HOST — the host this tab was ALREADY SEATED ON, which no seat
  // ever announced — is folded in, not written: a write at construction is a
  // write inside an owned scope, which Solid 2 refuses. Its stamp is the
  // moment the trail was built, and the fold is a no-op from the instant the
  // stored trail (or a later switch) carries that host itself, so the entry
  // never re-promotes and the accessor keeps its identity across unrelated
  // ticks.
  //
  // {@link encBootHost}, NOT `encActiveHost()`: the active host is a persisted
  // pref, and its accessor answers the FALLBACK (`local`) until hydration
  // lands on the next flush, so reading it here would fold a boot visit for
  // the wrong host in every tab stored on a remote one — and since hydration
  // writes the signal without passing the seat, nothing would ever record the
  // real one. `encBootHost` is what the stored string parsed to.
  const bootHost = encBootHost;
  const bootAt = Date.now();

  // EVERY LATER SWITCH is recorded WHERE THE HOST IS SEATED (`wire.ts`'s
  // `seatActiveHost` → {@link onHostSeated}), in the same synchronous frame as
  // the active-host write. Not an effect keyed on the active host: the
  // palette's root index folds BOTH legs of one switch in a single memo — the
  // active host and, through `hostRootActions`, this trail
  // (`commands.tsx:254-256` → `palette/hostActions.ts:39`). Relayed from an
  // effect, that memo answers once for the new host with the STALE trail, so
  // ⌘⇧H's default highlight paints the wrong row under the cursor at the
  // moment the chord is being pressed. Written at the seat, both legs change
  // before any reader runs.
  //
  // The seat announces only a real host CHANGE (it compares encoded keys), so
  // the membership reconcile's fresh-but-equal `HostKey` write still stamps
  // nothing. `Date.now()` is what the trail means by "when", taken at the
  // switch.
  // `onCleanup`, not `onSettled`: a switch can land in the flush this trail is
  // built in, and a seat handler registered after it would miss that stamp.
  //
  // PROMOTED OVER THE TRAIL AS IT IS SHOWN — the boot visit folded in — so the
  // switch is stamped strictly after every visit the palette ranks, the boot
  // one included. Over the stored trail alone the boot visit was invisible to
  // `monotonicStamp`: a first switch in the boot visit's own millisecond (a
  // fast host) took the same stamp, and ⌘⇧H could not tell the two apart. The
  // boot visit is WRITTEN here, at the first switch, which is a seat and not
  // construction; from then on the fold below is a no-op.
  onCleanup(
    onHostSeated((hostKey) => {
      const at = Date.now();
      setMru((prev) => promoteHost(withBoot(prev), hostKey, at));
    }),
  );

  /** The trail with the boot visit folded in, when the trail does not carry
   *  that host itself. BY STAMP, not at the front: the trail is ordered
   *  newest-first, and the boot visit is only the newest until the first
   *  switch moves past it. */
  function withBoot(trail: readonly HostVisit[]): readonly HostVisit[] {
    if (switchedAtOf(trail, bootHost) !== 0) return trail;
    const boot: HostVisit = { hostKey: bootHost, switchedAt: bootAt };
    const older = trail.findIndex((e) => e.switchedAt < bootAt);
    const merged =
      older === -1
        ? [...trail, boot]
        : [...trail.slice(0, older), boot, ...trail.slice(older)];
    return merged.slice(0, HOST_MRU_CAP);
  }

  return createMemo(() => withBoot(mru()), { name: "hostRecency" });
}

/** App-lifetime host trail. EAGER — a module-scope `createRoot`, exactly like
 *  `wire.encActiveHost` / `wire.groundedActiveHost`, and like `wire.activeHost`
 *  itself (a module-scope `sessionStorage` pref, which is the precedent this
 *  follows). Importing the module IS the start, so no consumer holds a boot
 *  wire: a lazily-built trail would miss every switch made before the first
 *  palette read and land ⌘⇧H on a wrong-but-plausible row, with no error to
 *  notice. */
export const hostRecency: Accessor<readonly HostVisit[]> =
  createRoot(createHostRecency);

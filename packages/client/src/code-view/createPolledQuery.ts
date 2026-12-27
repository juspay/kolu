/**
 * `createPolledQuery` — the CLIENT half of pulse-then-requery.
 *
 * The Code tab used to read fs/git state off `koluSurface`'s value-bearing
 * streams (`app.streams.gitStatus.use(...)` etc.): the server pushed the whole
 * status / diff / file-list / file-content on every change. `padiSurface`
 * splits that in two — a value-bearing PULSE stream that carries only a `{seq}`
 * distinguisher (`subscribeRepoChange` / `subscribeFileChange`), and a
 * request/response PROCEDURE that returns the data (`git.getStatus`,
 * `fs.listAll`, …). This helper stitches them back into the SAME reactive shape
 * a stream `.use(...)` exposed, so the Code tab's consumers change minimally.
 *
 * Behaviour, per the W1.R4 plan (push → pulse-then-requery, UX byte-identical
 * bar imperceptible extra latency):
 *
 *   - subscribe the padi pulse stream keyed off the query input (idle — no
 *     subscription, no query — when the input is `null`, exactly like
 *     `.use(() => cond ? input : null)`);
 *   - REQUERY the procedure on EVERY pulse frame the stream yields. `rawStream`
 *     calls `onItem` per frame with NO reconcile dedup, so this covers the
 *     initial snapshot frame (the first read), each on-disk change, AND the
 *     fresh snapshot frame a `STREAM_RETRY` reconnect re-subscribe yields — even
 *     when its `{seq}` restarts at a value the last frame already had (which a
 *     reconciled `.use()` would silently swallow). That is the value stream's
 *     reconnect-refresh, preserved without a skip-the-first-frame dance;
 *   - a requery updates the value IN PLACE (no blank), so a change never flashes
 *     the tree empty. What a reader sees is decided by the STAMP the answer
 *     carries, not by a reset write: a key there is no answer for is
 *     blank and `pending` from the instant the input is written (the transient
 *     the #818 pending-gate is written against), and a key still answered
 *     for — the input moved away and came BACK with no landing in between,
 *     a bare host switch and back, a pause and resume — keeps that answer and
 *     refreshes it from the pulse's first frame. A key whose last answer was a
 *     FAILURE keeps that too: `error()` stands again with `pending() === false`,
 *     which is the leg that paints (the error panel). The key is value-deduped
 *     over (input, host), so a fresh-reference-but-equal-value input on the same
 *     host re-issues nothing at all (a #1714-class trap, armed since #1652,
 *     closed here). Holding a stamped answer — value or failure — is where this
 *     differs from master, which blanked both on every re-key: see `shownKey`
 *     below.
 *
 * THE ANSWER IS ONE VALUE, NOT A STORE, and that is a dependency-width fact.
 * Published through a reconciled store, every index and every leaf a reader
 * touched was a source of its own: a repository's 2,000-path listing made
 * `CodeTab`'s `treeInventory` a 2,001-source memo and a branch's few hundred
 * changed files made `treeGitStatus` a four-figure one, both of which Solid's
 * development build judges `WIDE_SCOPE_DEPS` — and nothing downstream
 * ever read a leaf, since every consumer rebuilds a whole list from the whole
 * answer. As a value it is ONE source at any size. What the store did buy is
 * kept by `framesEqual` (`@kolu/surface/solid`, the comparator the framework's
 * own subscriptions run the change-iff-fired law on): a re-read that produced
 * the content already published leaves the held answer — the same reference —
 * standing, so a watcher pulse that changed nothing wakes nobody. A change
 * mints a fresh reference by construction, which is what the reference-equality
 * memos downstream of the tree are written against.
 *
 * WHAT IT RETURNS IS ONE ACCESSOR OF ONE VALUE — a {@link QueryReading}: the
 * value, whether it is still to answer, the failure that answered instead,
 * and whether the pulse has ended, minted together by one memo. ONE value
 * because Solid counts SUBSCRIPTIONS, not distinct sources: a scope that
 * asked a query for its value and then for its readiness would hold it twice
 * whenever another scope subscribed in between. A reader of the reading holds
 * one subscription however many of its fields it uses, and hears of it only
 * when a field moves (`sameFields`).
 *
 * The blank-on-host-switch above is the STANDALONE behavior (`active` defaults to
 * always-on). For the Code tab, `hostCodeTab` instead builds ONE instance per host
 * inside its `scopedByEntry` owner and wires the `active` gate, so a host switch
 * PAUSES the leaving host's query (value held) and RESUMES the arriving host's from its
 * retained value with no blank — padi W9's instant switch-back, by ownership. See the
 * `active` config field.
 */

import type { Effect } from "effect";
import { pollOnChange } from "@kolu/surface/poll-on-change";
import {
  framesEqual,
  type StreamingProcedure,
  wireSubscriptionError,
} from "@kolu/surface/solid";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  untrack,
} from "solid-js";
import { runActionPromise } from "../runAction";
import { sameFields } from "../sameItems";

/** WHAT A QUERY ANSWERS NOW, as one value. Every field is derived against the
 *  key the query answers for (`createPolledQuery`'s `shownKey`), so they can
 *  never disagree with one another. */
export interface QueryReading<Result> {
  /** The answer to the standing key, or `undefined` while there is none. */
  readonly value: Result | undefined;
  /** Still to answer: no value and no failure stands for the key. */
  readonly pending: boolean;
  /** The failure that answered the standing key instead of a value. */
  readonly error: Error | undefined;
  /** The key's pulse ended on its own (a typed end, never an abort). */
  readonly complete: boolean;
}

export interface PolledQueryConfig<Input, PulseInput, Pulse, Result> {
  /** The query input; `null` = idle (no pulse subscription, no query). */
  input: Accessor<Input | null>;
  /** The active host's transport liveness (`() => padiMap.live()`) — gates the
   *  reconnect-window error swallow (a blip while the socket re-subscribes). Replaces
   *  the old whole-client `health().live` (the map has no single per-host client). */
  live: Accessor<boolean>;
  /** The pulse streaming procedure as a FACTORY re-derived at each (re)subscribe —
   *  `() => activePadiStreams.<pulse>.unenrolled`. A factory, not a pre-bound proc, so
   *  the live-refresh watcher follows the ACTIVE host: the effect re-runs on a host switch
   *  (via `pulseHost` below) and re-reads `activeHost()`, rebinding the pulse to the new host.
   *  A pre-bound proc pins the pulse to the MOUNT-TIME host forever (the boot-host-capture
   *  hazard — CodeTab mounts once), so a switched-to host's repo silently stops live-updating. */
  pulseProc: () => StreamingProcedure<PulseInput, Pulse>;
  /** The reactive host the pulse follows (`activeHost`). Folded into the effect's
   *  re-subscribe trigger so a BARE host switch (the same `input`/repoPath present on two
   *  hosts) still tears down the old host's pulse and opens the new host's — the common case
   *  (a switch changes the active terminal → `input`) is covered by `input` alone; this closes
   *  the identical-repoPath edge. */
  pulseHost?: Accessor<unknown>;
  /** Derive the pulse key from the query input. Kept separate so the pulse
   *  subscribes to only the change signal it needs (a repo, or a repo+file). */
  pulseInput: (input: Input) => PulseInput;
  /** (Re)invoke the padi procedure on each pulse frame — a DESCRIPTION, so a
   *  superseded read is torn down by interrupting its fiber rather than by a
   *  signal the caller had to remember to thread. `pollOnChange`'s own read seam
   *  stays `(signal) => Promise<T>` (locked decision 1 — it has non-Effect
   *  consumers), so the bridge is here, at one call site: the pulse's
   *  `AbortSignal` drives the run's interruption. */
  query: (input: Input) => Effect.Effect<Result, unknown>;
  /** Surface query (and pulse) failures — matches `.use(..., { onError })`. */
  onError?: (err: Error) => void;
  /** Classify an error as a BENIGN TRANSIENT to swallow while a value answers
   *  the key the read was issued under (no `error()`, no `onError`, value left
   *  as-is), like the reconnect-window swallow. With no value to keep, the
   *  error surfaces like any other: swallowed, it would leave the key `pending`
   *  forever — the endless "Loading…" of a file gone before its first read
   *  (#1668). The old koluSurface value stream simply stopped yielding when the
   *  viewed file was deleted mid-poll — it never surfaced an error;
   *  `codeQueries`' browse file-content read passes a file-gone predicate here
   *  so a delete-while-viewing keeps the last content until the selection
   *  changes, instead of flashing an ENOENT panel. */
  swallowError?: (err: Error) => boolean;
  /** Whether this query is the SHOWN one — its polling gate. Defaults to always-on
   *  (`() => true`), the standalone behavior. While `false` the query PAUSES: the pulse
   *  is torn down (no background polling) and the last value, error and `pending` are
   *  FROZEN. On re-activation it RESUMES: an input the held answer already covers keeps
   *  the held value (no blank) and the pulse refreshes it; one whose last answer FAILED
   *  re-shows that failure, settled, until the resumed pulse's first frame retires it;
   *  one never answered at all is blank and `pending` like any key with no
   *  stamped answer.
   *  A key change WHILE active obeys the same stamp rule, which is where this differs
   *  from master: master blanked value, error and pending on every re-key, so a round
   *  trip back to a key it had already answered blanked too, while here that key's
   *  answer still stands and is refreshed in place (`createPolledQuery.test.ts`'s
   *  round-trip case pins it).
   *  `hostCodeTab` wires this to `ctx.isActive` for per-host switch-back by ownership,
   *  and `codeQueries`' browse file-content read ANDs in whether a shown view is
   *  showing that pick — see their headers for the why. */
  active?: Accessor<boolean>;
  /** Run at the LANDING — on the read's own completion, with the answer it
   *  landed, BEFORE the flush that publishes it. A consumer that must act in
   *  the frame an answer arrives in (rather than one frame later, from an
   *  effect that read it) belongs here: every write Solid takes is staged
   *  until the flush, so inside this callback the answer is readable NOWHERE
   *  else — which is why it is handed over.
   *
   *  The Code tab's open controller is the one caller: an open raised while
   *  the listing was still pending is landed from here, so the inventory and
   *  the selection it decides share one frame (`codeQueries.ts`'s listings →
   *  `codeTabOpenController.ts`'s inventory seat). A failure is not an
   *  answer and does not call it. */
  onLanded?: (result: Result) => void;
}

export function createPolledQuery<Input, PulseInput, Pulse, Result>(
  config: PolledQueryConfig<Input, PulseInput, Pulse, Result>,
): Accessor<QueryReading<Result>> {
  const {
    input,
    live,
    pulseProc,
    pulseHost,
    pulseInput,
    query,
    onError,
    onLanded,
    swallowError,
    active = () => true,
  } = config;

  // THE VALUE AND THE KEY IT IS AN ANSWER TO, in one signal: a landing writes
  // both at once, so no reader can ever see one without the other. Everything
  // this primitive publishes is then DERIVED by comparing that stamp with the
  // standing input's — which is why an input change needs no reset write at
  // all, and why the reading's `value` and `pending` move in the SAME flush as
  // the input rather than one flush behind it (`EFFECT_RELAY_TEAR`: every memo
  // keyed on a query's value used to run once with the previous input's
  // answer and again after the poll's apply arm blanked it).
  //
  // ONE source for the whole answer, whatever its size (see the header), and
  // `framesEqual` is what a reconciled store's silence becomes here: a landing
  // whose content the standing answer already carries is not a change, so the
  // held answer — reference included — stands and nothing downstream re-runs.
  // The comparator is conservative, so the worst it can do is republish equal
  // content; it can never drop a real one.
  const [answer, setAnswer] = createSignal<{
    key: string;
    v: Result;
  } | null>(null, {
    name: "createPolledQuery.answer",
    equals: (a, b) =>
      a === b ||
      (a !== null && b !== null && a.key === b.key && framesEqual(a.v, b.v)),
  });
  // The failure that answered a key, stamped the same way: an error IS an
  // answer, so it ends `pending` for its own key and for no other.
  const [errored, setErrored] = createSignal<{
    key: string;
    error: Error;
  } | null>(null);
  // THE KEY THE LAST LANDING ANSWERED FOR, whichever channel carried it. Both
  // a value and a failure are answers, and they are held in two signals whose
  // stamps can differ (a landed key A, then a failed key B), so neither one on
  // its own says which answer is the standing one. This does, and it is what
  // a PAUSED query answers for: a query whose only answer was a failure stays
  // on that failure instead of falling back to blank-and-pending.
  const [settledKey, setSettledKey] = createSignal<string | null>(null);
  // Mirrors `createSubscription`'s typed-end fact: holds the key whose PULSE
  // stream (the thing that would ever tell this query to requery again) ended
  // normally — never an abort (an input change / teardown). It is what the
  // reading's `complete` answers from, so a consumer that asks sees the pulse
  // genuinely stopped rather than "not complete" forever.
  const [completedKey, setCompletedKey] = createSignal<string | null>(null);

  /** The ONE error sink for BOTH channels — the requery AND the pulse stream.
   *  Routing the pulse (watcher-install) failure here, not to a separate
   *  `onError`-only path, is the fix for the disjoint-channels bug: a persistent
   *  watcher failure (inotify ENOSPC) now sets `error()` + ends `pending()` so
   *  the Code tab shows a real error and un-sticks a pre-first-frame "Loading…",
   *  exactly as the old value stream did — the 4s toast alone left stale state
   *  forever. The two guards below are the two benign-transient carve-outs; a
   *  survivor sets `error()`, whose rising EDGE drives the single `onError`
   *  below, so the panel and the toast can never disagree.
   *
   *  The key is the one the READ was issued under, so a failure that outlives
   *  its input is simply not an answer to the standing one. */
  function surfaceError(key: string, raw: unknown): void {
    const err = raw instanceof Error ? raw : new Error(String(raw));
    // Reconnect-window blip: `rawStream`'s STREAM_RETRY re-subscribes and the
    // pulse re-fires `{seq:0}`, so a genuine persistent failure re-surfaces on
    // the next LIVE read — swallow here to keep a spurious flash off reconnect.
    if (!live()) return;
    // Caller-classified benign transient (e.g. the viewed file was deleted) —
    // benign only while a value answers this key, so there is something to
    // keep. Before the key's first landing a swallow would answer nothing and
    // leave it `pending` for good.
    if (answer()?.key === key && swallowError?.(err)) return;
    setErrored({ key, error: err });
    setSettledKey(key);
  }

  // The requery-per-pulse-frame loop (subscribe pulse → requery → emit, with
  // abort-supersede) is the framework-free `pollOnChange` core in `@kolu/surface`;
  // this file keeps only the Solid ergonomics that wrap it — the stamped value
  // landing, the derived `pending`/`error`/`complete`, and the #818/#1714
  // contract.
  // The core's in-flight requery is torn down through the pulse `signal` below
  // (aborted by the cleanup this effect RETURNS, on re-run and on dispose).

  // The input's VALUE identity — a canonical primitive key over (input, host).
  // An effect re-runs on every INVALIDATION of what its compute read, not on a
  // value change; the pre-fix compute `() => ({ i: input(), host })` returned a fresh
  // object each eval, so ANY incidental invalidation of `input`'s dependencies
  // (e.g. an upstream metadata reference tick) re-ran the blank + pulse
  // re-subscribe below even when repoPath/host were unchanged — the header's
  // "Only an INPUT change blanks" was unenforced convention (armed since #1652).
  // Keying the effect on this value-deduped memo enforces that contract: a
  // fresh-reference-but-equal-value input re-issues NOTHING, and the effect runs
  // only when the input VALUE or host actually changed. This is the consumer's
  // own reset semantics ("blank iff MY input changed"), NOT a second dedup gate on
  // the producer. The carried `i` rides along so the body keeps the live input
  // object for `pulseInput(i)` / `runQuery(i)`.
  const inputState = createMemo(
    () => {
      const i = input();
      const host = pulseHost?.();
      return { i, key: i === null ? null : JSON.stringify([i, host ?? null]) };
    },
    { equals: (a, b) => a.key === b.key },
  );

  /** THE GATE, AS ONE VALUE. It is other people's state (the Code view's is
   *  the set's `isActive`, its leases and the mode), and it has two readers
   *  here: the key below and the poll effect. Walked by the poll effect's own
   *  compute, a gate SOURCE that moved while the gate still answered the same
   *  re-ran that compute, and an effect's apply half runs on every run of its
   *  compute: the pulse was torn down and opened again, and an opened pulse
   *  yields its snapshot frame, which is a read from the server. As a memo
   *  the gate is walked here, once, and both readers hear of it only when its
   *  answer moves. */
  const isActive = createMemo(active, { name: "createPolledQuery.active" });

  /** THE KEY THE READING ANSWERS FOR — the standing input's while this query
   *  is the shown one, and the stamp of the LAST LANDING while it is PAUSED,
   *  whether that landing was a value or a failure. Pausing freezes what a
   *  background host publishes: its input can still tick (it reads shared
   *  state), and a switch-BACK must find the answer it had — the held value,
   *  or the failure that was the only answer this key ever got — not a blank
   *  the pause itself caused. */
  const shownKey = createMemo(
    (): string | null => (isActive() ? inputState().key : settledKey()),
    { name: "createPolledQuery.shownKey" },
  );

  /** THE READING: four fields, all derived against that key, by ONE memo that
   *  reads the key, the answer, the failure and the ended-pulse stamp once
   *  each. Gated on its fields, so a landing that changes none of them — the
   *  answer signal's own `framesEqual` gate keeps the held reference — tells
   *  a reader nothing.
   *
   *  An answer belongs to the key it was read for: the value while the stamp
   *  matches, nothing while it does not. So a new input is blank and `pending`
   *  from the instant it is written — no reset write, nothing for a reader to
   *  see one flush early — and a resume on an unchanged key is the held value
   *  with no blank, which is what `active` exists to protect (padi W9's
   *  instant switch-back). An idle input (`key === null`) answers nothing and
   *  stays `pending`, exactly as the idle blank used to.
   *
   *  THE RULE CUTS BOTH WAYS, and that is this primitive's one behaviour
   *  difference from master. The answer's stamp moves only on a landing and
   *  `errored` is retired only by one (see the landing below), so an input
   *  that goes A → B → A with no landing for B comes back to A's own answer,
   *  whichever answer that was. If A LANDED: `value` is it, `pending` is
   *  false, and `complete` is true again if A's pulse had already ended. If
   *  A FAILED: `error` is that failure again with `pending` false — the
   *  field that PAINTS, since the error panel reads it (`browseError`,
   *  `CodeTab.tsx`), where `complete` has no consumer at all. Master reset
   *  all four on every active run of the poll effect, so it blanked on the way
   *  back and showed one "Loading…" frame before re-answering the same bytes
   *  or re-raising the same failure. Both are honest — an answer to A is still
   *  an answer to A, and the pulse's first frame refreshes it in place — and
   *  this one is a flash less. The one caveat: while the host's transport is
   *  down the `!live()` swallow leaves the held answer standing with no error
   *  and `pending === false`, so a re-key cannot refresh it until the
   *  transport is back. The round-trip case in `createPolledQuery.test.ts`
   *  pins it. */
  const reading = createMemo(
    (): QueryReading<Result> => {
      const key = shownKey();
      const held = answer();
      const failure = errored();
      const completed = completedKey();
      return {
        value: key !== null && held?.key === key ? held.v : undefined,
        pending: key === null || (held?.key !== key && failure?.key !== key),
        error:
          failure !== null && failure.key === key ? failure.error : undefined,
        complete: key !== null && completed === key,
      };
    },
    { name: "createPolledQuery.reading", equals: sameFields },
  );

  createEffect(
    () => {
      const shown = isActive();
      const { i, key } = inputState();
      // Read once, without depending on them: the pulse stream and its input
      // are resolved for THIS run, and neither is a reason to tear the poll
      // down and re-subscribe.
      return {
        shown,
        i,
        key,
        pulse: untrack(pulseProc),
        pulseIn: i === null ? null : untrack(() => pulseInput(i)),
      };
    },
    ({ shown, i, key, pulse, pulseIn }) => {
      // The previous run's RETURNED cleanup (pulse abort) has already run.
      // While PAUSED (this host is not the shown one), the pulse is torn down
      // — no background polling — and the held answer keeps the value it carries,
      // stamped with the key it answers, for a later resume.
      // (The effect still re-runs when the ACTIVE host's `input` ticks while we are
      // paused, since `input` reads shared state; each such run is this same no-op.)
      if (!shown) {
        // The previous run's returned cleanup (below) has already fired, aborting its
        // `pollOnChange` signal — which tears down BOTH the pulse AND any in-flight
        // requery the core dispatched. That matters: a requery already dispatched would
        // otherwise land AFTER the switch and publish THIS now-background host's
        // answer off the NOW-active host's reactive reads (e.g. `BrowseFileDispatcher`'s
        // binary branch builds its URL from `activeHost()` AFTER its
        // `filePreviewTag` await — a cross-host mix). The stamped value stays
        // for the switch-BACK, so no late write. Nothing to do but hold.
        return;
      }

      // ACTIVE. THE ARM WRITES NOTHING: a changed key is already blank and
      // `pending` through the reading above, and an unchanged one — the
      // switch-BACK case — already answers with the value still held,
      // refreshed by the pulse's first frame. All that is left is to
      // subscribe the pulse and hand back its abort.
      if (i === null) {
        // Idle input: no pulse, no query. (`key` is null exactly when `i` is.)
        return;
      }
      // `key` is non-null exactly when `i` is (both derive from `input()` in
      // `inputState`), so past the guard above it is the canonical string to
      // stamp this run's answers under.
      const activeKey = key as string;
      // The pulse: an UNENROLLED STREAM_RETRY stream over the active host's link
      // (`activePadiStreams.<pulse>.unenrolled`). Each frame requeries; the
      // stream re-subscribes transparently on reconnect (STREAM_RETRY) and re-yields its
      // snapshot frame, so `runQuery` fires per frame INCLUDING each post-reconnect
      // snapshot — the value stream's reconnect-refresh, preserved. It aborts on the next
      // input change (the cleanup this effect returns). A pulse failure routes into the SAME
      // error/pending signals the requery does (via `surfaceError`), so a persistent
      // watcher failure (inotify ENOSPC) surfaces a real error state, not just a toast.
      // It is UNENROLLED (not the old whole-client `rawStream`) because the map has no
      // single per-host client to fold health into — and kolu ignores that fold anyway.
      const pulseCtl = new AbortController();
      // The framework-free `pollOnChange` core owns the loop (subscribe pulse →
      // requery per frame → abort-supersede → emit); this file supplies the query
      // and the Solid landing. The `pulseCtl` signal owns the whole poll's lifetime
      // — the RETURNED cleanup aborts it on every re-run and on owner dispose,
      // tearing down the pulse AND the in-flight requery.
      pollOnChange<PulseInput, Pulse, Result>({
        pulse,
        pulseInput: pulseIn as PulseInput,
        // THE bridge: the core hands a signal, the read is an Effect, and
        // `runActionPromise` makes the one drive the other — a superseded frame
        // really interrupts its in-flight read (running its finalizers) instead
        // of leaving a promise nobody awaits. Mirror image of the surface side's
        // `connectPollNode`, where an Effect's interruption drives a controller.
        query: (signal) => runActionPromise(query(i), signal),
        onResult: (result) => {
          // THE LANDING, which is the root fact this primitive exists to
          // publish — not a relay: it comes from the read's own completion, not
          // from an effect's frame. The answer and the key it answers are one
          // write, so `value` and `pending` cannot disagree, and a read that
          // produced the content already standing is no write at all (the
          // signal's own `framesEqual` gate) — which is what makes a requery an
          // update IN PLACE rather than a blank. A fresh answer retires the
          // failure that stood for this key.
          setAnswer({ key: activeKey, v: result });
          setSettledKey(activeKey);
          if (errored() !== null) setErrored(null);
          // And whoever must act in THIS frame acts here, with the answer in
          // hand: the writes above are staged until the flush, so a landing
          // read back from the graph would still be the previous one.
          onLanded?.(result);
        },
        onError: (err) => surfaceError(activeKey, err),
        // Normal completion — the pulse ended on its own (a typed end, e.g. the
        // host/entry left membership). Mirrors `createSubscription`'s typed-end.
        onComplete: () => setCompletedKey(activeKey),
        signal: pulseCtl.signal,
      });
      // The poll's lifetime is this run's: the RETURNED cleanup aborts it on
      // every re-run and on owner dispose, tearing down the pulse AND the
      // in-flight requery.
      return () => pulseCtl.abort();
    },
    // An effect carries no compiler name, and this one is a relay suspect by
    // construction: it is the arm every query's pulse is subscribed from.
    { name: "createPolledQuery.poll" },
  );

  // Drive `onError` off the FAILURE ITSELF, not the reading's key-gated
  // `error`: that field is DERIVED through `shownKey()`, so it tracks the gate
  // and the standing input key as well as the failure — and an effect's apply
  // arm runs on every re-run of its COMPUTE, equal value or not. Wired there, one
  // standing failure therefore fires the callback again on every pause, every
  // resume and every re-key, so a single failed read raises a fresh toast on
  // each mode switch forever. `errored` moves only when a read fails or a
  // landing retires it: one surfaced failure, one call. The shared
  // `@kolu/surface/solid` helper does the edge wiring (the one `createSubscription`
  // uses internally), so this file can't drift from it.
  if (onError)
    wireSubscriptionError({ error: () => errored()?.error }, onError);

  return reading;
}

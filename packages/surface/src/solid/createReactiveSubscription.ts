/**
 * SolidJS primitive for consuming streams whose **input parameters** are
 * reactive — i.e., the subscription must tear down and re-establish whenever the
 * input changes, not just when the consuming component unmounts.
 *
 * Use this when the upstream stream depends on an input that the user can
 * change (selected file, active git mode, etc.). For static-input streams
 * use `createSubscription` — cheaper, simpler.
 *
 * Lifecycle: every input change tears the previous subscription down (the effect's
 * RETURNED cleanup, which Solid runs before the next effect run and on disposal),
 * which INTERRUPTS its fiber (the server tears down through the stream's own
 * finalizers), then opens a fresh one. Every fact is published STAMPED with the
 * input it answers for and the exposed `Subscription<T>` derives its four faces
 * against the standing input: the latest value that input's subscription
 * yielded, and `pending()` true between the input change and the first new
 * yield — with no reset write for a reader to see.
 */

import type { Stream } from "effect";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  createStore,
  getOwner,
} from "solid-js";
import {
  createUpdatedTracker,
  noLifetimeRefusal,
  type Subscription,
  wireSubscriptionError,
} from "./createSubscription";
import { runStreamScoped } from "../runStream";
import { writeWrappedValue } from "./writeValue";

export interface ReactiveSubscriptionOptions {
  onError?: (err: Error) => void;
}

/** `arrayKey` is the member's DECLARED array identity (see `./writeValue.ts`),
 *  and it is spelled INLINE here rather than as a named type extending
 *  {@link ReactiveSubscriptionOptions}, because the widening has exactly one call
 *  site and a name for it would be a concept nothing else can use.
 *
 *  It stays OFF `ReactiveSubscriptionOptions` — the type `useStream` and
 *  `BoundStream.use` expose to a call site — because the answer belongs to the
 *  member's definition, not to whoever happens to be reading it; `useStream`
 *  threads it from the descriptor, so no `.use()` caller can spell it, override
 *  it, or disagree with another about it. A caller driving a RAW stream through
 *  this primitive has no descriptor to inherit from and is itself the declaration
 *  site, which is why it is spellable at this layer at all. */
export function createReactiveSubscription<I, T>(
  inputFn: () => I | null,
  factory: (input: I) => Stream.Stream<T, unknown>,
  options?: ReactiveSubscriptionOptions & { arrayKey?: string },
): Subscription<T> {
  // This primitive's lifetime is the creating OWNER's and has no second
  // spelling: the effect below opens each input's fiber and its RETURNED
  // cleanup interrupts it, so an ownerless call would mint an effect nothing
  // disposes (Solid names it `NO_OWNER_EFFECT` and warns) over a fiber nothing
  // can interrupt — the wire subscription stays open for the life of the page.
  // Refused rather than leaked, like `createSubscription`'s own no-lifetime
  // case — and in those same words, through the one helper shared with
  // `createSubscription`, `useCell`, `useCollection` and `useEvent`.
  // (`client.rawStream` refuses too, in its own words: its advice names the
  // un-enrolled escape hatch this primitive has no equivalent of.) `useStream`
  // and the bound `.use()` hooks reach this primitive and carry the requirement
  // with it; none of them exposes a `signal`, so the advice offers none.
  if (!getOwner())
    throw noLifetimeRefusal({
      name: "createReactiveSubscription",
      acceptsSignal: false,
    });
  const [store, setStore] = createStore<{ v: T | undefined }>({ v: undefined });

  /** THE INPUT A PUBLISHED FACT ANSWERS FOR, as a SERIAL NUMBER: one per input
   *  change, so it is an identity no two runs share — the stamp every fact
   *  below carries, and the key the four faces are derived against. The
   *  effect's compute is this memo rather than `inputFn` itself, so the stamp
   *  the faces read is the very one the running fiber was opened with. The
   *  count is folded from the memo's own prior value, so the memo stays a pure
   *  function of its tracked read and its last result — the shape
   *  `TerminalPeek`'s hand-over count already has.
   *
   *  A NUMBER beside the input, not the memo's own object, is what a frame
   *  stamps a fact with. THE FACT: when a source's first frame is ready
   *  synchronously on subscribe, a reader folding this input with the value
   *  gets two passes per input change — pending, then ready — whichever stamp
   *  is used, and Solid reports that residue (`info`, then `warn` at the
   *  third). Both call sites are wire streams whose first frame is never
   *  synchronous (`surfaceClient.ts`'s stream, `palette/fleetTerminals.ts`),
   *  so no reader here pays it, and the judges fail loudly if one ever does.
   *  The serial is minted by the memo and only ever compared. */
  const stamp = createMemo<{ i: I | null; seq: number }>((prev) => ({
    i: inputFn(),
    seq: (prev?.seq ?? 0) + 1,
  }));

  const [framed, setFramed] = createSignal(-1);
  const [failed, setFailed] = createSignal<{
    readonly seq: number;
    readonly error: Error;
  } | null>(null);
  const [ended, setEnded] = createSignal(-1);

  // The change-iff-fired half of the Dynamic — the ONE law shared with
  // `createSubscription` via `createUpdatedTracker`. A fresh input opens a fresh
  // subscription, so the tracker is `reset()` when the input changes — the new
  // input's first frame is a value, not a change.
  const tracker = createUpdatedTracker<T>();

  /** THE FOUR FACES, all derived against the standing input's stamp.
   *
   *  A fact belongs to the input it was read for: the value while the stamp
   *  matches, nothing while it does not. So a new input publishes no value, no
   *  error, `pending`, not complete from the instant it is written — the state
   *  the prior reset arm used to write, now true without a write, so there is
   *  no pass in which a reader folding this subscription's own INPUT with what
   *  it publishes sees the new input beside the prior input's value, and no
   *  arm relaying the input change into that reader.
   *
   *  `complete` is keyed the same way, for the reason the reset arm named: a
   *  fresh input opens a fresh iterator, so the PRIOR typed end no longer
   *  describes the current one. An idle input (`i === null`) opens nothing, so
   *  no fact ever carries its stamp: it reads blank and `pending`, exactly as
   *  the idle reset did. An input that returns to a value it held before gets a
   *  FRESH stamp — one serial per change — so it re-opens and re-answers rather
   *  than inheriting the earlier round's facts. */
  const value = (): T | undefined =>
    framed() === stamp().seq ? store.v : undefined;
  const pending = (): boolean => {
    const { seq } = stamp();
    return framed() !== seq && failed()?.seq !== seq && ended() !== seq;
  };
  const error = (): Error | undefined => {
    const failure = failed();
    return failure !== null && failure.seq === stamp().seq
      ? failure.error
      : undefined;
  };
  const complete = (): boolean => ended() === stamp().seq;

  createEffect(
    stamp,
    ({ i: input, seq }) => {
      // The CHANGE TRACKER is reset here, inline: it is plain closure state (no
      // signal, so nothing to relay), and the fresh fiber may deliver its first
      // frame in this same flush — that frame must meet an unseen tracker, or
      // `updated`/`changed` would report the new input's first value as a change
      // from the prior input's last one.
      tracker.reset();
      if (input === null) return;

      // The prior input's fiber was interrupted by the cleanup this effect RETURNED
      // on its previous run — Solid runs it BEFORE re-running the effect — so the two
      // subscriptions never overlap and a stale frame can never land under the fresh
      // input's stamp.
      return runStreamScoped<T>(factory(input), {
        // The store write and the stamp land in one synchronous handler, so they
        // share a flush (matching `createStreamLifecycle`): no consumer observes a
        // frame applied while the view still reads pending.
        onFrame: (item) => {
          tracker.noteFrame(item);
          writeWrappedValue(setStore, item, options?.arrayKey);
          setFramed(seq);
          // No clear-on-frame branch for the ERROR: a failure is the fiber's EXIT,
          // so no frame can follow one on the same subscription (see
          // `createSubscription`). Here a failure stops being published when the
          // INPUT changes — it is stamped with the input it answered for — which
          // is this primitive's own recovery point.
        },
        // Mirrors `createSubscription`'s typed-end handling: an interruption
        // (a superseding input, an unmount) reports nothing.
        onEnd: () => setEnded(seq),
        onFailure: (err) => setFailed({ seq, error: err }),
      });
    },
    { name: "reactiveSubscriptionInput" },
  );

  const sub = Object.assign(value as Accessor<T | undefined>, {
    error,
    pending,
    complete,
    updated: tracker.updated,
    changed: tracker.changed,
  }) as Subscription<T>;

  // Route `onError` through the SAME EDGE effect every other subscription uses, by
  // CALLING it rather than by restating it: driving the callback off the `error()`
  // LEVEL is what keeps the two error channels from disagreeing — the property
  // `client.health()` relies on. Whatever drops `error()` (here, an input change,
  // which re-stamps the key the failure is matched against) drops the callback's
  // view with it, so a consumer wiring `onError → signal → render` cannot latch on
  // a failure the signal has already dropped (the #1564 latch, the reactive path's
  // copy of it).
  if (options?.onError) wireSubscriptionError(sub, options.onError);

  return sub;
}

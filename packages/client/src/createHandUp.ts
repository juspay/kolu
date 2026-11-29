/** A DERIVATION LENT UP TO MODULE STATE FOR THE LENGTH OF A MOUNT.
 *
 *  Some facts are a mounted view's to derive and another face's to read: is
 *  the composer's completion menu open, is the peek's terminal taking the
 *  keyboard, what reply did the open conversation finish on. The view hands
 *  up the DERIVATION and not a copy of its answer — a relayed value lands a
 *  flush behind the thing it is about, which is the very race a fact two
 *  components read exists to settle — and takes it back when it goes.
 *
 *  Three rules, written once here because each is Solid 2's and not a policy
 *  of whatever is being lent:
 *
 *   - BOXED. `createSignal`'s function form is a writable memo, so an
 *     accessor has to be carried as a value rather than held as one.
 *   - REGISTERED FROM `onSettled` under the lender's own owner, never from
 *     its body: this is module state another face reads, and the settle runs
 *     inside the same flush the body does, so no reader waits a frame for it.
 *   - TAKEN BACK BY IDENTITY. The cleanup drops only the caller's OWN
 *     reading: a view replaced by the next one settles its hand-up before the
 *     old one's cleanup runs, and a blind clear would take the new view's
 *     reading away.
 *
 *  ONE LENDER AT A TIME, the last to register answering. A fact that several
 *  views answer for AT ONCE is a different thing and keeps its own list, with
 *  the address as the key (`conductor/askForm.ts`'s question defaults). */

import { type Accessor, createSignal, onSettled } from "solid-js";

/** A lent reading, BOXED (see above). */
interface Lent<T> {
  readonly read: Accessor<T>;
}

export interface HandUp<T> {
  /** The fact as its lender derives it — the fallback while nobody lends. */
  readonly read: Accessor<T>;
  /** Lend a reading, for as long as the calling owner lives. */
  readonly offer: (read: Accessor<T>) => void;
  /** Drop what is lent NOW rather than when its lender goes — for the module
   *  verb that closes the view itself, where the frames between the close and
   *  the disposal must not still read as the view had it. */
  readonly withdraw: () => void;
}

export function createHandUp<T>(fallback: T): HandUp<T> {
  const none: Lent<T> = { read: () => fallback };
  const [lent, setLent] = createSignal<Lent<T>>(none);
  return {
    read: () => lent().read(),
    offer: (read) => {
      onSettled(() => {
        const mine: Lent<T> = { read };
        setLent(mine);
        return () => {
          setLent((now) => (now === mine ? none : now));
        };
      });
    },
    withdraw: () => {
      setLent(none);
    },
  };
}

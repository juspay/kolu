/** A DERIVATION LENT UP TO MODULE STATE FOR THE LENGTH OF A MOUNT: a fact a
 *  mounted view derives and another face reads (the composer's completion
 *  menu, the peek's keyboard, the conversation's typed reply). The view hands
 *  up the derivation, not a copy of its answer — a relayed copy lands a flush
 *  late — and takes it back when it goes.
 *
 *  - BOXED: `createSignal`'s function form is a writable memo, so an accessor
 *    is carried as a value.
 *  - REGISTERED FROM `onSettled` under the lender's owner, inside the same
 *    flush as its body, so no reader waits a frame.
 *  - TAKEN BACK BY IDENTITY: a replacing view settles before the old one's
 *    cleanup runs, so the cleanup drops only its own reading.
 *
 *  One lender at a time, the last to register answering. Several views
 *  answering at once keep their own list keyed by address
 *  (`conductor/askForm.ts`). */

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

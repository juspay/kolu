/** THE EDGE-KEYED STATE — a value a surface writes while it is open (or
 *  picked, or showing), which an edge of that fact resets, forgets or seeds,
 *  with the reset arriving in the SAME flush as the edge itself.
 *
 *  Written from an effect instead, such a reset RELAYS: every reader folding
 *  the open fact with the value runs once in the flush the edge changed, with
 *  the stale value, and again once the reset lands — which Solid grades
 *  `EFFECT_RELAY_TEAR` and warns about from the third sighting. Here the state
 *  is a derivation keyed on the edge, so there is no second flush: the open
 *  fact rides along as the edge's own MEMORY (the derivation compares it with
 *  `prev.open` and sees nothing else), and a gesture still writes the value
 *  through the setter.
 *
 *  The published face is a MEMO, so a reader wakes for a CHANGED value and not
 *  for an edge that left it alone. The setter holds the same line: a write of
 *  the value already held keeps `prev`, so the composite's identity — and with
 *  it the memo and everything under it — stays put, exactly as the plain
 *  signal this shape replaced did. `same` is how a caller spells "already
 *  held" for a value identity does not answer for; without it, a child
 *  reporting a value back would wake the memo for nothing, and that is a loop.
 *
 *  This is Solid 2 derived-signal and write-equality mechanics, named once:
 *  what a surface keeps here is its own policy, and it is the two lines each
 *  call site passes. */

import { type Accessor, createMemo, createSignal } from "solid-js";

interface EdgeState<T> {
  readonly open: boolean;
  readonly value: T;
}

export function createEdgeState<T>(
  name: string,
  /** The fact whose edges reset the value. */
  edge: Accessor<boolean>,
  /** The edge as it stands at creation, and what the state starts holding. */
  seed: EdgeState<T>,
  /** The value this edge leaves behind. Reached only ON an edge, so whatever
   *  it reads is a snapshot and never a dependency. */
  onEdge: (prev: T, now: boolean) => T,
  /** Is a write asking for what the state already holds? */
  same: (a: T, b: T) => boolean = Object.is,
): [Accessor<T>, (value: T | ((was: T) => T)) => void] {
  const [state, setState] = createSignal<EdgeState<T>>(
    (prev = seed): EdgeState<T> => {
      const now = edge();
      if (now === prev.open) return prev;
      return { open: now, value: onEdge(prev.value, now) };
    },
    { name: `${name}Edge` },
  );
  return [
    createMemo(() => state().value, { name }),
    (value: T | ((was: T) => T)) => {
      setState((prev) => {
        const next =
          typeof value === "function"
            ? (value as (was: T) => T)(prev.value)
            : value;
        return same(next, prev.value) ? prev : { ...prev, value: next };
      });
    },
  ];
}

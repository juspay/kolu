/** Refs whose element is handed something its owner must take back.
 *
 *  A ref callback is not a scope a cleanup may be registered in (Solid 2
 *  answers `CLEANUP_IN_FORBIDDEN_SCOPE`), so whatever the element was handed
 *  is taken back by the owner that ASKED for the ref: the component body, or
 *  the `<For>` item's own render owner. The element is the one thing the ref
 *  keeps. Call either helper where that owner is (in the render body, not
 *  inside another callback), and put the result on the element's `ref`.
 *
 *  THE RULE:
 *
 *  - `onCleanup` frees. It never writes a signal or a store. (Solid 2.0.5 and
 *    later count a write from `onCleanup` as a write in an owned scope —
 *    `REACTIVE_WRITE_IN_OWNED_SCOPE` in a development build.)
 *  - A part writes state that outlives it in two places only: its settled
 *    step, or a handler of an event on its own element. The cleanup that same
 *    settled step returns undoes it.
 *  - A ref records the element. It may write state its own scope owns, which
 *    dies with the scope. It writes nothing that outlives the scope.
 *
 *  So there are two helpers:
 *
 *  - {@link refWithRelease}: the element is handed something that only needs
 *    FREEING — a native listener, an entry in a plain `Map`. `release` runs
 *    from `onCleanup`, so it must not write a signal or a store.
 *  - {@link refOnSettled}: the element ENTERS shared state (a signal or a
 *    store). It enters in its owner's settled step, and the function `enter`
 *    returns is that step's cleanup, which takes it out again.
 *
 *  Why a part that never settled leaves nothing: it ran no settled step, so it
 *  entered nothing. Solid holds the settled step of everything behind a
 *  boundary's fallback until the content shows again, and the content is
 *  attached in the same flush that runs it, so an element whose owner has not
 *  settled was never on the page and received no event. */

import { onCleanup, onSettled } from "solid-js";

/** A ref whose element is handed something that `release` only FREES.
 *  `release` must not write a signal or a store. */
export function refWithRelease<E extends Element>(
  attach: (el: E) => void,
  release: (el: E) => void,
): (el: E) => void {
  let held: E | undefined;
  onCleanup(() => {
    if (held !== undefined) release(held);
  });
  return (el) => {
    held = el;
    attach(el);
  };
}

/** A ref whose element ENTERS shared state once its owner has settled. The
 *  function `enter` returns takes it out again when that owner goes. */
export function refOnSettled<E extends Element>(
  enter: (el: E) => () => void,
): (el: E) => void {
  let held: E | undefined;
  onSettled(() => {
    const el = held;
    if (el === undefined)
      throw new Error(
        "refOnSettled: its owner settled before the ref ran. Call it in the owner whose render builds the element.",
      );
    return enter(el);
  });
  return (el) => {
    held = el;
  };
}

/** The old shape: the element joins in the ref and leaves with its owner's
 *  settled step. Its callers move to {@link refOnSettled}; it goes with the
 *  last of them. */
export function refWithLeave<E extends Element>(
  join: (el: E) => void,
  leave: (el: E) => void,
): (el: E) => void {
  let held: E | undefined;
  onSettled(() => {
    return () => {
      if (held !== undefined) leave(held);
    };
  });
  return (el) => {
    held = el;
    join(el);
  };
}

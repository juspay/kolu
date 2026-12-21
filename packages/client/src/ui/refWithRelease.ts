/** A ref that hands something to the element, and an owner that takes it back.
 *
 *  A ref callback is not a scope a cleanup may be registered in (Solid 2
 *  answers `CLEANUP_IN_FORBIDDEN_SCOPE`), so whatever the ref attached is
 *  given back by the owner that ASKED for the ref: the component body, or the
 *  `<For>` item's own render owner. The element is the one thing the ref may
 *  keep, so it is held here and the give-back is handed exactly the element
 *  the ref last recorded. Call either helper where that owner is (in the
 *  render body, not inside another callback), and put the result on the
 *  element's `ref`.
 *
 *  THE ONE RULE: `onCleanup` frees. It never writes a signal or a store. A
 *  write that must happen when a scope goes away is returned as the cleanup of
 *  that scope's `onSettled` block. A write to state that dies with the scope
 *  is deleted. (Solid 2.0.5 and later count a write from `onCleanup` as a
 *  write in an owned scope — `REACTIVE_WRITE_IN_OWNED_SCOPE` in a development
 *  build — while a cleanup returned from `onSettled` may write.) So there are
 *  two helpers:
 *
 *  - {@link refWithRelease}: the give-back only FREES — a native listener, an
 *    entry in a plain `Map`. `release` runs from `onCleanup`, so it must not
 *    write a signal or a store.
 *  - {@link refWithLeave}: the element JOINS shared state (a signal or a
 *    store) and must LEAVE it with its owner. The join stays in the ref —
 *    Solid counts a ref callback as imperative work, not a computation's, so
 *    it may write, and it writes at once: a shell swap joins the arriving slot
 *    before the departing one leaves, in one update. The leave is the cleanup
 *    `onSettled` returns.
 *
 *  THE CONTRACT of `refWithLeave`, in full: `leave` runs only for a scope that
 *  settled. Solid holds the settled step of everything behind a boundary's
 *  fallback until the content shows again, so an element joined by a scope
 *  that was created behind a fallback — or in the flush that put it up — and
 *  disposed before the content returned stays joined. In kolu that is the
 *  app-wide fault card (`SurfaceFaultBoundary`, around the whole app): a part
 *  made and dropped behind it keeps what it joined. That can show only if the
 *  page then comes back by itself, without a reload; the card expects a
 *  reload. Accepted as it is: no second writing `onCleanup`, no flag, no
 *  throw. */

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

/** A ref whose element JOINS shared state at once, and LEAVES it with its owner. */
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

/** THE PALETTE'S LIST, AS A WINDOW — the rows near the view are built, and the
 *  rest are room in the scroll container.
 *
 *  A root search's first letter matches several hundred commands, and every
 *  match used to be a row in the DOM: one keystroke built them all in one
 *  update. The list is the same list — every match is still there to arrow to
 *  and to scroll to — but a row exists only while it is near the view.
 *
 *  `@solid-primitives/virtual` owns the arithmetic (which rows, at what
 *  offset, how tall the whole list is), in MEASURED mode: an entry is a
 *  section header, a host header or a row, and they are not one height, so
 *  each mounted entry reports its own and an entry not yet seen is assumed to
 *  be {@link PALETTE_ENTRY_ESTIMATE_PX} tall. This module is the palette's
 *  wiring of it: the scroll container's height, the two numbers below, and the
 *  window as ONE memo. */

import { sameMembers } from "@kolu/surface/solid";
import { createResizeObserver } from "@solid-primitives/resize-observer";
import { createVirtualList } from "@solid-primitives/virtual";
import { type Accessor, createMemo, createSignal } from "solid-js";

/** How tall an entry is taken to be until it has been measured: a command
 *  row (32.64px in the browser), which is what nearly every entry is. */
export const PALETTE_ENTRY_ESTIMATE_PX = 33;

/** HOW MANY ENTRIES ARE BUILT PAST EACH EDGE OF THE VIEW — and so how many
 *  the first frame after opening builds, when no size is known yet and the
 *  view is taken to be zero tall. The dialog is at most 40rem (640px) tall,
 *  of which the list gets 517px; the shortest entry is a section header,
 *  29.34px (23.34px for one that leads the list). So 24 entries are at least
 *  698px: taller than the whole dialog, and that first frame is never a list
 *  with a gap under it. */
export const PALETTE_OVERSCAN = 24;

/** The list's own breathing room above its first entry and below its last,
 *  in px. One number, because the room is part of the scroll arithmetic: the
 *  window's spacer is padded by it and a highlighted row is brought into view
 *  with it showing. */
export const PALETTE_LIST_PAD_PX = 4;

/** What is built now, and where it sits in the whole list. */
export interface PaletteWindow<T> {
  /** The entries to build, in list order. */
  readonly entries: readonly T[];
  /** The place in the whole list of `entries[0]`. */
  readonly firstIndex: number;
  /** The distance from the top of the list to `entries[0]`, in px. */
  readonly top: number;
  /** The height of the whole list, built or not, in px. */
  readonly height: number;
}

/** The same entries at the same place in a list of the same height. The
 *  library answers a fresh record, and a fresh slice, per ask — and it is
 *  asked on every scroll event, most of which move no entry in or out. */
const sameWindow = <T>(a: PaletteWindow<T>, b: PaletteWindow<T>): boolean =>
  a.firstIndex === b.firstIndex &&
  a.top === b.top &&
  a.height === b.height &&
  sameMembers(a.entries, b.entries);

export function createPaletteWindow<T>(input: {
  /** The whole list. */
  entries: Accessor<readonly T[]>;
  /** The scroll container, once it exists. */
  scroller: Accessor<HTMLElement | undefined>;
}): {
  /** The window, as one value: read it once per compute. */
  readonly view: Accessor<PaletteWindow<T>>;
  /** How tall the scroll container is, in px; 0 until it has been measured
   *  (and while the palette is shut, when it is not laid out). */
  readonly viewHeight: Accessor<number>;
  /** The scroll container's `scroll` listener: the caller attaches it. */
  readonly onScroll: (event: Event) => void;
  /** The distance from the top of the list to the entry at `index`, in px. */
  readonly offsetOf: (index: number) => number;
  /** The height of the entry at `index`: measured if it has been, else the
   *  estimate. */
  readonly heightOf: (index: number) => number;
  /** Report a mounted entry's element, under its place in the list. Call it
   *  again when the place changes. */
  readonly measure: (el: Element, index: number) => void;
  /** The element is gone. */
  readonly unmeasure: (el: Element) => void;
} {
  // No size yet reads as a view zero tall: the overscan alone is built.
  //
  // The height arrives in the observer's own callback. `createElementSize`
  // from the same package would be the shorter spelling, but it measures the
  // element in an effect once the element exists and writes the size from
  // there: the window, which reads that size, then runs once without it and
  // once with it in one update (Solid's `EFFECT_RELAY_TEAR`).
  const [viewHeight, setViewHeight] = createSignal(0);
  // A BOX THAT CHANGES IS ASKED WHERE IT IS. The palette's content is not
  // laid out while it is shut, and an element that loses its box loses its
  // scroll position too — without a `scroll` event, and a browser may or may
  // not give the position back when the box returns. So each time the box
  // changes the container reports its position the way it reports a scroll,
  // and the window never works from a position the element no longer has.
  createResizeObserver(input.scroller, (rect, el) => {
    setViewHeight(rect.height);
    el.dispatchEvent(new Event("scroll"));
  });
  const [state, onScroll, list] = createVirtualList({
    items: input.entries,
    rootHeight: viewHeight,
    estimatedRowHeight: PALETTE_ENTRY_ESTIMATE_PX,
    overscanCount: PALETTE_OVERSCAN,
  });
  // The library's state accessor is a plain function that slices the list on
  // every call: asked through ONE memo, it is one source to its readers, and
  // gated, it tells them only of a window that moved.
  const view = createMemo(
    (): PaletteWindow<T> => {
      const now = state();
      return {
        entries: now.visibleItems,
        firstIndex: now.firstIndex,
        top: now.viewerTop,
        height: now.containerHeight,
      };
    },
    { name: "paletteWindow", equals: sameWindow },
  );
  return {
    view,
    viewHeight,
    onScroll,
    offsetOf: list.getRowOffset,
    heightOf: list.getRowHeight,
    measure: list.measureElement,
    unmeasure: list.unmeasureElement,
  };
}

/** THE PALETTE'S LIST, AS A WINDOW: the rows near the view are built, and the
 *  rest are room in the scroll container.
 *
 *  A root search's first letter matches several hundred commands. The list
 *  holds every match (each is there to arrow to and to scroll to), and a row
 *  exists only while it is near the view.
 *
 *  THE COMPONENT SAYS THREE THINGS: the entries, the scroll container, and
 *  the place to keep in view. It reads back two: what to build
 *  ({@link PaletteWindow}) and the list's box ({@link PaletteListBox}).
 *  Everything a windowed list has to know sits here: listening for a scroll,
 *  the view's height, each built entry's height, where an entry sits, and
 *  moving the view to one.
 *
 *  `@solid-primitives/virtual` owns the arithmetic (which entries, at what
 *  offset, how tall the whole list is) over heights this module hands it. An
 *  entry is a section header, a host header or a row, and they are not one
 *  height: each built entry is measured, and one not yet seen is taken to be
 *  {@link PALETTE_ENTRY_ESTIMATE_PX} tall. */

import { sameMembers } from "@kolu/surface/solid";
import { createEventListener } from "@solid-primitives/event-listener";
import {
  createResizeObserver,
  makeResizeObserver,
} from "@solid-primitives/resize-observer";
import { createVirtualList } from "@solid-primitives/virtual";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
} from "solid-js";

/** How tall an entry is taken to be until it has been measured: a command
 *  row (32.64px in the browser), which is what nearly every entry is. */
export const PALETTE_ENTRY_ESTIMATE_PX = 33;

/** HOW MANY ENTRIES ARE BUILT PAST EACH EDGE OF THE VIEW, for scrolling and
 *  for nothing else. A browser may show a scrolled position a frame before
 *  the page has heard of it, and one notch of a mouse wheel moves the view
 *  about 100px, which is three rows: with four built past each edge, the
 *  frame that shows the notch shows rows. An arrow key moves the highlight
 *  one row, and that row is one of these. */
export const PALETTE_SCROLL_AHEAD = 4;

/** The list's own breathing room above its first entry and below its last,
 *  in px. It is part of the scroll arithmetic: the list's box is padded by
 *  it, and a row is brought into view with it showing. */
const PALETTE_LIST_PAD_PX = 4;

/** What is built now. */
export interface PaletteWindow<T> {
  /** The entries to build, in list order. */
  readonly entries: readonly T[];
  /** The place in the whole list of `entries[0]`. */
  readonly firstIndex: number;
}

/** The listbox's box: as tall as the whole list with the list's breathing
 *  room at both ends, and padded down to where the window's first entry
 *  belongs. The built entries sit in normal flow under that padding, and the
 *  rest is room. A type alias and not an interface, so it is a style object
 *  to the element that takes it. */
export type PaletteListBox = {
  readonly height: string;
  readonly "padding-top": string;
};

/** What a built entry's wrapper (`PaletteWindowEntry.tsx`) tells the window. */
export interface PaletteWindowEntries {
  /** The entry's element exists. `key` is asked when a size arrives, so it
   *  may be a reactive read. */
  readonly built: (el: Element, key: Accessor<string>) => void;
  /** The element is gone. */
  readonly gone: (el: Element) => void;
}

/** The same entries from the same place. A height arriving moves the list's
 *  box and leaves this as it was, so a built entry hears of a window that
 *  moved and not of a measurement. */
const sameWindow = <T>(a: PaletteWindow<T>, b: PaletteWindow<T>): boolean =>
  a.firstIndex === b.firstIndex && sameMembers(a.entries, b.entries);

const sameBox = (a: PaletteListBox, b: PaletteListBox): boolean =>
  a.height === b.height && a["padding-top"] === b["padding-top"];

export function createPaletteWindow<T>(input: {
  /** The whole list. */
  entries: Accessor<readonly T[]>;
  /** What an entry is called for as long as it is the same entry: its height
   *  is kept under this, so a list that reorders keeps what it measured. */
  key: (entry: T) => string;
  /** The scroll container, once it exists. */
  scroller: Accessor<HTMLElement | undefined>;
  /** The place in the whole list to keep in view, or `undefined` for none
   *  (no highlight, or a list nobody is looking at). */
  inView: Accessor<number | undefined>;
}): {
  /** What to build, as one value: read it once per compute. */
  readonly view: Accessor<PaletteWindow<T>>;
  /** The listbox's box. */
  readonly box: Accessor<PaletteListBox>;
  /** For `PaletteWindowEntry`, which wraps each built entry. */
  readonly entries: PaletteWindowEntries;
} {
  // THE VIEW'S HEIGHT is the scroll container's, as last laid out. A
  // container that is not laid out (the palette is shut) reports no height,
  // and the last one stands: reopening runs the window once, on the height
  // the list had.
  //
  // ZERO UNTIL THE FIRST LAYOUT, so the first open of a page builds the
  // entries past the edge alone and the rest when the height arrives, before
  // the first frame is shown. The other choice was a height worked out from
  // the dialog's own bound; that repeats the stylesheet's number here, and
  // buys one run on one open per page load.
  const [viewHeight, setViewHeight] = createSignal(0);

  // EACH BUILT ENTRY'S HEIGHT, under its key, as the browser reports it after
  // it has laid the entry out: nothing here asks for a layout. One count goes
  // up when any height changed, and the arithmetic below reads that count.
  const heights = new Map<string, number>();
  const [measured, setMeasured] = createSignal(0);
  const keyOf = new WeakMap<Element, Accessor<string>>();
  const sizes = makeResizeObserver((records) => {
    let changed = false;
    for (const record of records) {
      const key = keyOf.get(record.target)?.();
      // An entry with no box (the palette is shut) reports no height.
      const height =
        record.borderBoxSize[0]?.blockSize ?? record.contentRect.height;
      if (key === undefined || height === 0 || heights.get(key) === height)
        continue;
      heights.set(key, height);
      changed = true;
    }
    if (changed) setMeasured((count) => count + 1);
  });
  // A height is kept while its entry is in the list, built or not: the
  // entries above the view are what the view's offset is made of.
  createEffect(input.entries, (list) => {
    const listed = new Set(list.map(input.key));
    for (const key of heights.keys()) if (!listed.has(key)) heights.delete(key);
  });

  const [state, tell, list] = createVirtualList({
    items: input.entries,
    rootHeight: viewHeight,
    // An accessor of a height-by-place function: the library asks it once
    // per pass, so the pass reads the list and the count once.
    rowHeight: () => {
      measured();
      const entries = input.entries();
      return (place: number): number => {
        const entry = entries[place];
        return (
          (entry === undefined ? undefined : heights.get(input.key(entry))) ??
          PALETTE_ENTRY_ESTIMATE_PX
        );
      };
    },
    overscanCount: PALETTE_SCROLL_AHEAD,
  });

  // WHERE THE VIEW IS. The library keeps the position to itself and learns
  // it from a `scroll` listener. A real scroll goes to that listener as it
  // is (below).
  //
  // `readPosition` IS A WAY ROUND A DEFECT IN THE LIBRARY, NOT A SEAM OF IT.
  // An element's position can change with no `scroll` event (the box-change
  // case below), and `@solid-primitives/virtual` has no input for "the
  // container is at this position": it documents the function it hands back
  // as its container's scroll handler and promises nothing about what that
  // reads. So this stands in for the missing input. It hands the handler an
  // object that is NOT an event, with the container as its `target`, and it
  // works because of what the handler happens to read today
  // (`event.target.scrollTop`, version 1.1.2). The cast is there because the
  // object is not an `Event`.
  //
  // THE PIN: `CommandPalette.window.test.tsx`, "starts from the top again
  // when the palette is shut and reopened". It fails with this call taken
  // out, and it fails the day the library's handler reads anything else.
  //
  // WHERE THE FIX BELONGS: in the library. Either it reads its container's
  // position again when the container's box comes back, or it offers a
  // documented way to be handed one. When it does, this function goes.
  //
  // Nothing is dispatched: a dispatched `scroll` would tell every listener
  // on the container of a scroll that did not happen.
  const readPosition = (el: HTMLElement): void => {
    const from: Pick<Event, "target"> = { target: el };
    tell(from as Event);
  };
  createEventListener(input.scroller, "scroll", tell, { passive: true });
  // A BOX THAT CHANGES IS ASKED WHERE IT IS. A container that loses its box
  // loses its scroll position too, with no `scroll` event, and a browser may
  // or may not give the position back when the box returns. So each time the
  // box changes the position is read again, and the window never works from
  // one the element no longer has.
  createResizeObserver(input.scroller, (rect, el) => {
    if (rect.height > 0) setViewHeight(rect.height);
    readPosition(el);
  });

  // The library's state accessor is a plain function that slices the list on
  // every call: asked through ONE memo, it is one source to the two below.
  const now = createMemo(state, { name: "paletteWindowState" });
  const view = createMemo(
    (): PaletteWindow<T> => {
      const { visibleItems, firstIndex } = now();
      return { entries: visibleItems, firstIndex };
    },
    { name: "paletteWindow", equals: sameWindow },
  );
  const box = createMemo(
    (): PaletteListBox => {
      const { containerHeight, viewerTop } = now();
      return {
        height: `${containerHeight + 2 * PALETTE_LIST_PAD_PX}px`,
        "padding-top": `${viewerTop + PALETTE_LIST_PAD_PX}px`,
      };
    },
    { name: "paletteListBox", equals: sameBox },
  );

  // BRING A PLACE INTO VIEW, by its place and not by finding its element: a
  // row far from the view has none, and is built once the view reaches it.
  // The compute reads where the entry is and how tall, and the effect moves
  // the view by the nearest edge, as `scrollIntoView({ block: "nearest" })`
  // does for an element.
  //
  // WHAT THE LAST RUN LEFT: the place it brought into view, and where it left
  // the view. An entry's offset is re-worked as the entries above it are
  // measured, which re-runs this for the SAME place; that follows the entry
  // only while the view is still where this effect left it. Once the user has
  // scrolled away, nothing here pulls them back until the place changes.
  //
  // The window hears of the move as it hears of any scroll: the browser
  // reports a changed `scrollTop` with a `scroll` event ahead of the frame
  // that shows it, so the entry the view was brought to is built in that
  // frame.
  //
  // A view that has never been laid out is not scrolled: "is the entry in
  // view" has no answer until there is a height, and the height arriving
  // re-runs this.
  let placed: { place: number; scrollTop: number } | undefined;
  createEffect(
    () => {
      const el = input.scroller();
      const place = input.inView();
      const height = viewHeight();
      if (el === undefined || place === undefined || height === 0)
        return undefined;
      return {
        el,
        place,
        viewHeight: height,
        top: list.getRowOffset(place),
        height: list.getRowHeight(place),
      };
    },
    (entry) => {
      if (entry === undefined) {
        placed = undefined;
        return;
      }
      const { el } = entry;
      if (placed?.place === entry.place && placed.scrollTop !== el.scrollTop)
        return;
      // The entry with the list's breathing room on both sides of it.
      const bottom = entry.top + entry.height + 2 * PALETTE_LIST_PAD_PX;
      const viewTop = el.scrollTop;
      if (entry.top < viewTop) el.scrollTop = entry.top;
      else if (bottom > viewTop + entry.viewHeight)
        el.scrollTop = bottom - entry.viewHeight;
      placed = { place: entry.place, scrollTop: el.scrollTop };
    },
    { name: "paletteHighlightScroll" },
  );

  return {
    view,
    box,
    entries: {
      built: (el, key) => {
        keyOf.set(el, key);
        sizes.observe(el);
      },
      gone: (el) => sizes.unobserve(el),
    },
  };
}

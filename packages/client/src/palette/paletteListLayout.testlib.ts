/** A HEIGHT FOR THE PALETTE'S LIST, IN A TEST — happy-dom lays nothing out, so
 *  the list's scroll container is zero tall there, and the palette builds the
 *  rows near a view it takes to be zero tall. A test that needs "the list is
 *  this tall" (how many rows are built, which rows a scroll reaches) says so
 *  here, through the platform fake under the size primitive
 *  (`installResizeObserver` in `@kolu/solid-test-setup/fakes`), so the code
 *  under test keeps every library between it and the platform.
 *
 *  The entries themselves stay unmeasured — each is taken at the palette's own
 *  estimate — unless the test sizes them through the same world.
 *
 *  A SCROLL is the other thing happy-dom does not do: a browser reports a
 *  changed `scrollTop` with a `scroll` event ahead of the frame that shows
 *  it, and happy-dom reports nothing. A test whose step may have moved the
 *  view delivers that event with {@link deliverPaletteScroll}. */

import type { ResizeWorld } from "@kolu/solid-test-setup/fakes";
import { flush } from "solid-js";

/** Lay the open palette's list out `height` px tall and let the palette hear
 *  of it. Answers the scroll container. */
export function layOutPaletteList(
  world: ResizeWorld,
  height: number,
): HTMLElement {
  const scroller = document.querySelector('[role="listbox"]')?.parentElement;
  if (!scroller)
    throw new Error("the palette shows no list to lay out: it has no rows");
  world.setSize(scroller, { width: 640, height });
  world.deliver([scroller]);
  flush();
  return scroller;
}

/** Report the list's scroll position to its listeners, as a browser does
 *  after anything moved it. */
export function deliverPaletteScroll(scroller: HTMLElement): void {
  scroller.dispatchEvent(new Event("scroll"));
  flush();
}

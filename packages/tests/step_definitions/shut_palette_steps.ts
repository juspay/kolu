/** What the command palette's list is while the palette is SHUT.
 *
 *  The palette's content stays in the page when it closes. A list that learns
 *  its scroll position only from `scroll` events is right about a shut list
 *  only if the list keeps its box: an element with no box reads `scrollTop` 0
 *  and a zero size, and no `scroll` event says so.
 *
 *  The watcher below is that listener and nothing more: it stores `scrollTop`
 *  each time `scroll` fires, beside a ResizeObserver that records every size
 *  the browser reports. The steps then compare what the watcher was TOLD with
 *  what the element SAYS. They read through `page.evaluate`, never a
 *  visibility-gated locator, because the reads that matter happen while the
 *  palette cannot be seen. */

import * as assert from "node:assert";
import { Then, When } from "@cucumber/cucumber";
import { type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";

/** The list's scroll container is the parent of the listbox. */
const LISTBOX_SELECTOR = '[data-testid="command-palette"] [role="listbox"]';
const OPTION_SELECTOR = `${LISTBOX_SELECTOR} [role="option"]`;

/** The watcher's record, kept on `window` so it outlives the palette's own
 *  open and shut. `list` is the container found while open: the same element
 *  is read while shut, whatever the listbox inside it does. */
interface ListWatch {
  list: HTMLElement;
  /** `scrollTop` as of the last `scroll` event; null until one fires. */
  heard: number | null;
  /** Every height the ResizeObserver reported, in order. */
  heights: number[];
  /** Taken after the observer's first report, while open. */
  noted: { reports: number; height: number } | null;
}

type WatchedWindow = Window & { __shutPaletteWatch?: ListWatch };

/** One look at the watcher and its list, read in the page. */
interface ListReading {
  connected: boolean;
  height: number;
  scrollTop: number;
  heard: number | null;
  heights: number[];
  noted: { reports: number; height: number } | null;
}

// No function in page code may carry an inferred name: tsx's esbuild
// (keepNames) would wrap it in a `__name(...)` the page does not have. So the
// page code below declares no function; every callback is an argument.
async function readList(world: KoluWorld): Promise<ListReading> {
  const reading = await world.page.evaluate(() => {
    const watch = (window as WatchedWindow).__shutPaletteWatch;
    if (!watch) return null;
    return {
      connected: watch.list.isConnected,
      height: watch.list.getBoundingClientRect().height,
      scrollTop: watch.list.scrollTop,
      heard: watch.heard,
      heights: watch.heights.slice(),
      noted: watch.noted,
    };
  });
  assert.ok(reading, "the palette list is not being watched");
  return reading;
}

When(
  "I watch the palette list's scroll position and size",
  async function (this: KoluWorld) {
    const found = await this.page.evaluate((sel) => {
      const list = document.querySelector(sel)?.parentElement;
      if (!list) return false;
      const watch: ListWatch = {
        list,
        heard: null,
        heights: [],
        noted: null,
      };
      list.addEventListener(
        "scroll",
        () => {
          watch.heard = list.scrollTop;
        },
        { passive: true },
      );
      new ResizeObserver((entries) => {
        for (const entry of entries)
          watch.heights.push(entry.contentRect.height);
      }).observe(list);
      (window as WatchedWindow).__shutPaletteWatch = watch;
      return true;
    }, LISTBOX_SELECTOR);
    assert.ok(found, `no palette list to watch: ${LISTBOX_SELECTOR}`);
    // An observer reports the size it starts with, one frame after `observe`.
    // The note is taken after that report, so "nothing since the note" means
    // nothing the shut or the reopen caused.
    await this.page.waitForFunction(
      () =>
        ((window as WatchedWindow).__shutPaletteWatch?.heights.length ?? 0) > 0,
      undefined,
      { timeout: POLL_TIMEOUT },
    );
    const noted = await this.page.evaluate(() => {
      const watch = (window as WatchedWindow).__shutPaletteWatch;
      if (!watch) return null;
      watch.noted = {
        reports: watch.heights.length,
        height: watch.list.getBoundingClientRect().height,
      };
      return watch.noted;
    });
    assert.ok(noted, "the palette list watcher vanished");
    assert.ok(
      noted.height > 0,
      `the open palette's list has no height (${noted.height})`,
    );
  },
);

When(
  "I move the palette highlight down until the list scrolls",
  async function (this: KoluWorld) {
    // The highlight wraps from the last row to the first, so one pass down
    // the rows is every chance the list has to scroll.
    const rows = await this.page.locator(OPTION_SELECTOR).count();
    for (let pressed = 0; pressed < rows - 1; pressed++) {
      await this.page.keyboard.press("ArrowDown");
      await this.waitForFrame();
      if ((await readList(this)).scrollTop > 0) return;
    }
    assert.fail(
      `the palette list never scrolled: ${rows} row(s) fit without scrolling`,
    );
  },
);

Then(
  "the palette list watcher should have heard where the list scrolled to",
  async function (this: KoluWorld) {
    const { heard, scrollTop } = await readList(this);
    assert.ok(
      heard !== null && heard > 0,
      `the watcher heard no scroll past the top (heard ${heard}, the list is at ${scrollTop})`,
    );
    assert.strictEqual(
      heard,
      scrollTop,
      "the watcher and the list disagree while the palette is open",
    );
  },
);

Then(
  "the shut palette list should keep its size and scroll position",
  async function (this: KoluWorld) {
    const now = await readList(this);
    assert.ok(now.noted, "no size was noted while the palette was open");
    assert.ok(now.connected, "the shut palette's list left the page");
    // One comparison, so a failure prints all three readings together.
    assert.deepStrictEqual(
      {
        height: now.height,
        scrollTop: now.scrollTop,
        sizeReportsSinceOpen: now.heights.slice(now.noted.reports),
      },
      {
        height: now.noted.height,
        scrollTop: now.heard,
        sizeReportsSinceOpen: [],
      },
      "a shut palette's list must keep the height it had while open, " +
        "sit where its last scroll event said, and report no size change",
    );
  },
);

Then(
  "the palette list watcher should agree with the reopened list",
  async function (this: KoluWorld) {
    // The palette moves its highlight into view when it opens. That is a real
    // scroll, and the browser reports it with the next frame.
    await this.page
      .waitForFunction(
        () => {
          const watch = (window as WatchedWindow).__shutPaletteWatch;
          return watch !== undefined && watch.heard === watch.list.scrollTop;
        },
        undefined,
        { timeout: POLL_TIMEOUT },
      )
      .catch(async () => {
        const { heard, scrollTop } = await readList(this);
        assert.fail(
          `the reopened list is at ${scrollTop} and the last scroll event said ${heard}`,
        );
      });
  },
);

Then(
  "the palette list should never have reported a height of 0",
  async function (this: KoluWorld) {
    const { heights } = await readList(this);
    assert.ok(
      !heights.includes(0),
      `the palette list lost its box: its size reports were ${JSON.stringify(heights)}`,
    );
  },
);

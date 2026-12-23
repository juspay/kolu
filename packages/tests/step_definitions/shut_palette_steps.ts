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

const PALETTE_SELECTOR = '[data-testid="command-palette"]';
/** The list's scroll container is the parent of the listbox. */
const LISTBOX_SELECTOR = `${PALETTE_SELECTOR} [role="listbox"]`;
const OPTION_SELECTOR = `${LISTBOX_SELECTOR} [role="option"]`;

/** What is noted about the list while the palette is open, after the
 *  observer's first report. `middle` is the list's centre in the viewport:
 *  where a press aimed at the list lands. */
interface ListNote {
  reports: number;
  height: number;
  middle: { x: number; y: number };
}

/** The watcher's record, kept on `window` so it outlives the palette's own
 *  open and shut. `list` is the container found while open: the same element
 *  is read while shut, whatever the listbox inside it does. */
interface ListWatch {
  list: HTMLElement;
  /** `scrollTop` as of the last `scroll` event; null until one fires. */
  heard: number | null;
  /** Every height the ResizeObserver reported, in order. */
  heights: number[];
  noted: ListNote | null;
  /** Where the list sat while the palette was shut; null until that is
   *  read. */
  shutAt: number | null;
  /** Whether the last watched click landed in the palette; null until one
   *  is heard. */
  clickInPalette: boolean | null;
}

type WatchedWindow = Window & { __shutPaletteWatch?: ListWatch };

/** One look at the watcher and its list, read in the page. */
interface ListReading {
  connected: boolean;
  height: number;
  scrollTop: number;
  heard: number | null;
  heights: number[];
  noted: ListNote | null;
  shutAt: number | null;
  clickInPalette: boolean | null;
}

/** How many dialogs Chromium's own accessibility tree offers a screen reader:
 *  nodes of role `dialog` that the tree does not mark ignored. Asked over CDP,
 *  because the page cannot see what the browser has decided to leave out. */
async function dialogsReadOut(world: KoluWorld): Promise<number> {
  const cdp = await world.page.context().newCDPSession(world.page);
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    return nodes.filter(
      (node) => !node.ignored && node.role?.value === "dialog",
    ).length;
  } finally {
    await cdp.detach();
  }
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
      shutAt: watch.shutAt,
      clickInPalette: watch.clickInPalette,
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
        shutAt: null,
        clickInPalette: null,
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
      const box = watch.list.getBoundingClientRect();
      watch.noted = {
        reports: watch.heights.length,
        height: box.height,
        middle: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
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
    // The arrow keys stop at the last row, so one pass down the rows is
    // every chance the list has to scroll.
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
    // Kept for the reopen: the list must then be somewhere else.
    await this.page.evaluate(() => {
      const watch = (window as WatchedWindow).__shutPaletteWatch;
      if (watch) watch.shutAt = watch.list.scrollTop;
    });
  },
);

Then(
  "reopening should have scrolled the palette list, and its watcher heard where to",
  async function (this: KoluWorld) {
    // An opening palette puts its highlight on its default row and moves
    // that row into view. Shut at its far end, the list has to scroll to do
    // that: the element moves at once, and the browser reports the scroll
    // with the next frame. This is the one wait, and it is for that event.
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
    const now = await readList(this);
    assert.ok(
      now.shutAt !== null,
      "the list was not read while the palette was shut",
    );
    assert.notStrictEqual(
      now.scrollTop,
      now.shutAt,
      `reopening did not move the list: it was shut at ${now.shutAt} and is still there, ` +
        "so nothing shows that a scroll made on reopen is heard",
    );
    assert.strictEqual(
      now.heard,
      now.scrollTop,
      `the reopened list moved from ${now.shutAt} to ${now.scrollTop}, and the last scroll event said ${now.heard}`,
    );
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

Then(
  "focusing the shut palette's search input should leave focus outside the palette",
  async function (this: KoluWorld) {
    const landed = await this.page.evaluate((sel) => {
      const input = document.querySelector<HTMLInputElement>(`${sel} input`);
      if (!input) return "the palette has no input in the page";
      input.focus();
      const active = document.activeElement;
      return active?.closest(sel)
        ? `inside the palette, on <${active.tagName.toLowerCase()}>`
        : null;
    }, PALETTE_SELECTOR);
    assert.strictEqual(
      landed,
      null,
      `a shut palette took focus: it landed ${landed}`,
    );
  },
);

When(
  "I click where the middle of the palette list was",
  async function (this: KoluWorld) {
    const { noted } = await readList(this);
    assert.ok(noted, "no place was noted while the palette was open");
    // The click's own target, heard before anything on the page handles it.
    await this.page.evaluate((sel) => {
      const watch = (window as WatchedWindow).__shutPaletteWatch;
      if (!watch) return;
      watch.clickInPalette = null;
      window.addEventListener(
        "click",
        (event) => {
          const palette = document.querySelector(sel);
          watch.clickInPalette =
            palette !== null && event.composedPath().includes(palette);
        },
        { capture: true, once: true },
      );
    }, PALETTE_SELECTOR);
    await this.page.mouse.click(noted.middle.x, noted.middle.y);
    await this.waitForFrame();
  },
);

Then(
  "the click should have landed under the palette, not in it",
  async function (this: KoluWorld) {
    const { clickInPalette } = await readList(this);
    assert.strictEqual(
      clickInPalette,
      false,
      clickInPalette === null
        ? "the page heard no click"
        : "a shut palette took a click meant for what is under it",
    );
  },
);

Then("focus should be inside a terminal", async function (this: KoluWorld) {
  const where = await this.page.evaluate(() => {
    const active = document.activeElement;
    if (active?.closest("[data-terminal-id]")) return null;
    return active
      ? `<${active.tagName.toLowerCase()}> ${active.getAttribute("data-testid") ?? ""}`
      : "nothing";
  });
  assert.strictEqual(where, null, `focus is on ${where}, not in a terminal`);
});

Then(
  "the accessibility tree should hold {int} dialog(s)",
  async function (this: KoluWorld, expected: number) {
    assert.strictEqual(
      await dialogsReadOut(this),
      expected,
      "dialogs the browser's accessibility tree offers a screen reader",
    );
  },
);

/** LOOKING THROUGH THE PALETTE'S LIST.
 *
 *  The palette builds the entries near its view and a few past each edge
 *  (`packages/client/src/palette/paletteWindow.ts`). An entry further down
 *  the list is not in the DOM until the list is scrolled to it, so a step
 *  that names an entry looks for it the way a person does: down the list a
 *  screenful at a time. Three ways to look, for the three things steps ask:
 *
 *  - {@link reachInPalette}: bring a named entry into the list, for a step
 *    that then ACTS on it. The list is left there.
 *  - {@link lookInPalette}: the same, for a step that only ASKS. The list is
 *    put back where it was found.
 *  - {@link scanPalette}: every entry of the whole list, for a step that asks
 *    about all of them (an order, or that none has something). The list is
 *    put back too.
 *
 *  A step that asks about a place by number (`aria-posinset`) or about the
 *  size of the list (`aria-setsize`) needs none of these: every built option
 *  says both for the whole list. */

import type { Locator } from "playwright";
import { type KoluWorld, POLL_TIMEOUT } from "./world.ts";

export const PALETTE_SELECTOR = '[data-testid="command-palette"]';

/** The list's scroll container: the parent of the listbox. Absent while the
 *  palette shows no entries. */
const scrollerOf = (world: KoluWorld): Locator =>
  world.page
    .locator(`${PALETTE_SELECTOR} [role="listbox"]`)
    .locator("xpath=..");

/** Run `body`, then put the list's view back where it was and give it a
 *  frame to build what it showed. A list left scrolled has other entries
 *  built, and a later step that asks about a place by number would meet one
 *  that is no longer there. */
async function leavingTheListWhereItWas<T>(
  world: KoluWorld,
  body: () => Promise<T>,
): Promise<T> {
  const scroller = scrollerOf(world);
  const found =
    (await scroller.count()) > 0
      ? await scroller.evaluate((el) => el.scrollTop)
      : undefined;
  const answer = await body();
  if (found !== undefined && (await scroller.count()) > 0) {
    await scroller.evaluate((el, top) => {
      el.scrollTop = top;
    }, found);
    await world.waitForFrame();
  }
  return answer;
}

/** Scroll the list until `target` is in the DOM, then wait for it to be
 *  visible: down a screenful at a time, and from the top again after the
 *  end. An entry that is merely late (a list still loading) is found by the
 *  same loop, which runs to the deadline. `what` names the entry in the
 *  failure. */
export async function reachInPalette(
  world: KoluWorld,
  target: Locator,
  what: string,
): Promise<Locator> {
  const item = target.first();
  const scroller = scrollerOf(world);
  const start = Date.now();
  while ((await item.count()) === 0) {
    if (Date.now() - start > POLL_TIMEOUT)
      throw new Error(
        `No ${what} in the palette after ${Date.now() - start}ms of scrolling the list`,
      );
    if ((await scroller.count()) > 0)
      await scroller.evaluate((el) => {
        const end = el.scrollHeight - el.clientHeight;
        el.scrollTop =
          el.scrollTop >= end - 1 ? 0 : el.scrollTop + el.clientHeight;
      });
    await world.waitForFrame();
  }
  await item.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  return item;
}

/** Reach `target`, take `look` at it, and leave the list where it was. */
export function lookInPalette<T>(
  world: KoluWorld,
  target: Locator,
  what: string,
  look: (item: Locator) => Promise<T>,
): Promise<T> {
  return leavingTheListWhereItWas(world, async () =>
    look(await reachInPalette(world, target, what)),
  );
}

/** One entry of the list, as a scan reads it. */
export interface PaletteEntry {
  readonly kind: "section-header" | "host-header" | "row";
  /** A row's `data-palette-name`, a section header's text, a host header's
   *  `data-host-name`. */
  readonly name: string;
  /** A row's `data-palette-kind`; `null` for a header. */
  readonly rowKind: string | null;
  /** Whether a row shows a kind tag. */
  readonly kindTag: boolean;
}

/** Every entry of the whole list, in list order: read a screenful, scroll one
 *  down, and stop at the end. An entry is known by what it is and what it is
 *  called, and a row also by its place, so one read on two screens counts
 *  once. */
export function scanPalette(world: KoluWorld): Promise<PaletteEntry[]> {
  return leavingTheListWhereItWas(world, async () => {
    const scroller = scrollerOf(world);
    if ((await scroller.count()) === 0) return [];
    const seen = new Map<string, PaletteEntry>();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    for (;;) {
      await world.waitForFrame();
      const screen = await scroller.evaluate((el) => {
        const built = Array.from(
          el.querySelectorAll(
            '[data-testid="palette-section-header"], [data-testid="palette-host-header"], [role="option"]',
          ),
          (entry) => {
            const testid = entry.getAttribute("data-testid");
            if (testid === "palette-section-header")
              return {
                key: `section ${entry.textContent}`,
                kind: "section-header" as const,
                name: entry.textContent ?? "",
                rowKind: null,
                kindTag: false,
              };
            if (testid === "palette-host-header")
              return {
                key: `host ${entry.getAttribute("data-host-name")}`,
                kind: "host-header" as const,
                name: entry.getAttribute("data-host-name") ?? "",
                rowKind: null,
                kindTag: false,
              };
            return {
              key: `row ${entry.getAttribute("aria-posinset")}`,
              kind: "row" as const,
              name: entry.getAttribute("data-palette-name") ?? "",
              rowKind: entry.getAttribute("data-palette-kind"),
              kindTag:
                entry.querySelector('[data-testid="palette-kind-tag"]') !==
                null,
            };
          },
        );
        const atEnd = el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
        if (!atEnd) el.scrollTop += el.clientHeight;
        return { built, atEnd };
      });
      for (const { key, ...entry } of screen.built)
        if (!seen.has(key)) seen.set(key, entry);
      if (screen.atEnd) return [...seen.values()];
    }
  });
}

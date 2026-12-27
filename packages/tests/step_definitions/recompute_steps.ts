/**
 * The acts of `features/recompute.feature` that no existing step spells: a
 * rest, typing and palette input one key at a time, a counted chord, a counted
 * wheel and zoom, and a line of output read as a line.
 *
 * These scenarios exist to be COUNTED (`support/recomputeTally.ts`), so each
 * step is one act and nothing else: it performs the gesture and lets it land,
 * and the scenario's `Then` proves it did.
 */

import * as assert from "node:assert";
import { Then, When } from "@cucumber/cucumber";
import {
  ACTIVE_TERMINAL,
  readBufferText,
  waitForBufferContains,
} from "../support/buffer.ts";
import {
  ACTIVE_CANVAS_TILE_SELECTOR,
  type KoluWorld,
  POLL_TIMEOUT,
} from "../support/world.ts";
import {
  readCanvasZoom,
  wheelOverCanvasBackground,
  zoomCanvasIn,
} from "./canvas_steps.ts";

/** A FIXED wait, which is the act: idle time is what the idle scenario
 *  counts, and the Background rests so the arrangement's tail (late metadata,
 *  the last fits) is recorded against the rest and not against the act. */
When(
  "nothing happens for {int} seconds",
  async function (this: KoluWorld, seconds: number) {
    await this.page.waitForTimeout(seconds * 1_000);
  },
);

/** Each key is typed only once the one before it has been echoed, so a key is
 *  one whole round trip (browser, server, shell, repaint) and the count per
 *  key means that. No Enter: the text is a shell comment left on the line. */
When(
  "I type {string} into the active terminal one key at a time",
  async function (this: KoluWorld, text: string) {
    await this.focusForTyping("[data-visible]:not([data-sub-terminal])");
    for (let typed = 1; typed <= text.length; typed++) {
      await this.page.keyboard.type(text.charAt(typed - 1));
      await waitForBufferContains(this.page, text.slice(0, typed));
    }
  },
);

/** A whole LINE of output, not a substring: the shell's echo of the command
 *  that printed it (`seq 1 3000`) holds the same digits, and only the
 *  program's own last line is that number alone. */
Then(
  "the active terminal should print the line {string}",
  async function (this: KoluWorld, line: string) {
    await this.page
      .waitForFunction(
        ({ sel, want }) =>
          (window.__readXtermBuffer?.(sel, 0) ?? "")
            .split("\n")
            .some((row) => row.trim() === want),
        { sel: ACTIVE_TERMINAL, want: line },
        { timeout: POLL_TIMEOUT, polling: 50 },
      )
      .catch(async (err: Error) => {
        const buffer = await readBufferText(this.page);
        throw new Error(
          `${err.message}\n— the terminal never printed the line "${line}"; its tail:\n${buffer.slice(-600)}`,
        );
      });
  },
);

/** Which tile was active after each press, first entry the tile the presses
 *  started from. */
const switchTrails = new WeakMap<KoluWorld, (string | null)[]>();

function activeTileId(world: KoluWorld): Promise<string | null> {
  return world.page
    .locator(ACTIVE_CANVAS_TILE_SELECTOR)
    .getAttribute("data-terminal-id");
}

/** The chord pressed and RELEASED each time, as a person jumping back and
 *  forth does: releasing Control ends the cycle, so every press is a jump to
 *  the terminal used before this one. */
When(
  "I press Control+Tab {int} times",
  async function (this: KoluWorld, times: number) {
    const trail = [await activeTileId(this)];
    for (let press = 0; press < times; press++) {
      await this.page.keyboard.press("Control+Tab");
      await this.waitForFrame();
      trail.push(await activeTileId(this));
    }
    switchTrails.set(this, trail);
  },
);

Then(
  "the active terminal should have changed {int} times",
  function (this: KoluWorld, times: number) {
    const trail = switchTrails.get(this);
    assert.ok(trail, "this scenario never pressed Control+Tab");
    const changes = trail.filter(
      (id, at) => at > 0 && id !== null && id !== trail[at - 1],
    ).length;
    assert.equal(
      changes,
      times,
      `the active tile changed ${changes} times over ${trail.length - 1} presses: ${trail.join(" -> ")}`,
    );
  },
);

When(
  "I scroll the wheel over the canvas background {int} times",
  async function (this: KoluWorld, times: number) {
    for (let notch = 0; notch < times; notch++)
      await wheelOverCanvasBackground(this);
  },
);

When(
  "I zoom the canvas in {int} times",
  async function (this: KoluWorld, times: number) {
    // Read before the FIRST gesture: what "the canvas zoom level should have
    // changed" compares with is where the whole act started.
    this.zoomBefore = await readCanvasZoom(this);
    for (let gesture = 0; gesture < times; gesture++) await zoomCanvasIn(this);
  },
);

/** One key, then the frame its filter lands in, then the next: the palette
 *  re-ranks on every key, and a filled input would be one change. */
When(
  "I type {string} into the palette one key at a time",
  async function (this: KoluWorld, text: string) {
    const input = this.page.locator('[data-testid="command-palette"] input');
    await input.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    for (const key of text) {
      await input.press(key);
      await this.waitForFrame();
    }
  },
);

import { Then, When } from "@cucumber/cucumber";
import { ACTIVE_TERMINAL } from "../support/buffer.ts";
import {
  APP_KEY,
  type KoluWorld,
  MOD_KEY,
  POLL_TIMEOUT,
} from "../support/world.ts";

const SHORTCUTS_HELP_SELECTOR = '[data-testid="shortcuts-help"]';

When("I press the shortcuts help shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(`${MOD_KEY}+/`);
  await this.waitForFrame();
});

When(
  "I press the switch to terminal {int} shortcut",
  async function (this: KoluWorld, n: number) {
    await this.page.keyboard.press(`${MOD_KEY}+${n}`);
  },
);

When("I press the next terminal shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(`${MOD_KEY}+Shift+BracketRight`);
});

When("I press the prev terminal shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(`${MOD_KEY}+Shift+BracketLeft`);
});

When("I jump to the previous terminal", async function (this: KoluWorld) {
  await this.page.keyboard.down("Control");
  await this.page.keyboard.press("Tab");
  await this.page.keyboard.up("Control");
  await this.waitForFrame();
});

When(
  "I cycle {int} terminals back by holding Ctrl+Tab",
  async function (this: KoluWorld, n: number) {
    await this.page.keyboard.down("Control");
    for (let i = 0; i < n; i++) await this.page.keyboard.press("Tab");
    await this.page.keyboard.up("Control");
    await this.waitForFrame();
  },
);

When("I press the create terminal shortcut", async function (this: KoluWorld) {
  const countBefore = await this.page
    .locator('[data-testid="canvas-tile"][data-terminal-id]')
    .count();
  await this.page.keyboard.press(`${APP_KEY}+t`);
  // Wait for a new canvas tile to appear
  await this.page
    .locator('[data-testid="canvas-tile"][data-terminal-id]')
    .nth(countBefore)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

When(
  "I press the screenshot terminal shortcut",
  async function (this: KoluWorld) {
    await this.page.keyboard.press(`${MOD_KEY}+Shift+S`);
    await this.waitForFrame();
  },
);

When("I press the maximize toggle shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(`${MOD_KEY}+Shift+M`);
  await this.waitForFrame();
});

When("I press the find shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(`${APP_KEY}+f`);
  await this.waitForFrame();
});

// Press Cmd/Super+F and record whether the app claimed it. A bubble-phase
// window listener reads the event's final `defaultPrevented` AFTER the app's
// capture-phase shortcut listener has run (capture fires before bubble), so it
// sees the app's verdict. `defaultPrevented === false` means the dispatcher
// declined and the browser's native find-in-page would fire — the core promise
// of the focus-scoped chord. We can't observe the browser find UI itself (it's
// chrome, outside the page), so proving the app did NOT eat the chord is the
// load-bearing assertion. Stashed on `window` for the matching Then to read.
//
// The listener is NOT `{ once: true }`: Playwright presses `Meta` down before
// `f`, so a one-shot listener would be consumed by the modifier's
// own keydown and never see the `f` event. Instead it stays installed and only
// records the matching Cmd/Super+F keydown (overwrite-on-match — the lone press
// yields one matching event; the listener leaks harmlessly on the per-scenario
// page). It MUST be an anonymous inline arrow: a named inner function/binding
// makes tsx/esbuild inject a `__name(...)` call that is undefined in the page
// context, so `page.evaluate` throws `ReferenceError: __name is not defined`
// (the same trap `SHADOW_DFS_FN_SRC` in support/shadowDfs.ts dodges via a string).
When(
  "I press the find shortcut, watching for native handoff",
  async function (this: KoluWorld) {
    await this.page.evaluate(() => {
      const w = window as unknown as { __findDefaultPrevented?: boolean };
      w.__findDefaultPrevented = undefined;
      window.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          w.__findDefaultPrevented = e.defaultPrevented;
        }
      });
    });
    await this.page.keyboard.press(`${APP_KEY}+f`);
    await this.waitForFrame();
  },
);

Then(
  "the find shortcut should reach the browser",
  async function (this: KoluWorld) {
    const prevented = await this.page.evaluate(
      () =>
        (window as unknown as { __findDefaultPrevented?: boolean })
          .__findDefaultPrevented,
    );
    // The listener must have fired (defined) and the app must not have
    // prevented the default (false) — so the browser's native find-in-page
    // takes over.
    if (prevented !== false) {
      throw new Error(
        `expected Cmd/Super+F to reach the browser (defaultPrevented false), got ${String(prevented)}`,
      );
    }
  },
);

When("I focus the terminal", async function (this: KoluWorld) {
  // Clicking the active terminal's screen lands keyboard focus in xterm — the
  // same gesture the typing helpers use so input reaches the PTY. From here
  // the find shortcut opens kolu's terminal search (focus is inside the
  // terminal's `data-kolu-terminal-search` subtree).
  await this.canvas.click();
  await this.waitForFrame();
});

const TERMINAL_SEARCH = '[data-testid="terminal-search"]';

Then(
  "the terminal search bar should be visible",
  async function (this: KoluWorld) {
    await this.page
      .locator(TERMINAL_SEARCH)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the terminal search bar should not be visible",
  async function (this: KoluWorld) {
    // The bar lives inside `<Show when={open}>`, so "closed" means detached;
    // `hidden` covers both detached and not-visible.
    await this.page
      .locator(TERMINAL_SEARCH)
      .waitFor({ state: "hidden", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the clipboard image should not be blank",
  async function (this: KoluWorld) {
    // Guards against the html-to-image regression (#589 follow-up) where
    // `toBlob` returned a transparent PNG because Chromium's SVG
    // foreignObject pipeline failed silently. This verification samples
    // the clipboard PNG — if every pixel is transparent or every pixel
    // is pure black, the capture didn't render anything useful.
    const result = await this.page.evaluate(async () => {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!item.types.includes("image/png")) continue;
        const blob = await item.getType("image/png");
        const dataUrl = await new Promise<string>((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result as string);
          fr.readAsDataURL(blob);
        });
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("image decode failed"));
          img.src = dataUrl;
        });
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return { error: "no 2d ctx" };
        ctx.drawImage(img, 0, 0);
        const full = ctx.getImageData(
          0,
          0,
          img.naturalWidth,
          img.naturalHeight,
        ).data;
        const unique = new Set<string>();
        // Stride-2 scan of every pixel — catches glyphs at any row/column.
        for (let i = 0; i < full.length; i += 8) {
          unique.add(`${full[i]},${full[i + 1]},${full[i + 2]},${full[i + 3]}`);
          if (unique.size > 16) break;
        }
        return {
          width: img.naturalWidth,
          height: img.naturalHeight,
          uniqueColors: unique.size,
        };
      }
      return { error: "no image/png in clipboard" };
    });
    if ("error" in result) throw new Error(result.error);
    if (result.uniqueColors < 2) {
      throw new Error(
        `clipboard image appears blank: ${result.width}×${result.height} with ${result.uniqueColors} unique sampled color(s)`,
      );
    }
  },
);

Then(
  "the clipboard image should match the terminal viewport size",
  async function (this: KoluWorld) {
    // Regression guard: the screenshot must capture only the visible viewport
    // (xterm.rows), not the entire scrollback buffer. A 200-line scrollback
    // rendered at cellH ≈ 17 gives ~3400px of terminal body; a 24-row
    // viewport gives ~408px. The threshold below catches that gap regardless
    // of font size or dpr variations.
    const result = await this.page.evaluate(async (sel) => {
      const container = document.querySelector(sel) as
        | (HTMLElement & {
            __xterm?: { rows: number; buffer: { active: { length: number } } };
          })
        | null;
      const xterm = container?.__xterm;
      if (!xterm) return { error: "no __xterm on active terminal" };
      const rows = xterm.rows;
      const bufferLength = xterm.buffer.active.length;
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!item.types.includes("image/png")) continue;
        const blob = await item.getType("image/png");
        const dataUrl = await new Promise<string>((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result as string);
          fr.readAsDataURL(blob);
        });
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("image decode failed"));
          img.src = dataUrl;
        });
        const dpr = window.devicePixelRatio || 1;
        return {
          rows,
          bufferLength,
          logicalHeight: img.naturalHeight / dpr,
        };
      }
      return { error: "no image/png in clipboard" };
    }, ACTIVE_TERMINAL);
    if ("error" in result) throw new Error(result.error);
    if (result.bufferLength <= result.rows * 2) {
      throw new Error(
        `test setup: buffer length ${result.bufferLength} not large enough ` +
          `relative to ${result.rows} visible rows to distinguish viewport ` +
          `capture from scrollback capture`,
      );
    }
    // Per-row upper bound of 30 logical px covers any realistic font size
    // (default cellH ≈ 17). Chrome is 66px (TITLE_H 34 + PAD*2 32); +100 gives
    // additional slack.
    const viewportMax = result.rows * 30 + 100;
    if (result.logicalHeight > viewportMax) {
      throw new Error(
        `screenshot height ${Math.round(result.logicalHeight)}px (logical) ` +
          `exceeds viewport bound ${viewportMax}px — rows=${result.rows}, ` +
          `bufferLength=${result.bufferLength} suggests scrollback capture`,
      );
    }
  },
);

When("I click outside the shortcuts help", async function (this: KoluWorld) {
  await this.page.mouse.click(10, 10);
});

Then("the shortcuts help should be visible", async function (this: KoluWorld) {
  const help = this.page.locator(SHORTCUTS_HELP_SELECTOR);
  await help.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

Then(
  "the shortcuts help should not be visible",
  async function (this: KoluWorld) {
    const help = this.page.locator(SHORTCUTS_HELP_SELECTOR);
    await help.waitFor({ state: "hidden", timeout: POLL_TIMEOUT });
  },
);

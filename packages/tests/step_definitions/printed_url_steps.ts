/**
 * Steps for PRT4 — printed loopback URLs join the scanner.
 *
 * Coordinate-click the xterm web link (same public-API geometry as file-ref
 * clicks). The footnote permits driving the activate path directly if that
 * proves flaky — take that only with a report.
 */

import * as assert from "node:assert";
import type { Page } from "playwright";
import { After, Then, When } from "@cucumber/cucumber";
import {
  ACTIVE_TERMINAL,
  readBufferText,
  waitForBufferContains,
} from "../support/buffer.ts";
import { pollFor } from "../support/poll.ts";
import { type KoluWorld, MOD_KEY, POLL_TIMEOUT } from "../support/world.ts";

/** Two 5 s scan ticks plus room for the surface round trip. */
const PORT_SCAN_TIMEOUT = 25_000;
const FORWARD_TIMEOUT = 15_000;
const LISTENER_START_TIMEOUT = 20_000;

const LISTENING = "kolu-e2e-listening";
const LISTENING_EXPR = '"kolu-e2e"+"-listening"';

/** Path-aware listener: body is `ok:<url>` so the door can prove the path rode
 *  through. Marker is built at runtime so the shell echo cannot satisfy it.
 *  `printPid` appends ` pid=<n>` to the marker — for a detached listener, whose
 *  pid is the only handle left to stop it with. */
function pathAwareListenerCommand(
  port: number,
  host: string,
  opts: { printPid?: boolean } = {},
): string {
  const marker = opts.printPid
    ? `${LISTENING_EXPR}+" pid="+process.pid`
    : LISTENING_EXPR;
  return `'${process.execPath}' -e 'require("http").createServer((q,r)=>r.end("ok:"+q.url)).listen(${port},"${host}",()=>console.log(${marker}))'`;
}

async function waitForListening(world: KoluWorld, port: number): Promise<void> {
  try {
    await waitForBufferContains(world.page, LISTENING, {
      selector: ACTIVE_TERMINAL,
      timeout: LISTENER_START_TIMEOUT,
    });
  } catch {
    const shown = await readBufferText(world.page);
    throw new Error(
      `The listener on port ${port} never bound within ${LISTENER_START_TIMEOUT}ms. ` +
        `The terminal last showed:\n${shown.trimEnd().split("\n").slice(-12).join("\n")}`,
    );
  }
}

/** Pids of detached listeners this worker started. They left the terminal's
 *  process tree on purpose, so closing the terminal does not take them with it:
 *  each scenario that starts one kills it here, or a retry of the same scenario
 *  would meet its own leftover as an `EADDRINUSE`. */
const detachedPids: number[] = [];

After(() => {
  for (const pid of detachedPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      // Already gone is the one expected outcome; anything else is loud.
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
});

/** How long an auto forward must outlive its first reap pass to prove the reaper
 *  saw its listener: two reap intervals (5 s each) plus a scan's slack. */
const REAP_SURVIVAL_MS = 12_000;

/** Where a piece of terminal text sits on the page, and what the page has on
 *  top at that point: `coveredBy` is `null` when the topmost element there is
 *  the terminal itself, or names whatever covers it (a dock overlaying the
 *  tile's edge, a card, a toast). A pointer aimed at a covered point lands
 *  on the cover, so the click it makes says nothing about the terminal. */
type ClickPoint = { x: number; y: number; coveredBy: string | null } | null;

async function findWebLinkPoint(
  world: KoluWorld,
  urlText: string,
): Promise<ClickPoint> {
  return world.page.evaluate(
    ({ sel, target }) => {
      type BufferLine = { translateToString(trim?: boolean): string };
      type XtermForClick = {
        cols: number;
        rows: number;
        buffer: {
          active: {
            viewportY: number;
            getLine(index: number): BufferLine | undefined;
          };
        };
      };
      const container = document.querySelector(sel) as
        | (HTMLElement & { __xterm?: XtermForClick })
        | null;
      const term = container?.__xterm;
      const screen = container?.querySelector(".xterm-screen");
      if (!container || !term || !screen) return null;
      const { active } = term.buffer;
      const top = active.viewportY;
      for (let row = top; row < top + term.rows; row++) {
        const line = active.getLine(row)?.translateToString(true) ?? "";
        const col = line.indexOf(target);
        if (col < 0) continue;
        const rect = screen.getBoundingClientRect();
        const cellW = rect.width / term.cols;
        const cellH = rect.height / term.rows;
        // Aim near the middle of the URL span so the link hit-test lands.
        const mid = col + Math.min(target.length, 12) / 2;
        const x = rect.left + mid * cellW;
        const y = rect.top + (row - top + 0.5) * cellH;
        const hit = document.elementFromPoint(x, y);
        const coveredBy =
          hit !== null && container.contains(hit)
            ? null
            : hit === null
              ? "nothing (off the page)"
              : (hit.closest("[data-testid]")?.getAttribute("data-testid") ??
                hit.tagName.toLowerCase());
        return { x, y, coveredBy };
      }
      return null;
    },
    { sel: ACTIVE_TERMINAL, target: urlText },
  );
}

/** The point to put the pointer on `urlText`, refused while anything but the
 *  terminal sits on top of it there. */
async function resolveWebLinkPoint(
  world: KoluWorld,
  urlText: string,
): Promise<{ x: number; y: number }> {
  await waitForBufferContains(world.page, urlText);
  const point = await pollFor({
    observe: () => findWebLinkPoint(world, urlText),
    isDone: (p) => p !== null && p.coveredBy === null,
    onTimeout: (last, ms) =>
      new Error(
        last === null
          ? `terminal text "${urlText}" had no point on screen after ${ms}ms`
          : `terminal text "${urlText}" is covered by "${last.coveredBy}" at (${Math.round(last.x)}, ${Math.round(last.y)}) after ${ms}ms — a pointer there lands on that, not on the terminal`,
      ),
    timeoutMs: POLL_TIMEOUT,
    intervalMs: 50,
  });
  if (point === null) throw new Error("unreachable: missing web-link point");
  return point;
}

When(
  "I start a path-aware listener on port {int} bound to loopback only",
  async function (this: KoluWorld, port: number) {
    await this.terminalRun(pathAwareListenerCommand(port, "127.0.0.1"));
    await waitForListening(this, port);
  },
);

When(
  "I start a detached path-aware listener on port {int} bound to loopback only",
  async function (this: KoluWorld, port: number) {
    // `( … & )`: the subshell backgrounds the server and exits at once, so the
    // server's parent is gone before it binds and it reparents out of the
    // terminal's process tree — the shape of `odu web-daemon` or anything under
    // `setsid`, without depending on `setsid` being on the PTY's PATH (it is not
    // on darwin). Its stdout is still the PTY, so it can print its own marker.
    const listen = pathAwareListenerCommand(port, "127.0.0.1", {
      printPid: true,
    });
    await this.terminalRun(`( ${listen} & )`);
    await waitForListening(this, port);
    const shown = await readBufferText(this.page);
    const pid = Number(new RegExp(`${LISTENING} pid=(\\d+)`).exec(shown)?.[1]);
    assert.ok(
      Number.isInteger(pid) && pid > 0,
      `the detached listener on port ${port} printed no pid; the terminal showed:\n${shown.trimEnd().split("\n").slice(-6).join("\n")}`,
    );
    detachedPids.push(pid);
  },
);

When("I print the URL {string}", async function (this: KoluWorld, url: string) {
  // Echo only — the shell prints the line, WebLinksAddon linkifies it.
  // Use printf so the URL is not re-expanded by the shell.
  await this.terminalRun(`printf '%s\\n' '${url}'`);
  await waitForBufferContains(this.page, url);
});

When(
  "I click the terminal web link {string}",
  async function (this: KoluWorld, urlText: string) {
    const point = await resolveWebLinkPoint(this, urlText);
    await this.page.mouse.move(point.x, point.y);
    await this.waitForFrame();
    await this.page.mouse.click(point.x, point.y);
    await this.waitForFrame();
  },
);

When(
  "I cmd-click the terminal web link {string}",
  async function (this: KoluWorld, urlText: string) {
    const point = await resolveWebLinkPoint(this, urlText);
    await this.page.mouse.move(point.x, point.y);
    await this.waitForFrame();
    const popup = this.context.waitForEvent("page", {
      timeout: FORWARD_TIMEOUT,
    });
    // MOD_KEY (Cmd / Ctrl), and the shared constant rather than an inlined copy
    // of the rule: this is the BROWSER's open-in-new-tab convention, which
    // `handleWebLink` reads as `metaKey || ctrlKey` — not one of kolu's own
    // chords, so it does not follow `createTerminal` onto Super.
    await this.page.keyboard.down(MOD_KEY);
    await this.page.mouse.click(point.x, point.y);
    await this.page.keyboard.up(MOD_KEY);
    this.externalPopup = await popup;
    await this.waitForFrame();
  },
);

Then(
  "the printed-url card should be open with join state {string}",
  async function (this: KoluWorld, state: string) {
    await pollFor({
      observe: async () => {
        return this.page.evaluate(() => {
          const card = document.querySelector(
            '[data-testid="printed-url-card"]',
          );
          if (card === null) return null;
          return card.getAttribute("data-join");
        });
      },
      isDone: (join) => join === state,
      timeoutMs: PORT_SCAN_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `Expected printed-url card join="${state}" within ${ms}ms; last=${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "the printed-url card should be open without a known listener",
  async function (this: KoluWorld) {
    // macOS 27 hides unclaimed host sockets: absence is then unknown, not empty.
    // Both states must still upgrade to joined when our listener appears.
    await pollFor({
      observe: () =>
        this.page
          .locator('[data-testid="printed-url-card"]')
          .getAttribute("data-join"),
      isDone: (join) => join === "unbacked" || join === "blind",
      timeoutMs: PORT_SCAN_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `Expected printed-url card without a known listener within ${ms}ms; last=${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "the printed-url card should upgrade to join state {string}",
  async function (this: KoluWorld, state: string) {
    // Same assertion as open-with-state, sized for a scan tick after bind.
    await pollFor({
      observe: async () => {
        return this.page.evaluate(() => {
          const card = document.querySelector(
            '[data-testid="printed-url-card"]',
          );
          if (card === null) return null;
          return card.getAttribute("data-join");
        });
      },
      isDone: (join) => join === state,
      timeoutMs: PORT_SCAN_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `Expected live upgrade to join="${state}" within ${ms}ms; last=${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "the printed-url card should not be open",
  async function (this: KoluWorld) {
    await this.waitForFrame();
    const open = await this.page.evaluate(
      () => document.querySelector('[data-testid="printed-url-card"]') !== null,
    );
    assert.strictEqual(open, false, "printed-url card was open");
  },
);

When(
  "I click forward-and-open on the printed-url card",
  async function (this: KoluWorld) {
    const button = this.page.locator(
      '[data-testid="printed-url-forward-open"]',
    );
    await button.waitFor({ state: "visible", timeout: PORT_SCAN_TIMEOUT });
    const popup = this.context.waitForEvent("page", {
      timeout: FORWARD_TIMEOUT,
    });
    await button.click();
    this.externalPopup = await popup;
  },
);

Then(
  "the forwarded tab should load the listener path {string}",
  async function (this: KoluWorld, path: string) {
    const popup = this.externalPopup;
    assert.ok(popup, "no forwarded tab was captured");
    const expected = `ok:${path}`;
    await pollFor({
      observe: async () => {
        try {
          return await popup.evaluate(() => document.body?.textContent ?? "");
        } catch {
          return "";
        }
      },
      isDone: (body) => body.includes(expected),
      timeoutMs: FORWARD_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `The forwarded tab never showed ${JSON.stringify(expected)} within ${elapsedMs}ms — ` +
            `it is at ${popup.url()} showing ${JSON.stringify(last)}`,
        ),
    });
    const url = new URL(popup.url());
    assert.strictEqual(
      url.pathname,
      path,
      `door URL path was ${url.pathname}, expected ${path}`,
    );
    this.forwardedUrl = popup.url();
  },
);

Then(
  "a raw popup should have opened for {string}",
  async function (this: KoluWorld, expected: string) {
    const popup = this.externalPopup;
    assert.ok(popup, "no raw popup was captured");
    // URL may normalize trailing slash; compare origin+path loosely.
    await pollFor({
      observe: () => popup.url(),
      isDone: (u) => {
        if (u === expected || u === expected.replace(/\/$/, "")) return true;
        try {
          const a = new URL(u);
          const b = new URL(expected);
          return a.host === b.host && a.pathname === b.pathname;
        } catch {
          return false;
        }
      },
      timeoutMs: FORWARD_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `Raw popup URL was ${JSON.stringify(last)}, expected ${expected} (${ms}ms)`,
        ),
    });
  },
);

Then(
  "the printed-url card should mark the server detached",
  async function (this: KoluWorld) {
    // Detached means no terminal's process subtree holds the listener — the card
    // says so rather than naming a terminal, and shows the owner's command line.
    const owner = this.page.locator('[data-testid="printed-url-owner"]');
    await owner.waitFor({ state: "visible", timeout: PORT_SCAN_TIMEOUT });
    await this.page
      .locator('[data-testid="printed-url-detached"]')
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const text = (await owner.textContent()) ?? "";
    assert.ok(
      text.includes("createServer"),
      `the card's owner line should carry the server's command line; it read ${JSON.stringify(text)}`,
    );
  },
);

Then(
  "the inspector should show port {int} as a detached server of this terminal",
  async function (this: KoluWorld, port: number) {
    // In the FROM-THIS-TERMINAL group, though no subtree of this terminal holds
    // it: the terminal printed its URL and the host's scan holds the listener.
    const row = await pollFor({
      observe: () =>
        this.page.evaluate((p) => {
          const el = document.querySelector(
            `[data-testid="inspector-ports"] [data-testid="inspector-port-row"][data-port="${p}"]`,
          );
          if (el === null) return null;
          return {
            group: el.getAttribute("data-group"),
            detached:
              el.querySelector('[data-testid="inspector-port-detached"]') !==
              null,
          };
        }, port),
      isDone: (r) => r?.detached === true,
      timeoutMs: PORT_SCAN_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `port ${port} was not shown as detached within ${elapsedMs}ms; the row was ${JSON.stringify(last)}`,
        ),
    });
    assert.strictEqual(row?.group, "here");
  },
);

Then(
  "the forward for port {int} should survive the reaper",
  async function (this: KoluWorld, port: number) {
    // The reaper closes an `auto` door once the host's scan no longer holds its
    // listener. When its evidence was only the terminals' own ports, a door onto
    // a detached server died within one reap interval. Held continuously across
    // two intervals, the door proves the reaper sees the host.
    const began = Date.now();
    while (Date.now() - began < REAP_SURVIVAL_MS) {
      const forwarded = await this.page.evaluate(
        (p) =>
          document.querySelector(
            `[data-testid="inspector-ports"] [data-port="${p}"][data-forwarded="yes"]`,
          ) !== null,
        port,
      );
      assert.ok(
        forwarded,
        `the forward for port ${port} was closed ${Date.now() - began}ms into the reap window`,
      );
      await this.page.waitForTimeout(500);
    }
  },
);

// ─── Hyperlinks (OSC 8): the address hides behind the text ───────────────────

/** The made-up host a hyperlink scenario opens. Routed below, so the tab it
 *  opens commits without leaving the machine. */
const HYPERLINK_TEST_ORIGIN = "http://osc8.kolu-e2e.test";

/** What a scenario's hyperlink clicks led to: every page the context opened
 *  and every browser dialog the kolu page raised (each dismissed). xterm's
 *  own OSC 8 default is a `confirm` box, so a dialog here is the defect. */
interface HyperlinkWatch {
  pages: Page[];
  dialogs: string[];
}
const hyperlinkWatches = new WeakMap<KoluWorld, HyperlinkWatch>();

async function hyperlinkWatch(world: KoluWorld): Promise<HyperlinkWatch> {
  const known = hyperlinkWatches.get(world);
  if (known) return known;
  const watch: HyperlinkWatch = { pages: [], dialogs: [] };
  hyperlinkWatches.set(world, watch);
  world.context.on("page", (p) => watch.pages.push(p));
  world.page.on("dialog", (d) => {
    watch.dialogs.push(d.message());
    void d.dismiss();
  });
  await world.context.route(`${HYPERLINK_TEST_ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/plain", body: "kolu e2e hyperlink" }),
  );
  return watch;
}

/** The shell line that prints `text` as a hyperlink to `url`. The text goes in
 *  as two printf arguments, so the shell's echo of this command never holds it
 *  whole: the only place it reads whole is the link the program printed, which
 *  is what a click must land on. */
function hyperlinkCommand(url: string, text: string): string {
  const half = Math.ceil(text.length / 2);
  return `printf '\\033]8;;%s\\033\\\\%s%s\\033]8;;\\033\\\\\\n' '${url}' '${text.slice(0, half)}' '${text.slice(half)}'`;
}

When(
  "I print a hyperlink to {string} reading {string}",
  async function (this: KoluWorld, url: string, text: string) {
    await hyperlinkWatch(this);
    await this.terminalRun(hyperlinkCommand(url, text));
    await waitForBufferContains(this.page, text);
  },
);

When(
  "I print a hyperlink to {string} reading {string} in the sub-terminal",
  async function (this: KoluWorld, url: string, text: string) {
    await hyperlinkWatch(this);
    const sub = "[data-sub-terminal][data-visible]";
    await this.focusForTyping(sub);
    await this.page.keyboard.type(hyperlinkCommand(url, text));
    await this.page.keyboard.press("Enter");
    await waitForBufferContains(this.page, text, { selector: sub });
  },
);

/** One cell of a piece of terminal text, read through xterm's public cell API:
 *  what a link looks like to the renderer (a link cell answers `isUnderline()`
 *  with no underline style of its own; an SGR 4 underline has style 1). */
interface CellRead {
  chars: string;
  underline: number;
  underlineStyle: number;
}

/** The cells of `text` in the focused terminal, or `null` while it is not on
 *  screen. */
function readTextCells(page: Page, text: string): Promise<CellRead[] | null> {
  return page.evaluate(
    ({ sel, target }) => {
      type Cell = {
        getChars(): string;
        isUnderline(): number;
        getUnderlineStyle(): number;
      };
      type Line = {
        translateToString(trim?: boolean): string;
        getCell(x: number): Cell | undefined;
      };
      type XtermForCells = {
        rows: number;
        buffer: {
          active: { viewportY: number; getLine(y: number): Line | undefined };
        };
      };
      const container = document.querySelector(sel) as
        | (HTMLElement & { __xterm?: XtermForCells })
        | null;
      const term = container?.__xterm;
      if (!term) return null;
      const { active } = term.buffer;
      for (
        let row = active.viewportY;
        row < active.viewportY + term.rows;
        row++
      ) {
        const line = active.getLine(row);
        const col = line?.translateToString(true).indexOf(target) ?? -1;
        if (!line || col < 0) continue;
        return Array.from({ length: target.length }, (_, i) => {
          const cell = line.getCell(col + i);
          return {
            chars: cell?.getChars() ?? "",
            underline: cell?.isUnderline() ?? 0,
            underlineStyle: cell?.getUnderlineStyle() ?? 0,
          };
        });
      }
      return null;
    },
    { sel: ACTIVE_TERMINAL, target: text },
  );
}

const notedCells = new WeakMap<KoluWorld, Map<string, CellRead[]>>();

When(
  "I note the cells of the hyperlink text {string}",
  async function (this: KoluWorld, text: string) {
    await waitForBufferContains(this.page, text);
    const cells = await readTextCells(this.page, text);
    assert.ok(cells, `the text "${text}" is not on screen`);
    const noted = notedCells.get(this) ?? new Map<string, CellRead[]>();
    noted.set(text, cells);
    notedCells.set(this, noted);
  },
);

Then(
  "the cells of the hyperlink text {string} should read as noted",
  async function (this: KoluWorld, text: string) {
    const want = notedCells.get(this)?.get(text);
    assert.ok(want, `the cells of "${text}" were never noted`);
    await pollFor({
      observe: () => readTextCells(this.page, text),
      isDone: (got) => JSON.stringify(got) === JSON.stringify(want),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `The cells of "${text}" still differ from before after ${ms}ms; before=${JSON.stringify(want)} now=${JSON.stringify(last)}`,
        ),
    });
  },
);

/** How long scrolling back may take to page older history in: one fetch per
 *  scroll, each a round trip to the daemon. */
const SCROLLBACK_TIMEOUT = 30_000;

When(
  "I scroll the terminal back until the hyperlink text {string} is on screen",
  { timeout: SCROLLBACK_TIMEOUT + 10_000 },
  async function (this: KoluWorld, text: string) {
    // Page up as a person does (Shift+PageUp, a scroll input the scroll lock
    // honours, so it holds the view where they scrolled it). Each time the view
    // nears the top of what the page holds, its backfill fetches older lines
    // from the daemon and splices them in above. Keep going until `text` sits
    // in the view.
    await this.focusForTyping(ACTIVE_TERMINAL);
    await pollFor({
      observe: async () => {
        for (let i = 0; i < 5; i++)
          await this.page.keyboard.press("Shift+PageUp");
        return this.page.evaluate(
          ({ sel, target }) => {
            type Term = {
              rows: number;
              buffer: {
                active: {
                  length: number;
                  viewportY: number;
                  getLine(
                    y: number,
                  ): { translateToString(trim?: boolean): string } | undefined;
                };
              };
            };
            const term = (
              document.querySelector(sel) as
                | (HTMLElement & { __xterm?: Term })
                | null
            )?.__xterm;
            if (!term) return null;
            const { active } = term.buffer;
            let row = -1;
            for (let y = 0; y < active.length && row < 0; y++) {
              if (active.getLine(y)?.translateToString(true).includes(target))
                row = y;
            }
            return {
              row,
              viewportY: active.viewportY,
              rows: term.rows,
              length: active.length,
              top: active.getLine(active.viewportY)?.translateToString(true),
            };
          },
          { sel: ACTIVE_TERMINAL, target: text },
        );
      },
      isDone: (at) =>
        at !== null &&
        at.row >= at.viewportY &&
        at.row < at.viewportY + at.rows,
      timeoutMs: SCROLLBACK_TIMEOUT,
      intervalMs: 200,
      onTimeout: (last, ms) =>
        new Error(
          `"${text}" never came into view within ${ms}ms of scrolling up; last=${JSON.stringify(last)}`,
        ),
    });
    await this.waitForFrame();
  },
);

When(
  "I hover the hyperlink text {string}",
  async function (this: KoluWorld, text: string) {
    const point = await resolveWebLinkPoint(this, text);
    await this.page.mouse.move(point.x, point.y);
    await this.waitForFrame();
  },
);

When(
  "I click the hyperlink text {string}",
  async function (this: KoluWorld, text: string) {
    const point = await resolveWebLinkPoint(this, text);
    await this.page.mouse.move(point.x, point.y);
    await this.waitForFrame();
    await this.page.mouse.click(point.x, point.y);
    await this.waitForFrame();
  },
);

When(
  "I cmd-click the hyperlink text {string}",
  async function (this: KoluWorld, text: string) {
    const point = await resolveWebLinkPoint(this, text);
    await this.page.mouse.move(point.x, point.y);
    await this.waitForFrame();
    const popup = this.context.waitForEvent("page", {
      timeout: FORWARD_TIMEOUT,
    });
    // MOD_KEY: the browser's open-in-new-tab convention, as for a printed URL.
    await this.page.keyboard.down(MOD_KEY);
    await this.page.mouse.click(point.x, point.y);
    await this.page.keyboard.up(MOD_KEY);
    this.externalPopup = await popup;
    await this.waitForFrame();
  },
);

Then(
  "the link hover label should show {string}",
  async function (this: KoluWorld, expected: string) {
    const label = this.page.locator('[data-testid="link-hover-label"]');
    await pollFor({
      observe: async () =>
        (await label.count()) === 0 ? null : await label.textContent(),
      isDone: (shown) => shown === expected,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `The link hover label never showed ${JSON.stringify(expected)} within ${ms}ms; last=${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "the link hover label should not be shown",
  async function (this: KoluWorld) {
    await this.waitForFrame();
    const count = await this.page
      .locator('[data-testid="link-hover-label"]')
      .count();
    assert.strictEqual(count, 0, "the link hover label was shown");
  },
);

Then(
  "a new page should have opened for {string}",
  async function (this: KoluWorld, expected: string) {
    const watch = await hyperlinkWatch(this);
    const want = new URL(expected).href;
    await pollFor({
      observe: () => Promise.resolve(watch.pages.map((p) => p.url())),
      isDone: (urls) => urls.includes(want),
      timeoutMs: FORWARD_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `No page opened at ${want} within ${ms}ms; pages opened: ${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "no browser dialog should have appeared",
  async function (this: KoluWorld) {
    const watch = await hyperlinkWatch(this);
    assert.deepStrictEqual(
      watch.dialogs,
      [],
      `a browser dialog appeared: ${JSON.stringify(watch.dialogs)}`,
    );
  },
);

/** How long a click that must open nothing is given to open something. A
 *  link's open is synchronous with the click, so this is generous. */
const NOTHING_OPENS_MS = 1_500;

Then(
  "nothing should have opened from the click",
  async function (this: KoluWorld) {
    const watch = await hyperlinkWatch(this);
    await this.page.waitForTimeout(NOTHING_OPENS_MS);
    assert.deepStrictEqual(
      watch.pages.map((p) => p.url()),
      [],
      "a page opened",
    );
    assert.deepStrictEqual(watch.dialogs, [], "a browser dialog appeared");
    const card = await this.page
      .locator('[data-testid="printed-url-card"]')
      .count();
    assert.strictEqual(card, 0, "the printed-url card opened");
  },
);

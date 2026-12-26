// @vitest-environment happy-dom
/** THE PALETTE BUILDS THE ROWS NEAR THE VIEW, AND THE LIST IS STILL THE LIST.
 *
 *  A root search's first letter matches several hundred commands, and a row
 *  exists only while it is near the view (`palette/paletteWindow.ts`). What
 *  a user can do with the list is the same as if every row existed: arrow to
 *  any row, see it when they get there, press it, and have a press survive
 *  the list moving under it.
 *
 *  The real row component is used, so "selected" and "position" are read off
 *  the option the way a screen reader reads them. */

import {
  diagnosticLine,
  takeSolidDiagnostics,
} from "@kolu/solid-test-setup/setup";
import {
  installComputedAnimationName,
  installResizeObserver,
} from "@kolu/solid-test-setup/fakes";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { PaletteItem } from "./CommandPalette";
import {
  deliverPaletteScroll,
  layOutPaletteList,
} from "./palette/paletteListLayout.testlib";
import { PALETTE_SCROLL_AHEAD } from "./palette/paletteWindow";

vi.mock("./settings/useTips", () => ({
  useTips: () => ({ peekAmbientTipText: () => "" }),
}));
vi.mock("./useViewState", () => ({
  useViewState: () => ({ activeId: () => null }),
}));
vi.mock("./wire", () => ({
  encActiveHost: () => "local",
  encBootHost: "local",
  activeHost: () => ({ kind: "local" }),
  padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
}));
vi.mock("./host/useHostKaval", () => ({
  useHostKavalChain: () => () => ({ kind: "serving" }),
}));
vi.mock("./attention/useAttentionFacts", () => ({
  useAttentionFacts: () => ({
    attentionOf: () => ({ klass: "idle" as const, live: false }),
  }),
}));
vi.mock("./palette/CreateIdentityPreview", () => ({ default: () => null }));
// The real dialog's presence gate reads `animation-name` to tell a running
// exit animation from none; happy-dom computes the empty string for it.
installComputedAnimationName();
// The list's height is laid out through the platform fake under the size
// primitive, installed before the palette is imported.
const layout = installResizeObserver();

const { default: CommandPalette } = await import("./CommandPalette");

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

/** How many commands the palette holds, and how tall its list is laid out. */
const COMMANDS = 300;
const LIST_HEIGHT_PX = 400;

const commandName = (n: number): string =>
  `Command ${String(n).padStart(3, "0")}`;

/** The commands, in the order given, each reporting its own number. */
const commandsIn = (
  order: readonly number[],
  ran: (n: number) => void,
): PaletteItem[] =>
  order.map((n) => ({
    kind: "action",
    name: commandName(n),
    onSelect: () => ran(n),
  }));

const inOrder = (): number[] => Array.from({ length: COMMANDS }, (_, n) => n);

const options = (): Element[] => [
  ...document.querySelectorAll('[role="option"]'),
];

/** The option at a 1-based position in the WHOLE list, if it is built. */
const optionAt = (position: number): Element | null =>
  document.querySelector(`[role="option"][aria-posinset="${position}"]`);

const selectedPosition = (): string | null =>
  document
    .querySelector('[role="option"][aria-selected="true"]')
    ?.getAttribute("aria-posinset") ?? null;

const input = (): HTMLInputElement => {
  const el = document.querySelector("input");
  if (!el) throw new Error("the palette rendered no search input");
  return el;
};

const type = (text: string): void => {
  const field = input();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};

/** The laid-out list's scroll container, set by {@link openAndType}. */
let scroller: HTMLElement;

/** Press a key, then let the browser's part happen: the highlight may have
 *  moved the view, and a moved view is reported before the next frame. */
const press = (key: string, times = 1): void => {
  for (let i = 0; i < times; i++) {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
    deliverPaletteScroll(scroller);
  }
};

const drained = (): string[] => takeSolidDiagnostics().map(diagnosticLine);

/** A palette close MEASURES: the dialog's overlay and content presences each
 *  read whether their element has an exit animation to play, the ledgered
 *  `createPresence.exit` relay (`MEASUREMENT_RELAY_TEARS` in
 *  `kolu-common/solidDiagnostics`). Solid reports a relay once per test, so
 *  a test that closes the palette — running a command closes it — leaves
 *  exactly these two lines. */
const CLOSE_MEASURED = [
  "[info] EFFECT_RELAY_TEAR createPresence.exit wrote createPresence.presentState",
  "[info] EFFECT_RELAY_TEAR createPresence.exit wrote createPresence.presentState",
];

/** An open palette of {@link COMMANDS} commands whose list is laid out
 *  {@link LIST_HEIGHT_PX} tall, after one letter that matches every one. */
function openAndType(ran: (n: number) => void = () => {}) {
  const [commands, setCommands] = createSignal(commandsIn(inOrder(), ran));
  const [open, setOpen] = createSignal(true);
  dispose = render(
    () => (
      <CommandPalette
        commands={commands}
        open={open()}
        onOpenChange={setOpen}
      />
    ),
    document.body,
  );
  flush();
  scroller = layOutPaletteList(layout, LIST_HEIGHT_PX);
  type("c");
  return { setCommands, setOpen };
}

it("builds fewer than 60 of 300 matches, and each says where it is among all 300", () => {
  openAndType();
  const built = options();
  // More than the overscan alone: the list's height reached the window.
  expect(built.length).toBeGreaterThan(PALETTE_SCROLL_AHEAD);
  expect(built.length).toBeLessThan(60);
  // The list starts at its top, and every option counts the whole list.
  expect(built[0]?.getAttribute("data-palette-name")).toBe(commandName(0));
  expect(built[0]?.getAttribute("aria-posinset")).toBe("1");
  expect(new Set(built.map((el) => el.getAttribute("aria-setsize")))).toEqual(
    new Set([String(COMMANDS)]),
  );
  expect(drained()).toEqual([]);
});

it("arrows to a row far below the view and back, building each on the way", () => {
  openAndType();
  expect(selectedPosition()).toBe("1");
  expect(optionAt(101)).toBeNull();

  press("ArrowDown", 100);
  // The row the highlight reached is built and selected; the first is gone.
  expect(optionAt(101)?.getAttribute("data-palette-name")).toBe(
    commandName(100),
  );
  expect(selectedPosition()).toBe("101");
  expect(optionAt(1)).toBeNull();

  press("ArrowUp", 100);
  expect(optionAt(1)?.getAttribute("data-palette-name")).toBe(commandName(0));
  expect(selectedPosition()).toBe("1");
  // The top is the top: one more step up does not wrap to the last row.
  press("ArrowUp");
  expect(selectedPosition()).toBe("1");
  expect(optionAt(COMMANDS)).toBeNull();
  expect(drained()).toEqual([]);
});

it("leaves the view where the user scrolled it when a row above the highlight is measured", () => {
  openAndType();
  press("ArrowDown", 100);
  const broughtTo = scroller.scrollTop;
  // The user scrolls up, away from the highlighted row.
  const scrolledTo = broughtTo - 340;
  scroller.scrollTop = scrolledTo;
  deliverPaletteScroll(scroller);
  // A row between the view and the highlight turns out taller than assumed,
  // which moves the highlighted row down the list.
  const above = optionAt(91)?.parentElement;
  if (!above) throw new Error("the row ten above the highlight is not built");
  layout.setSize(above, { width: 600, height: 80 });
  layout.deliver([above]);
  flush();
  expect(scroller.scrollTop).toBe(scrolledTo);
  // The highlight moving is what brings the view back to it.
  press("ArrowDown");
  expect(selectedPosition()).toBe("102");
  expect(scroller.scrollTop).toBeGreaterThan(broughtTo);
  expect(drained()).toEqual([]);
});

it("starts from the top again when the palette is shut and reopened", () => {
  const { setOpen } = openAndType();
  press("ArrowDown", 100);
  expect(optionAt(1)).toBeNull();
  const shutAt = scroller.scrollTop;
  expect(shutAt).toBeGreaterThan(0);
  // Shut: the list keeps its box, so it stays where it was scrolled to and
  // nothing is reported.
  setOpen(false);
  flush();
  expect(scroller.scrollTop).toBe(shutAt);
  // Reopened, the highlight is back on the first row, which is above the
  // view: bringing it into view is what moves the list.
  setOpen(true);
  flush();
  expect(scroller.scrollTop).toBeLessThan(shutAt);
  // The browser reports that move, and the rows at the top are built.
  deliverPaletteScroll(scroller);
  expect(optionAt(1)?.getAttribute("data-palette-name")).toBe(commandName(0));
  expect(selectedPosition()).toBe("1");
  expect(drained()).toEqual(CLOSE_MEASURED);
});

it("keeps the highlighted row built while a window too short squeezes the list to nothing", () => {
  openAndType();
  press("ArrowDown", 12);
  expect(selectedPosition()).toBe("13");
  // The window is made too short to show any of the list.
  layout.setSize(scroller, { width: 640, height: 0 });
  layout.deliver([scroller]);
  flush();
  expect(selectedPosition()).toBe("13");
  // The highlight is still followed: each row it reaches is built.
  press("ArrowDown", 30);
  expect(selectedPosition()).toBe("43");
  expect(drained()).toEqual([]);
});

it("runs the command of a built row that is clicked", () => {
  const ran = vi.fn();
  openAndType(ran);
  press("ArrowDown", 100);
  const row = optionAt(96);
  if (!row) throw new Error("the row five above the highlight is not built");
  row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  flush();
  expect(ran).toHaveBeenCalledExactlyOnceWith(95);
  expect(drained()).toEqual(CLOSE_MEASURED);
});

it("runs the pressed command when the list reorders between pointer down and up", () => {
  const ran = vi.fn();
  const { setCommands } = openAndType(ran);
  const pressed = optionAt(6);
  if (!pressed) throw new Error("the sixth row is not built");
  expect(pressed.getAttribute("data-palette-name")).toBe(commandName(5));
  pressed.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  // The first ten commands arrive in reverse: the pressed one moves from the
  // sixth place to the fifth.
  const order = inOrder();
  order.splice(0, 10, ...order.slice(0, 10).reverse());
  setCommands(commandsIn(order, ran));
  flush();
  // Click synthesis needs the SAME element to survive the press.
  expect(optionAt(5)).toBe(pressed);
  pressed.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  pressed.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  flush();
  expect(ran).toHaveBeenCalledExactlyOnceWith(5);
  expect(drained()).toEqual(CLOSE_MEASURED);
});

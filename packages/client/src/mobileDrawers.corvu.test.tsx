// @vitest-environment happy-dom

/** THE REAL CORVU DRAWERS, AS KOLU MOUNTS THEM — opened by a MOUSE CLICK,
 *  dragged with real pointer events, and closed, three gestures over.
 *
 *  Two questions are answered here, both of which were previously answered by
 *  reading the library instead of running it:
 *
 *  1. **No corvu effect raises a relay tear in kolu's usage.** The whole
 *     diagnostics drain is asserted empty after every gesture, so any write a
 *     corvu effect makes from an effect's function (the shape that tears) would
 *     fail this file. `@corvu-next/drawer` is the real library here — only the
 *     SHEET CONTENTS (the dock list, the chrome sheet) and the stores behind
 *     them are stood in for, because they are not the subject and their own
 *     findings would drown corvu's.
 *
 *  2. **kolu#977 is gone.** The two drawers below each carried a
 *     `snapPoints={[0, 1]}` whose only job was to pass corvu's own default
 *     explicitly: on corvu 0.2.4 a drawer opened by a MOUSE CLICK (never by a
 *     tap) read that signal before the default attached and threw. Neither
 *     drawer states `snapPoints` now, and both are opened here the way a mouse
 *     produces a click — pointerdown, mousedown, pointerup, mouseup, click — so
 *     the crash would be this file's failure, not a phone user's.
 *
 *  The gestures are driven on FAKE TIMERS: corvu's open path runs in
 *  `afterPaint` (a double `requestAnimationFrame`) and its drag release weighs
 *  the pointer's velocity by wall-clock milliseconds. Both are the test's to
 *  advance, so a drag that should snap back open never closes because the
 *  machine was quick. */

import {
  installComputedAnimationName,
  installComputedTransitionDuration,
} from "@kolu/solid-test-setup/fakes";
import {
  diagnosticLine,
  takeSolidDiagnostics,
} from "@kolu/solid-test-setup/setup";
import { flush } from "solid-js";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The two CSS initial values happy-dom computes as the empty string and corvu
// reads as "a transition/animation is still running" — installed before the
// components are imported, as any `vi.stubGlobal` is, so a closed drawer
// actually unmounts here as it does in a browser (neither sheet carries a
// transition or an animation).
installComputedAnimationName();
installComputedTransitionDuration();

vi.mock("./canvas/dock/DockList", () => ({
  DockList: () => <div data-testid="dock-list" />,
}));
vi.mock("./MobileChromeSheet", () => ({
  default: () => <div data-testid="chrome-sheet" />,
}));
vi.mock("./conductor/useConductorFacts", () => ({
  useConductorBadge: () => ({ waiting: () => 0 }),
}));
vi.mock("./conductor/useConductorMode", () => ({
  conductorMode: () => false,
}));
vi.mock("./terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    activeId: () => null,
    setActiveSilently: () => {},
    focusTerminalSilently: () => {},
    getDisplayInfo: () => null,
    getMetadata: () => null,
  }),
}));
vi.mock("./tile/useTileStore", () => ({
  useTileStore: () => ({ isActiveTile: () => true }),
}));
vi.mock("./ui/StaleBadge", () => ({
  clientStale: () => false,
  StaleBadge: () => null,
}));

import MobilePullChrome from "./MobilePullChrome";
import MobileTileView from "./MobileTileView";
import { Shown } from "./ui/shown";
import { setChromeDrawerOpen } from "./useChromeDrawer";

/** The size happy-dom does not lay out. Corvu divides a drag's pixels by the
 *  drawer's own extent to pick a snap point, so the sheet is given one. */
const SHEET_PX = 320;

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

beforeEach(() => {
  // `requestAnimationFrame` is faked along with the clock: happy-dom answers
  // it from a real `setImmediate` no clock reaches, and corvu runs an opening
  // and a closing drawer's state change in `afterPaint` — two frames deep.
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  for (const dimension of ["offsetWidth", "offsetHeight"]) {
    Object.defineProperty(HTMLElement.prototype, dimension, {
      configurable: true,
      get: () => SHEET_PX,
    });
  }
});

afterEach(() => {
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
  setChromeDrawerOpen(false);
  vi.useRealTimers();
});

function mount(ui: () => JSX.Element): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(ui, host);
  flush();
  return host;
}

/** Let corvu's `afterPaint` (a double `requestAnimationFrame`) run, then the
 *  reactive work it scheduled. */
function paint(): void {
  vi.advanceTimersByTime(32);
  flush();
}

function pointerEvent(
  type: string,
  init: { clientX: number; clientY: number },
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    clientX: init.clientX,
    clientY: init.clientY,
  });
}

function mouseEvent(
  type: string,
  init: { clientX: number; clientY: number },
): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: type === "mouseup" || type === "click" ? 0 : 1,
    clientX: init.clientX,
    clientY: init.clientY,
  });
}

/** A MOUSE click, in the order a browser fires it. This is the path kolu#977
 *  crashed on; a tap arrives as `touchstart`/`touchend` and never reached it.
 *
 *  It ends on a microtask, as every real gesture does: corvu's open state is
 *  a controlled signal that holds the value it last reported until the
 *  consumer's answer arrives, and drops that hold in a microtask. A gesture
 *  chain with no checkpoint between its halves would still be holding the
 *  previous one's value, and the next write would look like no change at
 *  all. */
async function click(target: HTMLElement): Promise<void> {
  const at = { clientX: 8, clientY: 8 };
  target.dispatchEvent(pointerEvent("pointerdown", at));
  target.dispatchEvent(mouseEvent("mousedown", at));
  target.dispatchEvent(pointerEvent("pointerup", at));
  target.dispatchEvent(mouseEvent("mouseup", at));
  target.dispatchEvent(mouseEvent("click", at));
  flush();
  await Promise.resolve();
}

/** Drag the sheet by `delta` along its axis and release. Every pointer event
 *  is dispatched ON THE SHEET and bubbles to the document listeners corvu
 *  binds while the drawer is open — the way a browser delivers a move, whose
 *  target is the element under the pointer and whose scroll corvu reads.
 *
 *  A gesture is FOUR moves, as a real one is many, and the first is a single
 *  pixel: corvu ignores a move under 0.3px and takes the drag's ORIGIN from
 *  the first move it accepts, not from the pointer going down, so a gesture
 *  whose first move jumps the whole distance travels nothing. The last move
 *  lands where the one before it did, a beat later, so the release reads a
 *  SETTLED pointer: corvu weighs a release by the distance covered since a
 *  cached position and resets that cache after `velocityCacheReset` (200ms).
 *  Without the pause the release would carry the whole drag's distance in a
 *  single millisecond and skip every snap point. */
async function drag(
  content: HTMLElement,
  axis: "x" | "y",
  delta: number,
): Promise<void> {
  const at = (travelled: number) =>
    axis === "x"
      ? { clientX: 160 + travelled, clientY: 160 }
      : { clientX: 160, clientY: 160 + travelled };
  content.dispatchEvent(pointerEvent("pointerdown", at(0)));
  content.dispatchEvent(pointerEvent("pointermove", at(Math.sign(delta))));
  content.dispatchEvent(pointerEvent("pointermove", at(delta / 2)));
  content.dispatchEvent(pointerEvent("pointermove", at(delta)));
  flush();
  vi.advanceTimersByTime(250);
  content.dispatchEvent(pointerEvent("pointermove", at(delta)));
  flush();
  content.dispatchEvent(pointerEvent("pointerup", at(delta)));
  flush();
  paint();
  // The release's own microtask checkpoint — see `click`.
  await Promise.resolve();
}

const found = (testId: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

const sheet = (testId: string): HTMLElement => {
  const element = found(testId);
  if (!element) throw new Error(`${testId} is not mounted`);
  return element;
};

/** The drawer's own content element — what corvu drags. */
const drawerContent = (testId: string): HTMLElement => {
  const content = sheet(testId).closest<HTMLElement>(
    "[data-corvu-drawer-content]",
  );
  if (!content) throw new Error(`${testId} has no drawer content`);
  return content;
};

/** The whole drain, each finding as one line (`diagnosticLine`), every grade. */
/** A close MEASURES: each presence that closes (the overlay's and the
 *  content's) reads whether its element has an exit animation to play, the
 *  ledgered `createPresence.exit` relay (`MEASUREMENT_RELAY_TEARS` in
 *  `kolu-common/solidDiagnostics`). The FIRST close's frame holds exactly
 *  these; Solid reports a relay once, and the repeats raise nothing. */
const CLOSE_MEASURED = [
  "[info] EFFECT_RELAY_TEAR createPresence.exit wrote createPresence.presentState",
  "[info] EFFECT_RELAY_TEAR createPresence.exit wrote createPresence.presentState",
];

const drained = (): string[] => takeSolidDiagnostics().map(diagnosticLine);

it("opens the dock drawer on a mouse click, drags it and closes it", async () => {
  mount(() => (
    <Shown value={() => true}>
      <MobileTileView
        orderedIds={[]}
        renderBody={() => <div data-testid="tile-body" />}
      />
    </Shown>
  ));
  expect(drained()).toEqual([]);

  for (let gesture = 0; gesture < 3; gesture++) {
    expect(found("mobile-dock-sheet")).toBeNull();

    await click(sheet("mobile-dock-handle"));
    paint();
    expect(found("mobile-dock-sheet")).not.toBeNull();
    expect(drained()).toEqual([]);

    // A short pull that snaps back: the sheet stays open.
    await drag(drawerContent("mobile-dock-sheet"), "x", -40);
    expect(found("mobile-dock-sheet")).not.toBeNull();
    expect(drained()).toEqual([]);

    // A pull past the halfway mark: the sheet goes.
    await drag(drawerContent("mobile-dock-sheet"), "x", -280);
    paint();
    expect(found("mobile-dock-sheet")).toBeNull();
    expect(drained()).toEqual(gesture === 0 ? CLOSE_MEASURED : []);
  }
});

it("opens the chrome drawer on a mouse click, drags it and closes it", async () => {
  mount(() => (
    <MobilePullChrome status="open" appTitle="kolu" onOpenPalette={() => {}} />
  ));
  expect(drained()).toEqual([]);

  for (let gesture = 0; gesture < 3; gesture++) {
    expect(found("chrome-sheet")).toBeNull();

    await click(sheet("mobile-pull-handle"));
    paint();
    expect(found("chrome-sheet")).not.toBeNull();
    expect(drained()).toEqual([]);

    // The top sheet is pulled back up a little: it snaps open again.
    await drag(drawerContent("chrome-sheet"), "y", -40);
    expect(found("chrome-sheet")).not.toBeNull();
    expect(drained()).toEqual([]);

    // And then all the way up: it goes.
    await drag(drawerContent("chrome-sheet"), "y", -280);
    paint();
    expect(found("chrome-sheet")).toBeNull();
    expect(drained()).toEqual(gesture === 0 ? CLOSE_MEASURED : []);
  }
});

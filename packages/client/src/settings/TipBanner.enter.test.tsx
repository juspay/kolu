// @vitest-environment happy-dom
/**
 * THE TIP'S ENTRANCE IS THE STYLESHEET'S, NOT A SIGNAL'S.
 *
 * The banner used to animate itself: render off-screen, then flip a `visible`
 * signal from inside `requestAnimationFrame` so the CSS transition had two
 * paints to run between. That frame moved a reactive WRITE out of an effect's
 * second function — the banner's own class binding re-ran a frame after the
 * tip arrived, for no fact that had changed in between.
 *
 * The entrance is a one-shot keyframe animation now (`index.css`,
 * `.tip-banner-in`), so a mounted banner is already in its final position: no
 * frame is asked of the browser, and the class a tip renders with is the
 * class it keeps. This counts the banner's own class writes across three
 * tips — the real component, its real `<Show>`, its real Portal.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { Tip } from "./tips";

const state = vi.hoisted(() => ({
  show: undefined as unknown as (tip: unknown) => void,
}));

// The banner's one source. A plain signal, written from the test the way
// `raiseTip` writes it — the module's own timers (auto-dismiss, the startup
// delay) are not this surface's business.
vi.mock("./useTips", async () => {
  const { createSignal } = await import("solid-js");
  const [tip, setTip] = createSignal<unknown>(null);
  state.show = setTip;
  return { activeTip: tip, dismissTip: () => {} };
});

// Imported after the mock so the banner is built against it.
const { default: TipBanner } = await import("./TipBanner");

/** Every animation frame the banner asks the browser for. The entrance owes
 *  none: a frame here is the deferral this test forbids. */
let frames = 0;
const realRaf = globalThis.requestAnimationFrame;
globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
  frames += 1;
  return realRaf(cb);
}) as typeof globalThis.requestAnimationFrame;

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;
afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  state.show(null);
  frames = 0;
});

it("shows each tip in its final position, with no frame and no re-write", async () => {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <TipBanner />, root);
  flush();
  expect(findings()).toEqual([]);

  /** Class writes the banner makes AFTER it is on the page — a flip from an
   *  off-screen class to an on-screen one lands here. */
  let classWrites = 0;
  const watcher = new MutationObserver((records) => {
    classWrites += records.length;
  });

  for (const id of ["one", "two", "three"]) {
    const tip: Tip = { id: id as Tip["id"], text: `tip ${id}` };
    state.show(tip);
    flush();
    const shown = document.querySelector<HTMLElement>(
      '[data-testid="tip-banner"]',
    );
    if (!shown) throw new Error(`no banner for ${id}`);
    watcher.observe(shown, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    // In its final position the moment it is on the page.
    expect(shown.className).toContain("tip-banner-in");
    expect(shown.className).not.toContain("opacity-0");
    // The entrance asks the browser for nothing.
    expect(frames).toBe(0);
    // Give a deferred write every chance to land: a frame, then a task.
    const framePassed = Promise.withResolvers<void>();
    realRaf(() => framePassed.resolve());
    await framePassed.promise;
    const taskPassed = Promise.withResolvers<void>();
    setTimeout(taskPassed.resolve, 0);
    await taskPassed.promise;
    flush();
    classWrites += watcher.takeRecords().length;
    expect(classWrites).toBe(0);
    expect(findings()).toEqual([]);
    watcher.disconnect();

    state.show(null);
    flush();
  }
});

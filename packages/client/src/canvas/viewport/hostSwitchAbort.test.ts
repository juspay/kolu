/** Host-switch camera isolation — the regression pin for the per-host-camera
 *  race (codex review F1). The viewport's pan-animation and queued-gesture
 *  machinery is MODULE scope (one active canvas) yet writes pan/zoom through
 *  `activeScope()`, which re-keys to the new host on a switch. A frame-late
 *  callback — an animation tween tick, or a queued gesture flush — that fires
 *  AFTER `activeHost` changed would land the OUTGOING host's motion in the
 *  INCOMING host's per-host camera, corrupting the pose the switch is meant to
 *  restore. `viewport.abortTransientInput()` (called by the active-host switch
 *  effect in `useCanvasCenterOnSwitch`) cancels the in-flight animation and
 *  discards the queued gesture up front, so the switched-to host's camera is
 *  never touched by the host we left. RED without the abort seam: both cases
 *  write host B's camera on the drained frame. */

import { createRoot, flush, onSettled } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCamera, type HostCamera } from "../../hostScope/createCamera";

// The viewport reads the ACTIVE host's camera as `activeScope()?.camera`. Drive
// it from a settable slot so a test can flip the active host mid-flight — exactly
// what a real host switch does to the `scopedByEntry` owner.
let activeCam: HostCamera | undefined;
vi.mock("../../hostScope/hostScopes", () => ({
  activeScope: () => (activeCam ? { camera: activeCam } : undefined),
}));

import {
  createContainerSizeObserver,
  useCanvasViewport,
} from "./useCanvasViewport";

// Deterministic rAF + clock: capture frame callbacks so a test drives them by
// hand (real rAF never fires under vitest's headless clock).
let frames: { id: number; cb: FrameRequestCallback }[] = [];
let nextFrameId = 1;
let clock = 0;
let notifyResize: ResizeObserverCallback;
const realRaf = globalThis.requestAnimationFrame;
const realCancel = globalThis.cancelAnimationFrame;

beforeEach(() => {
  frames = [];
  nextFrameId = 1;
  clock = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.push({ id, cb });
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    frames = frames.filter((f) => f.id !== id);
  }) as typeof cancelAnimationFrame;
});

afterEach(() => {
  // Kill any in-flight animation before restoring the real clock/rAF.
  useCanvasViewport().abortTransientInput();
  globalThis.requestAnimationFrame = realRaf;
  globalThis.cancelAnimationFrame = realCancel;
  activeCam = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Fire every currently-queued frame at timestamp `now`. A frame may enqueue its
 *  successor, which fires on the NEXT drain — matching real rAF semantics. */
function drainFrames(now: number): void {
  const due = frames;
  frames = [];
  for (const f of due) f.cb(now);
}

const POSE_ORIGIN = { panX: 0, panY: 0, zoom: 1 };
/** These scenarios drive the camera directly; no wheel ever reaches the
 *  container, so both policy answers are constant. */
const NO_GESTURES = {
  wheelTargetScrollsItself: () => false,
  covered: () => false,
};

describe("host-switch camera isolation", () => {
  /** Open the root that OWNS the per-host cameras and the container attach, and
   *  hand the driving back to the test body: a real consumer drives the viewport
   *  from events and frames, never from inside an owner's body (a signal write
   *  there is REACTIVE_WRITE_IN_OWNED_SCOPE). */
  function mountViewport(el: HTMLDivElement) {
    let dispose!: () => void;
    let camA!: HostCamera;
    let camB!: HostCamera;
    createRoot((d) => {
      dispose = d;
      camA = createCamera();
      camB = createCamera();
      const viewport = useCanvasViewport();
      // The measuring and the attach's release are the owner's (a ref
      // callback may neither create a primitive nor register a cleanup), so
      // this root holds both — disposal detaches the container. The release
      // writes the viewport's signals, so it is the cleanup the settled step
      // returns, as `refWithLeave` does in production.
      createContainerSizeObserver();
      onSettled(() => {
        return () => viewport.releaseContainer(el);
      });
    });
    // The attach itself is what the ref does: from outside the owner's body,
    // which is where its signal write belongs.
    useCanvasViewport().setContainerRef(el, NO_GESTURES);
    return { camA, camB, viewport: useCanvasViewport(), dispose };
  }

  it("an in-flight pan animation started on host A never writes host B's camera after a switch", () => {
    const el = document.createElement("div");
    const { camA, camB, viewport, dispose } = mountViewport(el);
    try {
      notifyResize(
        [
          {
            target: el,
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
            contentRect: DOMRect.fromRect({ width: 600, height: 400 }),
          } as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
      // The measurement is staged: the pan below reads it, so settle first —
      // a real consumer pans a frame after the observer delivered.
      flush();

      // Viewing A: start an animated pan toward a far point.
      activeCam = camA;
      clock = 0;
      viewport.panTo(1000, 1000);

      // One frame in: the animation is live and has moved A's camera.
      clock = 30;
      drainFrames(clock);
      flush();
      expect(camA.positioned()).toBe(true);

      // SWITCH to B — exactly what the active-host effect does: re-key the
      // active camera AND abort the outgoing host's transient input.
      activeCam = camB;
      viewport.abortTransientInput();

      // Drive the clock past the animation's end. The cancelled tween frames
      // must not fire, so B's camera stays pristine (never positioned, origin).
      clock = 500;
      drainFrames(clock);
      flush();

      expect(camB.positioned()).toBe(false);
      expect(camB.snapshot()).toEqual(POSE_ORIGIN);
    } finally {
      dispose();
    }
  });

  it("a queued gesture flush started on host A never writes host B's camera after a switch", () => {
    const el = document.createElement("div");
    const { camA, camB, viewport, dispose } = mountViewport(el);
    try {
      // Viewing A: a wheel event enqueues a per-frame gesture flush (rAF).
      activeCam = camA;
      el.dispatchEvent(
        new WheelEvent("wheel", { deltaX: 80, deltaY: 0, cancelable: true }),
      );
      expect(frames.length).toBe(1); // a flush is queued

      // SWITCH to B before the flush frame runs, aborting the queued gesture.
      activeCam = camB;
      viewport.abortTransientInput();

      // The queued flush is discarded — B's camera is never touched.
      clock = 500;
      drainFrames(clock);
      flush();
      expect(camB.positioned()).toBe(false);
      expect(camB.snapshot()).toEqual(POSE_ORIGIN);
    } finally {
      dispose();
    }
  });
});

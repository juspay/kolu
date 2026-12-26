/** THE DEVICE PIXEL RATIO, watched — a signal, not a read taken once.
 *
 *  The ratio changes under a running page: browser zoom (Ctrl +/-), or the
 *  window dragged to a screen with a different scale. A tile snapped to the
 *  old device-pixel grid sits between pixels on the new one and shows
 *  hairline seams until something else moves it, so every reader that snaps
 *  to device pixels (`tileTransformCSS` via `CanvasTile`) reads this signal.
 *
 *  A `(resolution: Ndppx)` query matches only the ratio it names, so its
 *  `change` event fires exactly when the ratio leaves that value: read the new
 *  ratio, then re-arm on it. Built at module load, beside `reducedMotion`, for
 *  the same reason — one listener for the page, not one per tile. */

import { type Accessor, createSignal } from "solid-js";

// HOST-SCOPING: host-INDEPENDENT by design — the browser window's pixel ratio,
// the same whichever host the canvas shows.
const [ratio, setRatio] = createSignal(window.devicePixelRatio);

function watch(): void {
  window
    .matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    .addEventListener(
      "change",
      () => {
        setRatio(window.devicePixelRatio);
        watch();
      },
      { once: true },
    );
}
watch();

export const devicePixelRatio: Accessor<number> = ratio;

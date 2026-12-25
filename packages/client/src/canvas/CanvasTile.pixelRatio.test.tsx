// @vitest-environment happy-dom

/** A TILE RE-SNAPS WHEN THE DEVICE PIXEL RATIO CHANGES UNDER THE PAGE.
 *
 *  Browser zoom or a move to a screen with a different scale changes the
 *  ratio while kolu is open. A tile whose translation was snapped against the
 *  old ratio sits between device pixels on the new one, and the hairline seams
 *  the snap exists to prevent come back until the next pan.
 *
 *  happy-dom cannot change the ratio itself, so this file plays the browser:
 *  it owns `window.devicePixelRatio` and a `matchMedia` whose
 *  `(resolution: Ndppx)` lists match only the current ratio and fire `change`
 *  when that flips. The real watcher and the real tile read it. */

import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => {
  let ratio = 1;
  const lists: { query: number; target: EventTarget }[] = [];
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    get: () => ratio,
  });
  window.matchMedia = ((media: string) => {
    const dppx = /^\(resolution: ([\d.]+)dppx\)$/.exec(media);
    if (!dppx) throw new Error(`unexpected media query ${media}`);
    const query = Number(dppx[1]);
    const target = new EventTarget();
    lists.push({ query, target });
    return Object.assign(target, {
      media,
      get matches() {
        return query === ratio;
      },
    }) as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  return {
    setRatio(next: number): void {
      const prev = ratio;
      ratio = next;
      // A snapshot: a list created by a `change` handler starts after this flip.
      for (const { query, target } of [...lists]) {
        if ((query === prev) !== (query === next))
          target.dispatchEvent(new Event("change"));
      }
    },
  };
});

vi.mock("../dnd", () => ({
  createDraggable: () => ({
    ref: () => undefined,
    handleRef: () => undefined,
    transform: () => ({ x: 0, y: 0 }),
  }),
}));

vi.mock("./viewport/reducedMotion", () => ({
  reducedMotion: () => true,
}));

import { render } from "@solidjs/web";
import CanvasTile from "./CanvasTile";

describe("a canvas tile when the device pixel ratio changes", () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
  });

  it("re-snaps its translation to the new device-pixel grid each time", () => {
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <CanvasTile
          id="tile"
          active={false}
          mode="tiled"
          theme={{ bg: "black", fg: "white" }}
          repoColor="white"
          onSelect={vi.fn()}
          onClose={vi.fn()}
          onToggleMaximize={vi.fn()}
          renderTitle={() => <span>Tile</span>}
          renderBody={() => <div />}
          getLayout={() => ({ x: 0, y: 0, w: 100, h: 100 })}
          startResize={vi.fn()}
          // A trackpad pan left the camera 0.4 CSS px off the integer grid.
          panX={() => -0.4}
          panY={() => 0}
          zoom={() => 1}
          viewportSize={() => ({ width: 500, height: 500 })}
          viewShown={() => true}
          cameraSettled={() => true}
        />
      ),
      host,
    );
    flush();
    const tile = host.querySelector<HTMLElement>("[data-testid=canvas-tile]");
    expect(tile?.style.transform).toBe("translate(0px, 0px) scale(1)");

    for (const [ratio, expected] of [
      [2, "translate(0.5px, 0px) scale(1)"],
      [2.5, "translate(0.4px, 0px) scale(1)"],
      [1, "translate(0px, 0px) scale(1)"],
    ] as const) {
      browser.setRatio(ratio);
      flush();
      expect(tile?.style.transform, `at ratio ${ratio}`).toBe(expected);
    }
  });
});

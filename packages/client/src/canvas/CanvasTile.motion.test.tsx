// @vitest-environment happy-dom

/** THE MOTION GATE IS A FACT THE TILE TRACKS, NOT A READ IT TAKES ONCE.
 *
 *  `prefers-reduced-motion` can change under a running page — a person turns
 *  it on in the OS while kolu is open. The tile's entrance cue is a DERIVE,
 *  so a gate read through a bare `matchMedia` call is a read no signal holds:
 *  the derive never re-runs for it and a tile mounted afterwards still plays
 *  its entrance, while the chrome keeps whatever the first read said.
 *
 *  Here the gate is the real media-query signal's place, driven by a real
 *  signal (happy-dom cannot be asked to flip the query itself). The tile's
 *  own chrome spread is the reader, through the engine's `rerun` record — one
 *  pass per change, the attribute it shows asserted, the drain empty. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush, OBSERVE } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../dnd", () => ({
  createDraggable: () => ({
    ref: () => undefined,
    handleRef: () => undefined,
    transform: () => ({ x: 0, y: 0 }),
  }),
}));

/** The media query's seat, held by a real signal this file writes — what the
 *  browser does when the OS setting changes under the page. */
const [reduced, setReduced] = createSignal(false);
vi.mock("./viewport/reducedMotion", () => ({
  reducedMotion: () => reduced(),
  prefersReducedMotion: () => reduced(),
}));

import { render } from "@solidjs/web";
import CanvasTile from "./CanvasTile";

if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
let chromeRuns = 0;
OBSERVE.records.subscribe("rerun", (event) => {
  if (event.nodeName.includes("div.data-landing")) chromeRuns += 1;
});
const readerRuns = (): number => {
  const runs = chromeRuns;
  chromeRuns = 0;
  return runs;
};

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

describe("a canvas tile when the motion setting changes under the page", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    setReduced(false);
    flush();
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    readerRuns();
    takeSolidDiagnostics();
  });

  const mount = (): Element | null => {
    dispose = render(
      () => (
        <CanvasTile
          id="tile"
          active={false}
          mode="tiled"
          sleeping={false}
          theme={{ bg: "black", fg: "white" }}
          repoColor="white"
          onSelect={vi.fn()}
          onClose={vi.fn()}
          onToggleMaximize={vi.fn()}
          renderTitle={() => <span>Tile</span>}
          renderBody={() => <div data-testid="body" />}
          getLayout={() => ({ x: 0, y: 0, w: 100, h: 100 })}
          startResize={vi.fn()}
          panX={() => 0}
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
    return host.querySelector("[data-testid=canvas-tile]");
  };

  it("spends the entrance in the pass the setting turns on, three times over", () => {
    // Three rounds, each a fresh shell: the cue arms once per mount.
    for (const label of ["first", "second", "third"]) {
      setReduced(false);
      flush();
      const tile = mount();
      expect(tile?.getAttribute("data-landing"), label).toBe("");
      expect(drained(), label).toEqual([]);
      readerRuns();

      // The person turns reduced motion ON while the entrance is in flight.
      setReduced(true);
      flush();
      expect(readerRuns(), `${label}: the tile's chrome spread`).toBe(1);
      expect(tile?.getAttribute("data-landing"), label).toBeNull();
      expect(drained(), label).toEqual([]);

      // Turning it off again never re-arms: the cue is one-shot.
      setReduced(false);
      flush();
      expect(tile?.getAttribute("data-landing"), label).toBeNull();
      expect(drained(), label).toEqual([]);

      dispose?.();
      dispose = undefined;
      host.replaceChildren();
      readerRuns();
    }
  });

  it("arms no entrance for a tile mounted while the setting is on", () => {
    setReduced(true);
    flush();
    const tile = mount();
    expect(tile?.getAttribute("data-landing")).toBeNull();
    expect(drained()).toEqual([]);
  });
});

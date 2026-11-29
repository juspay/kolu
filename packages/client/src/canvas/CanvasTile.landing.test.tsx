// @vitest-environment happy-dom

/** LOSING THE ENTRANCE MID-FLIGHT MUST NOT COST THE TILE'S CHROME A SECOND PASS.
 *
 *  The one-shot `landing` cue is armed with the shell and SPENT by whatever
 *  ends the entrance — maximizing the tile, putting it to sleep, the
 *  animation's own end. The tile's chrome spread reads `landing()` beside
 *  `props.mode` and `props.sleeping` (`data-landing`), which are the very
 *  props that cancel it: a cue DECIDED by a watching effect reaches that
 *  reader one pass behind the mode it answers, so the reader runs twice for
 *  one change and the first run shows the new mode with the stale cue —
 *  whether the effect writes inline or from a settle, which only strips the
 *  write's origin.
 *
 *  The cue is derived now, so each change is one pass of the chrome spread.
 *  Three rounds, each a freshly mounted tile (the cue arms once per shell),
 *  lose the entrance a different way; each counts the reader's runs through
 *  the engine's own `rerun` record, asserts the attributes it shows, and
 *  drains Solid's diagnostics empty. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { OBSERVE } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../dnd", () => ({
  createDraggable: () => ({
    ref: () => undefined,
    handleRef: () => undefined,
    transform: () => ({ x: 0, y: 0 }),
  }),
}));

// Motion is OBSERVABLE here: a reduced-motion tile never arms the entrance at
// all, so it has no cue to lose. The gate is a media query the environment
// cannot be asked to change, so it is pinned here;
// `CanvasTile.motion.test.tsx` drives the live one.
vi.mock("./viewport/reducedMotion", () => ({
  reducedMotion: () => false,
}));

import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import CanvasTile, { type CanvasTileMode } from "./CanvasTile";

/** THE REAL READER: the tile's host-element chrome spread, the render effect
 *  that writes `data-landing` beside `data-maximized` and `data-sleeping`.
 *  The engine names it after the attributes it owns, so the count below is
 *  that one effect's and nothing else's. Subscribed at module load, so no run
 *  is missed. */
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
let chromeRuns = 0;
OBSERVE.records.subscribe("rerun", (event) => {
  if (event.nodeName.includes("div.data-landing")) chromeRuns += 1;
});
/** The reader's runs since the last call. */
const readerRuns = (): number => {
  const runs = chromeRuns;
  chromeRuns = 0;
  return runs;
};

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

describe("a canvas tile that loses its entrance mid-flight", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
  });

  it("spends the cue in the pass that cancels it, three times over", () => {
    // Each round is a fresh shell, because the entrance arms once per mount.
    const rounds: { lose: "maximize" | "sleep"; label: string }[] = [
      { lose: "maximize", label: "maximized mid-entrance" },
      { lose: "sleep", label: "slept mid-entrance" },
      { lose: "maximize", label: "maximized mid-entrance again" },
    ];

    for (const round of rounds) {
      const [mode, setMode] = createSignal<CanvasTileMode>("tiled");
      const [sleeping, setSleeping] = createSignal(false);
      dispose = render(
        () => (
          <CanvasTile
            id="tile"
            active={false}
            mode={mode()}
            sleeping={sleeping()}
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

      const tile = host.querySelector("[data-testid=canvas-tile]");
      // THE ENTRANCE IS RUNNING: the cue armed with the shell.
      expect(tile?.getAttribute("data-landing"), round.label).toBe("");
      expect(tile?.getAttribute("data-maximized")).toBeNull();
      expect(tile?.getAttribute("data-sleeping")).toBeNull();
      expect(drained(), round.label).toEqual([]);
      readerRuns();

      // THE GESTURE: eligibility is lost while the entrance is in flight. The
      // mode and the spent cue are ONE pass of the chrome spread.
      if (round.lose === "maximize") setMode("maximized");
      else setSleeping(true);
      flush();

      expect(readerRuns(), `${round.label}: the tile's chrome spread`).toBe(1);
      expect(tile?.getAttribute("data-landing"), round.label).toBeNull();
      expect(tile?.getAttribute("data-maximized")).toBe(
        round.lose === "maximize" ? "true" : null,
      );
      expect(tile?.getAttribute("data-sleeping")).toBe(
        round.lose === "sleep" ? "" : null,
      );
      expect(drained(), round.label).toEqual([]);

      // Coming back does NOT re-play the entrance: the cue is one-shot, and
      // the restore is one pass too.
      if (round.lose === "maximize") setMode("tiled");
      else setSleeping(false);
      flush();
      expect(readerRuns(), `${round.label}: the restore`).toBe(1);
      expect(tile?.getAttribute("data-landing"), round.label).toBeNull();
      expect(tile?.getAttribute("data-maximized")).toBeNull();
      expect(tile?.getAttribute("data-sleeping")).toBeNull();
      expect(drained(), round.label).toEqual([]);

      dispose();
      dispose = undefined;
      host.replaceChildren();
      readerRuns();
    }
  });

  it("spends the cue when the entrance animation ends, and never re-arms", () => {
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
    const tile = host.querySelector("[data-testid=canvas-tile]");
    expect(tile?.getAttribute("data-landing")).toBe("");
    drained();
    readerRuns();

    // The entrance ran its course: the element's own animationend spends it.
    const ended = new Event("animationend", { bubbles: false });
    Object.defineProperty(ended, "animationName", { value: "tile-place-in" });
    tile?.dispatchEvent(ended);
    flush();

    expect(readerRuns(), "the tile's chrome spread").toBe(1);
    expect(tile?.getAttribute("data-landing")).toBeNull();
    expect(drained()).toEqual([]);
  });
});

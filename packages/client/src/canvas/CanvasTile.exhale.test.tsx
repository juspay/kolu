// @vitest-environment happy-dom

/** THE FINISH-EXHALE COSTS THE TILE'S CHROME ONE PASS PER TIER CHANGE.
 *
 *  The one-shot `exhale` is armed by the tier TRANSITION into finished, and
 *  the tile's chrome spread (`CanvasTile.tsx`'s host `div`) reads it beside
 *  the very tier that armed it (`data-exhale` beside `data-aura`). A cue
 *  decided by an effect watching the tier reaches that reader one pass behind
 *  the tier: the reader runs twice for one change and the first run shows the
 *  new tier with the stale cue — inline or from a settle alike, since the
 *  settle only strips the write's origin.
 *
 *  So this does not read the attribute once at the end of the flush. It
 *  drives the real tile through three finish/leave rounds plus the
 *  animation's own end, counting the reader's runs through the engine's
 *  `rerun` record and asserting what the attribute SHOWS at every step, with
 *  an empty diagnostics drain each time. */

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

// Motion is OBSERVABLE here — the opposite of `CanvasTile.test.tsx`'s stub, because a
// reduced-motion tile never arms the exhale at all and so has no cue to decide.
// The gate is a media query the environment cannot be asked to change, so it
// is pinned here; `CanvasTile.motion.test.tsx` drives the live one.
vi.mock("./viewport/reducedMotion", () => ({
  reducedMotion: () => false,
}));

import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import CanvasTile from "./CanvasTile";
import type { TileAura } from "./tileAura";

/** THE REAL READER: the tile's host-element chrome spread, the render effect
 *  that writes `data-exhale` beside `data-aura`. The engine names it after
 *  the attributes it owns, so the count below is that one effect's and
 *  nothing else's. Subscribed at module load, so no run is missed. */
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
let chromeRuns = 0;
OBSERVE.records.subscribe("rerun", (event) => {
  if (event.nodeName.includes("div.data-exhale")) chromeRuns += 1;
});
/** The reader's runs since the last call. */
const readerRuns = (): number => {
  const runs = chromeRuns;
  chromeRuns = 0;
  return runs;
};

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

describe("the canvas tile's finish-exhale", () => {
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

  it("shows the cue with the tier that armed it, three turns over", () => {
    const [tier, setTier] = createSignal<TileAura>("working");
    dispose = render(
      () => (
        <CanvasTile
          id="tile"
          // Inactive: an ACTIVE tile mutes its own aura, so it never arms.
          active={false}
          mode="tiled"
          theme={{ bg: "black", fg: "white" }}
          repoColor="white"
          auraTier={tier}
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
    // The mount's own frame is not what this pins.
    drained();
    readerRuns();

    const tile = host.querySelector("[data-testid=canvas-tile]");
    expect(tile?.getAttribute("data-exhale")).toBeNull();
    expect(tile?.getAttribute("data-aura")).toBe("working");

    for (const turn of [1, 2, 3]) {
      // The turn finishes: the tier TRANSITION arms the one-shot, and the cue
      // reaches the DOM in the same pass as the tier it answers.
      setTier("finished");
      flush();
      expect(readerRuns(), `turn ${turn}: the tile's chrome spread`).toBe(1);
      expect(tile?.getAttribute("data-exhale"), `turn ${turn}`).toBe("");
      expect(tile?.getAttribute("data-aura"), `turn ${turn}`).toBe("finished");
      expect(drained(), `turn ${turn}: arming`).toEqual([]);

      // Leaving finished spends it — again in the tier's own pass.
      setTier("working");
      flush();
      expect(readerRuns(), `turn ${turn}: the leave`).toBe(1);
      expect(tile?.getAttribute("data-exhale"), `turn ${turn}`).toBeNull();
      expect(tile?.getAttribute("data-aura"), `turn ${turn}`).toBe("working");
      expect(drained(), `turn ${turn}: leaving`).toEqual([]);
    }
  });

  it("spends the cue when the exhale animation ends, with the tier held", () => {
    const [tier, setTier] = createSignal<TileAura>("working");
    dispose = render(
      () => (
        <CanvasTile
          id="tile"
          active={false}
          mode="tiled"
          theme={{ bg: "black", fg: "white" }}
          repoColor="white"
          auraTier={tier}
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
    drained();
    readerRuns();

    const tile = host.querySelector("[data-testid=canvas-tile]");
    setTier("finished");
    flush();
    expect(tile?.getAttribute("data-exhale")).toBe("");
    drained();
    readerRuns();

    // The exhale ran its course: the ring's own animationend spends the cue
    // while the tier stays finished (the held ring is `data-aura` alone).
    const ring = host.querySelector(".tile-aura");
    const ended = new Event("animationend", { bubbles: false });
    Object.defineProperty(ended, "animationName", {
      value: "tile-aura-exhale",
    });
    ring?.dispatchEvent(ended);
    flush();

    expect(readerRuns(), "the tile's chrome spread").toBe(1);
    expect(tile?.getAttribute("data-exhale")).toBeNull();
    expect(tile?.getAttribute("data-aura")).toBe("finished");
    expect(drained()).toEqual([]);

    // A spent cue is one-shot for THAT turn: a fresh transition into finished
    // arms the next one.
    setTier("working");
    flush();
    expect(tile?.getAttribute("data-exhale")).toBeNull();
    setTier("finished");
    flush();
    expect(tile?.getAttribute("data-exhale")).toBe("");
    expect(drained()).toEqual([]);
  });
});

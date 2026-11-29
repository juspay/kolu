// @vitest-environment happy-dom
/**
 * A GESTURE IS MINTED AGAINST THE LAYOUT IT WAS COMPUTED FROM.
 *
 * The canvas mints a pending override with the layout the gesture started
 * from. For a brand-new tile that layout is the default this canvas DERIVED
 * and wrote out through `planLayoutChange` — it is not the tile's saved value,
 * which is still `undefined`. Minting against the saved value instead made the
 * default's own echo read as a FOREIGN layout: the override was dropped, and
 * the tile snapped back to its default out from under the pointer (and stopped
 * following it for the rest of the gesture).
 *
 * The same ports also prove PREVIEW frames stay off the authored trail: only
 * values this client sends can ever echo, so only those are worth remembering.
 *
 * The gestures are driven through the minimap's real ports (the canvas builds
 * them in `onStartTileDrag`), which are the canvas's own `preview`/`commit`
 * wiring — the resize handles' `onMove`/commit pair goes through the same two
 * helpers.
 */

import type { TerminalId } from "kolu-common/surface";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { TileLayout } from "./TileLayout";

const camera = vi.hoisted(() => ({
  center: { x: 0, y: 0 } as { x: number; y: number },
}));
/** The minimap's drag ports, as the canvas hands them out. */
const minimap = vi.hoisted(() => ({
  startTileDrag: null as
    | ((id: string) => {
        preview: (dx: number, dy: number) => void;
        commit: (dx: number, dy: number) => void;
      } | null)
    | null,
}));

vi.mock("../tile/useTileStore", () => ({
  useTileStore: () => ({
    contentOf: (id: string) => ({
      kind: "terminal" as const,
      terminalId: id as TerminalId,
    }),
    isActiveTile: () => false,
    activeId: () => null,
  }),
}));
vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    getDisplayInfo: (id: string) => ({ repoColor: id }),
    getMetadata: () => ({ lastActivityAt: 0 }),
    terminalIds: () => [],
  }),
}));
vi.mock("../hostScope/activeWire", () => {
  const sub = Object.assign(() => undefined, { pending: () => false });
  return { savedSessionSub: sub };
});
vi.mock("../terminal/staleness", () => ({ useStaleCheck: () => () => false }));
vi.mock("../ui/shown", () => ({ useShown: () => () => true }));
vi.mock("./useTileTheme", () => ({ useTileTheme: () => (id: string) => id }));
vi.mock("./useTileAura", () => ({ useTileAura: () => () => undefined }));
vi.mock("./useCanvasFocus", () => ({
  useCanvasFocus: () => ({ request: () => null, clear: () => {} }),
}));
vi.mock("./useCanvasCenterOnSwitch", () => ({
  useCanvasCenterOnSwitch: () => {},
}));
vi.mock("./useViewPosture", () => ({
  useViewPosture: () => ({ layout: () => "tiled", toggle: () => {} }),
}));
vi.mock("./viewport/useCanvasViewport", () => ({
  createContainerSizeObserver: () => {},
  useCanvasViewport: () => ({
    setContainerRef: () => {},
    releaseContainer: () => {},
    mounted: () => true,
    viewportCenter: () => camera.center,
    viewportSize: () => ({ w: 1200, h: 800 }),
    cameraSettled: () => true,
    canvasTransform: () => "",
    gridBgPosition: () => "",
    gridBgSize: () => "",
    panX: () => 0,
    panY: () => 0,
    zoom: () => 1,
    normalizeDelta: (x: number, y: number) => ({ dx: x, dy: y }),
    snapToGrid: (v: number) => v,
    centerOnTile: () => {},
    panTo: () => {},
  }),
}));
vi.mock("./dock/Dock", () => ({ default: () => null }));
// The real minimap only needs its ports called; this stub captures them.
vi.mock("./CanvasMinimap", () => ({
  default: (props: { onStartTileDrag: typeof minimap.startTileDrag }) => {
    minimap.startTileDrag = props.onStartTileDrag;
    return null;
  },
}));
vi.mock("./CanvasTile", () => ({
  default: (props: {
    id: string;
    getLayout: (id: string) => TileLayout | undefined;
  }) => (
    <div
      data-testid="tile"
      data-id={props.id}
      data-layout={JSON.stringify(props.getLayout(props.id) ?? null)}
    />
  ),
}));

import TerminalCanvas from "./TerminalCanvas";
import { usePendingLayouts } from "./usePendingLayouts";

const TILE = "tile-1";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  minimap.startTileDrag = null;
  // The pending store is a module singleton.
  usePendingLayouts().clear();
});

/** Mount the canvas over one tile with no saved layout, with the server's
 *  saved value under the test's control. */
function mountCanvas() {
  const [saved, setSaved] = createSignal<TileLayout | undefined>(undefined);
  const written: TileLayout[] = [];
  camera.center = { x: 0, y: 0 };
  const host = document.createElement("div");
  dispose = render(
    () => (
      <TerminalCanvas
        tileIds={[TILE]}
        getLayout={() => saved()}
        planLayoutChange={() => (layout) => written.push(layout)}
        onSelect={() => {}}
        onClose={() => {}}
        onOpenWorkspaceSearch={() => {}}
        onCreate={() => {}}
        renderTileTitle={() => null}
        renderTileBody={() => null}
      />
    ),
    host,
  );
  flush();
  const layout = (): TileLayout | null =>
    JSON.parse(
      host.querySelector<HTMLElement>('[data-testid="tile"]')?.dataset.layout ??
        "null",
    );
  const ports = () => {
    const start = minimap.startTileDrag;
    if (!start) throw new Error("the minimap was never handed its ports");
    const p = start(TILE);
    if (!p) throw new Error("the tile has no layout to drag from");
    return p;
  };
  return { layout, setSaved, written, ports };
}

it("keeps a gesture minted on a derived default when that default echoes", () => {
  const canvas = mountCanvas();
  // Placed by derivation, and written out: that write is the value the server
  // will echo back.
  const derived = canvas.layout();
  expect(derived).not.toBeNull();
  expect(canvas.written).toEqual([derived]);

  // The user drags the tile before the default has echoed.
  canvas.ports().commit(40, 25);
  flush();
  const dragged = canvas.layout();
  expect(dragged).toEqual({
    ...(derived as TileLayout),
    x: (derived as TileLayout).x + 40,
    y: (derived as TileLayout).y + 25,
  });

  // The DEFAULT's echo lands — this client's own earlier write catching up.
  // The gesture must stand; the tile must not snap back.
  canvas.setSaved(derived as TileLayout);
  flush();
  expect(canvas.layout()).toEqual(dragged);
});

it("keeps following the pointer when the default echoes mid-gesture", () => {
  const canvas = mountCanvas();
  const derived = canvas.layout() as TileLayout;
  const drag = canvas.ports();

  drag.preview(10, 10);
  flush();
  canvas.setSaved(derived); // the default's echo, mid-drag
  flush();
  drag.preview(60, 30);
  flush();

  expect(canvas.layout()).toEqual({
    ...derived,
    x: derived.x + 60,
    y: derived.y + 30,
  });
});

/** A GESTURE IN PROGRESS OUTRANKS A FOREIGN VALUE.
 *
 *  A saved layout nobody here authored — another client moving the same tile —
 *  releases a COMMITTED override at once: the server is authoritative, and a
 *  rejected write must not pin the tile. A gesture that has not committed yet
 *  is a different thing: nothing of it has gone on the wire, so there is
 *  nothing to be authoritative about, and master kept it until its own echo.
 *  Releasing it froze the tile under the pointer for the rest of the drag. */
it("keeps following the pointer when another client moves the tile mid-drag", () => {
  const canvas = mountCanvas();
  const derived = canvas.layout() as TileLayout;
  const drag = canvas.ports();

  drag.preview(10, 10);
  flush();
  // Another client drops the same tile somewhere else, mid-drag.
  const FOREIGN: TileLayout = { x: -400, y: -300, w: derived.w, h: derived.h };
  canvas.setSaved(FOREIGN);
  flush();
  expect(canvas.layout()).toEqual({
    ...derived,
    x: derived.x + 10,
    y: derived.y + 10,
  });

  // The pointer moves on, and the tile goes with it.
  drag.preview(60, 30);
  flush();
  expect(canvas.layout()).toEqual({
    ...derived,
    x: derived.x + 60,
    y: derived.y + 30,
  });

  // Dropped: the value is on the wire now, so the foreign rule applies to it
  // and the server's value wins — here, and for the next one it sends.
  drag.commit(60, 30);
  flush();
  expect(canvas.layout()).toEqual(FOREIGN);
  const OTHER: TileLayout = { x: 11, y: 22, w: derived.w, h: derived.h };
  canvas.setSaved(OTHER);
  flush();
  expect(canvas.layout()).toEqual(OTHER);
});

it("counts only committed writes as this client's own", () => {
  const canvas = mountCanvas();
  const derived = canvas.layout() as TileLayout;
  const drag = canvas.ports();
  // Fifty preview frames and one commit: only the committed value ever went
  // on the wire, so only it can echo.
  for (let i = 1; i <= 50; i++) drag.preview(i, i);
  drag.commit(50, 50);
  flush();

  // A saved value equal to a frame that was only ever PREVIEWED is therefore
  // foreign — another client standing where our pointer happened to pass —
  // and releases the override instead of reading as an earlier write of ours
  // catching up.
  const PREVIEWED: TileLayout = {
    ...derived,
    x: derived.x + 10,
    y: derived.y + 10,
  };
  canvas.setSaved(PREVIEWED);
  flush();
  expect(canvas.layout()).toEqual(PREVIEWED);
});

/** THE DERIVED DEFAULT IS PUBLISHED TO THE SINGLETON, AND FORGOTTEN.
 *
 *  A gesture raised OUTSIDE the canvas component (`useCanvasArrange`'s reset)
 *  mints against `resolveShownLayout`, so the default this canvas painted has
 *  to be visible there while it is in flight — and gone once the tile's own
 *  layout has landed and the tile has left the placement map. */
it("publishes the painted default to the singleton and forgets it on landing", () => {
  const canvas = mountCanvas();
  const derived = canvas.layout() as TileLayout;
  const pending = usePendingLayouts();

  // In flight: no saved value yet, so the shown layout IS the painted default.
  expect(pending.resolveShownLayout(TILE, undefined)).toEqual(derived);

  // The default's own echo lands; the tile leaves the placement map.
  canvas.setSaved(derived);
  flush();
  expect(pending.resolveShownLayout(TILE, undefined)).toBeUndefined();
});

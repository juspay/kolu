/** Repo-island arrange — glues the pure layout module (`repoIslands.ts`)
 *  against the live terminal store. Lives outside `App.tsx` per the
 *  "App.tsx is a thin layout shell" rule (`dev/skills/kolu-client/SKILL.md`):
 *  arrange is its own domain (store reads, no-op skip on writes,
 *  post-arrange recenter), and that domain owns its `useXxx.ts` module.
 *
 *  Repo-island clustering is a one-shot, user-invoked action only —
 *  `handleCanvasAutoArrange()` (the "Arrange canvas by repo" palette
 *  command / minimap button). Creating a terminal deliberately does NOT
 *  arrange: a new tile opens at the canvas's default cascade and no
 *  existing tile moves. */

import { supportsSpatialCanvas } from "../capabilities";
import { useTerminalStore } from "../terminal/useTerminalStore";
import type { TileId } from "../tile/tileContent";
import { useTileStore } from "../tile/useTileStore";
import { getBucketFor } from "./placementPolicy";
import { arrangeRepoIslands, type RepoIslandTile } from "./repoIslands";
import { layoutsEqual, type TileLayout } from "./TileLayout";
import {
  DEFAULT_TILE_H,
  DEFAULT_TILE_W,
  findFreeTilePosition,
} from "./tilePlacement";
import { shownPendingLayouts } from "./pendingLayouts";
import { useCanvasViewport } from "./viewport/useCanvasViewport";

export function useCanvasArrange() {
  const store = useTerminalStore();
  const tileStore = useTileStore();
  const viewport = useCanvasViewport();

  function repoIslandTileFor(
    id: TileId,
    layout: TileLayout,
  ): RepoIslandTile | undefined {
    const bucket = getBucketFor(store, id);
    return bucket ? { id, bucket, layout } : undefined;
  }

  /** Seed pending BEFORE dispatching writes so the canvas renders the
   *  arranged layout immediately, ahead of the metadata round-trip.
   *  Skips no-op writes so a re-arrange doesn't fire N round-trip RPCs.
   *  Writes flow through `tileStore.setLayout` — the single tile-layout
   *  write seam — so the registry, not arrange, owns where layout lands. */
  function applyLayoutBatch(layouts: Map<TileId, TileLayout>) {
    if (layouts.size === 0) return;
    // No canvas shown: no local override to draw ahead of the server; the
    // writes below still go out.
    shownPendingLayouts()?.applyMany(layouts, (id) => tileStore.getLayout(id));
    for (const [id, layout] of layouts) {
      const prev = tileStore.getLayout(id);
      if (!prev || !layoutsEqual(prev, layout)) {
        tileStore.setLayout(id, layout);
      }
    }
  }

  /** One-shot rearrange triggered from the command palette. */
  function handleCanvasAutoArrange() {
    if (!supportsSpatialCanvas()) return;
    const tiles = tileStore.tileIds().flatMap((id) => {
      const layout = tileStore.getLayout(id);
      if (!layout) return [];
      const tile = repoIslandTileFor(id, layout);
      return tile ? [tile] : [];
    });
    const arranged = arrangeRepoIslands(tiles);
    applyLayoutBatch(arranged);
    // Recenter on the active tile's new position so a far-away active
    // tile doesn't end up off-screen after arrange. This tile-level landing has
    // no explicit pane target, so it preserves the visible remembered pane while
    // re-bumping the centering signal (the canvas resolves the just-applied
    // pending layout via `layoutOf`).
    const activeId = tileStore.activeId();
    if (activeId && arranged.has(activeId))
      tileStore.activateVisiblePane(activeId);
  }

  /** Center the canvas on the active tile (the "Center on active tile" palette
   *  command). No-op off the spatial canvas (mobile / narrow) or at zero tiles.
   *  Moved out of App.tsx — sibling to `handleCanvasAutoArrange`, both
   *  canvas-spatial behavior over the tile registry. */
  function centerActive() {
    if (!supportsSpatialCanvas()) return;
    const id = tileStore.activeId();
    if (id) tileStore.activateVisiblePane(id);
  }

  /** Reset the active tile to the default width/height and drop it back at the
   *  viewport center — the "Reset terminal size" Debug palette command for a
   *  tile dragged or resized into an awkward state. Seeds pending for instant
   *  feedback (same path as drag/resize/arrange), persists via the tile-store
   *  write seam, and recenters without changing the visible pane. No-op off the spatial canvas
   *  (mobile / narrow) or at zero tiles. */
  function resetActiveTileSize() {
    if (!supportsSpatialCanvas()) return;
    const id = tileStore.activeId();
    if (!id) return;
    // Canvas-space coordinate at the viewport center — same accessor the
    // default-placement effect uses to drop a freshly created tile. Reuse that
    // effect's placement helper too, with no existing tiles, so reset lands the
    // tile at the bare center (the empty list skips the cascade — recovery
    // wants the known center, not collision avoidance) through the one home of
    // the center→top-left + grid-snap math.
    const center = viewport.viewportCenter();
    if (!center) return;
    const layout: TileLayout = {
      ...findFreeTilePosition(center.x, center.y, []),
      w: DEFAULT_TILE_W,
      h: DEFAULT_TILE_H,
    };
    // Minted against the layout the tile is SHOWING, not its saved value: for
    // a new tile whose derived default is still in flight the saved value is
    // `undefined`, and a base of `undefined` makes the default's own echo read
    // as foreign, which snaps the reset back. `resolveShownLayout` is the
    // canvas's `layoutOf` from out here — the same base its other three
    // gesture sites (drag-end, resize, minimap) mint against.
    // No canvas shown means no tile on screen to reset.
    const pending = shownPendingLayouts();
    if (!pending) return;
    const base = pending.resolveShownLayout(id, tileStore.getLayout(id));
    pending.setOne(id, layout, base);
    tileStore.setLayout(id, layout);
    tileStore.activateVisiblePane(id);
  }

  return { handleCanvasAutoArrange, centerActive, resetActiveTileSize };
}

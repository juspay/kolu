/** Decides whether the dock floats as an absolute overlay over the canvas or
 *  reserves space as a flex sibling beside it.
 *
 *  In tiled mode, only the narrow collapsed rail floats; an expanded cards dock
 *  reserves canvas space so column 0 of a tile is never covered at narrow
 *  widths like 1280x720 (#2467). Callers with a non-flex mount (such as the
 *  empty-canvas surface in App.tsx) pass `forceFloating: true`. */
export function isFloatingDock(
  layout: "tiled" | "maximized",
  mode: "rail" | "cards",
  forceFloating = false,
): boolean {
  return forceFloating || (layout === "tiled" && mode === "rail");
}

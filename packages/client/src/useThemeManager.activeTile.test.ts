/**
 * A TERMINAL'S THEME DOES NOT DEPEND ON WHICH TILE IS ACTIVE.
 *
 * A tile's theme is its committed theme, except for the one tile a live
 * preview is being tried on — the active one. Asked as "is the active id MY
 * id?", every terminal's theme reads the active id itself, so everything that
 * reads a theme (the tile's style and attributes, the minimap, the terminal's
 * own theme effect, which re-assigns the theme and clears the glyph atlas)
 * re-runs on every tile for every switch. Read the other way round — is there
 * a preview at all, and only then is this tile the one it is for — a theme
 * depends on no selection while nothing is being previewed, and while
 * something is, a switch reaches the two tiles it moves between.
 *
 * Counted on the engine's own `rerun` records, one named memo per terminal.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import {
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { availableThemes, DEFAULT_THEME_NAME } from "terminal-themes";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // Filled in below, once solid-js is importable.
  activeId: undefined as unknown as () => string | null,
  setActiveId: undefined as unknown as (id: string | null) => void,
}));

// The store's selection, as the real one answers it: the active id, and the
// per-key "is this the active tile" selector built over that same id. (A
// `vi.mock` factory is hoisted above this module's imports, so the selector
// can only be imported from inside it.)
vi.mock("./terminal/useTerminalStore", async () => {
  const { createKeySelector } = await import("./createKeySelector");
  return {
    useTerminalStore: () => ({
      activeId: () => state.activeId(),
      isActiveTile: createKeySelector(() => state.activeId()),
      getMetadata: () => ({ themeName: undefined }),
      terminalIds: () => [],
    }),
  };
});
vi.mock("./settings/useColorScheme", () => ({
  useColorScheme: () => ({ isDark: () => true }),
}));
vi.mock("./wire", () => ({
  activePadiRpc: { chrome: { setTheme: () => undefined } },
  preferences: () => ({}),
}));
vi.mock("./runAction", () => ({ runAction: () => {} }));
vi.mock("solid-sonner", () => ({ toast: { error: () => {} } }));

{
  const [activeId, setActiveId] = createSignal<string | null>("a");
  Object.assign(state, { activeId, setActiveId });
}

// Imported after the mocks above, so the manager's module graph is built
// against them — a static import would be hoisted ahead of them.
const { useThemeManager } = await import("./useThemeManager");

/** How many times each named memo has re-run. Subscribed at module load, so
 *  no run is missed. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});

const IDS = ["a", "b", "c"] as const;
const reruns = (): Record<string, number> =>
  Object.fromEntries(IDS.map((id) => [id, runs.get(`theme:${id}`) ?? 0]));

const PREVIEW = availableThemes.find((t) => t.name !== DEFAULT_THEME_NAME);
if (PREVIEW === undefined) throw new Error("the catalogue has one theme");

it("moving the active tile re-runs no terminal's theme, and a preview only the two it moves between", () => {
  const themes = useThemeManager();
  const shown: Record<string, string | undefined> = {};
  const dispose = createRoot((disposeRoot) => {
    for (const id of IDS) {
      const theme = createMemo(
        () => themes.getTerminalThemeName(id as TerminalId),
        { name: `theme:${id}` },
      );
      // A reader, as a tile's style binding is one: the memo stays live.
      createRenderEffect(theme, (name) => {
        shown[id] = name;
      });
    }
    return disposeRoot;
  });
  flush();
  expect(shown).toEqual({
    a: DEFAULT_THEME_NAME,
    b: DEFAULT_THEME_NAME,
    c: DEFAULT_THEME_NAME,
  });
  expect(reruns()).toEqual({ a: 0, b: 0, c: 0 });

  // NO PREVIEW: a → b → a. Nobody's theme can have changed, and nobody's is
  // asked again.
  state.setActiveId("b");
  flush();
  state.setActiveId("a");
  flush();
  expect(reruns()).toEqual({ a: 0, b: 0, c: 0 });

  // A PREVIEW on the active tile: it shows on that tile alone.
  themes.setPreviewThemeName(PREVIEW.name);
  flush();
  expect(shown).toEqual({
    a: PREVIEW.name,
    b: DEFAULT_THEME_NAME,
    c: DEFAULT_THEME_NAME,
  });

  // The active tile moves with the preview on: the tile it left and the tile
  // it reached are asked again, and the third is not.
  const before = reruns();
  state.setActiveId("b");
  flush();
  expect(shown).toEqual({
    a: DEFAULT_THEME_NAME,
    b: PREVIEW.name,
    c: DEFAULT_THEME_NAME,
  });
  const after = reruns();
  expect({
    a: (after.a ?? 0) - (before.a ?? 0),
    b: (after.b ?? 0) - (before.b ?? 0),
    c: (after.c ?? 0) - (before.c ?? 0),
  }).toEqual({ a: 1, b: 1, c: 0 });

  themes.setPreviewThemeName(undefined);
  flush();
  dispose();
  expect(
    takeSolidDiagnostics().map((event) => `${event.code} ${event.message}`),
  ).toEqual([]);
});

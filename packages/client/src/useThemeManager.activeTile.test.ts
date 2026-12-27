/**
 * A THEME PREVIEW BELONGS TO ONE TILE, and only that tile hears about it.
 *
 * A tile's theme is its committed theme, except for the one tile a live
 * preview is being tried on — the active one. Everything that paints a tile
 * reads its theme (its style and attributes, the minimap, the terminal's own
 * theme effect, which re-assigns the theme and clears the glyph cache), so
 * who a theme depends on is who re-runs:
 *
 *  - asked as "is the active id MY id?", every terminal's theme reads the
 *    active id, and every switch re-runs every tile;
 *  - asked as "is there a preview, and am I the active tile?", every
 *    terminal's theme reads the preview, and every step through the theme
 *    picker re-runs every tile.
 *
 * Neither names the fact. The fact is "the previewed tile": the active tile
 * while a preview exists, nobody otherwise. Asked per tile, a switch with no
 * preview reaches no tile, a preview step reaches one, and a switch during a
 * preview reaches the two it moves between.
 *
 * Counted on the engine's own `rerun` records, one named memo per terminal,
 * step by step.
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

// The store's selection: the active id. No terminal has a committed theme of
// its own, so each shows the default until a preview reaches it.
vi.mock("./terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    activeId: () => state.activeId(),
    getMetadata: () => ({ themeName: undefined }),
    terminalIds: () => [],
  }),
}));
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
type Counts = Record<(typeof IDS)[number], number>;
const total = (): Counts => ({
  a: runs.get("theme:a") ?? 0,
  b: runs.get("theme:b") ?? 0,
  c: runs.get("theme:c") ?? 0,
});

const [FIRST, SECOND] = availableThemes.filter(
  (t) => t.name !== DEFAULT_THEME_NAME,
);
if (FIRST === undefined || SECOND === undefined)
  throw new Error("the catalogue has fewer than three themes");

it("a preview reaches the one tile it is tried on, and a switch the two it moves between", () => {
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

  /** One step: do it, let it land, and answer whose theme was asked again. */
  const step = (act: () => void): Counts => {
    const before = total();
    act();
    flush();
    const after = total();
    return {
      a: after.a - before.a,
      b: after.b - before.b,
      c: after.c - before.c,
    };
  };
  const plain = DEFAULT_THEME_NAME;
  expect(shown).toEqual({ a: plain, b: plain, c: plain });

  // NO PREVIEW: a → b → a. Nobody's theme can have changed, and nobody's is
  // asked again.
  expect(step(() => state.setActiveId("b"))).toEqual({ a: 0, b: 0, c: 0 });
  expect(step(() => state.setActiveId("a"))).toEqual({ a: 0, b: 0, c: 0 });
  expect(shown).toEqual({ a: plain, b: plain, c: plain });

  // A PREVIEW STARTS on the active tile: that tile, and no other.
  expect(step(() => themes.setPreviewThemeName(FIRST.name))).toEqual({
    a: 1,
    b: 0,
    c: 0,
  });
  expect(shown).toEqual({ a: FIRST.name, b: plain, c: plain });

  // ANOTHER THEME is previewed — one step through the theme picker.
  expect(step(() => themes.setPreviewThemeName(SECOND.name))).toEqual({
    a: 1,
    b: 0,
    c: 0,
  });
  expect(shown).toEqual({ a: SECOND.name, b: plain, c: plain });

  // THE ACTIVE TILE MOVES with the preview on: the tile it left and the tile
  // it reached.
  expect(step(() => state.setActiveId("b"))).toEqual({ a: 1, b: 1, c: 0 });
  expect(shown).toEqual({ a: plain, b: SECOND.name, c: plain });

  // THE PREVIEW ENDS: the tile it was on.
  expect(step(() => themes.setPreviewThemeName(undefined))).toEqual({
    a: 0,
    b: 1,
    c: 0,
  });
  expect(shown).toEqual({ a: plain, b: plain, c: plain });

  dispose();
  expect(
    takeSolidDiagnostics().map((event) => `${event.code} ${event.message}`),
  ).toEqual([]);
});

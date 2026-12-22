/** Theme management — preview/commit lifecycle, independent of terminal CRUD.
 *
 *  Singleton: pulls live state from `useTerminalStore`, mutates server
 *  state via the typed RPC client directly. Callers (App.tsx, palette,
 *  pill swatches) just call `useThemeManager()` — no deps to wire. */

import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import { shuffleMode } from "kolu-common/surface";
import { nonEmpty } from "nonempty";
import { createMemo, createSignal } from "solid-js";
import { toast } from "solid-sonner";
import {
  availableThemes,
  DEFAULT_THEME_NAME,
  getThemeByName,
  type ITheme,
  pickTheme,
  resolveThemeBgs,
} from "terminal-themes";
import { createKeySelector } from "./createKeySelector";
import { createSharedRoot } from "./createSharedRoot";
import { runAction } from "./runAction";
import { useColorScheme } from "./settings/useColorScheme";
import { useTerminalStore } from "./terminal/useTerminalStore";
import { activePadiRpc, preferences } from "./wire";

function init() {
  const store = useTerminalStore();
  const { isDark } = useColorScheme();
  const getThemeName = (id: TerminalId) => store.getMetadata(id)?.themeName;

  const committedThemeName = createMemo(() => {
    const id = store.activeId();
    return (id !== null && getThemeName(id)) || DEFAULT_THEME_NAME;
  });

  // HOST-SCOPING: host-INDEPENDENT by design — a transient live-preview overlay
  // (theme is the canonical non-per-host category); writes go to the active host
  // correctly via `activePadiRpc.chrome.setTheme`.
  const [previewThemeName, setPreviewThemeName] = createSignal<
    string | undefined
  >(undefined);

  const activeThemeName = createMemo(
    () => previewThemeName() ?? committedThemeName(),
  );

  const activeTheme = createMemo(() => getThemeByName(activeThemeName()));

  /** THE PREVIEWED TILE — the one tile a live preview is being tried on: the
   *  active tile while a preview exists, nobody otherwise. It reads the
   *  active id only while there is a preview, so with none a switch moves
   *  nothing here. */
  const previewedTile = createMemo(() =>
    previewThemeName() === undefined ? null : store.activeId(),
  );
  /** "Is THIS the previewed tile?", told per tile: a change of the previewed
   *  tile reaches the tile that stopped being it and the tile that became
   *  it, and no other. */
  const isPreviewedTile = createKeySelector(previewedTile);

  /** A tile's resolved theme name before the default fallback: the live
   *  preview if this is the previewed tile, else its committed `themeName`
   *  (which may be unset). Shared by the ITheme and name-string accessors
   *  below so the preview-vs-committed rule lives in exactly one place.
   *
   *  Everything that paints a tile reads its theme — its style, its
   *  attributes, the minimap, the terminal's own theme effect, which
   *  re-assigns the theme and clears the glyph cache — so what a theme reads
   *  is what re-runs all of that. A theme that read the active id would
   *  re-run it on every tile for every switch; one that read the preview, on
   *  every tile for every step through the theme picker. So a tile asks only
   *  whether it is the previewed one, and reads the preview's name only when
   *  it is. */
  function effectiveThemeName(id: TerminalId): string | undefined {
    return (
      (isPreviewedTile(id) ? previewThemeName() : undefined) ?? getThemeName(id)
    );
  }

  function getTerminalTheme(id: TerminalId): ITheme {
    return getThemeByName(effectiveThemeName(id));
  }

  function getTerminalThemeName(id: TerminalId): string {
    return effectiveThemeName(id) || DEFAULT_THEME_NAME;
  }

  function setThemeName(id: TerminalId, name: string) {
    runAction(
      "set theme",
      activePadiRpc.chrome.setTheme({ id, themeName: name }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            toast.error(`Failed to set theme: ${toError(err).message}`);
          }),
        ),
      ),
    );
  }

  function handleSetTheme(themeName: string) {
    const id = store.activeId();
    if (id === null) return;
    setThemeName(id, themeName);
  }

  /** Shuffle the active terminal to a random theme. Random — not argmax —
   *  because argmax ping-pongs (theme A's farthest neighbour is theme B,
   *  and B's farthest is A, so repeated ⌘J just bounces between two).
   *  Excludes every live terminal's bg so we don't land on a duplicate of
   *  a sibling, and stays under the chroma cap so we don't surface neon
   *  yellow. New-terminal creation uses spread mode instead —
   *  see {@link pickTheme} for the rationale.
   *
   *  Draws from the `shuffleBehavior` preference's pool (`dark`/`light`/`auto`
   *  restrict to a luminance family; `colourful` keeps saturated tints;
   *  `random` uses the whole catalogue) — the same pool a `shuffle` new
   *  terminal uses. Independent of the `newTerminalTheme` creation strategy:
   *  ⌘⇧J is an explicit action and always shuffles, even when new terminals
   *  are set to `inherit`.
   *
   *  Resolution stays LOCAL here on purpose: ⌘⇧J is a live viewer act on the
   *  focused tile, so it draws from what this viewer sees. Create-time policy
   *  moved to padi (`servePadi`'s `lifecycle.create`) so every face obeys it —
   *  same preference, two sites, deliberately. */
  function handleShuffleTheme() {
    const id = store.activeId();
    if (id === null) return;
    const current = getThemeName(id);
    const candidates = nonEmpty(
      availableThemes.filter((t) => t.name !== current),
    );
    if (!candidates) return;
    const excludeBgs = resolveThemeBgs(store.terminalIds(), getThemeName);
    const mode = shuffleMode(preferences().shuffleBehavior, isDark());
    handleSetTheme(pickTheme(candidates, { excludeBgs, mode }));
  }

  return {
    committedThemeName,
    setPreviewThemeName,
    activeThemeName,
    activeTheme,
    getTerminalTheme,
    getTerminalThemeName,
    handleSetTheme,
    handleShuffleTheme,
    setThemeName,
  } as const;
}

export const useThemeManager = createSharedRoot(init);

/** Terminal store — composes view state and metadata.
 *
 *  Server-derived state streams through `terminalListSub` — a window over the
 *  active host's RETAINED terminal-keys stream, in `hostScope/activeWire.ts`
 *  (W9; it left `wire.ts` when the per-host wire subs became retained); client
 *  view state (activeId, attention, mruOrder) lives in local signals.
 *
 *  Singleton via `createSharedRoot`: every consumer (command palette,
 *  ChromeBar, TerminalCanvas, dock, mobile sheet, tile theme) reads the same
 *  store, so derivations like `getDisplayInfo` and `getMetadata` flow
 *  without prop-drilling lookup functions through layout components. */

import { activeArm } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { createMemo, createProjection } from "solid-js";
import { createSharedRoot } from "../createSharedRoot";
import { foldEach } from "@kolu/surface/solid";
import { terminalListSub } from "../hostScope/activeWire";
import { useViewState } from "../useViewState";
import { useSubPanel } from "./useSubPanel";
import { useTerminalMetadata } from "./useTerminalMetadata";
import {
  admitWebglTiles,
  isActiveSplit,
  tileWebglCost,
  WEBGL_CONTEXT_CAP,
} from "./webglBudget";

export const useTerminalStore = createSharedRoot(() => {
  const view = useViewState();
  const metadata = useTerminalMetadata({
    list: terminalListSub,
  });
  const subPanel = useSubPanel();

  /** The terminal currently receiving input, narrowed to a live PTY. The focus
   *  identity itself is the per-host fact in `createViewState`; this accessor
   *  adds only the active-arm gate required by input-routing callers. */
  function focusedId(): TerminalId | null {
    const resolved = view.focusedTerminalId();
    if (resolved === null) return null;
    // A sleeping tile can be the active/selected tile, but it has no live PTY —
    // it is never an input target. Narrow to the active arm so every input-
    // routing site (mobile key bar, copy-pane-text, run-in-active-terminal)
    // falls back to "no target" rather than writing into a released PTY.
    return activeArm(metadata.getMetadata(resolved)) ? resolved : null;
  }

  /** What the WebGL budget asks about a tile's split: whether it is shut, and
   *  which tab it shows. One spelling, because the two halves now come from
   *  two stores — the record (`savedSplit`) and the browser-only pane chrome. */
  const panelOf = (tile: TerminalId) => ({
    collapsed: subPanel.savedSplit(tile).collapsed,
    activeSubTab: subPanel.paneChrome(tile).activeSubTab,
  });

  /** THE LIVE TILES — every top-level tile holding an active arm, in
   *  `terminalIds()` order. One row memo per tile ({@link foldEach}), so the
   *  joined list is `1 + ⌈N / 128⌉` sources rather than the two store leaves
   *  per tile a single fold would carry: `getMetadata` is a slot leaf plus the
   *  projected record, which put any scope that asked "which tiles are alive"
   *  past Solid's 200-source `WIDE_SCOPE_DEPS` judge at about 66 tiles.
   *
   *  Published, because "is this tile alive" has two readers — the WebGL budget
   *  below and the dock's rehome tip — and a second fold of the same question
   *  is a second N-wide scope. */
  const liveTileIds = foldEach(
    "useTerminalStore.liveTile",
    metadata.terminalIds,
    (id) =>
      activeArm(metadata.getMetadata(id)) !== undefined ? id : undefined,
  );

  /** The tiles entitled to a WebGL context: the most-recently-active *live*
   *  tiles that fit under `WEBGL_CONTEXT_CAP`. Derived from the tile MRU
   *  (`mruOrder`) intersected with the live top-level tiles, so a closed tile is
   *  dropped rather than pinning a slot — no explicit remove-on-close needed.
   *  Reactive, so switching tiles loads/unloads WebGL only on the tiles that
   *  cross the cap boundary; when the whole working set fits, focus switches
   *  churn nothing (the #1399 fix). */
  const webglTileBudget = createMemo(
    () => {
      // `liveTileIds()` narrows `terminalIds()` to the active arm — a sleeping
      // tile is a full canvas citizen (it renders, drags, sits in the MRU) but
      // holds NO live resource, so it must never claim a WebGL context. That
      // narrowing is the single gate keeping the budget on the active arm;
      // `holdsWebgl` inherits it via `budget.includes`.
      const live = new Set(liveTileIds());
      const ordered = view.mruOrder().filter((id) => live.has(id));
      // `tileWebglCost` is the one home for a tile's context cost (main pane + an
      // expanded, active split), so the running count is the true number of live
      // WebGL contexts — admitting the full working set churn-free (#1399) while
      // staying under Chrome's per-tab limit (#575). `holdsWebgl` below maps the
      // same split rule down to individual terminals via `isActiveSplit`.
      // `admitWebglTiles` stops at the cap, so the per-tile chrome leaves
      // `panelOf` reads are paid for at most `WEBGL_CONTEXT_CAP` tiles.
      return admitWebglTiles(
        ordered,
        (id) => tileWebglCost(panelOf(id)),
        WEBGL_CONTEXT_CAP,
      );
    },
    {
      name: "useTerminalStore.webglTileBudget",
      equals: (a, b) =>
        a.length === b.length && a.every((id) => b.includes(id)),
    },
  );
  // A per-key projection of the budget's membership: each run states the whole
  // set, and the reconcile lights the ids that joined, clears the ones that
  // fell out and leaves the rest alone — so a budget change wakes only the
  // tiles that crossed the line, not every tile that reads the gate.
  const inBudget = createProjection<Record<string, boolean>>(() => {
    const next: Record<string, boolean> = {};
    for (const id of webglTileBudget()) next[id] = true;
    return next;
  });
  const budgetContains = (id: TerminalId): boolean => inBudget[id] === true;

  /** Whether `id` should hold a WebGL renderer under the budget. A budgeted
   *  tile's slot covers its main pane AND its active split — the split inherits
   *  the tile's renderer, so focusing into it never swaps the main pane to DOM
   *  and the 7.7% divergence never appears side-by-side within one tile. A
   *  non-active split of a budgeted tile, and every tile outside the budget,
   *  fall back to xterm's DOM renderer. Sibling of `focusedId`: the one place
   *  that maps the tile-level budget down to individual terminals (main vs.
   *  split). Note this diverges from "is focused" — an unfocused budget tile
   *  keeps WebGL — so it is deliberately distinct from the `isFocused` gate
   *  that still drives zoom and `data-focused`. */
  function holdsWebgl(id: TerminalId): boolean {
    // Chrome (sub-panel state, WebGL budget) is keyed on the containing TILE —
    // a nested grandchild rides its tile's slot, not its true parent's. A tile
    // (root, cycle member, or orphan) owns its own slot outright.
    const tile = metadata.containingTile(id);
    if (tile === id) return budgetContains(id);
    const panel = panelOf(tile);
    // A budgeted tile's slot covers exactly its active split (a collapsed split
    // is invisible and holds no context). `isActiveSplit` is the same predicate
    // `tileWebglCost` builds the budget from, so this per-terminal grant and the
    // budgeted count can't drift apart.
    return budgetContains(tile) && isActiveSplit(panel, id);
  }

  // Bundle the active TOP-LEVEL TILE id with ITS OWN metadata so a consumer gets
  // a consistent (id, meta) pair from one reactive read. Handed to a consumer as
  // two separate sources — the activeId signal and the activeMeta memo — they
  // can tear on a terminal switch (the new active id paired with the PREVIOUS
  // terminal's metadata for a propagation step), which makes CodeTab's repo-
  // change reset wipe the new terminal's Code-tab history (a darwin-only flake
  // under parallel-worker load). Reading getMetadata(id) for the bundled id is
  // glitch-free.
  const active = createMemo(() => {
    const id = view.activeId();
    return {
      id,
      meta: id !== null ? (metadata.getMetadata(id) ?? null) : null,
    };
  });

  // The FOCUSED PANE bundled with its own metadata — the right panel's SUBJECT
  // (its open/closed posture is the tile's, `active` above). Same glitch-free
  // rationale as `active`, and deliberately the RAW `view.focusedTerminalId()`
  // rather than the live-PTY-narrowed `focusedId()`: a sleeping tile is still a
  // valid panel subject — its metadata and Code/Inspector content exist even with
  // no live PTY. The id may be a split at any nesting depth; that is the point.
  // ONE source of truth for "which pane the panel shows": consumers read this
  // bundle, never a re-derivation of their own.
  const focused = createMemo(() => {
    const id = view.focusedTerminalId();
    return {
      id,
      meta: id !== null ? (metadata.getMetadata(id) ?? null) : null,
    };
  });

  // The loose meta-only accessor is a thin view over the bundled pair — the one
  // computation of "meta for the active TILE". An imperative reader (command
  // palette, keyboard handler, tip gating) that needs only the cwd/agent reads
  // this; a reactive consumer that pairs it with the id MUST read `active` so the
  // pair stays glitch-free. Defining it off `active` rather than as a second
  // `activeId -> meta` memo guarantees there is no separate tear-prone derivation
  // to fall into.
  const activeMeta = () => active().meta;

  /** Select a top-level tile without panning. Its existing panel chrome decides
   *  which visible pane receives input, then that choice is committed to the
   *  same one per-host focus fact. */
  /** True when `id` is a canvas tile (top-level): no parent, or no resolvable
   *  root (cycle/orphan — painted top-level by `terminalIds`). Genuine nested
   *  descendants are rejected. */
  function isCanvasTile(id: TerminalId): boolean {
    const record = metadata.getMetadata(id);
    if (!record) return true; // metadata not yet arrived — creation gap
    return metadata.containingTile(id) === id;
  }

  /** THE LANDING VERBS COME IN PAIRS. Each one's reads — is this id a tile,
   *  which tile contains it, what chrome that tile holds — are done by the
   *  `plan…` half, which hands back the writes; the eager half beside it is
   *  that plan, run. The split exists for the callers that live inside a Solid
   *  effect (the canvas's placement pass, the dock's re-home landing, the
   *  eviction reconcile, a deep link's settle): an effect callback is a
   *  strict-read window, so those run the plan in their COMPUTE and the actor
   *  in the effect. An event handler may read freely and calls the eager verb.
   *
   *  An invariant breach (a split handed to a tile-only verb) therefore throws
   *  from the PLAN — the compute — rather than from the write. Same breach,
   *  same loudness, one phase earlier. */
  function planSetActiveSilently(id: TerminalId | null): () => void {
    if (id === null) return subPanel.planClearFocus();
    // Creation returns the new top-level id before its streamed metadata can
    // arrive. The caller already names a tile; write its id as the gap hint and
    // let live metadata supersede that hint as soon as it is present.
    if (!isCanvasTile(id)) {
      throw new Error(
        `setActiveSilently: ${id} is a split; use focusTerminal instead`,
      );
    }
    return subPanel.planFocusVisiblePane(id);
  }

  function setActiveSilently(id: TerminalId | null): void {
    planSetActiveSilently(id)();
  }

  /** Select a top-level tile and ask the canvas to center it. */
  function planActivate(id: TerminalId | null): () => void {
    const land = planSetActiveSilently(id);
    if (id === null) return land;
    return () => {
      land();
      view.requestCenterActive(id);
    };
  }

  function activate(id: TerminalId | null): void {
    planActivate(id)();
  }

  /** Explicitly land on a top-level terminal's main pane and center its tile.
   *  The tile registry can name a newly-created tile before metadata arrives, so
   *  absence is accepted; a live split record is a caller error. */
  function planFocusMainTerminal(id: TerminalId): () => void {
    if (!isCanvasTile(id) && metadata.getMetadata(id) !== undefined) {
      throw new Error(`focusMainTerminal: ${id} is a split`);
    }
    const land = subPanel.planFocusMainPane(id);
    return () => {
      land();
      view.requestCenterActive(id);
    };
  }

  function focusMainTerminal(id: TerminalId): void {
    planFocusMainTerminal(id)();
  }

  /** Land on any terminal without asking a canvas to pan. A top-level landing
   *  focuses its main pane; a split landing first makes that split the visible
   *  remembered tab. This is the explicit row/terminal verb: its target id fully
   *  determines the pane, with no remembered-pane lookup. Touch layouts use it
   *  because they own no canvas, while desktop composes centering below. */
  function planFocusTerminalSilently(id: TerminalId): {
    /** The tile the landing lands IN — what a centering request names. */
    readonly tile: TerminalId;
    readonly land: () => void;
  } {
    const record = metadata.getMetadata(id);
    if (!record)
      throw new Error(`focusTerminalSilently: no terminal metadata for ${id}`);
    // Sub-panel chrome is keyed on the containing tile; a nested split must
    // open THAT tile's tab strip, not a middle node's non-existent panel. A
    // cycle member or orphan is its own tile (`terminalIds` paints it that
    // way), so it lands on the main pane — falling back to its true parent
    // used to key the tab strip on a node that owns no panel at all.
    const tile = metadata.containingTile(id);
    return {
      tile,
      land:
        tile === id
          ? subPanel.planFocusMainPane(id)
          : subPanel.planFocusSubTab(tile, id),
    };
  }

  function focusTerminalSilently(id: TerminalId): void {
    planFocusTerminalSilently(id).land();
  }

  /** Land on any terminal and ask the desktop canvas to center its tile. */
  function planFocusTerminal(id: TerminalId): () => void {
    const { tile, land } = planFocusTerminalSilently(id);
    return () => {
      land();
      view.requestCenterActive(tile);
    };
  }

  function focusTerminal(id: TerminalId): void {
    planFocusTerminal(id)();
  }

  return {
    // Live terminal list from server (Subscription<TerminalInfo[]>).
    listSub: terminalListSub,
    // The active terminal id bundled with its own metadata (a consistent pair).
    active,
    // The FOCUSED PANE bundled with its own metadata — the right panel's subject.
    focused,
    // Meta-only view over the pair (imperative readers needing just cwd/agent).
    activeMeta,
    // View state
    ...view,
    // Server metadata + activity + derived ordering
    ...metadata,
    // Public top-level selection resolves remembered pane chrome before writing
    // the one focus fact; the raw view writers stay internal to this composer.
    // A landing verb's `plan…` reader half is published where a caller outside
    // this composer needs the two phases (see the pairs above).
    activate,
    planActivate,
    setActiveSilently,
    planSetActiveSilently,
    // The input-routing target (tile root, or its focused split).
    focusedId,
    // Landing verbs for either a top-level terminal or a split: touch-safe
    // without panning, or desktop with a centering request. The `plan…`
    // reader halves are published for callers inside an effect, whose
    // callback may read nothing (the deep-link router's settle gate).
    focusTerminalSilently,
    planFocusTerminalSilently,
    focusTerminal,
    planFocusTerminal,
    focusMainTerminal,
    planFocusMainTerminal,
    // The tiles holding a live arm — the one fold of that question, read by
    // the WebGL budget here and by the dock's rehome tip.
    liveTileIds,
    // WebGL budget: whether a terminal should hold a WebGL renderer (#1403).
    holdsWebgl,
    // Lifecycle (view-state only — list is server-driven)
    reset: view.reset,
  };
});

export type TerminalStore = ReturnType<typeof useTerminalStore>;

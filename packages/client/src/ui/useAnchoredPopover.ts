/** Shared scaffold for "popover anchored to a trigger element."
 *
 *  Returns a `panelRef` callback and a reactive `panelStyle` accessor;
 *  the caller renders the panel via `<Portal>` and binds both. The hook
 *  owns:
 *    - viewport-clamped positioning (`bottom-start` left-anchored,
 *      `bottom-end` right-anchored, `top-start` left-anchored above the
 *      trigger, or `top-end` right-anchored above the trigger —
 *      recomputed on open/trigger change, and on any scroll or resize while
 *      open, so a panel follows a trigger inside a scrolling container),
 *    - document-level outside-click dismiss (active only while open),
 *    - Escape-key dismiss (same).
 *
 *  Dismiss is delivered via `onDismiss`, never inside the hook — callers
 *  with controlled open state, derived open state, or internal open
 *  state all wire the same way. */

import { createEventListener } from "@solid-primitives/event-listener";
import { createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";

export type AnchorSide =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top-end";

export type UseAnchoredPopoverOpts = {
  /** Accessor for the trigger element. Allows signal-backed refs that
   *  change identity (e.g. a button that remounts) to reposition the
   *  popover automatically. */
  triggerRef: () => HTMLElement | undefined;
  /** Accessor for current open state. Document listeners are attached
   *  only while this returns `true`. */
  open: () => boolean;
  /** Called when the user clicks outside the panel/trigger or presses
   *  Escape. The hook never mutates state itself. */
  onDismiss: () => void;
  /** Defaults to `"bottom-start"` (left-anchored, viewport-clamped).
   *  `"bottom-end"` right-anchors to the trigger; `"top-start"` and
   *  `"top-end"` open upward (panel sits above the trigger). */
  anchor?: AnchorSide;
  /** Min panel width — used for viewport clamping on the left-anchored
   *  variants (`"bottom-start"` and `"top-start"`). Defaults to 0
   *  (no clamp). */
  panelMinWidth?: number;
  /** Gap between the trigger and the panel edge. Defaults to 4px.
   *  For `bottom-*` anchors the panel opens below the trigger; for `top-*`
   *  anchors the panel opens above — the offset is the gap in both cases. */
  offset?: number;
  /** Flip a `bottom-*` anchor to open upward when the panel wouldn't fit
   *  below the trigger but fits better above (and vice-versa). Off by default
   *  so the fixed-side pickers (dock/minimap) keep their predictable side;
   *  on for menus whose height is data-driven and whose trigger can sit near
   *  the viewport's bottom edge (the wikilink disambiguation list). */
  flip?: boolean;
  /** Treat a mousedown on this node as still "inside" the popover — for owned
   *  nested portals (e.g. a daemon info dialog opened from the diagnostics
   *  panel) that live outside the panel DOM but must not dismiss it. */
  isInside?: (node: Node) => boolean;
};

export type UseAnchoredPopover = {
  panelRef: (el: HTMLElement) => void;
  /** Drop the panel when its element goes — see `releasePanel` below. */
  releasePanel: () => void;
  /** THE PANEL ELEMENT, as the hook already holds it — a caller that needs
   *  it (to put focus inside, say) reads this rather than keeping a second
   *  holder its ref has to write in step. */
  panel: () => HTMLElement | undefined;
  panelStyle: () => JSX.CSSProperties;
};

const VIEWPORT_PAD = 8;

export function useAnchoredPopover(
  opts: UseAnchoredPopoverOpts,
): UseAnchoredPopover {
  /** The panel element, as a SIGNAL: its ref callback may WRITE but may not
   *  read (a ref runs inside a strict-read window), so the element becomes a
   *  fact the positioning effect below depends on — which is also what makes
   *  the first measure happen when the panel actually exists. */
  const [panelEl, setPanelEl] = createSignal<HTMLElement | undefined>();
  const [pos, setPos] = createSignal<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
  }>({});

  /** The placement inputs, READ. Separate from the write below because the
   *  effect that repositions must take its reads in its compute: a read from
   *  the effect phase would see these props without depending on them. Event
   *  handlers (scroll, resize, the panel ref) are not that kind of scope, so
   *  they read through `updatePos` as before. */
  type Placement = {
    trigger: HTMLElement | undefined;
    anchor: AnchorSide | undefined;
    offset: number;
    minW: number;
    flip: boolean;
  };
  const placement = (): Placement => ({
    trigger: opts.triggerRef(),
    anchor: opts.anchor,
    offset: opts.offset ?? 4,
    minW: opts.panelMinWidth ?? 0,
    flip: opts.flip === true,
  });
  /** The placement inputs, APPLIED — measurement and the one write. */
  const applyPos = (
    { trigger, anchor, offset, minW, flip }: Placement,
    panel: HTMLElement | undefined,
  ) => {
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    // Upward anchors set `bottom` in viewport coordinates so the panel's
    // bottom edge sits above the trigger without measuring panel height.
    if (anchor === "top-end") {
      setPos({
        bottom: window.innerHeight - r.top + offset,
        right: window.innerWidth - r.right,
      });
      return;
    }
    if (anchor === "bottom-end") {
      setPos({ top: r.bottom + offset, right: window.innerWidth - r.right });
      return;
    }
    // Left-anchored variants share the viewport clamp; the only
    // distinction is whether to anchor by the trigger's top edge
    // (`top-start`, upward) or bottom edge (`bottom-start`, downward).
    const maxLeft = window.innerWidth - minW - VIEWPORT_PAD;
    const left = Math.max(VIEWPORT_PAD, Math.min(r.left, maxLeft));
    // Opt-in vertical flip: a `bottom-start` panel whose content is taller
    // than the room below the trigger flips to open upward when there's more
    // room above. The panel is measured (its height already capped by any
    // `max-height`), so this reads the actual rendered extent rather than
    // guessing. Falls back to opening downward when neither side fits — the
    // panel's own `max-height` + scroll then keeps it on-screen.
    const panelH = panel?.offsetHeight ?? 0;
    const roomBelow = window.innerHeight - r.bottom - offset - VIEWPORT_PAD;
    const roomAbove = r.top - offset - VIEWPORT_PAD;
    const flipUp =
      flip &&
      anchor !== "top-start" &&
      panelH > roomBelow &&
      roomAbove > roomBelow;
    if (anchor === "top-start" || flipUp) {
      setPos({ bottom: window.innerHeight - r.top + offset, left });
      return;
    }
    setPos({ top: r.bottom + offset, left });
  };
  const updatePos = () => applyPos(placement(), panelEl());

  // Document listeners exist only while the popover is open — passing
  // `undefined` as the target detaches them.
  const docTarget = () => (opts.open() ? document : undefined);
  createEventListener(docTarget, "mousedown", (e) => {
    const node = e.target as Node;
    const t = opts.triggerRef();
    if (panelEl()?.contains(node) || t?.contains(node)) return;
    if (opts.isInside?.(node)) return;
    opts.onDismiss();
  });
  createEventListener(docTarget, "keydown", (e) => {
    if (e.key !== "Escape") return;
    // CONSUME it. An open popover is the frontmost thing on screen, so the key
    // that dismisses it is spent — the same shape `SearchBar` and
    // `PrintedUrlCard` already use. Without this a window-level `Escape`
    // reader (the conductor pane leaving its mode) acts on the same press,
    // and one press closes two things.
    e.preventDefault();
    e.stopPropagation();
    opts.onDismiss();
  });

  // Follow the trigger while open: a scroll ANYWHERE (captured — scroll
  // events do not bubble, and the trigger may sit in a scrolling panel such
  // as Settings) or a window resize moves it, and a body-portalled panel
  // would otherwise float where it first opened.
  const winTarget = () => (opts.open() ? window : undefined);
  createEventListener(winTarget, "scroll", updatePos, {
    capture: true,
    passive: true,
  });
  createEventListener(winTarget, "resize", updatePos, { passive: true });

  // Reposition when the placement inputs, the panel element or the open state
  // change — covers first open (the ref lands the element), trigger remounts
  // (e.g. a button that re-renders) and a panel swap. The compute does the
  // reading; the effect only measures and writes.
  createEffect(
    () => (opts.open() ? { place: placement(), panel: panelEl() } : undefined),
    (now) => {
      if (now) applyPos(now.place, now.panel);
    },
  );

  // Writes only: the measure and the position write are the effect's above.
  const panelRef = (el: HTMLElement) => setPanelEl(el);

  /** The panel has gone (its `<Show>` closed): drop it, so a closed popover
   *  holds no detached subtree and the dismiss test below has nothing stale
   *  to ask. The caller owns the ref, so the caller owns this too — and it
   *  must stay the caller's: `refOnSettled` belongs at the JSX site, whose
   *  owner is the `<Show>`, so `panelRef` runs in that owner's settled step
   *  and this in the undo the step returns. Moved inside the hook, it would
   *  run on the COMPONENT's teardown instead of the close, and a closed
   *  popover would hold the detached subtree for the life of its trigger. */
  const releasePanel = (): void => setPanelEl(undefined);

  const panelStyle = (): JSX.CSSProperties => {
    const p = pos();
    // `pointer-events: auto` is mandatory, not cosmetic. Callers render the
    // panel via `<Portal>` to `document.body`, so when the trigger lives
    // inside a Corvu modal layer (the mobile right-panel `Drawer`, built on
    // `@corvu-next/dialog` with `modal: true`), that layer sets
    // `body { pointer-events: none }` and only re-enables it on its own
    // dialog content. A body-level portal would otherwise inherit `none` and
    // swallow every tap — the panel opens but its items do nothing. Re-enable
    // here so the popover is interactive regardless of any ambient modal.
    const css: JSX.CSSProperties = { "pointer-events": "auto" };
    if (p.top !== undefined) css.top = `${p.top}px`;
    if (p.bottom !== undefined) css.bottom = `${p.bottom}px`;
    if (p.left !== undefined) css.left = `${p.left}px`;
    if (p.right !== undefined) css.right = `${p.right}px`;
    return css;
  };

  return { panelRef, releasePanel, panel: panelEl, panelStyle };
}

/** RightPanelDrawer — the touch-layout host for the right panel, shared by
 *  BOTH handheld layouts (phone and compact). App.tsx mounts it for the
 *  `P.union("phone", "compact")` arm; only the desktop layout hosts the panel
 *  differently (see below).
 *
 *  On the touch layouts, the right panel hosts as a `@corvu-next/drawer
 *  side="bottom"`. Visibility is the session-local `useRightPanel.drawerOpen()`
 *  signal — dismissing the drawer on a handheld is not the same volatility as
 *  toggling the desktop panel's per-terminal `collapsed` state (see
 *  `useRightPanel.ts`).
 *
 *  On desktop the right panel is hosted by a `@corvu-next/resizable`
 *  `Resizable` wired up in `App.tsx` — the outer horizontal split between
 *  the canvas and the panel. Both visibility seams — desktop uncollapse
 *  and touch-layout drawer-open — are dispatched imperatively from
 *  `openInCodeTab` itself; no effect here subscribes to `pendingOpen`,
 *  for the same reason.
 *
 *  Selection, mode, and tab kind share `useRightPanel` across hosts — and now
 *  across panes within a host: they belong to the FOCUSED PANE, so a phone
 *  session that ends on `foo.html` in a split reopens with that split's
 *  selection; switch to the tile's main terminal and main's own selection
 *  returns. */

import Drawer from "@corvu-next/drawer";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import type { Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import { withKeyboardDismiss } from "../ui/dismissSoftKeyboard";
import RightPanel from "./RightPanel";
import { useRightPanel } from "./useRightPanel";

type HostProps = {
  children: JSX.Element;
  /** The pane the panel shows — a tile's main terminal, or a split. */
  terminalId: TerminalId | null;
  meta: TerminalMetadata | null;
  /** The containing top-level tile (panel posture + tile-wide sections). */
  tileId: TerminalId | null;
  themeName?: string;
  onThemeClick?: () => void;
  /** Extra class on the content wrapper (e.g. "flex-col" for the
   *  mobile column stack). */
  contentClass?: string;
};

const RightPanelDrawer: Component<HostProps> = (props) => {
  const rightPanel = useRightPanel();

  // Same policy the dock/chrome drawers carry: on close, blur the focused
  // field so dismissing this bottom sheet (which holds its own focused inputs,
  // e.g. the comment composer) leaves the keyboard down. restoreFocus={false}
  // stops Corvu re-summoning it. Both close paths — backdrop tap / drag
  // (Corvu's onOpenChange) and the in-panel close button (onToggle, routed
  // through `handler(false)`) — funnel through here.
  const onDrawerOpenChange = withKeyboardDismiss(rightPanel.setDrawerOpen);

  return (
    <>
      <div
        class={[
          "flex-1 min-h-0 min-w-0 flex overflow-hidden",
          props.contentClass,
        ]}
      >
        {props.children}
      </div>
      <Drawer
        side="bottom"
        open={rightPanel.drawerOpen()}
        onOpenChange={onDrawerOpenChange}
        restoreFocus={false}
      >
        <Drawer.Portal forceMount>
          <Drawer.Overlay
            forceMount
            data-testid="right-panel-drawer-backdrop"
            style={{
              "pointer-events": rightPanel.drawerOpen() ? "auto" : "none",
            }}
            class="fixed inset-0 z-40 bg-black/40 opacity-0 transition-opacity duration-200 data-open:opacity-100"
          />
          <Drawer.Content
            forceMount
            inert={!rightPanel.drawerOpen()}
            class="fixed bottom-0 left-0 right-0 z-50 bg-surface-0 border-t border-edge shadow-xl h-[85vh] flex flex-col rounded-t-lg overflow-hidden"
          >
            <div class="flex justify-center py-1.5 shrink-0" aria-hidden="true">
              <span class="w-10 h-1 rounded-full bg-fg-3/40" />
            </div>
            <div class="flex-1 min-h-0 overflow-hidden">
              <RightPanel
                terminalId={props.terminalId}
                meta={props.meta}
                tileId={props.tileId}
                onToggle={() => onDrawerOpenChange(false)}
                themeName={props.themeName}
                onThemeClick={props.onThemeClick}
                visible={rightPanel.drawerOpen()}
              />
            </div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer>
    </>
  );
};

export default RightPanelDrawer;

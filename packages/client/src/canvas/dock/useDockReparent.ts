/** The dock's re-home write, and the landing that follows it.
 *
 *  Dropping a row on another row nests the dragged terminal under the target as
 *  a SPLIT; dropping a split's row on its repo card's header hands it back its
 *  own TILE (`parentId: null`). The write itself is one `chrome.setParent` (via
 *  crud's `reparent`), and the landing — the target tile's panel opening on the
 *  row, the keyboard landing in it, the canvas centring the tile — waits for the
 *  CENSUS FRAME that carries the new parent edge, because that frame is the
 *  landing's cause: the server's metadata push and this RPC's reply are two
 *  independent deliveries, and only the push says the tree moved.
 *
 *  WRITTEN IN THE CENSUS'S OWN CHANGE CALLBACK. The dropped row's per-key
 *  stream fires `updated` for a genuine change BEFORE it writes the frame into
 *  its store, with no flush between (`@kolu/surface` `createSubscription`), so
 *  the landing's writes and the new `parentId` commit together and every reader
 *  that folds both — the focus, the visit trail, the command list — runs once.
 *  Written from an effect watching the edge instead, each of those readers ran
 *  twice: once for the census, once for the landing it relayed.
 *
 *  The landing is PLANNED FROM THE GESTURE: inside the callback the census still
 *  reads the old tree (the frame is written after it), so the tile the row lands
 *  in is the drop's own target, resolved when the drop was made, not a census
 *  lookup.
 *
 *  ONE landing armed at a time. A drop's landing window is the metadata round
 *  trip, and the only writer is a drag — one pointer, one gesture at a time. The
 *  next drop disarms the last, a REFUSED write disarms its own (`reparent`
 *  resolves `false`), and the root's end disarms whatever is left. */

import type { TerminalId } from "kolu-common/surface";
import { onCleanup } from "solid-js";
import { createSharedRoot } from "../../createSharedRoot";
import { activeScope } from "../../hostScope/hostScopes";
import { planTileTabsRepair, useSubPanel } from "../../terminal/useSubPanel";
import { useTerminalCrud } from "../../terminal/useTerminalCrud";
import { useTerminalStore } from "../../terminal/useTerminalStore";
import { useViewState } from "../../useViewState";

/** A record's parent edge, as the census states it: `null` for a tile. */
const edgeOf = (record: unknown): TerminalId | null =>
  record !== null &&
  typeof record === "object" &&
  "parentId" in record &&
  typeof record.parentId === "string"
    ? (record.parentId as TerminalId)
    : null;

/** The drop write. Returns a function so the dock's event plumbing stays
 *  plumbing: `drop(id, parentId)` and nothing else. */
export const useDockReparent = createSharedRoot(
  (): ((id: TerminalId, parentId: TerminalId | null) => void) => {
    const crud = useTerminalCrud();
    const store = useTerminalStore();
    const subPanel = useSubPanel();
    const view = useViewState();
    /** The armed landing's unsubscribe, while one waits for its frame. */
    let armed: (() => void) | undefined;
    const disarm = (): void => {
      const off = armed;
      armed = undefined;
      off?.();
    };
    onCleanup(disarm);

    return (id, parentId) => {
      disarm();
      // THE GESTURE'S FACTS, read while the graph still holds the old tree: the
      // tile the row is leaving, and the tile it lands in — itself for a
      // promote, the target's own tile for a nest.
      const fromTile = store.containingTile(id);
      const target = parentId === null ? id : store.containingTile(parentId);
      const row = activeScope()?.wire.terminals?.byKey(id);
      if (row !== undefined) {
        // The change channel is part of a per-key subscription's contract
        // (`Subscription.updated`); a row handed in without it is a wiring
        // fault, not a reason to land the drop some other way.
        if (!row.updated)
          throw new Error(
            "useDockReparent: the dropped row's subscription has no `updated` — the landing needs the census's change channel",
          );
        const off = row.updated(({ next }) => {
          // A frame that is not the edge we asked for — a title, a state, or
          // the same parent restated — is not the landing.
          if (next === undefined || edgeOf(next) !== parentId) return;
          if (armed === off) armed = undefined;
          off();
          land(id, target, fromTile);
        });
        armed = off;
      }
      // Refused (the server said no, and the toast already said why): disarm,
      // or the landing would wait for an edge that will never arrive.
      const settle = (applied: boolean) => {
        if (!applied && row !== undefined) disarm();
      };
      // Handing the row its own tile (`parentId: null`) is a promote, not a
      // re-home: it is the one write that also hands over panel posture, so it
      // goes through the SAME verb the eviction reconcile's promote uses —
      // one home for the inheritance, one timing (before the write).
      if (parentId === null) {
        crud.promoteToTopLevel(id, fromTile, settle);
        return;
      }
      void crud.reparent(id, parentId).then(settle);
    };

    /** THE LANDING, in the frame that moves the edge. Its reads are the
     *  gesture's tile and that tile's chrome; its writes commit with the frame.
     *
     *  · Focus follows the drop: the tile's panel opens on the row and the
     *    keyboard lands in it, and the canvas centres the tile.
     *  · The tile the row LEFT gets its tab strip repaired against the panes it
     *    keeps (`planTileTabsRepair`, the eviction path's own rule — including
     *    shutting the panel when its last pane left). The census still lists
     *    the row under that tile here, so the panes it keeps are named, not
     *    read back. A row that WAS a tile has no strip to leave: the pane-chrome
     *    derivation drops its own chrome when the census lists it as a split. */
    function land(
      id: TerminalId,
      target: TerminalId,
      fromTile: TerminalId,
    ): void {
      const repair =
        fromTile === id || fromTile === target
          ? undefined
          : planTileTabsRepair(
              subPanel,
              fromTile,
              store.getSplitPaneIds(fromTile).filter((one) => one !== id),
              false,
            );
      const focus =
        target === id
          ? subPanel.planFocusMainPane(id)
          : subPanel.planFocusSubTab(target, id);
      repair?.();
      focus();
      view.requestCenterActive(target);
    }
  },
);

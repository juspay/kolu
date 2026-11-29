/** The dock's re-home write, and the reconcile that lands it.
 *
 *  Dropping a row on another row nests the dragged terminal under the target as
 *  a SPLIT; dropping a split's row on its repo card's header hands it back its
 *  own TILE (`parentId: null`). The write itself is one `chrome.setParent` (via
 *  crud's `reparent`), and everything else here exists because that write is
 *  FIRE AND FORGET while its consequences are not:
 *
 *  · The server's metadata PUSH and this RPC's reply are two independent
 *    deliveries over the same socket — either can land first — so the drop does
 *    not chain its follow-up work onto the call. It records an INTENT, and the
 *    effect below runs when the parent EDGE it asked for is the edge it sees.
 *    Waiting on the edge (rather than on the reply) is also what keeps the
 *    follow-up honest about its inputs: the old tile's tab strip and the focus
 *    landing are read AFTER the tree moved, so neither can act on a
 *    half-applied reparent. The reply still matters in the other direction: a
 *    REFUSED write disarms the intent (`reparent` resolves `false`), or the
 *    effect would wait forever and then fire its follow-up on some later,
 *    unrelated edge change.
 *  · A terminal that LEFT a tile can leave that tile's tab strip dangling: the
 *    eviction reconcile's invariant ("`activeSubTab` is null or a LIVE sub of
 *    this tile") is read by consumers that trust a plain null-check, so the same
 *    repair runs here (`planTileTabsRepair`) rather than a second spelling of
 *    the rule. A terminal that left being a TILE altogether (it became a split) has
 *    stale tile chrome of its own, dropped the same way the eviction path drops
 *    it.
 *  · Focus follows the drop: the user put the terminal there, so the tile's
 *    panel opens on it and the keyboard lands in it — `useDockFocusPlan`,
 *    whose census read joins the rest of the follow-up's reads in the
 *    effect's compute, and whose write joins the rest in its arm.
 *
 *  ONE intent slot, deliberately. A drop's landing window is the metadata
 *  round-trip, and the only writer is a drag — one pointer, one gesture at a
 *  time — so a second drop inside that window is not reachable; a map keyed by
 *  terminal would be machinery for a race the input cannot produce. The slot
 *  is dropped by a refusal and replaced by the next drop; the plain `spent`
 *  marker beside it is what keeps the landing a ONE-SHOT (see the effect). */

import type { TerminalId } from "kolu-common/surface";
import { createEffect, createSignal, untrack } from "solid-js";
import { createSharedRoot } from "../../createSharedRoot";
import { planTileTabsRepair, useSubPanel } from "../../terminal/useSubPanel";
import { useTerminalCrud } from "../../terminal/useTerminalCrud";
import { useTerminalStore } from "../../terminal/useTerminalStore";
import { useDockFocusPlan } from "./useDockFocus";

type Pending = {
  id: TerminalId;
  /** The parent we asked the server for — the edge that says "it landed". */
  parentId: TerminalId | null;
  /** The tile the row belonged to BEFORE the drop. Captured at drop time
   *  because after the landing it is no longer derivable: it is the tile whose
   *  tab strip needs repairing when the row left one. */
  fromTile: TerminalId;
};

/** The drop write. Returns a function so the dock's event plumbing stays
 *  plumbing: `drop(id, parentId)` and nothing else. */
export const useDockReparent = createSharedRoot(
  (): ((id: TerminalId, parentId: TerminalId | null) => void) => {
    const crud = useTerminalCrud();
    const store = useTerminalStore();
    const subPanel = useSubPanel();
    const focusPlan = useDockFocusPlan();
    const [pending, setPending] = createSignal<Pending | null>(null);
    /** The intent whose landing has already fired. Plain state, not a signal:
     *  the effect below must not write what its own compute reads (an effect
     *  that re-arms its own input re-runs for its own write), and nothing
     *  renders this — it only says "this slot's follow-up has gone". The slot
     *  itself is replaced by the next drop and dropped by a refusal, so this
     *  marker is all a one-shot needs. */
    let spent: Pending | null = null;

    createEffect(
      () => {
        const p = pending();
        if (!p || p === spent) return null;
        const edge = store.parentEdge(p.id);
        // The terminal left the census while the write was in flight — nothing
        // left to reconcile and nothing to focus.
        if (edge === undefined) return { p, apply: null };
        if (edge !== p.parentId) return null; // not landed yet
        // THE FOLLOW-UP'S READS HAPPEN HERE, in the compute: the tile's tab
        // strip (`planTileTabsRepair` consults its `activeSubTab`), its pane
        // list, and the landing verb's census metadata. Each hands back the
        // write it decided, which the arm below applies in this same flush.
        //
        // SAMPLED, not tracked: the plan wants the tree AT THE LANDING, and a
        // tab strip or pane list that moves on its own is not a reason to
        // re-run the landing — the only thing that may re-run it is `pending`,
        // which this compute bails on above. (The arm's own repair moves that
        // tab strip, so tracking it would feed this effect its own write.)
        return untrack(() => {
          const land = focusPlan(p.id);
          if (p.fromTile === p.id) {
            // The row WAS a tile: it is a split now, so the panel chrome keyed
            // on its old tile identity is stale (the eviction path drops the
            // same state when a tile departs). The per-host VISIT TRAIL needs
            // no prune: it is READ narrowed to the host's live TILES
            // (`hostScope/createViewState.mruOrder`), and this terminal is no
            // longer one, so it leaves the MRU on the same census move that
            // re-parented it.
            return {
              p,
              apply: () => {
                subPanel.removePanel(p.id);
                land();
              },
            };
          }
          // The row left a tile that survives: repair that tile's tab strip so
          // its `activeSubTab` cannot dangle at a pane that is no longer under
          // it. The panes are handed over UNFILTERED — a same-tile move (a
          // split dropped on its own sibling) still has the moved terminal
          // under this tile, and `planTileTabsRepair`'s membership test then
          // correctly finds nothing to repair. Focus is about to move to the
          // dragged terminal anyway, so the repair never carries the focus
          // fact.
          const repair = planTileTabsRepair(
            subPanel,
            p.fromTile,
            store.getSplitPaneIds(p.fromTile),
            false,
          );
          return {
            p,
            apply: () => {
              repair();
              land();
            },
          };
        });
      },
      (landing) => {
        if (!landing) return;
        // ONE-SHOT from here: a later edge change must not fire the same
        // intent again, and the arm's own writes may re-run this compute.
        spent = landing.p;
        landing.apply?.();
      },
    );

    return (id, parentId) => {
      // The tile the row is leaving, read while the graph is still live. It is
      // also what a promote hands over (see below), so it is read once.
      const fromTile = store.containingTile(id);
      setPending({ id, parentId, fromTile });
      // Refused (the server said no, and the toast already said why): disarm
      // the intent, or the effect waits for an edge that will never arrive.
      const settle = (applied: boolean) => {
        if (!applied) setPending((cur) => (cur?.id === id ? null : cur));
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
  },
);

/** The drag half of a dock row — the sockets a row hands the shared row
 *  component, and the hover verdict painted on it.
 *
 *  DESKTOP ONLY, by construction rather than by a flag: these sockets are
 *  created against the nearest drag scope, and the touch drawer renders none.
 *  Both hooks therefore THROW when they find no scope — a caller that reached
 *  them from the drawer has a wiring bug, and a silent no-op would show up as
 *  "dragging does nothing on my phone" instead.
 *
 *  Two sockets, not one: the row element is BOTH the draggable (what the drag
 *  measures and the ghost is sized to) and the droppable (a row is a drop
 *  target in its own right). The GESTURE, though, is not on the row — the row's
 *  drag handle is the grip the package renders when kolu passes `handle`. A
 *  pointerdown on the row's body therefore still reaches the branch cluster's
 *  handle (the cluster element itself), which is the #2249 behaviour this
 *  feature must not break; a pointerdown on the grip is claimed by the row's
 *  sensor first, so the cluster leaves it alone. */

import { activeArm } from "@kolu/padi-client/surface";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createEffect, createMemo } from "solid-js";
import {
  createDraggable,
  createDroppable,
  pinnedId,
  useDragDropScope,
} from "../../dnd";
import type { ParentEdge } from "../../terminal/terminalTree";
import { useTerminalStore } from "../../terminal/useTerminalStore";
import {
  type DockDropContext,
  type DockDropTarget,
  dropHighlightOf,
  rowDragId,
  rowIdOfDragId,
} from "./dockReparent";

/** The drag wiring ONE row takes. `handle` and `drop` are read reactively by
 *  the row (a row's grip appears only while its terminal is LIVE; its drop
 *  verdict changes as the pointer moves), so they are getters. */
export type DockRowDrag = {
  /** Registers the row ELEMENT as the draggable + droppable node. */
  ref: (el: HTMLElement) => void;
  /** The grip's ref — absent on a row that cannot be dragged right now. */
  handle: ((el: HTMLElement) => void) | undefined;
  drop: "over" | "invalid" | undefined;
};

/** The terminal id of the row being dragged, or `null` when the active drag is
 *  not a row drag — a branch cluster, or nothing at all. The one reader is the
 *  repo card's header, which is a drop target for ROW drags only. */
export function useDraggedRowId(): Accessor<TerminalId | null> {
  const scope = useDragDropScope();
  return () => rowIdOfDragId(scope.activeId() ?? "");
}

/** The app facts the drop rules need, built from the store in ONE place: the
 *  parent edge the tree walks, and the same live-arm gate the split shortcuts
 *  use. Every reader of the rules goes through this — the row's hover verdict,
 *  the header's resting affordance, and the write itself — so "is this drop
 *  allowed" cannot be answered off a differently-assembled context. */
export function dockDropContext(store: {
  parentEdge: ParentEdge;
  getMetadata: (id: TerminalId) => TerminalMetadata | undefined;
}): DockDropContext {
  return {
    parentEdge: store.parentEdge,
    isLive: (id: TerminalId) => activeArm(store.getMetadata(id)) !== undefined,
  };
}

/** The hover verdict for one drop TARGET: `undefined` unless a row drag is
 *  resting on it. ONE fold for every target a dock row can land on — the rows
 *  themselves and the repo card's header — so "would this drop be accepted" is
 *  asked once and painted identically wherever it is asked. */
export function useDockDropVerdict(
  target: Accessor<DockDropTarget>,
  isActiveTarget: Accessor<boolean>,
): Accessor<"over" | "invalid" | undefined> {
  const scope = useDragDropScope();
  const store = useTerminalStore();
  const drop = dockDropContext(store);
  return createMemo(
    () => {
      if (!isActiveTarget()) return undefined;
      const dragged = rowIdOfDragId(scope.activeId() ?? "");
      // A cluster drag hovering this target is not this target's business: the
      // verdict is about ROW drops.
      if (dragged === null) return undefined;
      return dropHighlightOf(drop, dragged, target());
    },
    { name: "dockDropVerdict" },
  );
}

/** One desktop dock row's drag sockets.
 *
 *  `id` is an ACCESSOR, read inside this hook's own derivations: the hover
 *  verdict follows it, so a caller hands the row's id straight through
 *  without reading it in its component body. The registration cannot follow
 *  it, so the id is pinned — see {@link pinnedId}. */
export function useDockRowDrag(id: Accessor<TerminalId>): DockRowDrag {
  const store = useTerminalStore();
  const { registered, read: rowId } = pinnedId(id, "useDockRowDrag");
  const dragId = rowDragId(registered);
  const { isLive } = dockDropContext(store);
  // The live gate read off the id this hook REGISTERED with, which is what
  // the draggable below is wired from: the flag, the grip and the handle all
  // belong to that one registration, while the hover verdict — which follows
  // the row as the pointer moves — goes through `rowId`.
  const live = createMemo(() => isLive(registered));
  // A sleeping row cannot be dragged, said once and explicitly: a press that
  // reaches this draggable starts nothing while it is disabled. The grip is the
  // affordance, not the rule — a row that lost its grip must not become
  // draggable by some other element, and a grip that outlived its row must not
  // be what a press has to land on.
  const draggable = createDraggable(dragId, { disabled: () => !live() });
  const droppable = createDroppable(dragId);
  // The grip exists exactly while the row is live, so when the row sleeps THAT
  // element is gone: unbind it with it, rather than leaving a detached grip
  // bound as the draggable's press target.
  createEffect(
    () => live(),
    (nowLive) => {
      if (!nowLive) draggable.releaseHandle();
    },
  );

  const drop = useDockDropVerdict(
    () => ({ kind: "row", id: rowId() }),
    droppable.isActiveDroppable,
  );
  // A row whose terminal is SLEEPING is neither draggable nor a drop target:
  // the draggable is disabled and its grip is not rendered, and the drop rules
  // refuse it (a live row must not nest under a dormant parent). Sleep freezes
  // a whole family, so a slept parent's splits are sleeping rows beside it — a
  // tree the dock keeps intact; only a LIVE terminal can be re-homed. The
  // droppable stays registered so the refusal can be PAINTED — a sleeping row
  // under the pointer reads as "no", rather than letting the drop silently
  // resolve to some other row behind it.
  return {
    ref: (el) => {
      draggable.ref(el);
      droppable.ref(el);
    },
    get handle() {
      // The pin is checked here, the read the row makes on every render:
      // `drop` only asks while a drag rests on this row, so without this a
      // caller whose id moved could go a whole session unrefused. Liveness
      // itself comes off the registration (`live`), which is what the
      // draggable is wired from.
      rowId();
      return live() ? draggable.handleRef : undefined;
    },
    get drop() {
      return drop();
    },
  };
}

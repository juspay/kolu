/** `createBootPick` — ONE host's DERIVED first active tile.
 *
 *  The tile a cold boot lands on is a FUNCTION of the host's hydration census:
 *  the terminal list, each listed terminal's composed record (so the walk to a
 *  top-level tile is the one the canvas paints), the persisted saved-session
 *  marker, and a deep link's focus intent. It is not news that arrives — it is
 *  an answer derivable from state that is already here, so it is a memo, read
 *  through `createViewState`'s focus derivation, and NOT a signal the session-
 *  restore effect seeds.
 *
 *  That matters beyond tidiness. Seeding it from the hydration effect made that
 *  effect read the metadata census and write the focus signal the canvas, the
 *  app shell and the command palette all read — an EFFECT RELAY: Solid grades it
 *  a tear, and the user sees the extra boot frame it names, one paint with no
 *  active tile before the seed lands. Derived here, the active tile is already
 *  the picked one in the very flush hydration runs in.
 *
 *  The rule is `useSessionRestore`'s `picked`, to the letter — the seed still
 *  computes it to drive its own side effects (the visit trail, the host's
 *  active-terminal report), and the two must never disagree:
 *   - every listed terminal's record must have arrived, and none may be PARKED
 *     (a reboot's restore-card rows are not tiles) — otherwise there is no pick
 *     yet, exactly as hydration defers;
 *   - the saved-session cell must have yielded, or a list that lands first would
 *     pick the first tile over the one the user left active;
 *   - a deep link's target tile wins, then the persisted marker, then the first
 *     tile in the server's order.
 *
 *  A restore's own answer is part of that census knowledge, not something a
 *  seed has to write past the derivation: when `session.restore` says which
 *  tile it made active, this memo prefers that tile, and the window above
 *  holds the pick at `null` until the host lists it. So the pick and
 *  hydration's `picked` answer the same tile in the same flush, and the seed
 *  finds the derivation already covering it (`createViewState.seedCovers`).
 *
 *  TWO things keep it the answer hydration would have seeded, and not merely a
 *  function of whatever the census says this instant:
 *   - it is answered ONCE. The first honest pick is kept for the owner's life —
 *     "the tile this host's cold boot landed on" is a fact about one moment, not
 *     a running projection. Without that, the pick re-points when the booted tile
 *     EXITS, so `planEviction`'s `ports.activeId() === id` (`terminal/useActiveReconcile`)
 *     reads the survivor instead of the departing tile and the auto-switch — the
 *     pan, `chrome.setActive`, the visit — never fires. Master's focus held
 *     `{id: dead, tileHint: dead}` there. It also stops the memo tracking the
 *     deep-link intent, which hydration deliberately samples untracked.
 *   - it answers `null` for the whole RESTORE WINDOW (`latch.restoreInFlight`).
 *     A restore re-spawns each parked row under its own id, so in a flush where
 *     the marker's row has not come back and the rest are live, the census alone
 *     would answer `topIds[0]` — and being answered once, that wrong tile would
 *     then be the pick for good: the camera centres on it (`TerminalCanvas`
 *     re-centres only while `activeId()` is null), and focus and the attention
 *     record follow it. Master held focus `null` across that window. The two
 *     belong together: either alone is wrong. */

import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createMemo } from "solid-js";
import { deepLinkFocusIntent } from "../deepLinkFocusIntent";
import { containingTileOf, type ParentEdge } from "../terminal/terminalTree";
import type { HostWire } from "./createHostWire";
import type { HostRestoreLatch } from "./createSessionRestore";

export function createBootPick(
  wire: HostWire,
  /** This host's restore latch — its window (the pick is `null` while a
   *  restore is in flight) and the tile that restore answered with. */
  restore: Pick<HostRestoreLatch, "restoreInFlight" | "answeredActive">,
): Accessor<TerminalId | null> {
  const pick = createMemo<TerminalId | null>(
    (previous) => {
      // Answered once: a later census cannot move the tile this boot landed on.
      if (previous != null) return previous;
      // A restore this client issued is mid-flight: the census is half
      // re-spawned and no pick taken from it is honest.
      if (restore.restoreInFlight()) return null;
      const keys = wire.terminalKeys();
      if (keys === undefined || keys.length === 0) return null;
      // The census, as the host's wire already folded it: the parent edge of
      // every record that has ARRIVED and is not parked, in the server's Map
      // insertion order. Re-walking the records here would put every terminal
      // on this memo; read whole, it is one source.
      const parents = wire.tileParents();
      // A record is missing from the edge when it has not arrived OR is parked
      // (both read the same here, for the same reason hydration waits on both),
      // so a short edge is "no honest pick yet".
      if (parents.size !== keys.length) return null;
      if (wire.session.sub.pending()) return null;
      const parentEdge: ParentEdge = (id) => parents.get(id);
      // Top-level = root of its own chain; a cycle member or orphan is painted
      // top-level too, exactly as `terminalIds` paints it — which is what
      // `tileIds` publishes, in the same census order.
      const topIds = wire.tileIds();
      const intent = deepLinkFocusIntent();
      const intentTile =
        intent === null ? null : containingTileOf(intent, parentEdge);
      if (intentTile !== null && topIds.includes(intentTile)) return intentTile;
      // A RESTORE'S OWN ANSWER outranks the persisted marker, which for that
      // hydration is the very blob the restore consumed — hydration's `picked`
      // reads the two in this order, and the window above has already held
      // this memo until the host listed the answered tile.
      const answered = restore.answeredActive()?.id ?? null;
      if (answered !== null && topIds.includes(answered as TerminalId))
        return answered as TerminalId;
      const saved = wire.session.value()?.activeTerminalId ?? null;
      if (saved !== null && topIds.includes(saved as TerminalId))
        return saved as TerminalId;
      return topIds[0] ?? null;
    },
    { name: "bootPick" },
  );
  return pick;
}

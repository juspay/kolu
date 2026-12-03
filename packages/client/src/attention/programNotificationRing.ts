/** WHEN A PROGRAM'S NOTIFICATION RINGS — the fold over one host's
 *  `programNotifications` cell, and the gates a new one passes, off the wire
 *  so both are unit-tested.
 *
 *  padi keeps, per terminal running no agent, the latest bell or message its
 *  program sent, stamped `at` with padi's clock. The cell is replayed whole on
 *  every reconnect, so a notification is NEW only when its `at` differs from
 *  the one this page last saw for that terminal:
 *
 *   - the host's FIRST frame is the baseline — its `at`s are recorded and
 *     nothing rings (a notification sent while no page was looking is gone);
 *   - after that, an entry whose `at` is not the one remembered is a
 *     candidate, rung at most once;
 *   - an entry that left the list is forgotten (its PTY ended), so a new PTY
 *     under the same terminal id starts fresh.
 *
 *  A candidate then passes the same gates an agent's finish does: never for a
 *  terminal the Conductor drives, never for the one you are looking at, and
 *  only with **Attention alerts** on. */

import type { PadiProgramNotification } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import type { AttentionView } from "./attentionCore";

/** The `at` this page last saw per terminal, or `null` before the host's
 *  first frame. */
export type SeenNotifications = ReadonlyMap<TerminalId, number> | null;

/** Fold one frame of the cell: what is remembered next, and which entries
 *  are new. */
export function foldProgramNotifications(
  seen: SeenNotifications,
  list: readonly PadiProgramNotification[],
): {
  seen: ReadonlyMap<TerminalId, number>;
  candidates: readonly PadiProgramNotification[];
} {
  const next = new Map(list.map((e) => [e.id, e.at] as const));
  if (seen === null) return { seen: next, candidates: [] };
  return {
    seen: next,
    candidates: list.filter((e) => seen.get(e.id) !== e.at),
  };
}

/** The view facts a candidate is rung against — the engine's own three
 *  gates, plus the delivery that carries the same facts. Read by the caller's
 *  compute phase, like {@link AttentionView}. */
export interface ProgramNotificationView
  extends Pick<AttentionView, "alertsEnabled" | "isWatched" | "isDriven"> {
  /** Reach the person: the chime and popup, and the dock's unread mark when
   *  the terminal is not in front of them. */
  deliverProgramNotification(entry: PadiProgramNotification): void;
}

/** Ring the candidates that pass the gates. */
export function ringProgramNotifications(
  candidates: readonly PadiProgramNotification[],
  view: ProgramNotificationView,
): void {
  if (!view.alertsEnabled) return;
  for (const entry of candidates) {
    if (view.isDriven(entry.id) || view.isWatched(entry.id)) continue;
    view.deliverProgramNotification(entry);
  }
}

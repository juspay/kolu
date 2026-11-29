/** Dock landing is the shared terminal focus verb — no split-specific walk. */

import type { TerminalId } from "kolu-common/surface";
import { toast } from "solid-sonner";
import { useTerminalStore } from "../../terminal/useTerminalStore";

/** The landing in two halves: the census READ when the plan is made, the
 *  focus write when it is applied. A caller inside an effect plans in its
 *  compute and applies in its arm (`useDockReparent`), where a read of the
 *  census would be a strict read; a handler does both in one step
 *  (`useDockFocus`). */
export function useDockFocusPlan(): (id: TerminalId) => () => void {
  const store = useTerminalStore();
  return (id) =>
    // OS notifications are durable external input and can outlive their PTY.
    // Keep the store's internal invariant loud while closing that stale edge at
    // the shared dock/notification landing boundary.
    store.getMetadata(id)
      ? () => store.focusTerminal(id)
      : () => toast.warning("Terminal no longer exists");
}

export function useDockFocus(): (id: TerminalId) => void {
  const plan = useDockFocusPlan();
  return (id) => plan(id)();
}

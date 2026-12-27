/** WHICH host's details popover is open, and what it hangs off — one at a
 *  time, hoisted to a module singleton so every opener drives the one state:
 *
 *   - the host tab's connection pip (`HostSelectorStrip`), which toggles it;
 *   - the tab's agent-distro mark (`AgentDistroHostMark`), which opens it on
 *     the machine it is about;
 *   - a machine's name on Settings' Agents line (`AgentsFleetLine`), which
 *     opens that machine's details — the host-scoped facts live there now.
 *
 *  The panel itself mounts ONCE, at the shell (`HostDiagnosticsHost` in
 *  `App.tsx`), not inside the chip: Settings is reachable at every width, but
 *  the chip row is mounted only at `md` and up and never for an overflowed
 *  host — a panel that lived in the chip would leave those clicks painting
 *  nothing. So the opener hands over the element to hang the panel off
 *  (its own button), and the shell positions against it.
 *
 *  IDENTITY and PLACEMENT are two signals, not one record. The open HOST is
 *  what the panel is (it keys the mount, and a pip toggles on it); the
 *  ELEMENT is only where it floats, and it comes and goes on faster clocks —
 *  the chip row's overflow fit, the `md` breakpoint, Settings opening and
 *  closing, the fleet line regrouping. Keeping them apart means re-opening
 *  the same host from a DIFFERENT opener moves the panel instead of
 *  remounting it (`useAnchoredPopover` repositions when `triggerRef()`
 *  changes), and an element that unmounts while the panel is open closes it
 *  rather than leaving it anchored to a detached node — its opener says so
 *  through {@link releaseHostDiagnosticsAnchor}. An anchor is only ever
 *  handed over by a click on it, and the opener's settled step is what takes
 *  it back (the undo that step returns).
 *
 *  Singleton pattern (per `dev/skills/kolu-client/SKILL.md` — state per domain): the
 *  signals are created once at module scope; every consumer imports the same
 *  accessors rather than threading props through the shell. The selector
 *  rides `createSharedRoot`, the repo's spelling for a shared reactive value
 *  with an owner (`host/isActiveHost.ts`). */

import { encodeHostKey } from "kolu-common/hostKey";
import { type Accessor, createSignal } from "solid-js";
import { createKeySelector } from "../createKeySelector";
import { createSharedRoot } from "../createSharedRoot";
import { hostKeys } from "../wire";

/** The open host's CANONICAL encoded key — `null` when nothing is open.
 *
 *  A WRITABLE DERIVED SIGNAL, not a plain one: an opener's click writes the
 *  key, and the POOL takes it away again. A machine that leaves closes its
 *  panel in the pass the departure is painted in — no effect correcting the
 *  key behind the panel's own reader — and because the drop is the compute's
 *  own answer, a machine added back does not reopen the panel its departure
 *  closed. Asking again is a WRITE, and a write always wins.
 *
 *  In a shared root, so the pool is read for the first time when the first
 *  opener asks rather than while this module is being imported. */
const open = createSharedRoot(() =>
  createSignal<string | null>(
    (prev = null) => {
      // READ FIRST, unconditionally: the pool is this derivation's standing
      // source, so an early answer must not leave it untracked.
      const pool = hostKeys();
      if (prev === null) return null;
      return pool.some((host) => encodeHostKey(host) === prev) ? prev : null;
    },
    { name: "hostDiagnosticsOpenKey" },
  ),
);
const openKey: Accessor<string | null> = () => open()[0]();
const setOpenKey = (key: string | null): void => {
  open()[1](key);
};
/** The element the open panel hangs off. */
const [anchor, setAnchor] = createSignal<HTMLElement | undefined>();

export { openKey as openHostDiagnosticsKey, anchor as hostDiagnosticsAnchor };

/** Is `encKey`'s panel the open one? A per-key projection
 *  ({@link createKeySelector}), so a chip re-renders only when its own answer
 *  changes — the chip that lost the panel and the chip that gained it, nobody
 *  else. */
export const useHostDiagnosticsSelector = createSharedRoot(() =>
  createKeySelector(openKey),
);

/** Open `encKey`'s details, hung off `anchor` — the element the user acted on
 *  (a host tab, a machine's name in Settings). */
export function openHostDiagnostics(encKey: string, el: HTMLElement): void {
  setOpenKey(encKey);
  setAnchor(el);
}

export function closeHostDiagnostics(): void {
  setOpenKey(null);
  setAnchor(undefined);
}

/** The pip's own action: open this host's details, or close them if they are
 *  the ones showing. */
export function toggleHostDiagnostics(encKey: string, el: HTMLElement): void {
  if (openKey() === encKey) closeHostDiagnostics();
  else openHostDiagnostics(encKey, el);
}

/** An opener's element is going away (its chip overflowed, its row regrouped,
 *  Settings closed). If the open panel hangs off it there is nowhere left to
 *  float, so close — an opener owns the element it handed over. */
export function releaseHostDiagnosticsAnchor(el: HTMLElement): void {
  if (anchor() === el) closeHostDiagnostics();
}

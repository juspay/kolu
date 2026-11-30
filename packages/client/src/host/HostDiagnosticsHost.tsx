/** The ONE mount of the host-details popover, at the shell.
 *
 *  Who opens it is a module singleton (`useHostDiagnosticsOpen`): a host
 *  tab's connection pip, its agent-distro mark, or a machine's name on
 *  Settings' Agents line. Those openers do not share a parent — the chip row
 *  is mounted only at `md` and up and never for an overflowed host, while
 *  Settings is reachable at every width — so the panel lives above all of
 *  them and hangs off whichever element was acted on.
 *
 *  Keyed on the HOST: a different machine is a different panel. Where it
 *  floats is a separate signal read through `triggerRef`, so opening the same
 *  machine from another opener moves the panel instead of tearing it down
 *  (which would re-subscribe and forget a pending "remove host" confirmation).
 *  A key whose host has left the pool is not a panel. That invariant lives
 *  with the key itself (`useHostDiagnosticsOpen`), which is a derivation of
 *  the pool: the shell only reads it, so the departure and the panel going
 *  are one pass, and the chip's pip answers the same thing the shell does. */

import { decodeHostKey } from "kolu-common/hostKey";
import { type Component, Show } from "solid-js";
import { HostDiagnosticsPopover } from "./HostDiagnosticsPopover";
import {
  closeHostDiagnostics,
  hostDiagnosticsAnchor,
  openHostDiagnosticsKey,
} from "./useHostDiagnosticsOpen";

const HostDiagnosticsHost: Component = () => (
  <Show when={openHostDiagnosticsKey()} keyed>
    {(key) => (
      <HostDiagnosticsPopover
        host={decodeHostKey(key)}
        triggerRef={hostDiagnosticsAnchor}
        open={() => true}
        onDismiss={closeHostDiagnostics}
      />
    )}
  </Show>
);

export default HostDiagnosticsHost;

/** Select a host tab — the ONE verb behind every tab-row pick.
 *
 *  Two things happen together, and they have to: the host becomes the active
 *  one, and the `◆ Conductor` tab at the head of the same row is
 *  deselected. Spelling that at each call site is how the row comes to have two
 *  selected entries — a chip picked while the conversation is on screen would
 *  switch the canvas underneath and leave the chat covering it.
 *
 *  The already-active host is NOT a no-op here: clicking the tab you are
 *  already on, while looking at the conductor, is exactly how a person asks
 *  to go back to it. What stays guarded is the WRITE — re-writing `activeHost`
 *  with a new-reference-but-equal key would re-notify every
 *  `useEntry(activeHost)` consumer for nothing.
 *
 *  The guard is the SETTER's updater form, not a read of `activeHost`: the
 *  deep-link router calls this verb from code that runs beside an effect's
 *  settle, and reading the signal there would be a strict read. An updater is
 *  handed the current value without reading the signal, and returning that
 *  same value is an equal write, which notifies nobody.
 *
 *  That updater reaches the PERSISTED setter either way, so a click on the
 *  already-active tab writes the same host string to `sessionStorage` where
 *  the read-guard would have returned first. Nothing observes that write:
 *
 *   - the signal write is equal, so it notifies no reader;
 *   - this pref passes no `sync` (`wire.ts`'s `activeHost`), so
 *     `makePersisted` announces it to nobody;
 *   - `setItem` with a value identical to the stored one returns before
 *     mutating the map (HTML Standard), so no `storage` event is fired —
 *     and `sessionStorage` is per browser tab, so it has no other page to
 *     tell in the first place. */

/* LANDING THE SWITCH. A Solid 2 write is STAGED until the next flush, and
 * outside a flush every reader — memos included — is served the committed
 * value. The active-host scope is a chain of those (`activeHost → activated →
 * index → activeScope`, `surface-map`'s `scopedByEntry`), so a handler that
 * switches and then runs a verb resolving the ACTIVE host's scope in the same
 * step resolves the host being LEFT: `store.activate` writes the foreign id
 * into the departing host's focus, and a metadata-gated landing
 * (`useDockFocus`) cannot find the id and toasts "Terminal no longer exists".
 * On Solid 1 that chain recomputed before the setter returned.
 *
 * Such a handler makes the switch with RFC 01's callback form,
 * `flush(() => selectHostTab(host))` — or `flush(() => switchHost(host))` for
 * a switch made through another verb — so the write and its landing are one
 * statement. Only at an imperative boundary (a DOM event, an OS notification
 * click): inside an action `flush()` throws
 * (`reactivity-diagnostics/SKILL.md` § `FLUSH_IN_ACTION`), and inside an
 * effect's callback it is a warned no-op (§ `FLUSH_IN_EFFECT_CALLBACK`), so a
 * switch caused from an effect acts on the settle instead, the way
 * `useDeepLinks` gates on "the active host IS the route's host".
 *
 * WHERE THE CALLBACK FORM IS USED — only the three handlers that read the
 * arriving host's scope in the same step: the attention click
 * (`attention/useAttention.ts`, both arms, which focus the terminal the
 * notification names), `conductor/useOpenTile.ts` (which opens a tile on the
 * host it just switched to), and `palette/fleetActions.ts` (`switchHost`,
 * then `activate`). A pick that only switches — the tab row, the host sheet's
 * rows, the mobile row — takes the bare verb: closing a sheet afterwards is a
 * second WRITE, not a read, and unflushed both land in the one update. */

import { type HostKey, hostKeysEqual } from "kolu-common/hostKey";
import { exitConductorMode } from "../conductor/useConductorMode";
import { setActiveHost } from "../wire";

export function selectHostTab(host: HostKey): void {
  exitConductorMode();
  setActiveHost((current) => (hostKeysEqual(current, host) ? current : host));
}

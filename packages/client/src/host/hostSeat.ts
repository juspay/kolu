/** WHERE A HOST IS SEATED — the one place "the user just switched to this
 *  host" is announced, so everything that must happen ON a switch is written
 *  in the same synchronous frame as the switch itself.
 *
 *  Two facts hang off a switch and are read beside it: the arriving host's
 *  attention dot comes off ("you looked" — `attention/useAttention.ts`), and
 *  the host trail records the visit (`host/hostRecency.ts`). Both used to be
 *  effects keyed on the active host, which is a RELAY: the readers that fold
 *  both legs of one switch (the host chip's tab binding; the palette's root
 *  index) answer once for the new host with the stale mark, then again when the
 *  effect's write lands. Written HERE, at the seat, both legs change before any
 *  reader runs — one answer per switch, no deferral.
 *
 *  A registry rather than a direct call because the seat lives in `wire.ts`,
 *  the module those two consumers already import: a call the other way is a
 *  cycle. Watchers run in registration order, synchronously, after the active
 *  host pref is written and only when the ENCODED host actually changed (the
 *  membership reconcile writes a fresh-but-equal `HostKey`, which is not a
 *  switch). */

export type HostSeatedWatcher = (encHost: string) => void;

const watchers = new Set<HostSeatedWatcher>();

/** Run `watch` whenever a DIFFERENT host is seated, with its encoded key.
 *  Returns the unregister, which a scoped consumer hands to `onCleanup`. */
export function onHostSeated(watch: HostSeatedWatcher): () => void {
  watchers.add(watch);
  return () => {
    watchers.delete(watch);
  };
}

/** Announce the seat. Called by the active-host writer in `wire.ts`, never by a
 *  surface: a switch is the pref write, and this is the same act. Iterates a
 *  copy so a watcher that unregisters during the pass cannot skip the next. */
export function hostSeated(encHost: string): void {
  for (const watch of [...watchers]) watch(encHost);
}

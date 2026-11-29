/** WHERE A HOST IS SEATED — the one place "the user just switched to this
 *  host" is announced, so everything that must happen ON a switch is written
 *  in the same synchronous frame as the switch itself.
 *
 *  ONE fact hangs off a switch and is read beside it: the host trail records
 *  the visit (`host/hostRecency.ts`). It used to be an effect keyed on the
 *  active host, which is a RELAY: the reader that folds both legs of one
 *  switch (the palette's root index — the new host and the trail, in one memo)
 *  answers once for the new host with the stale trail, then again when the
 *  effect's write lands. Written HERE, at the seat, both legs change before
 *  any reader runs — one answer per switch, no deferral.
 *
 *  The arriving host's attention dot is NOT here, and needs no watcher: "you
 *  looked at this host" is a question its own fold answers from the active
 *  host (`attention/unseenFinished.ts` — the set is empty while the host is
 *  active), so the dot goes out in the frame the switch moved, derived rather
 *  than cleared.
 *
 *  A registry rather than a direct call because the seat lives in `wire.ts`,
 *  the module the trail already imports: a call the other way is a cycle.
 *  Watchers run in registration order, synchronously, after the active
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

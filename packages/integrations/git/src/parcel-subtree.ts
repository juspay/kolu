/**
 * What every `@parcel/watcher` subscription in this package has to do, kept in
 * one place because each rule exists for a failure that is silent: a
 * subscription that looks installed and delivers nothing (juspay/kolu#2065),
 * or a zombie per subscribe (#1691).
 *
 *   - {@link PARCEL_BACKEND}: name the OS backend, never let parcel pick;
 *   - {@link sequenceParcelCall}: never let two parcel calls for one directory
 *     overlap;
 *   - {@link hasPreexistingEntries}: notice a new directory parcel is blind
 *     inside, so the consumer can rebuild its subscription.
 *
 * Two consumers: the working tree (`working-tree-watcher.ts`) and the
 * remote-tracking refs (`remote-refs-watcher.ts`). Each keeps its own entry,
 * listeners and rebuild; only the three rules are shared.
 */

import fs from "node:fs";
import type { BackendType } from "@parcel/watcher";
import { type Measured, unmeasured } from "kolu-io";

/** How many directories a recursive subscription covers, for its diagnostic
 *  row: parcel reports none, and counting would walk the tree again. */
export const RECURSIVE_DIRECTORIES: Measured<number> = unmeasured(
  "a recursive @parcel/watcher subscription reports no directory count; counting would walk the tree again (see the kernel's count)",
);

/** The one backend we must never hand parcel: `"watchman"` is the leaking one,
 *  and *omitting* the backend re-selects it. Narrowing the pin's type to exclude
 *  it makes the leak **unspellable** — `linux: "watchman"` or `?? "watchman"`
 *  become compile errors, so the invariant below is enforced by the type, not
 *  just trusted to the comment. */
type NonWatchmanBackend = Exclude<BackendType, "watchman">;

/** Pin parcel's watcher backend, per platform, instead of letting it
 *  auto-select — and pin a *named*, non-watchman backend on EVERY platform.
 *
 *  Auto-selection (parcel's default when `backend` is **omitted**) probes the
 *  **watchman** backend FIRST, on **every** `subscribe`, via a native
 *  `popen("watchman … get-sockname 2>/dev/null")` (parcel's
 *  `WatchmanBackend::checkAvailable`). On a host without watchman — every kolu
 *  pool box, most dev machines — that probe fails and parcel's error path never
 *  `pclose()`s the pipe, so the `/bin/sh` it forked leaks as an **unreaped
 *  zombie, one per subscribe**. libuv can't reap a native-`popen` child, so in a
 *  long-lived daemon (a remote-bound padi serving a whole e2e run) the zombies
 *  pile up unbounded — invisible to CPU/RAM, but they drag the event loop enough
 *  that Code-tab renders time out in the back half of a run. Surfaced by W3.4's
 *  remote-e2e lane; parcel@2.5.6 (#1691).
 *
 *  Naming a backend skips the probe. On kolu's targets the pin lands on the
 *  exact backend the default would have picked *after* the probe failed
 *  (`inotify` / `fs-events` / `windows`), so nothing changes but the removed
 *  leak. An untargeted platform (not linux/darwin/win32) hits the `throw`
 *  rather than a poller: kolu runs on exactly those three, and the repo's
 *  fail-fast philosophy forbids a silent graceful-degradation fallback — so we
 *  crash loudly instead. That throw also guarantees an omitted/`undefined`
 *  backend can never reach parcel to re-arm the probe. */
const PARCEL_BACKEND_BY_PLATFORM: Partial<
  Record<NodeJS.Platform, NonWatchmanBackend>
> = {
  darwin: "fs-events",
  linux: "inotify",
  win32: "windows",
};
const platformBackend = PARCEL_BACKEND_BY_PLATFORM[process.platform];
if (platformBackend === undefined) {
  throw new Error(
    `parcel watcher: unsupported platform "${process.platform}" — kolu ` +
      "targets linux/darwin/win32; refusing to omit parcel's backend (that " +
      "re-selects the leaking watchman probe, #1691)",
  );
}
export const PARCEL_BACKEND: NonWatchmanBackend = platformBackend;

/** Per-directory serialization chain for EVERY parcel call — subscribe and
 *  unsubscribe alike. A subscribed directory's parcel calls run one at a time,
 *  in the order they were issued (juspay/kolu#2065).
 *
 *  Parcel keys BOTH its process-global `Watcher` registry and its backend
 *  subscription set on `(dir, ignorePaths, ignoreGlobs)`, and does each call's
 *  backend half on a libuv threadpool thread. Two overlapping calls for the
 *  same key therefore complete in arbitrary order, and one of those orders is
 *  silently lossy: the rebuild's `subscribe` finds the retiring watcher still
 *  registered (equal by key) and installs NO OS watches, then the retirement
 *  tears the existing ones down. The rebuilt subscription resolves, holds
 *  callbacks, and receives nothing — forever. That is a Code tab frozen on
 *  whatever `git status` said when its stream opened.
 *
 *  On an idle process the teardown wins that race on its own, which is why this
 *  only ever bit under a loaded suite: when every pool thread is busy, both
 *  calls queue and then start together. Serializing is a fix rather than a
 *  mitigation — parcel's per-key bookkeeping is only coherent when its calls
 *  don't overlap, so issuing overlapping ones is the defect.
 *
 *  A CHAIN, not a retirement barrier, deliberately: an install can be cancelled
 *  while its own `subscribe` is still in flight, and a "wait for pending
 *  teardowns" barrier would not yet know about the unsubscribe that install is
 *  about to need. Routing every call through one queue makes an overlap
 *  unexpressible rather than merely unlikely.
 *
 *  Failures are absorbed into the chain (each site logs its own): one bad call
 *  must not wedge every future watcher for the directory. */
const parcelCallChains = new Map<string, Promise<void>>();

/** Run `call` after every parcel call already queued for `dir` (the directory
 *  handed to parcel's `subscribe`), and resolve when it finishes. The entry
 *  clears itself once it is the settled tail, so an idle directory holds
 *  nothing. */
export function sequenceParcelCall(
  dir: string,
  call: () => Promise<void>,
): Promise<void> {
  const prior = parcelCallChains.get(dir) ?? Promise.resolve();
  const queued: Promise<void> = prior.then(call).finally(() => {
    if (parcelCallChains.get(dir) === queued) {
      parcelCallChains.delete(dir);
    }
  });
  parcelCallChains.set(dir, queued);
  return queued;
}

/** True when `eventPath` is a directory that ALREADY has an entry in it.
 *
 *  Parcel hands us the create event only after it has added the new
 *  directory's watch, so anything created AFTER that point is covered. What
 *  is not covered is anything that was already inside when the watch went on
 *  — parcel's `watchDir` adds the inotify watch and never scans, so those
 *  entries are invisible to it forever. "Empty right now" is therefore a
 *  sound, conservative all-clear, and it is the common case (`mkdir foo`)
 *  that this keeps off the rebuild path entirely.
 *
 *  Reads ONE entry via `opendir`, not a full `readdir`: a directory that
 *  appeared by rename can hold an arbitrary number of children, and all we
 *  ever ask is "any?". A non-directory throws ENOTDIR, which is the same
 *  answer — nothing to re-cover. */
export function hasPreexistingEntries(eventPath: string): boolean {
  let dir: fs.Dir | undefined;
  try {
    dir = fs.opendirSync(eventPath);
    return dir.readSync() !== null;
  } catch {
    // Not a directory, or already gone — either way nothing was missed.
    return false;
  } finally {
    try {
      dir?.closeSync();
    } catch {
      // Already closed by the failing read above; nothing to report.
    }
  }
}

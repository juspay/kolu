/**
 * Refcounted shared watcher of a repository's REMOTE-TRACKING REFS.
 *
 * Catches a remote-tracking ref that may have changed: `git fetch`, `git
 * push` (which moves the ref it pushed), `git remote set-head`, a prune, a
 * `git branch -dr`. None of them writes HEAD, the reflog of HEAD, the index,
 * the working tree or `config`, so no other axis of `subscribeRepoChange`
 * hears them — and a status in branch mode is a comparison WITH one of these
 * refs (`origin/<default>`, found through `refs/remotes/origin/HEAD`).
 *
 * In git's files ref store a remote-tracking ref lives in one of two places
 * in the COMMON git dir, and this watches both:
 *
 *   - loose, under `refs/remotes/` at any depth (`refs/remotes/origin/main`,
 *     `refs/remotes/fork/feat/x`). The whole subtree, not `origin` alone: the
 *     remote's name stays written in one place, `review.ts`;
 *   - packed, as a line of the `packed-refs` file (`git pack-refs`, `git gc`,
 *     and a clone's first refs).
 *
 * `packed-refs` holds every kind of ref, so packing a local branch pulses
 * too. That is one re-read of a status whose answer did not move, and the
 * stream's equality check drops it.
 *
 * Like `config`, the refs are shared by a repo's worktrees, so the key is the
 * common git dir and a fetch in one checkout pulses a subscriber in another.
 *
 * ## The subtree may not exist yet
 *
 * A remote that was never fetched has no `refs/remotes/` at all, and that is
 * the very state the Branch view's "No base branch found" error describes.
 * So the watch is rooted one level up, at `refs/` — which every repository
 * has — and filtered to `refs/remotes` and below: the first fetch creating
 * `refs/remotes/` is an event like any other. (`watchGitReflog` gives up
 * when its folder is missing; this may not.)
 *
 * ## A folder created after the watch started
 *
 * A first fetch, a second remote and a branch name with a slash each create a
 * directory under a live watch. `@parcel/watcher` watches a directory it sees
 * created but never scans it, so whatever was already inside — the remote's
 * own folder, created a moment after `refs/remotes/` — is invisible to it
 * for good: measured here, a first fetch reported `create remotes` and then
 * nothing for every later fetch. So a created directory that already holds an
 * entry rebuilds the subscription, whose recursive walk covers it, exactly as
 * the working-tree watcher does (`parcel-subtree.ts` holds the shared rules).
 *
 * Every (re)install ends in one reconciliation tick: a ref written between
 * the consumer's snapshot and the watch going live, or inside a subtree
 * parcel was blind to, is in no event, and the tick makes the consumer read
 * again.
 */

import path from "node:path";
import {
  type AsyncSubscription,
  subscribe as parcelSubscribe,
} from "@parcel/watcher";
import {
  createDirFilenameWatcher,
  distinctAskerLabels,
  type Measured,
  measured,
  unmeasured,
  type WatchAsker,
} from "kolu-io";
import type { Logger } from "kolu-shared";
import { resolveGitCommonDir, WATCHER_DEBOUNCE_MS } from "./git-dir.ts";
import {
  hasPreexistingEntries,
  PARCEL_BACKEND,
  RECURSIVE_DIRECTORIES,
  sequenceParcelCall,
} from "./parcel-subtree.ts";

/** The packed half: one `fs.watch` on the common git dir, filtered to
 *  `packed-refs`. The same dir+filename watcher as `config`, on the same dir. */
const packedRefsWatcher = createDirFilenameWatcher({
  resolveDir: resolveGitCommonDir,
  filename: "packed-refs",
  debounceMs: WATCHER_DEBOUNCE_MS,
  logLabel: "git: packed-refs",
});

/** Where a loose-refs entry stands. */
export type RemoteRefsWatcherState =
  | { readonly kind: "installing" }
  | { readonly kind: "watching" }
  | { readonly kind: "failed"; readonly message: string };

/** One live loose-refs entry, as a diagnostic row. (The packed half reports
 *  through the dir+filename registry, as `git: packed-refs`.) */
export interface RemoteRefsWatcherRow {
  readonly kind: "git: remote-refs";
  /** The directory handed to parcel: `<common git dir>/refs`. */
  readonly refsDir: string;
  /** Directories covered: always unmeasured, as for the working tree. */
  readonly directories: Measured<number>;
  readonly askers: readonly string[];
  readonly state: RemoteRefsWatcherState;
  readonly rebuilds: number;
  readonly lastRebuildReason: string | null;
  /** The last completed attach: parcel's unsubscribe plus subscribe. */
  readonly lastInstallMs: Measured<number>;
}

interface Subscriber {
  readonly onChange: () => void;
  readonly asker: WatchAsker;
}

interface SharedRemoteRefsWatcher {
  subscribe(onChange: () => void, asker: WatchAsker): () => void;
  row(): RemoteRefsWatcherRow;
}

/** Keyed by `<common git dir>/refs`, so every worktree of a repo lands on one
 *  entry and one parcel subscription. */
const sharedRemoteRefsWatchers = new Map<string, SharedRemoteRefsWatcher>();

/** In-flight common-dir resolutions, for {@link _settledRemoteRefsWatchers}. */
const pendingResolutions = new Set<Promise<void>>();

function installSharedRemoteRefsWatcher(
  refsDir: string,
  onLast: () => void,
  log?: Logger,
): SharedRemoteRefsWatcher {
  const remotesDir = path.join(refsDir, "remotes");
  const listeners = new Set<Subscriber>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rebuildTimer: ReturnType<typeof setTimeout> | undefined;
  let subscription: AsyncSubscription | null = null;
  let cancelled = false;
  let state: RemoteRefsWatcherState = { kind: "installing" };
  let rebuilds = 0;
  let lastRebuildReason: string | null = null;
  let lastInstallMs: number | undefined;

  const fire = (listener: Subscriber): void => {
    try {
      listener.onChange();
    } catch (e) {
      log?.error(
        { err: e instanceof Error ? e.message : String(e), refsDir },
        "git: remote-refs listener threw",
      );
    }
  };

  /** Fire every listener once the burst settles: a fetch writes a lock, the
   *  ref and often several refs, and they are one change. */
  const scheduleFire = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      // Snapshot first, so a listener that unsubscribes while being fired
      // cannot skip a peer.
      for (const listener of [...listeners]) fire(listener);
    }, WATCHER_DEBOUNCE_MS);
  };

  /** Rebuild the subscription so parcel's recursive walk covers a directory it
   *  is blind inside. Debounced on the same window, so a fetch that creates
   *  `remotes/`, `remotes/origin/` and `remotes/origin/feat/` is one rebuild. */
  const scheduleRebuild = (reason: string): void => {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      rebuildTimer = undefined;
      if (cancelled) return;
      log?.info({ refsDir, reason }, "git: remote-refs watcher rebuilding");
      rebuilds++;
      lastRebuildReason = reason;
      void attach();
    }, WATCHER_DEBOUNCE_MS);
  };

  /** `refs/remotes` itself (its creation is the first fetch) or anything
   *  below it. `refs/heads` and `refs/tags` are other axes' business or
   *  nobody's. */
  const isRemoteRefPath = (eventPath: string): boolean =>
    eventPath === remotesDir || eventPath.startsWith(remotesDir + path.sep);

  const onParcelEvents: Parameters<typeof parcelSubscribe>[1] = (
    err,
    events,
  ) => {
    if (cancelled) return;
    if (err) {
      log?.error(
        { err: err.message, refsDir },
        "git: remote-refs watcher callback error",
      );
      return;
    }
    let heard = false;
    let sawBlindSubtree = false;
    for (const event of events) {
      if (!isRemoteRefPath(event.path)) continue;
      heard = true;
      if (
        !sawBlindSubtree &&
        event.type === "create" &&
        hasPreexistingEntries(event.path)
      ) {
        sawBlindSubtree = true;
      }
    }
    if (sawBlindSubtree) scheduleRebuild("new subtree parcel cannot see");
    if (heard) scheduleFire();
  };

  /** (Re)install parcel's subscription, replacing whatever is attached. The
   *  teardown and the fresh subscribe are ONE queued call on this directory's
   *  parcel chain, so they overlap neither each other nor the retirement of a
   *  previous entry for the same directory. */
  async function attach(): Promise<void> {
    await sequenceParcelCall(refsDir, async () => {
      if (cancelled) return;
      const attachStartedAt = performance.now();
      const outgoing = subscription;
      subscription = null;
      state = { kind: "installing" };
      if (outgoing) {
        await outgoing.unsubscribe().catch((e: Error) => {
          log?.error(
            { err: e.message, refsDir },
            "git: remote-refs unsubscribe failed",
          );
        });
      }
      try {
        const sub = await parcelSubscribe(refsDir, onParcelEvents, {
          backend: PARCEL_BACKEND,
        });
        if (cancelled) {
          // Retired while parcel was subscribing. Inline, not re-queued: this
          // IS the directory's queued call, and re-queueing would wait behind
          // itself.
          await sub.unsubscribe().catch((e: Error) => {
            log?.error(
              { err: e.message, refsDir },
              "git: remote-refs late-unsubscribe failed",
            );
          });
          return;
        }
        subscription = sub;
        lastInstallMs = performance.now() - attachStartedAt;
        state = { kind: "watching" };
        log?.info({ refsDir }, "git: remote-refs watcher installed");
        // Reconcile: whatever was written while no watch was live, or inside
        // a subtree parcel was blind to, is in no event.
        if (listeners.size > 0) scheduleFire();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        state = { kind: "failed", message };
        log?.error(
          { err: message, refsDir },
          "git: remote-refs watcher install failed",
        );
      }
    });
  }

  void attach();

  return {
    row: () => ({
      kind: "git: remote-refs",
      refsDir,
      directories: RECURSIVE_DIRECTORIES,
      askers: distinctAskerLabels(
        [...listeners].map((listener) => listener.asker),
      ),
      state,
      rebuilds,
      lastRebuildReason,
      lastInstallMs:
        state.kind !== "failed" && lastInstallMs !== undefined
          ? measured(lastInstallMs)
          : unmeasured(
              state.kind === "failed"
                ? `install failed: ${state.message}`
                : "first install still in progress",
            ),
    }),
    subscribe(onChange, asker) {
      const listener: Subscriber = { onChange, asker };
      listeners.add(listener);
      // A listener that joins a LIVE watch gets its own reconciliation tick:
      // its snapshot was taken before it resolved the common dir, and a ref
      // written in between reached the watch before the listener did. One
      // that joins during an install is covered by that install's tick.
      if (state.kind === "watching") fire(listener);
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size > 0) return;
        clearTimeout(timer);
        clearTimeout(rebuildTimer);
        cancelled = true;
        if (subscription) {
          // Queue the teardown BEFORE `onLast()` drops the registry entry, so
          // the next entry for this directory queues its install behind it.
          const outgoing = subscription;
          subscription = null;
          void sequenceParcelCall(refsDir, () =>
            outgoing.unsubscribe().catch((e: Error) => {
              log?.error(
                { err: e.message, refsDir },
                "git: remote-refs unsubscribe failed",
              );
            }),
          );
        }
        onLast();
        log?.info({ refsDir }, "git: remote-refs watcher retired");
      };
    },
  };
}

/** The loose half: resolve the common git dir off the event loop, then join
 *  (or create) its entry. The unsubscribe is returned synchronously; one that
 *  runs before the resolution settles cancels the join. */
function watchLooseRemoteRefs(
  cwd: string,
  asker: WatchAsker,
  onChange: () => void,
  log?: Logger,
): () => void {
  let cancelled = false;
  let unsubscribe: (() => void) | null = null;
  const settle = (async () => {
    const commonDir = await resolveGitCommonDir(cwd);
    if (cancelled || commonDir === null) return;
    const refsDir = path.join(commonDir, "refs");
    let entry = sharedRemoteRefsWatchers.get(refsDir);
    if (!entry) {
      entry = installSharedRemoteRefsWatcher(
        refsDir,
        () => sharedRemoteRefsWatchers.delete(refsDir),
        log,
      );
      sharedRemoteRefsWatchers.set(refsDir, entry);
    }
    unsubscribe = entry.subscribe(onChange, asker);
  })();
  const tracked = settle.finally(() => pendingResolutions.delete(tracked));
  pendingResolutions.add(tracked);
  return () => {
    cancelled = true;
    unsubscribe?.();
    unsubscribe = null;
  };
}

/** Watch the remote-tracking refs of the repository `cwd` is in — loose and
 *  packed — and call `onChange` when one may have changed. A no-op for a
 *  directory that is not in a repository. N callers on the same common git dir
 *  collapse to one parcel subscription and one `fs.watch`. */
export function watchGitRemoteRefs(
  cwd: string,
  asker: WatchAsker,
  onChange: () => void,
  log?: Logger,
): () => void {
  const stopLoose = watchLooseRemoteRefs(cwd, asker, onChange, log);
  const stopPacked = packedRefsWatcher.watch(cwd, asker, onChange, log);
  return () => {
    stopLoose();
    stopPacked();
  };
}

/** One row per live loose-refs entry in this process. */
export function listRemoteRefsWatcherRows(): RemoteRefsWatcherRow[] {
  return [...sharedRemoteRefsWatchers.values()].map((entry) => entry.row());
}

/** Test-only barrier — resolves once every in-flight `watchGitRemoteRefs`
 *  resolution has joined an entry or been cancelled, for both halves. The
 *  parcel subscribe of a fresh entry is still async after this: wait for its
 *  row to say `watching`. */
export async function _settledRemoteRefsWatchers(): Promise<void> {
  while (pendingResolutions.size > 0) {
    await Promise.allSettled([...pendingResolutions]);
  }
  await packedRefsWatcher._whenSettled();
}

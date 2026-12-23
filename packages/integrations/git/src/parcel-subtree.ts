/**
 * The LIFE of a `@parcel/watcher` subscription over one directory subtree:
 * attach, rebuild, retire. {@link createSubtreeSubscription} owns it, and it
 * is the only code in this package that calls parcel.
 *
 * It is one piece because every rule in it exists for a failure that is
 * silent — a subscription that looks installed and delivers nothing
 * (juspay/kolu#2065), or a zombie per subscribe (#1691) — and a rule written
 * twice is a rule one copy will lose:
 *
 *   - the OS backend is named, never left for parcel to pick
 *     ({@link PARCEL_BACKEND});
 *   - a directory's parcel calls never overlap ({@link sequenceParcelCall}):
 *     a replacement's teardown and fresh subscribe are ONE queued call, a
 *     subscription that resolves after its owner retired is unsubscribed
 *     inline in that same call, and a retirement is queued before its owner
 *     leaves any registry, so the next owner's install queues behind it;
 *   - a created directory that already holds an entry rebuilds the
 *     subscription, because parcel is blind inside it
 *     ({@link hasPreexistingEntries});
 *   - every attach ends by telling the owner, which fires its
 *     reconciliation tick: what was written while no watch was live, or
 *     inside a subtree parcel was blind to, is in no event.
 *
 * Two owners. The working tree (`working-tree-watcher.ts`) adds its ignore
 * set and its per-file listeners; the remote-tracking refs
 * (`remote-refs-watcher.ts`) add their path filter. Listeners, and how they
 * are fired, are each owner's.
 */

import fs from "node:fs";
import {
  type AsyncSubscription,
  type BackendType,
  type Event,
  subscribe as parcelSubscribe,
} from "@parcel/watcher";
import { type Measured, measured, unmeasured } from "kolu-io";
import type { Logger } from "kolu-shared";
import { type GitError, type GitResult, ok } from "./errors.ts";
import { WATCHER_DEBOUNCE_MS } from "./git-dir.ts";

/** How many directories a recursive subscription covers, for its diagnostic
 *  row: parcel reports none, and counting would walk the tree again. */
const RECURSIVE_DIRECTORIES: Measured<number> = unmeasured(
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
const PARCEL_BACKEND: NonWatchmanBackend = platformBackend;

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
function sequenceParcelCall(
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
function hasPreexistingEntries(eventPath: string): boolean {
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

/** Where a subscription stands. */
export type SubtreeState =
  | { readonly kind: "installing" }
  | { readonly kind: "watching" }
  | { readonly kind: "failed"; readonly message: string };

/** What a subscription's diagnostic row reports, beside who asked for it. */
export interface SubtreeFacts {
  readonly state: SubtreeState;
  /** Always unmeasured: {@link RECURSIVE_DIRECTORIES}. */
  readonly directories: Measured<number>;
  /** Paths handed to parcel as ignored, from the latest successful listing. */
  readonly ignoredPaths: Measured<number>;
  readonly rebuilds: number;
  /** `null` means the subscription has never rebuilt — a fact, not an
   *  unknown. */
  readonly lastRebuildReason: string | null;
  /** The last completed attach: parcel's unsubscribe plus subscribe. */
  readonly lastInstallMs: Measured<number>;
}

export interface SubtreeSubscriptionOptions {
  /** The directory handed to parcel, and the key its calls are serialized on. */
  readonly dir: string;
  /** The log label every line carries, e.g. `git: working-tree`. */
  readonly label: string;
  /** The fields every log line carries, e.g. `{ repoRoot }`. */
  readonly fields: Record<string, unknown>;
  readonly log?: Logger;
  /** The absolute paths parcel must not walk, derived afresh as EACH attach
   *  starts — called synchronously, so an owner that keeps the promise always
   *  holds the newest attach's. A failed derivation makes that attach no
   *  parcel call: a live subscription stays as it is, and without one the
   *  directory stays unwatched until an attach's derivation succeeds. Omitted:
   *  nothing is ignored. */
  readonly ignore?: () => Promise<GitResult<string[]>>;
  /** Narrow the subtree: an event whose path this refuses is dropped before
   *  anything looks at it. Omitted: every event is kept. */
  readonly within?: (eventPath: string) => boolean;
  /** The kept events of one parcel batch, never empty, never after the
   *  subscription retired. */
  readonly onEvents: (events: readonly Event[]) => void;
  /** An attach just went live — the first, or a rebuild's. The owner fires
   *  its reconciliation tick. */
  readonly onAttached: () => void;
}

export interface SubtreeSubscription {
  /** The first attach. Separate from creation, so an owner that must ask
   *  something first (does the root have a working tree?) holds a
   *  subscription it can {@link SubtreeSubscription.fail} or retire
   *  meanwhile. */
  start(): void;
  /** Replace the subscription after the debounce window: parcel's recursive
   *  walk covers a subtree it was blind to, and `ignore` is derived again.
   *  Trailing-edge, so `mkdir -p a/b/c` is ONE rebuild. */
  scheduleRebuild(reason: string): void;
  /** Record a failure outside parcel — git could not answer something an
   *  install needs — with the one install-failed line. A live subscription
   *  stays as it is (and the row says it is watching); without one, the state
   *  is `failed`. */
  fail(error: GitError): void;
  /** Tear down, for good. Call it BEFORE dropping the owner from its
   *  registry: the teardown is queued on the directory's chain right here, so
   *  the next owner's install finds it there to queue behind (#2065). */
  retire(): void;
  retired(): boolean;
  state(): SubtreeState;
  facts(): SubtreeFacts;
}

const NOTHING_IGNORED: Promise<GitResult<string[]>> = Promise.resolve(ok([]));

/** One parcel subscription over `dir`'s subtree, from its first attach to its
 *  retirement. See the file header for the rules it keeps. */
export function createSubtreeSubscription(
  options: SubtreeSubscriptionOptions,
): SubtreeSubscription {
  const { dir, label, fields, log, within, onEvents, onAttached } = options;
  let subscription: AsyncSubscription | null = null;
  let retired = false;
  let state: SubtreeState = { kind: "installing" };
  let ignoredCount: number | undefined;
  let rebuilds = 0;
  let lastRebuildReason: string | null = null;
  let lastInstallMs: number | undefined;
  let rebuildTimer: ReturnType<typeof setTimeout> | undefined;

  const installFailed = (message: string): void => {
    if (subscription === null) state = { kind: "failed", message };
    log?.error({ err: message, ...fields }, `${label} watcher install failed`);
  };

  const unsubscribe = (sub: AsyncSubscription, what: string): Promise<void> =>
    sub.unsubscribe().catch((e: Error) => {
      log?.error({ err: e.message, ...fields }, `${label} ${what} failed`);
    });

  /** Parcel's event sink: drops what the owner's filter refuses, notices a
   *  freshly created subtree parcel is blind inside, and hands the rest on. */
  const onParcelEvents: Parameters<typeof parcelSubscribe>[1] = (
    err,
    events,
  ) => {
    if (retired) return;
    if (err) {
      log?.error(
        { err: err.message, ...fields },
        `${label} watcher callback error`,
      );
      return;
    }
    const kept = within ? events.filter((e) => within(e.path)) : events;
    if (kept.length === 0) return;
    if (kept.some((e) => e.type === "create" && hasPreexistingEntries(e.path)))
      scheduleRebuild("new subtree parcel cannot see");
    onEvents(kept);
  };

  /** (Re)install parcel's subscription, replacing whatever is attached. The
   *  teardown and the fresh subscribe run as ONE queued call on the
   *  directory's chain, so they can overlap neither each other nor the
   *  retirement of a previous owner of the same directory.
   *
   *  Filesystem mutations between this call and parcel's resolve are invisible
   *  to parcel — the owner's consumer already took its snapshot before this
   *  ran, so a change landing in that window leaves it with a stale view that
   *  no future event would correct on its own. `onAttached` at the end is what
   *  closes that window: the owner fires its listeners, and they re-read. */
  async function attach(
    ignoreSet: Promise<GitResult<string[]>>,
  ): Promise<void> {
    const derived = await ignoreSet;
    if (retired) return;
    if (!derived.ok) {
      fail(derived.error);
      return;
    }
    const ignore = derived.value;
    ignoredCount = ignore.length;
    await sequenceParcelCall(dir, async () => {
      if (retired) return;
      const attachStartedAt = performance.now();
      // Retire the outgoing subscription first, in this same queued call —
      // parcel's per-key bookkeeping only stays coherent when its calls don't
      // overlap, and a rebuild is exactly the overlap that would otherwise
      // leave the replacement holding no watches at all.
      const outgoing = subscription;
      subscription = null;
      state = { kind: "installing" };
      if (outgoing) await unsubscribe(outgoing, "unsubscribe");
      try {
        const sub = await parcelSubscribe(dir, onParcelEvents, {
          ignore,
          backend: PARCEL_BACKEND,
        });
        if (retired) {
          // Retired while parcel was subscribing. Unsubscribe INLINE rather
          // than re-queueing: we are already this directory's queued call, so
          // awaiting here keeps the teardown ordered, while re-queueing would
          // deadlock behind ourselves. Its own catch keeps a failed teardown
          // reported as one, not miscast as an install failure below.
          await unsubscribe(sub, "late-unsubscribe");
          return;
        }
        subscription = sub;
        lastInstallMs = performance.now() - attachStartedAt;
        state = { kind: "watching" };
        log?.info(fields, `${label} watcher installed`);
        onAttached();
      } catch (e) {
        installFailed(e instanceof Error ? e.message : String(e));
      }
    });
  }

  function start(): void {
    void attach(options.ignore?.() ?? NOTHING_IGNORED);
  }

  function scheduleRebuild(reason: string): void {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      rebuildTimer = undefined;
      if (retired) return;
      log?.info({ ...fields, reason }, `${label} watcher rebuilding`);
      rebuilds++;
      lastRebuildReason = reason;
      start();
    }, WATCHER_DEBOUNCE_MS);
  }

  function fail(error: GitError): void {
    installFailed("message" in error ? error.message : error.code);
  }

  /** Why there is no install time or ignore count to report, by state. */
  const notMeasuredBecause = (): string =>
    state.kind === "failed"
      ? `install failed: ${state.message}`
      : "first install still in progress";

  return {
    start,
    scheduleRebuild,
    fail,
    retire() {
      clearTimeout(rebuildTimer);
      retired = true;
      if (subscription) {
        const outgoing = subscription;
        subscription = null;
        void sequenceParcelCall(dir, () =>
          unsubscribe(outgoing, "unsubscribe"),
        );
      }
      log?.info(fields, `${label} watcher retired`);
    },
    retired: () => retired,
    state: () => state,
    facts: () => ({
      state,
      directories: RECURSIVE_DIRECTORIES,
      ignoredPaths:
        ignoredCount === undefined
          ? unmeasured(notMeasuredBecause())
          : measured(ignoredCount),
      rebuilds,
      lastRebuildReason,
      lastInstallMs:
        state.kind !== "failed" && lastInstallMs !== undefined
          ? measured(lastInstallMs)
          : unmeasured(notMeasuredBecause()),
    }),
  };
}

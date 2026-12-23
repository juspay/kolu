/**
 * Refcounted shared working-tree watcher.
 *
 * Catches axis 4 — editor saves, file create/delete/rename inside the repo.
 * Sibling to the three git-dir watchers (HEAD/reflog/index); together they
 * cover every filesystem-observable cause of "the Code view's data has
 * changed."
 *
 * Backed by `@parcel/watcher`. We chose it over chokidar specifically
 * because:
 *   - macOS uses native recursive FSEvents (one stream per repo, not one
 *     per directory).
 *   - Windows uses native recursive ReadDirectoryChangesW.
 *   - Auto-detects the watchman daemon if installed → zero per-process
 *     inotify watches on Linux for users who opt in.
 *   - VS Code switched here in 1.62 for the same reasons.
 *
 * On Linux without watchman both libraries pay one inotify slot per
 * directory — that's a kernel constraint, not a library choice. With git's
 * ignored paths (`node_modules`, gitignored build outputs) pruned, a typical
 * repo uses ~500–2000 slots out of the kernel's default budget.
 *
 * Container/WSL2 caveat: parcel-watcher silently falls back to ~1s polling
 * when neither inotify nor FSEvents nor watchman is available (e.g.
 * dev-containers on bind-mounted filesystems). Latency degrades but
 * correctness is preserved.
 *
 * The ignore set is derived from git, not a hardcoded list: `listIgnored`
 * runs the exact complement of the browse tree's `git ls-files --cached
 * --others --exclude-standard`, so *anything the Code-tab tree shows is
 * watched* and anything git ignores is skipped. That single source of truth is
 * what lets Atlas's **committed** `docs/atlas/dist/*.html` live-reload while a
 * normal repo's **gitignored** `dist/` stays unwatched — the two used to
 * disagree (tree gitignore-aware, watcher hardcoded), which silently broke
 * live-reload for committed build outputs. `.git` is added explicitly (git
 * never lists its own dir; the git-dir watchers cover it). When git cannot
 * list the ignored paths, no parcel subscription is made and the failure is
 * logged: a guessed set would walk whatever git could not describe. A later
 * successful listing (an ignore-rule trigger, below) rebuilds the watch.
 *
 * A root with no working tree gets no watch at all. Before installing
 * anything the entry asks git once (`rev-parse --is-inside-work-tree`). A bare
 * repo's folder answers `false`: nothing there is git's to list, and watching
 * it would walk every linked worktree kept beside it, so the entry installs no
 * parcel subscription and no ignore-rules watch. The HEAD/reflog/index
 * watchers still follow the repo itself. When git cannot answer, the entry
 * installs nothing and logs the failure. The answer is read once per entry;
 * the next install after the last listener leaves reads it again.
 *
 * The set follows git's ignore RULES as they change. Git reads them from three
 * places, and each is a trigger:
 *   - a `.gitignore` at any depth — a parcel event on a file of that name;
 *   - `info/exclude` in the COMMON git dir, which every worktree of the repo
 *     shares;
 *   - the global ignore file (`core.excludesFile`, else git's XDG default).
 * The last two live outside the working tree; `watchGitIgnoreRules` watches
 * them. Any trigger re-derives the set, and only a DIFFERENT set rebuilds the
 * parcel subscription — whose reconciliation tick re-pulses every listener, so
 * the Code tab's tracked and ignored listings re-read together. Without this,
 * an `info/exclude` edit changed what git lists with no pulse at all: the two
 * listings described two different moments, a directory un-ignored in between
 * was in neither, and it stayed pruned from the watch. An unchanged set costs
 * one `git ls-files` and no pulse: git lists the same files, so there is
 * nothing to re-read.
 *
 * One DELIBERATE exception to "shown ⇒ watched": the Code tab's "show ignored
 * files" toggle overlays gitignored entries onto the tree WITHOUT widening
 * this watch — recursively watching `node_modules` is exactly the inotify
 * storm the ignore set exists to prevent. Ignored rows therefore don't
 * live-update; the overlay refreshes when any watched change pulses or when
 * the toggle re-queries.
 *
 * TWO parcel hazards end in the same silent symptom — a subscription that
 * looks installed and delivers nothing (juspay/kolu#2065):
 *   - its per-`(dir, ignore)` bookkeeping is only coherent when its calls don't
 *     overlap, so every call for a repo is serialized;
 *   - it watches a newly created directory but never SCANS it, so anything
 *     already inside is invisible forever, and the subscription is rebuilt to
 *     re-cover it.
 * Neither is handled here: `createSubtreeSubscription` in `parcel-subtree.ts`
 * owns the subscription's whole life — attach, rebuild, retire — for this
 * watcher and for the remote-tracking refs watcher. This file adds what is the
 * working tree's own: the probe for a working tree, the ignore set, and the
 * per-file listeners.
 *
 * Subscribers can pass a `filePath` to receive only events for that exact file
 * (the `BrowseFileView` case — one selected file, not the whole tree) or omit
 * it to receive every event (the `subscribeRepoChange` case). The filter
 * happens at the listener layer, so a single shared watcher per repo serves
 * both consumers — no separate single-file watcher.
 */

import path from "node:path";
import {
  distinctAskerLabels,
  type Measured,
  unmeasured,
  type WatchAsker,
} from "kolu-io";
import type { Logger } from "kolu-shared";
import { listIgnored } from "./browse.ts";
import { type GitResult, ok } from "./errors.ts";
import { isInsideWorkTree, WATCHER_DEBOUNCE_MS } from "./git-dir.ts";
import { watchGitIgnoreRules } from "./ignore-rules-watcher.ts";
import {
  createSubtreeSubscription,
  type SubtreeFacts,
  type SubtreeState,
} from "./parcel-subtree.ts";

/** `.git` is always ignored: git never lists its own dir, and the git-dir
 *  watchers (HEAD/reflog/index) cover the parts we care about — watching it
 *  here would just fire on every git operation. */
const ALWAYS_IGNORE_RELS = [".git"];

/** Absolute paths parcel must not emit events for, or git's failure to list
 *  the repo's ignored paths. parcel treats a non-glob path entry as "ignore
 *  this file/dir and all its children", so absolute directory paths prune
 *  whole subtrees.
 *
 *  Exported under this file's `_` test-visibility convention (see
 *  {@link _sharedWorkingTreeWatcherCount}) so the parcel-ignore SHAPE is pinned
 *  where it is actually observable, rather than at a listing variant no
 *  consumer can tell apart. */
export async function _computeIgnore(
  repoRoot: string,
  log?: Logger,
): Promise<GitResult<string[]>> {
  const ignored = await listIgnored(repoRoot, log);
  return ignored.ok ? ok(ignorePaths(repoRoot, ignored.value)) : ignored;
}

/** Absolute ignore paths for git's ignored entries `rels`, plus `.git`.
 *  `path.resolve` normalizes git's trailing directory slash away, so the
 *  collapsed `node_modules/` entry and a bare `node_modules` prune
 *  identically. That erasure is why the watcher needs no slash-stripped
 *  listing of its own — it reads the same `listIgnored` the Code tab does. */
function ignorePaths(repoRoot: string, rels: readonly string[]): string[] {
  return [...ALWAYS_IGNORE_RELS, ...rels].map((rel) =>
    path.resolve(repoRoot, rel),
  );
}

interface Listener {
  /** Absolute path to match against incoming events, or `null` to receive
   *  every event (no filter). */
  matchAbs: string | null;
  onChange: () => void;
  asker: WatchAsker;
}

/** Where an entry stands. `no-working-tree` is a root git says has none (a
 *  bare repo's folder): nothing is installed for it, by design. */
export type WorkingTreeWatcherState =
  | SubtreeState
  | { readonly kind: "no-working-tree" };

/** One live working-tree entry, as a diagnostic row: who asked, and the
 *  subscription's facts — or, for a root with no working tree, that there is
 *  no subscription to have any. */
export interface WorkingTreeWatcherRow extends Omit<SubtreeFacts, "state"> {
  /** The watcher's label, the way the dir+filename watchers carry theirs. */
  readonly kind: "git: working-tree";
  readonly repoRoot: string;
  readonly askers: readonly string[];
  readonly state: WorkingTreeWatcherState;
}

interface SharedWorkingTreeWatcher {
  subscribe(
    matchAbs: string | null,
    onChange: () => void,
    asker: WatchAsker,
  ): () => void;
  row(): WorkingTreeWatcherRow;
}

const sharedWorkingTreeWatchers = new Map<string, SharedWorkingTreeWatcher>();

function installSharedWorkingTreeWatcher(
  repoRoot: string,
  onLast: () => void,
  log?: Logger,
): SharedWorkingTreeWatcher {
  const listeners = new Set<Listener>();
  const pending = new Set<Listener>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The ignore list the latest attach derived (or is deriving), recorded
   *  whether or not its parcel subscribe lands, or that attach's listing
   *  failure. Set synchronously as each attach starts, so awaiting it after a
   *  fresh listing compares against the newest attach, never one an in-flight
   *  attach is about to replace. */
  let derivedIgnore: Promise<GitResult<string[]>>;
  /** Stops the ignore-rules watch; installed only once git confirms a
   *  working tree, so a root without one never has it. */
  let stopIgnoreRules: (() => void) | undefined;
  /** Git said this root has no working tree: nothing is installed, and the
   *  row says so in place of the subscription's own state. */
  let noWorkingTree = false;
  /** Every current listener's asker, live — handed to the ignore-rules watch
   *  so its rows name whoever asked for this entry. */
  const askers = (): readonly string[] =>
    distinctAskerLabels([...listeners].map((listener) => listener.asker));

  /** Fire all current listeners after a debounce. Both real events and the
   *  post-install reconciliation share this dispatch path. */
  const scheduleFire = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const fired = [...pending];
      pending.clear();
      for (const listener of fired) {
        try {
          listener.onChange();
        } catch (e) {
          log?.error(
            { err: e instanceof Error ? e.message : String(e), repoRoot },
            "git: working-tree listener threw",
          );
        }
      }
    }, WATCHER_DEBOUNCE_MS);
  };

  /** Re-derive the ignore set after git's ignore rules may have changed, and
   *  rebuild only if it differs from the set the latest attach derived. An
   *  attach that derived its set BEFORE the change differs, so the rebuild's
   *  attach derives it after. Unchanged set, no rebuild: the dir watchers'
   *  attach ticks and the duplicate lines agents append to a shared
   *  `info/exclude` cost one `git ls-files`, never a parcel resubscribe — and
   *  that holds for a watcher whose install failed, too. A listing that
   *  succeeds after the latest attach's listing failed counts as changed: that
   *  attach made no subscription, and this rebuild is what makes one. A failed
   *  enumeration (the worktree was removed, say) is no evidence of a rule
   *  change: `listIgnored` has logged it, and the live watch is left alone.
   *  Two refreshes may overlap harmlessly: each only compares, and a rebuild
   *  re-derives the set itself. */
  async function refreshIgnore(): Promise<void> {
    const ignored = await listIgnored(repoRoot, log);
    if (!ignored.ok) return;
    const ignore = ignorePaths(repoRoot, ignored.value);
    const derived = await derivedIgnore;
    // `git ls-files` output order is stable, so an unchanged rule set
    // yields an element-wise identical list.
    const unchanged =
      derived.ok &&
      ignore.length === derived.value.length &&
      ignore.every((p, i) => p === derived.value[i]);
    if (!unchanged) subtree.scheduleRebuild("ignore rules changed");
  }

  /** Debounced entry to `refreshIgnore`, so a burst of rule edits — a
   *  checkout touching many `.gitignore` files, an editor's write-then-rename —
   *  is one recompute. */
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleIgnoreRefresh = (): void => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (subtree.retired()) return;
      void refreshIgnore();
    }, WATCHER_DEBOUNCE_MS);
  };

  /** The subscription's life is `parcel-subtree.ts`'s. What this hands it is
   *  the working tree's own:
   *
   *  - `ignore` re-derives the set as EACH attach starts — the first, and
   *    every rebuild — and publishes it as `derivedIgnore` before the attach
   *    awaits it. A set git could not list makes no parcel call: a live
   *    subscription stays as it is, and without one the repo stays unwatched
   *    until a listing succeeds;
   *  - `onEvents` buckets a batch to the listeners it matches;
   *  - `onAttached` is the reconciliation tick. It adds every current
   *    listener to `pending` (the filter doesn't matter here; reconciliation
   *    is a "re-derive your state" signal, not a path-specific event) and
   *    schedules one debounced fire. After a rebuild this is also what
   *    surfaces whatever the blind subtree was hiding, without waiting for its
   *    next edit. */
  const subtree = createSubtreeSubscription({
    dir: repoRoot,
    label: "git: working-tree",
    fields: { repoRoot },
    log,
    ignore: () => {
      derivedIgnore = _computeIgnore(repoRoot, log);
      return derivedIgnore;
    },
    onEvents,
    onAttached: () => {
      if (listeners.size === 0) return;
      for (const listener of listeners) pending.add(listener);
      scheduleFire();
    },
  });

  /** Buckets events to the listeners they match. A single batch can hit
   *  several listeners (different filePaths) or none (all-ignored paths
   *  slipped through somehow). */
  function onEvents(events: readonly { readonly path: string }[]): void {
    let sawIgnoreRuleEdit = false;
    for (const event of events) {
      // Normalize to NFC before comparing: macOS FSEvents reports
      // filenames in the filesystem's native form (often NFD —
      // `e` + combining acute), while `matchAbs` is derived from a
      // git/client path that's usually NFC (`é`). A raw `===` would
      // silently miss every event for a unicode-named file, breaking
      // the single-file watcher's live-reload. `matchAbs` is already
      // NFC-normalized at creation, so only the event path needs it here.
      const eventPath = event.path.normalize("NFC");
      if (path.basename(eventPath) === ".gitignore") sawIgnoreRuleEdit = true;
      for (const listener of listeners) {
        if (listener.matchAbs === null || listener.matchAbs === eventPath) {
          pending.add(listener);
        }
      }
    }

    if (sawIgnoreRuleEdit) scheduleIgnoreRefresh();
    if (pending.size === 0) return;

    // Trailing-edge debounce — a burst of events fires the listeners
    // exactly once, after the burst settles. Reset on every new batch.
    scheduleFire();
  }

  /** Ask git whether `repoRoot` has a working tree before installing
   *  anything. Runs once per entry: rebuilds and ignore refreshes reuse the
   *  answer. */
  async function install(): Promise<void> {
    const probe = await isInsideWorkTree(repoRoot);
    if (subtree.retired()) return;
    if (!probe.ok) {
      subtree.fail(probe.error);
      return;
    }
    if (!probe.value) {
      noWorkingTree = true;
      log?.info(
        { repoRoot },
        "git: working-tree watcher not installed, no working tree",
      );
      return;
    }
    subtree.start();
    stopIgnoreRules = watchGitIgnoreRules(
      repoRoot,
      askers,
      scheduleIgnoreRefresh,
      log,
    );
  }

  void install();

  /** The subscription's facts, or — for a root with no working tree, where
   *  there is no subscription to have any — why there are none. */
  const row = (): WorkingTreeWatcherRow => {
    const facts = {
      kind: "git: working-tree",
      repoRoot,
      askers: askers(),
      ...subtree.facts(),
    } as const;
    if (!noWorkingTree) return facts;
    const nothing: Measured<number> = unmeasured(
      "no working tree, so nothing is installed",
    );
    return {
      ...facts,
      state: { kind: "no-working-tree" },
      ignoredPaths: nothing,
      lastInstallMs: nothing,
    };
  };

  return {
    row,
    subscribe(matchAbs, onChange, asker) {
      const listener: Listener = { matchAbs, onChange, asker };
      listeners.add(listener);
      return () => {
        if (!listeners.delete(listener)) return;
        pending.delete(listener);
        if (listeners.size === 0) {
          clearTimeout(timer);
          clearTimeout(refreshTimer);
          stopIgnoreRules?.();
          // BEFORE `onLast()` drops the registry entry: the very next
          // `watchWorkingTree` for this repo builds a fresh entry, and its
          // install must find this teardown already on the chain to queue
          // behind (juspay/kolu#2065).
          subtree.retire();
          onLast();
        }
      };
    },
  };
}

export interface WatchWorkingTreeOptions {
  /** Restrict events to a specific file (repo-relative path). When omitted,
   *  the listener fires for every event in the working tree. */
  filePath?: string;
}

/**
 * Subscribe to working-tree changes for `repoRoot`. Returns a cleanup
 * function. N callers on the same `repoRoot` collapse to one shared
 * `@parcel/watcher` subscription; each listener installs its own optional
 * filePath filter without installing a separate OS handle.
 *
 * The watch is always rooted at `repoRoot`; the optional `filePath` only
 * narrows which events a listener receives (it's resolved to an absolute path
 * and compared against parcel's event paths), so it can't steer the watch root
 * or escape the repo.
 */
export function watchWorkingTree(
  repoRoot: string,
  asker: WatchAsker,
  onChange: () => void,
  log?: Logger,
  options?: WatchWorkingTreeOptions,
): () => void {
  const matchAbs =
    options?.filePath === undefined
      ? null
      : // NFC so it compares equal to NFC-normalized FSEvents paths (see the
        // event callback) regardless of the input path's composition form.
        path.resolve(repoRoot, options.filePath).normalize("NFC");
  let entry = sharedWorkingTreeWatchers.get(repoRoot);
  if (!entry) {
    entry = installSharedWorkingTreeWatcher(
      repoRoot,
      () => sharedWorkingTreeWatchers.delete(repoRoot),
      log,
    );
    sharedWorkingTreeWatchers.set(repoRoot, entry);
  }
  return entry.subscribe(matchAbs, onChange, asker);
}

/** Test-only inspector — number of distinct repoRoots with active shared
 *  working-tree watchers. Mirrors `_sharedHeadWatcherCount`. */
export function _sharedWorkingTreeWatcherCount(): number {
  return sharedWorkingTreeWatchers.size;
}

/** One row per live working-tree entry in this process. */
export function listWorkingTreeWatcherRows(): WorkingTreeWatcherRow[] {
  return [...sharedWorkingTreeWatchers.values()].map((entry) => entry.row());
}

/** The generic PR watcher — forge-agnostic poll/dedup/pending/emit-guard
 *  machinery, one instance per terminal for its whole life.
 *
 *  Mirrors `kolu-git`'s `subscribeGitInfo` shape: the caller wires the
 *  watcher to its own git source (channel subscription, signal, whatever)
 *  via `setGit`, and receives resolved `PrResult` values through `onChange`.
 *
 *  Owns: git-context dedup, result dedup (via `prResultEqual`), pending
 *  emission on a context change (so stale PR info doesn't linger while a
 *  resolve is in flight), and a 30s polling loop that re-resolves on the
 *  last-seen context (PRs can be created/updated externally).
 *
 *  Does not own: the git source, metadata publishing, terminal lifecycle,
 *  or *which* forge answers — the single `adapter` is injected, so the
 *  watcher is forge-agnostic without ever naming a forge, mirroring how
 *  `startAgentSensor` takes one `AgentAdapter`. */

import type { Logger } from "@kolu/log";
import type {
  ForgeAdapter,
  PrAsk,
  PrGitContext,
  PrResolveCause,
} from "./adapter.ts";
import {
  type PrResult,
  type PrUnavailableSourceBase,
  prResultEqual,
} from "./schemas.ts";

const POLL_INTERVAL_MS = 30_000;

/** Watcher handle returned by `subscribePr`. */
export interface PrWatcher {
  /** Feed the latest git state. Context dedup happens internally; a real
   *  change triggers a synchronous `{ kind: "pending" }` emit followed by
   *  an async resolve that emits the result. Pass `null` when the
   *  terminal leaves a repo. */
  setGit: (git: PrGitContext | null) => void;
  /** ASK AGAIN, NOW — a re-resolve on the context already fed, for a caller
   *  that has learned the answer may have moved (the repository changed under
   *  it) and does not want to wait out the poll. It emits only if the answer
   *  is DIFFERENT, like every other resolve here. Concurrent calls for the
   *  same context share a resolve. A no-op before any context is fed. */
  refresh: () => void;
  /** Cancel the poll timer and stop accepting updates. */
  stop: () => void;
}

function gitContextEqual(
  a: PrGitContext | null,
  b: PrGitContext | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  // `remoteUrl` is part of the resolve context: an upstream dispatcher routes
  // to a forge by the remote's host, so a remote-only change (`git remote
  // set-url`) must re-resolve and re-dispatch. Omitting it here would leave a
  // stale forge selection stuck until a branch/repo switch.
  return (
    a.repoRoot === b.repoRoot &&
    askEqual(a.ask, b.ask) &&
    a.remoteUrl === b.remoteUrl
  );
}

/** WHICH PULL REQUEST is asked about is the context's own axis: a work that
 *  takes a pull request up stops asking about its branch and asks about that
 *  one by number, and that must re-resolve. */
function askEqual(a: PrAsk, b: PrAsk): boolean {
  switch (a.kind) {
    case "checked-out":
      return b.kind === "checked-out" && a.branch === b.branch;
    case "number":
      return b.kind === "number" && a.number === b.number;
    default:
      return a satisfies never;
  }
}

/** Share concurrent lookups between watchers using the same adapter. A
 *  completed (or rejected) lookup is removed so later polls can retry. */
const inFlightByAdapter = new WeakMap<object, Map<string, Promise<PrResult>>>();

function resolveShared<S extends PrUnavailableSourceBase>(
  adapter: ForgeAdapter<S>,
  git: PrGitContext,
  cause: PrResolveCause,
  log?: Logger,
): Promise<PrResult<S>> {
  let lookups = inFlightByAdapter.get(adapter);
  if (!lookups) {
    lookups = new Map();
    inFlightByAdapter.set(adapter, lookups);
  }
  const key = JSON.stringify([
    git.repoRoot,
    git.remoteUrl,
    git.ask.kind,
    git.ask.kind === "checked-out" ? git.ask.branch : git.ask.number,
  ]);
  const existing = lookups.get(key);
  // The map is partitioned by adapter, whose source type S is fixed.
  if (existing) return existing as Promise<PrResult<S>>;

  const pending = Promise.resolve()
    .then(() => adapter.resolve(git, cause, log))
    .finally(() => {
      lookups.delete(key);
    });
  lookups.set(key, pending);
  return pending;
}

/** Subscribe to PR changes for a terminal. `adapter` is the single
 *  injected forge adapter that resolves every PR for this watcher — the
 *  watcher is forge-agnostic because the adapter is injected, mirroring
 *  how `startAgentSensor` takes one `AgentAdapter`. */
export function subscribePr<S extends PrUnavailableSourceBase>(
  adapter: ForgeAdapter<S>,
  onChange: (pr: PrResult<S>) => void,
  log?: Logger,
): PrWatcher {
  let lastGit: PrGitContext | null = null;
  let lastPr: PrResult<S> = { kind: "pending" };
  let stopped = false;

  function emit(pr: PrResult<S>): void {
    if (stopped || prResultEqual(pr, lastPr)) return;
    lastPr = pr;
    // `onChange` is the caller's callback (a metadata write that can throw).
    // Guard it here — the single funnel every emission path passes through —
    // so a throwing consumer degrades this terminal's PR metadata instead of
    // escaping: synchronously out of `setGit` into the git channel's consume
    // loop, or as an unhandled rejection out of the floated `fetchAndEmit`.
    try {
      onChange(pr);
    } catch (err) {
      log?.error({ err }, "pr watcher: emit failed");
    }
  }

  async function fetchAndEmit(
    git: PrGitContext,
    cause: PrResolveCause,
  ): Promise<void> {
    try {
      const pr = await resolveShared(adapter, git, cause, log);
      // Drop a result whose git context is no longer current. A resolve is
      // async, so a branch/repo switch (or leaving the repo via
      // `setGit(null)`) can land `lastGit` on a different context — or null —
      // while this one is in flight. Emitting here would overwrite the fresh
      // context's PR with a stale one; worse, after `setGit(null)` the poll
      // stops, so a late stale emit would never be corrected and would
      // persist. Re-check against `lastGit` immediately before publishing.
      if (!gitContextEqual(git, lastGit)) return;
      emit(pr);
    } catch (err) {
      // The adapter contract says resolve() classifies failures into
      // PrResult and never throws. Guard anyway so a misbehaving adapter
      // degrades this terminal's PR metadata instead of escaping the
      // floated call as an unhandled rejection; the next poll retries.
      log?.error({ err }, "pr watcher: resolve threw");
    }
  }

  function setGit(git: PrGitContext | null): void {
    if (gitContextEqual(git, lastGit)) return;
    log?.debug(
      { from: lastGit?.ask ?? null, to: git?.ask ?? null },
      "git context changed, re-resolving",
    );
    lastGit = git;
    // Emit pending so stale PR info doesn't linger while resolve is in
    // flight. If we already last-emitted pending, dedup inside `emit`
    // makes this a no-op.
    emit({ kind: "pending" });
    if (git) void fetchAndEmit(git, "context");
  }

  const pollTimer = setInterval(() => {
    if (lastGit) {
      log?.debug({ ask: lastGit.ask }, "poll tick");
      void fetchAndEmit(lastGit, "poll");
    }
  }, POLL_INTERVAL_MS);

  return {
    setGit,
    refresh: () => {
      if (!stopped && lastGit) void fetchAndEmit(lastGit, "refresh");
    },
    stop: () => {
      stopped = true;
      clearInterval(pollTimer);
      log?.debug({ ask: lastGit?.ask ?? null }, "stopped");
    },
  };
}

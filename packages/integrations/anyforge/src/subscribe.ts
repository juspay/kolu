/** The generic PR watcher — forge-agnostic lookup/dedup/pending/emit-guard
 *  machinery, shared by every asker of one question.
 *
 *  Mirrors `kolu-git`'s `subscribeGitInfo` shape: the caller wires a watcher
 *  to its own git source (channel subscription, signal, whatever) via
 *  `setGit`, and receives resolved `PrResult` values through `onChange`.
 *
 *  WHEN TO ASK THE FORGE has one owner: a LINE per question (folder, remote,
 *  ask), held by the `PrLookups` object the host creates once per adapter.
 *  Every watcher on the same question joins the same line, so ten terminals on
 *  one branch cost one lookup, not ten. A line runs one lookup at a time, holds
 *  a late ask to at most one more lookup no sooner than `REFRESH_FLOOR_MS`
 *  after the last, and rechecks `POLL_INTERVAL_MS` after the last finished
 *  (PRs are created and updated outside kolu). Rechecks of lines that come
 *  due together are spread across one interval rather than run at once.
 *
 *  A watcher owns: git-context dedup (by the line key), result dedup (via
 *  `prResultEqual`), pending emission on a context change (so stale PR info
 *  doesn't linger while a lookup is in flight), and the guard around its own
 *  `onChange`.
 *
 *  Does not own: the git source, metadata publishing, terminal lifecycle,
 *  or *which* forge answers — the single `adapter` is injected, so the
 *  lookups are forge-agnostic without ever naming a forge, mirroring how
 *  `startAgentSensor` takes one `AgentAdapter`. */

import type { Logger } from "@kolu/log";
import type { ForgeAdapter, PrGitContext, PrResolveCause } from "./adapter.ts";
import {
  type PrResult,
  prResultEqual,
  type PrUnavailableSourceBase,
} from "./schemas.ts";

/** How long after a lookup finishes its line is due for a recheck. */
const POLL_INTERVAL_MS = 30_000;
/** The least time between one lookup finishing and the next starting on the
 *  same line. A burst of refreshes costs at most two lookups on a quiet line
 *  (one at once, one after it), and one on a line that has just asked. */
const REFRESH_FLOOR_MS = 5_000;

/** Watcher handle returned by `PrLookups.subscribe`. */
export interface PrWatcher {
  /** Feed the latest git state. Context dedup happens internally; a real
   *  change joins the line for that question and emits its answer at once if
   *  it has one, or a synchronous `{ kind: "pending" }` and the answer when it
   *  lands. Pass `null` when the terminal leaves a repo. */
  setGit: (git: PrGitContext | null) => void;
  /** ASK AGAIN — a re-resolve on the context already fed, for a caller that
   *  has learned the answer may have moved and does not want to wait out the
   *  recheck. It emits only if the answer is DIFFERENT, like every other
   *  resolve here. The line runs it at once, or once after the lookup already
   *  running, and never sooner than `REFRESH_FLOOR_MS` after the last one
   *  finished. A no-op before any context is fed. */
  refresh: () => void;
  /** Leave the line and stop accepting updates. */
  stop: () => void;
}

/** The shared lookups for one adapter: every watcher subscribed here that
 *  asks the same question shares one line. Created once by the host. */
export interface PrLookups<S extends PrUnavailableSourceBase> {
  subscribe(onChange: (pr: PrResult<S>) => void, log?: Logger): PrWatcher;
}

/** THE QUESTION a context asks — folder, remote and which pull request, as
 *  text. Two contexts share a line exactly when their keys are equal; the
 *  watcher's "same context" check is this same key. `remoteUrl` is part of it
 *  because a dispatcher routes to a forge by the remote's host, so a
 *  remote-only change (`git remote set-url`) must ask again. */
function lineKey(git: PrGitContext): string {
  let which: string | number;
  switch (git.ask.kind) {
    case "checked-out":
      which = git.ask.branch;
      break;
    case "number":
      which = git.ask.number;
      break;
    default:
      return git.ask satisfies never;
  }
  return JSON.stringify([git.repoRoot, git.remoteUrl, git.ask.kind, which]);
}

/** `log` with `fields` added to every line. `@kolu/log`'s `Logger` has no
 *  `child`, and binding lazily keeps a forwarding logger forwarding. */
function withFields(log: Logger, fields: Record<string, unknown>): Logger {
  const bind =
    (level: keyof Logger) =>
    (obj: Record<string, unknown>, msg: string): void =>
      log[level]({ ...fields, ...obj }, msg);
  return {
    debug: bind("debug"),
    info: bind("info"),
    warn: bind("warn"),
    error: bind("error"),
  };
}

/** One question, asked on behalf of everyone listening to it. */
interface Line<S extends PrUnavailableSourceBase> {
  readonly key: string;
  readonly git: PrGitContext;
  readonly log: Logger | undefined;
  readonly listeners: Set<(pr: PrResult<S>) => void>;
  answer:
    | { readonly kind: "none" }
    | { readonly kind: "some"; readonly pr: PrResult<S> };
  running: boolean;
  /** A refresh arrived while a lookup was running: one more after it. */
  again: boolean;
  /** When the last lookup finished (`-Infinity` before the first). */
  finishedAt: number;
  /** The 30 s wait after a lookup, before the line comes due. */
  recheck: NodeJS.Timeout | undefined;
  /** A refresh held until the floor has passed. */
  held: NodeJS.Timeout | undefined;
  closed: boolean;
}

/** Create the shared lookups for `adapter`. `log` is the logger every lookup
 *  uses (with the line's `repoRoot` and `ask` added) and the one handed to
 *  `adapter.resolve`. */
export function createPrLookups<S extends PrUnavailableSourceBase>(
  adapter: ForgeAdapter<S>,
  log?: Logger,
): PrLookups<S> {
  const lines = new Map<string, Line<S>>();
  /** THE LINES DUE FOR A RECHECK, in the order they came due. Lines opened
   *  together come due together; one pacer lets them start one at a time,
   *  each no sooner than one interval's share of the lines open THEN after
   *  the previous recheck started — so N lines are spread over one interval
   *  instead of landing at one instant. Nothing is reserved ahead of time: a
   *  line leaves this set when any lookup starts on it or it closes. */
  const due = new Set<Line<S>>();
  /** When the previous recheck started. */
  let lastRecheckAt = Number.NEGATIVE_INFINITY;
  let pacer: NodeJS.Timeout | undefined;

  function comeDue(line: Line<S>): void {
    line.recheck = undefined;
    due.add(line);
    if (pacer === undefined) pace();
  }

  /** Start the first due line if its turn has come, and wait for the next
   *  turn otherwise. The gap is worked out now, from the lines open now. */
  function pace(): void {
    pacer = undefined;
    const [first] = due;
    if (!first) return;
    const gap = POLL_INTERVAL_MS / lines.size;
    const wait = lastRecheckAt + gap - Date.now();
    if (wait > 0) {
      pacer = setTimeout(pace, wait);
      return;
    }
    lastRecheckAt = Date.now();
    lookup(first, "poll");
    if (due.size > 0) pacer = setTimeout(pace, gap);
  }

  /** The line waits for nothing any more: no recheck, no held refresh, no
   *  turn in the due set — and no pacer once that set is empty. */
  function stopWaiting(line: Line<S>): void {
    clearTimeout(line.recheck);
    clearTimeout(line.held);
    line.recheck = undefined;
    line.held = undefined;
    due.delete(line);
    if (due.size === 0) {
      clearTimeout(pacer);
      pacer = undefined;
    }
  }

  function lookup(line: Line<S>, cause: PrResolveCause): void {
    stopWaiting(line);
    line.running = true;
    void (async () => {
      let answer: PrResult<S> | null = null;
      try {
        answer = await adapter.resolve(line.git, cause, line.log);
      } catch (err) {
        // The adapter contract says resolve() classifies failures into
        // PrResult and never throws. Guard anyway so a misbehaving adapter
        // keeps the line's last answer instead of escaping as an unhandled
        // rejection; the next recheck asks again.
        line.log?.error({ err }, "pr watcher: resolve threw");
      }
      // A line whose last listener left is closed: its answer reaches nobody.
      if (line.closed) return;
      line.running = false;
      line.finishedAt = Date.now();
      if (answer) {
        line.answer = { kind: "some", pr: answer };
        // Over a copy: a listener may leave (or stop) during delivery, and
        // one that has left must not hear this line's answer.
        for (const listener of [...line.listeners]) {
          if (line.listeners.has(listener)) listener(answer);
        }
        if (line.closed) return;
      }
      line.recheck = setTimeout(() => comeDue(line), POLL_INTERVAL_MS);
      if (line.again) {
        line.again = false;
        refresh(line);
      }
    })();
  }

  function refresh(line: Line<S>): void {
    if (line.running) {
      line.again = true;
      return;
    }
    if (line.held) return;
    const wait = line.finishedAt + REFRESH_FLOOR_MS - Date.now();
    if (wait <= 0) {
      lookup(line, "refresh");
      return;
    }
    line.held = setTimeout(() => lookup(line, "refresh"), wait);
  }

  function join(
    git: PrGitContext,
    key: string,
    listener: (pr: PrResult<S>) => void,
  ): Line<S> {
    const open = lines.get(key);
    if (open) {
      open.listeners.add(listener);
      return open;
    }
    const line: Line<S> = {
      key,
      git,
      log: log && withFields(log, { repoRoot: git.repoRoot, ask: git.ask }),
      listeners: new Set([listener]),
      answer: { kind: "none" },
      running: false,
      again: false,
      finishedAt: Number.NEGATIVE_INFINITY,
      recheck: undefined,
      held: undefined,
      closed: false,
    };
    lines.set(key, line);
    line.log?.debug({}, "pr lookups: line opened");
    lookup(line, "context");
    return line;
  }

  function leave(line: Line<S>, listener: (pr: PrResult<S>) => void): void {
    line.listeners.delete(listener);
    if (line.listeners.size > 0) return;
    line.closed = true;
    stopWaiting(line);
    lines.delete(line.key);
    line.log?.debug({}, "pr lookups: line closed");
  }

  return {
    subscribe(onChange, wlog) {
      let line: Line<S> | null = null;
      let lastPr: PrResult<S> = { kind: "pending" };
      let stopped = false;

      function emit(pr: PrResult<S>): void {
        if (stopped || prResultEqual(pr, lastPr)) return;
        lastPr = pr;
        // `onChange` is the caller's callback (a metadata write that can
        // throw). Guard it here — the single funnel every emission passes
        // through — so a throwing consumer degrades this watcher's PR
        // metadata instead of escaping synchronously out of `setGit` into the
        // git channel's consume loop, or stopping delivery to the line's
        // other listeners.
        try {
          onChange(pr);
        } catch (err) {
          wlog?.error({ err }, "pr watcher: emit failed");
        }
      }

      function moveOff(): void {
        if (line) leave(line, emit);
        line = null;
      }

      return {
        setGit(git) {
          if (stopped) return;
          const key = git && lineKey(git);
          if (key === (line?.key ?? null)) return;
          wlog?.debug(
            { from: line?.git.ask ?? null, to: git?.ask ?? null },
            "git context changed",
          );
          moveOff();
          if (!git || !key) {
            emit({ kind: "pending" });
            return;
          }
          const joined = join(git, key, emit);
          line = joined;
          // A line with an answer hands it over at once; otherwise say
          // pending so stale PR info doesn't linger while the lookup runs.
          emit(
            joined.answer.kind === "some"
              ? joined.answer.pr
              : { kind: "pending" },
          );
        },
        refresh() {
          if (line) refresh(line);
        },
        stop() {
          stopped = true;
          wlog?.debug({ ask: line?.git.ask ?? null }, "stopped");
          moveOff();
        },
      };
    },
  };
}

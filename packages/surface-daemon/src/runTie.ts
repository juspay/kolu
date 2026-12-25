/**
 * **The run tie** — a process started for one run (a test worker, a smoke
 * script, a dev session) ends when that run does.
 *
 * The run names itself, by pid, in {@link DAEMON_BIND_PID_ENV} on the
 * environment of what it starts. A pid is not an identity, though: once the
 * run is gone the kernel hands the number to another process — on Linux even
 * to a THREAD, which `kill(pid, 0)` answers for — and a tie that checks the
 * number alone reads that stranger as its run and never ends. That is the
 * field case this module exists for: test helpers kept alive for weeks because
 * their dead run's pid had become a thread id inside a leftover of the same run.
 *
 * So the tie is a {@link ProcessIdentity} — pid AND start instant — and it is
 * fixed while the run is certainly alive. A run only ever names itself on what
 * it is starting, so the FIRST process to read a bare `<pid>` reads it while
 * the run lives: it resolves the start instant then, and writes
 * `<pid>:<startUnixUs>` back into its own environment ({@link runTieFromEnv}
 * "pins" it). Everything that process starts later — padi from a server, kaval
 * from padi, each respawn — inherits the identity rather than a number, so a
 * forwarder never re-resolves a pid whose run may be gone by then.
 *
 * Absence is production: a process started by no run is not tied (`forever`
 * for the daemons, an ordinary service for the web server).
 */

import {
  identitiesMatch,
  type ProcessIdentity,
  type ReadProcessIdentity,
} from "./pidGate.ts";

/** The env var a run sets, on what it starts, to tie it to the run: its own
 *  pid (`<pid>`), or the pinned identity a reader forwards
 *  (`<pid>:<startUnixUs>`). */
export const DAEMON_BIND_PID_ENV = "KOLU_DAEMON_BIND_PID";

/** The largest value `kill(2)` accepts as a *single-process* pid: POSIX `pid_t`
 *  is a signed 32-bit int, so a real pid never exceeds this. Above it Node throws
 *  `ERR_OUT_OF_RANGE`; a value `<= 0` selects a process GROUP, not one process
 *  (`kill(0,…)` = my group, `kill(-g,…)` = group g) — never an identity we can
 *  watch. */
const MAX_PID = 2 ** 31 - 1;

/** Does `pid` identify a single OS process — a positive integer within `pid_t`
 *  range? A fractional, non-positive, or out-of-range value is not a pid:
 *  probing it would throw or, worse, address a process GROUP. */
export function isSingleProcessPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0 && pid <= MAX_PID;
}

/** The two spellings, canonical decimal only: a real pid and a real start
 *  instant stringify to plain digits, so `1e3`, `0x10`, ` 10 `, `010` or `12.5`
 *  is a corrupted forward, never something to coerce. */
const TIE_SHAPE = /^([1-9][0-9]*)(?::([1-9][0-9]*))?$/;

/** The tie as written, unresolved. `startUnixUs` is absent for the bare
 *  `<pid>` a run writes about itself. Any PRESENT value that is not one of the
 *  two spellings throws — including `""`, which is a broken expansion of
 *  `$SOMEPID`, not absence: treating it as unset is exactly how a run's
 *  processes would quietly become forever processes. */
function readTie(): { pid: number; startUnixUs?: number } | undefined {
  const raw = process.env[DAEMON_BIND_PID_ENV];
  if (raw === undefined) return undefined;
  const m = TIE_SHAPE.exec(raw);
  const pid = Number(m?.[1]);
  const startUnixUs = m?.[2] === undefined ? undefined : Number(m[2]);
  if (
    m === null ||
    !isSingleProcessPid(pid) ||
    (startUnixUs !== undefined && !Number.isSafeInteger(startUnixUs))
  ) {
    throw new Error(
      `${DAEMON_BIND_PID_ENV} must be "<pid>" or "<pid>:<startUnixUs>" in canonical decimal, pid within pid_t range; got ${JSON.stringify(raw)}`,
    );
  }
  return { pid, startUnixUs };
}

/** The pid the tie names, unresolved — for the one reader that cannot resolve
 *  a start instant (the bind-pid watchdog sibling, which watches a number). A
 *  malformed value throws here exactly as in {@link runTieFromEnv}. */
export function runTiePid(): number | undefined {
  return readTie()?.pid;
}

/**
 * The run this process is tied to, or `undefined` when it was started by no
 * run. A bare `<pid>` is resolved to its identity now and PINNED: written back
 * as `<pid>:<startUnixUs>` into this process's environment, so later reads and
 * every child spawned with this environment carry the exact identity. A pinned
 * value is returned as written, never re-resolved.
 *
 * A bare pid that names no live process throws: a run names itself only on
 * what it is starting, so a bare pid whose run is already gone means this
 * process was started for a run that is over — there is nothing to tie to, and
 * running untied is the leak this exists to end.
 */
export function runTieFromEnv(
  readProcessIdentity: ReadProcessIdentity,
): ProcessIdentity | undefined {
  const tie = readTie();
  if (tie === undefined) return undefined;
  if (tie.startUnixUs !== undefined) {
    return { pid: tie.pid, startUnixUs: tie.startUnixUs };
  }
  const run = readProcessIdentity(tie.pid);
  if (run === undefined) {
    throw new Error(
      `${DAEMON_BIND_PID_ENV} names pid ${tie.pid}, which is not running — the run this process was started for is already over`,
    );
  }
  process.env[DAEMON_BIND_PID_ENV] = `${run.pid}:${run.startUnixUs}`;
  return run;
}

/** Is the run still the process the tie names — same pid AND same start
 *  instant? A pid now held by another process (or thread) is a run that is
 *  gone. */
export function runIsLive(
  run: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
): boolean {
  const now = readProcessIdentity(run.pid);
  return now !== undefined && identitiesMatch(run, now);
}

/** How often a tied process asks whether its run is still there — frequent
 *  enough that it ends within a couple of seconds of its run, lazy enough not
 *  to busy-poll. Fixed, not a knob (tests inject a small value via the
 *  `boundToPid` arm's `pollMs`). */
export const PID_WATCH_POLL_MS = 2_000;

/** Watch the run and call `onGone` once, on the first poll that finds it gone.
 *  The one run poll every tied process uses: a daemon's `boundToPid` lifetime
 *  and a web server started for a run alike. The timer is unref'd, so the watch
 *  never keeps a process alive on its own. Returns the stop. */
export function watchRun(
  run: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
  onGone: () => void,
  pollMs: number = PID_WATCH_POLL_MS,
): () => void {
  const timer = setInterval(() => {
    if (runIsLive(run, readProcessIdentity)) return;
    clearInterval(timer);
    onGone();
  }, pollMs);
  timer.unref();
  return () => clearInterval(timer);
}

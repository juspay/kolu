/**
 * The atomic single-instance pid-gate — the daemon side plus the shared file
 * format the supervisor reads from where it lives.
 *
 * A "surface daemon" (kaval today, `odu serve` next) must run at most once per
 * scope. The gate is a small file at a scope-keyed path whose content is the
 * holder's pid and (from this generation) process-start instant. Acquisition is
 * atomic by construction: write that identity to a private temp file, then
 * `link(2)` it onto the gate path — `link` fails with `EEXIST` if the gate
 * already exists, so two racers cannot both believe they acquired it. On
 * `EEXIST` the loser reads the gate and liveness-probes the holder; a *live*
 * holder means "already running" (the caller exits 0), a *dead* one means a
 * crashed predecessor left a stale gate, which is unlinked and retried.
 *
 * ## The pid-first tolerant-reader law
 *
 * **Reader half (every generation):** the first token of a gate file is the
 * pid — extraction matches **legacy `parseInt`** (leading decimal digit run;
 * ignore everything after it). A shape whose leading token is a valid pid is
 * never refused (that refusal is the #2011 brick). Residue after the digit run
 * that is **not** the exact v2 start-time field is ignored for pid purposes
 * (one-field semantics: pid usable, start time unknown).
 *
 * **Writer half (this generation):** writers emit exactly
 * `${pid}\t${startUnixUs}\n`. Future fields must be **appended after a tab** so
 * today's start-time parse stays exact (`pid\tstart…`); the reader still yields
 * the pid for non-tab residues (spaces, hyphens, third fields) via parseInt.
 *
 * **Start time:** only the exact v2 shape (`pid\t` + positive integer start)
 * records `startUnixUs`. Comparison uses a ±2 s tolerance: the start instant is
 * derived from `/proc/stat` btime at read time, and NTP steps / suspend / VM
 * pauses shift it by whole seconds — strict equality would misread a live
 * daemon as pid-reuse.
 *
 * OS process traversal is **injected** via {@link ReadProcessIdentity}; this
 * package never imports osfacts. Composition roots (kaval, padi, kolu-server,
 * drishti) supply the reader.
 */

import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { isPrivateOwnedDir } from "./privateOwnedDir.ts";

/** The outcome of trying to take the gate. `acquired` hands back a `release`
 *  the daemon calls at teardown; `held` reports the live pid already serving so
 *  the caller can exit cleanly (single-instance success, not an error);
 *  `dir-not-private` means the gate's parent directory is not an owner-only dir
 *  we own — the same security boundary `serveOverUnixSocket` enforces on the
 *  socket, applied at the gate so an attacker-controlled dir can't make us
 *  honor (or plant our pid in) a gate it pre-seeded. */
export type GateAcquisition =
  | {
      kind: "acquired";
      release: () => void;
      /** Put this process's record back if the gate FILE was removed while the
       *  daemon still runs (an age-based temp cleaner) — by the same atomic
       *  `link(2)` claim that took it. A PRESENT file is never touched: not
       *  overwritten, not fought over. See {@link GateReassertion}. */
      reassert: () => GateReassertion;
    }
  | { kind: "held"; pid: number }
  | { kind: "dir-not-private"; dir: string };

/** What a re-assert found. `intact` — the gate still names this process;
 *  `restored` — the file was gone and this process's record is linked back;
 *  `not-ours` — a present file that does not name this process (another live
 *  holder, garbage, an unreadable file): left exactly as it is. */
export type GateReassertion =
  | { kind: "intact" }
  | { kind: "restored" }
  | { kind: "not-ours"; recorded: GateIdentityRead };

/** A PID is not an identity: after exit the kernel can reuse it. The process
 * start instant makes gate ownership stable across that reuse. Canonical home
 * of this type — osfacts-client returns the structural twin without naming it. */
export interface ProcessIdentity {
  pid: number;
  startUnixUs: number;
}

/** Resolve a PID to its current start-qualified identity. `undefined` means the
 * process is gone (ESRCH/ENOENT) — an honest domain answer. Any other failure
 * (osfacts unreadable, parse error) must throw at the composition root.
 * Sync — used by the daemon claim path (before the socket listens). The
 * supervisor's awaitable inject lives beside `EndpointSpec` in
 * `@kolu/surface-daemon-supervisor` (not here — this package is the daemon
 * binary half). */
export type ReadProcessIdentity = (pid: number) => ProcessIdentity | undefined;

/**
 * ±2 seconds in microseconds. Start instants come from `/proc/stat` btime at
 * read time; NTP / suspend / VM pauses shift that by whole seconds.
 */
export const START_TIME_TOLERANCE_US = 2_000_000;

/** Do two start instants name the same process under the gate's clock tolerance? */
export function startTimesMatch(a: number, b: number): boolean {
  return Math.abs(a - b) <= START_TIME_TOLERANCE_US;
}

/** A gate read keeps absence, I/O failure, and a present-but-unparseable body
 * distinct. A valid first-token pid is always accepted (the pid-first law);
 * `startUnixUs` is set only for the exact v2 shape (`pid\tstart…`), never for
 * a mere second tab-field that is non-numeric residue. */
export type GateIdentityRead =
  | {
      kind: "ok";
      pid: number;
      /** Set only for the exact v2 shape (`pid\tstart…`). */
      startUnixUs?: number;
    }
  | { kind: "absent" }
  | { kind: "unreadable" }
  | { kind: "malformed" };

/** Is `pid` a live process? `kill(pid, 0)` sends no signal — it only probes:
 *  success or `EPERM` (exists, not ours) ⇒ alive; `ESRCH` ⇒ gone. Used for
 *  one-field (legacy) gates where start time is unknown, and as a cheap probe
 *  elsewhere. */
export function isHolderLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Read the gate under the pid-first law. Never refuses a shape whose first
 * token is a valid pid — that refusal is the #2011 brick. Pid extraction is
 * legacy `parseInt` (leading decimal digits). Start time only from exact
 * `pid\tstartUnixUs…`. */
export function readGateIdentity(gatePath: string): GateIdentityRead {
  let contents: string;
  try {
    contents = readFileSync(gatePath, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT"
      ? { kind: "absent" }
      : { kind: "unreadable" };
  }

  const body = contents.trim();
  // Same tolerance as yesterday's readers in the wild: parseInt stops at the
  // first non-digit after an optional leading sign/whitespace — we require a
  // positive integer pid, so non-digit-leading content is malformed.
  const pid = Number.parseInt(body, 10);
  if (!Number.isSafeInteger(pid) || pid <= 0) return { kind: "malformed" };

  // Exact v2 start-time shape only: digit run, tab, positive integer start
  // (optional further tab-fields). Anything else with a valid leading pid is
  // one-field semantics (start unknown). Pid comes from parseInt above.
  const v2 = body.match(/^\d+\t(\d+)(?:\t|$)/);
  if (v2 !== null) {
    const startUnixUs = Number(v2[1]);
    if (Number.isSafeInteger(startUnixUs) && startUnixUs > 0) {
      return { kind: "ok", pid, startUnixUs };
    }
  }
  return { kind: "ok", pid };
}

/**
 * Three-way law for gate-read outcomes (A1-1 / P4 — exhaustive, no default):
 *   - `absent`     → free (honest: no gate)
 *   - `malformed`  → reap (honest: garbage content)
 *   - `unreadable` → THROW (EACCES/EIO is not an observation — never unlink)
 */
export function throwIfGateUnreadable(
  read: GateIdentityRead,
  gatePath: string,
): void {
  if (read.kind === "unreadable") {
    throw new Error(
      `gate file unreadable at ${gatePath} — refusing to treat as free or stale (EACCES/EIO is not an observation)`,
    );
  }
}

/** Full two-field identity when present; `undefined` for absent / one-field /
 * malformed. **Unreadable throws** (three-way law). Ownership checks that need
 * start time use this; recycle kill targets that only need the pid use
 * {@link gatePid}. */
export function gateIdentity(gatePath: string): ProcessIdentity | undefined {
  const read = readGateIdentity(gatePath);
  throwIfGateUnreadable(read, gatePath);
  if (read.kind !== "ok" || read.startUnixUs === undefined) return undefined;
  return { pid: read.pid, startUnixUs: read.startUnixUs };
}

/** The gate's raw pid, or `undefined` if the file is absent or the first token
 * is not a positive integer (malformed). **Unreadable throws** (three-way law).
 * Does NOT check liveness. Frozen rollback contract: a two-field write must
 * still yield the pid to a legacy `parseInt`-style reader, and our reader must
 * yield the pid of a one-field legacy gate (the #2011 fix). */
export function gatePid(gatePath: string): number | undefined {
  const read = readGateIdentity(gatePath);
  throwIfGateUnreadable(read, gatePath);
  return read.kind === "ok" ? read.pid : undefined;
}

/** True when `current` is the same process `recorded` named, under tolerance. */
export function identitiesMatch(
  recorded: ProcessIdentity,
  current: ProcessIdentity,
): boolean {
  return (
    recorded.pid === current.pid &&
    startTimesMatch(recorded.startUnixUs, current.startUnixUs)
  );
}

/**
 * What ONE gate observation says about its holder, before any socket is asked.
 * The four answers a claimer must keep apart:
 *   - `free`           — no gate file
 *   - `stale`          — garbage content, or the recorded pid is gone: reap
 *   - `live`           — the recorded process is the one running (two-field
 *                        identity match, or a one-field pid that is alive)
 *   - `start-mismatch` — the pid is alive but its start instant differs: a
 *                        reused pid OR a clock step under a daemon that still
 *                        serves. The record alone cannot tell which: the
 *                        record-only {@link acquirePidGate} takes it for a reused
 *                        pid; {@link claimPidGate} asks the socket.
 * `unreadable` THROWS (three-way law — never free, never reap).
 */
type GateRecordVerdict =
  | { kind: "free" }
  | { kind: "stale" }
  | { kind: "live"; pid: number; twoField: boolean }
  | { kind: "start-mismatch"; pid: number };

function judgeGateRecord(
  read: GateIdentityRead,
  readProcessIdentity: ReadProcessIdentity,
  gatePathForError?: string,
): GateRecordVerdict {
  switch (read.kind) {
    case "ok":
      break;
    case "absent":
      return { kind: "free" };
    case "malformed":
      return { kind: "stale" };
    case "unreadable":
      throw new Error(
        `gate file unreadable${gatePathForError !== undefined ? ` at ${gatePathForError}` : ""} — refusing to treat as free or stale (EACCES/EIO is not an observation)`,
      );
    default: {
      const _exhaustive: never = read;
      throw new Error(`unreachable gate read: ${JSON.stringify(_exhaustive)}`);
    }
  }

  if (read.startUnixUs !== undefined) {
    const current = readProcessIdentity(read.pid);
    if (current === undefined) return { kind: "stale" };
    return identitiesMatch(
      { pid: read.pid, startUnixUs: read.startUnixUs },
      current,
    )
      ? { kind: "live", pid: read.pid, twoField: true }
      : { kind: "start-mismatch", pid: read.pid };
  }

  return isHolderLive(read.pid)
    ? { kind: "live", pid: read.pid, twoField: false }
    : { kind: "stale" };
}

/**
 * Is the already-read gate record still naming a live matching process?
 *
 * One observation drives both liveness and generation — callers that already
 * read the gate (e.g. {@link confirmHeldGate}) must not re-read the path for a
 * second opinion that can race a rewrite. {@link liveHolderPid} is the
 * path-based convenience that reads once then delegates here.
 *
 * Three-way law on the read outcome (exhaustive — no collapse of unreadable):
 *   - `ok`         → identity / kill-0 check below
 *   - `absent`     → free (`undefined`)
 *   - `malformed`  → reap (`undefined` — caller may unlink)
 *   - `unreadable` → THROW (never free, never reap)
 *
 * - **Two-field ok:** compare with the injected identity reader (±2 s). Match →
 *   the holder's pid; dead → `undefined` (reap); a live pid whose start differs
 *   → `undefined` too (not a match). {@link claimPidGate} never reaps that one
 *   on the record alone: {@link confirmHeldGate} decides it against the socket.
 * - **One-field ok:** start time unknown — fall back to `kill(0)` only (cannot
 *   prove pid-reuse). Status quo for old gates; not a weaker default for new
 *   ones.
 */
export function liveHolderFromRecord(
  read: GateIdentityRead,
  readProcessIdentity: ReadProcessIdentity,
  gatePathForError?: string,
): number | undefined {
  const verdict = judgeGateRecord(read, readProcessIdentity, gatePathForError);
  return verdict.kind === "live" ? verdict.pid : undefined;
}

/**
 * Is the gate's recorded holder still the live process it names?
 * Reads the gate once, then {@link liveHolderFromRecord}. Unreadable throws.
 */
export function liveHolderPid(
  gatePath: string,
  readProcessIdentity: ReadProcessIdentity,
): number | undefined {
  return liveHolderFromRecord(
    readGateIdentity(gatePath),
    readProcessIdentity,
    gatePath,
  );
}

/** Link `self`'s identity onto `gatePath` — the ONE atomic claim: write a
 *  private temp file, then `link(2)` it onto the gate, which fails `EEXIST` if
 *  the gate exists. `true` on a claim, `false` on `EEXIST`; anything else
 *  throws. `tag` keeps concurrent temp names apart (pid + attempt / reassert). */
function linkIdentity(
  gatePath: string,
  self: ProcessIdentity,
  tag: string,
): boolean {
  const tmp = `${gatePath}.tmp.${process.pid}.${tag}`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, `${self.pid}\t${self.startUnixUs}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, gatePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return false;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort temp cleanup.
    }
  }
}

/** Take the gate for *this* process, atomically. Returns `acquired` (with a
 *  `release` to call at teardown) or `held` (a live process owns the gate).
 *  Bounded retry: each pass either acquires, observes a live holder, or clears
 *  one stale gate and tries again.
 *
 *  THE RECORD-ONLY CLAIM, for a record with no socket beside it (kolu-server's
 *  "never two servers on one state folder"). Its one witness is the recorded
 *  start instant, so a live pid whose start differs is a reused pid: stale,
 *  reaped. A daemon's claim, whose socket can say more, is {@link claimPidGate}. */
export function acquirePidGate(
  gatePath: string,
  self: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
): GateAcquisition {
  return acquireGate(gatePath, self, readProcessIdentity, "reap");
}

/** What the atomic claim does with a live pid whose start instant differs:
 *  `reap` it (the record-only claim — the start is the only witness), or
 *  `yield` to it as `held` (inside {@link claimPidGate}, where the socket decides). */
type StartMismatch = "reap" | "yield";

function acquireGate(
  gatePath: string,
  self: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
  startMismatch: StartMismatch,
): GateAcquisition {
  if (self.pid !== process.pid) {
    throw new Error(
      `pid-gate identity pid ${self.pid} does not match this process ${process.pid}`,
    );
  }
  const dir = dirname(gatePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  // `mkdirSync`'s mode is a no-op on a PRE-EXISTING dir, so verify privacy
  // before trusting (or writing into) anything in it — never honor a gate, nor
  // plant our pid, in a directory another local user could own. This mirrors
  // `serveOverUnixSocket`'s `dir-not-private` refusal, run here at the gate so
  // a pre-seeded `kaval.pid` can't short-circuit us to a bogus "already
  // running" exit before the socket-side privacy check would have refused.
  if (!isPrivateOwnedDir(dir)) {
    return { kind: "dir-not-private", dir };
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    // Atomic claim: succeeds iff the gate did not exist a moment ago. The temp
    // file is unique by pid+attempt, so no two racers or retries collide.
    if (linkIdentity(gatePath, self, String(attempt))) {
      return acquiredHandle(gatePath, self);
    }

    // The gate exists. A live matching holder wins; an absent / garbage /
    // dead-pid gate is stale — reap and retry. A live pid whose start instant
    // differs is the caller's `startMismatch`. (Confirm one-field holders with
    // {@link confirmHeldGate}: socket dead → reclaim; socket absent → mid-boot
    // wait. Two-field match is identity-truth — never reclaim on socket state
    // at this layer.)
    const verdict = judgeGateRecord(
      readGateIdentity(gatePath),
      readProcessIdentity,
      gatePath,
    );
    switch (verdict.kind) {
      case "live":
        return { kind: "held", pid: verdict.pid };
      case "start-mismatch":
        if (startMismatch === "yield")
          return { kind: "held", pid: verdict.pid };
        // A reused pid — stale, like a dead one.
        try {
          unlinkSync(gatePath);
        } catch {
          // A peer reaped it first; retry.
        }
        break;
      case "free":
      case "stale":
        try {
          unlinkSync(gatePath);
        } catch {
          // A peer reaped it first; retry.
        }
        break;
      default: {
        const _exhaustive: never = verdict;
        throw new Error(`unreachable gate verdict: ${String(_exhaustive)}`);
      }
    }
  }

  throw new Error(
    `could not acquire pid-gate at ${gatePath} after repeated contention`,
  );
}

/** The `acquired` arm for a gate this process just linked: `release` removes it
 *  only while it is still ours; `reassert` links it back only while it is gone. */
function acquiredHandle(
  gatePath: string,
  self: ProcessIdentity,
): Extract<GateAcquisition, { kind: "acquired" }> {
  let released = false;
  return {
    kind: "acquired",
    release: () => {
      if (released) return;
      released = true;
      // Remove the gate only while it is still ours — never unlink a
      // successor's gate (we may be releasing late, after a stale-reap
      // handed the gate to another process).
      const recorded = gateIdentity(gatePath);
      if (recorded !== undefined && identitiesMatch(recorded, self)) {
        try {
          unlinkSync(gatePath);
        } catch {
          // Already gone — fine.
        }
      }
    },
    reassert: () => {
      const recorded = readGateIdentity(gatePath);
      if (recorded.kind === "absent") {
        // The same atomic claim as the first one: a racer that linked first
        // wins, and this process then reads as `not-ours` next tick.
        return linkIdentity(gatePath, self, "reassert")
          ? { kind: "restored" }
          : { kind: "not-ours", recorded: readGateIdentity(gatePath) };
      }
      return recorded.kind === "ok" &&
        recorded.pid === self.pid &&
        recorded.startUnixUs === self.startUnixUs
        ? { kind: "intact" }
        : { kind: "not-ours", recorded };
    },
  };
}

/**
 * Probe the co-located socket:
 *   - `serving` — accept works (real daemon)
 *   - `dead` — socket inode present but connect fails (stale after crash/reboot)
 *   - `absent` — no socket file yet (holder may still be starting — do NOT reclaim)
 *   - `indeterminate` — connect neither succeeded nor failed within the probe
 *     bound (e.g. saturated backlog). NOT proof of dead — must NOT reclaim.
 */
/**
 * Latency ceiling for the one-shot connect probe so claim/confirm cannot hang.
 * A timeout is **not** evidence the holder is dead — it only ends the wait;
 * {@link socketServeState} reports `"indeterminate"` and one-field confirm
 * holds (non-destructive). This constant is a latency bound, not a
 * correctness knob.
 */
export const SOCKET_SERVE_PROBE_MS = 500;

export type SocketServeState = "serving" | "dead" | "absent" | "indeterminate";

/**
 * Connect factory + probe bound used by {@link socketServeState}. Production
 * always uses `node:net` createConnection and {@link SOCKET_SERVE_PROBE_MS}.
 * Tests rebind via {@link setSocketProbeDepsForTests} from the
 * `./pidGate.testlib` subpath only — never the production package root.
 */
const socketProbeDeps: {
  connect: typeof createConnection;
  probeMs: number;
} = {
  connect: createConnection,
  probeMs: SOCKET_SERVE_PROBE_MS,
};

export type SocketProbeDeps = {
  connect: typeof createConnection;
  probeMs: number;
};

/**
 * Test-only override of the connect-probe factory and bound. **Not on the
 * production package root** — import from `@kolu/surface-daemon/pidGate.testlib`.
 * Returns the previous deps so callers can restore precisely; calling with no
 * args (or after capture) resets to production defaults. Always restore in
 * `finally`.
 */
export function setSocketProbeDepsForTests(
  deps?: Partial<SocketProbeDeps>,
): SocketProbeDeps {
  const previous: SocketProbeDeps = {
    connect: socketProbeDeps.connect,
    probeMs: socketProbeDeps.probeMs,
  };
  socketProbeDeps.connect = deps?.connect ?? createConnection;
  socketProbeDeps.probeMs = deps?.probeMs ?? SOCKET_SERVE_PROBE_MS;
  return previous;
}

export function socketServeState(
  socketPath: string,
): Promise<SocketServeState> {
  try {
    if (!lstatSync(socketPath).isSocket()) return Promise.resolve("dead");
  } catch (err) {
    // Only ENOENT is "mid-boot / not yet present". Every other lstat failure
    // (EACCES, ENOTDIR, EIO, …) has no honest mapping onto serving/dead/absent
    // — fail loud so one-field confirm cannot reclaim on a permission/IO error.
    // Always return a Promise (reject, not sync throw) so callers can await.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return Promise.resolve("absent");
    }
    return Promise.reject(err);
  }
  return new Promise((resolve) => {
    const sock = socketProbeDeps.connect(socketPath);
    let settled = false;
    const done = (v: "serving" | "dead" | "indeterminate") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.removeAllListeners();
      sock.destroy();
      resolve(v);
    };
    // Timeout → indeterminate (not dead): a pending connect is not evidence.
    const timer = setTimeout(
      () => done("indeterminate"),
      socketProbeDeps.probeMs,
    );
    sock.once("connect", () => done("serving"));
    sock.once("error", () => done("dead"));
  });
}

/**
 * After the claim returns `held`, decide it against the socket — the ONE place
 * a daemon's record naming a live pid may be reaped. Its witness is the socket
 * beside the record. From the **same gate observation**:
 *   - **two-field match** → identity is truth; keep held (never reclaim on socket)
 *   - **two-field, start instant differs** (a reused pid OR a clock step under a
 *     serving daemon; only {@link claimPidGate}'s claim yields this one here —
 *     {@link acquirePidGate} alone reaps it) — the socket decides:
 *       - **serving** / **indeterminate** → a live daemon's record; keep held,
 *         the file untouched (the claimer yields)
 *       - **dead** / **absent** → a reused pid; reap and reclaim
 *   - **one-field** (legacy) socket fence:
 *       - socket **serving** → real daemon, keep held
 *       - socket **absent** → holder still booting (gate-first fence); keep held
 *       - socket **indeterminate** → probe timed out; keep held (not proof of dead)
 *       - socket **dead** → stale one-field gate (reboot PID reuse / crash); reclaim
 *
 * One gate read drives both liveness and generation — never re-read the path
 * after identity resolution (a rewrite mid-check must not mix generation A
 * with generation B). Reclaiming on "absent" would race a legitimate
 * gate-first boot and let a second process past the single-instance fence
 * (the F12 regression). Prefer {@link claimPidGate} at call sites: it composes
 * acquire + this confirm so the sequence is not a convention.
 */
export async function confirmHeldGate(
  _held: Extract<GateAcquisition, { kind: "held" }>,
  gatePath: string,
  socketPath: string,
  self: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
): Promise<GateAcquisition> {
  const reclaim = (): GateAcquisition => {
    try {
      unlinkSync(gatePath);
    } catch {
      // Peer reaped — re-acquire, still yielding to a mismatched live pid.
    }
    return acquireGate(gatePath, self, readProcessIdentity, "yield");
  };
  // ONE observation: identity may rewrite the gate during resolve; do not
  // re-read for generation (R3-1). Unreadable throws (A1-1 three-way law).
  const verdict = judgeGateRecord(
    readGateIdentity(gatePath),
    readProcessIdentity,
    gatePath,
  );
  switch (verdict.kind) {
    case "free":
    case "stale":
      return reclaim();
    case "live": {
      // Two-field from the same observation — identity is truth.
      if (verdict.twoField) return { kind: "held", pid: verdict.pid };
      // One-field: socket fence (F12 — absent/indeterminate hold; dead reclaims).
      const state = await socketServeState(socketPath);
      return state === "dead" ? reclaim() : { kind: "held", pid: verdict.pid };
    }
    case "start-mismatch": {
      // A live pid the record no longer matches: the socket's word decides. A
      // serving (or unanswerable) socket is a live daemon's — never discard its
      // record; a dead or absent one means the pid was reused.
      const state = await socketServeState(socketPath);
      return state === "serving" || state === "indeterminate"
        ? { kind: "held", pid: verdict.pid }
        : reclaim();
    }
    default: {
      const _exhaustive: never = verdict;
      throw new Error(`unreachable gate verdict: ${String(_exhaustive)}`);
    }
  }
}

/**
 * Full single-instance claim for a DAEMON: the atomic claim, then
 * {@link confirmHeldGate} when held. One named sequence for every composition
 * root (daemonMain, padi's pre-side-effect claim) so the acquire→confirm
 * ordering is not a call-site convention.
 *
 * Its witnesses are the recorded start instant AND the socket beside the
 * record. A live pid whose start differs is never reaped on the record alone:
 * the claim yields it to {@link confirmHeldGate}, which asks the socket — so a
 * daemon still serving after a clock step keeps its record.
 */
export async function claimPidGate(
  gatePath: string,
  socketPath: string,
  self: ProcessIdentity,
  readProcessIdentity: ReadProcessIdentity,
): Promise<GateAcquisition> {
  const gate = acquireGate(gatePath, self, readProcessIdentity, "yield");
  if (gate.kind !== "held") return gate;
  return confirmHeldGate(gate, gatePath, socketPath, self, readProcessIdentity);
}

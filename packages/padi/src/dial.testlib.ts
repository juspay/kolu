/**
 * Shared code of padi's dial suites: `dial.test.ts` and the three files that
 * hold its long kaval-deadline tests (`dial.kavalComatose.test.ts`,
 * `dial.kavalAnswersLate.test.ts`, `dial.kavalSilent.test.ts`).
 *
 * vitest runs each test file in its own worker, so this module is evaluated
 * once per file and the state below — the runtime root, the lists of spawned
 * padis and stdio fronts — is that file's alone. Each file calls
 * {@link registerDialHooks} once at its top level.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertDaemonSpawnAllowed,
  PADI_DIAL_RT_PREFIX,
  PADI_DIAL_SR_PREFIX,
} from "@kolu/daemon-test-gate";
import { type PadiDaemonClient, padiClientOver } from "@kolu/padi-client/dial";
import { padiGatePath, padiSocketPath } from "@kolu/padi-client/rendezvous";
import { padiDaemonGroup } from "@kolu/padi-client/surface";
import { awaitStdioReadiness } from "@kolu/surface/links/readiness";
import { stdioLink } from "@kolu/surface/links/stdio";
import { unixSocketLink } from "@kolu/surface/links/unix-socket";
import { isHolderLive } from "@kolu/surface-daemon";
import { Effect } from "effect";
import { afterAll, afterEach, beforeAll } from "vitest";
import { probeKavalStatus } from "./hostInventory.ts";
import { padiKavalSocketPath } from "./stateRoot.ts";

const SRC = dirname(fileURLToPath(import.meta.url));
// Kept in step with the `padi` bin `package.json` declares — #2000 moved the
// entrypoint under `daemonBoot/` and this spawn path was the one reference left
// behind, which only the gated daemon suite exercises (the child died with
// ERR_MODULE_NOT_FOUND, surfacing here as "padi socket never came up").
const PADI_BIN = join(SRC, "daemonBoot", "bin.ts");
const TSX_LOADER = pathToFileURL(
  createRequire(import.meta.url).resolve("tsx"),
).href;

// Isolate every padi of one test file under ONE temp runtime root, so a distinct
// state-root (→ distinct digest) is the ONLY thing separating two padis — the
// exact #1313 property under test. Saved + restored so the change is file-local.
const RUNTIME_ROOT = mkdtempSync(join(tmpdir(), PADI_DIAL_RT_PREFIX));
const priorXdg = process.env.XDG_RUNTIME_DIR;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** Poll `pred` until it holds or `ms` elapses (then throw `msg`). */
async function waitUntil(
  pred: () => boolean,
  ms: number,
  msg: string,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return;
    await sleep(100);
  }
  throw new Error(msg);
}

/** A dialed padi: the two typed faces over one link, plus that link's release.
 *  `dispose` is ASYNC now and is the ONLY thing that frees the link's protocol
 *  fibers — destroying the socket alone leaks one per dial. */
interface Conn {
  client: PadiDaemonClient;
  dispose: () => Promise<void>;
}

interface Padi {
  child: ChildProcess;
  exited: Promise<number | null>;
  stateRoot: string;
  socketPath: string;
  kavalSocket: string;
}

const spawned: Padi[] = [];

/** Spawn `padi --state-root <sr>` as a real process under tsx's loader (the
 *  shipped launcher shape). padi spawns its OWN kaval from source, detached, so
 *  the child env forces the detached branch (no `KOLU_PADI_BIN`/systemd here) and
 *  scrubs any inherited `INVOCATION_ID` that would divert it to `systemd-run`. */
function spawnPadi(stateRoot: string, bindPid: number = process.pid): Padi {
  assertDaemonSpawnAllowed("a real padi daemon (node --import loader bin.ts)");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_RUNTIME_DIR: RUNTIME_ROOT,
    KOLU_KAVAL_SPAWN: "detached",
    // Bind the real spawned padi (and the kaval it spawns) to `bindPid` — THIS test
    // process by default, so a signal-killed run that skips `afterEach` still can't
    // leak them (they poll the pid and die when it is gone; `afterEach` remains the
    // fast path). The cross-process reap test overrides it with a sentinel it can kill
    // WITHOUT taking vitest down.
    KOLU_DAEMON_BIND_PID: String(bindPid),
  };
  delete env.INVOCATION_ID;
  delete env.KOLU_KAVAL_BIN;
  delete env.KOLU_KAVAL_SOCKET;
  // Never let the dial test's padi run the one-shot legacy import (which would
  // touch a real kolu config + write a backup) — its state-root is private.
  delete env.KOLU_STATE_DIR;
  const child = spawn(
    process.execPath,
    [
      "--import",
      TSX_LOADER,
      PADI_BIN,
      "--state-root",
      stateRoot,
      // The test runs inside the nix devshell; padi refuses to spawn PTYs then
      // unless given the env whitelist (else the devshell env leaks into shells).
      "--allow-nix-shell-with-env-whitelist",
      "default",
    ],
    { stdio: ["ignore", "ignore", "ignore"], env },
  );
  const exited = new Promise<number | null>((res) =>
    child.on("exit", (code) => res(code)),
  );
  const padi: Padi = {
    child,
    exited,
    stateRoot,
    socketPath: padiSocketPath(stateRoot),
    kavalSocket: padiKavalSocketPath(stateRoot),
  };
  spawned.push(padi);
  return padi;
}

async function connect(socketPath: string): Promise<Conn> {
  const link = await unixSocketLink({ group: padiDaemonGroup, socketPath });
  return {
    client: padiClientOver(link.dispatch),
    dispose: () => link.dispose(),
  };
}

/** Poll-connect until padi answers a control-core `hello`, or fail loudly. */
async function waitForPadi(socketPath: string, ms = 15000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const conn = await connect(socketPath);
      await Effect.runPromise(conn.client.control.surface.core.hello());
      await conn.dispose();
      return;
    } catch {
      await sleep(150);
    }
  }
  throw new Error(`padi socket never came up: ${socketPath}`);
}

async function startPadi(stateRoot: string, waitMs?: number): Promise<Padi> {
  const p = spawnPadi(stateRoot);
  await waitForPadi(p.socketPath, waitMs);
  return p;
}

/** Start padi and wait for the kaval it spawns to claim its gate — the arrange
 *  every kaval-facing dial case shares. */
async function startPadiWithKaval(
  stateRoot: string,
  waitMs?: number,
): Promise<{ padi: Padi; kavalGate: string; kavalPid: number }> {
  const padi = await startPadi(stateRoot, waitMs);
  const kavalGate = join(dirname(padi.kavalSocket), "kaval.pid");
  await waitUntil(
    () => gatePid(kavalGate) !== undefined,
    15_000,
    "kaval never came up under the padi",
  );
  const kavalPid = gatePid(kavalGate);
  if (kavalPid === undefined) throw new Error("no kaval pid");
  return { padi, kavalGate, kavalPid };
}

/** How many terminals the kaval listening at `socket` lists, or undefined when
 *  it did not answer — one probe of the read the supervisor uses. */
async function kavalTerminalCount(socket: string): Promise<number | undefined> {
  const probe = await Effect.runPromise(probeKavalStatus(socket));
  return probe.terminalCount ?? undefined;
}

/** Wait (bounded) until that kaval lists `expected` terminals. */
async function waitForTerminalCount(
  socket: string,
  expected: number,
  ms: number,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if ((await kavalTerminalCount(socket)) === expected) return;
    await sleep(100);
  }
  throw new Error(`kaval at ${socket} never listed ${expected} terminal(s)`);
}

/**
 * The pid a gate file records (decimal text), or undefined if unreadable. */
function gatePid(gatePath: string): number | undefined {
  try {
    const pid = Number.parseInt(readFileSync(gatePath, "utf8").trim(), 10);
    return Number.isFinite(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** Is this pid gone within `ms`? A daemon we signalled is not a gone daemon: a
 *  SIGKILL'd process stays the kernel's for a moment, and a padi stopped with
 *  SIGTERM tears sockets down on the way out. */
async function pidGone(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isHolderLive(pid)) return true;
    await sleep(100);
  }
  return !isHolderLive(pid);
}

/** Wait out a pid we signalled, and fail loud if it never leaves. The per-file
 *  runtime root is removed in `afterAll`; a removal that races a daemon's socket
 *  teardown raises ENOTEMPTY (`rmSync` walks a tree something is still changing).
 *  Every signalled pid is waited out, so the root is quiescent before removal. */
async function waitPidGone(
  pid: number,
  ms: number,
  what: string,
): Promise<void> {
  if (await pidGone(pid, ms)) return;
  throw new Error(
    `${what} ${pid} was still alive ${ms}ms after it was signalled`,
  );
}

/** Kill the detached kaval a padi spawned, and wait for it to be gone. The
 *  kaval outlives padi by design (PTYs survive a padi restart), so its gate is
 *  read after padi has exited and it is reaped on its own. */
async function reapKaval(p: Padi): Promise<void> {
  const kavalPid = gatePid(join(dirname(p.kavalSocket), "kaval.pid"));
  if (kavalPid === undefined) return;
  try {
    process.kill(kavalPid, "SIGKILL");
  } catch {
    // Already gone — nothing to reap.
  }
  await waitPidGone(kavalPid, 10_000, "kaval");
}

/** Reap a padi AND the detached kaval it spawned (which outlives padi by design
 *  — the PTYs survive a padi restart). */
async function reap(p: Padi): Promise<void> {
  p.child.kill("SIGTERM");
  await p.exited;
  await reapKaval(p);
}

const makeStateRoot = (): string =>
  mkdtempSync(join(tmpdir(), PADI_DIAL_SR_PREFIX));

/** A `padi --stdio` FRONT child: its piped stdio IS the wire (the ssh transport,
 *  minus ssh), fronting a durable padi daemon it spawned at `stateRoot`. Distinct
 *  from a {@link Padi} whose `child` is the daemon itself. */
interface PadiStdioFront {
  child: ChildProcess;
  exited: Promise<number | null>;
  stateRoot: string;
  socketPath: string;
  kavalSocket: string;
}

const stdioFronts: PadiStdioFront[] = [];

/** Spawn `padi --stdio --state-root <sr>`: the FRONT process, whose stdin/stdout
 *  are piped so a `stdioLink` speaks the combined contract straight through the
 *  byte relay to the durable padi the front adopt-or-spawns. Mirrors `spawnPadi`'s
 *  env scrubbing; stderr is inherited so a fatal `padi --stdio:` line is visible. */
function spawnPadiStdioFront(stateRoot: string): PadiStdioFront {
  assertDaemonSpawnAllowed(
    "a real padi --stdio front (node --import loader bin.ts)",
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_RUNTIME_DIR: RUNTIME_ROOT,
    KOLU_KAVAL_SPAWN: "detached",
    // Bind the durable padi this front spawns (and its kaval) to THIS test process,
    // so a signal-killed run that skips `afterEach` still can't leak them.
    KOLU_DAEMON_BIND_PID: String(process.pid),
  };
  delete env.INVOCATION_ID;
  delete env.KOLU_KAVAL_BIN;
  delete env.KOLU_KAVAL_SOCKET;
  delete env.KOLU_STATE_DIR;
  const child = spawn(
    process.execPath,
    [
      "--import",
      TSX_LOADER,
      PADI_BIN,
      "--stdio",
      "--state-root",
      stateRoot,
      "--allow-nix-shell-with-env-whitelist",
      "default",
    ],
    { stdio: ["pipe", "pipe", "inherit"], env },
  );
  const exited = new Promise<number | null>((res) =>
    child.on("exit", (code) => res(code)),
  );
  const front: PadiStdioFront = {
    child,
    exited,
    stateRoot,
    socketPath: padiSocketPath(stateRoot),
    kavalSocket: padiKavalSocketPath(stateRoot),
  };
  stdioFronts.push(front);
  return front;
}

/** The combined daemon client speaking straight through a front's byte relay.
 *  Opened over the WHOLE daemon group, so both siblings' tags are reachable —
 *  the same one-link-two-faces shape `dialPadiHello` builds. */
async function stdioClient(front: PadiStdioFront): Promise<Conn> {
  if (!front.child.stdout || !front.child.stdin)
    throw new Error("stdio front child has no piped stdio");
  // The REAL gate over the REAL front (juspay/kolu#2101): `runPadiStdioBridge`
  // converges the durable padi FIRST and only then greets, so a proof here is
  // evidence that convergence succeeded on the far side — not merely that a
  // process started.
  const readiness = await awaitStdioReadiness({
    read: front.child.stdout,
    deadlineMs: 60_000,
    describe: `padi --stdio front (${front.stateRoot})`,
  });
  const link = await stdioLink({
    group: padiDaemonGroup,
    read: front.child.stdout,
    write: front.child.stdin,
    readiness,
  });
  return {
    client: padiClientOver(link.dispatch),
    dispose: () => link.dispose(),
  };
}

/** Reap a stdio front AND the durable padi it fronted AND that padi's kaval — the
 *  front is a mere proxy, so killing it leaves the detached daemon standing.
 *  Every daemon signalled here is waited out: the runtime root is removed in
 *  `afterAll`, and a removal that races a daemon's socket teardown is ENOTEMPTY
 *  (see {@link waitPidGone}). The durable padi does not outlive its own SIGTERM,
 *  so a padi that is still there is killed rather than left to race the removal. */
async function reapStdioFront(front: PadiStdioFront): Promise<void> {
  front.child.kill("SIGTERM");
  await front.exited;
  const padiPid = gatePid(padiGatePath(front.socketPath));
  if (padiPid !== undefined && isHolderLive(padiPid)) {
    try {
      process.kill(padiPid, "SIGTERM");
    } catch {
      // Already gone.
    }
    if (isHolderLive(padiPid)) {
      // The drain is bounded; a padi that outlives it is not leaving on its own,
      // and the runtime root cannot be removed under it.
      if (!(await pidGone(padiPid, 5_000))) {
        try {
          process.kill(padiPid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
    await waitPidGone(padiPid, 10_000, "the durable padi");
  }
  const kavalPid = gatePid(join(dirname(front.kavalSocket), "kaval.pid"));
  if (kavalPid !== undefined) {
    try {
      process.kill(kavalPid, "SIGKILL");
    } catch {
      // Already gone.
    }
    await waitPidGone(kavalPid, 10_000, "kaval");
  }
}

/** Registers the importing test file's hooks: point `$XDG_RUNTIME_DIR` at this
 *  file's runtime root for the run and remove the root afterwards, and after
 *  each test reap every padi and stdio front it spawned (and their kavals).
 *  Called once, at the top level of each dial test file. */
function registerDialHooks(): void {
  beforeAll(() => {
    process.env.XDG_RUNTIME_DIR = RUNTIME_ROOT;
  });
  afterAll(() => {
    process.env.XDG_RUNTIME_DIR = priorXdg;
    rmSync(RUNTIME_ROOT, { recursive: true, force: true });
  });

  afterEach(async () => {
    for (const p of spawned.splice(0)) {
      if (p.child.exitCode === null) await reap(p);
      // A padi that exited BY ITSELF (the drain arm, the bound-pid self-reap)
      // left its kaval standing; the same wait applies.
      else await reapKaval(p);
    }
  });

  afterEach(async () => {
    for (const f of stdioFronts.splice(0)) {
      // A front that exited by itself (the detach test SIGTERMs it) still leaves
      // the durable padi it fronted standing; reap it the same way.
      await reapStdioFront(f);
    }
  });
}

export {
  type Conn,
  connect,
  gatePid,
  kavalTerminalCount,
  makeStateRoot,
  type Padi,
  type PadiStdioFront,
  reap,
  reapStdioFront,
  registerDialHooks,
  sleep,
  spawnPadi,
  spawnPadiStdioFront,
  startPadi,
  startPadiWithKaval,
  stdioClient,
  waitForPadi,
  waitForTerminalCount,
  waitUntil,
};

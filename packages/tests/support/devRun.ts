/**
 * The dev run's lifetime, checked against a live `_dev-run` — the recipe
 * `just dev` runs. Two promises a developer relies on and nothing else checks:
 *
 *   - A hot reload restarts the SERVER and nothing below it: the padi and kaval
 *     the server started, and the shells kaval holds, are the same processes
 *     after the reload. They are tied to the run, and the run is the recipe's
 *     shell, not the server — tie them to the server and every save would kill
 *     your terminals.
 *   - Ending the run ends everything it started: the server, the client, and
 *     the detached padi + kaval (and so the shells), none of which a stop of
 *     the server alone ever reached.
 *
 * The run is driven the way a person drives it — a terminal opened through the
 * `kolu` CLI, a source file saved, one SIGTERM to the one pid that was started.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { padiKavalSocketPath } from "@kolu/padi/stateRoot";
import { padiGatePath, padiSocketPath } from "@kolu/padi-client/rendezvous";
import type { Page } from "playwright";

const REPO_ROOT = new URL("../../..", import.meta.url).pathname;
const KOLU_CLI = path.join(REPO_ROOT, "packages/kolu-cli");
/** The file a person saves to make `node --watch` restart the server: its entry. */
const SERVER_ENTRY = path.join(KOLU_CLI, "src/main.ts");
/** padi's state root under `just dev` — the one kolu-cli's `dev` script hands
 *  the server — so the gates below are this run's padi and kaval. */
const STATE_ROOT = path.join(REPO_ROOT, ".kolu-dev", "padi");

/** How long the run's processes get to end once it is stopped: one run-tie poll
 *  (2 s) plus each one's own teardown, with room for a slow CI box. A hang
 *  detector — the loop below returns as soon as everything is gone. */
const RUN_END_TIMEOUT_MS = 30_000;

/** The processes the dev run started below the server, by pid. */
export interface DevRunHelpers {
  padi: number;
  kaval: number;
  shell: number;
}

function gatePidOf(gate: string): number {
  const pid = Number.parseInt(readFileSync(gate, "utf8"), 10);
  if (!Number.isInteger(pid) || pid <= 0)
    throw new Error(`no pid at gate ${gate}`);
  return pid;
}

const padiPid = (): number =>
  gatePidOf(padiGatePath(padiSocketPath(STATE_ROOT)));
const kavalPid = (): number =>
  gatePidOf(
    path.join(path.dirname(padiKavalSocketPath(STATE_ROOT)), "kaval.pid"),
  );

function isLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Open a terminal on the run's padi through the `kolu` CLI and return the pid
 *  of the shell in it — the shell writes its own pid once it is at a prompt. */
async function openShell(): Promise<number> {
  const scratch = mkdtempSync(path.join(tmpdir(), "kolu-dev-run-"));
  const pidFile = path.join(scratch, "shell.pid");
  try {
    const cli = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/main.ts",
        "create",
        "--toplevel",
        "--state-root",
        STATE_ROOT,
        "--",
        "sh",
        "-c",
        `echo $PPID > ${pidFile}`,
      ],
      { cwd: KOLU_CLI, stdio: ["ignore", "ignore", "inherit"] },
    );
    const [code] = (await once(cli, "exit")) as [number | null];
    if (code !== 0) throw new Error(`kolu create exited ${code}`);
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        const pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
        if (Number.isInteger(pid) && pid > 0) return pid;
      } catch {
        // Not written yet: the shell is still starting.
      }
      if (Date.now() > deadline)
        throw new Error("the new terminal's shell never named itself");
      await sleep(100);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The run's helpers as they are now: padi and kaval by their gates, and a
 *  freshly opened shell. */
export async function devRunHelpers(): Promise<DevRunHelpers> {
  const shell = await openShell();
  return { padi: padiPid(), kaval: kavalPid(), shell };
}

type WireWindow = Window & {
  __koluWire?: {
    status: () => string;
    onStatus: (cb: (s: string) => void) => () => void;
  };
  __devRunServerLeft?: boolean;
};

/** Save the server's entry file unchanged — what a person's save is to
 *  `node --watch` — and wait for the page's wire to drop and come back on the
 *  restarted server. `devLog` must show the restart, so a wire blip alone
 *  cannot pass for one. */
export async function hotReloadServer(
  page: Page,
  devLog: () => string,
  timeoutMs: number,
): Promise<void> {
  await page.evaluate(() => {
    const w = window as WireWindow;
    w.__devRunServerLeft = false;
    w.__koluWire?.onStatus((s) => {
      if (s !== "open") w.__devRunServerLeft = true;
    });
  });
  const logBefore = devLog().length;
  writeFileSync(SERVER_ENTRY, readFileSync(SERVER_ENTRY));
  await page.waitForFunction(
    () => {
      const w = window as WireWindow;
      return w.__devRunServerLeft === true && w.__koluWire?.status() === "open";
    },
    undefined,
    { timeout: timeoutMs },
  );
  if (!devLog().slice(logBefore).includes("Restarting"))
    throw new Error(
      "the page reconnected, but node --watch never said it restarted the server",
    );
}

/** What a hot reload must leave untouched. */
export function helpersSurvived(before: DevRunHelpers): string[] {
  const failures: string[] = [];
  const padi = padiPid();
  const kaval = kavalPid();
  if (padi !== before.padi || !isLive(before.padi))
    failures.push(`hot reload replaced padi (${before.padi} → ${padi})`);
  if (kaval !== before.kaval || !isLive(before.kaval))
    failures.push(`hot reload replaced kaval (${before.kaval} → ${kaval})`);
  if (!isLive(before.shell))
    failures.push(`hot reload ended the terminal's shell (${before.shell})`);
  return failures;
}

/** Stop the run the way the dev-server skill does: SIGTERM to the one pid that
 *  was started, then wait for it to exit. */
export async function stopDevRun(run: ChildProcess): Promise<void> {
  if (run.exitCode !== null || run.signalCode !== null) return;
  const exited = once(run, "exit");
  run.kill("SIGTERM");
  await exited;
}

async function refuses(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return false;
  } catch {
    return true;
  }
}

/** After the run is stopped: every helper gone and both ports closed. A helper
 *  still running at the deadline is reported — and ended, by the pid this check
 *  read, so a failed check leaves nothing behind. */
export async function runEnded(
  helpers: DevRunHelpers,
  urls: string[],
): Promise<string[]> {
  const deadline = Date.now() + RUN_END_TIMEOUT_MS;
  for (;;) {
    const alive = Object.entries(helpers).filter(([, pid]) => isLive(pid));
    const open: string[] = [];
    for (const url of urls) if (!(await refuses(url))) open.push(url);
    if (alive.length === 0 && open.length === 0) return [];
    if (Date.now() > deadline) {
      for (const [, pid] of alive) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Ended on its own since the read above.
        }
      }
      return [
        ...alive.map(
          ([name, pid]) => `stopping the dev run left ${name} (${pid}) running`,
        ),
        ...open.map((url) => `stopping the dev run left ${url} serving`),
      ];
    }
    await sleep(250);
  }
}

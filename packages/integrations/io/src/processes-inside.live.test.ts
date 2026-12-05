/** THE FOLD'S READ, against the real OS — a real child standing in a real
 *  folder.
 *
 *  Fixtures pin kolu's rule; they cannot pin that the helper is asked the
 *  question this module thinks it is (the darwin `process:pid` lesson the port
 *  scan carries: a parser handed a header it never expected stays green under
 *  every fixture). So this spawns a child whose cwd is a fresh temp folder and
 *  asks about that folder and a second one.
 *
 *  It names NO PLATFORM: it runs as written on Linux and on a Mac, and it is
 *  the one file a person with a Mac runs to see the Mac's own reading.
 *
 *  `describeDaemon`-gated, because it forks a real process — which is what the
 *  gate routes into its own CI node. Requires `KOLU_OSFACTS_BIN` (baked by
 *  `koluEnv` / `nix develop`). */

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertDaemonSpawnAllowed,
  describeDaemon,
} from "@kolu/daemon-test-gate";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { readProcessesInside } from "./processes-inside.ts";

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

function tempFolder(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return fs.realpathSync(dir);
}

/** A real process whose CURRENT DIRECTORY is `dir`, alive until killed. */
function childIn(dir: string): ChildProcess {
  assertDaemonSpawnAllowed("a test process with a folder");
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 60000)"], {
    cwd: dir,
    stdio: "ignore",
  });
  children.push(child);
  return child;
}

describeDaemon("processes inside a folder (the real helper)", () => {
  it("counts a real child in the folder, and none in another", async () => {
    const here = tempFolder("kolu-processes-here-");
    const elsewhere = tempFolder("kolu-processes-elsewhere-");
    childIn(here);

    // The child's cwd is set before spawn returns, so the reading sees it;
    // still, the OS is allowed a moment to finish publishing it.
    await vi.waitFor(
      async () =>
        expect(await Effect.runPromise(readProcessesInside(here))).toEqual({
          kind: "read",
          count: 1,
        }),
      { timeout: 5_000, interval: 50 },
    );
    expect(await Effect.runPromise(readProcessesInside(elsewhere))).toEqual({
      kind: "read",
      count: 0,
    });
  });

  it("counts nobody once the child is gone", async () => {
    const here = tempFolder("kolu-processes-gone-");
    const child = childIn(here);
    await vi.waitFor(
      async () =>
        expect(await Effect.runPromise(readProcessesInside(here))).toEqual({
          kind: "read",
          count: 1,
        }),
      { timeout: 5_000, interval: 50 },
    );

    child.kill("SIGKILL");
    await once(child, "exit");
    await vi.waitFor(
      async () =>
        expect(await Effect.runPromise(readProcessesInside(here))).toEqual({
          kind: "read",
          count: 0,
        }),
      { timeout: 5_000, interval: 50 },
    );
  });

  it("answers nobody for a folder that is not there any more", async () => {
    const gone = tempFolder("kolu-processes-vanished-");
    fs.rmdirSync(gone);
    expect(await Effect.runPromise(readProcessesInside(gone))).toEqual({
      kind: "read",
      count: 0,
    });
  });
});

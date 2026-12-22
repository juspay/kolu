/**
 * padi's dial acceptance, the two silent-kaval cases in a file of their own:
 * one waits out a 12 s stop and the other the whole 25 s silence bound, so
 * together they are their own unit of suite time. The rest of the suite is
 * `./dial.test.ts`; the code every dial file shares is `./dial.testlib.ts`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeDaemon } from "@kolu/daemon-test-gate";
import { TOPLEVEL_PLACEMENT } from "@kolu/padi-client/surface";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { PADI_SOCKET_READY_MS } from "./convergencePolicy.ts";
import {
  connect,
  gatePid,
  kavalTerminalCount,
  makeStateRoot,
  registerDialHooks,
  sleep,
  startPadi,
  startPadiWithKaval,
  waitForTerminalCount,
} from "./dial.testlib.ts";

registerDialHooks();

describeDaemon("padi the process — dial acceptance", () => {
  /**
   * The same mistake at the other seam: padi restarts and converges on the
   * kaval that survived it. A kaval that is silent for the whole silence bound
   * when the probe dials is still the kaval that owns the terminals — it may be
   * a previous-epoch daemon waiting for a greeting nobody sends, or a daemon of
   * this epoch that has stopped answering — so the bound is what decides, and
   * anything shorter replaces a daemon that was merely slow.
   *
   * SIGSTOP for 12 s is the reproduction: the daemon accepts the dial and says
   * nothing, then answers. On the old 8 s bound this was a takeover every time;
   * on a bound shaped by the probe's own deadline it is an adoption.
   */
  it("a padi restart ADOPTS a kaval that was silent for 12 s", async () => {
    const stateRoot = makeStateRoot();
    const {
      padi: p1,
      kavalGate,
      kavalPid,
    } = await startPadiWithKaval(stateRoot);

    const conn = await connect(p1.socketPath);
    await Effect.runPromise(
      conn.client.padi.surface.lifecycle.create({
        placement: TOPLEVEL_PLACEMENT,
        cwd: makeStateRoot(),
      }),
    );
    await conn.dispose();
    // The fixture must be real BEFORE the restart: "the terminal survived" is
    // only a fact if the daemon listed one to begin with — and `create`
    // resolves before kaval's own list has the new PTY, so this waits as any
    // other arrange does. A shell that never came up fails here, with its own
    // message, instead of reading as an adoption bug under CI load.
    await waitForTerminalCount(p1.kavalSocket, 1, 15_000);

    p1.child.kill("SIGTERM");
    await p1.exited;

    process.kill(kavalPid, "SIGSTOP");
    const continued = setTimeout(() => {
      try {
        process.kill(kavalPid, "SIGCONT");
      } catch {
        // Already gone — the assertion below reports it.
      }
    }, 12_000);
    try {
      // padi's own boot wait is 15 s by default; a front does its whole
      // convergence (including up to the silence bound) before it answers, so
      // this one gets a longer budget.
      const p2 = await startPadi(stateRoot, 60_000);
      // p2 answers `hello` before its boot reconcile has finished adopting the
      // survivor, so the adoption is waited for (bounded) — asserting the
      // survivor's pid on EVERY look, so a replacement is reported as itself
      // rather than as a terminal that vanished.
      const deadline = Date.now() + 20_000;
      let count = 0;
      while (Date.now() < deadline) {
        expect(gatePid(kavalGate)).toBe(kavalPid);
        count = (await kavalTerminalCount(p2.kavalSocket)) ?? 0;
        if (count === 1) break;
        await sleep(250);
      }
      expect(count).toBe(1);
    } finally {
      clearTimeout(continued);
      try {
        process.kill(kavalPid, "SIGCONT");
      } catch {
        // Already gone.
      }
    }

    const takeovers = readdirSync(stateRoot)
      .filter((name) => name.startsWith("padi.log"))
      .map((name) => readFileSync(join(stateRoot, name), "utf8"))
      .filter((text) => text.includes("TOOK OVER"));
    expect(takeovers).toEqual([]);
  }, 120_000);

  /**
   * padi converges its kaval BEFORE it binds its socket, so a padi started
   * against a kaval that is silent for the whole bound can be a silence bound
   * and a kill later than a plain daemon (measured: 27.3 s against the default
   * 30 s). Its spawners now pass `PADI_SOCKET_READY_MS`; this asserts the
   * budget's MARGIN, not merely that it eventually came up — on a 30-second
   * budget the boot below would be one bad second from the spawner's timeout.
   */
  it("padi binds within its spawner's budget when its kaval is silent for the whole bound", async () => {
    const stateRoot = makeStateRoot();
    const {
      padi: p1,
      kavalGate,
      kavalPid,
    } = await startPadiWithKaval(stateRoot);

    p1.child.kill("SIGTERM");
    await p1.exited;

    // Left stopped: the second padi must classify it (the full 25 s silence
    // bound), kill it, spawn a fresh one, and only then bind.
    process.kill(kavalPid, "SIGSTOP");
    const spawnedAt = Date.now();
    try {
      const p2 = await startPadi(stateRoot, PADI_SOCKET_READY_MS);
      const upMs = Date.now() - spawnedAt;
      expect(gatePid(kavalGate)).not.toBe(kavalPid);
      expect(PADI_SOCKET_READY_MS - upMs).toBeGreaterThanOrEqual(10_000);
      // …and it serves, not merely listens.
      const c = await connect(p2.socketPath);
      await Effect.runPromise(c.client.control.surface.core.hello());
      await c.dispose();
    } finally {
      try {
        process.kill(kavalPid, "SIGCONT");
      } catch {
        // Already reaped by the takeover — the expected path.
      }
      try {
        process.kill(kavalPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }, 120_000);
});

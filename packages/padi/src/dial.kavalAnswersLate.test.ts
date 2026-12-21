/**
 * padi's dial acceptance, the slow-kaval case in a file of its own: the test
 * holds a kaval stopped 14.7 s of every 15 for 75 s, so it is its own unit of
 * suite time. The rest of the suite is `./dial.test.ts`; the code every dial
 * file shares is `./dial.testlib.ts`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeDaemon } from "@kolu/daemon-test-gate";
import { TOPLEVEL_PLACEMENT } from "@kolu/padi-client/surface";
import { Effect } from "effect";
import { expect, it } from "vitest";
import {
  connect,
  gatePid,
  makeStateRoot,
  registerDialHooks,
  sleep,
  startPadiWithKaval,
} from "./dial.testlib.ts";

registerDialHooks();

describeDaemon("padi the process — dial acceptance", () => {
  /**
   * The field incident, with a REAL padi and a REAL kaval: **a daemon that is
   * slow is not a daemon that is dead.**
   *
   * On a heavily loaded machine the kaval stayed alive and kept answering — in
   * 8–14 s. A probe abandoned at 5 s cannot tell that from silence, so padi
   * counted three "wedged" probes and recycled the daemon, closing every
   * terminal on the host. The reproduction is the same shape: let the kaval run
   * 300 ms of every 15 s and require every RPC sent through padi to be
   * ANSWERED, while padi's own supervision keeps probing.
   *
   * On the fixed build this cannot fail before three probes in a row are each
   * silent for the whole coma deadline, so it is deterministic where it matters.
   * The claim under test is that the gate still holds the SAME pid and padi's
   * log never says `recycle kaval`.
   */
  it("does NOT recycle a kaval that answers late", async () => {
    const stateRoot = makeStateRoot();
    const {
      padi: p,
      kavalGate,
      kavalPid,
    } = await startPadiWithKaval(stateRoot);

    const conn = await connect(p.socketPath);
    const { id } = await Effect.runPromise(
      conn.client.padi.surface.lifecycle.create({
        placement: TOPLEVEL_PLACEMENT,
        cwd: makeStateRoot(),
      }),
    );

    let slowDown = true;
    // The catch is attached HERE, where the loop is created: if the kaval dies
    // mid-test its `process.kill` rejects, and an unhandled rejection would
    // replace the assertion that says what went wrong.
    const throttle = (async () => {
      while (slowDown) {
        process.kill(kavalPid, "SIGSTOP");
        await sleep(14_700);
        process.kill(kavalPid, "SIGCONT");
        await sleep(300);
      }
    })().catch(() => {});

    try {
      const deadline = Date.now() + 75_000;
      while (Date.now() < deadline) {
        // Every one of these must resolve: the terminal daemon was slow, never
        // silent. A rejection here is the incident.
        await Effect.runPromise(conn.client.padi.surface.screen.text({ id }));
        await sleep(1_000);
      }
    } finally {
      slowDown = false;
      await throttle;
      try {
        process.kill(kavalPid, "SIGCONT");
      } catch {
        // Already gone — which, on this test, would itself be the failure the
        // assertions below report.
      }
      await conn.dispose();
    }

    expect(gatePid(kavalGate)).toBe(kavalPid);
    const recycles = readdirSync(stateRoot)
      .filter((name) => name.startsWith("padi.log"))
      .map((name) => readFileSync(join(stateRoot, name), "utf8"))
      .filter((text) => text.includes("recycle kaval"));
    expect(recycles).toEqual([]);
  }, 150_000);
});

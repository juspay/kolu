/**
 * padi's dial acceptance, the comatose-kaval case in a file of its own: the
 * test waits out three real 60 s probe deadlines, so it is its own unit of
 * suite time. The rest of the suite is `./dial.test.ts`; the code every dial
 * file shares is `./dial.testlib.ts`.
 */

import { describeDaemon } from "@kolu/daemon-test-gate";
import { Effect } from "effect";
import { expect, it } from "vitest";
import {
  gatePid,
  makeStateRoot,
  registerDialHooks,
  sleep,
  startPadiWithKaval,
  waitUntil,
} from "./dial.testlib.ts";
import { type KavalProbe, probeKavalStatus } from "./hostInventory.ts";

registerDialHooks();

describeDaemon("padi the process — dial acceptance", () => {
  /**
   * The juspay/kolu#2101 N1 field reproduction, with a REAL padi and a REAL
   * kaval: **a comatose kaval must not be survivable.**
   *
   * `SIGSTOP` is the honest reproduction of the incident's presentation, and the
   * reason no existing guard caught it. The process stays ALIVE (`Ss`, 0% CPU),
   * its listening socket stays bound and keeps ACCEPTING connections, and it
   * answers nothing — no rejection, no close, no in-process error, no exit. G2's
   * fault arm sees no fault; the client-silence deadlines (H3/K1/J1) are about a
   * peer that stopped talking to a client, not a daemon that stopped talking at
   * all. In the field this survived a full night: padi diagnosed it in ten
   * seconds and handed the user a card and a button.
   *
   * Post-N1 the streak exhausts the ledger and padi recycles the daemon itself —
   * observed here as the gate file coming to hold a DIFFERENT pid, i.e. a
   * genuinely new kaval process at the same rendezvous.
   */
  it("REPAIRS a comatose kaval by itself — SIGSTOP, no human (#2101 N1)", async () => {
    const stateRoot = makeStateRoot();
    const {
      padi: p,
      kavalGate,
      kavalPid: comatose,
    } = await startPadiWithKaval(stateRoot);

    process.kill(comatose, "SIGSTOP");
    try {
      // The DERIVED bound, summed rather than picked:
      //   ≈200 s three consecutive probes, each unanswered for the whole 60 s
      //          coma deadline, plus the two 10 s gaps between them
      //          (3 × 60 s + 2 × 10 s);
      //   ≤10 s  the bounded drain (`restartLocal`'s killAll deadline);
      //   ≤5 s   `reapHolder`'s ladder — the graceful leg is SKIPPED here, because
      //          a SIGSTOP'd process is provably not running a shutdown handler
      //          (the state is read at the moment of reap; the SIGTERM is queued,
      //          not delivered), so only REAP_KILL_CEILING_MS is spent. Before
      //          that check this leg cost the full REAP_TERM_CEILING_MS (120 s)
      //          for nothing — the #2101 incident's actual price tag;
      //   ≈10 s  respawn + the fresh daemon's handshake.
      // ≈225 s, so 300 s is that sum with headroom on a loaded box. The claim
      // under test is that repair happens AT ALL with no human — the thing that
      // was false before N1, at any window.
      await waitUntil(
        () => {
          const now = gatePid(kavalGate);
          return now !== undefined && now !== comatose;
        },
        300_000,
        "padi never repaired the comatose kaval — the #2101 field incident, reproduced",
      );
    } finally {
      // A stopped process ignores SIGTERM until continued, so CONTINUE first and
      // only then kill: otherwise the reaper's graceful leg is wasted on a
      // process that cannot receive it. Both are best-effort — padi's own reap
      // ladder has usually already taken it by here.
      try {
        process.kill(comatose, "SIGCONT");
      } catch {
        // Already reaped by padi — which is the happy path.
      }
      try {
        process.kill(comatose, "SIGKILL");
      } catch {
        // Already gone.
      }
    }

    // ...and the daemon that replaced it actually SERVES — the repair is not
    // merely "a new pid exists". A recycled-but-wedged kaval would satisfy the
    // pid check and fail here, which is exactly the distinction the supervisor's
    // own `unrepaired` budget is built on.
    // The SAME probe the supervisor watches through — three read-only verbs over
    // a fresh link — so "repaired" means the identical thing here and in
    // production, rather than a second, weaker definition written for the test.
    //
    // ASKED UNTIL IT ANSWERS, within a bound, not once: the daemon skeleton takes
    // its gate BEFORE its socket listens (`daemonMain`: gate → serve), so the new
    // pid above can be read a moment before the replacement accepts a dial, and a
    // single probe at that moment is refused. A wedged kaval never answers, so it
    // still fails here once the bound runs out.
    const deadline = Date.now() + 15_000;
    let probe: KavalProbe | undefined;
    while (probe === undefined) {
      try {
        probe = await Effect.runPromise(probeKavalStatus(p.kavalSocket));
      } catch (refused) {
        if (Date.now() >= deadline) throw refused;
        await sleep(150);
      }
    }
    expect(probe.contractVersion).not.toBeNull();
  }, 360_000);
});

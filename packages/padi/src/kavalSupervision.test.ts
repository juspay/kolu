/**
 * The supervision DECISION core (juspay/kolu#2101 N1) — the truth table behind
 * "how many bad probes before padi recycles its own kaval, and how many recycles
 * before it stops trying".
 *
 * The end-to-end field reproduction (a REAL kaval, SIGSTOP'd, repaired by a real
 * padi) is `kavalComa.daemon.test.ts`. This file pins what that test cannot
 * observe cheaply: the interleaving rule, the transient negative, and the
 * stand-down.
 */
import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import {
  classifyKavalProbe,
  type KavalKillEvidence,
  type KavalObservation,
  type ProbeTiming,
} from "./kavalObservation.ts";
import {
  KAVAL_SUPERVISION_SPEC,
  makeKavalSupervisor,
} from "./kavalSupervision.ts";

const WEDGED: KavalObservation = {
  kind: "wedged",
  err: new Error("timed out"),
};
const UNREACHABLE: KavalObservation = { kind: "unreachable" };
const HEALTHY: KavalObservation = { kind: "healthy" };

const TIMING: ProbeTiming = {
  tookMs: 1,
  deadlineMs: 60_000,
  slowAfterMs: 5_000,
};

function silentLog() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function harness(
  repairImpl: (
    evidence: KavalKillEvidence,
  ) => Effect.Effect<void, unknown> = () => Effect.void,
) {
  const repair = vi.fn(repairImpl);
  const onRecovered = vi.fn();
  const log = silentLog();
  const supervisor = makeKavalSupervisor({ repair, log, onRecovered });
  /** Feed observations with what each probe cost; the default is a fast answer's
   *  timing, overridable per call. */
  const feed = async (
    ...entries: Array<KavalObservation | [KavalObservation, ProbeTiming]>
  ): Promise<void> => {
    for (const entry of entries) {
      const [o, timing] = Array.isArray(entry) ? entry : [entry, TIMING];
      await Effect.runPromise(supervisor.observe(o, timing));
    }
  };
  return { repair, onRecovered, log, feed };
}

describe("classifyKavalProbe — the three verdicts a probe can prove", () => {
  it("a REJECTED probe is `wedged` — the field shape (accepts, then nothing)", () => {
    const err = new Error("timed out after 5000ms");
    expect(classifyKavalProbe({ ok: false, err })).toEqual({
      kind: "wedged",
      err,
    });
  });

  it("a DIAL that found no socket is `unreachable`, not `wedged`", () => {
    // The dial rides `Effect.promise`, so an `ENOENT` arrives as a DEFECT rather
    // than through the probe's own no-listener fold. Same fact, same class — read
    // with the probe's own predicate so the two spellings cannot drift.
    const err = Object.assign(new Error("connect ENOENT"), { code: "ENOENT" });
    expect(classifyKavalProbe({ ok: false, err })).toEqual({
      kind: "unreachable",
    });
  });

  it("an ALL-NULL probe is `unreachable` — the honest 'no listener' fold", () => {
    expect(
      classifyKavalProbe({
        ok: true,
        probe: {
          terminalCount: null,
          buildCommit: null,
          contractVersion: null,
        },
      }),
    ).toEqual({ kind: "unreachable" });
  });

  it("an ANSWERED probe is healthy — including a kaval with zero terminals", () => {
    expect(
      classifyKavalProbe({
        ok: true,
        probe: { terminalCount: 0, buildCommit: null, contractVersion: "4.1" },
      }),
    ).toEqual({ kind: "healthy" });
  });
});

describe("makeKavalSupervisor — a streak, not a blip, is what recycles a daemon", () => {
  it("ONE slow probe triggers nothing (the transient negative)", async () => {
    const { repair, feed } = harness();
    await feed(WEDGED);
    expect(repair).not.toHaveBeenCalled();
  });

  it("recycles at the wedged ceiling, and NOT one probe earlier", async () => {
    const { repair, feed } = harness();
    await feed(WEDGED, WEDGED);
    expect(repair).not.toHaveBeenCalled();
    await feed(WEDGED);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("a healthy probe in the middle of a streak forgives it entirely", async () => {
    const { repair, feed } = harness();
    await feed(WEDGED, WEDGED, HEALTHY, WEDGED, WEDGED);
    expect(repair).not.toHaveBeenCalled();
    await feed(WEDGED);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("`unreachable` has its OWN run — a mixed streak does not recycle early", async () => {
    // The anti-conflation property the ledger exists for: two wedged plus two
    // unreachable is four failures but neither class's ceiling, so a shared
    // counter would have fired here and the ledger must not.
    const { repair, feed } = harness();
    await feed(WEDGED, UNREACHABLE, WEDGED, UNREACHABLE);
    expect(repair).not.toHaveBeenCalled();
  });

  it("a coma that FLAPS between refuse and hang still exhausts", async () => {
    // The interleaving rule stated on the spec: neither failing class resets the
    // other, so a daemon alternating "dial refused" and "accepts then hangs" —
    // the field's own presentation at wake — cannot talk the supervisor out of
    // its verdict. It costs 5 ticks instead of 3; it does not cost the repair.
    const { repair, feed } = harness();
    await feed(WEDGED, UNREACHABLE, WEDGED, UNREACHABLE);
    expect(repair).not.toHaveBeenCalled();
    await feed(WEDGED);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("the decision line carries the evidence, and the repair gets the same object", async () => {
    const { log, repair, feed } = harness();
    await feed(WEDGED, WEDGED, WEDGED);
    expect(log.error).toHaveBeenCalledTimes(1);
    const [ctx, msg] = log.error.mock.calls[0]!;
    expect(ctx).toMatchObject({
      verdict: "wedged",
      run: 3,
      ceiling: 3,
      deadlineMs: TIMING.deadlineMs,
      lastProbeTookMs: TIMING.tookMs,
    });
    expect(msg).toContain("recycling the daemon");
    // The recycle's own lines and the UI say what this decision said.
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0]![0]).toEqual({
      verdict: "wedged",
      run: 3,
      ceiling: 3,
      deadlineMs: TIMING.deadlineMs,
      lastProbeTookMs: TIMING.tookMs,
      lastAnsweredAt: undefined,
      silentForMs: undefined,
    });
  });

  it("the evidence names the last ANSWER, when there was one", async () => {
    const { repair, feed } = harness();
    const before = Date.now();
    await feed(HEALTHY, WEDGED, WEDGED, WEDGED);
    const evidence = repair.mock.calls[0]![0] as KavalKillEvidence;
    expect(evidence.lastAnsweredAt).toBeGreaterThanOrEqual(before);
    expect(evidence.silentForMs).toBeGreaterThanOrEqual(0);
  });

  it("every failed probe is one line, with its run", async () => {
    const { log, feed } = harness();
    await feed(WEDGED, WEDGED);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn.mock.calls[1]![0]).toMatchObject({
      probe: "supervision",
      outcome: "unanswered",
      run: 2,
      ceiling: 3,
      tookMs: TIMING.tookMs,
      deadlineMs: TIMING.deadlineMs,
    });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("a slow answer is a warning; an on-time answer is not", async () => {
    const slow = harness();
    await slow.feed([HEALTHY, { ...TIMING, tookMs: 9_000 }]);
    expect(slow.log.warn).toHaveBeenCalledTimes(1);
    expect(slow.log.warn.mock.calls[0]![0]).toMatchObject({
      outcome: "answered-slow",
      tookMs: 9_000,
    });

    const fast = harness();
    await fast.feed([HEALTHY, { ...TIMING, tookMs: 1 }]);
    expect(fast.log.warn).not.toHaveBeenCalled();
    expect(fast.log.info).not.toHaveBeenCalled();
  });

  it("a cleared streak is said once", async () => {
    const { log, feed } = harness();
    await feed(WEDGED, WEDGED, HEALTHY);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[0]![0]).toMatchObject({
      probe: "supervision",
      outcome: "answered",
      clearedAfterRuns: 2,
    });
  });
});

describe("makeKavalSupervisor — the repair budget", () => {
  /** A kaval that stays comatose: each repair "succeeds" (a fresh daemon
   *  connects) and every probe after it still fails — the exact shape that would
   *  make a naive supervisor loop hot forever. */
  const stayComatose = async (
    feed: (...o: KavalObservation[]) => Promise<void>,
  ) => {
    for (let i = 0; i < 4; i += 1) await feed(WEDGED, WEDGED, WEDGED);
  };

  it("each repair must be EARNED by a fresh streak — the reset rule", async () => {
    const { repair, feed } = harness();
    await feed(WEDGED, WEDGED, WEDGED);
    expect(repair).toHaveBeenCalledTimes(1);
    // The `unrepaired` recording zeroed both failing runs, so the very next
    // wedged probe is run 1, not run 4.
    await feed(WEDGED, WEDGED);
    expect(repair).toHaveBeenCalledTimes(1);
    await feed(WEDGED);
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it("stands down at the repair ceiling instead of respawning forever", async () => {
    const { repair, log, feed } = harness();
    await stayComatose(feed);
    expect(repair).toHaveBeenCalledTimes(
      KAVAL_SUPERVISION_SPEC.unrepaired.ceiling ?? Number.NaN,
    );
    expect(
      log.error.mock.calls.some(([, msg]) =>
        String(msg).includes("standing down"),
      ),
    ).toBe(true);
  });

  it("a healthy probe re-arms the stood-down supervisor", async () => {
    const { repair, feed } = harness();
    await stayComatose(feed);
    const spent = repair.mock.calls.length;
    await feed(HEALTHY);
    await feed(WEDGED, WEDGED, WEDGED);
    expect(repair).toHaveBeenCalledTimes(spent + 1);
  });

  it("a FAILED repair is logged and never rejects out of the supervisor", async () => {
    const boom = new Error("respawn refused");
    const { log, feed } = harness(() => Effect.fail(boom));
    await expect(feed(WEDGED, WEDGED, WEDGED)).resolves.toBeUndefined();
    expect(
      log.error.mock.calls.some(
        ([ctx]) => (ctx as { err?: unknown }).err === boom,
      ),
    ).toBe(true);
  });
});

describe("makeKavalSupervisor — announcing a recovery", () => {
  it("announces only after a probe PROVES the recycled daemon serves", async () => {
    const { onRecovered, feed } = harness();
    await feed(WEDGED, WEDGED, WEDGED);
    // The repair resolved — which proves only that a fresh kaval connected, and
    // connecting is exactly what the comatose one did too.
    expect(onRecovered).not.toHaveBeenCalled();
    await feed(HEALTHY);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    // …and it says WHY the daemon was replaced: this one accepted and answered
    // nothing.
    expect(onRecovered).toHaveBeenCalledWith("no-answer");
  });

  it("names 'not-listening' when the daemon had stopped", async () => {
    const { onRecovered, feed } = harness();
    await feed(UNREACHABLE, UNREACHABLE, UNREACHABLE);
    expect(onRecovered).not.toHaveBeenCalled();
    await feed(HEALTHY);
    expect(onRecovered).toHaveBeenCalledWith("not-listening");
  });

  it("never announces a kaval that was healthy all along", async () => {
    const { onRecovered, feed } = harness();
    await feed(HEALTHY, HEALTHY, WEDGED, HEALTHY);
    expect(onRecovered).not.toHaveBeenCalled();
  });
});

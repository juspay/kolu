/**
 * The ORDERING of every bound on "how long may this link be silent" — pinned,
 * because the docs make claims about it, prose drifts, and an earlier round of
 * those docs got it wrong in a way arithmetic can catch.
 *
 * A connected session leg has NO watchdog: no question it asks the peer can end
 * it. What bounds a silence on it:
 *
 *   1. **ssh's dead-peer policy** (`SshKeepalive`) — the transport's own death,
 *      30s at its defaults, answered by the far ssh daemon. ssh exits and the
 *      connection's `closed` resolves.
 *   2. **The link's keep-alive backstop** — `@kolu/surface` owns it
 *      (`keepAlive.ts`, the canonical account: a ping every 5s, fatal past
 *      `RPC_PING_TIMEOUT_MS` = 60s with no decoded frame, so 60–65s); measured
 *      by `links/stdioPingStall.test.ts`. The link reports its own end and the
 *      connector closes on it (`ClosedInfo`'s `link-ended`).
 *   3. **The provisioning child-lifetime budget** — group-kills a child that
 *      goes quiet. NOT one number: 30s hard deadline for a quick probe, 120s of
 *      child silence for a required build that DOUBLES per expiry to a last
 *      budgeted 960s, and a fixed 600s for the speculative closure copies. ssh
 *      keepalives are protocol traffic and produce no child stdout, so they
 *      never reset any of them. It bounds a child that is not yet a connected
 *      link, so it does not compete with (1)–(2).
 *
 * The browser leg's heartbeat (≈25s at its defaults) is not one of them — it
 * starts a second-connection test and drops nothing by itself — but its verdict
 * still enters the backstop's derivation: twice the slowest default verdict.
 * Sibling of `livenessOrdering.test.ts`, which pins the pre-connected backstop
 * the same way.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_HEARTBEAT_TIMEOUT_MS,
} from "@kolu/surface/heartbeat";
import {
  RPC_PING_FATAL_SILENCE_MS,
  RPC_PING_TIMEOUT_MS,
} from "@kolu/surface/keepAlive";
import { CI_KEEPALIVE } from "./controlDir.testutil";
import {
  DEFAULT_SSH_KEEPALIVE,
  keepaliveToleranceS,
  MAX_SSH_KEEPALIVE_TOLERANCE_S,
} from "./keepalive";
import {
  makeStepBudget,
  PROVISION_COPY_SILENCE_MS,
  PROVISION_PROBE_DEADLINE_MS,
  PROVISION_STEP_MAX_EXPIRIES,
  PROVISION_STEP_SILENCE_BASE_MS,
} from "./nixCopy";

/** Wall time before ssh calls the peer dead. The product is derived by
 *  `keepaliveToleranceS` — the same one the bound checks and both error
 *  messages print — so this test cannot drift from the value it is comparing. */
const keepaliveVerdictMs = (k: {
  readonly intervalS: number;
  readonly countMax: number;
}): number => keepaliveToleranceS(k) * 1_000;

/** The browser heartbeat's worst-case verdict at its defaults (interval +
 *  timeout) — the number every doc sentence quotes. */
const defaultHeartbeatMs =
  DEFAULT_HEARTBEAT_INTERVAL_MS + DEFAULT_HEARTBEAT_TIMEOUT_MS;

describe("what actually ends a CONNECTED link", () => {
  it("is ssh's dead-peer check, then the link's own keep-alive backstop", () => {
    // The ordering on a session leg: ssh keepalive < backstop. The backstop's
    // EARLIEST death (just past the timeout) is above ssh's default verdict,
    // so a host that vanished silently is ended by ssh first.
    expect(keepaliveVerdictMs(DEFAULT_SSH_KEEPALIVE)).toBeLessThan(
      RPC_PING_TIMEOUT_MS,
    );
    // The derivation `keepAlive.ts` states: twice the slowest default verdict
    // (the browser heartbeat's, or ssh's).
    expect(RPC_PING_TIMEOUT_MS).toBe(
      2 *
        Math.max(defaultHeartbeatMs, keepaliveVerdictMs(DEFAULT_SSH_KEEPALIVE)),
    );
    // The loosest ssh policy a consumer may state does not lengthen a
    // CONNECTED link's life past the backstop; it only bounds the transport.
    expect(RPC_PING_FATAL_SILENCE_MS).toBeLessThan(
      MAX_SSH_KEEPALIVE_TOLERANCE_S * 1_000,
    );
    // The concrete numbers the docs quote, so a re-tune has to update all three.
    expect(defaultHeartbeatMs).toBe(25_000);
    expect(keepaliveVerdictMs(DEFAULT_SSH_KEEPALIVE)).toBe(30_000);
    expect(RPC_PING_FATAL_SILENCE_MS).toBe(65_000);
  });
});

describe("what bounds a silence during PROVISIONING", () => {
  it("is the child's lifetime budget, not the ssh policy", () => {
    // ssh keepalives ride the protocol layer and produce no child stdout, so
    // they never reset any of these budgets: a blip during a required build is
    // group-killed at 120s however long the ssh policy would have waited.
    expect(PROVISION_STEP_SILENCE_BASE_MS).toBe(120_000);
    expect(keepaliveVerdictMs(CI_KEEPALIVE)).toBe(300_000);
    expect(PROVISION_STEP_SILENCE_BASE_MS).toBeLessThan(
      keepaliveVerdictMs(CI_KEEPALIVE),
    );
  });

  it("is 120s only INITIALLY — the required build's budget escalates", () => {
    // The docs must not print 120s as a standing cliff. `makeStepBudget` grants
    // `base × 2^expiries`, so a step already killed once gets 240s, then 480s,
    // with 960s the last budgeted silence before it turns terminal. A raised ssh
    // tolerance is therefore inert only past the CURRENT grant, not past 120s.
    const budget = makeStepBudget(
      PROVISION_STEP_SILENCE_BASE_MS,
      PROVISION_STEP_MAX_EXPIRIES,
    );
    const granted: number[] = [];
    for (let i = 0; i < PROVISION_STEP_MAX_EXPIRIES; i += 1) {
      const policy = budget.policy();
      // The escalating steps are `progress-liveness`; the quick probes are the
      // other kind (a hard deadline), asserted separately below.
      if (policy.kind !== "progress-liveness")
        throw new Error(`unexpected policy kind: ${policy.kind}`);
      granted.push(policy.silenceMs);
      budget.recordExpiry();
    }
    expect(granted).toEqual([120_000, 240_000, 480_000, 960_000]);
    // A CI policy the docs print (300s) outlives the FIRST grant and not the
    // later ones — which is exactly why "past 120s is inert" was false.
    expect(keepaliveVerdictMs(CI_KEEPALIVE)).toBeGreaterThan(
      granted[0] as number,
    );
    expect(keepaliveVerdictMs(CI_KEEPALIVE)).toBeLessThan(granted[3] as number);
    // Even the escalated ceiling is a bound on the CHILD, not on ssh — and the
    // ssh ceiling sits above it, so no policy is refused for being longer.
    expect(MAX_SSH_KEEPALIVE_TOLERANCE_S * 1_000).toBeGreaterThan(
      granted[3] as number,
    );
  });

  it("gives the SPECULATIVE copies their own fixed budget, not the build's", () => {
    // The copies charge no expiry, so they must not inherit the build's doubled
    // allowance — they run under one flat number that never escalates. Looser
    // than the build's base and tighter than its ceiling, which is the whole
    // reason the docs cannot describe "the provisioning budget" as one value.
    expect(PROVISION_COPY_SILENCE_MS).toBe(600_000);
    expect(PROVISION_COPY_SILENCE_MS).toBeGreaterThan(
      PROVISION_STEP_SILENCE_BASE_MS,
    );
    expect(PROVISION_COPY_SILENCE_MS).toBeLessThan(
      PROVISION_STEP_SILENCE_BASE_MS * 2 ** (PROVISION_STEP_MAX_EXPIRIES - 1),
    );
  });

  it("bounds the QUICK probes by wall clock, well under any of those", () => {
    // The third distinct number: a hard deadline, not a silence budget. A raised
    // ssh tolerance is inert past THIS for an arch probe or a warm validity
    // check — 30s, long before either provisioning number.
    expect(PROVISION_PROBE_DEADLINE_MS).toBe(30_000);
    expect(PROVISION_PROBE_DEADLINE_MS).toBeLessThan(
      PROVISION_STEP_SILENCE_BASE_MS,
    );
  });
});

describe("what the ssh keepalive DOES bound", () => {
  it("is the transport's own death — a window the caller states and pays for", () => {
    // The one honest reading of the option: symmetric cost. Whatever silence a
    // policy tolerates on a slow peer, it also spends parked on a dead one
    // before the reconnect loop can retry.
    expect(keepaliveVerdictMs(CI_KEEPALIVE)).toBeGreaterThan(
      keepaliveVerdictMs(DEFAULT_SSH_KEEPALIVE),
    );
    // And the ceiling is a ceiling on going UNNOTICED, not a survival promise.
    expect(MAX_SSH_KEEPALIVE_TOLERANCE_S).toBe(3_600);
  });
});

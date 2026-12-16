/**
 * What ends a CONNECTED session link — and what does not.
 *
 * A connected link ends when, and only when, its `closed` resolves (the child
 * exits, the socket closes, ssh's own dead-peer check gives up, or the link
 * ends itself at its keep-alive backstop) or a caller asks. A peer that is
 * alive but slow to answer one question is none of those:
 *
 *   T1. A living peer silent for 30 s, then answering, keeps its link — no
 *       kill, no respawn, the phase never leaves `connected`.
 *   T2. A peer that is really gone — it greeted, then never sent another byte
 *       while its pipe stayed open — is ended by the link's own keep-alive,
 *       60–65 s after the last frame. The link reports that end, the
 *       connector resolves `closed` with it and kills the child, and the
 *       session redials.
 *
 * Mocks `node:child_process` + `nixCopy` (same approach as `recheck.test.ts`)
 * so no real ssh / remote-store Nix command runs. The bytes are real: a real
 * served surface over a loopback pair, read by the real stdio link.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as breathe } from "node:timers/promises";
import { defineSurface } from "@kolu/surface/define";
import { SurfaceStdioTransportClosed } from "@kolu/surface/errors";
import { writeStdioReadiness } from "@kolu/surface/links/readiness";
import { createLoopbackPair, stallLoopback } from "@kolu/surface/loopback";
import { serveOverStdio } from "@kolu/surface/peer-server";
import { implementSurface, inMemoryStore } from "@kolu/surface/server";
import { Effect, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { directAgentDerivation } from "./agentDerivation";
import { TEST_BINARY_CACHE } from "./agentDerivation.testutil";
import { provisionAgent } from "./nixCopy";
import { type ClosedInfo, type Connector, makeSession } from "./session";
import { type AgentClient, type SshProv, sshConnector } from "./sshConnector";

vi.mock("./nixCopy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./nixCopy")>()),
  provisionAgent: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

// A minimal real surface — `defineSurface` injects `system.live`, and
// `implementSurface` auto-answers it.
const surface = defineSurface({
  cells: {
    v: { schema: Schema.Struct({ n: Schema.Number }), default: { n: 0 } },
  },
});

const LIVE_TAG = "surface/system/live";

/** A child serving the real surface over a loopback pair — it ANSWERS — and
 *  stays alive until killed. `stall()` corks both directions: nothing is
 *  destroyed, no FIN is sent; the peer is alive and silent. */
function healthyChild() {
  const pair = createLoopbackPair();
  const { group, handlers } = implementSurface(surface, {
    cells: { v: { store: inMemoryStore({ n: 0 }) } },
  });
  void serveOverStdio({ group, handlers, transport: pair.server });
  writeStdioReadiness(pair.server.write, { verdict: "ready" });
  const child = new EventEmitter() as unknown as Record<string, unknown>;
  child.stdin = pair.client.write;
  child.stdout = pair.client.read;
  child.stderr = new PassThrough();
  const kill = vi.fn(() => {
    pair.server.write.end();
    (child as unknown as EventEmitter).emit("exit", null, "SIGTERM");
    return true;
  });
  child.kill = kill;
  return { child, kill, stalls: stallLoopback(pair) };
}

/** A child whose pipe is UP (stdout open, never exits) but which never sends
 *  another byte after its greeting — a peer that is gone while its transport
 *  is not. `kill` emits the `exit` the reconnect loop waits on. */
function wedgedChild(opts?: { strayLineAfterBanner?: boolean }) {
  const child = new EventEmitter() as unknown as Record<string, unknown>;
  child.stdin = new PassThrough(); // requests buffer; nobody reads them
  const stdout = new PassThrough(); // open, but nothing is ever written back
  child.stdout = stdout;
  child.stderr = new PassThrough();
  writeStdioReadiness(stdout, { verdict: "ready" });
  // A stray write to stdout straight after the banner: it is already waiting
  // when the connector builds its link.
  if (opts?.strayLineAfterBanner) stdout.write("a stray log line\n");
  const kill = vi.fn(() => {
    (child as unknown as EventEmitter).emit("exit", null, "SIGTERM");
    return true;
  });
  child.kill = kill;
  return { child, kill };
}

/** The ssh connector under test, wrapped so a test can read what each
 *  connection's `closed` resolved with. */
function observedConnector(
  closes: ClosedInfo[],
): Connector<AgentClient, SshProv> {
  const inner = sshConnector({
    surface,
    host: "testhost",
    binary: "agent",
    localEnv: {},
    resolveDrvPath: () =>
      Promise.resolve(
        directAgentDerivation("/nix/store/x-agent.drv", TEST_BINARY_CACHE),
      ),
  });
  return async (ctx) => {
    const connection = await inner(ctx);
    void connection.closed.then((info) => closes.push(info));
    return connection;
  };
}

function buildSession(
  closes: ClosedInfo[] = [],
  extra: Record<string, unknown> = {},
) {
  return makeSession<AgentClient, SshProv>({
    initialConnection: "probing",
    connectOnce: observedConnector(closes),
    reconnectDelayMs: 50,
    label: "testhost",
    ...extra,
  });
}

/** Walk the virtual clock, a second at a time, with a real breath between
 *  steps so bytes in flight (pongs included) are read before the next tick. */
async function pass(ms: number): Promise<void> {
  for (let walked = 0; walked < ms; walked += 1_000) {
    await vi.advanceTimersByTimeAsync(1_000);
    await breathe(2);
  }
}

describe("a connected session link", () => {
  beforeEach(() => {
    // Fake BOTH clocks: the heartbeat compares `Date.now` with
    // `performance.now` to detect a suspended laptop, and a fake that moved
    // only one would read the gap as a suspension and never reach a verdict.
    // `setImmediate` stays real so the bytes and Effect's own pinger run as in
    // production.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
        "performance",
      ],
    });
    vi.mocked(provisionAgent).mockResolvedValue({
      ok: true,
      agentPath: "/nix/store/x-agent",
    } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("T1: a living peer slow to answer keeps its link", async () => {
    const kills: Array<ReturnType<typeof vi.fn>> = [];
    let stalls: { stall(): void; resume(): void } | undefined;
    vi.mocked(spawn).mockImplementation(() => {
      const made = healthyChild();
      kills.push(made.kill);
      stalls = made.stalls;
      return made.child as never;
    });
    const session = buildSession();
    const phases: string[] = [];
    const unsub = session.onState((s) => {
      phases.push(s.phase);
    });
    session.pin().catch(() => {});
    await pass(1_000);
    session.markConnected();
    expect(session.currentState().phase).toBe("connected");

    const roundTrip = () => {
      const dispatch = session.currentDispatch?.();
      if (!dispatch) throw new Error("no current dispatch");
      return Effect.runPromise(dispatch.unary(LIVE_TAG, {}));
    };
    await expect(roundTrip()).resolves.toBeDefined();

    // The peer goes quiet: alive, busy, saying nothing either way.
    const seenBefore = phases.length;
    stalls?.stall();
    await pass(30_000);
    stalls?.resume();
    await pass(2_000);

    expect(kills[0]).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(phases.slice(seenBefore).every((p) => p === "connected")).toBe(true);
    expect(session.currentState().phase).toBe("connected");
    const after = roundTrip();
    await pass(1_000);
    await expect(after).resolves.toBeDefined();

    unsub();
    session.destroy();
  });

  it("T2: a peer that is really gone is ended by the link's own keep-alive, and the session redials", async () => {
    const kills: Array<ReturnType<typeof vi.fn>> = [];
    vi.mocked(spawn).mockImplementation(() => {
      const { child, kill } = wedgedChild();
      kills.push(kill);
      return child as never;
    });
    const closes: ClosedInfo[] = [];
    const session = buildSession(closes);
    const phases: string[] = [];
    const unsub = session.onState((s) => {
      phases.push(s.phase);
    });
    session.pin().catch(() => {});
    await pass(1_000);
    expect(session.currentState().phase).toBe("connecting");
    session.markConnected();
    expect(session.currentState().phase).toBe("connected");
    const seenBefore = phases.length;
    // One call left waiting on the link: when the link ends itself it must be
    // told why — not that its owner disposed the link.
    const dispatch = session.currentDispatch?.();
    if (!dispatch) throw new Error("no current dispatch");
    let parkedFailure: unknown;
    void Effect.runPromise(Effect.flip(dispatch.unary(LIVE_TAG, {}))).then(
      (failure) => {
        parkedFailure = failure;
      },
    );

    // Silence below the keep-alive's timeout is not an end.
    await pass(59_000);
    expect(kills[0]).not.toHaveBeenCalled();
    expect(session.currentState().phase).toBe("connected");
    expect(closes).toEqual([]);

    // By the backstop's worst case, the link has ended itself, said so, and
    // the connector has closed the connection with that cause and killed the
    // child — no ssh process is left behind it.
    await pass(7_000);
    expect(closes).toEqual([
      { kind: "link-ended", death: "keepAliveUnanswered" },
    ]);
    expect(kills[0]).toHaveBeenCalledTimes(1);
    expect(phases.slice(seenBefore)).toContain("disconnected");
    expect(parkedFailure).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((parkedFailure as SurfaceStdioTransportClosed).death).toBe(
      "keepAliveUnanswered",
    );

    // …and the session redials after its backoff.
    await pass(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);

    unsub();
    session.destroy();
  });

  it("a stray line straight after the banner closes the connection as link-ended and kills the child, with nothing logged", async () => {
    const kills: Array<ReturnType<typeof vi.fn>> = [];
    vi.mocked(spawn).mockImplementation(() => {
      const { child, kill } = wedgedChild({
        strayLineAfterBanner: kills.length === 0,
      });
      kills.push(kill);
      return child as never;
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const closes: ClosedInfo[] = [];
      const session = buildSession(closes);
      session.pin().catch(() => {});
      await pass(2_000);
      expect(closes[0]).toEqual({
        kind: "link-ended",
        death: "undecodableFrame",
      });
      expect(kills[0]).toHaveBeenCalledTimes(1);
      expect(logged).not.toHaveBeenCalled();
      session.destroy();
    } finally {
      logged.mockRestore();
    }
  });

  it("markConnected is idempotent — a second call (a consumer that marks on the hello AND on the first folded frame) is a no-op", async () => {
    // W3.1's remote padi arm marks connected on the successful control-core hello (to
    // reset the give-up budget so a deliberate drain-exit isn't counted as a connect
    // failure), and reServeSurface ALSO marks on the first folded frame — so
    // markConnected fires from two sites per spawn. Pin that the second call is a
    // no-op: exactly ONE `connected` transition (so the give-up budget refill and
    // the identity/clock polls happen once, never twice).
    vi.mocked(spawn).mockImplementation(() => healthyChild().child as never);
    const session = buildSession();
    session.pin().catch(() => {});
    await vi.advanceTimersByTimeAsync(1);
    expect(session.currentState().phase).toBe("connecting");

    // Count genuine connecting→connected TRANSITIONS (a non-connected prior flipping
    // to connected), not raw connected frames: the async `system.identity` probe lands
    // AFTER the first markConnected and republishes the state (a connected→connected
    // frame, no transition) to wake onState consumers, so a raw connected-frame count
    // would over-count that republish and mask the idempotence this test pins.
    let connectedTransitions = 0;
    let prevConnection: string | null = null;
    const unsub = session.onState((s) => {
      if (s.phase === "connected" && prevConnection !== "connected")
        connectedTransitions++;
      prevConnection = s.phase;
    });

    session.markConnected(); // site 1 — the hello path: connecting → connected
    await vi.advanceTimersByTimeAsync(0); // flush the state-cell delivery
    expect(session.currentState().phase).toBe("connected");
    session.markConnected(); // site 2 — the first-frame call: guard makes it a no-op
    await vi.advanceTimersByTimeAsync(0);
    expect(session.currentState().phase).toBe("connected");

    expect(connectedTransitions).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(1);

    unsub();
    session.destroy();
  });
});

/**
 * What ends a CONNECTED session link — and what does not.
 *
 * A connected link ends when, and only when, its `closed` resolves (the child
 * exits, the socket closes, ssh's own dead-peer check gives up, or the link
 * ends itself at its keep-alive backstop) or a caller asks.
 *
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
import { writeStdioReadiness } from "@kolu/surface/links/readiness";
import { Schema } from "effect";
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

/** A child whose pipe is UP (stdout open, never exits) but which never sends
 *  another byte after its greeting — a peer that is gone while its transport
 *  is not. `kill` emits the `exit` the reconnect loop waits on. */
function wedgedChild() {
  const child = new EventEmitter() as unknown as Record<string, unknown>;
  child.stdin = new PassThrough(); // requests buffer; nobody reads them
  const stdout = new PassThrough(); // open, but nothing is ever written back
  child.stdout = stdout;
  child.stderr = new PassThrough();
  writeStdioReadiness(stdout, { verdict: "ready" });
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

  it("T2: a peer that is really gone is ended by the link's own keep-alive, and the session redials", async () => {
    const kills: Array<ReturnType<typeof vi.fn>> = [];
    vi.mocked(spawn).mockImplementation(() => {
      const { child, kill } = wedgedChild();
      kills.push(kill);
      return child as never;
    });
    const closes: ClosedInfo[] = [];
    const session = buildSession(closes, { liveness: false });
    const phases: string[] = [];
    const unsub = session.onState((s) => {
      phases.push(s.phase);
    });
    session.pin().catch(() => {});
    await pass(1_000);
    expect(session.currentState().phase).toBe("connecting");
    // Marking connected is what sends the session's own first requests (its
    // identity and clock polls), and the first request is what starts the
    // link's run and so its keep-alive. The test sends none of its own.
    session.markConnected();
    expect(session.currentState().phase).toBe("connected");
    const seenBefore = phases.length;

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

    // …and the session redials after its backoff.
    await pass(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);

    unsub();
    session.destroy();
  });
});

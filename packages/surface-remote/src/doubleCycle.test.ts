/**
 * One wedged peer, ONE force-cycle.
 *
 * The liveness watchdog's probe is a round-trip in flight. When it times out the
 * session force-cycles the link, and cycling means `recheck()` → `teardown()` —
 * which fails that very probe with the leg's own death (`death: "disposed"`).
 * The probe handler reads a dead transport as "the link is gone, cycle it", so
 * without a guard the session's own teardown answers its own probe and cycles a
 * second time, logging a reason that is not true: the link did not die of its
 * own accord, we closed it.
 *
 * The peer here greets and then answers nothing — the incident's shape — and its
 * child's `exit` arrives AFTER `kill()` returns, as a real child's does, so the
 * window between teardown and the close being handled is open exactly as long as
 * it is in production. One wedge must produce one cycle and one reason.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as breathe } from "node:timers/promises";
import { defineSurface } from "@kolu/surface/define";
import { writeStdioReadiness } from "@kolu/surface/links/readiness";
import { createLoopbackPair } from "@kolu/surface/loopback";
import { Schema } from "effect";
import { expect, it, vi } from "vitest";
import { directAgentDerivation } from "./agentDerivation";
import { TEST_BINARY_CACHE } from "./agentDerivation.testutil";
import { provisionAgent } from "./nixCopy";
import { makeSession } from "./session";
import { type AgentClient, type SshProv, sshConnector } from "./sshConnector";

vi.mock("./nixCopy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./nixCopy")>()),
  provisionAgent: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const surface = defineSurface({
  streams: {
    tick: {
      inputSchema: Schema.Struct({}),
      outputSchema: Schema.Struct({ n: Schema.Number }),
    },
  },
});

it("force-cycles a wedged link ONCE, for the reason that is true", async () => {
  vi.mocked(provisionAgent).mockResolvedValue({
    ok: true,
    agentPath: "/nix/store/deadbeef-agent",
  } as never);
  vi.mocked(spawn).mockImplementation(() => {
    // A WEDGED peer: greets, then answers nothing at all.
    const pair = createLoopbackPair();
    writeStdioReadiness(pair.server.write, { verdict: "ready" });
    const child = new EventEmitter() as unknown as Record<string, unknown>;
    child.stdin = pair.client.write;
    child.stdout = pair.client.read;
    child.stderr = new PassThrough();
    let dead = false;
    child.kill = () => {
      if (dead) return true;
      dead = true;
      // A real child's exit arrives later, never inside `kill`.
      setTimeout(() => {
        pair.server.write.end();
        (child as unknown as EventEmitter).emit("exit", null, "SIGTERM");
      }, 30);
      return true;
    };
    return child as never;
  });
  const lines: string[] = [];
  const session = makeSession<AgentClient, SshProv>({
    initialConnection: "probing",
    connectOnce: sshConnector({
      surface,
      host: "testhost",
      binary: "agent",
      localEnv: {},
      resolveDrvPath: () =>
        Promise.resolve(
          directAgentDerivation(
            "/nix/store/deadbeef-agent.drv",
            TEST_BINARY_CACHE,
          ),
        ),
    }),
    // Far past the test's own window: the point is the FIRST cycle's shape, not
    // what the redial does afterwards.
    reconnectDelayMs: 100_000,
    liveness: { intervalMs: 50, timeoutMs: 100 },
    label: "testhost",
  });
  session.onState((st) => {
    for (const e of st.log) if (!lines.includes(e.line)) lines.push(e.line);
  });
  session.pin().catch(() => {});
  await breathe(50);
  session.markConnected();
  await breathe(1_000);
  session.destroy();

  const cycling = lines.filter((l) => /force-cycling/.test(l));
  expect(cycling).toEqual([
    "liveness probe timed out — remote wedged, force-cycling the link",
  ]);
  // The teardown's own rejection must never be read as a dead link.
  expect(lines.filter((l) => /dead transport/.test(l))).toEqual([]);
});

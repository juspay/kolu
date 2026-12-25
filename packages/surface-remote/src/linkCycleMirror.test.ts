/**
 * A STANDING READ OF A RE-SERVED HOST, ACROSS A LINK THAT GOES AND COMES BACK.
 *
 * The reader under test has the shape of the Conductor's watch (`kolu-server`'s
 * `conductor/watcher.ts` over `kolu-mcp`'s `overConnectedHosts`): it holds
 * nothing while the host is not `connected`, and each time it is, opens two
 * cells, one collection key per watched terminal and one input-keyed VALUE
 * stream, merged. What it reads is the per-host MIRROR (`reServeSurface`),
 * never the far end.
 *
 * Everything between the reader and the far end is the real thing — the
 * session, the ssh connector (over a mocked child), the wire link, the pump,
 * the mirror, the hold-open relay. Only the far end is a toy surface.
 *
 * TWO WAYS A LINK GOES, and they must be the same thing to a reader:
 *
 *   - it DIES by itself (the child exits) — in-flight streams FAIL with the
 *     leg's transport error, the hold-open relay rebinds, the reader reads on;
 *   - kolu CYCLES it on purpose (`session.recheck()`, the path that narrates
 *     `rechecking link after wake/network change — cycled the link`) — the
 *     link's scope is closed under its in-flight streams. That used to
 *     INTERRUPT them, and an interrupt is not a failure: the relay did not
 *     rebind and handed the interrupt to its own reader, whose fiber ended
 *     with nothing said, taking whatever was merged with it. The link now
 *     FAILS them with its disposed error (`@kolu/surface`'s `openWireLink`),
 *     so this arm reads on exactly as the first does.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { buildSurfaceFace } from "@kolu/surface/client";
import { defineSurface } from "@kolu/surface/define";
import { directDispatch } from "@kolu/surface/links/direct";
import { writeStdioReadiness } from "@kolu/surface/links/readiness";
import { createLoopbackPair } from "@kolu/surface/loopback";
import { serveOverStdio } from "@kolu/surface/peer-server";
import { implementSurface } from "@kolu/surface/server";
import { Cause, Effect, Exit, Queue, Schema, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { directAgentDerivation } from "./agentDerivation";
import { TEST_BINARY_CACHE } from "./agentDerivation.testutil";
import { provisionAgent } from "./nixCopy";
import type { RelayPolicy } from "./relayStream";
import { reServeSurface } from "./reServeSurface";
import { makeSession } from "./session";
import { type AgentClient, type SshProv, sshConnector } from "./sshConnector";

vi.mock("./nixCopy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./nixCopy")>()),
  provisionAgent: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

/** padi in miniature: a fold (`urgency`), a census (`roster`), a record per
 *  terminal, and one input-keyed value stream (a branch's pull request). */
const hostSurface = defineSurface({
  cells: {
    urgency: { schema: Schema.Number, default: 0 },
    roster: { schema: Schema.Array(Schema.String), default: [] },
  },
  collections: {
    terminals: {
      keySchema: Schema.String,
      schema: Schema.Struct({ agent: Schema.String }),
    },
  },
  streams: {
    pullRequest: {
      inputSchema: Schema.Struct({ branch: Schema.String }),
      outputSchema: Schema.Number,
    },
  },
});

const hostPolicy = {
  urgency: "value",
  roster: "value",
  terminals: "value",
  pullRequest: "value",
} as const satisfies RelayPolicy;

/** The mirror's face, as a reader dials it. */
interface HostFace {
  readonly surface: {
    readonly urgency: { get: () => Stream.Stream<number, unknown> };
    readonly roster: { get: () => Stream.Stream<readonly string[], unknown> };
    readonly terminals: {
      get: (i: { key: string }) => Stream.Stream<{ agent: string }, unknown>;
    };
    readonly pullRequest: {
      get: (i: { branch: string }) => Stream.Stream<number, unknown>;
    };
  };
}

/** One frame off one member of a leg, before it is folded into a view. */
type Frame =
  | { readonly kind: "urgency"; readonly value: number }
  | { readonly kind: "roster"; readonly value: readonly string[] }
  | { readonly kind: "record"; readonly id: string; readonly agent: string }
  | { readonly kind: "pr"; readonly value: number };

/** Everything a leg has read so far. */
interface View {
  readonly urgency: number;
  readonly roster: readonly string[];
  readonly records: Readonly<Record<string, string>>;
  readonly pr: number | null;
}

/** How the reader's fiber stands: still reading, or how it ended. */
type Standing = "reading" | "ended" | "interrupted" | "failed";

/** Real wall-clock, deliberately: the session, the wire link and the mirror
 *  run on Effect's own scheduler and Node streams, which fake timers do not
 *  drive. Every wait below is for a CONDITION, bounded by a deadline. */
async function waitUntil(
  check: () => boolean,
  what: () => string,
  deadlineMs = 3_000,
): Promise<void> {
  const until = Date.now() + deadlineMs;
  for (;;) {
    if (check()) return;
    if (Date.now() > until) {
      throw new Error(`${what()} did not hold within ${deadlineMs}ms`);
    }
    await sleep(2);
  }
}

/** THE FAR END — one authority that outlives every link to it, as a padi
 *  outlives an ssh hop. Each spawned child serves it over a fresh pair. */
function farEnd() {
  let urgency = 1;
  let roster: readonly string[] = ["a"];
  const terminals = new Map<string, { agent: string }>([
    ["a", { agent: "omp" }],
  ]);
  const runtime = implementSurface(hostSurface, {
    cells: {
      urgency: {
        store: {
          get: () => urgency,
          set: (v: number) => {
            urgency = v;
          },
        },
      },
      roster: {
        store: {
          get: () => roster,
          set: (v: readonly string[]) => {
            roster = v;
          },
        },
      },
    },
    collections: {
      terminals: {
        readAll: () => terminals,
        upsert: (k, v) => {
          terminals.set(k, v);
        },
        remove: (k) => {
          terminals.delete(k);
        },
      },
    },
    streams: {
      pullRequest: {
        source: () => Stream.concat(Stream.make(7), Stream.never),
      },
    },
  });
  /** `kill()` of each child spawned so far — what ends a link from outside. */
  const kills: Array<() => void> = [];
  const spawnChild = (): unknown => {
    const pair = createLoopbackPair();
    void serveOverStdio({
      group: runtime.group,
      handlers: runtime.handlers,
      transport: pair.server,
    });
    writeStdioReadiness(pair.server.write, { verdict: "ready" });
    const child = new EventEmitter() as unknown as Record<string, unknown>;
    child.stdin = pair.client.write;
    child.stdout = pair.client.read;
    child.stderr = new PassThrough();
    const kill = (): boolean => {
      pair.server.write.end();
      (child as unknown as EventEmitter).emit("exit", null, "SIGTERM");
      return true;
    };
    child.kill = kill;
    kills.push(kill);
    return child;
  };
  return { ctx: runtime.ctx, kills, spawnChild };
}

/** One host, re-served, with a watch-shaped reader standing on it. */
async function watchedHost() {
  const far = farEnd();
  vi.mocked(spawn).mockImplementation(() => far.spawnChild() as never);
  const session = makeSession<AgentClient, SshProv>({
    initialConnection: "probing",
    connectOnce: sshConnector({
      surface: hostSurface,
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
    reconnectDelayMs: 10,
    label: "testhost",
  });
  const served = reServeSurface({
    source: hostSurface,
    policy: hostPolicy,
    session,
  });
  // kolu-server holds a host's link open whoever is looking (`index.ts`).
  session.pin().catch(() => {});
  const face = buildSurfaceFace(
    hostSurface,
    directDispatch(served as never),
  ) as unknown as HostFace;

  let watched: readonly string[] = ["a"];
  let rescope: () => void = () => {};
  /** `connected` or not, now and on every move — and again, unconditionally,
   *  when the scope moves (a terminal joined). */
  const moves = Stream.callback<boolean>((queue) =>
    Effect.gen(function* () {
      let last: boolean | null = null;
      const push = (): void => {
        const now = session.currentState().phase === "connected";
        if (now === last) return;
        last = now;
        Queue.offerUnsafe(queue, now);
      };
      rescope = () => {
        last = null;
        push();
      };
      const off = session.onState(push);
      yield* Effect.addFinalizer(() => Effect.sync(off));
    }),
  );
  const views: View[] = [];
  const legs = Stream.switchMap(moves, (connected) => {
    if (!connected) return Stream.empty;
    const members: Stream.Stream<Frame, unknown>[] = [
      Stream.map(
        face.surface.urgency.get(),
        (value): Frame => ({ kind: "urgency", value }),
      ),
      Stream.map(
        face.surface.roster.get(),
        (value): Frame => ({ kind: "roster", value }),
      ),
      ...watched.map((id) =>
        Stream.map(
          face.surface.terminals.get({ key: id }),
          (record): Frame => ({ kind: "record", id, agent: record.agent }),
        ),
      ),
      Stream.map(
        face.surface.pullRequest.get({ branch: "main" }),
        (value): Frame => ({ kind: "pr", value }),
      ),
    ];
    return Stream.mapAccum(
      Stream.mergeAll(members, { concurrency: "unbounded" }),
      (): {
        urgency: number | null;
        roster: readonly string[] | null;
        records: Record<string, string>;
        pr: number | null;
      } => ({ urgency: null, roster: null, records: {}, pr: null }),
      (at, frame) => {
        if (frame.kind === "urgency") at.urgency = frame.value;
        else if (frame.kind === "roster") at.roster = frame.value;
        else if (frame.kind === "record") at.records[frame.id] = frame.agent;
        else at.pr = frame.value;
        if (at.urgency === null || at.roster === null) return [at, []] as const;
        const view: View = {
          urgency: at.urgency,
          roster: at.roster,
          records: { ...at.records },
          pr: at.pr,
        };
        return [at, [view]] as const;
      },
    );
  });
  let standing: Standing = "reading";
  const fiber = Effect.runFork(
    Stream.runForEach(legs, (view) =>
      Effect.sync(() => {
        views.push(view);
      }),
    ),
  );
  let closing = false;
  fiber.addObserver((exit) => {
    if (closing) return;
    standing = Exit.isSuccess(exit)
      ? "ended"
      : Cause.hasInterruptsOnly(exit.cause)
        ? "interrupted"
        : "failed";
  });
  const latest = (): View | undefined => views.at(-1);
  const said = (what: string) => (): string =>
    `${what} (the reader is ${standing}, the session ${session.currentState().phase}, last view ${JSON.stringify(latest())})`;

  await waitUntil(
    () =>
      latest()?.urgency === 1 &&
      latest()?.records["a"] === "omp" &&
      latest()?.pr === 7,
    said("the first reading of the host"),
  );

  return {
    far,
    session,
    latest,
    said,
    standing: (): Standing => standing,
    /** A terminal joined the watch: re-open the legs for the new list. */
    watch: (ids: readonly string[]): void => {
      watched = ids;
      rescope();
    },
    close: async (): Promise<void> => {
      closing = true;
      fiber.interruptUnsafe();
      session.destroy();
      await served.close();
    },
  };
}

/** The link goes and comes back, `how`; meanwhile an agent stops on the far
 *  end, and afterwards a terminal is created there and joins the watch. The
 *  reader must end up having read all of it. */
async function readsOnAcross(how: "dies" | "cycled"): Promise<void> {
  const host = await watchedHost();
  try {
    if (how === "dies") host.far.kills[0]?.();
    else host.session.recheck();
    await waitUntil(
      () => host.session.currentState().phase !== "connected",
      host.said("the session noticing its link went"),
    );
    // An agent stops WHILE the link is down: no edge will ever carry it.
    host.far.ctx.cells.urgency.set(2);
    await waitUntil(
      () => host.session.currentState().phase === "connected",
      host.said("the session reconnecting"),
    );

    await waitUntil(
      () => host.latest()?.urgency === 2,
      host.said("a reading of what moved while the link was down"),
    );
    host.far.ctx.cells.urgency.set(3);
    await waitUntil(
      () => host.latest()?.urgency === 3,
      host.said("a reading of a change made after the reconnect"),
    );

    host.far.ctx.collections.terminals.upsert("b", { agent: "omp" });
    host.far.ctx.cells.roster.set(["a", "b"]);
    host.watch(["a", "b"]);
    await waitUntil(
      () =>
        host.latest()?.records["b"] === "omp" &&
        host.latest()?.roster.includes("b") === true,
      host.said("a reading of the terminal created after the reconnect"),
    );
    expect(host.standing()).toBe("reading");
  } finally {
    await host.close();
  }
}

describe("a standing read of a re-served host, across a link that goes and comes back", () => {
  beforeEach(() => {
    vi.mocked(provisionAgent).mockResolvedValue({
      ok: true,
      agentPath: "/nix/store/deadbeef-agent",
    } as never);
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reads on after the link DIES by itself", async () => {
    await readsOnAcross("dies");
  }, 20_000);

  it("reads on after kolu CYCLES the link on purpose (recheck)", async () => {
    await readsOnAcross("cycled");
  }, 20_000);
});

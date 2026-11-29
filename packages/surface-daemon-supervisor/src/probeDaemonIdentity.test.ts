import { mkdtempSync } from "node:fs";
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@kolu/log/loggerStubs.testutil";
import { controlCoreFragment, controlCoreSurface } from "@kolu/surface-daemon";
import { defineSurface } from "@kolu/surface/define";
import { implementSurface, implementSurfaces } from "@kolu/surface/server";
import { serveOverUnixSocket } from "@kolu/surface/unix-socket";
import {
  RPC_PING_INTERVAL_MS,
  RPC_PING_TIMEOUT_MS,
} from "@kolu/surface/keepAlive";
import { Effect, Fiber } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isUnspeakableProtocolError } from "./convergence/unspeakable.ts";
import {
  CONTROL_CORE_HELLO_TIMEOUT_MS,
  probeDaemonIdentity,
  probeDaemonIdentityFrom,
  readControlCoreHello,
  UNSPEAKABLE_SILENCE_MS,
} from "./probeDaemonIdentity.ts";

const listeners: Array<{ close(): void }> = [];
const rawServers: Server[] = [];
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.close();
  for (const server of rawServers.splice(0)) {
    (
      server as Server & { closeAllConnections?: () => void }
    ).closeAllConnections?.();
    server.close();
  }
});

function socketPath(label: string): string {
  return join(mkdtempSync(join(tmpdir(), label)), "daemon.sock");
}

async function serveControl(path: string): Promise<{ close(): void }> {
  let listener: { close(): void } | undefined;
  const runtime = implementSurfaces(
    { control: controlCoreSurface },
    {},
    {
      control: controlCoreFragment({
        stateRoot: "/state/daemon",
        surfaceVersion: "2.4",
        startedAt: 99,
        commit: "abc1234",
        buildId: "build-9",
        // Let the wire flush the drain response; real daemons close during the
        // lifecycle abort that follows the handler, not inside the write.
        onDrain: () => {
          setImmediate(() => listener?.close());
        },
      }),
    },
  );
  listener = await serveOverUnixSocket({
    socketPath: path,
    group: runtime.group,
    handlers: runtime.handlers,
    log: silentLogger,
  });
  listeners.push(listener);
  return listener;
}

/** A listener that accepts and then writes bytes no ndjson parser can decode —
 *  the shape of a daemon from the PREVIOUS protocol epoch, whose framing this
 *  build cannot speak at all (PLAN D6). */
async function serveGarbage(
  path: string,
  bytes: string,
  opts: { endAfterWrite?: boolean } = {},
): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.write(bytes);
    if (opts.endAfterWrite) socket.end();
  });
  rawServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

/** A unix-socket relay in front of a real daemon socket: the shape a busy
 *  machine produces — the peer is alive, the answer is just late.
 *
 *  `delay` holds every server→client chunk for `ms` and then forwards it;
 *  `blackhole` accepts the connection and never says anything at all. */
type RelayMode = { kind: "delay"; ms: number } | { kind: "blackhole" };

async function startRelay(
  target: string,
  mode: RelayMode,
): Promise<{
  path: string;
  accepted: Socket[];
  close: () => Promise<void>;
}> {
  const path = socketPath("relay-");
  const accepted: Socket[] = [];
  const server = createServer((client) => {
    accepted.push(client);
    client.on("error", () => {});
    if (mode.kind === "blackhole") {
      // Never answer. Drained all the same, so the peer's own close reaches
      // this socket's 'close' instead of sitting behind an unread buffer.
      client.resume();
      return;
    }
    const upstream = createConnection(target);
    upstream.on("error", () => client.destroy());
    client.pipe(upstream);
    upstream.on("data", (chunk) =>
      setTimeout(() => {
        if (!client.destroyed) client.write(chunk);
      }, mode.ms),
    );
    client.on("close", () => upstream.destroy());
  });
  rawServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    path,
    accepted,
    close: () => {
      for (const socket of accepted) socket.destroy();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      return closed.promise;
    },
  };
}

describe("probeDaemonIdentity", () => {
  it("returns null only when no listener exists", async () => {
    const probe = probeDaemonIdentity({ capability: "not-drainable" });
    await expect(
      Effect.runPromise(probe(socketPath("probe-absent-"))),
    ).resolves.toBeNull();
  });

  it("throws when a listener cannot answer the frozen hello", async () => {
    const empty = defineSurface({});
    const runtime = implementSurface(empty, {});
    const path = socketPath("probe-bad-hello-");
    const listener = await serveOverUnixSocket({
      socketPath: path,
      group: runtime.group,
      handlers: runtime.handlers,
      log: silentLogger,
    });
    listeners.push(listener);
    const probe = probeDaemonIdentity({ capability: "not-drainable" });
    await expect(Effect.runPromise(probe(path))).rejects.toThrow();
  });

  it("returns the full drainable probe and confirms exit by hello-gone polling", async () => {
    const path = socketPath("probe-drain-");
    await serveControl(path);
    const probe = await Effect.runPromise(
      probeDaemonIdentity({ capability: "drainable", drainCeilingMs: 1000 })(
        path,
      ),
    );
    expect(probe).not.toBeNull();
    expect(probe?.identity).toEqual({
      contractVersion: "2.4",
      build: { kind: "known", id: "build-9" },
    });
    expect(probe?.instanceKey).toEqual({ kind: "instance", key: 99 });
    if (probe === null) throw new Error("expected probe");
    // Arm the oracle FIRST (the fiber runs until it suspends on the dial), then
    // ask the daemon to leave — the same ordering the framework enforces.
    const exit = Effect.runPromise(probe.awaitExit);
    await Effect.runPromise(probe.fireDrain);
    await expect(exit).resolves.toBeUndefined();
    probe.dispose();
  });

  it("cancels an in-flight hello poll when the wait is interrupted", async () => {
    const path = socketPath("probe-abort-poll-");
    let helloCalls = 0;
    const runtime = implementSurfaces(
      { control: controlCoreSurface },
      {},
      {
        control: {
          procedures: {
            core: {
              hello: () =>
                Effect.suspend(() => {
                  helloCalls += 1;
                  if (helloCalls > 1) return Effect.never;
                  return Effect.succeed({
                    stateRoot: "/state/daemon",
                    surfaceVersion: "2.4",
                    controlCoreVersion: "1.0",
                    startedAt: 99,
                    commit: "abc1234",
                    buildId: "build-9",
                  });
                }),
              drain: () => Effect.void,
            },
          },
        },
      },
    );
    const listener = await serveOverUnixSocket({
      socketPath: path,
      group: runtime.group,
      handlers: runtime.handlers,
      log: silentLogger,
    });
    listeners.push(listener);
    const probe = await Effect.runPromise(
      probeDaemonIdentity({ capability: "drainable", drainCeilingMs: 1000 })(
        path,
      ),
    );
    if (probe === null) throw new Error("expected probe");

    // The oracle parks inside a `hello` this daemon will never answer. What the
    // ceiling used to say with an `AbortSignal` it now says by INTERRUPTING —
    // and the wait has to actually end, releasing the connection it opened,
    // rather than sitting on a poll nobody is reading. A leak hangs this test.
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(probe.awaitExit, {
          startImmediately: true,
        });
        yield* Effect.sleep(20);
        yield* Fiber.interrupt(fiber);
      }),
    );
    probe.dispose();
  });

  // ── PLAN D6 / review #3 + #9 — the epoch break, at the first frame ─────────

  it("classifies an undecodable first frame as unspeakable — not absent, not a generic failure", async () => {
    const path = socketPath("probe-unspeakable-");
    await serveGarbage(path, "not ndjson at all\n");
    const probe = probeDaemonIdentity({ capability: "not-drainable" });
    const err = await Effect.runPromise(probe(path)).then(
      (value) => {
        throw new Error(`expected a rejection, got ${JSON.stringify(value)}`);
      },
      (e: unknown) => e,
    );
    expect(isUnspeakableProtocolError(err)).toBe(true);
    if (!isUnspeakableProtocolError(err)) throw new Error("unreachable");
    expect(err.socketPath).toBe(path);
    // Evidence as a FIELD, JSON-quoted so a hostile peer's newlines or control
    // bytes cannot reshape the operator log line it lands in — and never
    // re-parsed back out of the prose.
    expect(err.evidence.trigger).toBe("undecodable-frame");
    if (err.evidence.trigger !== "undecodable-frame") {
      throw new Error("unreachable");
    }
    expect(err.evidence.frame).toContain("not ndjson at all");
    expect(err.evidence.frame).toBe(JSON.stringify("not ndjson at all\n"));
  });

  it("classifies at the decode, not by waiting out the 30s hello deadline (#9)", async () => {
    const path = socketPath("probe-unspeakable-bound-");
    await serveGarbage(path, "]]] garbage\n");
    const probe = probeDaemonIdentity({ capability: "not-drainable" });
    // The frozen hello's own deadline is 30_000ms. If the classification rode
    // that deadline instead of the first-frame decode, the 2s bound would win.
    const outcome = await Promise.race([
      Effect.runPromise(probe(path)).then(
        () => "resolved" as const,
        (e: unknown) =>
          isUnspeakableProtocolError(e)
            ? ("unspeakable" as const)
            : ("other" as const),
      ),
      new Promise<"rode-the-hello-deadline">((resolve) =>
        setTimeout(() => resolve("rode-the-hello-deadline"), 2_000),
      ),
    ]);
    expect(outcome).toBe("unspeakable");
  });

  // ── The SECOND trigger: a peer that accepts and never speaks ──────────────
  //
  // A real previous-release daemon never gets as far as an undecodable frame:
  // its oRPC server waits for a client hello it can recognise, our ndjson is not
  // one, and nobody says anything until the link's keep-alive backstop ends the
  // connection as an ordinary transport death. That is the measured failure
  // `previousRelease.e2e` hit (probe-failed ⇒ refuse ⇒ the old daemon left
  // standing), and these three tests are its fix.

  it("classifies a peer that accepts and stays SILENT as unspeakable", async () => {
    const path = socketPath("probe-silent-");
    // Accept, read everything, answer nothing — ever. That is what a peer from
    // another protocol epoch does: it parses our frames and recognises none of
    // them, so it goes on waiting for a greeting that will never come.
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.resume();
    });
    rawServers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });

    const started = Date.now();
    const err = await Effect.runPromise(
      probeDaemonIdentity({ capability: "not-drainable" })(path),
    ).then(
      (value) => {
        throw new Error(`expected a rejection, got ${JSON.stringify(value)}`);
      },
      (e: unknown) => e,
    );
    const elapsed = Date.now() - started;

    expect(isUnspeakableProtocolError(err)).toBe(true);
    if (!isUnspeakableProtocolError(err)) throw new Error("unreachable");
    expect(err.socketPath).toBe(path);
    expect(err.evidence).toEqual({
      trigger: "silence",
      silentForMs: UNSPEAKABLE_SILENCE_MS,
    });
    // The bound must WIN against the link's keep-alive backstop — past that the
    // connection is dead of an ordinary transport error and there is nothing
    // left to classify. This is the assertion that would have caught the
    // previousRelease regression at unit scale.
    expect(elapsed).toBeLessThan(RPC_PING_TIMEOUT_MS);
    expect(elapsed).toBeLessThan(UNSPEAKABLE_SILENCE_MS + 1_500);
  }, 45_000);

  it("a daemon of this epoch that is silent for 12 s is identified, not classified", async () => {
    // The peer is OURS and merely stalled: every byte it writes is held for 12 s
    // and then delivered. On a bound below that, the probe gives up on a daemon
    // that was speaking all along and replaces it.
    const target = socketPath("probe-late-");
    await serveControl(target);
    const relay = await startRelay(target, { kind: "delay", ms: 12_000 });
    const probe = await Effect.runPromise(
      probeDaemonIdentity({ capability: "not-drainable" })(relay.path),
    );
    expect(probe?.identity).toEqual({
      contractVersion: "2.4",
      build: { kind: "known", id: "build-9" },
    });
    probe?.dispose();
  }, 45_000);

  it("brackets the silence bound between the ping interval and the hello deadline", () => {
    // Not a magic number: the bound is the latest the structure allows — one
    // ping interval under the hello deadline, so the silence timer always fires
    // first and a mute previous-epoch peer is still classified; and the link's
    // backstop sits far above, so the classifier decides before the transport
    // dies underneath it.
    expect(RPC_PING_INTERVAL_MS).toBeLessThan(UNSPEAKABLE_SILENCE_MS);
    expect(UNSPEAKABLE_SILENCE_MS).toBeLessThan(CONTROL_CORE_HELLO_TIMEOUT_MS);
    expect(CONTROL_CORE_HELLO_TIMEOUT_MS).toBeLessThan(RPC_PING_TIMEOUT_MS);
  });

  it("does NOT misfire on a slow-but-speaking daemon: a pong is speech (#9)", async () => {
    const path = socketPath("probe-slow-hello-");
    // A hello that answers only AFTER the silence bound would have expired if
    // nothing else spoke. Nothing else has to: the protocol's 5 s ping draws a
    // pong from the peer's protocol layer while its handler is still parked,
    // and that byte disarms the deadline. Any speech is speech.
    const runtime = implementSurfaces(
      { control: controlCoreSurface },
      {},
      {
        control: {
          procedures: {
            core: {
              hello: () =>
                Effect.succeed({
                  stateRoot: "/state/daemon",
                  surfaceVersion: "2.4",
                  controlCoreVersion: "1.0",
                  startedAt: 99,
                  commit: "abc1234",
                  buildId: "build-9",
                }).pipe(Effect.delay(UNSPEAKABLE_SILENCE_MS - 2_000)),
              drain: () => Effect.void,
            },
          },
        },
      },
    );
    const listener = await serveOverUnixSocket({
      socketPath: path,
      group: runtime.group,
      handlers: runtime.handlers,
      log: silentLogger,
    });
    listeners.push(listener);

    const probe = await Effect.runPromise(
      probeDaemonIdentity({ capability: "not-drainable" })(path),
    );
    expect(probe?.identity).toEqual({
      contractVersion: "2.4",
      build: { kind: "known", id: "build-9" },
    });
    probe?.dispose();
  }, 45_000);

  it("a peer whose framing decodes is SPEAKABLE even when its payload is not ours", async () => {
    // A well-framed ndjson line that is not an RPC message at all. The
    // classification is about FRAMING, never semantics — and that narrowness is
    // exactly what keeps `probe-failed` from being widened — so this stays an
    // ordinary probe failure.
    const path = socketPath("probe-speakable-junk-");
    // The peer hangs up right after its well-framed line, so the hello that
    // will never be answered fails on the transport rather than sitting out its
    // 30s deadline — the failure this test cares about is the CLASSIFICATION,
    // not the wait.
    await serveGarbage(path, '{"hello":"i am well framed"}\n', {
      endAfterWrite: true,
    });
    const probe = probeDaemonIdentity({ capability: "not-drainable" });
    const outcome = await Effect.runPromise(probe(path)).then(
      () => "resolved" as const,
      (e: unknown) =>
        isUnspeakableProtocolError(e)
          ? ("unspeakable" as const)
          : ("other" as const),
    );
    expect(outcome).toBe("other");
  });
});

describe("probeDaemonIdentityFrom", () => {
  it.each([
    ["missing buildId", { commit: "def5678" }],
    ["missing commit", { buildId: "remote-build" }],
    ["empty buildId", { buildId: "", commit: "def5678" }],
    ["empty commit", { buildId: "remote-build", commit: "" }],
  ])("reader rejects a frozen hello with %s", async (_label, identity) => {
    await expect(
      Effect.runPromise(
        readControlCoreHello({
          surface: {
            control: {
              core: {
                hello: () =>
                  Effect.succeed({
                    stateRoot: "/state/remote",
                    surfaceVersion: "3.1",
                    controlCoreVersion: "1.0",
                    startedAt: 123,
                    ...identity,
                  }),
                drain: () => Effect.void,
              },
            },
          },
        }),
      ),
    ).rejects.toThrow(
      "incomplete control-core identity: buildId and commit must be both absent, both empty, or both non-empty",
    );
  });

  it("bounds a frozen hello that never answers", async () => {
    vi.useFakeTimers();
    try {
      const pending = Effect.runPromise(
        probeDaemonIdentityFrom({
          client: {
            surface: {
              control: {
                core: {
                  hello: () => Effect.never,
                  drain: () => Effect.void,
                },
              },
            },
          },
          dispose: () => {},
          capability: "not-drainable",
        }),
      );
      const rejection = expect(pending).rejects.toThrow(
        "control-core hello timed out after 30000ms",
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an invalid drain ceiling before touching the wire", async () => {
    let helloCalls = 0;
    await expect(
      Effect.runPromise(
        probeDaemonIdentityFrom({
          client: {
            surface: {
              control: {
                core: {
                  hello: () =>
                    Effect.sync(() => {
                      helloCalls += 1;
                      throw new Error("must not be called");
                    }),
                  drain: () => Effect.void,
                },
              },
            },
          },
          dispose: () => {},
          capability: "drainable",
          drainCeilingMs: 0,
          awaitExit: Effect.void,
        }),
      ),
    ).rejects.toThrow("drainCeilingMs must be a positive number");
    expect(helloCalls).toBe(0);
  });

  it("accepts the honest off-nix pair emitted by a current fragment", async () => {
    const probe = await Effect.runPromise(
      probeDaemonIdentityFrom({
        client: {
          surface: {
            control: {
              core: {
                hello: () =>
                  Effect.succeed({
                    stateRoot: "/state/remote",
                    surfaceVersion: "3.1",
                    controlCoreVersion: "1.0",
                    startedAt: 123,
                    buildId: "",
                    commit: "",
                  }),
                drain: () => Effect.void,
              },
            },
          },
        },
        dispose: () => {},
        capability: "not-drainable",
      }),
    );

    expect(probe.identity.build).toEqual({ kind: "off-nix" });
  });

  it("is the single full-probe assembler for an already-dialed client", async () => {
    let drained = 0;
    let disposed = 0;
    const awaitExit = Effect.void;
    const probe = await Effect.runPromise(
      probeDaemonIdentityFrom({
        client: {
          surface: {
            control: {
              core: {
                hello: () =>
                  Effect.succeed({
                    stateRoot: "/state/remote",
                    surfaceVersion: "3.1",
                    controlCoreVersion: "1.0",
                    startedAt: 123,
                    commit: "def5678",
                    buildId: "remote-build",
                  }),
                drain: () =>
                  Effect.sync(() => {
                    drained += 1;
                  }),
              },
            },
          },
        },
        dispose: () => {
          disposed += 1;
        },
        capability: "drainable",
        drainCeilingMs: 6000,
        awaitExit,
      }),
    );

    expect(probe.identity).toEqual({
      contractVersion: "3.1",
      build: { kind: "known", id: "remote-build" },
    });
    expect(probe.instanceKey).toEqual({ kind: "instance", key: 123 });
    expect(probe.awaitExit).toBe(awaitExit);
    await Effect.runPromise(probe.fireDrain);
    probe.dispose();
    expect({ drained, disposed }).toEqual({ drained: 1, disposed: 1 });
  });

  it("rejects a contradictory frozen-core version", async () => {
    await expect(
      Effect.runPromise(
        probeDaemonIdentityFrom({
          client: {
            surface: {
              control: {
                core: {
                  hello: () =>
                    Effect.succeed({
                      stateRoot: "/state/remote",
                      surfaceVersion: "3.1",
                      controlCoreVersion: "2.0",
                      startedAt: 123,
                      commit: "def5678",
                      buildId: "remote-build",
                    }),
                  drain: () => Effect.void,
                },
              },
            },
          },
          dispose: () => {},
          capability: "not-drainable",
        }),
      ),
    ).rejects.toThrow("unsupported control-core version 2.0; expected 1.0");
  });
});

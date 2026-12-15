/**
 * Round-trip the stdio link through a loopback PassThrough pair — the same
 * ndjson frames the real ssh subprocess case carries, no fork required.
 *
 * Covers: unary request/response (the trivial path), a STREAMING member (the
 * non-trivial path where the protocol interleaves per-frame pushes with
 * concurrent requests), interruption propagation (the consumer stops pulling,
 * the server's stream finalizes), the stdout-is-protocol gotcha (any malformed line ENDS the link with `death: "undecodableFrame"`, in flight or not), and every shape of transport death —
 * each of which must FAIL a call with `SurfaceStdioTransportClosed` rather than
 * hang it or crash the process.
 *
 * The wiring itself — pair, server, banner, link, teardown — is the shared
 * `loopbackWired.testlib` harness, so this file and `stdioPingStall.test.ts`
 * cannot drift about what the honest sequence is.
 */

import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket, connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";
import { Effect, Fiber, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { SurfaceStdioTransportClosed } from "../errors";
import { isHalfOpenDispatch } from "../link";
import { createLoopbackPair, greetLoopback } from "../loopback";
import { serveOverStdio } from "../peer-server";
import {
  buildLoopbackRuntime,
  loopbackSurface,
  wiredLoopback,
} from "./loopbackWired.testlib";
import {
  awaitStdioReadiness,
  type StdioReadinessProof,
  writeStdioReadiness,
} from "./readiness";
import { socketDuplexLink, stdioLink } from "./stdio";
import type { SelfEnd } from "./wire";

/** Greet a bare PassThrough with itself — the minimal honest gate for a test
 *  that never runs a server: the banner really is written and really is read,
 *  it just has no daemon behind it (juspay/kolu#2101). */
function greetSelf(read: PassThrough): Promise<StdioReadinessProof> {
  const proof = awaitStdioReadiness({
    read,
    deadlineMs: 10_000,
    describe: "stdio",
  });
  writeStdioReadiness(read, { verdict: "ready" });
  return proof;
}

describe("stdio link over loopback", () => {
  it("round-trips a unary procedure", async () => {
    const { link, done } = await wiredLoopback();
    await expect(
      Effect.runPromise(
        link.dispatch.unary("surface/math/add", { a: 2, b: 3 }),
      ),
    ).resolves.toBe(5);
    await done();
  });

  it("brands its dispatch half-openable — the face must refuse it without a watchdog (#1564)", async () => {
    const { link, done } = await wiredLoopback();
    expect(isHalfOpenDispatch(link.dispatch)).toBe(true);
    await done();
  });

  it("streams a member's frames across the wire", async () => {
    const { link, done } = await wiredLoopback();
    const frames = await Effect.runPromise(
      Stream.runCollect(
        link.dispatch.stream("surface/counter/get", { to: 4 }) as Stream.Stream<
          { n: number },
          unknown
        >,
      ),
    );
    expect(frames.map((f) => f.n)).toEqual([0, 1, 2, 3]);
    await done();
  });

  it("propagates interruption: the consumer stops pulling, the server's stream finalizes", async () => {
    let finalized = false;
    const { link, done } = await wiredLoopback({
      onFinalize: () => {
        finalized = true;
      },
    });
    const seen: number[] = [];
    const fiber = Effect.runFork(
      Stream.runForEach(
        link.dispatch.stream("surface/counter/get", { to: 0 }) as Stream.Stream<
          { n: number },
          unknown
        >,
        (frame) =>
          Effect.sync(() => {
            seen.push(frame.n);
          }),
      ),
    );
    await expect.poll(() => seen.length, { timeout: 2_000 }).toBeGreaterThan(0);
    await Effect.runPromise(Fiber.interrupt(fiber));
    // The interrupt travels as an RPC Interrupt frame; the server-side stream
    // is then finalized (its `ensuring` runs).
    await expect.poll(() => finalized, { timeout: 2_000 }).toBe(true);
    await done();
  });

  it("a stray malformed stdout line ENDS the link — no half-alive wire", async () => {
    const runtime = buildLoopbackRuntime();
    const pair = createLoopbackPair();
    const serving = serveOverStdio({
      group: runtime.group,
      handlers: runtime.handlers,
      transport: pair.server,
    });
    // The gate first (a real agent greets before it can corrupt anything), THEN
    // the corruption: a stray non-ndjson line on the wire from the server side —
    // a log line that escaped to stdout. The decoder rejects it and drops what
    // it had buffered with it, so the link is ended rather than trusted.
    const readiness = await greetLoopback(pair);
    pair.server.write.write("«this looks like a pino log line»\n");

    const ends: SelfEnd[] = [];
    const link = await stdioLink({
      group: loopbackSurface.group,
      read: pair.client.read,
      write: pair.client.write,
      readiness,
      onSelfEnd: (end) => ends.push(end),
    });
    const add = (a: number) =>
      Effect.runPromise(
        Effect.flip(link.dispatch.unary("surface/math/add", { a, b: 1 })),
      );
    const first = await add(1);
    expect(first).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((first as SurfaceStdioTransportClosed).death).toBe(
      "undecodableFrame",
    );
    // Not a per-call failure: the link is gone, and says why to every caller.
    const later = await add(2);
    expect(later).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((later as SurfaceStdioTransportClosed).death).toBe(
      "undecodableFrame",
    );
    // The owner is told once, with what the parser refused — and the stream
    // pair underneath is already gone, so the end is real, not a verdict.
    expect(ends).toHaveLength(1);
    expect(ends[0]?.death).toBe("undecodableFrame");
    expect(ends[0]?.death === "undecodableFrame" && ends[0].frame.kind).toBe(
      "invalidJson",
    );
    expect(pair.client.read.destroyed).toBe(true);

    await link.dispose();
    expect(ends).toHaveLength(1);
    pair.client.write.end();
    pair.server.write.end();
    await serving;
    await runtime.close();
  });

  it("does not report a self-end for an end it did not judge: a read failure, or dispose()", async () => {
    // The two ends the link does NOT own. A stream that ended (the peer exited)
    // reaches the owner through the process or the socket; a dispose was the
    // owner's own call. Reporting either as the link's judgment would hand the
    // owner a cause that is not true.
    const ends: SelfEnd[] = [];
    const ended = await wiredLoopback({ onSelfEnd: (end) => ends.push(end) });
    expect(
      await Effect.runPromise(
        ended.link.dispatch.unary("surface/math/add", { a: 1, b: 2 }),
      ),
    ).toBe(3);
    const failure = Effect.runPromise(
      Effect.flip(
        Stream.runDrain(
          ended.link.dispatch.stream("surface/counter/get", { to: 0 }),
        ),
      ),
    );
    ended.pair.client.read.destroy(new Error("read failure"));
    expect(((await failure) as SurfaceStdioTransportClosed).death).toBe(
      "streamEnded",
    );
    await ended.done();

    const disposed = await wiredLoopback({
      onSelfEnd: (end) => ends.push(end),
    });
    expect(
      await Effect.runPromise(
        disposed.link.dispatch.unary("surface/math/add", { a: 1, b: 2 }),
      ),
    ).toBe(3);
    await disposed.done();

    expect(ends).toEqual([]);
  });

  it("a self-ended socket link closes its socket — the end a same-box owner hears", async () => {
    // A same-box daemon link (`socketDuplexLink`) has no child process: what
    // its owner watches is the socket's own `close`. This pins that the link's
    // end reaches it — the socket is destroyed, not left open beside a dead
    // protocol — and that the owner is also told why.
    const dir = await mkdtemp(join(tmpdir(), "surface-self-end-"));
    const path = join(dir, "s.sock");
    const accepted: Socket[] = [];
    const server = createServer((peer) => {
      accepted.push(peer);
      // The first request is what starts the link's run; answer it with a
      // line that is not a protocol frame.
      peer.once("data", () => peer.write("not a protocol frame\n"));
    });
    server.listen(path);
    await once(server, "listening");
    const socket = netConnect(path);
    await once(socket, "connect");
    const closed = once(socket, "close");
    const ends: SelfEnd[] = [];
    const link = await socketDuplexLink({
      group: loopbackSurface.group,
      socket,
      describe: "unix socket under test",
      onSelfEnd: (end) => ends.push(end),
    });
    try {
      const failure = await Effect.runPromise(
        Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
      );
      expect((failure as SurfaceStdioTransportClosed).death).toBe(
        "undecodableFrame",
      );
      await closed;
      expect(socket.destroyed).toBe(true);
      expect(ends.map((end) => end.death)).toEqual(["undecodableFrame"]);
    } finally {
      await link.dispose();
      for (const peer of accepted) peer.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a corrupted answer ends the link: the call in flight and every later call fail as undecodableFrame", async () => {
    const runtime = buildLoopbackRuntime();
    const pair = createLoopbackPair();
    const serving = serveOverStdio({
      group: runtime.group,
      handlers: runtime.handlers,
      transport: pair.server,
    });
    const readiness = await greetLoopback(pair);
    let buffered = "";
    let corrupted = false;
    // Corrupt exactly the first real RPC Exit, not an unrelated stdout line.
    // Forward all other server frames unchanged.
    const inbound = new Transform({
      transform(chunk, _encoding, callback) {
        buffered += chunk.toString();
        let end: number;
        while ((end = buffered.indexOf("\n")) !== -1) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 1);
          const frame = JSON.parse(line);
          if (!corrupted && frame._tag === "Exit") {
            corrupted = true;
            this.push("not a JSON response\n");
          } else {
            this.push(`${line}\n`);
          }
        }
        callback();
      },
    });
    pair.client.read.pipe(inbound);
    const link = await stdioLink({
      group: loopbackSurface.group,
      read: inbound,
      write: pair.client.write,
      readiness,
    });
    const call = Effect.runPromise(
      Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
    );
    try {
      // The lost Exit does not park its call, and the link does not pretend to
      // live on: the call in flight fails with the truthful death…
      const failure = await call;
      expect(corrupted).toBe(true);
      expect(failure).toBeInstanceOf(SurfaceStdioTransportClosed);
      expect((failure as SurfaceStdioTransportClosed).death).toBe(
        "undecodableFrame",
      );
      // …and so does the next one: there is no state in which calls fail as a
      // dead transport while the link still answers.
      const later = await Effect.runPromise(
        Effect.flip(link.dispatch.unary("surface/math/add", { a: 2, b: 3 })),
      );
      expect(later).toBeInstanceOf(SurfaceStdioTransportClosed);
      expect((later as SurfaceStdioTransportClosed).death).toBe(
        "undecodableFrame",
      );
    } finally {
      await call.catch(() => undefined);
      await link.dispose();
      pair.client.read.unpipe(inbound);
      inbound.destroy();
      pair.client.write.end();
      pair.server.write.end();
      await serving;
      await runtime.close();
    }
  }, 20_000);

  it("fails an RPC issued after the transport closed, instead of hanging", async () => {
    // Reconnect-wedge regression: a client whose stdio stream has ended (the
    // agent subprocess exited) must FAIL a fresh RPC, not hang. A pump that
    // re-issued a call against such a dead link used to await a response that
    // never arrived and never errored, so the reconnect loop never advanced.
    const { link, pair, serving } = await wiredLoopback();
    await expect(
      Effect.runPromise(
        link.dispatch.unary("surface/math/add", { a: 1, b: 1 }),
      ),
    ).resolves.toBe(2);

    // Agent exits: its stdout (our inbound stream) ends, tearing the link down.
    pair.server.write.end();
    await serving;

    const failure = await Effect.runPromise(
      Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
    );
    expect(failure).toBeInstanceOf(SurfaceStdioTransportClosed);
    await link.dispose();
  });

  it("fails a call PARKED at transport close with the ONE typed transport error (#1719)", async () => {
    // The mechanism fence for #1719: when the transport dies, a parked pull
    // must reject with the single owned, greppable transport error — never an
    // anonymous abort from some queue's internals, which a mirror consumer
    // cannot classify and therefore floats.
    const { link, pair, serving } = await wiredLoopback();
    const parked = Effect.runPromiseExit(
      Stream.runCollect(
        link.dispatch.stream("surface/counter/get", { to: 0 }) as Stream.Stream<
          { n: number },
          unknown
        >,
      ),
    );
    // Let the subscription establish and its first frames arrive.
    await new Promise((r) => setTimeout(r, 50));
    pair.server.write.end();

    const exit = await parked;
    expect(exit._tag).toBe("Failure");
    const rendered = JSON.stringify(exit);
    expect(rendered).toContain("SurfaceStdioTransportClosed");
    await serving;
    await link.dispose();
  });

  it("does not crash when the write stream errors — closes the link instead (EPIPE guard)", async () => {
    // A failed write makes Node emit 'error' on the write stream, and an
    // 'error' with no listener is a hard process crash — not a rejection a
    // consumer can catch. The write stream here is ISOLATED (only the link
    // listens), so removing the guard makes this test die with an uncaught
    // error rather than pass: the green run is genuine evidence.
    const read = new PassThrough(); // inbound — never fed; the link stays open
    const write = new PassThrough(); // outbound — isolated
    const link = await stdioLink({
      group: loopbackSurface.group,
      read,
      write,
      readiness: await greetSelf(read),
    });

    // Establish the protocol before breaking its writer: link construction
    // alone does not mean the asynchronous socket reader has acquired the pipe.
    const pending = Effect.runPromise(
      Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
    );
    await expect.poll(() => write.readableLength).toBeGreaterThan(0);
    write.destroy(new Error("EPIPE: write to a broken pipe"));
    const failure = await pending;
    expect(failure).toBeInstanceOf(SurfaceStdioTransportClosed);
    await link.dispose();
  });

  it("fails a call fast when the write stream was destroyed WITHOUT an error", async () => {
    // destroy() with no error emits NO 'error' event; a later write reports
    // ERR_STREAM_DESTROYED only through its callback. Pre-fix (in the oRPC
    // codec) the link never learned the transport died and the call hung.
    const read = new PassThrough();
    const write = new PassThrough();
    write.destroy(); // silent: no 'error' event ever fires
    const link = await stdioLink({
      group: loopbackSurface.group,
      read,
      write,
      readiness: await greetSelf(read),
    });

    const failure = await Effect.runPromise(
      Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
    );
    expect(failure).toBeInstanceOf(SurfaceStdioTransportClosed);
    await link.dispose();
  });

  it("fails a call issued after dispose(), rather than parking it on a dead protocol", async () => {
    const { link, pair, serving } = await wiredLoopback();
    await link.dispose();
    const failure = await Effect.runPromise(
      Effect.flip(link.dispatch.unary("surface/math/add", { a: 1, b: 1 })),
    );
    expect(failure).toBeInstanceOf(SurfaceStdioTransportClosed);
    // Close the CLIENT's write half too, exactly as `done()` does — that is what
    // a real parent dropping a link does, and it is what delivers EOF to the
    // agent's stdin. Ending only the server half used to be enough here purely
    // by accident: an un-greeted client stream sat in flowing mode, so the
    // disposed link still drained the server→client PassThrough to EOF. A
    // greeted stream is PAUSED (the readiness read leaves it that way, which is
    // exactly what keeps the first frame from being lost), so nothing drains it
    // after dispose. The pin here is the failed call above; the teardown is
    // teardown, and this is the honest spelling of it.
    pair.client.write.end();
    pair.server.write.end();
    await serving;
  });
});

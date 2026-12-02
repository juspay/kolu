/**
 * A CALL IN FLIGHT WHEN ITS LINK IS DISPOSED — both halves of one rule.
 *
 * Closing a link closes its scope, which interrupts the protocol fibers a call
 * in flight is waiting on. That interrupt used to surface as the CALL's own
 * cause, so a reader holding a stream open over the link — a hold-open relay,
 * a `retry` — saw an interrupt it never asked for, and an interrupt walks past
 * every failure handler: kolu's Conductor watch ended silently that way when a
 * remote host's link was cycled on purpose. The close now ends the call with
 * the leg's own disposed error, as a call issued after the close already got.
 *
 * The other half is what must NOT change: a caller that interrupts its OWN
 * subscription is torn down, link or no link, and stays an interrupt.
 */

import { Cause, Effect, Exit, Fiber, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { SurfaceStdioTransportClosed } from "../errors";
import { wiredLoopback } from "./loopbackWired.testlib";

/** The error an exit failed with, or a description of why there is none. */
function failureOf(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) return "succeeded";
  if (Cause.hasInterruptsOnly(exit.cause)) return "interrupted";
  return Cause.squash(exit.cause);
}

describe("a call in flight when its link is disposed", () => {
  it("a unary call that has not been answered fails with the disposed error, not an interrupt", async () => {
    const { link, done } = await wiredLoopback();
    const call = Effect.runPromiseExit(
      link.dispatch.unary("surface/math/stall", {}),
    );
    await done();
    const failed = failureOf(await call);
    expect(failed).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((failed as SurfaceStdioTransportClosed).death).toBe("disposed");
  });

  it("a stream that is being read fails with the disposed error, not an interrupt", async () => {
    const { link, done } = await wiredLoopback();
    const first = Promise.withResolvers<void>();
    const reading = Effect.runFork(
      Stream.runForEach(
        link.dispatch.stream("surface/counter/get", { to: 0 }) as Stream.Stream<
          unknown,
          unknown
        >,
        () => Effect.sync(() => first.resolve()),
      ),
    );
    // Truly in flight: a frame has crossed, and the stream never ends.
    await first.promise;
    await done();
    const failed = failureOf(await Effect.runPromise(Fiber.await(reading)));
    expect(failed).toBeInstanceOf(SurfaceStdioTransportClosed);
    expect((failed as SurfaceStdioTransportClosed).death).toBe("disposed");
  });

  it("a reader that tears down its OWN subscription as the link closes stays torn down", async () => {
    const { link, done } = await wiredLoopback();
    const first = Promise.withResolvers<void>();
    const reading = Effect.runFork(
      Stream.runForEach(
        link.dispatch.stream("surface/counter/get", { to: 0 }) as Stream.Stream<
          unknown,
          unknown
        >,
        () => Effect.sync(() => first.resolve()),
      ),
    );
    await first.promise;
    // The reader's own interrupt is issued first, the close in the same tick.
    const tornDown = Effect.runPromise(Fiber.interrupt(reading));
    const closing = done();
    await Promise.all([tornDown, closing]);
    expect(failureOf(await Effect.runPromise(Fiber.await(reading)))).toBe(
      "interrupted",
    );
  });
});

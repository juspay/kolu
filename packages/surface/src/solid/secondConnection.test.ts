/**
 * A tab whose watchdog misses one probe tries a SECOND connection before it
 * drops the first — over the real `websocketLink` and the real
 * `createLiveSignal` at their default timing, every socket landing on a real
 * served surface (`../links/servedSocket.testlib.ts`).
 *
 * The one question the tab cannot answer alone is "is this connection dead, or
 * is the server slow?". Another connection can: if it is answered while the
 * first stays silent, the first is dead; if the first speaks first, it was
 * only slow. An OPEN second socket is not evidence — a server waking from a
 * stall accepts it in the same turn it answers the old one — so only the
 * second connection's ANSWER counts.
 *
 *   B1. A living server that is slow: the first connection is kept.
 *   B2. A dead connection, a living server: the first is replaced, after the
 *       second has carried the question and its answer.
 *   B3. Nobody answers: the first is ended by its own keep-alive, not before.
 *   B4. The tie: the second socket opens in the same turn the first's backlog
 *       lands — the first is kept.
 *   B5. A stale tab: the server retiring the second connection counts as an
 *       answer, and the redial meets the same retirement.
 *
 * The clock: both `Date` and `performance` are faked, because the heartbeat
 * reads the gap between them as a suspended laptop and the link stamps its
 * last inbound frame with `performance.now`. `setImmediate` stays real.
 */

import { setTimeout as breathe } from "node:timers/promises";
import { Effect, Stream } from "effect";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fenceStream } from "../client";
import { RPC_PING_FATAL_SILENCE_MS, RPC_PING_TIMEOUT_MS } from "../keepAlive";
import {
  ASK_TAG,
  type FakeWebSocket,
  nthSocket,
  requestsOn,
  servedHarness,
  TICKS_TAG,
} from "../links/servedSocket.testlib";
import type { WebsocketLink } from "../links/websocket";
import { createLiveSignal } from "./liveSignal";

const LIVE_TAG = "surface/system/live";

/** kolu's stale-tab close code (`@kolu/surface-app`'s
 *  `STALE_PROCESS_CLOSE_CODE`), spelled here because this package may not
 *  depend on that one. */
const STALE_TAB_CLOSE_CODE = 4001;

beforeEach(() => {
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
});
afterEach(() => {
  vi.useRealTimers();
});

/** Walk the virtual clock in 100ms steps with a real breath between them,
 *  running `each` after every step, until `done()` or `ms` have passed. */
async function pass(
  ms: number,
  opts?: { each?: () => void; done?: () => boolean },
): Promise<void> {
  for (let walked = 0; walked < ms; walked += 100) {
    if (opts?.done?.()) return;
    await vi.advanceTimersByTimeAsync(100);
    await breathe(1);
    opts?.each?.();
  }
}

/** Await a promise while the virtual clock keeps moving — Effect's own
 *  scheduling rides the faked timers. */
async function settled<A>(promise: Promise<A>, ms = 5_000): Promise<A> {
  let done = false;
  const tracked = promise.finally(() => {
    done = true;
  });
  await pass(ms, { done: () => done });
  return tracked;
}

/** The tab's own subscription to `ticks`, through the per-subscription fence
 *  the face uses — re-subscribed on a new socket after a drop. */
function subscribeTicks(link: WebsocketLink) {
  const items: string[] = [];
  const fiber = Effect.runFork(
    Stream.runForEach(
      fenceStream(link.dispatch.stream(TICKS_TAG, undefined), {
        label: "ticks",
      }),
      (item) => Effect.sync(() => items.push(String(item))),
    ).pipe(Effect.ignore),
  );
  return { items, stop: () => fiber.interruptUnsafe() };
}

const ask = (link: WebsocketLink) =>
  settled(Effect.runPromise(link.dispatch.unary(ASK_TAG, undefined)));

/** Record when `ws` closed, and with which code. */
function watchClose(ws: FakeWebSocket) {
  const seen: { at?: number; code?: number } = {};
  ws.addEventListener("close", (event) => {
    seen.at = Date.now();
    seen.code = (event as CloseEvent).code;
  });
  return seen;
}

/** Bring a tab up: the first socket open, the watchdog `live`, `ticks`
 *  subscribed, and one round trip answered. */
async function liveTab(opts?: Parameters<typeof servedHarness>[0]) {
  const h = servedHarness(opts);
  const link = await h.link;
  const first = await nthSocket(h.dialled, 1);
  first.open();
  const handle = createLiveSignal(link, {});
  await pass(5_000, {
    done: () => {
      flush();
      return handle.status() === "live";
    },
  });
  expect(handle.status()).toBe("live");
  const ticks = subscribeTicks(link);
  await pass(5_000, { done: () => ticks.items.length > 0 });
  expect(ticks.items).toEqual(["provisioning"]);
  expect(await ask(link)).toBe("provisioning");
  const status = () => {
    flush();
    return handle.status();
  };
  return {
    h,
    link,
    first,
    status,
    ticks,
    done: async () => {
      ticks.stop();
      handle.dispose();
      await link.dispose();
      await h.dispose();
    },
  };
}

/** Open every socket that is still connecting. */
const openConnecting = (dialled: readonly FakeWebSocket[]) => {
  for (const ws of dialled) if (ws.readyState === 0) ws.open();
};

describe("a tab whose watchdog misses a probe tries a second connection first", () => {
  it("B1: a living server that is slow — the first connection is kept", async () => {
    const t = await liveTab();
    const firstClosed = watchClose(t.first);

    // The server stalls: every frame either way is held, nothing is closed. A
    // stalled server answers nobody, so no other socket is opened either.
    t.h.stall(1);
    await pass(30_000);
    t.h.resume(1);
    openConnecting(t.h.dialled);
    await pass(2_000);

    expect(firstClosed.code).toBeUndefined();
    expect(t.first.readyState).toBe(1);
    expect(t.link.diagnostics.epoch()).toBe(1);
    expect(requestsOn(t.first, TICKS_TAG)).toBe(1);
    expect(t.status()).toBe("live");
    expect(await ask(t.link)).toBe("provisioning");
    // The second connection was tried and let go.
    expect(t.h.dialled.length).toBeGreaterThan(1);
    for (const ws of t.h.dialled.slice(1)) expect(ws.readyState).toBe(3);
    await t.done();
  });

  it("B2: a dead connection, a living server — the first is replaced after the second is answered", async () => {
    const t = await liveTab();
    // What the second connection had carried when the first was severed.
    const atSever: { asked?: number; answered?: boolean; code?: number } = {};
    t.first.addEventListener("close", (event) => {
      const second = t.h.dialled[1];
      const server = t.h.servers[1];
      atSever.code = (event as CloseEvent).code;
      atSever.asked = second === undefined ? 0 : requestsOn(second, LIVE_TAG);
      atSever.answered =
        server?.sent.some((frame) => String(frame).includes('"Exit"')) ?? false;
    });

    t.h.cut(1);
    const third = () => t.h.dialled[2];
    await pass(30_000, {
      each: () => openConnecting(t.h.dialled),
      done: () => third()?.readyState === 1 && t.status() === "live",
    });

    // A second socket was dialled while the first was still open, and the
    // first was severed — with the ordinary close — only once the second had
    // carried the liveness question and its answer.
    expect(atSever.code).toBe(1000);
    expect(atSever.asked).toBeGreaterThanOrEqual(1);
    expect(atSever.answered).toBe(true);
    // The link redialled on its own schedule, and the tab is served there.
    const next = third();
    expect(next?.readyState).toBe(1);
    expect(t.status()).toBe("live");
    await pass(2_000, {
      done: () => next !== undefined && requestsOn(next, TICKS_TAG) === 1,
    });
    expect(next && requestsOn(next, TICKS_TAG)).toBe(1);
    expect(t.h.dialled[1]?.readyState).toBe(3);
    await t.done();
  });

  it("B3: nobody answers — the first is ended by its own keep-alive, 60–65s after its last frame", async () => {
    const t = await liveTab();
    let lastFrameAt = Date.now();
    t.first.addEventListener("message", () => {
      lastFrameAt = Date.now();
    });
    const firstClosed = watchClose(t.first);

    t.h.cut(1);
    await pass(RPC_PING_FATAL_SILENCE_MS + 10_000, {
      done: () => firstClosed.at !== undefined,
    });
    expect(firstClosed.at).toBeDefined();
    const silence = (firstClosed.at ?? 0) - lastFrameAt;
    expect(silence).toBeGreaterThan(RPC_PING_TIMEOUT_MS);
    expect(silence).toBeLessThanOrEqual(RPC_PING_FATAL_SILENCE_MS + 200);
    expect(t.link.diagnostics.dialHistory()[0]?.selfSever?.cause).toBe(
      "keepAliveUnanswered",
    );

    // Every socket the second-connection test dialled is let go.
    const secondSockets = t.h.dialled.slice(1);
    await pass(1_000);
    for (const ws of secondSockets) expect(ws.readyState).toBe(3);
    await t.done();
  });

  it("B4: the tie — an open second socket is not evidence; the first's backlog wins", async () => {
    const t = await liveTab();
    t.h.stall(1);
    await pass(30_000);
    const second = t.h.dialled[1];
    expect(second?.readyState).toBe(0);

    // The server wakes: in ONE turn it accepts the second connection, then
    // delivers the first's backlog.
    second?.open();
    t.h.resume(1);
    await pass(2_000);

    expect(t.first.readyState).toBe(1);
    expect(t.link.diagnostics.epoch()).toBe(1);
    expect(second?.readyState).toBe(3);
    expect(t.status()).toBe("live");
    await t.done();
  });

  it("B5: a stale tab — the server retiring the second connection ends the first, and the redial meets the same close", async () => {
    const t = await liveTab({
      isTerminalClose: (code) => code === STALE_TAB_CLOSE_CODE,
    });
    const firstClosed = watchClose(t.first);
    t.h.cut(1);
    // Every later socket is accepted and at once retired, as a server that
    // restarted retires a tab still carrying its old process id.
    await pass(30_000, {
      each: () => {
        for (const ws of t.h.dialled.slice(1)) {
          if (ws.readyState !== 0) continue;
          ws.open();
          ws.close(STALE_TAB_CLOSE_CODE);
        }
      },
      done: () => t.status() === "retired",
    });
    expect(firstClosed.code).toBe(1000);
    expect(t.link.wire.status()).toBe("retired");
    expect(t.status()).toBe("retired");
    await t.done();
  });
});

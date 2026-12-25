/** THE END WATCH, driven by a clock the test owns: no real waiting, and
 *  "the machine slept" is a jump in `Date` with no timer run in between. */
import { describe, expect, it } from "vitest";
import { MAX_WAIT_MS, watchDeadline } from "./deadline.ts";

/** A fake wall clock with one-shot timers on it. `jump` moves the clock
 *  WITHOUT running anything — a machine asleep; `runNext` runs the earliest
 *  armed timer with the clock moved to its time. */
function clock(start = Date.UTC(2026, 10, 20, 23, 0, 0)) {
  let at = start;
  const armed: Array<{ due: number; fn: () => void }> = [];
  const harness = {
    now: () => at,
    setTimer: (fn: () => void, ms: number) => {
      const timer = { due: at + ms, fn };
      armed.push(timer);
      return () => {
        const i = armed.indexOf(timer);
        if (i >= 0) armed.splice(i, 1);
      };
    },
    jump: (ms: number) => {
      at += ms;
    },
    armed: () => armed.length,
    runNext: () => {
      armed.sort((a, b) => a.due - b.due);
      const next = armed.shift();
      if (next === undefined) return;
      at = Math.max(at, next.due);
      next.fn();
    },
  };
  return harness;
}

describe("the end watch", () => {
  it("fires at the instant, and not before", () => {
    const time = clock();
    let fired = 0;
    // Ninety seconds out, so the first look is the capped one, not the instant.
    watchDeadline(
      time.now() + 90_000,
      () => {
        fired += 1;
      },
      time,
    );
    time.runNext();
    expect(fired).toBe(0);
    expect(time.armed()).toBe(1);
    time.runNext();
    expect(fired).toBe(1);
  });

  it("waits no longer than a minute at a time, and fires on the first look after a sleep", () => {
    const time = clock();
    let fired = 0;
    // Half an hour out: the first wait is capped, not half an hour.
    watchDeadline(
      time.now() + 30 * 60_000,
      () => {
        fired += 1;
      },
      time,
    );
    expect(time.armed()).toBe(1);
    // The machine slept past the instant and no timer ran meanwhile.
    time.jump(31 * 60_000);
    time.runNext();
    expect(fired).toBe(1);
  });

  it("treats an instant already past as due on the first wake, never inside the call", () => {
    const time = clock();
    let fired = 0;
    watchDeadline(
      time.now() - 1,
      () => {
        fired += 1;
      },
      time,
    );
    // The caller has its handle before anything runs.
    expect(fired).toBe(0);
    expect(time.armed()).toBe(1);
    time.runNext();
    expect(fired).toBe(1);
  });

  it("refuses an instant that is not a time", () => {
    const time = clock();
    let fired = 0;
    expect(() =>
      watchDeadline(
        Number.NaN,
        () => {
          fired += 1;
        },
        time,
      ),
    ).toThrow(RangeError);
    expect(time.armed()).toBe(0);
    expect(fired).toBe(0);
  });

  it("cancels: nothing armed afterwards, and no call", () => {
    const time = clock();
    let fired = 0;
    const cancel = watchDeadline(
      time.now() + 10_000,
      () => {
        fired += 1;
      },
      time,
    );
    expect(time.armed()).toBe(1);
    cancel();
    expect(time.armed()).toBe(0);
    time.jump(20_000);
    while (time.armed() > 0) time.runNext();
    expect(fired).toBe(0);
  });

  it("calls onDue once, however often the clock is looked at afterwards", () => {
    const time = clock();
    let fired = 0;
    watchDeadline(
      time.now() + 1_000,
      () => {
        fired += 1;
      },
      time,
    );
    time.jump(1_000);
    time.runNext();
    time.jump(5_000);
    while (time.armed() > 0) time.runNext();
    expect(fired).toBe(1);
  });

  it("keeps each wait at or under the cap", () => {
    const time = clock();
    const waits: number[] = [];
    watchDeadline(time.now() + 10 * 60_000, () => {}, {
      now: time.now,
      setTimer: (fn, ms) => {
        waits.push(ms);
        return time.setTimer(fn, ms);
      },
    });
    expect(Math.max(...waits)).toBeLessThanOrEqual(MAX_WAIT_MS);
  });
});

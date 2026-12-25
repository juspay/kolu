/** The dependency separation the dock's cost rests on.
 *
 *  Two facts arrive per host on very different clocks: the attention CLASS
 *  moves when an agent transitions, and the LIVE set churns on kaval's ~1 s
 *  byte-motion window — every time any terminal prints a line. The dock's
 *  rank-and-paint memo is an O(n log n) sort plus a regroup, and it reads the
 *  class.
 *
 *  So a class read must never subscribe to `liveIds`. If it does, a terminal
 *  printing output re-sorts the whole dock once a second, and nothing on screen
 *  changes to show for it. This is a re-run-count test rather than a value test
 *  for that reason — the answers stay correct either way; it is the WAKING that
 *  regresses, silently, and only under load.
 *
 *  It is easy to lose by tidying: the obvious simplification is one memo
 *  covering the whole frame. These tests are what should stop that. */

import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { beforeEach, describe, expect, it } from "vitest";
import {
  dropHostLease,
  leaseHost,
  liveAskingTotal,
  type HostMarks,
  hostFrame,
  terminalClass,
  setHostMarked,
} from "./attentionMarks";

const HOST = "local";
const A = "t-a" as TerminalId;

beforeEach(() => {
  setHostMarked(HOST, false);
  dropHostLease(HOST, "facts", "index");
});

/** Count how many times a reactive read of `fn` re-runs, driving `steps`
 *  between counts. Returns the count after each step.
 *
 *  The owner holds the reader and nothing else: the steps run outside it, as
 *  the app's writes do (a write inside an owned scope is a Solid 2 error). */
function countReruns(fn: () => unknown, steps: readonly (() => void)[]) {
  let runs = 0;
  const dispose = createRoot((disposeRoot) => {
    createEffect(
      () => {
        fn();
        runs += 1;
      },
      () => {},
    );
    return disposeRoot;
  });
  // An effect runs in the flush AFTER it is created, and a step's writes are
  // staged until the next one, so each count is taken on the flush that the
  // step's frame would have.
  flush();
  const after: number[] = [];
  for (const step of steps) {
    step();
    flush();
    after.push(runs);
  }
  dispose();
  return after;
}

function fixture(initial: Partial<Omit<HostMarks, "unseenFinished">> = {}) {
  const [frame, setFrame] = createSignal<Omit<HostMarks, "unseenFinished">>({
    byClass: { asking: [], working: [], linger: [], finished: [] },
    liveIds: [],
    live: true,
    reported: true,
    ...initial,
  });
  // Separate source signals, like the urgency and activity subscriptions.
  const [byClass, setByClass] = createSignal(frame().byClass);
  const [liveIds, setLiveIds] = createSignal(frame().liveIds);
  leaseHost(HOST, {
    facts: () => ({
      get byClass() {
        return byClass();
      },
      get liveIds() {
        return liveIds();
      },
      get live() {
        return frame().live;
      },
      get reported() {
        return frame().reported;
      },
    }),
  });
  setHostMarked(HOST, true);
  // Registration and the first marks write are staged; flush them so a reader
  // built next starts from a settled frame rather than counting the setup's
  // own commit as a wake.
  flush();
  return (next: Partial<Omit<HostMarks, "unseenFinished">>) => {
    if (next.byClass) setByClass(next.byClass);
    if (next.liveIds) setLiveIds(next.liveIds);
    if (next.live !== undefined || next.reported !== undefined)
      setFrame((p) => ({ ...p, ...next }));
  };
}

describe("a class read does not wake on the live set", () => {
  it("holds still across byte-motion writes, then moves on a real class change", () => {
    const update = fixture({
      reported: true,
      byClass: { asking: [], working: [A], linger: [], finished: [] },
    });

    const after = countReruns(
      () => terminalClass(HOST, A),
      [
        // Three consecutive live-set writes — a terminal printing output.
        () => update({ liveIds: [A] }),
        () => update({ liveIds: [] }),
        () => update({ liveIds: [A] }),
        // Now the agent actually transitions.
        () =>
          update({
            byClass: { asking: [A], working: [], linger: [], finished: [] },
          }),
      ],
    );

    // One initial run, unmoved by all three byte ticks…
    expect(after.slice(0, 3)).toEqual([1, 1, 1]);
    // …and exactly one more when the class genuinely changed.
    expect(after[3]).toBe(2);
  });

  it("still reports the right class either way", () => {
    // The separation is about WAKING, not about answers — pin the answers too,
    // so a future fix for one can't quietly break the other.
    // Every write below is staged, so each reading is taken after a flush —
    // the frame a consumer would read it on.
    const update = fixture({
      reported: true,
      byClass: { asking: [], working: [A], linger: [], finished: [] },
      liveIds: [],
    });
    flush();
    expect(terminalClass(HOST, A)).toBe("working");

    update({ liveIds: [A] });
    flush();
    expect(terminalClass(HOST, A)).toBe("working");

    update({
      byClass: { asking: [A], working: [], linger: [], finished: [] },
    });
    flush();
    expect(terminalClass(HOST, A)).toBe("asking");
  });

  it("leaves the untouched legs referentially identical, which is what carries it", () => {
    // The mechanism underneath: the per-host facts are memos, so a
    // `liveIds`-only change never rebuilds the `byClass` node. If a future
    // reading rebuilt the frame wholesale, every test above would still pass
    // on values and the waking would regress — this is the guard for that.
    const update = fixture({
      reported: true,
      byClass: { asking: [], working: [A], linger: [], finished: [] },
    });
    flush();
    const before = hostFrame(HOST).byClass;
    update({ liveIds: [A] });
    flush();
    expect(hostFrame(HOST).byClass).toBe(before);
  });
});

it("badge counts registered live host facts and follows liveness", () => {
  const update = fixture({
    byClass: { asking: [A], working: [], linger: [], finished: [] },
  });
  flush();
  expect(liveAskingTotal()).toBe(1);
  update({ live: false });
  flush();
  expect(liveAskingTotal()).toBe(0);
  update({
    live: true,
    byClass: { asking: [], working: [], linger: [], finished: [] },
  });
  flush();
  expect(liveAskingTotal()).toBe(0);
});

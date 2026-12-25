/** AN INPUT CHANGE MUST NOT RELAY ITSELF THROUGH THE SUBSCRIPTION'S STATE.
 *
 *  `createReactiveSubscription` publishes each fact STAMPED with the input it
 *  answers for, and derives the four faces against the standing input. So a new
 *  input is blank, error-free and `pending` from the instant it is written:
 *  there is no reset write, nothing for a reader to see a pass early, and
 *  nothing for the input change to relay into a reader that folds the input.
 *
 *  Three input changes against a real `createReactiveSubscription`, with a
 *  standing reader folding the input, the value and `pending()`. The reader
 *  runs EXACTLY ONCE per change (and once per frame), never sees the new input
 *  beside the prior input's value, and the diagnostics drain is EMPTY, `info`
 *  included. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
} from "solid-js";
import { expect, it } from "vitest";
import {
  type ControllableStream,
  controllableStream,
} from "./controllableStream.testlib";
import { createReactiveSubscription } from "./createReactiveSubscription";

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

/** One macrotask drain: the fiber opens and its first frame lands across a few
 *  ticks (the same budget the sibling suite uses). */
async function settle(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  flush();
}

it("resets on three input changes without relaying them into a reader that folds the input", async () => {
  expect(drained()).toEqual([]);

  const streams = new Map<string, ControllableStream<string>>();
  const streamFor = (input: string) => {
    const existing = streams.get(input);
    if (existing) return existing;
    const fresh = controllableStream<string>();
    streams.set(input, fresh);
    return fresh;
  };

  const [input, setInput] = createSignal("A");
  const shown: string[] = [];
  let read!: () => string;
  const dispose = createRoot((disposeRoot) => {
    const sub = createReactiveSubscription<string, string>(
      input,
      (current) => streamFor(current).source,
    );
    // The victim: ONE computation folding the arm's cause (the input) with the
    // facts the arm writes (the value and `pending`).
    const fold = createMemo(
      () => `${input()}|${sub() ?? "-"}|${sub.pending() ? "pending" : "ready"}`,
      { name: "reactiveSubscriptionFold" },
    );
    // Standing: a memo nobody observes is never a relay victim.
    createEffect(
      fold,
      (text) => {
        shown.push(text);
      },
      { name: "reactiveSubscriptionShown" },
    );
    read = fold;
    return disposeRoot;
  });

  try {
    flush();
    streamFor("A").push("a1");
    await settle();
    expect(read()).toBe("A|a1|ready");

    for (const [next, frame] of [
      ["B", "b1"],
      ["C", "c1"],
      ["D", "d1"],
    ] as const) {
      setInput(next);
      flush();
      // The new input answers for itself from the first pass: no stale value,
      // pending again.
      expect(read()).toBe(`${next}|-|pending`);

      streamFor(next).push(frame);
      await settle();
      expect(read()).toBe(`${next}|${frame}|ready`);
    }

    // EVERY pass a standing reader is shown, in order: one per input change,
    // one per frame, and no torn pass in between.
    expect(shown).toEqual([
      "A|-|pending",
      "A|a1|ready",
      "B|-|pending",
      "B|b1|ready",
      "C|-|pending",
      "C|c1|ready",
      "D|-|pending",
      "D|d1|ready",
    ]);
    // No pass ever shows a new input beside the PRIOR input's value.
    expect(shown.filter((text) => /^(?:B\|a1|C\|b1|D\|c1)/.test(text))).toEqual(
      [],
    );
    expect(drained()).toEqual([]);
  } finally {
    for (const stream of streams.values()) stream.close();
    dispose();
  }
});

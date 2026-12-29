// @vitest-environment happy-dom
import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "vitest";

// `runAction` toasts a defect through `solid-sonner`; nothing here should die,
// and the mock keeps the SSR build out of the runner.
vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));

import { createCloseRequest } from "./closeRequest";

/** A dialog slot like the shell's, and a host whose answers the test holds
 *  back and releases one by one. Terminal `B` needs no host (it is in no
 *  worktree), so its answer is immediate. */
function harness() {
  let shown: { id: string; answer: string } | null = null;
  let holds = 0;
  const held = new Map<string, Deferred.Deferred<string>>();
  const fibers = new Map<string, Fiber.Fiber<unknown, never>>();
  const closes = createCloseRequest({
    ask: (id: string) => {
      if (id === "B") return Effect.succeed("no worktree");
      const gate = Deferred.makeUnsafe<string>();
      held.set(id, gate);
      return Deferred.await(gate);
    },
    open: (id, answer) => {
      shown = { id, answer };
    },
    isOpen: () => shown !== null,
    hold: () => {
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
      };
    },
  });
  return {
    close: (id: string) => fibers.set(id, closes.request(id)),
    /** Let the host answer `id`, and wait until that answer has landed (or
     *  been refused). */
    release: async (id: string, answer: string) => {
      const gate = held.get(id);
      const fiber = fibers.get(id);
      if (!gate || !fiber) throw new Error(`no held answer for ${id}`);
      await Effect.runPromise(Deferred.succeed(gate, answer));
      await Effect.runPromise(Fiber.await(fiber));
    },
    shown: () => shown,
    holds: () => holds,
    dismiss: () => {
      closes.drop();
      shown = null;
    },
  };
}

describe("createCloseRequest — one pending close, the latest wins", () => {
  it("opens the dialog once the host answers", async () => {
    const h = harness();
    h.close("A");
    expect(h.shown()).toBeNull();
    await h.release("A", "kept");
    expect(h.shown()).toEqual({ id: "A", answer: "kept" });
  });

  it("keeps showing B when A's answer arrives after B was asked to close", async () => {
    const h = harness();
    h.close("A");
    h.close("B");
    expect(h.shown()).toEqual({ id: "B", answer: "no worktree" });
    await h.release("A", "removable");
    expect(h.shown()).toEqual({ id: "B", answer: "no worktree" });
  });

  it("drops a pending answer when the person cancels before it lands", async () => {
    const h = harness();
    h.close("A");
    h.dismiss();
    await h.release("A", "removable");
    expect(h.shown()).toBeNull();
  });

  it("answers only the latest of two pending closes", async () => {
    const h = harness();
    h.close("A");
    h.close("C");
    await h.release("A", "stale");
    expect(h.shown()).toBeNull();
    await h.release("C", "fresh");
    expect(h.shown()).toEqual({ id: "C", answer: "fresh" });
  });

  it("counts the dialog as open while its answer is on its way, and no longer", async () => {
    // Otherwise the palette's close hands the keyboard to a terminal in the
    // moment before the dialog appears, and the terminal eats its Escape.
    const h = harness();
    h.close("A");
    expect(h.holds()).toBe(1);
    await h.release("A", "kept");
    expect(h.holds()).toBe(0);

    h.dismiss();
    h.close("C");
    h.close("D");
    expect(h.holds()).toBe(1);
    h.dismiss();
    expect(h.holds()).toBe(0);

    h.close("B");
    expect(h.holds()).toBe(0);
  });

  it("never opens over a dialog that is already open", async () => {
    const h = harness();
    h.close("B");
    expect(h.shown()?.id).toBe("B");
    h.close("A");
    await h.release("A", "removable");
    expect(h.shown()).toEqual({ id: "B", answer: "no worktree" });
  });
});

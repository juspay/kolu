import type { Terminal } from "@xterm/xterm";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
} from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScrollLock, SCROLL_INTENT_WINDOW_MS } from "./scrollLock";

/** Minimal xterm stand-in with faithful scroll semantics: `onScroll` fires
 *  only when the viewport actually moves (xterm's BufferService early-returns
 *  otherwise), and `scrollToBottom()` is a no-op event-wise when already at
 *  the bottom (CoreBrowserTerminal gates on `ybase !== ydisp`). */
function makeMockTerm() {
  const handlers: ((y: number) => void)[] = [];
  const buf = { baseY: 0, viewportY: 0, type: "normal" as const };
  const written: string[] = [];
  /** Writes AND resizes, in the one order they reached the terminal — the only
   *  way to tell a door that kept them in order from one that did not. */
  const trace: string[] = [];
  const grid = { cols: 80, rows: 24 };

  function fire() {
    for (const h of [...handlers]) h(buf.viewportY);
  }

  const term = {
    buffer: { active: buf },
    get cols() {
      return grid.cols;
    },
    get rows() {
      return grid.rows;
    },
    onScroll(h: (y: number) => void) {
      handlers.push(h);
      return {
        dispose() {
          const i = handlers.indexOf(h);
          if (i >= 0) handlers.splice(i, 1);
        },
      };
    },
    write(d: string, cb?: () => void) {
      written.push(d);
      trace.push(`w:${d}`);
      // Real xterm fires this once the chunk parses; synchronous here is enough
      // to prove a buffered chunk's callback survives the flush.
      cb?.();
    },
    resize(cols: number, rows: number) {
      grid.cols = cols;
      grid.rows = rows;
      trace.push(`r:${cols}x${rows}`);
    },
    scrollToBottom() {
      if (buf.viewportY === buf.baseY) return;
      buf.viewportY = buf.baseY;
      fire();
    },
    /** xterm's own `reset()` clears the buffer and fires its scroll event
     *  before it returns (`BufferSet.reset` → `_onBufferActivate` →
     *  `BufferService`'s `onScroll`) — so a scroll listener runs INSIDE
     *  whoever called `reset()`. */
    reset() {
      buf.baseY = 0;
      buf.viewportY = 0;
      fire();
    },
  };

  return {
    term: term as unknown as Terminal,
    buf,
    written,
    trace,
    grid: () => ({ cols: grid.cols, rows: grid.rows }),
    /** New PTY lines land while the viewport is pinned to the bottom —
     *  baseY and viewportY advance together, firing onScroll. */
    emitOutputAtBottom(lines: number) {
      buf.baseY += lines;
      buf.viewportY = buf.baseY;
      fire();
    },
    /** The viewport moves up `lines` rows (wheel, touch bridge, alt-buffer
     *  exit, smooth-scroll tick — the emitter is whatever the test says). */
    scrollUp(lines: number) {
      buf.viewportY = Math.max(0, buf.viewportY - lines);
      fire();
    },
  };
}

/** Build a lock attached to a fresh mock terminal inside a Solid root. The
 *  Node test environment has no `document`, so visibility is injected and
 *  mutable via the returned `setVisibility`. */
function setup(enabled: () => boolean | undefined = () => true) {
  const mock = makeMockTerm();
  let visibility = "visible";
  let lock!: ReturnType<typeof createScrollLock>;
  const dispose = createRoot((d) => {
    lock = createScrollLock(enabled, () => visibility);
    lock.attachToTerminal(mock.term);
    return d;
  });
  // Give the buffer some scrollback to scroll into.
  mock.emitOutputAtBottom(100);
  return {
    ...mock,
    lock,
    dispose,
    setVisibility(v: "visible" | "hidden") {
      visibility = v;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createScrollLock — user-intent latch (#1272)", () => {
  it("does not latch on an off-bottom scroll with no user intent, and snaps back to bottom", async () => {
    const t = setup();
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(false);
    expect(t.lock.lastEvent()?.kind).toBe("suppressed");
    // The snap-back is deferred out of xterm's scroll dispatch (the
    // Viewport drops re-entrant scrolls) — one microtask later it lands.
    await Promise.resolve();
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    t.dispose();
  });

  it("keeps output flowing after a suppressed scroll", () => {
    const t = setup();
    t.scrollUp(10);
    t.lock.writeData(t.term, "hello");
    expect(t.written).toContain("hello");
    expect(t.lock.pendingChunks()).toBe(0);
    t.dispose();
  });

  it("latches on a scroll within the intent window and buffers output", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(true);
    expect(t.lock.lastEvent()).toMatchObject({
      kind: "locked",
      source: "wheel",
    });

    t.lock.writeData(t.term, "a");
    t.lock.writeData(t.term, "b");
    expect(t.written).toEqual([]);
    expect(t.lock.pendingChunks()).toBe(2);
    expect(t.lock.hasNewOutput()).toBe(true);
    t.dispose();
  });

  it("flushes buffered output in order when the user returns to the bottom", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    t.lock.writeData(t.term, "a");
    t.lock.writeData(t.term, "b");

    t.buf.viewportY = t.buf.baseY; // user scrolled back down
    t.scrollUp(0); // fire at-bottom onScroll
    expect(t.lock.isLocked()).toBe(false);
    expect(t.written).toEqual(["ab"]);
    expect(t.lock.pendingChunks()).toBe(0);
    t.dispose();
  });

  it("fires a buffered chunk's onParsed callback on flush (backfill seed survives the lock)", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    let seeded = false;
    // A snapshot frame's backfill re-seed rides the write callback. Buffered
    // while scroll-locked, it must still fire when the flush lands on unlock —
    // the old callback-less flush dropped it, stranding a stale backfill cursor.
    t.lock.writeData(t.term, "SNAPSHOT", () => {
      seeded = true;
    });
    expect(seeded).toBe(false); // buffered, not parsed yet
    expect(t.written).toEqual([]);

    t.buf.viewportY = t.buf.baseY; // user returns to the bottom → flush
    t.scrollUp(0);
    expect(t.written).toEqual(["SNAPSHOT"]);
    expect(seeded).toBe(true); // the seed committer fired on flush, not lost
    t.dispose();
  });

  it("expires intent after the window", async () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    vi.setSystemTime(10_000 + SCROLL_INTENT_WINDOW_MS + 1);
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(false);
    expect(t.lock.lastEvent()?.kind).toBe("suppressed");
    await Promise.resolve();
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    t.dispose();
  });

  it("keeps an engaged lock across further scrolls without re-arming", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    vi.setSystemTime(60_000); // intent long expired
    t.scrollUp(5); // user paging further up through scrollback
    expect(t.lock.isLocked()).toBe(true);
    expect(t.lock.lastEvent()?.kind).toBe("locked"); // no new event recorded
    t.dispose();
  });

  it("treats touch, keyboard, search, and pointer intents like wheel", () => {
    for (const source of ["touch", "keyboard", "search", "pointer"] as const) {
      const t = setup();
      t.lock.armUserScrollIntent(source);
      t.scrollUp(10);
      expect(t.lock.isLocked()).toBe(true);
      expect(t.lock.lastEvent()?.source).toBe(source);
      t.dispose();
    }
  });

  it("an effect that resets the terminal is not re-run when the lock engages", () => {
    const t = setup();
    let runs = 0;
    // A consumer's effect that resets the terminal: xterm runs the lock's
    // scroll listener inside that call, so whatever the listener reads would
    // otherwise subscribe the consumer's effect to it. The reset stays in the
    // COMPUTE phase on purpose — that is the tracked scope where the stray
    // subscription would form; an effect-phase call is untracked and would
    // prove nothing.
    const disposeEffect = createRoot((d) => {
      createEffect(
        () => {
          runs += 1;
          t.term.reset();
          return runs;
        },
        () => {},
      );
      return d;
    });
    expect(runs).toBe(1);
    t.emitOutputAtBottom(100);
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    // The flush is the assertion's subject: a stray subscription formed in the
    // compute would re-run it HERE, on the lock's own write. Reading `runs`
    // without it would pass whether or not one formed.
    flush();
    expect({ runs, locked: t.lock.isLocked() }).toEqual({
      runs: 1,
      locked: true,
    });
    disposeEffect();
    t.dispose();
  });
});

describe("createScrollLock — held pointer intent (#1272)", () => {
  it("stays armed past the time window while a pointer is held", () => {
    // Scrollbar drag / selection auto-scroll emit onScroll ticks for as long
    // as the button is down — long past SCROLL_INTENT_WINDOW_MS after press.
    const t = setup();
    t.lock.holdUserScrollIntent("pointer");
    // First tick well after the window would have expired.
    vi.setSystemTime(10_000 + SCROLL_INTENT_WINDOW_MS + 1000);
    t.scrollUp(5);
    expect(t.lock.isLocked()).toBe(true);
    expect(t.lock.lastEvent()?.source).toBe("pointer");
    t.dispose();
  });

  it("expires normally once the pointer is released", async () => {
    const t = setup();
    t.lock.holdUserScrollIntent("pointer");
    t.lock.releaseUserScrollIntent();
    vi.setSystemTime(10_000 + SCROLL_INTENT_WINDOW_MS + 1);
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(false);
    expect(t.lock.lastEvent()?.kind).toBe("suppressed");
    await Promise.resolve();
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    t.dispose();
  });

  it("leaves no intent tail once the pointer is released", async () => {
    // A held gesture emits its onScroll ticks WHILE the button is down (xterm
    // scrolls on pointermove / the selection interval), never after pointerup
    // — so release must clear intent completely. A lingering tail would let a
    // plain click (which scrolls nothing) latch a spurious scroll landing just
    // after it — the #1272 freeze this gating prevents.
    const t = setup();
    t.lock.holdUserScrollIntent("pointer");
    t.lock.releaseUserScrollIntent();
    t.scrollUp(10); // unarmed scroll right after release
    expect(t.lock.isLocked()).toBe(false);
    expect(t.lock.lastEvent()?.kind).toBe("suppressed");
    await Promise.resolve();
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    t.dispose();
  });
});

describe("createScrollLock — tab-return unlatch (#1272)", () => {
  it("flushes and rejoins the bottom when a lock engaged while hidden returns", () => {
    const t = setup();
    // Latch while the tab is in the background — the accidental/background
    // class that must not present as a frozen terminal on return.
    t.setVisibility("hidden");
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    t.lock.writeData(t.term, "missed");

    t.setVisibility("visible");
    t.lock.handleTabVisible();
    expect(t.lock.isLocked()).toBe(false);
    expect(t.written).toEqual(["missed"]);
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    expect(t.lock.lastEvent()?.kind).toBe("unlatched");
    t.dispose();
  });

  it("preserves a lock the user made with the tab in front", () => {
    // Scroll up to read output (visible), glance at another browser tab, come
    // back — the position and buffered output must survive (#1272).
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10); // visibility defaults to "visible"
    t.lock.writeData(t.term, "held");
    expect(t.lock.isLocked()).toBe(true);

    t.lock.handleTabVisible();
    expect(t.lock.isLocked()).toBe(true);
    expect(t.written).toEqual([]); // not flushed
    expect(t.lock.pendingChunks()).toBe(1);
    expect(t.buf.viewportY).toBe(t.buf.baseY - 10); // position kept
    t.dispose();
  });

  it("does nothing on tab return when not locked", () => {
    const t = setup();
    t.lock.handleTabVisible();
    expect(t.lock.lastEvent()).toBeNull();
    expect(t.written).toEqual([]);
    t.dispose();
  });
});

describe("createScrollLock — instrumentation (#1272)", () => {
  it("records forensic fields on the lock transition", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    const ev = t.lock.lastEvent();
    expect(ev).toMatchObject({
      kind: "locked",
      source: "wheel",
      baseY: 100,
      viewportY: 90,
      bufferType: "normal",
    });
    expect(ev?.at).toBe(10_000);
    expect(typeof ev?.stack).toBe("string");
    t.dispose();
  });

  it("keeps a bounded ring of events", () => {
    const t = setup();
    for (let i = 0; i < 30; i++) {
      t.scrollUp(10); // suppressed (no intent) → snaps back, records one event
    }
    expect(t.lock.events().length).toBeLessThanOrEqual(20);
    expect(t.lock.events().every((e) => e.kind === "suppressed")).toBe(true);
    t.dispose();
  });
});

describe("createScrollLock — existing semantics preserved", () => {
  it("passes writes straight through when disabled", () => {
    const t = setup(() => false);
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(false);
    // Disabled means hands-off: no snap-back either — xterm's native
    // behavior owns the viewport.
    expect(t.buf.viewportY).toBe(t.buf.baseY - 10);
    t.lock.writeData(t.term, "x");
    expect(t.written).toContain("x");
    t.dispose();
  });

  it("reset() flushes and unlocks", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    t.lock.writeData(t.term, "pending");
    t.lock.reset();
    expect(t.lock.isLocked()).toBe(false);
    expect(t.written).toEqual(["pending"]);
    t.dispose();
  });

  it("scrollToBottom() flushes, unlocks, and pins the viewport", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    t.lock.writeData(t.term, "pending");
    t.lock.scrollToBottom(t.term);
    expect(t.lock.isLocked()).toBe(false);
    expect(t.written).toEqual(["pending"]);
    expect(t.buf.viewportY).toBe(t.buf.baseY);
    t.dispose();
  });
});

// The pty tells a viewer its mirror resized at a point BETWEEN two bytes, and
// the viewer's screen only matches the mirror's if it resizes at that same
// point. An engaged scroll lock is where that is easiest to get wrong: the
// bytes are being held, so a resize applied when it arrives reflows a screen
// made of output that has not been parsed yet.
describe("createScrollLock — a resize keeps its place in the stream", () => {
  it("applies a resize immediately when the lock is not engaged", () => {
    const t = setup();
    t.lock.writeData(t.term, "a");
    t.lock.resizeInOrder(100, 40);
    t.lock.writeData(t.term, "b");
    expect(t.trace).toEqual(["w:a", "r:100x40", "w:b"]);
    expect(t.grid()).toEqual({ cols: 100, rows: 40 });
    t.dispose();
  });

  it("holds a resize behind the bytes it followed and replays both in order", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    expect(t.lock.isLocked()).toBe(true);

    t.lock.writeData(t.term, "before");
    t.lock.resizeInOrder(100, 40);
    t.lock.writeData(t.term, "after");
    // Nothing has reached the terminal: the resize is held with the bytes, not
    // around them. Applying it now would reflow the screen the user is reading
    // under output it has not seen.
    expect(t.trace).toEqual([]);
    expect(t.grid()).toEqual({ cols: 80, rows: 24 });
    // Only the BYTES count as output the user has not seen.
    expect(t.lock.pendingChunks()).toBe(2);

    t.buf.viewportY = t.buf.baseY; // user returns to the bottom → flush
    t.lock.handleTabVisible();
    t.lock.reset();
    expect(t.trace).toEqual(["w:before", "r:100x40", "w:after"]);
    expect(t.grid()).toEqual({ cols: 100, rows: 40 });
    t.dispose();
  });

  it("replays several held resizes each at its own point in the byte stream", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);

    t.lock.writeData(t.term, "a");
    t.lock.resizeInOrder(90, 30);
    t.lock.writeData(t.term, "b");
    t.lock.resizeInOrder(70, 20);
    t.lock.writeData(t.term, "c");
    t.lock.reset();
    // Collapsing them — "apply the last one at the end" — would parse `b` at a
    // width it was never written for.
    expect(t.trace).toEqual(["w:a", "r:90x30", "w:b", "r:70x20", "w:c"]);
    t.dispose();
  });

  it("fires a held chunk's onParsed before the resize that follows it", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);

    const order: string[] = [];
    t.lock.writeData(t.term, "snapshot", () => order.push("parsed"));
    t.lock.resizeInOrder(100, 40);
    t.lock.reset();
    // The seed a snapshot's callback commits describes the buffer those bytes
    // landed in — which is the buffer BEFORE the resize that followed them.
    expect(order).toEqual(["parsed"]);
    expect(t.trace).toEqual(["w:snapshot", "r:100x40"]);
    t.dispose();
  });

  it("drops held resizes with the bytes on a fresh-snapshot drop", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);

    t.lock.writeData(t.term, "stale");
    t.lock.resizeInOrder(100, 40);
    // A fresh snapshot replaces the screen AND states its own grid, so a resize
    // held for the screen it replaces describes nothing.
    t.lock.dropPending();
    t.lock.reset();
    expect(t.trace).toEqual([]);
    expect(t.grid()).toEqual({ cols: 80, rows: 24 });
    t.dispose();
  });
});

describe("createScrollLock — the write door runs inside the effect phase", () => {
  it("buffers a locked write made from an effect's apply arm", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    const [bytes, setBytes] = createSignal("");
    // The production shape: terminal output arrives as a signal and reaches
    // the write door from an effect's APPLY arm — a strict-read window, where
    // a door that subscribed to the lock's reactive mirror raises
    // STRICT_READ_UNTRACKED and the setup file's `afterEach` throws.
    const disposeEffect = createRoot((d) => {
      createEffect(
        () => bytes(),
        (data) => {
          if (data.length > 0) t.lock.writeData(t.term, data);
        },
        { name: "scrollLockDoorFromApplyArm" },
      );
      return d;
    });
    flush();
    setBytes("held");
    flush();
    // Held, not painted: the door asked the plain authority and got "locked".
    expect(t.trace).toEqual([]);
    expect(t.lock.hasNewOutput()).toBe(true);
    t.lock.reset();
    expect(t.trace).toEqual(["w:held"]);
    disposeEffect();
    t.dispose();
  });

  it("writes straight through from an effect's apply arm while unlocked", () => {
    const t = setup();
    const [bytes, setBytes] = createSignal("");
    const disposeEffect = createRoot((d) => {
      createEffect(
        () => bytes(),
        (data) => {
          if (data.length > 0) t.lock.writeData(t.term, data);
        },
        { name: "scrollLockOpenDoorFromApplyArm" },
      );
      return d;
    });
    flush();
    setBytes("live");
    flush();
    expect(t.trace).toEqual(["w:live"]);
    disposeEffect();
    t.dispose();
  });

  it("queues a resize from an effect's apply arm behind the held bytes", () => {
    const t = setup();
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    t.lock.writeData(t.term, "before");
    const [cols, setCols] = createSignal(80);
    const disposeEffect = createRoot((d) => {
      createEffect(
        () => cols(),
        (c) => {
          t.lock.resizeInOrder(c, 24);
        },
        { name: "scrollLockResizeFromApplyArm" },
      );
      return d;
    });
    flush();
    setCols(100);
    flush();
    expect(t.trace).toEqual([]);
    t.lock.reset();
    expect(t.trace).toEqual(["w:before", "r:100x24"]);
    disposeEffect();
    t.dispose();
  });

  it("does not wake the disabled-setting effect for every buffered chunk", () => {
    // The setting rides a signal the pane's own state moves — that is the
    // ROOT write in the product: a sub-terminal list length the lock's
    // `enabled` accessor transitively reads. Buffered output must not join it
    // as a second dependency, or this effect runs twice for that one write:
    // once in its flush, once when the door's mirror write lands in the effect
    // phase (EFFECT_RELAY_TEAR, `warn` from the third sighting).
    const [panes, setPanes] = createSignal(1);
    const [setting, setSetting] = createSignal(true);
    const t = setup(() => setting() && panes() > 0);
    t.lock.armUserScrollIntent("wheel");
    t.scrollUp(10);
    const disposeEffect = createRoot((d) => {
      createEffect(
        () => panes(),
        (n) => {
          // TWO door writes in the one flush: the second must not be a second
          // wake-up either.
          t.lock.writeData(t.term, `a${n}`);
          t.lock.writeData(t.term, `b${n}`);
        },
        { name: "scrollLockOutputSink" },
      );
      return d;
    });
    flush();
    // Past the escalation threshold, not at it.
    for (const n of [2, 3, 4, 5]) {
      setPanes(n);
      flush();
    }
    expect(t.trace).toEqual([]);

    // Turning the setting off drains everything the door accumulated — the
    // apply arm reads the buffer at the moment it runs, not at the moment it
    // subscribed.
    setSetting(false);
    flush();
    expect(t.trace).toEqual(["w:a1b1a2b2a3b3a4b4a5b5"]);
    expect(t.lock.isLocked()).toBe(false);
    disposeEffect();
    t.dispose();
  });

  it("answers unlocked in the setting's own flush, three toggles over", () => {
    // "Disabled means unlocked" is DERIVED: a reader of `isLocked` learns it
    // from the write that turned the setting off, in that write's own flush,
    // and runs exactly once per change — not a second time for a mirror the
    // disable effect would otherwise write behind it.
    const [setting, setSetting] = createSignal(true);
    const t = setup(() => setting());
    const seen: boolean[] = [];
    const disposeReader = createRoot((d) => {
      // A memo in the compute, as the cheatsheet asks: the apply arm then
      // counts CHANGES, not re-decisions.
      const locked = createMemo(() => t.lock.isLocked());
      createEffect(
        locked,
        (now) => {
          seen.push(now);
        },
        { name: "scrollLockLockedReader" },
      );
      return d;
    });
    flush();
    expect(seen).toEqual([false]);
    for (const round of [1, 2, 3]) {
      t.lock.armUserScrollIntent("wheel");
      t.scrollUp(10);
      flush();
      expect(seen.at(-1), `round ${round} engaged`).toBe(true);
      const runsBeforeDisable = seen.length;
      setSetting(false);
      flush();
      // One run, in this flush: unlocked, and only once.
      expect(seen.length, `round ${round} runs`).toBe(runsBeforeDisable + 1);
      expect(seen.at(-1), `round ${round} disabled`).toBe(false);
      setSetting(true);
      flush();
      // Re-enabling finds no latch: the effect cleared the authority.
      expect(seen.length, `round ${round} re-enabled`).toBe(
        runsBeforeDisable + 1,
      );
    }
    expect(seen).toEqual([false, true, false, true, false, true, false]);
    // Nothing was ever held, so the drain wrote nothing.
    expect(t.trace).toEqual([]);
    disposeReader();
    t.dispose();
  });
});

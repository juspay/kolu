/**
 * THE PLATFORM, FAKED ONCE — the browser surfaces happy-dom does not lay out,
 * stood in for at the PLATFORM seam so the code under test keeps every library
 * between it and the platform. A test that replaces `createResizeObserver` or
 * `createElementSize` itself chooses when the library reads its target; the
 * real library reads it in an effect's compute at creation, and only a fake
 * underneath the library keeps that timing.
 *
 * - {@link installResizeObserver}: a recording `ResizeObserver`, plus a layout
 *   table. A test asks which elements were observed, sets an element's size,
 *   and delivers the sizes to the observers holding that element — the order a
 *   browser has: the element is observed first, its size arrives after.
 * - {@link installDocumentFonts}: `document.fonts`, whose `load` resolves at
 *   once. happy-dom has none, and the terminal kit awaits a face before it
 *   constructs.
 * - {@link installComputedAnimationName}: `animation-name: none`, the value a
 *   browser computes for an element with no animation. happy-dom computes the
 *   empty string, which a presence gate reads as an exit animation still
 *   running.
 */

import { vi } from "vitest";

/** A laid-out size, as `getBoundingClientRect` and `contentRect` report it. */
export interface LayoutSize {
  width: number;
  height: number;
}

type Entry = {
  target: Element;
  contentRect: DOMRectReadOnly;
  borderBoxSize: readonly ResizeObserverSize[];
  contentBoxSize: readonly ResizeObserverSize[];
  devicePixelContentBoxSize: readonly ResizeObserverSize[];
};

/** The recording observer `installResizeObserver` puts on the global. */
class RecordingResizeObserver {
  readonly targets = new Set<Element>();
  constructor(
    private readonly world: ResizeWorld,
    private readonly callback: ResizeObserverCallback,
  ) {
    world.live.add(this);
  }
  observe(el: Element): void {
    this.targets.add(el);
  }
  unobserve(el: Element): void {
    this.targets.delete(el);
  }
  disconnect(): void {
    this.targets.clear();
    this.world.live.delete(this);
  }
  /** Deliver one entry per observed element that has a size, as the browser
   *  does after a layout. */
  deliver(only?: ReadonlySet<Element>): void {
    const entries: Entry[] = [];
    for (const target of this.targets) {
      if (only && !only.has(target)) continue;
      const size = this.world.sizes.get(target);
      if (size === undefined) continue;
      entries.push(entryFor(target, size));
    }
    if (entries.length > 0)
      this.callback(
        entries as unknown as ResizeObserverEntry[],
        this as unknown as ResizeObserver,
      );
  }
}

function entryFor(target: Element, { width, height }: LayoutSize): Entry {
  const box = [{ inlineSize: width, blockSize: height }];
  return {
    target,
    contentRect: {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width,
      height,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    },
    borderBoxSize: box,
    contentBoxSize: box,
    devicePixelContentBoxSize: box,
  };
}

/** The handle a test drives the fake through. */
export interface ResizeWorld {
  /** Every observer constructed and not disconnected. */
  readonly live: Set<RecordingResizeObserver>;
  /** The layout table: what each element measures. */
  readonly sizes: Map<Element, LayoutSize>;
  /** Is this element held by any live observer right now? */
  isObserved(el: Element): boolean;
  /** Every element any live observer holds. */
  observed(): Set<Element>;
  /** Lay `el` out at `size`: its `getBoundingClientRect`, `clientWidth` and
   *  `clientHeight` answer it from now on. Delivers nothing by itself. */
  setSize(el: Element, size: LayoutSize): void;
  /** Deliver the current sizes to every observer holding a laid-out element
   *  (or only `els`, when given) — one callback per observer, as a browser
   *  batches a frame's entries. */
  deliver(els?: Iterable<Element>): void;
}

/** Put a recording `ResizeObserver` on the global for the rest of the file
 *  and return the world that drives it. Call it at module scope, before the
 *  code under test is imported, as any `vi.stubGlobal` is. */
export function installResizeObserver(): ResizeWorld {
  const world: ResizeWorld = {
    live: new Set(),
    sizes: new Map(),
    isObserved: (el) => [...world.live].some((ro) => ro.targets.has(el)),
    observed: () => {
      const all = new Set<Element>();
      for (const ro of world.live) for (const el of ro.targets) all.add(el);
      return all;
    },
    setSize: (el, size) => {
      world.sizes.set(el, size);
      const { width, height } = size;
      Object.defineProperties(el, {
        getBoundingClientRect: {
          configurable: true,
          value: () => entryFor(el, size).contentRect,
        },
        clientWidth: { configurable: true, get: () => width },
        clientHeight: { configurable: true, get: () => height },
      });
    },
    deliver: (els) => {
      const only = els === undefined ? undefined : new Set(els);
      for (const ro of [...world.live]) ro.deliver(only);
    },
  };
  vi.stubGlobal(
    "ResizeObserver",
    class extends RecordingResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(world, callback);
      }
    },
  );
  return world;
}

/** Give the document a `fonts` whose `load` resolves at once. */
export function installDocumentFonts(): void {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: () => Promise.resolve([]) },
  });
}

/** Answer `animation-name` with its CSS initial value, `none`, the way a
 *  browser does. happy-dom computes it as the empty string, and a presence
 *  gate that reads it (corvu's dialogs, drawers and tooltips do) then takes
 *  the empty string for a RUNNING exit animation and waits forever for an
 *  `animationend` that no engine will fire — so a closed dialog's content
 *  never unmounts. Call it at module scope, before the code under test is
 *  imported, as any `vi.stubGlobal` is. */
export function installComputedAnimationName(): void {
  const real = window.getComputedStyle.bind(window);
  vi.stubGlobal(
    "getComputedStyle",
    (element: Element, pseudoElement?: string | null) =>
      // happy-dom's declaration refuses `defineProperty`, so the one empty
      // value is answered through a reader that forwards everything else.
      new Proxy(real(element, pseudoElement ?? undefined), {
        get(styles, key) {
          if (key === "animationName" && styles.animationName === "")
            return "none";
          const value = Reflect.get(styles, key, styles) as unknown;
          return typeof value === "function" ? value.bind(styles) : value;
        },
      }),
  );
}

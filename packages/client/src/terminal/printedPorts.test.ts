/**
 * The printed-port index — what a terminal's own buffer says it printed.
 *
 * Driven against a fake buffer rather than a real xterm: the properties pinned
 * here are about WHICH rows get read and how they are joined, and a fake whose
 * rows, wrap flags and markers the test controls states them exactly.
 */

import type { TerminalId } from "kolu-common/surface";
import { createRoot, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import {
  indexPrintedPorts,
  MAX_TRACKED_PORTS,
  portsInText,
  printedPortsOf,
  SCAN_CHUNK_LINES,
  type ScannableTerminal,
  trackPrintedPorts,
} from "./printedPorts";

describe("portsInText", () => {
  it("finds loopback URLs and ignores the rest", () => {
    expect(
      portsInText(
        "odu · http://127.0.0.1:18440/runs/0mtz  see https://github.com/x and http://localhost:5173/",
      ),
    ).toEqual([18440, 5173]);
  });

  it("uses the scheme default port when none is printed", () => {
    expect(portsInText("open http://localhost/ now")).toEqual([80]);
  });

  it("reads a URL followed by prose punctuation, as the link underline does", () => {
    // The shared link grammar never ends a URL on `.`, `,` or `)` — so "running
    // at http://localhost:3000." names port 3000 instead of failing to parse.
    expect(
      portsInText(
        "running at http://localhost:3000. (see http://127.0.0.1:4000), or http://[::1]:5000,",
      ),
    ).toEqual([3000, 4000, 5000]);
  });

  it("accepts every loopback spelling the click path accepts", () => {
    expect(portsInText("http://[::1]:3000 http://0.0.0.0:4000")).toEqual([
      3000, 4000,
    ]);
  });
});

/** A fake normal buffer. `rows` are [text, isWrapped]; the cursor sits on the
 *  last row and the viewport is `viewport` rows tall. Markers track a line index
 *  and shift when `trim` drops rows off the top, as xterm's do. */
function fakeTerminal(viewport = 3) {
  const rows: Array<[string, boolean]> = [];
  let onWrite: (() => void) | undefined;
  const markers: Array<{ line: number; isDisposed: boolean }> = [];
  let type: "normal" | "alternate" = "normal";
  const term: ScannableTerminal = {
    buffer: {
      active: {
        get type() {
          return type;
        },
        get length() {
          return rows.length;
        },
        get baseY() {
          return Math.max(0, rows.length - viewport);
        },
        get cursorY() {
          return Math.min(rows.length, viewport) - 1;
        },
        getLine: (y) => {
          const row = rows[y];
          return row === undefined
            ? undefined
            : {
                isWrapped: row[1],
                translateToString: () => row[0],
              };
        },
      },
    },
    onWriteParsed: (listener) => {
      onWrite = listener;
      return { dispose: () => (onWrite = undefined) };
    },
    registerMarker: (offset = 0) => {
      const base = Math.max(0, rows.length - viewport);
      const cursor = Math.min(rows.length, viewport) - 1;
      const marker = {
        line: base + cursor + offset,
        isDisposed: false,
        dispose() {
          marker.isDisposed = true;
        },
      };
      markers.push(marker);
      return marker;
    },
  };
  return {
    term,
    write: (...lines: Array<string | [string, boolean]>) => {
      for (const l of lines) rows.push(typeof l === "string" ? [l, false] : l);
      onWrite?.();
    },
    rewrite: (y: number, text: string) => {
      rows[y] = [text, false];
      onWrite?.();
    },
    trim: (n: number) => {
      rows.splice(0, n);
      for (const m of markers) {
        m.line -= n;
        if (m.line < 0) m.isDisposed = true;
      }
    },
    /** A scrollback backfill: rows spliced in above everything and every
     *  marker shifted down — no write. The caller reports it to the tracker, as
     *  the backfill controller's `onPrepended` does. */
    prepend: (...lines: string[]) => {
      rows.unshift(...lines.map((l): [string, boolean] => [l, false]));
      for (const m of markers) m.line += lines.length;
    },
    setType: (t: "normal" | "alternate") => {
      type = t;
    },
    /** Whether anything listens for this terminal's writes. */
    listened: () => onWrite !== undefined,
  };
}

/** A manual scheduler: nothing runs until `settle`. Each batch of callbacks is
 *  its own task in the app, and the store writes it makes are visible from the
 *  microtask that follows — so a Solid `flush()` closes every batch, exactly as
 *  the real scheduler's ticks do. */
function manual() {
  let queue: Array<() => void> = [];
  return {
    schedule: (run: () => void) => {
      queue.push(run);
      return () => {
        queue = queue.filter((r) => r !== run);
      };
    },
    settle: () => {
      for (let i = 0; i < 100 && queue.length > 0; i++) {
        const batch = queue;
        queue = [];
        for (const run of batch) run();
        flush();
      }
      flush();
    },
  };
}

/** A scheduler the test steps one callback at a time — to interleave buffer
 *  changes BETWEEN two chunks of one pass. */
function stepper() {
  let queue: Array<() => void> = [];
  return {
    schedule: (run: () => void) => {
      queue.push(run);
      return () => {
        queue = queue.filter((r) => r !== run);
      };
    },
    runOne: () => {
      queue.shift()?.();
      flush();
    },
    drain: () => {
      for (let i = 0; i < 50 && queue.length > 0; i++) {
        queue.shift()?.();
        flush();
      }
    },
  };
}

let seq = 0;
const nextId = () =>
  `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}` as TerminalId;

describe("trackPrintedPorts", () => {
  it("indexes a URL already in the buffer before any write", () => {
    const f = fakeTerminal();
    f.write("ready at http://localhost:5173/");
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([5173]);
    tracker.dispose();
  });

  it("indexes new output, coalescing a burst into one scan", () => {
    const f = fakeTerminal();
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    f.write("a");
    f.write("odu · http://127.0.0.1:18440/runs/x");
    f.write("b");
    clock.settle();
    expect(printedPortsOf(id)).toEqual([18440]);
    tracker.dispose();
  });

  it("reads a soft-wrapped URL whole", () => {
    const f = fakeTerminal();
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    f.write("see http://localhost:51", ["73/app", true]);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([5173]);
    tracker.dispose();
  });

  it("catches a URL a program redraws INSIDE the viewport above the cursor", () => {
    // Claude Code re-renders its live region by moving the cursor up. A scan
    // that resumed from the last row it read would miss the rewritten row.
    const f = fakeTerminal(4);
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    f.write("1", "2", "working…", "prompt");
    clock.settle();
    f.rewrite(2, "└ odu · http://127.0.0.1:18440/runs/x");
    clock.settle();
    expect(printedPortsOf(id)).toEqual([18440]);
    tracker.dispose();
  });

  it("keeps its place across a scrollback trim", () => {
    const f = fakeTerminal(2);
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    f.write("a", "b", "c", "d");
    clock.settle();
    f.trim(2);
    f.write("http://localhost:3000/");
    clock.settle();
    expect(printedPortsOf(id)).toEqual([3000]);
    tracker.dispose();
  });

  it("reads a long scrollback in chunks without splitting a URL at the edge", () => {
    const f = fakeTerminal();
    const filler = Array.from(
      { length: SCAN_CHUNK_LINES - 1 },
      (_, i) => `line ${i}`,
    );
    // The URL's logical line starts on the last row of the first chunk and
    // wraps into the second — read in halves it would name port 51.
    f.write(...filler, "http://localhost:51", ["73/", true], "tail");
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([5173]);
    tracker.dispose();
  });

  it("reads rows a scrollback BACKFILL splices in above everything", () => {
    // After a reload the buffer holds only recent rows; scrolling back prepends
    // older ones through a splice that fires a scroll, not a write.
    const f = fakeTerminal();
    f.write("recent", "prompt");
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([]);
    f.prepend("odu · http://127.0.0.1:18440/runs/x", "older output");
    tracker.notePrepended();
    clock.settle();
    expect(printedPortsOf(id)).toEqual([18440]);
    tracker.dispose();
  });

  it("reads a backfill that lands DURING the first multi-chunk pass", () => {
    // The continuation follows content it already passed; the rows spliced in
    // above it are still owed a pass from the top — with no later write needed.
    const f = fakeTerminal();
    f.write(
      ...Array.from({ length: SCAN_CHUNK_LINES * 2 }, (_, i) => `line ${i}`),
    );
    const q = stepper();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, q.schedule);
    q.runOne(); // first chunk only
    f.prepend("http://localhost:18440/", "older");
    tracker.notePrepended();
    q.drain();
    expect(printedPortsOf(id)).toEqual([18440]);
    tracker.dispose();
  });

  it("reads a SECOND backfill that lands during the pass reading the first", () => {
    const f = fakeTerminal();
    f.write("recent", "prompt");
    const q = stepper();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, q.schedule);
    q.drain();
    f.prepend(
      ...Array.from({ length: SCAN_CHUNK_LINES * 2 }, (_, i) => `older ${i}`),
    );
    tracker.notePrepended();
    q.runOne(); // the pass that reads the first backfill, one chunk in
    f.prepend("http://localhost:5173/", "oldest");
    tracker.notePrepended();
    q.drain();
    expect(printedPortsOf(id)).toEqual([5173]);
    tracker.dispose();
  });

  it("keeps its place when output trims the buffer BETWEEN two chunks", () => {
    // A continuation that remembered a row NUMBER would start past rows that
    // moved up under it, and never read them.
    const f = fakeTerminal();
    const rows = Array.from({ length: SCAN_CHUNK_LINES * 2 }, (_, i) =>
      i === SCAN_CHUNK_LINES + 50 ? "http://localhost:4321/" : `line ${i}`,
    );
    f.write(...rows);
    let queue: Array<() => void> = [];
    const schedule = (run: () => void) => {
      queue.push(run);
      return () => {
        queue = queue.filter((r) => r !== run);
      };
    };
    const runOne = () => {
      queue.shift()?.();
      flush();
    };
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, schedule);
    runOne(); // first chunk only
    expect(printedPortsOf(id)).toEqual([]);
    f.trim(100);
    f.write("more");
    for (let i = 0; i < 20 && queue.length > 0; i++) runOne();
    expect(printedPortsOf(id)).toEqual([4321]);
    tracker.dispose();
  });

  it("ignores the alternate buffer", () => {
    const f = fakeTerminal();
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    f.setType("alternate");
    f.write("http://localhost:9999/");
    clock.settle();
    expect(printedPortsOf(id)).toEqual([]);
    tracker.dispose();
  });

  it("forgets the terminal's index on dispose", () => {
    const f = fakeTerminal();
    f.write("http://localhost:5173/");
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([5173]);
    tracker.dispose();
    // The drop is a staged store write, visible from the next flush.
    flush();
    expect(printedPortsOf(id)).toEqual([]);
  });

  it("caps the index and evicts the oldest ports once it grows without bound", () => {
    // A terminal that prints far more distinct ports than any real session
    // would (a loop picking a new one each run) must not grow the index
    // forever — only the most recently seen MAX_TRACKED_PORTS survive.
    const f = fakeTerminal();
    const total = MAX_TRACKED_PORTS + 100;
    for (let i = 0; i < total; i++) {
      f.write(`http://localhost:${20000 + i}/`);
    }
    const clock = manual();
    const id = nextId();
    const tracker = trackPrintedPorts(f.term, id, clock.schedule);
    clock.settle();
    const ports = printedPortsOf(id);
    expect(ports.length).toBe(MAX_TRACKED_PORTS);
    // The earliest-printed ports are the ones evicted…
    expect(ports).not.toContain(20000);
    expect(ports).not.toContain(20000 + 99);
    // …the most recently printed ones survive.
    expect(ports).toContain(20000 + total - 1);
    expect(ports).toContain(20000 + 100);
    tracker.dispose();
  });
});

describe("indexPrintedPorts", () => {
  it("indexes nothing until its owner settles, and drops the index when the owner goes", () => {
    const f = fakeTerminal();
    f.write("ready at http://localhost:5173/");
    const clock = manual();
    const id = nextId();
    const dispose = createRoot((d) => {
      indexPrintedPorts(f.term, id, clock.schedule);
      return d;
    });
    expect(f.listened()).toBe(false);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([]);
    // The owner settled in that flush; its tracker's first scan is scheduled.
    expect(f.listened()).toBe(true);
    clock.settle();
    expect(printedPortsOf(id)).toEqual([5173]);
    dispose();
    flush();
    expect(printedPortsOf(id)).toEqual([]);
    expect(f.listened()).toBe(false);
  });

  it("indexes nothing for an owner disposed before it settled", () => {
    const f = fakeTerminal();
    f.write("ready at http://localhost:5173/");
    const clock = manual();
    const id = nextId();
    const dispose = createRoot((d) => {
      indexPrintedPorts(f.term, id, clock.schedule);
      return d;
    });
    dispose();
    clock.settle();
    expect(printedPortsOf(id)).toEqual([]);
    expect(f.listened()).toBe(false);
  });

  it("refuses to run with no owner", () => {
    const f = fakeTerminal();
    expect(() => indexPrintedPorts(f.term, nextId())).toThrow(
      /must run inside the pane's reactive owner/,
    );
  });
});

/** A screen re-reports what it measured on every render and every frame that
 *  carries a grid — the same size, as a fresh object. The report holds it BY
 *  VALUE: a reader of the grid, the cell or the pad wakes for a new size, not
 *  for the same size handed over again. Held by reference, every reader (a
 *  pane's natural size, its pan test, its font) re-ran on every frame with an
 *  answer that had not changed — the `UNSTABLE_MEMO_OUTPUT` Solid raised on a
 *  live pane's `natural` memo. */

import { createMemo, createRoot, flush } from "solid-js";
import { DEFAULT_FONT_SIZE } from "terminal-themes";
import { describe, expect, it } from "vitest";
import { createScreenReport } from "./createScreenReport";

describe("createScreenReport", () => {
  it("wakes its readers for a new measurement, not for the same one again", () => {
    let runs = 0;
    // Built in a root; reported to from OUTSIDE it, as the screen's callbacks
    // report — never from inside an owned scope.
    const { report, read, dispose } = createRoot((dispose) => {
      const report = createScreenReport({
        ref: () => "t-1",
        standing: () => ({ kind: "gone" }),
      });
      const read = createMemo(() => {
        runs += 1;
        return [report.grid(), report.cell(), report.pad(), report.baseCell()];
      });
      return { report, read, dispose };
    });
    const settle = (): number => {
      flush();
      read();
      return runs;
    };
    try {
      const start = settle();

      report.onGrid({ cols: 100, rows: 30 });
      report.onCell(
        { width: 8, height: 17 },
        { x: 4, y: 2 },
        DEFAULT_FONT_SIZE,
      );
      const measured = settle();
      expect(measured).toBeGreaterThan(start);

      // The same size and the same measurements, as fresh objects.
      report.onGrid({ cols: 100, rows: 30 });
      report.onCell(
        { width: 8, height: 17 },
        { x: 4, y: 2 },
        DEFAULT_FONT_SIZE,
      );
      expect(settle()).toBe(measured);

      // A real change still lands.
      report.onGrid({ cols: 120, rows: 30 });
      expect(settle()).toBe(measured + 1);
      expect(report.grid()).toEqual({ cols: 120, rows: 30 });
    } finally {
      dispose();
    }
  });
});

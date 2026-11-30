/** ONE KEY LIT, AND ONLY THE TWO ROWS WHOSE ANSWER MOVED HEAR ABOUT IT.
 *
 *  The selector's whole reason to be a projection rather than a memo per row
 *  is per-KEY notification: moving the selection from one row to another must
 *  wake those two rows and nobody else. This counts the real readers' runs
 *  across four moves (including a move to "nothing chosen" and back), reads
 *  the answers the rows actually give, and asserts an empty diagnostics drain
 *  — the remembered key lives in the projection's own draft, so nothing here
 *  writes reactive state from a scope that may not. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { createKeySelector } from "./createKeySelector";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

const ROWS = ["a", "b", "c", "d"] as const;

/** Mount one reader per row — the real `isSelected(key)` shape a row uses —
 *  and count the runs of each. */
function mount(source: () => string | null) {
  const runs = new Map<string, number>();
  const answer = new Map<string, boolean>();
  createRoot((d) => {
    dispose = d;
    const isSelected = createKeySelector(source);
    for (const key of ROWS) {
      createEffect(
        () => isSelected(key),
        (lit) => {
          runs.set(key, (runs.get(key) ?? 0) + 1);
          answer.set(key, lit);
        },
      );
    }
  });
  flush();
  return {
    runs: () => Object.fromEntries(ROWS.map((k) => [k, runs.get(k) ?? 0])),
    lit: () => ROWS.filter((k) => answer.get(k) === true),
  };
}

it("moves the selection across four changes, waking only the rows that moved", () => {
  const [chosen, setChosen] = createSignal<string | null>("a");
  const reader = mount(chosen);

  // The mount frame: every row ran once, and `a` is the lit one.
  expect(reader.runs()).toEqual({ a: 1, b: 1, c: 1, d: 1 });
  expect(reader.lit()).toEqual(["a"]);
  expect(findings()).toEqual([]);

  setChosen("b");
  flush();
  expect(reader.runs()).toEqual({ a: 2, b: 2, c: 1, d: 1 });
  expect(reader.lit()).toEqual(["b"]);

  setChosen("c");
  flush();
  expect(reader.runs()).toEqual({ a: 2, b: 3, c: 2, d: 1 });
  expect(reader.lit()).toEqual(["c"]);

  // NOTHING CHOSEN clears the lit row and wakes that row alone.
  setChosen(null);
  flush();
  expect(reader.runs()).toEqual({ a: 2, b: 3, c: 3, d: 1 });
  expect(reader.lit()).toEqual([]);

  // …and back: the row that lights is the only one that hears it.
  setChosen("d");
  flush();
  expect(reader.runs()).toEqual({ a: 2, b: 3, c: 3, d: 2 });
  expect(reader.lit()).toEqual(["d"]);

  expect(findings()).toEqual([]);
});

it("a row keyed `_prev` is a row like any other", () => {
  // The remembered key sits in a slot no row key can name, so a row that
  // happens to be called after the RFC's own `_prev` field still answers for
  // itself.
  const [chosen, setChosen] = createSignal<string | null>("_prev");
  let selected: ((key: string) => boolean) | undefined;
  createRoot((d) => {
    dispose = d;
    selected = createKeySelector(chosen);
  });
  const isSelected = selected;
  if (isSelected === undefined) throw new Error("not built");
  expect(isSelected("_prev")).toBe(true);
  setChosen("a");
  flush();
  expect(isSelected("_prev")).toBe(false);
  expect(isSelected("a")).toBe(true);
  expect(findings()).toEqual([]);
});

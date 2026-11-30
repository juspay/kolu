// @vitest-environment happy-dom

/** THE REGISTRATION BELONGS TO THE PANE THAT MADE IT.
 *
 *  `registerDiagnostics` is called from `Terminal.tsx`'s `onReady`, which the
 *  kit runs inside the pane's own owner (`xterm-kit/src/solid/xtermLifecycle.ts`
 *  re-enters it after the font await). An owned scope is where Solid refuses a
 *  store write, and the module used to answer that with
 *  `runWithOwner(null, () => setStore(…))` — which removed the report and, with
 *  it, the tie between the entry and the owner that made it. The consequence is
 *  what this file drives: a pane disposed WITHOUT its caller remembering to call
 *  the returned disposer left its row in the register for the rest of the
 *  session, published by the app-lifetime fold every dialog reads.
 *
 *  The repair is the documented one — register from `onSettled` under that
 *  owner and return the cleanup — so the row arrives with the pane and leaves
 *  with it, whether or not anyone calls the disposer.
 *
 *  Three panes, three disposals, three readings of the REAL fold, with the
 *  diagnostics drain asserted empty (`info` included) each time. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import {
  getDiagnostics,
  type Renderer,
  registerDiagnostics,
} from "./useTerminalDiagnostics";

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

/** One pane's worth of what `Terminal.tsx` hands the register, built inside its
 *  OWN owner exactly as the kit's `onReady` does — the owned scope is the whole
 *  point of the file. Nothing calls the returned disposer: this is the pane that
 *  forgets, which is the pane the register must survive. */
function mountPane(id: TerminalId): {
  dispose: () => void;
  setRenderer: (next: Renderer) => void;
} {
  return createRoot((dispose) => {
    const [renderer, setRenderer] = createSignal<Renderer>("webgl");
    const [term] = createSignal({ cols: 80, rows: 24 });
    const [wanted] = createSignal<{ cols: number; rows: number } | null>({
      cols: 80,
      rows: 24,
    });
    registerDiagnostics(id, {
      term,
      renderer,
      wanted,
      scrollLock: {
        locked: () => false,
        pendingChunks: () => 0,
        lastEvent: () => null,
      },
    });
    return { dispose, setRenderer };
  });
}

const ids = (): readonly TerminalId[] =>
  getDiagnostics().map((entry) => entry.id);

let open: Array<() => void> = [];
afterEach(() => {
  for (const dispose of open) dispose();
  open = [];
  flush();
  expect(diagnostics()).toEqual([]);
});

it("drops a pane's row when the owner that registered it is disposed", () => {
  expect(diagnostics()).toEqual([]);

  for (const name of ["pane-a", "pane-b", "pane-c"] as const) {
    const id = name as TerminalId;
    const pane = mountPane(id);
    flush();
    expect(ids()).toContain(id);
    expect(diagnostics()).toEqual([]);

    // The live leaf keeps moving while the pane is up: the row is a real
    // registration, not an entry nobody writes.
    pane.setRenderer("dom");
    flush();
    expect(getDiagnostics().find((entry) => entry.id === id)?.renderer).toBe(
      "dom",
    );
    expect(diagnostics()).toEqual([]);

    // The pane goes away the way a disposed component does — no disposer call.
    pane.dispose();
    flush();
    expect(ids()).not.toContain(id);
    expect(diagnostics()).toEqual([]);
  }
});

it("still unregisters through the returned disposer, idempotently", () => {
  expect(diagnostics()).toEqual([]);

  const id = "pane-disposer" as TerminalId;
  const [renderer] = createSignal<Renderer>("webgl");
  const [term] = createSignal({ cols: 80, rows: 24 });
  const [wanted] = createSignal<{ cols: number; rows: number } | null>(null);
  const unregister = createRoot((dispose) => {
    open.push(dispose);
    return registerDiagnostics(id, {
      term,
      renderer,
      wanted,
      scrollLock: {
        locked: () => false,
        pendingChunks: () => 0,
        lastEvent: () => null,
      },
    });
  });

  flush();
  expect(ids()).toContain(id);

  unregister();
  flush();
  expect(ids()).not.toContain(id);
  // The owner is disposed next (afterEach), which runs the registration's own
  // cleanup over an entry that is already gone.
  unregister();
  flush();
  expect(ids()).not.toContain(id);
  expect(diagnostics()).toEqual([]);
});

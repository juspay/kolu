// @vitest-environment happy-dom

/** A PANE THAT DIES BEFORE ITS REGISTRATION SETTLES LEAVES NOTHING.
 *
 *  `registerDiagnostics` hands the register the caller's renderer accessor in
 *  its own body, one settle BEFORE the store row exists. A pane torn down in
 *  that window — the kit's `onReady` ran, the tile was closed in the same
 *  gesture — runs its disposer with no row to delete, and the accessor it
 *  handed over (which closes over the dead pane's signals) must go with it.
 *
 *  The real module register, the real primitive, no doubles. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import {
  getDiagnostics,
  heldRendererIds,
  type Renderer,
  registerDiagnostics,
} from "./useTerminalDiagnostics";

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

const ID = "early-dispose" as TerminalId;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  flush();
  expect(diagnostics()).toEqual([]);
});

const mount = (): (() => void) =>
  createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [renderer] = createSignal<Renderer>("webgl");
    const [term] = createSignal({ cols: 80, rows: 24 });
    const [wanted] = createSignal<{ cols: number; rows: number } | null>(null);
    return registerDiagnostics(ID, {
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

it("drops the renderer of a pane torn down before its registration settles", () => {
  expect(diagnostics()).toEqual([]);

  const unregister = mount();
  // The pane is in the register's renderer map already, and in nothing else:
  // its row lands at the settle that never comes.
  expect(heldRendererIds()).toEqual([ID]);

  // Torn down inside the window, the way `Terminal.tsx`'s `onCleanup` does it.
  unregister();
  dispose?.();
  dispose = undefined;
  flush();

  expect(heldRendererIds()).toEqual([]);
  expect(getDiagnostics().map((entry) => entry.id)).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

it("still drops the renderer of a pane that did settle", () => {
  expect(diagnostics()).toEqual([]);

  const unregister = mount();
  flush();
  expect(heldRendererIds()).toEqual([ID]);
  expect(getDiagnostics().map((entry) => entry.id)).toEqual([ID]);

  unregister();
  dispose?.();
  dispose = undefined;
  flush();

  expect(heldRendererIds()).toEqual([]);
  expect(getDiagnostics().map((entry) => entry.id)).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

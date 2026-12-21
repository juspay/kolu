/** A SHARED VALUE IS BUILT WHEREVER IT IS FIRST ASKED FOR.
 *
 *  `createSharedRoot` builds its value on the first read, under a home owner
 *  of its own ({@link moduleHome}) — and `runWithOwner(null, () => createRoot(…))` is
 *  refused inside an effect's callback: Solid raises
 *  `PRIMITIVE_IN_EFFECT_CALLBACK` and throws, because a root with NO owner
 *  created there has nothing to tie it to. The first reader of an app
 *  singleton is routinely an effect's callback (a verb run from one, a
 *  registration landing from one), so the build has to be parented
 *  explicitly — which is the diagnostic's own repair.
 *
 *  Three builds, each first read from a different phase, and the value has to
 *  be the SAME one afterwards: the point of the helper is one value for the
 *  app, not one per reader. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
} from "solid-js";
import { afterEach, expect, it } from "vitest";
import { createSharedRoot } from "./createSharedRoot";
import { moduleHome } from "./detachedRoot";

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

afterEach(() => {
  flush();
  expect(diagnostics()).toEqual([]);
});

it("builds on a first read made from an effect's callback", () => {
  expect(diagnostics()).toEqual([]);
  let builds = 0;
  const shared = createSharedRoot(() => {
    builds += 1;
    const [value, setValue] = createSignal(0);
    return { doubled: createMemo(() => value() * 2), setValue };
  });

  const read: number[] = [];
  const [tick, setTick] = createSignal(0);
  const dispose = createRoot((disposeRoot) => {
    createEffect(
      tick,
      (at) => {
        // THE FIRST BUILD, from the one phase a detached one is refused in:
        // `shared()` is what runs the factory, and the write it makes is an
        // ordinary one (an effect's callback has no owner).
        shared().setValue(at + 1);
      },
      { name: "firstBuildFromAnArm" },
    );
    return disposeRoot;
  });
  flush();
  read.push(shared().doubled());
  // Two more frames, so the value is read long after its builder's owner has
  // moved on.
  setTick(1);
  flush();
  read.push(shared().doubled());
  setTick(2);
  flush();
  read.push(shared().doubled());

  expect(builds).toBe(1);
  expect(read).toEqual([2, 4, 6]);
  expect(diagnostics()).toEqual([]);

  // The reader's own owner goes; the shared value does not.
  dispose();
  flush();
  shared().setValue(21);
  flush();
  expect(shared().doubled()).toBe(42);
  expect(diagnostics()).toEqual([]);
});

it("keeps a root built under a module home alive past the owner that first built it", () => {
  expect(diagnostics()).toEqual([]);
  const build = moduleHome();
  const [source, setSource] = createSignal(1);
  let doubled!: () => number;
  const dispose = createRoot((disposeRoot) => {
    doubled = build(() => createMemo(() => source() * 2));
    return disposeRoot;
  });
  flush();
  expect(doubled()).toBe(2);
  dispose();
  flush();
  setSource(5);
  flush();
  // Still recomputing: the root is the app's, not the caller's.
  expect(doubled()).toBe(10);
  expect(diagnostics()).toEqual([]);
});

/** An update landing, seen through the SAME shape a real cell subscription
 *  hands the client: one store slot written with `reconcile`, so the value
 *  object keeps its identity across the transition. A watcher keyed on that
 *  object sees nothing; this derivation must see the edge.
 *
 *  The READER IS COUNTED: the landed set is a memo, and whoever announces a
 *  landing reads it. One run per frame that moves it, and no run at all for
 *  a frame that is not a landing — an effect relaying the edge through a
 *  signal woke the reader a pass after the frame instead. */

import type { AgentDistroStatus } from "@kolu/agent-distro/schema";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createEffect, createRoot, createStore, reconcile } from "solid-js";
import { describe, expect, it } from "vitest";
import { landedSet } from "./watchLanding";

/** Solid stages writes and runs effects on a flush; a macrotask tick drains
 *  the queue the way a frame does. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function harness() {
  const [store, setStore] = createStore<{ v: AgentDistroStatus | undefined }>({
    v: undefined,
  });
  // `null` key — positional, the merge `@kolu/surface`'s `reconcileFrame`
  // performs for a cell whose member declares no array identity. The first
  // landing has no store node to reconcile into, so it is a plain write.
  const write = (next: AgentDistroStatus) =>
    setStore((s) => {
      if (s.v === undefined) s.v = next;
      else reconcile(next, null)(s.v);
    });
  /** EVERY ANSWER THE READER SAW, in order — the real reader of the memo,
   *  one entry per run. */
  const seen: Array<string | undefined> = [];
  let dispose = () => {};
  createRoot((d) => {
    dispose = d;
    const landed = landedSet(() => store.v);
    createEffect(landed, (set) => {
      seen.push(set);
    });
  });
  return { store, write, seen, dispose };
}

const JUSPAY = "github:juspay/skills";

/** A ready status: the package `bundle`, and Juspay's profile built at
 *  `profilePath` when given. */
const ready = (
  bundle: string,
  opts: { delivering?: boolean; profilePath?: string } = {},
): AgentDistroStatus => ({
  kind: "ready",
  set: {
    bundle,
    profiles:
      opts.profilePath === undefined
        ? []
        : [{ reference: JUSPAY, name: "juspay", path: opts.profilePath }],
  },
  delivering: opts.delivering ?? false,
  answers: ["--list", "--models"],
});

/** The set `landedFacts` names for a package and its profile builds. */
const set = (...paths: string[]) => JSON.stringify(paths);

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

describe("the landed set", () => {
  it("moves once when another package lands, though the value object never changes identity", async () => {
    const h = harness();
    expect(findings()).toEqual([]);
    h.write(ready("/nix/store/a"));
    await settle();
    const before = h.store.v;
    h.write(ready("/nix/store/a", { delivering: true }));
    await settle();
    h.write(ready("/nix/store/b"));
    await settle();
    // The premise: reconcile kept the same object across the landing.
    expect(h.store.v).toBe(before);
    // One run at creation (nothing has landed), and one for the landing —
    // the two frames that are not landings wake nobody.
    expect(h.seen, "every answer the reader saw").toEqual([
      undefined,
      set("/nix/store/b"),
    ]);
    expect(findings(), "three frames").toEqual([]);
    h.dispose();
  });

  it("a newer profile build over the same package is an update too", async () => {
    const h = harness();
    expect(findings()).toEqual([]);
    h.write(ready("/nix/store/a", { profilePath: "/nix/store/p1" }));
    await settle();
    h.write(ready("/nix/store/a", { profilePath: "/nix/store/p2" }));
    await settle();
    expect(h.seen).toEqual([undefined, set("/nix/store/a", "/nix/store/p2")]);
    expect(findings(), "two frames").toEqual([]);
    h.dispose();
  });

  it("a first delivery or a change of the stack is not an update", async () => {
    const h = harness();
    expect(findings()).toEqual([]);
    h.write({ kind: "downloading", profiles: [] });
    await settle();
    h.write(ready("/nix/store/a"));
    await settle();
    h.write(ready("/nix/store/c", { profilePath: "/nix/store/p1" }));
    await settle();
    expect(h.seen, "the reader ran once, at creation").toEqual([undefined]);
    expect(findings(), "three frames").toEqual([]);
    h.dispose();
  });
});

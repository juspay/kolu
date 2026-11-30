/** THE JOIN BETWEEN A HOST'S DERIVED LANDINGS AND THE ONE VISIT TRAIL.
 *
 *  A host scope is born LAZILY, on first activation, and the landings its own
 *  derivation made (`createViewState`'s `derivedLandings` — the boot pick, and
 *  the survivor an auto-switch hands a departing tile's slot to) are joined
 *  into `useVisitRecency`'s trail by `hostScopes`' registry.
 *
 *  So the trail gains a source AFTER its readers have already run, and the
 *  reader that proves the join is tracked is the one nobody drives: the
 *  persistence effect inside `useVisitRecency`, which writes the whole merged
 *  trail to `localStorage` — what the NEXT boot reads. Joined through a plain
 *  map, that effect is never told, and the second host's landing never reaches
 *  the disk: its tiles rank at the next boot as if the host had never been
 *  opened.
 *
 *  Everything below the `./wire` stand-in is the real code: the real
 *  `scopedByEntry` owner over the shared mock `padiMap`, each host's real
 *  `createHostWire` / `createBootPick` / `createViewState`, and the real
 *  `useVisitRecency`. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { HostKey } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, createSignal } from "solid-js";
import { beforeEach, expect, it, vi } from "vitest";

const bag = vi.hoisted(() => ({
  activeHost: (() => ({ kind: "local" })) as () => HostKey,
}));

vi.mock("../wire", async () => {
  const { Effect } = await import("effect");
  const { mockPadiMap, mockGroundedActiveHost } = await import(
    "./mockHostMap.testlib"
  );
  return {
    padiMap: mockPadiMap,
    activeHost: () => bag.activeHost(),
    groundedActiveHost: mockGroundedActiveHost(() => bag.activeHost()),
    // The active-tile report a landing fires — forked, nothing reads it.
    padiRpcOf: () => ({ chrome: { setActive: () => Effect.void } }),
  };
});

import { useVisitRecency } from "../terminal/visitRecency";
import { activeScope } from "./hostScopes";
import { addHost, resetHosts, seedCensus } from "./mockHostMap.testlib";

/** Let a scope's birth finish: Solid drains the keying effects on a
 *  microtask, the host's keys stream carries its first frame across an Effect
 *  fiber, the census it feeds settles, and the registration the scope makes
 *  once settled lands in the flush after that. Four macrotask ticks is that
 *  chain with slack. Named `settle` so it does not shadow Solid's own
 *  `flush`. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++)
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const HOST_A: HostKey = { kind: "remote", target: "A" };
const HOST_B: HostKey = { kind: "remote", target: "B" };
const TILE_A = "a-1" as TerminalId;
const TILE_B = "b-1" as TerminalId;

const STORAGE_KEY = "kolu-visit-recency";

/** What the next boot would read — the persistence effect's own output. */
const persisted = (): { hostKey: string; terminalId: string }[] =>
  JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

const [driveHost, setDriveHost] = createSignal<HostKey>(HOST_A);
bag.activeHost = driveHost;

beforeEach(() => {
  resetHosts();
  localStorage.removeItem(STORAGE_KEY);
});

it("a host scope born after the trail's readers ran joins its landing to them", async () => {
  // Both hosts hold one tile. A is activated first, so its scope — and with it
  // `useVisitRecency` and the persistence effect that reads the whole trail —
  // is already standing when B's scope is born.
  seedCensus(HOST_A, [TILE_A]);
  seedCensus(HOST_B, [TILE_B]);
  const painted: (string | null)[] = [];
  const dispose = createRoot((d) => {
    // The trail store, built before either scope: its persistence effect is a
    // reader that has already run by the time B joins.
    useVisitRecency();
    // THE CANVAS — the standing reader of the ACTIVE host's view that opens
    // that host's wire in the app. Without one, a scope's subscriptions are
    // never read and its boot pick never has a census to answer from.
    createEffect(
      () => activeScope()?.view.activeId() ?? null,
      (tile) => {
        painted.push(tile);
      },
    );
    return d;
  });
  try {
    setDriveHost(HOST_A);
    addHost(HOST_A);
    await settle();
    expect(painted.at(-1)).toBe(TILE_A);
    expect(activeScope()?.view.activeId()).toBe(TILE_A);
    expect(persisted().map((e) => e.terminalId)).toEqual([TILE_A]);
    expect(diagnostics()).toEqual([]);

    // B joins the pool and the tab switches to it: B's scope is born, its boot
    // pick lands on its tile, and its fold carries that landing. NOTHING ELSE
    // moves — no gesture, no write to the trail.
    setDriveHost(HOST_B);
    addHost(HOST_B);
    await settle();
    expect(activeScope()?.view.activeId()).toBe(TILE_B);

    // The standing reader saw it: the next boot ranks B's tile from the disk.
    // SORTED, because the two hosts' folds TIE — neither reads a clock, and
    // both rank one past the same (empty) written ceiling — so which of them
    // leads is the registry's insertion order, not a fact about the landings.
    expect(
      persisted()
        .map((e) => e.terminalId)
        .sort(),
    ).toEqual([TILE_A, TILE_B]);
    expect(diagnostics()).toEqual([]);

    // And a host LEAVING the pool takes its landing out of the trail the same
    // way — the registry entry dies with the owner.
    resetHosts();
    await settle();
    expect(persisted()).toEqual([]);
    expect(diagnostics()).toEqual([]);
  } finally {
    dispose();
  }
});

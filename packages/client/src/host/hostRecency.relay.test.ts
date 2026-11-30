/** THREE HOST SWITCHES, COUNTED AT THE REAL HOST ROWS.
 *
 *  The trail is written WHERE THE HOST IS SEATED (`wire.ts`'s `seatActiveHost`
 *  → `host/hostSeat.ts`), in the same synchronous frame as the active-host
 *  write. The reader that proves it is the palette's root index, which folds
 *  BOTH legs of one switch in a single memo — `deps.activeHost()` and, inside
 *  `hostRootActions`, the trail itself (`commands.tsx:254-256` →
 *  `palette/hostActions.ts:39`). Recorded from an effect instead, that memo
 *  answers TWICE per switch: once with the new host and the stale trail (⌘⇧H
 *  highlighting the wrong row), then again when the write relays in.
 *
 *  So the case counts that memo's runs — EXACTLY ONE per switch — beside what
 *  it answered, and drains Solid's diagnostics empty, `info` included. Three
 *  switches, because an advisory tear escalates to a warning on the third.
 *
 *  The `./wire` stand-in is the SEAT: the active-host signal plus the real
 *  `hostSeated` announcement over it, only on a real host change — which is
 *  what `wire.ts` does at the write. Everything downstream of it (the trail,
 *  the registry, the rows, the highlight rule) is the real code. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import { createEffect, createMemo, createRoot, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";

const bag = vi.hoisted(() => ({
  // Both set inside the mock factory (hoisted above the imports it needs).
  active: (): HostKey => ({ kind: "local" }),
  setActive: (_h: HostKey) => {},
}));

vi.mock("../wire", async () => {
  const { createSignal, createMemo, createRoot } = await import("solid-js");
  const { encodeHostKey } = await import("kolu-common/hostKey");
  const { hostSeated } = await import("./hostSeat");
  const [active, setActive] = createSignal<HostKey>({ kind: "local" });
  bag.active = active;
  // THE SEAT, spelled as `wire.ts` spells it: write the active-host pref, then
  // announce the switch — synchronously, and only when the ENCODED host
  // changed, so a fresh-but-equal `HostKey` stamps nothing.
  bag.setActive = (h: HostKey) => {
    const enc = encodeHostKey(h);
    const switched = enc !== encodeHostKey(active());
    setActive(h);
    if (switched) hostSeated(enc);
  };
  return {
    encActiveHost: createRoot(() => createMemo(() => encodeHostKey(active()))),
    // The boot entry is seeded off THIS, as `wire.ts` exposes it: what the
    // active-host pref's stored string parsed to, which for this tab is local.
    encBootHost: "local",
    // Every pool host reads connected — the row's status text, not the rank.
    padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
  };
});

import { hostRootActions } from "../palette/hostActions";
import { defaultSelectionIndex } from "../palette/rootIndex";

const LOCAL: HostKey = { kind: "local" };
const GPU: HostKey = { kind: "remote", target: "gpu-box" };
const BUILDER: HostKey = { kind: "remote", target: "builder" };
// Membership order, which is the order the rows paint in — deliberately NOT the
// visit order, so a pass by accident of position can't happen.
const POOL = [LOCAL, GPU, BUILDER];

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

it("records three switches in one reader run each", () => {
  /** What the victim answered, one entry per run. */
  const runs: (string | undefined)[] = [];
  const built = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    // THE READER, as the root index folds it: the host rows are built from the
    // pool and the ACTIVE host, each row carrying its stamp from the trail, and
    // the default highlight is read off them. Both legs — the switch and the
    // trail it is recorded in — in one memo.
    const landing = createMemo(
      () => {
        const active = bag.active();
        const rows = hostRootActions(POOL, active, () => {});
        const name =
          rows[
            defaultSelectionIndex(
              rows,
              { hostKey: encodeHostKey(active), terminalId: null },
              "",
            )
          ]?.name;
        runs.push(name);
        return name;
      },
      { name: "commands.hostRows" },
    );
    // STANDING, as an open palette holds it: a memo nobody reads never re-runs,
    // and a reader that never re-runs cannot be torn.
    createEffect(landing, () => {});
    return { landing };
  });
  flush();
  // The boot host's own seeding is not this case's subject.
  expect(diagnostics()).toEqual([]);
  runs.length = 0;

  // Each switch, and the host it must leave highlighted — the way back, so
  // Enter toggles the last two. The third is where an advisory tear escalates.
  const rounds = [
    [GPU, "local"],
    [BUILDER, "gpu-box"],
    [GPU, "builder"],
  ] as const;
  for (const [to, back] of rounds) {
    bag.setActive(to);
    flush();

    // ONE RUN PER SWITCH, and it is the settled answer: ⌘⇧H highlights the host
    // you came from, first time.
    expect(runs).toEqual([back]);
    expect(built.landing()).toBe(back);
    expect(diagnostics()).toEqual([]);
    runs.length = 0;
  }
});

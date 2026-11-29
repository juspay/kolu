import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { HydrationPhase } from "../hostScope/createSessionRestore";
import { type SplitAdoptPorts, useAdoptNewSplit } from "./useAdoptNewSplit";

const T = (s: string) => s as TerminalId;

/** Let Solid flush queued effects (they run on a microtask, not inside the
 *  synchronous `createRoot` call). Mirrors useActiveReconcile.test. */
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Mount `useAdoptNewSplit` over signal-backed list/parents/host/phase, with
 *  spy sub-panel ports. There is no tab port: which pane a tile shows — and
 *  the don't-steal rule that keeps an arrival from yanking it — is the pane
 *  chrome's own derivation over the census (`useSubPanel`), covered against
 *  the real one in `useAdoptNewSplit.subPanel.test.ts`. */
function setupAdopt(init: {
  rawIds: TerminalId[];
  parents: Record<string, TerminalId | null>;
  phase?: HydrationPhase;
  host?: string;
}) {
  const calls = {
    planExpandPanel: vi.fn<(parentId: TerminalId) => () => void>(
      () => () => {},
    ),
    seedSplitTab: vi.fn<(subId: TerminalId, parentId: TerminalId) => void>(),
  };
  let handles!: {
    setRawIds: (v: TerminalId[]) => void;
    setParents: (v: Record<string, TerminalId | null>) => void;
    setPhase: (v: HydrationPhase) => void;
    setHost: (v: string) => void;
    calls: typeof calls;
    dispose: () => void;
  };
  createRoot((dispose) => {
    const [rawIds, setRawIds] = createSignal<TerminalId[]>(init.rawIds);
    const [parents, setParents] = createSignal(init.parents);
    const [phase, setPhase] = createSignal<HydrationPhase>(
      init.phase ?? "seeded",
    );
    const [host, setHost] = createSignal(init.host ?? "local");
    const ports: SplitAdoptPorts = {
      planExpandPanel: calls.planExpandPanel,
      // Both ids in the plan, the way the right panel takes them: the spy
      // records (subId, parentId) when the SEED runs, so the assertions below
      // are unchanged.
      seedSplitTab: (parentId, subId) => () =>
        calls.seedSplitTab(subId, parentId),
    };
    useAdoptNewSplit({
      rawList: rawIds,
      parentOf: (id) => parents()[id] ?? null,
      activeHostKey: host,
      restorePhase: phase,
      ports,
    });
    handles = {
      setRawIds,
      setParents,
      setPhase,
      setHost,
      calls,
      dispose,
    };
  });
  return handles;
}

describe("useAdoptNewSplit — adopt an externally-created split", () => {
  it("(a) a new split in a seeded session expands the panel AND selects the tab", async () => {
    // Parent P exists (top-level), no splits yet.
    const h = setupAdopt({ rawIds: [T("P")], parents: { P: null } });
    await tick();
    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();

    // padi-tui creates a split under P — arrives on the list with parentId = P.
    h.setParents({ P: null, S: T("P") });
    h.setRawIds([T("P"), T("S")]);
    // Both halves of the delta land in ONE frame, as the server's tick does.
    flush();

    expect(h.calls.planExpandPanel).toHaveBeenCalledWith(T("P"));
    // The arrival also gets the parent's panel tab, so clicking into it does
    // not flip the panel from Inspector to Code.
    expect(h.calls.seedSplitTab).toHaveBeenCalledWith(T("S"), T("P"));
    h.dispose();
  });

  it("(b) a second split still expands the parent's panel", async () => {
    // P already has an active split S1 the user is working in.
    const h = setupAdopt({
      rawIds: [T("P"), T("S1")],
      parents: { P: null, S1: T("P") },
    });
    await tick();

    // A second split S2 arrives via padi-tui.
    h.setParents({ P: null, S1: T("P"), S2: T("P") });
    h.setRawIds([T("P"), T("S1"), T("S2")]);
    flush();

    expect(h.calls.planExpandPanel).toHaveBeenCalledWith(T("P")); // still opens
    h.dispose();
  });

  it("(c) does NOT adopt during load/restore (phase not seeded), then DOES adopt a later live arrival", async () => {
    // Initial load: the host has not seeded yet, and a restored split streams in.
    const h = setupAdopt({
      rawIds: [T("P")],
      parents: { P: null },
      phase: "decided",
    });
    await tick();

    // Restored split S1 arrives while NOT seeded — hydration owns its tab, so the
    // adopt hook must stay quiet (but record S1 as baseline).
    h.setParents({ P: null, S1: T("P") });
    h.setRawIds([T("P"), T("S1")]);
    flush();
    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();
    expect(h.calls.seedSplitTab).not.toHaveBeenCalled();

    // Session seeds. Flipping phase alone must NOT retroactively adopt S1 — it's
    // baseline, not an arrival (phase is sampled, so the effect doesn't even run).
    h.setPhase("seeded");
    await tick();
    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();

    // NOW a genuinely-new split S2 arrives live → adopted.
    h.setParents({ P: null, S1: T("P"), S2: T("P") });
    h.setRawIds([T("P"), T("S1"), T("S2")]);
    flush();
    expect(h.calls.planExpandPanel).toHaveBeenCalledWith(T("P"));
    expect(h.calls.seedSplitTab).toHaveBeenCalledExactlyOnceWith(
      T("S2"),
      T("P"),
    );
    h.dispose();
  });

  it("(g) seeds the tab from the arrival's TRUE parent — a nested external split", async () => {
    // A split S of tile P already exists; an agent hangs a grandchild G under S.
    // The tab seed must read S (the pane G was split from), not the root tile P —
    // and the panel CHROME must still key on P.
    const h = setupAdopt({
      rawIds: [T("P"), T("S")],
      parents: { P: null, S: T("P") },
    });
    await tick();

    h.setParents({ P: null, S: T("P"), G: T("S") });
    h.setRawIds([T("P"), T("S"), T("G")]);
    flush();

    expect(h.calls.seedSplitTab).toHaveBeenCalledExactlyOnceWith(
      T("G"),
      T("S"),
    );
    expect(h.calls.planExpandPanel).toHaveBeenCalledExactlyOnceWith(T("P"));
    h.dispose();
  });

  it("(d) a top-level arrival is ignored — only splits (parentId) are adopted", async () => {
    const h = setupAdopt({ rawIds: [T("P")], parents: { P: null } });
    await tick();

    // A second top-level tile Q — not a split.
    h.setParents({ P: null, Q: null });
    h.setRawIds([T("P"), T("Q")]);

    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();
    expect(h.calls.seedSplitTab).not.toHaveBeenCalled();
    h.dispose();
  });

  it("(e) subs present at mount are baseline — never adopted", async () => {
    // Reload lands with a split already present (hydration will restore its state).
    const h = setupAdopt({
      rawIds: [T("P"), T("S")],
      parents: { P: null, S: T("P") },
    });
    await tick();

    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();
    h.dispose();
  });

  it("(f) a HOST SWITCH rebaselines — the switched-to host's existing splits are NOT adopted", async () => {
    // Host A: parent P with split S already open.
    const h = setupAdopt({
      rawIds: [T("P"), T("S")],
      parents: { P: null, S: T("P") },
      host: "local",
    });
    await tick();

    // Switch to host B, whose list already carries a split (B2 under B1). The host
    // token flips AND the list re-keys together — B's existing split must NOT be
    // read as an arrival.
    h.setParents({ B1: null, B2: T("B1") });
    h.setRawIds([T("B1"), T("B2")]);
    h.setHost("remote:B");
    // The token flip and the re-keyed list land in ONE frame, as a switch does.
    flush();
    expect(h.calls.planExpandPanel).not.toHaveBeenCalled();

    // A genuinely-new split on B (B3) THEN arrives → adopted (baseline advanced to B).
    h.setParents({ B1: null, B2: T("B1"), B3: T("B1") });
    h.setRawIds([T("B1"), T("B2"), T("B3")]);
    flush();
    expect(h.calls.planExpandPanel).toHaveBeenCalledWith(T("B1"));
    expect(h.calls.seedSplitTab).toHaveBeenCalledWith(T("B3"), T("B1"));
    h.dispose();
  });
});

/** Composed with hydration, the way the composition root (useTerminals.ts) wires
 *  them: `useAdoptNewSplit` and a hydration effect that flips the restore latch to
 *  `seeded` on the flush where the last restored terminal's metadata arrives. The
 *  end-to-end invariant this guards: a RESTORED split delivered on that seed-
 *  boundary flush is NOT false-adopted (which would re-open a persisted-collapsed
 *  panel and persist the wrong state), yet a genuinely-new split arriving LATER —
 *  the real feature — still is. The safety rests on run order the way production
 *  wires it: `useAdoptNewSplit` is created before `useSessionRestore`, and at
 *  equal depth Solid runs effects in creation order, so adopt samples the
 *  pre-flip `decided`. This test reproduces that production scheduling. */
describe("useAdoptNewSplit — composed with hydration", () => {
  it("baselines a restored split on the seed-boundary flush, then adopts a later live split", async () => {
    const latch = { phase: "decided" as HydrationPhase };
    const calls = {
      planExpandPanel: vi.fn<(parentId: TerminalId) => () => void>(
        () => () => {},
      ),
      seedSplitTab: vi.fn<(subId: TerminalId, parentId: TerminalId) => void>(),
    };
    let handles!: {
      deliverSeedBoundary: () => void;
      deliverLiveSplit: () => void;
      dispose: () => void;
    };
    createRoot((dispose) => {
      const [rawIds, setRawIds] = createSignal<TerminalId[]>([T("P")]);
      const [parents, setParents] = createSignal<
        Record<string, TerminalId | null>
      >({ P: null });
      // Production order: adopt is created BEFORE the hydration stand-in.
      useAdoptNewSplit({
        rawList: rawIds,
        parentOf: (id) => parents()[id] ?? null,
        activeHostKey: () => "local",
        restorePhase: () => latch.phase,
        ports: {
          planExpandPanel: calls.planExpandPanel,
          seedSplitTab: (parentId, subId) => () =>
            calls.seedSplitTab(subId, parentId),
        },
      });
      // Hydration stand-in: once the restored split S's metadata has arrived (the
      // seed boundary), flip the latch to `seeded` — the same non-reactive write
      // `markSeeded` makes inside the real hydration effect.
      createEffect(
        () => parents().S === T("P"),
        (restoredSplitArrived) => {
          if (restoredSplitArrived && latch.phase === "decided") {
            latch.phase = "seeded";
          }
        },
      );
      handles = {
        deliverSeedBoundary: () => {
          setParents({ P: null, S: T("P") });
          setRawIds([T("P"), T("S")]);
        },
        deliverLiveSplit: () => {
          setParents({ P: null, S: T("P"), S2: T("P") });
          setRawIds([T("P"), T("S"), T("S2")]);
        },
        dispose,
      };
    });
    await tick();

    // Seed-boundary flush: the restored split S arrives AND hydration seeds in the
    // same batch. S must be baselined, not adopted.
    handles.deliverSeedBoundary();
    flush();
    expect(calls.planExpandPanel).not.toHaveBeenCalled();
    expect(calls.seedSplitTab).not.toHaveBeenCalled();

    // Later, a genuinely-new split S2 arrives while seeded — the real feature.
    handles.deliverLiveSplit();
    flush();
    expect(calls.planExpandPanel).toHaveBeenCalledWith(T("P"));
    expect(calls.seedSplitTab).toHaveBeenCalledWith(T("S2"), T("P"));
    handles.dispose();
  });
});

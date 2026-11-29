/** Adopt an externally-created split — the ARRIVAL mirror of useActiveReconcile.
 *
 *  A split created OUTSIDE the browser (`kolu create --parent`, another
 *  client, a future API) reaches the daemon via
 *  `lifecycle.create({placement: {kind: "child-of", parentId}})`
 *  and shows up on the terminals collection. Two of the three BROWSER-LOCAL
 *  steps the manual split path does (`useTerminalCrud.handleCreateSubTerminal`)
 *  are functions of that census, and are DERIVED from it in the flush the
 *  arrival lands: which pane the tile shows (`useSubPanel`'s chrome store,
 *  don't-steal rule included — a tile with an active split keeps it) and the
 *  tile's panel OPENING to show it at all (`splitPanelState`, which owns the
 *  write that open owes the server, because the value it shows and the value
 *  it writes have to be one decision).
 *
 *  WHAT IS NOT A FUNCTION OF THE CENSUS IS THIS HOOK'S: the arrival's own
 *  RIGHT-PANEL tab, inherited from the pane it is a split of, so an
 *  externally-created split does not flip the panel from Code to Inspector
 *  when you click into it. That is a one-shot about where the newcomer CAME
 *  FROM — a fact the census no longer carries a frame later — and this hook
 *  is the ONE place that sees every new split, whether it came from an agent,
 *  `kolu create --parent`, or MCP `lifecycle_create {child-of}`.
 *
 *  Adopt only in a LIVE, seeded session. During initial load / restore /
 *  supervised recycle the host is not `seeded` and `useSessionRestore` owns the
 *  sub-panel tabs (it restores the persisted collapsed state and picks
 *  `subIds[0]`); adopting there would fight hydration. The restore `phase` is
 *  DELIBERATELY non-reactive (`createSessionRestore`), so it is SAMPLED, never
 *  tracked — and the baseline can't lean on reacting to the seed transition:
 *  a sub present before the host seeds lands in the memo's PREVIOUS snapshot on
 *  the next tick, so it is baseline (never a false arrival), and only a
 *  genuinely-new sub that appears WHILE seeded is adopted. */

import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createEffect, untrack } from "solid-js";
import type { HydrationPhase } from "../hostScope/createSessionRestore";
import { createHostScopedParentSnapshot } from "./parentSnapshot";
import type { ParentEdge } from "./terminalTree";

/** The seam a new split drives — read live, acted on to adopt. Bundled so the
 *  hook is a pure function of (ports, list, phase): unit-testable with plain
 *  spies, wired once in useTerminals. */
export interface SplitAdoptPorts {
  /** Give the new split the panel tab of the terminal it is a child of, so an
   *  externally-created split does not flip the panel from Code to Inspector
   *  when you click into it. A no-op when the split already carries panel
   *  state (the browser create path seeds synchronously; a creator may have
   *  passed one). Takes BOTH ids, because both are known in the compute —
   *  which is where every read it makes belongs. */
  seedSplitTab: (parentId: TerminalId, subId: TerminalId) => () => void;
}

export function useAdoptNewSplit(deps: {
  /** Raw list keys (all ids — top-level AND sub — membership-driven). */
  rawList: Accessor<readonly TerminalId[]>;
  /** The store's live parent EDGE: `null` for a top-level tile, `undefined`
   *  when the id is absent from the census. Three-valued on purpose — the walk
   *  below must stop at a departed ancestor instead of climbing through it and
   *  expanding a dead tile's panel. */
  parentOf: ParentEdge;
  /** The canonical ACTIVE-host key. Carried in the snapshot so a host SWITCH
   *  rebaselines (its existing splits are not mass arrivals) — the same disjoint
   *  id-space concern useActiveReconcile guards. */
  activeHostKey: () => string;
  /** SAMPLED restore phase for the active host (non-reactive by design). */
  restorePhase: () => HydrationPhase;
  ports: SplitAdoptPorts;
}) {
  // A live snapshot of every SUB terminal's parentId (top-level ids excluded — a
  // sub-only projection, so `equals` fires only on a SUB change), in key order,
  // tagged with the active host. The shared factory owns the host-tag, seed, and
  // gate (sub membership/parent change or host switch) — one construction with the
  // reconcile sibling, differing only in this map projection.
  const snapshot = createHostScopedParentSnapshot<TerminalId>(
    "adoptParentSnapshot",
    deps.rawList,
    deps.activeHostKey,
    deps.parentOf,
    (edges) => {
      const m = new Map<TerminalId, TerminalId>();
      for (const { id, parent } of edges) {
        // Both non-sub answers skip: `null` is a top-level tile, `undefined` is
        // an id whose record has not arrived — neither is a split arrival.
        if (parent != null) m.set(id, parent);
      }
      return m;
    },
  );

  /** The seeds one pass owes, decided in the compute and run in the effect:
   *  the read (the arrival's source pane, and whatever panel record it already
   *  carries) happens in the compute, and what travels is the write, because
   *  an effect callback is a strict-read window.
   *
   *  Neither of the census's own answers is here: which pane the tile shows
   *  (`useSubPanel`'s chrome store) and whether its panel is open at all
   *  (`splitPanelState`) are derived in the flush the arrival landed — a
   *  frame earlier than this arm, and with no reader of the census left
   *  torn. */
  interface AdoptPass {
    readonly snap: { host: string; map: Map<TerminalId, TerminalId> };
    readonly seeds: readonly (() => void)[];
  }
  createEffect(
    (prev?: AdoptPass): AdoptPass => {
      const curr = snapshot();
      const prevSnap = prev?.snap;
      // First run OR a host SWITCH — advance the baseline and seed NONE: a fresh
      // host's existing splits are not arrivals. The baseline is the pass's
      // own previous value, so the switched-to host's subs land in it next tick
      // for free — no manual accumulator to reset.
      if (prevSnap === undefined || curr.host !== prevSnap.host)
        return { snap: curr, seeds: [] };
      // Not seeded (load/restore/recycle) → hydration owns the panel; we skip,
      // but `curr` still becomes next tick's baseline, so a sub seen while
      // unseeded is baseline, never a deferred false arrival. SAMPLED
      // (untracked): a phase flip alone must not adopt anything — only a
      // snapshot change may.
      if (untrack(deps.restorePhase) !== "seeded")
        return { snap: curr, seeds: [] };
      // Arrivals are curr − prev: a sub in the live map absent from last tick's.
      const seeds: (() => void)[] = [];
      for (const [subId, parentId] of curr.map) {
        if (prevSnap.map.has(subId)) continue;
        // The tab is inherited from the pane the newcomer was split FROM —
        // its true parent, not the root tile. A SAMPLE of the current state:
        // the snapshot is what wakes this, exactly as the retired
        // `on(snapshot, …)` form had it.
        seeds.push(untrack(() => deps.ports.seedSplitTab(parentId, subId)));
      }
      return { snap: curr, seeds };
    },
    ({ seeds }) => {
      // ONE WRITE, INLINE, AND IT IS NOT REACTIVE STATE THIS CENSUS'S READERS
      // FOLD: the arrival's own panel record, persisted on the server. The
      // two that used to make this arm a relay — the tile's `activeSubTab`
      // and its saved split — are derivations over the census now.
      for (const seed of seeds) seed();
    },
    { name: "adoptNewSplit" },
  );
}

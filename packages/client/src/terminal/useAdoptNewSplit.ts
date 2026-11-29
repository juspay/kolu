/** Adopt an externally-created split — the ARRIVAL mirror of useActiveReconcile.
 *
 *  A split created OUTSIDE the browser (`kolu create --parent`, another
 *  client, a future API) reaches the daemon via
 *  `lifecycle.create({placement: {kind: "child-of", parentId}})`
 *  and shows up on the terminals collection — but nothing runs the two
 *  BROWSER-LOCAL steps the manual split path does (`useTerminalCrud.
 *  handleCreateSubTerminal`): expand the parent's sub-panel and select the new
 *  tab. Without them the sub-panel keeps its prior state and the new sub's body
 *  never paints — its `visible` gate is `activeSubTab() === subId`, and no one
 *  set `activeSubTab`. This hook closes that gap by REACTING to the arrival on
 *  the list, so a split from ANY actor behaves like a manual one.
 *
 *  It is also the ONE place that sees every new split, so the new split's panel
 *  tab is seeded here too (`seedSplitTab`) — only this funnel covers an
 *  agent-created, `kolu create --parent`, or MCP `lifecycle_create {child-of}`
 *  split.
 *
 *  Expand-but-don't-steal: a new split ALWAYS expands the parent's panel (like a
 *  manual create), but becomes the ACTIVE tab only when the parent has no active
 *  split — an arrival never yanks the view off a split you're already working in.
 *  A plain `activeSubTab === null` check suffices because `evictTerminal` clears
 *  the active tab when a parent's last split departs (the reconcile), so the tab
 *  is null-or-live by invariant — never dangling at a gone sub.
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
import { containingTileOf, type ParentEdge } from "./terminalTree";

/** The sub-panel seams a new split drives — read live, mutated to adopt. Bundled
 *  so the hook is a pure function of (ports, list, phase): unit-testable with
 *  plain spies, wired once in useTerminals. */
export interface SplitAdoptPorts {
  /** Reader half of "expand the parent's sub-panel" (idempotent) — run on every
   *  adopted split. Two phases because the adoption is decided in an effect:
   *  the plan reads the tile's saved split, the actor writes the new one. */
  planExpandPanel: (parentId: TerminalId) => () => void;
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

  /** One split to adopt, decided in the compute and acted on in the effect.
   *  Every read the adoption needs — the root tile walk, the source pane's
   *  panel record — happens in the compute; what travels is the writes,
   *  because an effect callback is a strict-read window.
   *
   *  The tile's `activeSubTab` is NOT among them: which pane a tile shows is
   *  a function of the census, derived by `useSubPanel`'s chrome store in the
   *  flush the arrival landed — a frame earlier than this arm, and with no
   *  reader of the census left torn. The don't-steal rule is the derivation's
   *  too: only a tile with no active split adopts the newcomer. */
  interface Adoption {
    /** Seed the arrival's panel tab from the pane it is a split of. */
    readonly seed: () => void;
    /** Open the root tile's panel. */
    readonly expand: () => void;
  }
  interface AdoptPass {
    readonly snap: { host: string; map: Map<TerminalId, TerminalId> };
    readonly adopt: readonly Adoption[];
  }
  createEffect(
    (prev?: AdoptPass): AdoptPass => {
      const curr = snapshot();
      const prevSnap = prev?.snap;
      // First run OR a host SWITCH — advance the baseline and adopt NONE: a fresh
      // host must not auto-open its existing splits. The baseline is the pass's
      // own previous value, so the switched-to host's subs land in it next tick
      // for free — no manual accumulator to reset.
      if (prevSnap === undefined || curr.host !== prevSnap.host)
        return { snap: curr, adopt: [] };
      // Not seeded (load/restore/recycle) → hydration owns the tabs; we skip, but
      // `curr` still becomes next tick's baseline, so a sub seen while unseeded is
      // baseline, never a deferred false arrival. SAMPLED (untracked): a phase
      // flip alone must not adopt anything — only a snapshot change may.
      if (untrack(deps.restorePhase) !== "seeded")
        return { snap: curr, adopt: [] };
      // Arrivals are curr − prev: a sub in the live map absent from last tick's.
      const adopt: Adoption[] = [];
      for (const [subId, parentId] of curr.map) {
        if (prevSnap.map.has(subId)) continue;
        adopt.push(
          untrack(() => {
            // Sub-panel chrome is keyed on the ROOT tile. A nested create
            // (`parentId` = a middle split) must expand that tile's panel,
            // not a middle node that has no canvas chrome of its own. The
            // tree walk is a SAMPLE of the current state — the snapshot is
            // what wakes this, exactly as the retired `on(snapshot, …)` form
            // had it.
            const tileId = containingTileOf(parentId, deps.parentOf);
            return {
              seed: deps.ports.seedSplitTab(parentId, subId),
              expand: deps.ports.planExpandPanel(tileId),
            };
          }),
        );
      }
      return { snap: curr, adopt };
    },
    ({ adopt }) => {
      if (adopt.length === 0) return;
      // TWO WRITES, INLINE, AND NEITHER IS REACTIVE STATE THIS CENSUS'S
      // READERS FOLD: the arrival's own panel record (its tab, inherited
      // from the pane it is a split of) and the tile's saved split, both
      // persisted on the server — the tile's `collapsed` without an
      // optimistic entry, because the arrival is the server's own news and
      // its echo is one delta behind it (`splitPanelState.planPersist`).
      // What used to make this arm a relay — the tile's `activeSubTab` — is
      // the chrome store's derivation now.
      for (const { seed, expand } of adopt) {
        seed();
        expand();
      }
    },
    { name: "adoptNewSplit" },
  );
}

/** **"Ranked" in this module's name is HISTORICAL — it classifies, in creation
 *  order, and sorts nothing.** `dockRowRanking.ts` / `rankDockRows` /
 *  `RankedDockRow` / `rankSubTree` kept their names through the #2141 change
 *  that deleted the dock's three sorts; read every "rank" below as "classify".
 *  Renaming them touches every dock surface at once, so it is a standing
 *  follow-up rather than a rider on the change that made the names stale.
 *
 *  Dock row classification — the single source for "what live terminals does
 *  the dock show, and how is each one classified".
 *
 *  It owns the row SET (which terminals earn a row, and each row's order
 *  bucket, paint bucket, attention flag and recency key) plus `tsRank`.
 *
 *  **It sorts nothing.** Rows come out in the order the ids arrived, which is
 *  padi's registry insertion order — the creation order `listTerminals` already
 *  contracts ("new terminals append to the tail; clients render this order
 *  directly"). That order survives a browser reload and a reconnect (both
 *  re-read the same full snapshot), a sleep/wake (the entry keeps its `Map`
 *  slot), a cold-boot restore, and — since #2141 taught its reattach to rebuild
 *  in one saved-order walk — a padi restart with surviving PTYs.
 *
 *  The dock used to discard all of that and re-sort by `ts`, which made
 *  every row's position a function of a clock nobody controls: a background
 *  agent finishing a turn reshuffled the list, and `Cmd+1..9` — bound to this
 *  order — meant something different every few minutes. Recency did not stop
 *  being visible; it stopped deciding WHERE a row sits. It still keys the
 *  activity window and the row's own "3m ago" cell (`ts`, below).
 *
 *  Urgency did not stop mattering either: a row blocked on you is surfaced by
 *  the dock's pinned needs-you strip ({@link needsYouEntries} → `dockTree.needsYou`),
 *  a fixed place that fills and empties, rather than by floating the row up
 *  through a list that then reflows around it.
 *
 *  Desktop `Dock.tsx`, the touch `DockList.tsx`, and the `Cmd+1..9`
 *  keyboard shortcut all read the same rows, through the same tree, so the
 *  visual row order and the row that a numeric shortcut activates can
 *  never disagree. Without this single source the Alt-held hint chips
 *  can lie about which terminal `Cmd+N` targets — the dock paints rows
 *  with parked terminals dimmed and pushed down, but a parallel
 *  derivation in `ActionContext.dockOrderedIds` would send the keystroke
 *  somewhere else entirely.
 *
 *  The agent-state core — awaiting/working/idle and their needs-you-first
 *  rank — is the shared `agentProjection` (`agentUrgency` · `URGENCY_RANK`),
 *  so the dock ranks a given agent state identically to every `agentProjection`
 *  consumer (one source, pinned by the dock ⇄ agentProjection parity test).
 *  The dock then layers its OWN overlays on top: `sleeping` (a deliberate
 *  dormant state), `parked` (the staleness window), and `none` (a
 *  never-touched plain shell) — the quieter tail below the three shared
 *  buckets. `dockModel.ts`'s `paintBucket` is the orthogonal PAINT fold (tile
 *  aura / minimap / switcher columns / title pip), kept separate so the two
 *  enums can't collide. */

import {
  activeArm,
  sleepingArm,
  type TerminalMetadata,
} from "@kolu/padi-client/surface";
import {
  type DockPaintBucket,
  type DockRowBucket,
  dockOverlayBucket,
  paintDockRow,
  type UnparkedPaintBucket as SubDockPaintBucket,
} from "@kolu/solid-dockrow/rowValues";
import {
  type AttentionClass,
  agentUrgency,
  type TerminalId,
} from "kolu-common/surface";
import { match, P } from "ts-pattern";
import type { PaneNode } from "../../terminal/terminalTree";
import { sameEach } from "../../sameItems";
import { sameMembers } from "@kolu/surface/solid";

// The row's PAINT fold — `DockRowBucket`, the overlay precedence, and
// `paintDockRow` — moved out with the row itself (`@kolu/solid-dockrow`): a
// consumer that renders kolu's row needs to decide which pip it paints, and a
// second implementation of that decision is exactly the drift the package
// exists to end. What stayed HERE is the ORDER fold, which reads the dock's own
// tile tree, its activity window and its ☾ filter — app state no package can
// see. The two folds share `dockOverlayBucket` so a future reorder cannot
// desync them across the package boundary.
export type { DockRowBucket };

/** Values the ORDER fold can actually emit. `linger` is paint-only. */
type DockOrderBucket = Exclude<DockRowBucket, "linger">;

// The PAINT fold's emit-set and its unparked narrowing are the package's; they
// are imported under this file's own names rather than re-declared, so there is
// no second `Exclude` over the same union to drift.

/** A split shares its parent's window fate, so it cannot independently park. */
type SubDockOrderBucket = Exclude<DockOrderBucket, "parked">;

function classifyDockRow(
  meta: TerminalMetadata,
  parked: false,
): SubDockOrderBucket;
function classifyDockRow(
  meta: TerminalMetadata,
  parked: boolean,
): DockOrderBucket;
function classifyDockRow(
  meta: TerminalMetadata,
  parked: boolean,
): DockOrderBucket {
  const overlay = dockOverlayBucket(meta, parked);
  if (overlay) return overlay;
  // The agent-state core IS the shared needs-you projection, so the dock ranks
  // a given state identically to every `agentProjection` consumer (pinned by the
  // parity test). `awaiting_user` → need, the working states → work, and
  // everything else — a `waiting` post-turn agent, an unknown state, or no
  // agent at all — → idle. With no agent, the terminal's reporting program
  // ranks through the same fold the attention partition reads, so a blocked
  // or failed program is `awaiting` and a working one `working`. A
  // never-touched plain shell (no agent, no program, no recency) keeps its
  // quieter `none` bucket below idle.
  const live = activeArm(meta);
  switch (agentUrgency(live?.agent, live?.program)) {
    case "need":
      return "awaiting";
    case "work":
      return "working";
    case "idle":
      // `none` means a never-touched PLAIN SHELL, so the agent test is part of
      // the rule — not just the recency clock. A terminal that HAS an agent is
      // never that, whatever its clock says, and the two facts arrive on
      // separate padi writes: the composed record carries a fresh agent before
      // `lastActivityAt` is stamped. Reading recency alone put that frame's row
      // in `none`, a bucket `rankSubRow` asserts an agent split cannot reach —
      // and the throw escapes the dock's memo, taking the whole Dock down. A
      // program that has reported is not a plain shell either.
      if (live?.agent || live?.program) return "idle";
      return meta.lastActivityAt !== null ? "idle" : "none";
  }
}

/** The neutral projection shared by every dock row. */
type DockRowCore = {
  id: TerminalId;
  /** The row's ORDER/FILTER bucket. Two live readers: `dockTree.ts`'s
   *  `filteredOut` (does the activity window / the ☾ toggle hide this row) and
   *  `dockRowAttrs`'s `data-bucket` (rail glow, styling hook, e2e). It does
   *  **not** decide strip membership — that is {@link DockRowCore.asking}.
   *  Reads `agentUrgency`, so a post-turn `waiting` is `idle` here. */
  bucket: DockOrderBucket;
  /** Blocked on YOU — the terminal's ATTENTION CLASS verbatim
   *  (`classOf(id) === "asking"`), which is exactly `statePipBind`'s `asking`,
   *  the ONE test every needs-you surface reads.
   *
   *  Carried on the row so the pinned strip's MEMBERSHIP and the entry's violet
   *  WAIT CHIP are the same fold rather than two folds that agree by luck.
   *  `pip` is this same class NARROWED by `dockOverlayBucket` — a parked or
   *  sleeping row paints `parked`/`sleeping` and never `awaiting` — and that
   *  narrowing is a PAINT rule, not an attention rule: a blocked agent is
   *  blocked whether or not the dock is currently colouring it dormant.
   *  Visibility is decided once, by `dockTree`'s filters, and carried on the
   *  strip's entry; it is never re-decided here. */
  asking: boolean;
  /** The PIP bucket — drives the row's `StatePip` colour, decoupled from order
   *  so it reads identically to the tile title's pip. Reads the terminal's
   *  ATTENTION CLASS (the same value its motion and every count read), so a
   *  fresh `waiting` agent is `linger` here — it keeps a dim glow while the
   *  ORDER bucket ranks it idle. */
  pip: DockPaintBucket;
  ts: number | null;
};

/** A split's entry. Splits DO nest — a split of a split is a real parent→child
 * edge — so the entry carries its `depth` instead of its own `subRows`: the
 * whole subtree arrives as ONE depth-first sequence on the tile's row (see
 * `rankSubTree`), because the dock paints sub-entries as flat siblings of their
 * section and reads nesting off the indent. A nested `subRows` would have made
 * every consumer (rail entries, section attention, `needsYouEntry`) re-walk a
 * tree to answer "which splits are in this tile", and the ones that forgot
 * would silently miss depth ≥ 2 — which is exactly how the grandchild
 * disappeared from the Dock after the canvas flattened (#2059).
 * The type is deliberately private: consumers receive it only through its
 * parent's `subRows`, keeping the hierarchy as one validated product.
 * `pip` lives on the core (same as a top-level row): every sub-row surface
 * consumes the shared StatePip fold. `kind` only tags which order-bucket arm is
 * valid (shell vs agent) — never whether a pip fact exists, and never whether
 * the id joins section attention (every sub-row does; the fold decides legs).
 * Paint is `SubDockPaintBucket` (never `parked`) — a split shares its parent's
 * window fate, so the never-park invariant is structural on order AND paint. */
type SubDockRowCore = Omit<DockRowCore, "bucket" | "pip"> & {
  pip: SubDockPaintBucket;
  /** The split's TRUE parent — the terminal it hangs under, which for depth ≥ 2
   *  is another split rather than the tile. Taken from the pane TREE this row
   *  was built out of, never re-read off the metadata parent edge: the dock's
   *  nesting and this attribute then come from one fact, so a row cannot render
   *  under a parent its own record has not caught up with (which is exactly what
   *  a reparent does to the metadata projection for a frame). */
  parentId: TerminalId;
  /** Hops from the tile's top-level row: 1 for a direct split, 2 for a split
   *  of that split, and so on. The row's indent — the only place the true tree
   *  is visible, since the DOM keeps every sub-entry a flat sibling. */
  depth: number;
};

type ShellSubDockOrderBucket = Extract<
  SubDockOrderBucket,
  "idle" | "none" | "sleeping"
>;
type ReportingSubDockOrderBucket = Exclude<
  SubDockOrderBucket,
  "none" | "sleeping"
>;

/** Kind tags the order-bucket arm once while ranking: a `shell` split is quiet
 *  by construction, a `reporting` one has an agent, or a program reporting its
 *  status, that can rank it awaiting or working. Paint/pip/unread ride the
 *  shared fold on every surface — never re-gated by kind at the render site. */
type SubDockRow =
  | (SubDockRowCore & {
      kind: "shell";
      bucket: ShellSubDockOrderBucket;
    })
  | (SubDockRowCore & {
      kind: "reporting";
      bucket: ReportingSubDockOrderBucket;
    });

export type RankedDockRow = DockRowCore & {
  /** Every split inside this tile — at ANY depth — as an indented dock
   *  sub-entry, in depth-first order (each split immediately followed by its
   *  own splits). Every sub-entry carries the same paint pip fact a top-level
   *  row does — identity glyph, motion, unread — so shell and agent sub-rows
   *  cannot drift. */
  subRows: readonly SubDockRow[];
};

/** The recency timestamp the dock keys a row on — WHEN YOU PUT IT TO SLEEP
 *  (`sleptAt`) for a sleeping tile, else its last agent transition
 *  (`lastActivityAt`, honest `null` for a never-active shell — see
 *  `AgentMemorySchema`). A sleeping tile's recency is the deliberate, recent
 *  sleep action, not its stale agent clock: `sleptAt` is always ≥
 *  `lastActivityAt` (you sleep a terminal after its agent last moved), so
 *  keying the activity window on `lastActivityAt` instead would (a) never park
 *  a plain shell slept long ago — `isStale` exempts `lastActivityAt === null`,
 *  so an agent-less dormant tile would pile up forever — and (b) instantly
 *  drop a JUST-slept tile whose agent last transitioned outside the window,
 *  contradicting "a freshly-slept one still shows with its ☾".
 *
 *  This is the ONE source for that derivation, and it has exactly two consumers
 *  left: `rankDockRows` feeds it to the staleness/window predicate, and the
 *  row's `RecencyCell` displays it. So the "Xs ago" a row shows is the exact age
 *  the window acts on — a 4h window never hides a row that reads "1h ago" or
 *  keeps one that reads "3d ago". It decides no POSITION: nothing here sorts.
 *  `null` (never-active, never-slept) passes through honestly rather than
 *  forging a fake epoch; both consumers render it as such. */
export function rowRecencyAt(meta: TerminalMetadata): number | null {
  return sleepingArm(meta)?.sleptAt ?? meta.lastActivityAt;
}

/** `ts` as a comparable number — `null` (never-active) ranks LAST, mirroring
 *  `agentProjection.ts`'s `recencyRank`.
 *
 *  Two consumers, and neither is the Recent band. INSIDE this module it folds a
 *  tile's newest activity (parent vs splits) for the staleness window; in
 *  `palette/fleetTerminals.ts`'s `rankFleetTerminalRows` it orders the fleet row
 *  list, which is what the ⌘⇧K *Terminals browse* list shows.
 *
 *  It is NOT what the ⌘K Recent band shows: `rootIndex.recentBand` re-sorts the
 *  same rows on WARMTH (`max(visitedAt, recencyAt)`), discarding this ordering
 *  entirely, so "most relevant terminal first" is currently computed twice on
 *  two keys and which one you see depends on which chord you pressed. That
 *  reconciliation — ordering is a palette policy, and `rootIndex.ts` claims to
 *  be its one home — is a standing follow-up; this comment at least stops
 *  naming the one view that is not time-ordered as the reason this exists.
 *
 *  It is no longer a dock ORDERING primitive: the dock's three sorts went away
 *  with #2141. */
export function tsRank(ts: number | null): number {
  return ts ?? Number.NEGATIVE_INFINITY;
}

/** Project a terminal id list into the bucket-classified rows the dock renders,
 *  **in the order the ids arrived** — creation order, straight off padi's
 *  registry (see the module header). `dockTree.ts` buckets these into repo
 *  sections and branch clusters; neither layer re-orders them.
 *
 *  `isStale` is a pure-temporal predicate
 *  over the newest recency in the whole tile: the parent's `rowRecencyAt` or
 *  any DESCENDANT split's. A split shares its parent's window fate, so its
 *  activity must keep that parent — and therefore every split landing —
 *  visible, at any depth. Identity
 *  for stale-but-still-awaiting agents lives at the render layer
 *  (`QuietRowBody` paints `AgentIndicator` when `meta.agent` is set), not in the
 *  bucket decision here.
 *
 *  `getPaneTree` is required: silently defaulting to no splits would erase the
 *  very rows this projection exists to surface. It is the STORE's pane index —
 *  the same one the canvas flattens into its tab strip — so the Dock and the
 *  canvas cover the same terminals by construction rather than by two walks
 *  that have to be kept in step.
 *
 *  WHOLE-LIST, and therefore PURE ONLY. This is the composition of the four
 *  primitives below — {@link flattenPaneTree}, {@link rankPaneRow},
 *  {@link prunePaneRows}, {@link rankTileRow} — and it is where the
 *  classification rules are stated and pinned. A REACTIVE caller must not use
 *  it: reading every tile's record and every pane's on one scope is what put
 *  the dock's memo past the wide-scope judge (`WIDE_SCOPE_DEPS`).
 *  `useDockOrder` folds the primitives per tile and per pane instead. */
export function rankDockRows(
  ids: readonly TerminalId[],
  getMeta: (id: TerminalId) => TerminalMetadata | undefined,
  isStale: (lastActivityAt: number | null) => boolean,
  classOf: (id: TerminalId) => AttentionClass,
  getPaneTree: (tileId: TerminalId) => readonly PaneNode[],
): RankedDockRow[] {
  const rows: RankedDockRow[] = [];
  for (const id of ids) {
    const subRows: SubDockRow[] = [];
    for (const pane of flattenPaneTree(getPaneTree(id), id)) {
      const sub = rankPaneRow(pane, getMeta, classOf);
      if (sub) subRows.push(sub);
    }
    const row = rankTileRow(
      id,
      prunePaneRows(id, subRows),
      getMeta,
      isStale,
      classOf,
    );
    if (row) rows.push(row);
  }
  return rows;
}

/** ONE PANE OF A TILE, lifted out of the tile's pane TREE: which terminal it
 *  is, which terminal it hangs under, and how deep. The tree is the parent
 *  fact here — a row's `data-parent-id` must agree with the nesting it was
 *  built into — so the edge travels with the pane rather than being re-read off
 *  the metadata projection, which lags a reparent by a frame. */
export type DockPaneRef = {
  id: TerminalId;
  parentId: TerminalId;
  depth: number;
};

/** Two readings of ONE pane reference — what a pane IS, rather than the object
 *  {@link flattenPaneTree} minted for it this run. */
export const samePaneRef = (a: DockPaneRef, b: DockPaneRef): boolean =>
  a.id === b.id && a.parentId === b.parentId && a.depth === b.depth;

/** One tile's pane sequence, pane by pane. */
export const samePaneRefs = sameEach(samePaneRef);

/** The tile's pane TREE as the DEPTH-FIRST SEQUENCE the dock renders: each
 *  pane immediately followed by its own panes, one level deeper. A grandchild
 *  is a real parent→child edge — the Dock keeps that true tree, where the
 *  canvas flattens the same panes into one tab strip (#2059) — and the depth
 *  it carries is its indent, the only place the tree is visible once the DOM
 *  has made every sub-entry a flat sibling.
 *
 *  Siblings arrive in the store's own order, never re-sorted: a tile's split
 *  tabs used to sort needs-you-first-then-recency here, so the canvas and the
 *  dock could show one tile's panes in two orders, and either could reshuffle
 *  mid-glance.
 *
 *  Pure, and separate from the ranking below, because the ranking is per PANE:
 *  a tile with ~28 panes whose row read every pane's metadata itself was wide
 *  on its own row. */
export function flattenPaneTree(
  nodes: readonly PaneNode[],
  parentId: TerminalId,
  depth = 1,
): DockPaneRef[] {
  return nodes.flatMap((node) => [
    { id: node.id, parentId, depth },
    ...flattenPaneTree(node.children, node.id, depth + 1),
  ]);
}

/** One pane's dock entry, or `undefined` while its record has not arrived.
 *  IDs and projected metadata are independent reactive reads, so a missing
 *  slot is this frame's answer, not an error — {@link prunePaneRows} is what
 *  keeps the omission honest. */
export function rankPaneRow(
  pane: DockPaneRef,
  getMeta: (id: TerminalId) => TerminalMetadata | undefined,
  classOf: (id: TerminalId) => AttentionClass,
): RankedDockRow["subRows"][number] | undefined {
  return rankSubRow(pane.id, pane.parentId, pane.depth, getMeta, classOf);
}

/** Drop every pane whose PARENT was dropped. A row omitted for want of
 *  metadata takes its own splits with it — an entry indented under a row that
 *  isn't there reads as a lie — and because the sequence is depth-first, one
 *  forward pass carrying the kept set decides it. */
export function prunePaneRows(
  tileId: TerminalId,
  rows: readonly RankedDockRow["subRows"][number][],
): RankedDockRow["subRows"][number][] {
  const kept = new Set<TerminalId>([tileId]);
  const out: RankedDockRow["subRows"][number][] = [];
  for (const row of rows) {
    if (!kept.has(row.parentId)) continue;
    kept.add(row.id);
    out.push(row);
  }
  return out;
}

/** Two readings of ONE pane's dock entry. Everything the entry carries, so a
 *  row that holds still is a row no surface below it wakes for. */
export const samePaneRow = (
  a: RankedDockRow["subRows"][number],
  b: RankedDockRow["subRows"][number],
): boolean =>
  a.id === b.id &&
  a.parentId === b.parentId &&
  a.depth === b.depth &&
  a.kind === b.kind &&
  a.bucket === b.bucket &&
  a.pip === b.pip &&
  a.asking === b.asking &&
  a.ts === b.ts;

/** The TILE's own row, over panes that are already ranked. Its recency is the
 *  newest clock in the family (its own, or any pane's), which is what the
 *  activity window parks the whole tile on. */
export function rankTileRow(
  id: TerminalId,
  subRows: readonly RankedDockRow["subRows"][number][],
  getMeta: (id: TerminalId) => TerminalMetadata | undefined,
  isStale: (lastActivityAt: number | null) => boolean,
  classOf: (id: TerminalId) => AttentionClass,
): RankedDockRow | undefined {
  const meta = getMeta(id);
  if (!meta) return undefined;
  let recencyAt = rowRecencyAt(meta);
  for (const sub of subRows) {
    if (tsRank(sub.ts) > tsRank(recencyAt)) recencyAt = sub.ts;
  }
  const parked = isStale(recencyAt);
  // Read the attention class ONCE and carry both answers off it: the paint
  // bucket (class, narrowed by the dormancy overlay) and the raw membership
  // fact (`asking`). One read, so the row's colour and the strip's membership
  // can never come off two different frames of the same fold.
  const klass = classOf(id);
  return {
    id,
    bucket: classifyDockRow(meta, parked),
    pip: paintDockRow(meta, klass, parked),
    asking: klass === "asking",
    ts: recencyAt,
    subRows,
  };
}

/** Two readings of ONE tile's row. Its panes are compared by REFERENCE —
 *  {@link samePaneRow} already gave each pane row a stable identity, so an
 *  unchanged family is an unchanged array. */
export const sameTileRow = (
  a: RankedDockRow | undefined,
  b: RankedDockRow | undefined,
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.id === b.id &&
    a.bucket === b.bucket &&
    a.pip === b.pip &&
    a.asking === b.asking &&
    a.ts === b.ts &&
    sameMembers(a.subRows, b.subRows));

/** Either half of a tile: the top-level row, or one of its splits at any depth.
 *  Spelled through `subRows` so `SubDockRow` stays module-private. */
export type NeedsYouRow = RankedDockRow | RankedDockRow["subRows"][number];

/** What the pinned strip renders: ONE BLOCKED AGENT, plus the tile it lives in.
 *
 *  - `blocked` is what is asked, painted, timed and navigated to.
 *  - `tile` is the DISPLAY IDENTITY (repo · branch, colour, intent). A split has
 *    none of its own — `getDisplayInfo` is keyed on top-level tiles — which is
 *    the whole reason the pair exists. They are the same object in the ordinary
 *    case.
 *
 *  A boolean here threw the second half away, and the strip painted the PARENT:
 *  no violet capsule at all (the parent's own `recencyMode` is `ago`/`hidden`),
 *  and a tooltip asserting the tile's newest activity as a wait — "waiting on
 *  you for 3s" over an agent that had waited twenty hours, because a chattier
 *  sibling split moved the tile-wide fold. */
export type NeedsYouEntry = {
  tile: RankedDockRow;
  blocked: NeedsYouRow;
};

/** Is this tile blocked on YOU, and which row inside it is — the pinned
 *  needs-you strip's membership test.
 *
 *  Reads the row's ATTENTION CLASS (`asking`), which is `statePipBind`'s
 *  `asking`: "the ONE test every surface reads for it — the row wash, the wait
 *  chip, the section count and the section jump all come off this rather than
 *  each re-testing `bucket === "awaiting"`, which is a different fold (ORDER)
 *  that agreed with the attention class only by luck". The strip's entry paints
 *  its violet capsule off `recencyMode(pip().asking)` — the same class — so the
 *  component's claim that its two renderings of one terminal cannot drift is
 *  now true by construction rather than by two folds coinciding.
 *
 *  It deliberately does NOT read `pip`. `pip` is this class narrowed by
 *  `dockOverlayBucket`, so `pip === "awaiting"` silently meant `asking ∧
 *  ¬parked ∧ ¬sleeping` — three independent axes, two of them undeclared. A
 *  shown-but-sleeping blocked agent wore the violet wash and the wait chip on
 *  its own row, was counted by its section header, and was missing from the
 *  strip above it, as a side effect of an overlay precedence written for
 *  colour.
 *
 *  **Nothing here decides visibility.** `dockTree` owns the dock's two filters
 *  and carries their verdict on the entry (`hiddenByFilter`); a row the
 *  activity window parked still earns the strip, because a twenty-hour wait
 *  falling out of a four-hour window is precisely the agent the strip exists
 *  for.
 *
 *  Returns EVERY blocked row in the tile, not the first. A tile can hold
 *  several agents — the main pane plus its splits, or two splits — and any of
 *  them can be `awaiting_user` at once. Answering with one (a `.find()`) left
 *  the second agent surfaced by colour and animation alone, which is the exact
 *  failure this strip exists to end. One entry per blocked agent, so the strip's
 *  length is the number of agents waiting on you, not the number of tiles that
 *  contain one. */
export function needsYouEntries(row: RankedDockRow): NeedsYouEntry[] {
  const blocked: NeedsYouRow[] = [];
  if (row.asking) blocked.push(row);
  for (const sub of row.subRows) if (sub.asking) blocked.push(sub);
  return blocked.map((b) => ({ tile: row, blocked: b }));
}

/** One split's entry. A sub-entry shares its parent's activity window fate, so
 *  it is never independently parked. Agent urgency — or, with no agent, the
 *  reporting program's — buckets the entry; a split with neither naturally
 *  falls into the quiet tail. */
function rankSubRow(
  id: TerminalId,
  parentId: TerminalId,
  depth: number,
  getMeta: (id: TerminalId) => TerminalMetadata | undefined,
  classOf: (id: TerminalId) => AttentionClass,
): SubDockRow | undefined {
  const meta = getMeta(id);
  if (!meta) return undefined;
  const bucket = classifyDockRow(meta, false);
  // Paint once here — the same fact DockRow / DockListRow / SubTerminalRow /
  // RailSubChip all hand to `useStatePip`. Never synthesize per-surface. The
  // attention class is read ONCE and feeds both the paint bucket and `asking`,
  // exactly as at top level.
  const klass = classOf(id);
  const core = {
    id,
    parentId,
    depth,
    ts: rowRecencyAt(meta),
    pip: paintDockRow(meta, klass, false),
    asking: klass === "asking",
  };
  const live = activeArm(meta);
  if (!live?.agent && !live?.program) {
    return match(bucket)
      .with(P.union("idle", "none", "sleeping"), (shellBucket) => ({
        ...core,
        kind: "shell" as const,
        bucket: shellBucket,
      }))
      .with(P.union("awaiting", "working"), (invalidBucket) => {
        throw new Error(
          `rankDockRows: quiet split ${id} classified as ${invalidBucket}`,
        );
      })
      .exhaustive();
  }
  return match(bucket)
    .with(P.union("awaiting", "working", "idle"), (reportingBucket) => ({
      ...core,
      kind: "reporting" as const,
      bucket: reportingBucket,
    }))
    .with(P.union("none", "sleeping"), (invalidBucket) => {
      throw new Error(
        `rankDockRows: reporting split ${id} classified as ${invalidBucket}`,
      );
    })
    .exhaustive();
}

/**
 * Command palette — searchable overlay for terminal and theme actions.
 *
 * Supports nested commands (groups with children) à la Raycast:
 * - Empty query: browse the current level, drill into groups with Enter
 * - Non-empty query: flatten all leaves and search globally
 * - Backspace on empty query: navigate back up
 *
 * Always mounted via ModalDialog (forceMount). Keyboard navigation handled
 * internally with capture-phase listener to intercept before terminal.
 */

import Dialog from "@corvu-next/dialog";
import { sameMembers } from "@kolu/surface/solid";
import { makeEventListener } from "@solid-primitives/event-listener";
import { sameEach, sameFields } from "./sameItems";
import { encodeHostKey } from "kolu-common/hostKey";
import {
  type Accessor,
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { createEdgeState } from "./createEdgeState";
import { createKeySelector } from "./createKeySelector";
import { match } from "ts-pattern";
import { hostHue, hostLabel } from "./host/hostChipTone";
import { ACTIONS } from "./input/actions";
import type { Keybind } from "./input/keyboard";
import CreateIdentityPreview from "./palette/CreateIdentityPreview";
import { HOSTS_GROUP_NAME } from "./palette/hostsGroup";
import {
  sameSegments,
  type Segment,
  segmentsForTokens,
} from "./palette/highlightMatch";
import { identityPrimary } from "./palette/identityPrimary";
import PaletteRow, { type PaletteRowMeta } from "./palette/PaletteRow";
import {
  createPaletteWindow,
  PALETTE_LIST_PAD_PX,
  type PaletteWindow,
} from "./palette/paletteWindow";
import { notePointerMove, type PointerPos } from "./palette/pointerHoverGate";
import {
  type CurrentSelection,
  defaultSelectionIndex,
  filterAndRankPaletteItems,
  itemKind,
  type ResultKind,
} from "./palette/rootIndex";
import { TERMINALS_GROUP_NAME } from "./palette/terminalsGroup";
import { tokenize } from "./search";
import { useTips } from "./settings/useTips";
import Kbd from "./ui/Kbd";
import ModalDialog from "./ui/ModalDialog";
import RepoMonogram from "./ui/RepoMonogram";
import { useViewState } from "./useViewState";
import { encActiveHost } from "./wire";

/** Top-level sections, in render order. Items tagged with a section are
 *  grouped under a sticky header at the root level; untagged items
 *  render without a header. Drill-in levels ignore sections entirely
 *  (children of a group all belong to that group).
 *
 *  `recent` / `hosts` / `terminals` / `commands` support the unified root
 *  index — Recent terminals on empty root, host rows, the Terminals section
 *  for fleet navigation, and the Commands umbrella while searching. */
export type SectionId =
  | "recent"
  | "hosts"
  | "needs-you"
  | "works"
  | "commands"
  | "terminals"
  | "active-terminal"
  | "canvas"
  | "ui"
  | "help";

const SECTION_ORDER: readonly SectionId[] = [
  "recent",
  "terminals",
  "hosts",
  "needs-you",
  "works",
  "commands",
  "active-terminal",
  "canvas",
  "ui",
  "help",
];

const SECTION_LABELS: Record<SectionId, string> = {
  recent: "Recent",
  hosts: "Hosts",
  "needs-you": "Needs you",
  works: "Works",
  commands: "Commands",
  terminals: "Terminals",
  "active-terminal": "Active Terminal",
  canvas: "Canvas",
  ui: "UI",
  help: "Help",
};

/** The sections that keep their own header while a query is typed — the
 *  Conductor's works are places to go, not commands to run, so searching
 *  for one must not file it under "Commands". */
const OWN_HEADER_WHILE_SEARCHING: ReadonlySet<SectionId> = new Set([
  "needs-you",
  "works",
]);

/** O(1) lookup derived from `SECTION_ORDER` — single source of truth.
 *  Built at module load via `Object.fromEntries(...)` so reordering
 *  `SECTION_ORDER` automatically rebuilds the map; there is no parallel
 *  literal to keep in sync. */
const SECTION_INDEX: Record<SectionId, number> = Object.fromEntries(
  SECTION_ORDER.map((s, i) => [s, i]),
) as Record<SectionId, number>;

/** Stable sort key: tagged items cluster in canonical order; untagged
 *  items sort to the end and preserve their registration order via the
 *  stability of `Array.prototype.sort`. */
function sectionIndex(s: SectionId | undefined): number {
  return s === undefined ? SECTION_ORDER.length : SECTION_INDEX[s];
}

/** Annotated render list — root section headers, Terminals host headers
 *  (auto-expanded), or a plain row list. Headers are not selectable;
 *  `index` on rows indexes into `filtered()`. */
export type DisplayEntry =
  | { kind: "header"; section: SectionId; index?: never }
  | {
      kind: "host-header";
      name: string;
      count: number;
      group: PaletteGroup;
      index?: never;
    }
  | {
      kind: "row";
      cmd: PaletteCommand | PaletteLabel;
      index: number;
      /** The row's headline, already split against the query. Computed HERE,
       *  where the list tokenizes once for every row, so no row has to read
       *  the query signal to paint its highlight. */
      segments: readonly Segment[];
    };

/** A render entry paired with the identity the list retains its node by. */
export interface KeyedDisplayEntry {
  key: string;
  entry: DisplayEntry;
}

/** Whether two render entries are the same entry — the same kind carrying the
 *  same displayed content.
 *
 *  {@link displayed} mints fresh entry objects on every recompute, so a list
 *  republished unchanged hands each keyed node a NEW entry with identical
 *  fields. The narrowings below gate on this so an unchanged section header
 *  (or host header, or row) stops the republish at the narrowing instead of
 *  re-running every attribute under it. A host header carries a live group,
 *  compared by reference: a fresh one is a real change, because its callbacks
 *  and status are what the node renders.
 *
 *  A ROW'S COMMAND IS THE SAME COMMAND BY ITS FIELDS (`sameFields`). A
 *  group's or a value input's children come from a function, so a refresh of
 *  the tree builds them again as new objects carrying what the old ones
 *  carried — the same callbacks, the same status, so the same thing to
 *  render. A command rebuilt with a fresh callback differs in a field and is
 *  still a new command. Nothing reads a command's identity: the highlight and
 *  Enter go by position, and a path resolves by id or name. This is the ONE
 *  place that question is answered for a row; the row's own gate on its
 *  command below asks it the same way.
 *
 *  A row's segments are compared by content, because every keystroke mints a
 *  fresh split and an unchanged one must not repaint. */
export function sameDisplayEntry(
  a: DisplayEntry | undefined,
  b: DisplayEntry | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.kind === "header") {
    return b.kind === "header" && a.section === b.section;
  }
  if (a.kind === "host-header") {
    return (
      b.kind === "host-header" &&
      a.name === b.name &&
      a.count === b.count &&
      a.group === b.group
    );
  }
  return (
    b.kind === "row" &&
    a.index === b.index &&
    sameFields(a.cmd, b.cmd) &&
    sameSegments(a.segments, b.segments)
  );
}

/** The identity an entry WANTS — its logical name in the tree.
 *
 *  Deliberately not unique on its own: a terminal has an id and a host has an
 *  encoded key, but a plain command row has only what it is displayed as, and
 *  two rows can honestly carry the same name. {@link keyDisplayEntries} is what
 *  turns this into a usable key. */
function entryKey(entry: DisplayEntry): string {
  return JSON.stringify(
    match(entry)
      .with({ kind: "header" }, (e) => [e.kind, e.section])
      .with({ kind: "host-header" }, (e) => [
        e.kind,
        e.group.row?.hostKey ? encodeHostKey(e.group.row.hostKey) : e.name,
      ])
      .with({ kind: "row" }, (e) => [
        e.kind,
        e.cmd.kind,
        e.cmd.row?.hostKey ? encodeHostKey(e.cmd.row.hostKey) : null,
        e.cmd.row?.terminalId ?? e.cmd.id ?? e.cmd.name,
      ])
      .exhaustive(),
  );
}

/** Pair each entry with a key that is unique ACROSS THE LIST.
 *
 *  A repeated {@link entryKey} gets an occurrence ordinal appended, so entries
 *  the tree cannot tell apart are separated by the only thing that does tell
 *  them apart: where they sit among their twins. Rows with a genuine identity
 *  (a terminal id, a host key, a repo root) never collide, so they keep the
 *  same key across a refresh AND across reordering — which is what lets a node
 *  survive a live update with a click pending on it.
 *
 *  This is not a de-duplication: every entry is still painted. It is the list
 *  saying which of two same-named rows is which. */
export function keyDisplayEntries(
  entries: readonly DisplayEntry[],
): KeyedDisplayEntry[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = entryKey(entry);
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    return { key: nth === 0 ? base : `${base}#${nth}`, entry };
  });
}

/** Fields shared by every interactive palette item. */
interface PaletteBase {
  /** Stable identity when display names are not unique (e.g. repository roots). */
  id?: string;
  name: string;
  /** Secondary text shown after the name, de-emphasized. */
  description?: string;
  /** Opaque payload — palette never interprets `data`; it just hands it
   *  back via `onSubmit` so callers can identify the chosen option
   *  without string-matching on `name`. */
  data?: unknown;
  /** Optional leading icon — rendered before `name`. The palette stays
   *  agnostic: callers pass the component, the palette renders it. */
  icon?: Component<{ class?: string }>;
  /** Keyboard shortcut(s) to display alongside the command name. */
  keybind?: Keybind | Keybind[];
  /** Top-level grouping — only rendered at the root level. Untagged
   *  items appear with no header. Ignored for drill-in children. */
  section?: SectionId;
  /** Rich-row presentation for the unified root index (workspace / host /
   *  command). Commands may omit it and paint as kind `"command"`. */
  row?: PaletteRowMeta;
  /** Called when this item becomes the highlighted item during navigation. */
  onHighlight?: () => void;
  /** Called when leaving this item without executing it (Escape, Backspace, breadcrumb). */
  onCancel?: () => void;
  /** Highlighting this row previews something rendered BEHIND the dialog —
   *  the active terminal's theme is the one case. The palette drops its
   *  backdrop while such a row is highlighted, so the preview is visible.
   *  Declared on the ROW rather than read back off the preview signal the
   *  row's `onHighlight` writes: the backdrop and the highlight then settle in
   *  one run instead of the overlay memo running once against its previous
   *  opacity and again after the write. */
  previewsBehind?: boolean;
}

/** A leaf that runs an action when selected. */
export interface PaletteAction extends PaletteBase {
  kind: "action";
  onSelect: () => void;
}

/** A nested level. Drilling in narrows navigation to its children. */
export interface PaletteGroup extends PaletteBase {
  kind: "group";
  /** Static array or accessor for dynamic lists. */
  children: PaletteItem[] | (() => PaletteItem[]);
  /** When true, the group is omitted from the empty-root interactive list
   *  (its children may already be promoted as root leaves) but remains
   *  addressable for `openGroup` / `initialPath` resolution. */
  rootHidden?: boolean;
}

/** A group whose drill-in switches the input from a filter to a free-text
 *  value field — pre-filled with `prefill()` and auto-selected on focus.
 *  Children are passive label rows: their own `onSelect` (if any) is
 *  bypassed and Enter (or click) routes through this group's `onSubmit`
 *  with the typed value plus the highlighted label. Up/Down still moves
 *  the highlight; Backspace on an empty value drills back out.
 *
 *  Children are restricted to labels and hints — the type rules out
 *  actions or nested groups, so the "labels live inside value groups"
 *  invariant is enforced at compile time. `onSubmit` receives the
 *  highlighted child narrowed to `PaletteLabel`.
 *
 *  `validate` runs on every keystroke; returning a non-null message
 *  paints the input red, renders the message under the input, and
 *  blocks submit until the value passes again. */
export interface PaletteValueInput extends PaletteBase {
  kind: "value";
  prefill: () => string;
  placeholder?: string;
  validate?: (value: string) => string | null;
  onSubmit: (value: string, selected: PaletteLabel) => void;
  /** Static array or accessor for dynamic lists. */
  children:
    | (PaletteLabel | PaletteHint)[]
    | (() => (PaletteLabel | PaletteHint)[]);
}

/** A passive selectable row inside a `PaletteValueInput`'s children —
 *  rendered like an action but has no `onSelect` of its own; the value
 *  group's `onSubmit` receives it as the highlighted choice. */
export interface PaletteLabel extends PaletteBase {
  kind: "label";
}

/** A non-interactive informational row shown inside a palette group. */
export interface PaletteHint {
  kind: "hint";
  text: string;
}

/** Top-level commands — action, group, or value-input.
 *  Labels are not permitted at the top level; they appear only as
 *  `PaletteValueInput` children. */
export type PaletteCommand = PaletteAction | PaletteGroup | PaletteValueInput;

/** Anything renderable at a palette level. */
export type PaletteItem = PaletteCommand | PaletteLabel | PaletteHint;

/** Any drillable kind — group with children, or value input. */
type DrillableKind = PaletteGroup | PaletteValueInput;

/** Discriminated UI mode driven by the deepest path segment. Filter
 *  mode: input narrows the children list. Value mode: input is a
 *  free-text field; children render as passive labels. Exported so
 *  child components (e.g. ActionBar) reference the same union the
 *  engine dispatches on — a future arm forces both ends to update. */
export type PaletteMode =
  | { kind: "filter" }
  | { kind: "value"; leaf: PaletteValueInput };

/** The ONE filter-mode value. Filter mode carries no data, so every
 *  construction of it is the same value; minting a fresh object per `mode()`
 *  recompute would republish an equivalent object to every reader on each
 *  keystroke. */
const FILTER_MODE: PaletteMode = { kind: "filter" };

/** Two modes are the same when they are the same arm over the same leaf —
 *  `leaf` is a live tree node, compared by identity. */
function sameMode(a: PaletteMode, b: PaletteMode): boolean {
  if (a.kind === "value") return b.kind === "value" && a.leaf === b.leaf;
  return b.kind === "filter";
}

/** One breadcrumb chip: the label at a path depth. */
type BreadcrumbSegment = { name: string; depth: number };

/** The empty breadcrumb — the root level, i.e. the common case. Returned by
 *  reference so a palette that never leaves root never republishes the strip. */
const NO_BREADCRUMBS: readonly BreadcrumbSegment[] = [];

/** Whether two breadcrumb strips read the same. The segments are rebuilt from
 *  `path()` on every recompute, so without this every keystroke republishes an
 *  equal strip. */
const sameBreadcrumbs = sameEach<BreadcrumbSegment>(
  (one, other) => one.name === other.name && one.depth === other.depth,
);

/** Whether two "where the user already is" facts read the same. Both legs are
 *  plain keys, so this is the whole value — the fact is rebuilt per recompute
 *  and would otherwise republish an equal object. */
function sameSelection(a: CurrentSelection, b: CurrentSelection): boolean {
  return a.hostKey === b.hostKey && a.terminalId === b.terminalId;
}

/** Whether two drill paths name the same segments, by VALUE: a live-tree walk
 *  rebuilds a path out of the tree's current objects, so segment identity is
 *  not what "the user is still in the same place" means — the id (or name) a
 *  segment is addressed by is. */
const samePath = sameEach<DrillableKind>(
  (one, other) => (one.id ?? one.name) === (other.id ?? other.name),
);

/** The ONE empty list every list memo below returns when it has nothing to
 *  show, so a palette that matches nothing republishes the same reference
 *  rather than a fresh equal array per recompute (`NO_BREADCRUMBS` above is
 *  the same idea for the breadcrumb strip). */
const NO_ENTRIES: readonly never[] = [];

const orEmpty = <T,>(xs: T[]): T[] =>
  xs.length === 0 ? (NO_ENTRIES as unknown as T[]) : xs;

function isDrillable(item: PaletteItem): item is DrillableKind {
  return item.kind === "group" || item.kind === "value";
}

/** Resolve children, handling both static arrays and accessors. Body
 *  groups have no children, so they are excluded from the input type —
 *  callers narrow first. */
function resolveChildren(cmd: PaletteGroup | PaletteValueInput): PaletteItem[] {
  return typeof cmd.children === "function" ? cmd.children() : cmd.children;
}

/** Ctrl+key → normalized key for readline-style navigation. */
const CTRL_KEY_MAP: Record<string, string> = { n: "ArrowDown", p: "ArrowUp" };

/** The listbox's box for a window: as tall as the whole list with the list's
 *  breathing room at both ends, and padded down to where the window's first
 *  entry belongs. A pure function of the window, so the binding reads it
 *  once. */
const listSpace = (
  view: PaletteWindow<unknown>,
): { height: string; "padding-top": string } => ({
  height: `${view.height + 2 * PALETTE_LIST_PAD_PX}px`,
  "padding-top": `${view.top + PALETTE_LIST_PAD_PX}px`,
});

const CommandPalette: Component<{
  commands: Accessor<PaletteItem[]>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Group names to auto-drill on open (e.g. `["Terminals"]` or
   *  `["Terminals", "zest"]`). Tracked reactively — updating while open
   *  re-targets the path. */
  initialPath?: readonly string[];
}> = (props) => {
  const { peekAmbientTipText } = useTips();
  const view = useViewState();
  /** The search input, as a SIGNAL — `ModalDialog`/Corvu is handed it as
   *  `initialFocusEl`, and a component prop that is a bare `let` compiles to a
   *  value captured once, while the element only exists once the children have
   *  rendered. Corvu would then read `undefined`, fall back to the FIRST
   *  focusable element in the dialog content, and focus THAT — on an open at a
   *  path, the breadcrumb's "Commands" chip sits ahead of the input. A signal
   *  read (`inputRef()`) is a getter the whole way down, so the trap focuses
   *  the input the palette actually means. */
  const [inputRef, setInputRef] = createSignal<HTMLInputElement>();
  /** The list's scroll container, as a signal: the window below measures it,
   *  and the element only exists once the content has rendered. */
  const [listEl, setListEl] = createSignal<HTMLDivElement>();
  /** THE OPEN EDGE'S RESETS. Each of these facts is "what the user has done
   *  since the palette opened", so an open is where it goes back to nothing —
   *  `createEdgeState` is what makes that reset arrive in the open's own
   *  flush, with the keystroke/pointer writes unchanged. */
  // The one-shot ambient tip: picked ONCE per open. `untrack` because the pick
  // is random and reads the tip preferences — re-rolling it on a preference
  // tick would change the footer under the reader.
  const [ambientTip] = createEdgeState<string>(
    "paletteAmbientTip",
    () => props.open,
    { open: false, value: "" },
    (prev, open) => (open ? untrack(peekAmbientTipText) : prev),
  );
  // Hover selection only after a real pointer delta — see pointerHoverGate.
  // Synthetic mousemove/enter under a stationary cursor must not steal the
  // keyboard highlight (open-under-cursor shimmer), so an edge disarms it.
  const [mouseActive, setMouseActive] = createEdgeState<boolean>(
    "paletteMouseActive",
    () => props.open,
    { open: false, value: false },
    () => false,
  );
  let lastPointerPos: PointerPos | null = null;
  /** THE COMMAND TREE AS A SHUT PALETTE SEES IT — the last one it was given.
   *
   *  The palette's content is force-mounted and merely hidden while closed
   *  (`ModalDialog`), so without this every read of `props.commands()` below —
   *  the list, the path walk, the footer — republishes the whole palette chain
   *  on each metadata tick for a surface nobody is looking at: `currentItems →
   *  partitioned → filtered → displayed → keyedDisplay`, the per-entry
   *  narrowings, and every mounted row beneath them. Holding the previous tree
   *  ends THAT: the gate publishes no new value while shut, so nothing
   *  downstream of it has a reason to run.
   *
   *  It does NOT stop the app's own tree from rebuilding. `createCommands` is a
   *  memo in `<App>`'s body, owned for the app's lifetime, and such a memo
   *  recomputes whenever its sources change whether or not anyone is reading
   *  it. Narrowing that belongs upstream, where the rows are built.
   *
   *  Nothing a reader can see changes: the rows a hidden palette holds are not
   *  on screen, and opening is itself a change to `props.open`, so the first
   *  open frame reads the tree fresh. The rows stay MOUNTED meanwhile, which is
   *  what force-mounting is for. */
  const commandTree = createMemo<PaletteItem[]>(
    (prev) => (props.open ? props.commands() : (prev ?? [])),
    { name: "paletteCommandTree" },
  );

  /** The drill PATH — the segments the user drilled into, derived from the
   *  OPEN EDGE and trimmed to what the live command tree still resolves. A
   *  WRITABLE MEMO, not a plain signal: the path FOLLOWS `props.open` and the
   *  tree (the palette closes, a host disconnects, a group hides, and the dead
   *  tail goes) while drill-in and drill-out still write it.
   *
   *  Deriving is what keeps the path out of an effect. An effect that reset it
   *  on `props.open` would RELAY the open: everything reading both the open and
   *  the path (the default-highlight rule, the level memo, the breadcrumb) runs
   *  once in the flush where `open` changed — against the STALE path — and
   *  again after the effect's write lands, so every open ran torn. As a
   *  derivation the new path arrives in the SAME flush as the open.
   *
   *  So an open edge is where a deep link resolves (exactly, against the tree
   *  as it stands at the open), and a close edge is where the path empties.
   *  `open` and `link` ride along as the edge's memory: the derivation sees
   *  only `prev`, and these are what tell a NEW open or a NEW deep link from a
   *  tree tick while the palette stays open.
   *
   *  `dropped` rides along so the imperative half (the departed segments'
   *  `onCancel`) knows what went away: the live-tree trim hands it to the
   *  effect below, the close edge hands it to the open/close lifecycle — which
   *  alone knows whether the close completed a selection and so must NOT
   *  cancel. A drill write clears it: a drill-out cancels what it pops itself.
   *  The derivation returns `prev` UNCHANGED when nothing was trimmed, so a
   *  tree that churns without dropping a segment notifies nobody.
   *
   *  `resolveLivePath` and `resolveInitialPath` are hoisted below — the
   *  derivation runs on read, never at this line. */
  type PathState = {
    /** `props.open` as of the derivation that produced this state. */
    readonly open: boolean;
    /** `props.initialPath`, joined, as of the last resolution. */
    readonly link: string;
    readonly segments: DrillableKind[];
    readonly dropped: readonly DrillableKind[];
  };
  const NO_SEGMENTS: readonly DrillableKind[] = [];
  const NO_PATH: PathState = {
    open: false,
    link: "",
    segments: [],
    dropped: [],
  };
  /** `props.initialPath` as one comparable value — the deep link's identity. */
  const linkKey = (): string => props.initialPath?.join("\0") ?? "";
  const [pathState, setPathState] = createSignal<PathState>(
    (prev = NO_PATH): PathState => {
      const open = props.open;
      const link = linkKey();
      // Closed: no drill path. What it abandons travels as `dropped`, for the
      // lifecycle effect to cancel.
      if (!open)
        return prev.open
          ? { open: false, link, segments: [], dropped: prev.segments }
          : prev;
      // THE LIVE TREE IS A DEPENDENCY OF EVERY OPEN RUN, deep link or not.
      // The trim at the bottom of this derivation is only reachable on a run
      // the tree WAKES it for, so a read it skipped is a trim that never
      // happens: an empty link resolved without touching the tree left a plain
      // ⌘K open with no tree dependency at all, and a group drilled into after
      // that open could leave the live tree with the palette still standing
      // inside it — dead breadcrumb, empty list — until the next open. (Master
      // trimmed from a standalone effect, which re-subscribed on every run.)
      const tree = commandTree();
      // The open edge — and a NEW deep link handed in while it stays open: the
      // path IS the resolved link. Exact resolution only, no prefix fallback (a
      // missing host must not open the broader Terminals list as if the
      // deep-link succeeded); a rejected link leaves the root list showing.
      if (!prev.open || link !== prev.link)
        return {
          open: true,
          link,
          segments: resolveInitialPath(props.initialPath ?? [], tree) ?? [],
          dropped: [],
        };
      const { valid } = resolveLivePath(prev.segments, tree);
      if (valid.length === prev.segments.length) return prev;
      return {
        ...prev,
        segments: valid,
        dropped: prev.segments.slice(valid.length),
      };
    },
  );
  const path = (): DrillableKind[] => pathState().segments;
  const setPath = (
    next: DrillableKind[] | ((prev: DrillableKind[]) => DrillableKind[]),
  ): void => {
    setPathState((prev) => ({
      ...prev,
      segments: typeof next === "function" ? next(prev.segments) : next,
      dropped: [],
    }));
  };

  /** Walk `p` against `root` — the tree of record, handed in by the caller
   *  that read it — and return the live drillable segments that still
   *  resolve, in order. */
  function resolveLivePath(
    p: DrillableKind[],
    root: PaletteItem[],
  ): {
    valid: DrillableKind[];
    level: PaletteItem[];
  } {
    let level: PaletteItem[] = root;
    const valid: DrillableKind[] = [];
    for (const segment of p) {
      const match = level.find(
        (item): item is PaletteGroup | PaletteValueInput =>
          (item.kind === "group" || item.kind === "value") &&
          (item.id ?? item.name) === (segment.id ?? segment.name),
      );
      if (!match) break;
      valid.push(match);
      level = resolveChildren(match);
    }
    return { valid, level };
  }

  /** THE QUERY, reset by TWO DERIVED EDGES. An open clears it (the search you
   *  left behind is not this one's), and a TRIM clears it (the query that
   *  filtered inside a departed segment goes with the segment).
   *
   *  The trim is why this one is spelled out instead of reaching for
   *  `onOpenEdge` above. The tree tick that drops a segment is read by the
   *  LIST as well, so a query cleared from the trim effect's apply arm relayed
   *  that tick: `partitioned` and the input's own binding ran once in the
   *  flush the tree changed, against the stale query, and again once the clear
   *  landed — Solid's `EFFECT_RELAY_TEAR`, `warn` from its third sighting.
   *  Derived, the empty query arrives in the SAME flush as the popped path.
   *
   *  `open` and `dropped` ride along as the two edges' memory: a reset happens
   *  on the run where one of them MOVED. So a tree tick that dropped nothing
   *  never undoes what you are typing, a drill — which writes the path and
   *  then the query itself — is left alone, and a close keeps the term it was
   *  showing. A SHUT palette reads no path at all: a tree tick behind a closed
   *  palette is not its business. */
  type QueryState = {
    readonly open: boolean;
    readonly dropped: readonly DrillableKind[];
    readonly value: string;
  };
  const [queryState, setQueryState] = createSignal<QueryState>(
    (prev = { open: false, dropped: NO_SEGMENTS, value: "" }): QueryState => {
      const open = props.open;
      const dropped = open ? pathState().dropped : NO_SEGMENTS;
      if (open !== prev.open)
        return { open, dropped, value: open ? "" : prev.value };
      if (dropped === prev.dropped || dropped.length === 0) return prev;
      return { open, dropped, value: "" };
    },
    { name: "paletteQueryEdge" },
  );
  // A memo, so a reader wakes for a CHANGED query and not for an edge that
  // left it alone.
  const query = createMemo(() => queryState().value, { name: "paletteQuery" });
  /** A write of the text the query already holds writes nothing: a drill-in
   *  or a breadcrumb walk clears a filter that is already clear. A plain
   *  string signal — what this was before it became a composite — drops such
   *  a write, and the composite must too, so nothing wakes for the text it
   *  was just given back (review 64 §6). */
  const setQuery = (value: string): void => {
    setQueryState((prev) => (prev.value === value ? prev : { ...prev, value }));
  };

  /** The TRIM's imperative half: a segment the live tree dropped (host
   *  disconnect, group hidden) has its `onCancel` run. Everything the trim
   *  RESETS is derived from it instead — the path above, the query just above
   *  this — so this arm writes no reactive state at all, and no reader of the
   *  tree tick that dropped the segment sees a stale one first.
   *
   *  A trim of an OPEN palette only: a close drops its segments too, and those
   *  belong to the open/close lifecycle below, which alone knows whether the
   *  close completed a selection. */
  createEffect(
    () => {
      const state = pathState();
      return state.open ? state.dropped : NO_SEGMENTS;
    },
    (dropped) => {
      if (dropped.length === 0) return;
      for (const g of dropped) g.onCancel?.();
    },
    { name: "paletteDroppedSegments" },
  );

  /** Items at the current navigation level (may include hints).
   *
   *  Resolves the drilled-in path by **name** against the live
   *  `commandTree()`, not by object reference against the
   *  snapshot captured in `path()`. */
  const currentItems = createMemo((): PaletteItem[] => {
    const p = path();
    const tree = commandTree();
    if (p.length === 0) return tree;
    const { valid, level } = resolveLivePath(p, tree);
    // While the reconcile effect hasn't trimmed yet, render the deepest
    // still-valid level — never the stale missing segment's children.
    if (valid.length === 0) return tree;
    if (valid.length < p.length)
      return resolveChildren(valid[valid.length - 1]!);
    return level;
  });

  /** Single-pass partition of `currentItems()` into interactive rows
   *  (commands or labels) and hints — one traversal feeds both consumers
   *  (the list and the hint footer). */
  const partitioned = createMemo(() => {
    const items = currentItems();
    // Hide rootHidden containers only on empty-root browse (children already
    // promoted). Typed root search still indexes them for name match / drill.
    const hideRootHidden = path().length === 0 && query().trim().length === 0;
    const interactive: (PaletteCommand | PaletteLabel)[] = [];
    const hints: PaletteHint[] = [];
    for (const item of items) {
      if (item.kind === "hint") hints.push(item);
      else if (hideRootHidden && item.kind === "group" && item.rootHidden)
        continue;
      else interactive.push(item);
    }
    return { interactive, hints };
  });

  const mode = createMemo<PaletteMode>(
    () => {
      const last = path().at(-1);
      if (last?.kind === "value") return { kind: "value", leaf: last };
      return FILTER_MODE;
    },
    { equals: sameMode },
  );

  /** The query AS A FILTER — `""` throughout value mode, where the input holds
   *  a value the user is composing rather than a narrowing term. Named once so
   *  the default-highlight effect can key on "did the filter move?" directly,
   *  instead of re-deriving that distinction from a positional comparison of
   *  its own dependency tuple. */
  const filterQuery = createMemo(() =>
    mode().kind === "filter" ? query() : "",
  );

  /** Validation error for the current value-input query. `null` outside
   *  value mode or when the value passes. */
  const valueError = createMemo<string | null>(() => {
    const m = mode();
    if (m.kind !== "value") return null;
    return m.leaf.validate?.(query()) ?? null;
  });

  /** Input placeholder, derived from mode. Plain function — single
   *  consumer (the input element). */
  function placeholder(): string {
    const m = mode();
    if (m.kind === "value") return m.leaf.placeholder ?? "Type a command...";
    const p = path();
    const last = p.at(-1);
    if (last?.name === TERMINALS_GROUP_NAME) return "Type a terminal…";
    if (p.length >= 2 && p[0]?.name === TERMINALS_GROUP_NAME)
      return "Filter terminals…";
    if (last?.name === HOSTS_GROUP_NAME) return "Filter hosts…";
    if (p.length === 0) return `${ACTIONS.commandPalette.label}…`;
    return "Type a command...";
  }

  const atTerminalsBrowse = createMemo(
    () => path().length === 1 && path()[0]?.name === TERMINALS_GROUP_NAME,
  );
  /** Empty Terminals browse — auto-expand host groups into headers + rows. */
  const atTerminalsBrowseEmpty = createMemo(
    () => atTerminalsBrowse() && query().trim().length === 0,
  );

  /** Host groups at the Terminals level (tree children), in paint order. */
  function terminalsHostGroups(): PaletteGroup[] {
    return partitioned().interactive.filter(
      (item): item is PaletteGroup =>
        item.kind === "group" && item.row?.kind === "host",
    );
  }

  /** Flatten host groups → terminal leaves (host order preserved). Used for
   *  selection at Terminals browse — grouping is visual only, not a gate. */
  function flattenHostGroupTerminals(
    items: readonly (PaletteCommand | PaletteLabel)[],
  ): (PaletteCommand | PaletteLabel)[] {
    const out: (PaletteCommand | PaletteLabel)[] = [];
    for (const item of items) {
      if (item.kind !== "group" || item.row?.kind !== "host") continue;
      for (const child of resolveChildren(item)) {
        if (child.kind === "hint") continue;
        if (child.kind === "action" || child.kind === "label") out.push(child);
      }
    }
    return out;
  }

  /** Root type-search index: top-level items (including terminal/host
   *  leaves already registered at root) plus nested **command** actions
   *  under Debug / New terminal / etc. Do **not** collect leaves from
   *  Terminals / Hosts groups — those leaves are already top-level and
   *  re-collecting them doubles every fleet hit. */
  function flattenForRootSearch(
    items: readonly (PaletteCommand | PaletteLabel)[],
  ): (PaletteCommand | PaletteLabel)[] {
    const out: (PaletteCommand | PaletteLabel)[] = [];
    const collectActions = (list: readonly PaletteItem[]) => {
      for (const item of list) {
        if (item.kind === "action") out.push(item);
        else if (item.kind === "group") collectActions(resolveChildren(item));
      }
    };
    for (const item of items) {
      if (item.kind === "label") continue;
      if (item.kind === "action") {
        out.push(item);
        continue;
      }
      // Top-level group or value — keep for name match / drillInto.
      out.push(item);
      if (item.kind !== "group") continue;
      // Skip groups whose children are already promoted to root leaves.
      if (
        item.name === TERMINALS_GROUP_NAME ||
        item.name === HOSTS_GROUP_NAME
      ) {
        continue;
      }
      collectActions(resolveChildren(item));
    }
    return out;
  }

  /** Where the user already is. Read by the empty-root Recent exclusion below
   *  and by the default-highlight rule under it, which are the same idea
   *  (never offer "go where you already are") applied at two levels — so both
   *  take this one value rather than two shapes of it. The host key comes off
   *  `encActiveHost`, the ONE memo every surface that keys on the active host
   *  reads, not a re-derived `encodeHostKey(activeHost())` thunk.
   *
   *  GATED ON THE OPEN, like `commandTree` above, and for the same reason: a
   *  shut palette ranks nothing, so the active tile moving on the canvas is
   *  not its business. Without the gate this is the one dependency that
   *  bypasses that gate — every activation on the host re-ran the whole
   *  `filtered` → `displayed` → `keyedDisplay` chain for a surface nobody is
   *  looking at. The creation run still answers a real value, and `equals`
   *  keeps an open palette from republishing an equal fact per recompute. */
  const currentSelection = createMemo<CurrentSelection>(
    (prev) =>
      props.open || prev === undefined
        ? { hostKey: encActiveHost(), terminalId: view.activeId() }
        : prev,
    { equals: sameSelection, name: "paletteCurrentSelection" },
  );

  /** Interactive rows at the current level (filter is bypassed in
   *  value mode). Filter mode produces `PaletteCommand[]`;
   *  value mode produces `PaletteLabel[]`.
   *
   *  AND-token multi-field match — the same matcher the dock uses
   *  (`matchesAllTokens` / `tokenize`). At Terminals browse the tree is
   *  host groups, but selection always sees a **flat terminal list**
   *  (auto-expanded). At root with a non-empty query, nested command
   *  leaves are included so "Search everything" finds Debug leaves.
   *
   *  HELD WHILE SHUT, like `commandTree` and `currentSelection` above, and
   *  for the same reason: a shut palette ranks nothing. The frozen tree alone
   *  does not see to that. A shut palette keeps its query, and a root search
   *  flattens the tree by calling every group's `children()` — functions
   *  that read live state themselves (recent repositories, hosts, the active
   *  terminal's theme), past the frozen tree. Each move of that state
   *  flattened and ranked the whole tree again for a list nobody is looking
   *  at. Opening is a change to `props.open`, so the first open frame ranks
   *  afresh.
   *
   *  THE SAME ITEMS IN THE SAME ORDER ARE THE SAME LIST. Every run builds a
   *  new array, and the ranker hands back the very items it was given, so a
   *  run that changed nothing — the active tile moved under an open palette
   *  and the ranking came out as it was — holds the same members. The gate
   *  keeps that from reaching `displayed`, `keyedDisplay` and every row. */
  const filtered = createMemo(
    (
      prev?: (PaletteCommand | PaletteLabel)[],
    ): (PaletteCommand | PaletteLabel)[] => {
      if (!props.open && prev !== undefined) return prev;
      let items = partitioned().interactive;
      if (mode().kind !== "filter") {
        // Value mode doesn't search — preserve registration order with a
        // stable section sort for any tagged labels.
        return orEmpty(
          [...items].sort(
            (a, b) => sectionIndex(a.section) - sectionIndex(b.section),
          ),
        );
      }
      const p = path();
      const q = query();
      const atRoot = p.length === 0;
      if (atTerminalsBrowse()) {
        // Always flatten — empty browse and typed filter share one list.
        items = flattenHostGroupTerminals(items);
      } else if (atRoot && q.trim().length > 0) {
        items = flattenForRootSearch(items);
      }
      // No `atRoot ?` gate on `current`: the ranker already returns early for a
      // drilled-in level, so re-stating that condition here would only teach the
      // call site the callee's own gating.
      return orEmpty(
        filterAndRankPaletteItems(items, {
          query: q,
          atRoot,
          current: currentSelection(),
          // Each command's section, so the pure ranker can re-sort commands
          // without knowing SectionId; its sort is stable, so commands of one
          // section keep registration order, as in value mode above. Told
          // BESIDE the list — never stamped onto a copy of each command: a
          // list of copies is never the list it was (the gate below knows
          // an equal ranking by its members being the very items handed
          // in), and a copy stamped with its position is a different
          // command to its row (`sameDisplayEntry`) on every key that moves
          // a row above it.
          orderOf: (cmd) => sectionIndex(cmd.section),
        }),
      );
    },
    { equals: sameMembers },
  );

  /** Breadcrumb labels — path names, plus a virtual host segment when a
   *  Terminals search highlight lands on a terminal (so the path reads
   *  Commands › Terminals › zest without a real host drill).
   *
   *  Root — the common case, and every open/close edge rewrites the path —
   *  answers the shared empty strip, and the gate below holds the rest: the
   *  chips are rebuilt from `path()` on every move, and a drilled-in level's
   *  labels almost never change. */
  const breadcrumbSegments = createMemo(
    (): readonly BreadcrumbSegment[] => {
      const p = path();
      if (p.length === 0) return NO_BREADCRUMBS;
      const segments = p.map((s, i) => ({ name: s.name, depth: i + 1 }));
      if (
        p.length === 1 &&
        p[0]?.name === TERMINALS_GROUP_NAME &&
        query().trim().length > 0
      ) {
        const sel = filtered()[effectiveIndex()];
        const host = sel?.row?.hostKey;
        if (host) {
          segments.push({ name: hostLabel(host), depth: segments.length + 1 });
        }
      }
      return segments;
    },
    { equals: sameBreadcrumbs },
  );

  const atRootFilter = createMemo(
    () => path().length === 0 && mode().kind === "filter",
  );

  const showSectionHeaders = createMemo(() => atRootFilter());

  /** Kind tags only during typed cross-kind root search — empty-root
   *  section headers (Recent / Hosts / …) already announce kind. */
  const showKindTag = createMemo(
    () => atRootFilter() && query().trim().length > 0,
  );

  /** Map a row to its display section at root. Empty root: terminals →
   *  Recent, hosts → Hosts, commands keep their registered section.
   *  Queried root: kind umbrellas (Terminals / Hosts / Commands), except the
   *  Conductor's works, which keep their own. */
  function displaySection(
    cmd: PaletteCommand | PaletteLabel,
  ): SectionId | undefined {
    if (!atRootFilter()) return cmd.section;
    const kind: ResultKind = itemKind(cmd);
    const hasQuery = query().trim().length > 0;
    if (kind === "terminal") return hasQuery ? "terminals" : "recent";
    if (kind === "host") return "hosts";
    if (
      hasQuery &&
      !(
        cmd.section !== undefined && OWN_HEADER_WHILE_SEARCHING.has(cmd.section)
      )
    )
      return "commands";
    return cmd.section;
  }

  const displayed = createMemo((): DisplayEntry[] => {
    // The query, tokenized ONCE for the whole list: every row's highlight is
    // split here, so the rows themselves never read the query signal. This is
    // the raw query, not `filterQuery` — in value mode the typed text is what
    // the labels highlight against.
    const tokens = tokenize(query());
    const rowEntry = (
      cmd: PaletteCommand | PaletteLabel,
      index: number,
    ): DisplayEntry => ({
      kind: "row",
      cmd,
      index,
      segments: segmentsForTokens(identityPrimary(cmd), tokens),
    });

    // Terminals empty browse: host header (name · count) + that host's
    // terminals — visual grouping, no drill required. Clicking a header
    // optionally scopes to that host (breadcrumb Terminals › $host).
    if (atTerminalsBrowseEmpty()) {
      const out: DisplayEntry[] = [];
      let index = 0;
      for (const group of terminalsHostGroups()) {
        const kids = resolveChildren(group).filter(
          (c): c is PaletteCommand | PaletteLabel => c.kind !== "hint",
        );
        out.push({
          kind: "host-header",
          name: group.name,
          count: kids.length,
          group,
        });
        for (const child of kids) {
          out.push(rowEntry(child, index++));
        }
      }
      return orEmpty(out);
    }

    const items = filtered();
    if (!showSectionHeaders()) {
      return orEmpty(items.map(rowEntry));
    }
    const out: DisplayEntry[] = [];
    let lastSection: SectionId | undefined;
    items.forEach((cmd, index) => {
      const section = displaySection(cmd);
      if (section !== undefined && section !== lastSection) {
        out.push({ kind: "header", section });
      }
      lastSection = section;
      out.push(rowEntry(cmd, index));
    });
    return orEmpty(out);
  });

  /** List has content to paint (rows and/or host headers with zero terms). */
  const hasListContent = createMemo(() => displayed().length > 0);

  /** The render list paired with the identity `<For keyed>` retains nodes by.
   *
   *  `keyedDisplay` is what the list actually iterates, never `displayed()`.
   *  Solid 2's keyed `mapArray` does NOT drop a repeated key — it indexes the
   *  new window by key and chains the earlier occurrences
   *  (`newIndices` / `newIndicesNext`, @solidjs/signals 2.0.4 `dist/dev.js`
   *  :3537-3560), so same-key entries are paired with old nodes in occurrence
   *  order and every entry still gets a node. What it cannot do is tell two
   *  same-key rows apart: pairing by occurrence means a reorder moves a row's
   *  node (its pending click, its hover) to whichever twin now sits in that
   *  slot. `entryKey` can only fall back to a display name, and names are not
   *  unique (two agents with one command, two rows a repo root does not
   *  separate), so uniqueness has to be established over the whole list rather
   *  than hoped for per item.
   */
  const keyedDisplay = createMemo(() =>
    orEmpty(keyDisplayEntries(displayed())),
  );

  /** THE LIST AS A WINDOW (`palette/paletteWindow.ts`): only the entries near
   *  the view are built. Everything that asks about the list as a whole — the
   *  highlight, the counts, the keys — asks `keyedDisplay` or `filtered`;
   *  the `<For>` below is the one reader of the window's entries. */
  const listWindow = createPaletteWindow({
    entries: keyedDisplay,
    scroller: listEl,
  });
  /** The place in the whole list of the window's first entry — its own
   *  value, so a built entry hears of a window that MOVED and not of one that
   *  only grew taller as its neighbours were measured. */
  const windowStart = createMemo(() => listWindow.view().firstIndex);
  /** Where each ROW sits in the display list, by its index among the rows:
   *  headers take places too, so a row's index is not its place. Gated by
   *  member: a refresh rebuilds the list with every row where it was. */
  const rowPlaces = createMemo(
    (): readonly number[] => {
      const places: number[] = [];
      keyedDisplay().forEach((keyed, place) => {
        if (keyed.entry.kind === "row") places[keyed.entry.index] = place;
      });
      return places;
    },
    { equals: sameMembers },
  );
  /** How many options the whole list holds: what each built option says its
   *  set size is. A number, so a refresh that rebuilds the rows as they were
   *  tells no row anything. */
  const optionCount = createMemo(() => filtered().length);

  function drillInto(cmd: DrillableKind) {
    setPath((p) => [...p, cmd]);
    if (cmd.kind === "value") setQuery(cmd.prefill());
    else setQuery("");
    // Drill-ins always re-focus the input — Enter / click on a drillable
    // row may have left focus on the row's div (click steals focus from
    // the input, Enter on a div option doesn't restore it), so the user
    // can immediately type to filter the sub-mode. Deferred to rAF so the
    // input has rendered any new query value first (select() before the
    // render highlights nothing). One rAF suffices here because the dialog is
    // already open, so Corvu's focus trap — which takes the input itself at
    // every OPEN edge — is idle: no focus competition.
    requestAnimationFrame(() => {
      const el = inputRef();
      if (!el) return;
      if (cmd.kind === "value") el.select();
      else el.focus();
    });
  }

  function navigateTo(depth: number) {
    const p = path();
    // Virtual host breadcrumb (pierce search): depth beyond real path drills
    // into that host group under Terminals when possible.
    if (
      depth === p.length + 1 &&
      p.length === 1 &&
      p[0]?.name === TERMINALS_GROUP_NAME
    ) {
      const hostName = breadcrumbSegments().at(-1)?.name;
      if (hostName) drillIntoHostUnderTerminals(hostName);
      return;
    }
    for (const g of p.slice(depth)) g.onCancel?.();
    setPath(p.slice(0, depth));
    setQuery("");
  }

  /** From Terminals browse, drill into a named host group (breadcrumb or
   *  deep-link). Resolves against `commandTree()` — the ONE tree of record for
   *  this component, the same one the list, the path walk and the footer read —
   *  so the segments it writes into the path are the objects already on screen.
   *  Reached only from `navigateTo` with a one-segment Terminals path, which an
   *  open palette is the only thing that has, so this always resolves against
   *  the live tree. */
  function drillIntoHostUnderTerminals(hostName: string) {
    const terminals = commandTree().find(
      (c): c is PaletteGroup =>
        c.kind === "group" && c.name === TERMINALS_GROUP_NAME,
    );
    if (!terminals) return;
    const hostGroup = resolveChildren(terminals).find(
      (c): c is PaletteGroup => c.kind === "group" && c.name === hostName,
    );
    if (!hostGroup) return;
    setPath([terminals, hostGroup]);
    setQuery("");
    requestAnimationFrame(() => inputRef()?.focus());
  }

  /** Resolve `names` against `root` — the read half. **Every** segment must
   *  resolve — a partial match (e.g. Terminals without a missing host) is
   *  rejected so deep-links never silently widen; `null` then. */
  function resolveInitialPath(
    names: readonly string[],
    root: PaletteItem[],
  ): DrillableKind[] | null {
    if (names.length === 0) return null;
    let level: PaletteItem[] = root;
    const built: DrillableKind[] = [];
    for (const name of names) {
      const match = level.find(
        (item): item is DrillableKind =>
          isDrillable(item) && item.name === name,
      );
      if (!match) return null;
      built.push(match);
      level = resolveChildren(match);
    }
    return built;
  }

  // Selection-initiated close: tells the close edge to skip path.onCancel
  // propagation. External closes (Escape, backdrop click, parent toggle via
  // setPaletteOpen) leave it false so onCancel fires. Three close paths
  // converge on that edge; this box is the single discriminator that
  // distinguishes "completed" from "cancelled".
  //
  // A PLAIN BOX, not a signal: its one reader is the lifecycle effect's
  // compute, which must sample it rather than depend on it (a dependency
  // would re-run the edge for a flag the edge itself consumes). So there is
  // nothing reactive to write, and the edge's apply arm clears it without
  // relaying anything.
  let closingForSelection = false;

  function closeForSelection() {
    closingForSelection = true;
    props.onOpenChange(false);
  }

  function execute(cmd: PaletteCommand | PaletteLabel) {
    const m = mode();
    if (m.kind === "value") {
      // Structural invariant: value-input children are PaletteLabel —
      // anything else here is a caller bug.
      if (cmd.kind !== "label") return;
      // Block submit while the typed value is invalid; the inline error
      // row already tells the user what to fix.
      if (valueError()) return;
      closeForSelection();
      m.leaf.onSubmit(query(), cmd);
      return;
    }
    // Filter mode — labels never appear at the top level (enforced by
    // PaletteValueChild only being reachable inside a value group).
    // .exhaustive() forces a compile error if a future kind is added
    // without an arm here.
    match(cmd)
      .with({ kind: "group" }, { kind: "value" }, (group) => drillInto(group))
      .with({ kind: "action" }, (action) => {
        // Close first so the highlight effect stops tracking filtered(),
        // preventing onSelect's state changes from re-triggering a preview.
        closeForSelection();
        action.onSelect();
      })
      .with({ kind: "label" }, () => {})
      .exhaustive();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!props.open) return;
    const items = filtered();
    const isCtrl = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const key = (isCtrl && CTRL_KEY_MAP[e.key]) || e.key;
    switch (key) {
      case "ArrowDown":
        if (items.length === 0) return;
        // Keyboard wins until the pointer actually moves again.
        setMouseActive(false);
        setSelectedIndex(Math.min(effectiveIndex() + 1, items.length - 1));
        break;
      case "ArrowUp":
        if (items.length === 0) return;
        setMouseActive(false);
        setSelectedIndex(Math.max(effectiveIndex() - 1, 0));
        break;
      case "Tab":
        if (items.length === 0) return;
        setMouseActive(false);
        setSelectedIndex(
          e.shiftKey
            ? (effectiveIndex() - 1 + items.length) % items.length
            : (effectiveIndex() + 1) % items.length,
        );
        break;
      case "Backspace":
        if (query() === "" && path().length > 0) {
          navigateTo(path().length - 1);
          break;
        }
        return;
      case "Enter": {
        // Ignore Enter while modifier keys are held — the chord that opened
        // the palette (e.g. Cmd+Shift+Enter) would otherwise auto-repeat
        // and immediately confirm the first item.
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const selected = items[effectiveIndex()];
        if (selected) execute(selected);
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  // Capture phase: intercept before terminal's keydown handler
  makeEventListener(window, "keydown", handleKeyDown, { capture: true });

  // Open/close lifecycle — the IMPERATIVE half of an edge: the focus and the
  // cancellation of what a close abandoned. Everything an edge RESETS is
  // derived from it instead (the path, `pathState`; the query, the ambient tip
  // and the hover arm, `onOpenEdge`), so this arm writes no reactive state at
  // all and no reader of `props.open` sees a stale one first.
  createEffect(
    () => {
      const isOpen = props.open;
      // The path this edge SETTLED at. Read untracked — a drill while the
      // palette stays open must not re-run the edge — and read AFTER
      // `props.open`, so the derivation has already resolved the deep link
      // (open) or emptied the path (close) for this very flush.
      const settled = untrack(pathState);
      return {
        isOpen,
        // A dep, so a NEW initialPath while the palette stays open re-runs this
        // — the derivation re-resolved it; this half takes the focus.
        link: linkKey(),
        segments: settled.segments,
        // On a close, the segments the emptied path abandoned.
        abandoned: settled.dropped,
        // A snapshot, deliberately NOT a dependency: whether the close
        // completed a selection. The box is cleared by the arm below, so a
        // dependency would re-run this edge for its own bookkeeping.
        closedBySelection: closingForSelection,
      };
    },
    ({ isOpen, segments, abandoned, closedBySelection }) => {
      if (isOpen) {
        lastPointerPos = null;
        closingForSelection = false;
        const leaf = segments.at(-1);
        // The frames below wait out the browser's own focus default and
        // corvu's trap, both of which land after this open. The handle is
        // kept so a palette torn down inside that window takes its claim
        // with it.
        let frame: number | undefined;
        if (leaf) {
          // A resolved deep link is the sole focus owner — the double-rAF
          // below would race this one, and for a value-kind leaf its
          // unconditional .focus() would clobber .select(). Corvu's trap takes
          // the SAME input a frame later, and .focus() on an already-focused
          // input leaves the selection alone.
          frame = requestAnimationFrame(() => {
            frame = undefined;
            const el = inputRef();
            if (!el) return;
            if (leaf.kind === "value") el.select();
            else el.focus();
          });
        } else {
          // Corvu's trap does take the input at every open edge (it is keyed on
          // `open`, not on the mount forceMount keeps alive) — but NOT when a
          // new `initialPath` arrives while the palette stays open and resolves
          // to nothing. Focus explicitly, so every root landing is covered — a
          // rejected deep link included, since that lands on the root list.
          frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
              frame = undefined;
              inputRef()?.focus();
            });
          });
        }
        return () => {
          if (frame !== undefined) cancelAnimationFrame(frame);
        };
      } else {
        if (!closedBySelection) {
          for (const g of abandoned) g.onCancel?.();
        }
        // Always clear leaf highlight lifecycle (theme preview, etc.) —
        // path onCancel only covers drill segments.
        lastHighlight?.onCancel?.();
        lastHighlight = undefined;
        closingForSelection = false;
      }
    },
    { name: "paletteOpenEdge" },
  );

  /** THE default-highlight rule, DERIVED — and the highlight itself. Whenever
   *  the SCOPE changes (open, drill-in, drill-out, path repair, deep-link,
   *  typed query) the list is freshly painted and the highlight re-lands. One
   *  rule, zero call sites — a future `setPath` cannot forget to follow it up,
   *  and the index is answered in one place rather than by read-after-write
   *  ordering at eight hand-held sites.
   *
   *  A WRITABLE MEMO, the same idiom as `pathState` and `onOpenEdge` above and
   *  for the same reason. As an effect this RELAYED the scope change: the
   *  rule's sources ARE the list's sources, so everything folding the index
   *  with the list — `effectiveIndex` below, and the highlight notification
   *  under it — ran once in the flush the query (or the path) changed, against
   *  the STALE index, and again after the write landed. Every keystroke paid
   *  for both, and Solid grades it `EFFECT_RELAY_TEAR`. Derived, the new index
   *  arrives in the SAME flush as the scope change it follows from.
   *
   *  Arrow keys, Tab and hover still write it — that is what keeps this a
   *  writable memo rather than a plain one. Their index is what `prev` holds
   *  until the scope moves again, which is exactly the lifetime a highlight
   *  has.
   *
   *  The open/close lifecycle effect above no longer writes the path — the
   *  derivation settles it, deep link included, in the flush `open` changed —
   *  so this rule reads the FINAL path whichever order the two run in. A SHUT
   *  palette keeps the index it had: re-opening is itself an edge, so the
   *  first open frame re-lands it.
   *
   *  `currentSelection` is a dependency, not just a read-at-use: the "current"
   *  row CAN move while the palette stays open — Ctrl+Tab reaches the global
   *  dispatcher as well as this component, and the host-membership reconcile
   *  can bounce the canvas to local on its own. Both re-derive `filtered()`
   *  (the Recent band drops a different row), so a highlight left behind would
   *  point at a row that shifted under it, and Enter would run the wrong one.
   *  Tracking the fact re-lands the highlight instead.
   *
   *  AND THE LIST IS TRACKED TOO, with the scope riding along as the edge's
   *  memory — the same shape as `pathState` and `onOpenEdge`. It cannot be an
   *  `untrack` snapshot: this is a COMPUTE, and in Solid 2 an untracked read
   *  is SERVED the last committed value rather than pulling a dirty computed
   *  current (`read()` reaches `pullComputed` only inside `if (tracking)`).
   *  `filtered` is never below this node, so from the second open of a
   *  session on — once the list memos hold a committed value — the snapshot
   *  was the SHUT-phase list: the previous level's rows at a deep-link open
   *  (⌘⇧H landed on the first host in pool order instead of the one you came
   *  from), and a list missing everything that arrived while the palette was
   *  shut. Tracked, the read pulls and this node sits above the list, so the
   *  rule sees the rows this very flush will paint.
   *
   *  What the tracking does NOT do is re-land the highlight on list churn:
   *  `filtered` mints a fresh array per recomputation, and a run where no
   *  SCOPE fact moved returns `prev` untouched. So a commands tick under an
   *  open palette leaves the arrow keys', Tab's and hover's own row exactly
   *  where the user put it. */
  type HighlightState = {
    readonly open: boolean;
    /** The drill path this index was landed for, by segment identity. */
    readonly path: readonly DrillableKind[];
    readonly filter: string;
    readonly selection: CurrentSelection;
    readonly index: number;
  };
  const NO_HIGHLIGHT: HighlightState = {
    open: false,
    path: NO_SEGMENTS,
    filter: "",
    selection: { hostKey: "", terminalId: null },
    index: 0,
  };
  const [highlightState, setHighlightState] = createSignal<HighlightState>(
    (prev = NO_HIGHLIGHT): HighlightState => {
      const open = props.open;
      const drilled = path();
      const filter = filterQuery();
      const selection = currentSelection();
      // Tracked — see above. Read on every run, scope move or not, so the
      // dependency stands and the pull is a pull.
      const rows = filtered();
      if (
        open === prev.open &&
        samePath(drilled, prev.path) &&
        filter === prev.filter &&
        sameSelection(selection, prev.selection)
      )
        return prev;
      // A value leaf's children are passive labels, not a switcher: nothing
      // there has a recency or a "current" row, so the highlight starts at the
      // top. Keying on `filterQuery` (which is "" throughout value mode) is
      // what keeps a keystroke from re-landing it off the label you picked,
      // while a SCOPE change still does.
      const index = !open
        ? prev.index
        : mode().kind === "value"
          ? 0
          : defaultSelectionIndex(rows, selection, query());
      return { open, path: drilled, filter, selection, index };
    },
    { name: "paletteHighlightEdge" },
  );
  /** A memo, so a reader wakes for a CHANGED index and not for a scope move
   *  that landed on the row the highlight was already on. */
  const selectedIndex = createMemo(() => highlightState().index, {
    name: "paletteSelectedIndex",
  });
  /** A move that lands on the row the highlight is already on writes
   *  nothing: `ArrowUp` on the first row, `ArrowDown` on the last, a
   *  re-hover of the highlighted row. A plain index signal — what this was
   *  before it became a composite — drops such a write, and the composite
   *  must too, so nothing wakes for the index it was just given back
   *  (review 64 §6). */
  const setSelectedIndex = (index: number): void => {
    setHighlightState((prev) =>
      prev.index === index ? prev : { ...prev, index },
    );
  };

  const effectiveIndex = createMemo(() =>
    Math.max(0, Math.min(selectedIndex(), filtered().length - 1)),
  );
  // Per-key projection (Solid 2's selector): moving the highlight wakes the
  // row it left and the row it reached, not the whole list.
  const isSelected = createKeySelector(effectiveIndex);

  /** THE BACKDROP, DERIVED FROM THE HIGHLIGHT. A row that previews something
   *  behind the dialog (a theme) wants the overlay out of the way — which is
   *  a fact about which row is highlighted, not news that has to travel. Read
   *  back off the preview signal `onHighlight` writes, it was a relay of the
   *  open edge: the dialog reads `open`, the highlight effect reads `open` and
   *  wrote the preview, so every open ran the overlay twice — once against its
   *  previous opacity, then again once the write landed in the same flush. The
   *  preview signal keeps its tile-chrome readers, which do not read `open`. */
  const transparentOverlay = createMemo(
    () => props.open && filtered()[effectiveIndex()]?.previewsBehind === true,
  );

  // Notify highlighted item when selection changes. Cancels the previous
  // leaf's onCancel first so root-flattened previews (theme) don't stick.
  // Tracks props.open so the effect re-fires on reopen with the same selection.
  //
  // THE LIST IS READ ONLY WHILE THE PALETTE IS OPEN. The apply arm already did
  // nothing while closed, so this changes no outcome; what it drops is the
  // compute re-running on the list churn a close itself produces (the path
  // empties, the query clears). `props.open` is still a dependency, so
  // re-opening recomputes and the first open frame is what it always was.
  let lastHighlight: (PaletteCommand | PaletteLabel) | undefined;
  createEffect(
    () => (props.open ? ([filtered(), effectiveIndex()] as const) : null),
    (seen) => {
      if (seen === null) return;
      const [items, idx] = seen;
      const next = items[idx];
      if (next === lastHighlight) {
        next?.onHighlight?.();
        return;
      }
      lastHighlight?.onCancel?.();
      lastHighlight = next;
      next?.onHighlight?.();
    },
    { name: "paletteHighlightNotify" },
  );

  /** The highlighted row's place in the display list, or `undefined` with
   *  nothing to highlight. */
  const highlightPlace = createMemo(
    (): number | undefined => rowPlaces()[effectiveIndex()],
  );
  // Bring the highlighted row into view, by its PLACE — not by finding its
  // element, because a row far from the view has none: it is built once the
  // view reaches it. The compute reads where the row is and how tall (the
  // window's own arithmetic), and the effect moves the view by the nearest
  // edge, which is what `scrollIntoView({ block: "nearest" })` did for a row
  // that existed.
  //
  // WHAT THE LAST RUN LEFT: the place it brought into view, and where it left
  // the view. A row's offset is re-worked as the entries above it are
  // measured, which re-runs this for the SAME place; that follows the row
  // only while the view is still where this effect left it. Once the user has
  // scrolled away from the highlight, nothing here pulls them back until the
  // highlight itself moves.
  //
  // The window hears of the move the way it hears of any scroll: the browser
  // reports a changed `scrollTop` with a `scroll` event ahead of the frame
  // that shows it, so the row the view was brought to is built in that frame.
  //
  // The view's height is the MEASURED one, and a view not yet measured is not
  // scrolled at all: on the open's own update the list has no size yet, and
  // "is the row in view" has no answer until it does. The size arriving
  // re-runs this, which is what lands an open whose default row is far down
  // the list.
  let placed: { place: number; scrollTop: number } | undefined;
  createEffect(
    () => {
      const el = listEl();
      const place = highlightPlace();
      const viewHeight = listWindow.viewHeight();
      if (
        !props.open ||
        el === undefined ||
        place === undefined ||
        viewHeight === 0
      )
        return undefined;
      return {
        el,
        place,
        viewHeight,
        top: listWindow.offsetOf(place),
        height: listWindow.heightOf(place),
      };
    },
    (row) => {
      if (row === undefined) {
        placed = undefined;
        return;
      }
      const { el } = row;
      if (placed?.place === row.place && placed.scrollTop !== el.scrollTop)
        return;
      // The row with the list's breathing room on both sides of it.
      const bottom = row.top + row.height + 2 * PALETTE_LIST_PAD_PX;
      const viewTop = el.scrollTop;
      if (row.top < viewTop) el.scrollTop = row.top;
      else if (bottom > viewTop + row.viewHeight)
        el.scrollTop = bottom - row.viewHeight;
      placed = { place: row.place, scrollTop: el.scrollTop };
    },
    { name: "paletteHighlightScroll" },
  );

  return (
    <ModalDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      transparentOverlay={transparentOverlay()}
      initialFocusEl={inputRef()}
      // No `refocusOnClose`: the palette also closes itself programmatically
      // (selection → onOpenChange(false), Cmd+K → toggle()), paths that never
      // re-enter ModalDialog.handleOpenChange. So the refocus lives once in
      // `useCommandPalette`'s close path, which EVERY close (incl. the
      // Corvu-driven onOpenChange this dialog forwards) funnels through —
      // adding `refocusOnClose` here would double-fire it on the Corvu path.
      // Compact switcher width — not the old workspace-grid lg stretch.
      size="palette"
    >
      <Dialog.Content
        forceMount
        data-testid="command-palette"
        class="w-full border border-edge rounded-2xl shadow-2xl shadow-black/60 ring-1 ring-white/[0.03] overflow-hidden flex flex-col"
        style={{
          // Cap at 80vh so the dialog adapts to the workspace grid's
          // four-column body without forcing scroll for small dialogs;
          // 40rem keeps the chrome compact on tall monitors.
          height: "min(80vh, 40rem)",
          // Subtle vertical gradient from surface-1 → surface-0 gives the
          // chrome a soft depth without theming it. The inline style also
          // works around a Firefox quirk where the `bg-surface-1` utility
          // intermittently failed to apply on Corvu-portalled content.
          background:
            "linear-gradient(180deg, var(--color-surface-1) 0%, var(--color-surface-0) 100%)",
        }}
      >
        {/* Breadcrumb — visible when drilled into a group. Renders as
            Raycast-style chips: "Commands › Terminals › zest" feels like a
            path you can click any segment of to pop back. A pierced
            Terminals search may append a virtual host segment from the
            highlighted row. */}
        <Show when={breadcrumbSegments().length > 0}>
          <nav class="flex items-center gap-1.5 px-5 pt-3.5 text-xs text-fg-3">
            <button
              type="button"
              class="px-1.5 py-0.5 rounded-md hover:text-fg hover:bg-surface-2/70 transition-colors"
              onClick={() => navigateTo(0)}
            >
              Commands
            </button>
            {/* The chips are POSITIONAL — chip n is path depth n, and a drill
                that swaps the group at a depth relabels that chip rather than
                replacing it. A republish of `breadcrumbSegments` carries fresh
                objects, so identity keying would dispose and recreate the whole
                strip for labels that did not move; index keying updates them in
                place. */}
            <For each={breadcrumbSegments()} keyed={false}>
              {(segment, i) => (
                <>
                  <span class="text-fg-3/50">›</span>
                  <button
                    type="button"
                    class={[
                      "px-1.5 py-0.5 rounded-md hover:bg-surface-2/70 transition-colors",
                      {
                        "text-accent font-medium":
                          i === breadcrumbSegments().length - 1,
                        "hover:text-fg": i !== breadcrumbSegments().length - 1,
                      },
                    ]}
                    onClick={() => navigateTo(segment().depth)}
                  >
                    {segment().name}
                  </button>
                </>
              )}
            </For>
          </nav>
        </Show>
        <div class="flex items-center gap-3 px-5 py-3.5 border-b border-edge/60">
          <span
            aria-hidden="true"
            class="font-mono text-base leading-none text-accent select-none"
          >
            ⏵
          </span>
          <input
            ref={setInputRef}
            type="text"
            data-value-input={mode().kind === "value" ? "" : undefined}
            data-value-invalid={valueError() ? "" : undefined}
            placeholder={placeholder()}
            class={[
              "flex-1 min-w-0 bg-transparent text-fg text-base outline-none placeholder-fg-3/80",
              { "text-danger": !!valueError() },
            ]}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <Show when={valueError()}>
          {(msg) => (
            <div
              data-testid="palette-value-error"
              class="px-5 py-2 text-xs text-danger border-b border-edge/60 bg-danger/[0.06]"
            >
              {msg()}
            </div>
          )}
        </Show>
        <div
          ref={(el) => {
            setListEl(el);
            el.addEventListener("scroll", listWindow.onScroll, {
              passive: true,
            });
            // mousemove is incidental UI state, not a real interactive event
            // on this scroll container — attach via addEventListener so the
            // div stays a plain layout element (Biome's
            // noStaticElementInteractions would flag a JSX onMouseMove).
            // Only arm hover after a real coordinate delta (not synthetic
            // zero-delta moves when the list mounts under a stationary cursor).
            el.addEventListener(
              "mousemove",
              (e: MouseEvent) => {
                const { hoverArmed, pos } = notePointerMove(lastPointerPos, {
                  x: e.clientX,
                  y: e.clientY,
                });
                lastPointerPos = pos;
                if (hoverArmed) setMouseActive(true);
              },
              { passive: true },
            );
          }}
          class="flex-1 min-h-0 overflow-y-auto"
        >
          <Show
            when={hasListContent()}
            fallback={
              <div class="flex flex-col items-center justify-center gap-1 px-5 py-10 text-center">
                <span
                  aria-hidden="true"
                  class="font-mono text-base text-fg-3/60 select-none"
                >
                  ⏵
                </span>
                <span class="text-sm text-fg-2">No matches</span>
                <span class="text-xs text-fg-3/70">Try a different search</span>
              </div>
            }
          >
            {/* The listbox is as tall as the WHOLE list, and padded down to
                where the window starts: the entries that are built sit in
                normal flow at their own place, and the rest is room. */}
            <div
              class="px-1.5 box-border"
              role="listbox"
              style={listSpace(listWindow.view())}
            >
              {/* A refresh between mouse-down and mouse-up must not remove
                  the node that owns the pending click. Key by logical identity;
                  read the current entry for updated content and callbacks. */}
              <For
                each={listWindow.view().entries}
                keyed={(keyed) => keyed.key}
              >
                {(keyed, at) => {
                  const entry = () => keyed().entry;
                  // This entry's place in the WHOLE list. It is what the
                  // entry is measured under and what "the first one" means:
                  // the first built entry is the first child of the listbox
                  // wherever the window is.
                  const place = createMemo(() => windowStart() + at());
                  // The element this entry is measured by, reported under
                  // its place — again when the place changes, since a height
                  // is kept per place.
                  let box!: HTMLDivElement;
                  createEffect(
                    place,
                    (index) => {
                      listWindow.measure(box, index);
                    },
                    { name: "paletteEntryMeasure" },
                  );
                  onCleanup(() => listWindow.unmeasure(box));
                  // Each narrowing is a GATE: `keyedDisplay()` republishes a
                  // fresh entry object for every refresh, so without
                  // `sameDisplayEntry` an unchanged header would re-run every
                  // attribute under its `<Show>` on every tick.
                  const header = createMemo(
                    () => {
                      const e = entry();
                      return e.kind === "header" ? e : undefined;
                    },
                    { equals: sameDisplayEntry },
                  );
                  const host = createMemo(
                    () => {
                      const e = entry();
                      return e.kind === "host-header" ? e : undefined;
                    },
                    { equals: sameDisplayEntry },
                  );
                  const row = createMemo(
                    () => {
                      const e = entry();
                      return e.kind === "row" ? e : undefined;
                    },
                    { equals: sameDisplayEntry },
                  );
                  return (
                    // `flow-root`, so the box is as tall as what it holds
                    // whatever margins that has; `presentation`, so the
                    // listbox still owns its options.
                    <div ref={box} role="presentation" class="flow-root">
                      <Show when={header()}>
                        {(header) => (
                          <div
                            data-testid="palette-section-header"
                            data-section={header().section}
                            class={[
                              "flex items-center gap-2 px-2.5 pb-1 text-[0.64rem] font-semibold tracking-[0.14em] uppercase text-fg-3/80 select-none",
                              place() === 0 ? "pt-1" : "pt-2.5",
                            ]}
                          >
                            {SECTION_LABELS[header().section]}
                          </div>
                        )}
                      </Show>
                      <Show when={host()}>
                        {(host) => (
                          <button
                            type="button"
                            data-testid="palette-host-header"
                            data-host-name={host().name}
                            data-count={host().count}
                            class={[
                              "palette-host-header",
                              { "pt-1": place() === 0 },
                            ]}
                            style={
                              host().group.row?.hostKey
                                ? {
                                    "--host-hue": hostHue(
                                      host().group.row!.hostKey!,
                                    ),
                                  }
                                : undefined
                            }
                            title={`Show only ${host().name}`}
                            onClick={() => drillInto(host().group)}
                          >
                            <Show when={host().group.row?.hostKey}>
                              <RepoMonogram
                                group={host().name}
                                color={hostHue(host().group.row!.hostKey!)}
                                size="xs"
                                data-testid="palette-host-monogram"
                              />
                            </Show>
                            <span class="truncate">{host().name}</span>
                            <span class="ml-auto font-mono font-normal tracking-normal normal-case opacity-70">
                              {host().count === 1
                                ? "1 terminal"
                                : `${host().count} terminals`}
                            </span>
                          </button>
                        )}
                      </Show>
                      <Show when={row()}>
                        {(row) => {
                          // The entry is one object carrying three things
                          // that move apart: a key that only grows the
                          // highlight mints a new entry with the same
                          // command at the same place. Read through the
                          // entry, every reader of the command would wake
                          // for it; each of these stops at its own value.
                          // The segments go straight through — the label
                          // gates them itself.
                          //
                          // A command is the same command by its FIELDS, as
                          // `sameDisplayEntry` says and for its reason. That
                          // gate closes first when nothing else about the
                          // entry moved; this one holds the command still
                          // when the entry's place or highlight did.
                          const cmd = createMemo(() => row().cmd, {
                            equals: sameFields,
                          });
                          const index = createMemo(() => row().index);
                          return (
                            <PaletteRow
                              cmd={cmd()}
                              selected={isSelected(index())}
                              segments={row().segments}
                              showKindTag={showKindTag()}
                              drillable={isDrillable(cmd())}
                              setSize={optionCount()}
                              posInSet={index() + 1}
                              onHover={() =>
                                mouseActive() && setSelectedIndex(index())
                              }
                              onSelect={() => execute(cmd())}
                            />
                          );
                        }}
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show when={partitioned().hints.length > 0}>
            <ul class="py-1 px-2">
              <For each={partitioned().hints}>
                {(hint) => (
                  <li
                    data-testid="palette-hint"
                    class="px-3 py-2 text-xs text-fg-3/80 italic"
                  >
                    {hint.text}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
        <CreateIdentityPreview
          path={path()}
          mode={mode()}
          query={query()}
          highlighted={filtered()[effectiveIndex()]}
        />
        <ActionBar
          mode={mode()}
          drilled={path().length > 0}
          highlighted={filtered()[effectiveIndex()]}
        />
        <Show when={ambientTip()}>
          <div
            data-testid="palette-tip"
            class="flex items-center gap-2 px-5 py-2 text-xs text-fg-3/80 border-t border-edge/60 bg-surface-0/40 truncate"
          >
            <span
              aria-hidden="true"
              class="shrink-0 w-1 h-1 rounded-full bg-accent/70"
            />
            <span class="truncate">{ambientTip()}</span>
          </div>
        </Show>
      </Dialog.Content>
    </ModalDialog>
  );
};

/** Bottom action bar — Raycast-style hint strip showing what `⏎` will
 *  do for the currently highlighted row, plus an `esc Back` affordance
 *  when the path is drilled. Border-top separates it from the scrollable
 *  list above; the ambient tip (when present) renders below this bar. */
const ActionBar: Component<{
  mode: PaletteMode;
  drilled: boolean;
  highlighted: PaletteCommand | PaletteLabel | undefined;
}> = (props) => {
  function primaryLabel(): string {
    return match(props.mode)
      .with({ kind: "value" }, () => "Submit")
      .with({ kind: "filter" }, () => {
        const h = props.highlighted;
        if (!h) return "";
        if (isDrillable(h)) return "Open";
        // Terminal / host root rows switch context; plain commands run.
        if (h.row?.kind === "terminal" || h.row?.kind === "host")
          return "Switch";
        return "Run";
      })
      .exhaustive();
  }
  return (
    <div
      data-testid="palette-action-bar"
      class="flex items-center justify-between gap-3 px-5 py-2 border-t border-edge/60 text-[0.7rem] text-fg-3"
    >
      <Show when={primaryLabel()}>
        {(label) => (
          <span class="flex items-center gap-1.5">
            <Kbd>⏎</Kbd>
            <span class="text-fg-2 font-medium">{label()}</span>
          </span>
        )}
      </Show>
      <Show when={props.drilled}>
        <span class="flex items-center gap-1.5 ml-auto">
          <Kbd>esc</Kbd>
          <span>Back</span>
        </span>
      </Show>
    </div>
  );
};

export default CommandPalette;

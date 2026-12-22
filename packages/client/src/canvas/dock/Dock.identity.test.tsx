// @vitest-environment happy-dom
/** Exercise the production Dock / DockList keyed loops with fresh tree objects.
 * Only the row's external services and paint are replaced; structural owners
 * (section, cluster, row) and their accessor props are the actual components. */
import { createMemo, createSignal, flush } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { expect, it, vi } from "vitest";
import type { RankedDockRow } from "./dockRowRanking";
import { buildDockTree, type DockTree } from "./dockTree";
import type { TerminalId } from "kolu-common/surface";
const fixture = vi.hoisted(() => ({
  tree: (() => undefined) as unknown as () => DockTree,
  builds: 0,
  wakes: 0,
  /** The same wakes, by row: which row's readers re-ran. */
  wakesOf: new Map<string, number>(),
  /** Runs of each row's shortcut-position readers, by the position read. A
   *  row has two on the desktop: its card's and its collapsed-rail chip's. */
  hintWakes: new Map<number, number>(),
}));
vi.mock("./useDockOrder", () => ({ useDockOrder: () => () => fixture.tree() }));
vi.mock("../../wire", () => ({ encActiveHost: () => "local" }));
vi.mock("../../persistedPref", () => ({
  persistedPref: (options: { fallback: unknown }) =>
    createSignal(options.fallback),
}));
vi.mock("../../settings/tips", () => ({ CONTEXTUAL_TIPS: {} }));
vi.mock("../../settings/useTips", () => ({
  useTips: () => ({ announceTip: () => {} }),
}));
vi.mock("../useViewPosture", () => ({
  useViewPosture: () => ({ layout: () => "tiled" }),
}));
vi.mock("../../tile/useTileStore", () => ({
  useTileStore: () => ({
    isActiveTile: () => false,
    isFocused: () => false,
    activate: () => {},
  }),
}));
vi.mock("../../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    getMetadata: () => undefined,
    setDockOrder: () => {},
    isUnread: () => false,
  }),
}));
vi.mock("../../terminal/statePipBind", () => ({
  useStatePip: () => () => ({ motion: undefined }),
}));
vi.mock("./useDockFocus", () => ({ useDockFocus: () => () => {} }));
vi.mock("./useDockReparent", () => ({ useDockReparent: () => () => {} }));
vi.mock("./useSectionAttention", () => ({
  useSectionAttention: () => () => ({
    activeIds: [],
    askingIds: [],
    unseenIds: [],
  }),
}));
vi.mock("./useDockRowDrag", () => ({
  useDockRowDrag: () => ({}),
  useDraggedRowId: () => () => null,
  useDockDropVerdict: () => () => undefined,
  dockDropContext: () => ({}),
}));
vi.mock("./NeedsYouStrip", () => ({ NeedsYouStrip: () => null }));
vi.mock("./HiddenFooter", () => ({ HiddenFooter: () => null }));
// The one reader of a row's place in the dock-wide order. It counts its own
// runs, so a test can tell a row whose position was re-read from one left
// alone. A card row carries one and so does the collapsed rail's chip for the
// same row — the rail is mounted beside the cards, hidden in cards mode.
vi.mock("./DockShortcutHint", () => ({
  DockShortcutHint: (p: { flatIndex: number }) => {
    const position = createMemo(() => {
      const at = p.flatIndex;
      fixture.hintWakes.set(at, (fixture.hintWakes.get(at) ?? 0) + 1);
      return at;
    });
    return <i data-hint={position()} />;
  },
}));
// A display row with the three facts the collapsed rail's chips read: a tree
// from the real builder has rail entries, so the rail (mounted, hidden in
// cards mode) draws one chip per row.
vi.mock("./dockRowData", () => ({
  createDockRowData: () => () => ({
    meta: {},
    info: { key: { group: "repo", label: "branch" }, repoColor: "red" },
  }),
  dockRowLabel: () => "row",
}));
vi.mock("./useDockRowBag", () => ({
  useDockRowBag:
    () => (props: { id: () => string; recencyAt: () => number | null }) => {
      fixture.builds++;
      const value = createMemo(() => {
        fixture.wakes++;
        const id = props.id();
        fixture.wakesOf.set(id, (fixture.wakesOf.get(id) ?? 0) + 1);
        return props.recencyAt();
      });
      return {
        get id() {
          return props.id();
        },
        get recency() {
          return value();
        },
      };
    },
}));
vi.mock("@kolu/solid-dockrow", () => ({
  DockSection: (p: {
    repo: string;
    children: JSX.Element;
    header: JSX.Element;
  }) => (
    <section data-repo={p.repo}>
      {p.header}
      {p.children}
    </section>
  ),
  DockCluster: (p: { label: string; children: JSX.Element }) => (
    <div data-cluster={p.label}>{p.children}</div>
  ),
  // `String(...)`: the paint stand-in writes TEXT. Solid hands a bare number
  // straight to `textContent`, and happy-dom's setter drops a falsy value — so
  // a `0` recency would leave the span empty here while a real browser shows
  // "0". The row's identity/update contract below is what this fixture pins.
  DockRow: (p: { id: string; recency: number; overlay?: JSX.Element }) => (
    <>
      <span data-row={p.id}>{String(p.recency)}</span>
      {p.overlay}
    </>
  ),
}));
vi.mock("../../dnd", () => ({
  DragDropProvider: (p: { children: JSX.Element }) => p.children,
  SortableProvider: (p: { children: JSX.Element }) => p.children,
  createSortable: () => ({
    ref: () => {},
    handleRef: () => {},
    transform: () => ({ x: 0, y: 0 }),
  }),
  createDroppable: () => ({ ref: () => {}, isActiveDroppable: () => false }),
  transformStyle: () => ({}),
}));
import Dock, { setDockMode } from "./Dock";
import { DockList } from "./DockList";
function tree(tick: number): DockTree {
  const rows = ["a", "b"].map((id) => ({
    id: id as TerminalId,
    bucket: "idle" as const,
    pip: "idle" as const,
    asking: false,
    ts: id === "a" ? tick : 0,
    subRows: [],
  }));
  return {
    groups: [
      {
        name: "repo",
        color: "red",
        clusters: [{ label: "branch", rows }],
        topRows: rows,
        allTopRows: rows,
        terminalCount: rows.length,
      },
    ],
    flatShortcutRows: rows,
    needsYou: [],
    hiddenCount: 0,
    sleepingCount: 0,
    order: [],
  } as unknown as DockTree;
}
for (const kind of ["desktop", "touch"] as const)
  it(`${kind}: holds section/cluster/row identity and does not rebuild rows on a tick`, () => {
    const [value, setValue] = createSignal(tree(0));
    fixture.tree = value;
    fixture.builds = 0;
    fixture.wakes = 0;
    const host = document.createElement("div");
    document.body.append(host);
    setDockMode("cards");
    // Solid 2 stages the mode write — flush it where a real frame would land,
    // so the dock renders in the mode this test selected.
    flush();
    const dispose = render(
      () =>
        kind === "desktop" ? (
          <Dock onCreate={() => {}} onOpenWorkspaceSearch={() => {}} />
        ) : (
          <DockList onSelect={() => {}} />
        ),
      host,
    );
    // The render's effects run on the flush after creation.
    flush();
    try {
      const section = host.querySelector("section"),
        cluster = host.querySelector("[data-cluster]"),
        rows = [...host.querySelectorAll("[data-row]")];
      expect(rows).toHaveLength(2);
      expect(section).not.toBeNull();
      if (kind === "desktop") expect(cluster).not.toBeNull();
      const builds = fixture.builds;
      setValue(tree(1));
      flush();
      expect(host.querySelector("section")).toBe(section);
      expect(host.querySelector("[data-cluster]")).toBe(cluster);
      expect([...host.querySelectorAll("[data-row]")]).toEqual(rows);
      expect(rows[0]?.textContent).toBe("1");
      expect(rows[1]?.textContent).toBe("0");
      expect(fixture.builds).toBe(builds);
      // Both accessor props are rechecked once, with no owner reconstruction.
      expect(fixture.wakes).toBe(4);
    } finally {
      dispose();
      host.remove();
    }
  });

/** A ranked row as the rank memos hand one over: an untouched tile keeps its
 *  row object from one ranking to the next. */
const ranked = (id: string, ts: number): RankedDockRow => ({
  id: id as TerminalId,
  bucket: "idle",
  pip: "idle",
  asking: false,
  ts,
  subRows: [],
});
const oneSection = () => ({ group: "repo", label: "branch", color: "red" });

// THE REAL TREE BUILDER, one row replaced. The case above hands the lists
// fresh objects for BOTH rows, which is what a rebuild used to produce for
// every row whether it changed or not. Built by the real `buildDockTree` from
// ranked rows that keep their identity, a change in one tile must leave the
// other tile's row alone: its readers do not wake at all.
for (const kind of ["desktop", "touch"] as const)
  it(`${kind}: a change in one row wakes no reader of the other`, () => {
    const a = ranked("a", 0);
    const b = ranked("b", 0);
    const [value, setValue] = createSignal(
      buildDockTree([a, b], oneSection, false),
    );
    fixture.tree = value;
    fixture.wakesOf.clear();
    fixture.hintWakes.clear();
    const host = document.createElement("div");
    document.body.append(host);
    setDockMode("cards");
    flush();
    const dispose = render(
      () =>
        kind === "desktop" ? (
          <Dock onCreate={() => {}} onOpenWorkspaceSearch={() => {}} />
        ) : (
          <DockList onSelect={() => {}} />
        ),
      host,
    );
    flush();
    try {
      const rows = [...host.querySelectorAll("[data-row]")];
      expect(rows.map((row) => row.textContent)).toEqual(["0", "0"]);
      expect(Object.fromEntries(fixture.wakesOf)).toEqual({ a: 1, b: 1 });

      setValue(buildDockTree([ranked("a", 7), b], oneSection, false));
      flush();

      expect([...host.querySelectorAll("[data-row]")]).toEqual(rows);
      expect(rows.map((row) => row.textContent)).toEqual(["7", "0"]);
      expect(Object.fromEntries(fixture.wakesOf)).toEqual({ a: 2, b: 1 });
      // The desktop rows also show a shortcut number, read from an id →
      // position map the dock rebuilds with the tree — once on the card and
      // once on the collapsed rail's chip. Row b sits where it sat, so
      // neither of its two is read again; row a's two each are.
      if (kind === "desktop")
        expect(Object.fromEntries(fixture.hintWakes)).toEqual({ 0: 4, 1: 2 });
    } finally {
      dispose();
      host.remove();
    }
  });

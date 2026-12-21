import { describe, expect, it } from "vitest";
import {
  type CurrentSelection,
  defaultSelectionIndex,
  filterAndRankPaletteItems,
  type IndexableItem,
  kindRank,
  RECENT_TERMINAL_LIMIT,
  searchCorpus,
} from "./rootIndex";

/** Each fixture command's registration order, told to the ranker BESIDE the
 *  items (`orderOf`), as the palette tells it: an item carries no order of
 *  its own. */
const ORDER = new Map<IndexableItem, number>();
const orderOf = (entry: IndexableItem): number => ORDER.get(entry) ?? 0;

function item(
  name: string,
  kind: "terminal" | "host" | "command",
  extras: Partial<IndexableItem> & {
    recencyAt?: number;
    visitedAt?: number;
    searchText?: string;
    sectionOrder?: number;
    hostKey?: string;
    terminalId?: string;
  } = {},
): IndexableItem {
  const {
    recencyAt,
    visitedAt,
    searchText,
    sectionOrder,
    description,
    hostKey,
    terminalId,
    ...rest
  } = extras;
  const made: IndexableItem = {
    name,
    description,
    row: {
      kind,
      recencyAt,
      visitedAt,
      searchText,
      hostKey,
      terminalId,
    },
    ...rest,
  };
  if (sectionOrder !== undefined) ORDER.set(made, sectionOrder);
  return made;
}

describe("kindRank", () => {
  it("orders terminals above hosts above commands", () => {
    expect(kindRank("terminal")).toBeLessThan(kindRank("host"));
    expect(kindRank("host")).toBeLessThan(kindRank("command"));
  });
});

describe("searchCorpus", () => {
  it("prefers multi-field searchText over name/description", () => {
    expect(
      searchCorpus(
        item("watch-edge", "terminal", {
          description: "intent",
          searchText: "kolu watch-edge debounce",
        }),
      ),
    ).toBe("kolu watch-edge debounce");
  });

  it("falls back to name + description for bare commands", () => {
    expect(
      searchCorpus({ name: "New terminal", description: "pick a repo" }),
    ).toBe("New terminal pick a repo");
  });
});

describe("filterAndRankPaletteItems", () => {
  const catalog: IndexableItem[] = [
    item("old-ws", "terminal", { recencyAt: 100, searchText: "kolu old-ws" }),
    item("fresh-ws", "terminal", {
      recencyAt: 500,
      searchText: "kolu fresh-ws edge",
    }),
    item("mid-ws", "terminal", {
      recencyAt: 300,
      searchText: "drishti master",
    }),
    item("extra-ws", "terminal", {
      recencyAt: 50,
      searchText: "odu venue",
    }),
    item("gpu-box", "host", { searchText: "dev@gpu-box degraded" }),
    item("local", "host", { searchText: "local connected active" }),
    item("New terminal", "command", { sectionOrder: 0 }),
    item("Toggle dock", "command", {
      sectionOrder: 2,
      description: "show or hide",
    }),
    item("Set theme", "command", { sectionOrder: 1 }),
  ];

  it("empty root: recent cap, hosts, then section-ordered commands", () => {
    const out = filterAndRankPaletteItems(catalog, {
      query: "",
      atRoot: true,
      orderOf,
    });
    const names = out.map((i) => i.name);
    // Top RECENT_TERMINAL_LIMIT terminals by recency
    expect(names.slice(0, RECENT_TERMINAL_LIMIT)).toEqual([
      "fresh-ws",
      "mid-ws",
      "old-ws",
    ]);
    // fourth workspace dropped
    expect(names).not.toContain("extra-ws");
    // hosts next
    expect(
      names.slice(RECENT_TERMINAL_LIMIT, RECENT_TERMINAL_LIMIT + 2),
    ).toEqual(["gpu-box", "local"]);
    // commands last, by the order told beside them
    expect(names.slice(RECENT_TERMINAL_LIMIT + 2)).toEqual([
      "New terminal",
      "Set theme",
      "Toggle dock",
    ]);
    // …and the very objects it was handed: ranking copies nothing, so a
    // command is the same command to whoever draws it on the next run.
    expect(out.every((ranked) => catalog.includes(ranked))).toBe(true);
  });

  it("queried root orders commands by the order told beside them", () => {
    const out = filterAndRankPaletteItems(catalog, {
      query: "e",
      atRoot: true,
      orderOf,
    });
    expect(
      out.filter((ranked) => ranked.row?.kind === "command").map((i) => i.name),
    ).toEqual(["New terminal", "Set theme", "Toggle dock"]);
  });

  it("with no order told, commands keep the list's own order", () => {
    const out = filterAndRankPaletteItems(catalog, {
      query: "",
      atRoot: true,
    });
    expect(
      out.filter((ranked) => ranked.row?.kind === "command").map((i) => i.name),
    ).toEqual(["New terminal", "Toggle dock", "Set theme"]);
  });

  it("empty-root Recent excludes the canvas-active terminal", () => {
    const withIds: IndexableItem[] = [
      item("fresh-ws", "terminal", {
        recencyAt: 500,
        hostKey: "local",
        terminalId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
      item("mid-ws", "terminal", {
        recencyAt: 300,
        hostKey: "local",
        terminalId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
      item("old-ws", "terminal", {
        recencyAt: 100,
        hostKey: "local",
        terminalId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
      item("local", "host", { searchText: "local" }),
    ];
    const out = filterAndRankPaletteItems(withIds, {
      query: "",
      atRoot: true,
      current: {
        hostKey: "local",
        terminalId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      },
    });
    const names = out
      .filter((i) => i.row?.kind === "terminal")
      .map((i) => i.name);
    // Active (freshest) omitted; previous visits remain and fill Recent.
    expect(names).toEqual(["mid-ws", "old-ws"]);
    expect(names[0]).toBe("mid-ws");
  });

  it("queried root still includes the active terminal", () => {
    const withIds: IndexableItem[] = [
      item("fresh-ws", "terminal", {
        recencyAt: 500,
        searchText: "fresh edge",
        hostKey: "local",
        terminalId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
      item("mid-ws", "terminal", {
        recencyAt: 300,
        searchText: "mid other",
        hostKey: "local",
        terminalId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
    ];
    const out = filterAndRankPaletteItems(withIds, {
      query: "edge",
      atRoot: true,
      current: {
        hostKey: "local",
        terminalId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      },
    });
    expect(out.map((i) => i.name)).toEqual(["fresh-ws"]);
  });

  it("queried root: AND-token match + kind rank + workspace recency", () => {
    const out = filterAndRankPaletteItems(catalog, {
      query: "edge",
      atRoot: true,
    });
    // only fresh-ws has "edge" in corpus
    expect(out.map((i) => i.name)).toEqual(["fresh-ws"]);
  });

  it("queried root ranks workspace hits above host hits above commands", () => {
    // "k" matches nothing useful — use tokens that hit all three kinds
    const mixed: IndexableItem[] = [
      item("Toggle dock", "command", {
        sectionOrder: 0,
        searchText: "toggle dock panel",
      }),
      item("builder", "host", { searchText: "srid@builder connected" }),
      item("ws-a", "terminal", {
        recencyAt: 10,
        searchText: "kolu builder branch",
      }),
      item("ws-b", "terminal", {
        recencyAt: 99,
        searchText: "odu builder venue",
      }),
    ];
    const out = filterAndRankPaletteItems(mixed, {
      query: "builder",
      atRoot: true,
    });
    expect(out.map((i) => i.name)).toEqual([
      "ws-b", // more recent workspace first
      "ws-a",
      "builder",
      // command has no "builder"
    ]);
  });

  it("AND-token requires every token", () => {
    const out = filterAndRankPaletteItems(catalog, {
      query: "kolu missing",
      atRoot: true,
    });
    expect(out).toEqual([]);
  });

  it("drill-in preserves registration order (no kind re-rank)", () => {
    const cmds: IndexableItem[] = [
      item("b-cmd", "command", { sectionOrder: 1 }),
      item("a-cmd", "command", { sectionOrder: 0 }),
    ];
    const out = filterAndRankPaletteItems(cmds, {
      query: "",
      atRoot: false,
      orderOf,
    });
    // no re-sort by the told order when not at root
    expect(out.map((i) => i.name)).toEqual(["b-cmd", "a-cmd"]);
  });

  it("drill-in still filters by tokens", () => {
    const cmds: IndexableItem[] = [
      { name: "Set theme", description: "colors" },
      { name: "New terminal", description: "spawn" },
    ];
    const out = filterAndRankPaletteItems(cmds, {
      query: "theme",
      atRoot: false,
    });
    expect(out.map((i) => i.name)).toEqual(["Set theme"]);
  });
});

describe("defaultSelectionIndex", () => {
  const TID_A = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const TID_B = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const onLocalTerminal = (terminalId: string): CurrentSelection => ({
    hostKey: "local",
    terminalId,
  });
  const onHost = (hostKey: string): CurrentSelection => ({
    hostKey,
    terminalId: null,
  });

  it("lands on the first row of a plain, rankless command list", () => {
    const cmds: IndexableItem[] = [
      { name: "New terminal" },
      { name: "Set theme" },
    ];
    expect(defaultSelectionIndex(cmds, onHost("local"), "")).toBe(0);
  });

  it("returns 0 for an empty list", () => {
    expect(defaultSelectionIndex([], onHost("local"), "")).toBe(0);
  });

  // The typed-query clause is half the rule the user experiences, and it lives
  // HERE, not at the call site: the module owns "where does the highlight land"
  // whole, so a caller cannot hold half of it.
  it("lands on the top match whenever a query is typed", () => {
    const rows: IndexableItem[] = [
      item("gpu-box", "host", { visitedAt: 10, hostKey: "remote:gpu-box" }),
      item("builder", "host", { visitedAt: 900, hostKey: "remote:builder" }),
    ];
    // Recency would pick row 1; a typed query means the ranker's top match wins.
    expect(defaultSelectionIndex(rows, onHost("local"), "b")).toBe(0);
    // Whitespace is not a query.
    expect(defaultSelectionIndex(rows, onHost("local"), "  ")).toBe(1);
  });

  // ⌘K root: the active tile is already dropped from Recent upstream, so the
  // rank-ordered first row IS the previous visit — the highlight stays put.
  it("keeps ⌘K's root list on its first (most recent) terminal row", () => {
    const rows: IndexableItem[] = [
      item("prev-visit", "terminal", {
        visitedAt: 500,
        hostKey: "local",
        terminalId: TID_A,
      }),
      item("older", "terminal", {
        visitedAt: 300,
        hostKey: "local",
        terminalId: TID_B,
      }),
      item("local", "host", { visitedAt: 2, hostKey: "local" }),
      item("Toggle dock", "command"),
    ];
    expect(
      defaultSelectionIndex(
        rows,
        onLocalTerminal("cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
        "",
      ),
    ).toBe(0);
  });

  // THE #2141 guard, and the one test that was red before it. Warmth and your
  // trail are made to DISAGREE here — a background agent is the warmest row in
  // the list, and a terminal you actually came from is the one you last
  // visited. When the highlight read warmth, ⌘K → Enter went to the chatty
  // stranger; the toggle only worked while nothing else was running, which is
  // not when anyone needs it.
  it("a chatty terminal you have never visited does not steal the highlight", () => {
    const rows: IndexableItem[] = [
      item("active", "terminal", {
        recencyAt: 500,
        visitedAt: 500,
        hostKey: "local",
        terminalId: TID_A,
      }),
      // Loudest row in the list, and you have never once opened it.
      item("chatty-stranger", "terminal", {
        recencyAt: 9_000_000,
        visitedAt: 0,
        hostKey: "local",
        terminalId: TID_B,
      }),
      // Quiet, but it is where you came from.
      item("came-from", "terminal", {
        recencyAt: 400,
        visitedAt: 400,
        hostKey: "local",
        terminalId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
    ];
    const idx = defaultSelectionIndex(rows, onLocalTerminal(TID_A), "");
    expect(rows[idx]?.name).toBe("came-from");
  });

  // The test above hands `defaultSelectionIndex` a list built by hand, so it
  // proves the RULE and nothing about the list the rule is given. At empty root
  // that list is capped at RECENT_TERMINAL_LIMIT by a DIFFERENT key (warmth),
  // and a cap on another key can defeat the rule without touching it: three
  // background agents printing after you outrank the terminal you came from,
  // it is sliced out, every survivor ties at `visitedAt: 0`, and Enter lands on
  // the loudest stranger. Compose the two exactly as the palette does.
  it("the Recent cap cannot evict the row ⌘K → Enter is meant to reach", () => {
    const rows: IndexableItem[] = [
      item("active", "terminal", {
        recencyAt: 500,
        visitedAt: 500,
        hostKey: "local",
        terminalId: TID_A,
      }),
      item("came-from", "terminal", {
        recencyAt: 400,
        visitedAt: 400,
        hostKey: "local",
        terminalId: TID_B,
      }),
      // Three strangers, every one warmer than where you came from.
      ...[1, 2, 3].map((n) =>
        item(`chatty-${n}`, "terminal", {
          recencyAt: 9_000_000 + n,
          visitedAt: 0,
          hostKey: "local",
          terminalId: `dddddddd-bbbb-4ccc-8ddd-00000000000${n}`,
        }),
      ),
    ];
    const ranked = filterAndRankPaletteItems(rows, {
      query: "",
      atRoot: true,
      current: onLocalTerminal(TID_A),
    });
    const names = ranked.map((i) => i.name);
    // The band is still RECENT_TERMINAL_LIMIT rows and still warmth-ordered —
    // it just cannot drop the one row the highlight has a claim on.
    expect(names).toHaveLength(RECENT_TERMINAL_LIMIT);
    expect(names).toContain("came-from");
    expect(names).not.toContain("active");
    const idx = defaultSelectionIndex(ranked, onLocalTerminal(TID_A), "");
    expect(ranked[idx]?.name).toBe("came-from");
  });

  it("reserves nothing when no candidate has a visit behind it", () => {
    const rows: IndexableItem[] = [1, 2, 3, 4].map((n) =>
      item(`fresh-${n}`, "terminal", {
        recencyAt: n * 100,
        visitedAt: 0,
        hostKey: "local",
        terminalId: `eeeeeeee-bbbb-4ccc-8ddd-00000000000${n}`,
      }),
    );
    const ranked = filterAndRankPaletteItems(rows, {
      query: "",
      atRoot: true,
      current: { hostKey: "local", terminalId: null },
    });
    // Plain top-N by warmth — a fresh tab has no trail to protect.
    expect(ranked.map((i) => i.name)).toEqual([
      "fresh-4",
      "fresh-3",
      "fresh-2",
    ]);
  });

  // The seat and the highlight share ONE argmax (`toggleTarget`). The guard
  // that used to live only in `defaultSelectionIndex` — "never the row you are
  // already on" — is the one the band leaned on its CALLER to have applied
  // upstream. Hand the band a list that still contains the active tile and the
  // two answers must still be the same row: the band must not spend its
  // reserved seat on the row the highlight is required to skip.
  it("the reserved seat is never spent on the row the highlight must skip", () => {
    const rows: IndexableItem[] = [
      // Warmest visit in the list, and the tile you are ON.
      item("active", "terminal", {
        recencyAt: 0,
        visitedAt: 900,
        hostKey: "local",
        terminalId: TID_A,
      }),
      item("came-from", "terminal", {
        recencyAt: 0,
        visitedAt: 400,
        hostKey: "local",
        terminalId: TID_B,
      }),
      ...[1, 2, 3].map((n) =>
        item(`chatty-${n}`, "terminal", {
          recencyAt: 9_000_000 + n,
          visitedAt: 0,
          hostKey: "local",
          terminalId: `ffffffff-bbbb-4ccc-8ddd-00000000000${n}`,
        }),
      ),
    ];
    const ranked = filterAndRankPaletteItems(rows, {
      query: "",
      atRoot: true,
      current: onLocalTerminal(TID_A),
    });
    expect(ranked).toHaveLength(RECENT_TERMINAL_LIMIT);
    expect(ranked.map((i) => i.name)).toContain("came-from");
    const idx = defaultSelectionIndex(ranked, onLocalTerminal(TID_A), "");
    expect(ranked[idx]?.name).toBe("came-from");
  });

  // ⌘⇧K browse lists every terminal INCLUDING the active one, in host order —
  // the rule skips it and picks the most recently visited of the rest.
  it("skips the active terminal in a list that still contains it", () => {
    const rows: IndexableItem[] = [
      item("active", "terminal", {
        visitedAt: 900,
        hostKey: "local",
        terminalId: TID_A,
      }),
      item("stale", "terminal", {
        visitedAt: 100,
        hostKey: "local",
        terminalId: TID_B,
      }),
      item("prev-visit", "terminal", {
        visitedAt: 700,
        hostKey: "local",
        terminalId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
    ];
    expect(defaultSelectionIndex(rows, onLocalTerminal(TID_A), "")).toBe(2);
  });

  // ⌘⇧H: pool order in the list, switch trail in `visitedAt`. Enter toggles back.
  it("lands on the previously-visited host, not the first or the active one", () => {
    const hosts: IndexableItem[] = [
      item("local", "host", { visitedAt: 1, hostKey: "local" }),
      item("gpu-box", "host", { visitedAt: 3, hostKey: "remote:gpu-box" }),
      item("builder", "host", { visitedAt: 2, hostKey: "remote:builder" }),
    ];
    expect(defaultSelectionIndex(hosts, onHost("remote:gpu-box"), "")).toBe(2);
  });

  it("falls back to the first host when the trail has never seen the others", () => {
    const hosts: IndexableItem[] = [
      item("local", "host", { visitedAt: 1, hostKey: "local" }),
      item("gpu-box", "host", { visitedAt: 0, hostKey: "remote:gpu-box" }),
      item("builder", "host", { visitedAt: 0, hostKey: "remote:builder" }),
    ];
    expect(defaultSelectionIndex(hosts, onHost("local"), "")).toBe(1);
  });

  it("keeps the highlight on the sole row when every other row is the current one", () => {
    const hosts: IndexableItem[] = [
      item("local", "host", { visitedAt: 5, hostKey: "local" }),
    ];
    expect(defaultSelectionIndex(hosts, onHost("local"), "")).toBe(0);
  });

  // The root list leads with hosts exactly when Recent is empty — one terminal
  // open, or none. There is no terminal to toggle to, so ⌘K → Enter falls
  // through to "the host you came from", which beats the alternative it
  // replaced: a hard-coded row 0, i.e. whichever machine the pool happens to
  // list first (sometimes the active one, a no-op; sometimes an arbitrary
  // other). Pinned so the fall-through stays a decision, not an accident.
  it("falls through to the previous HOST at root when Recent is empty", () => {
    const rows: IndexableItem[] = [
      item("local", "host", { visitedAt: 3, hostKey: "local" }),
      item("gpu-box", "host", { visitedAt: 1, hostKey: "remote:gpu-box" }),
      item("builder", "host", { visitedAt: 2, hostKey: "remote:builder" }),
      item("Toggle dock", "command"),
    ];
    expect(defaultSelectionIndex(rows, onHost("local"), "")).toBe(2);
  });

  // KIND-SCOPING, not unit safety: both trails stamp `visitedAt` in
  // milliseconds, so the two numbers are perfectly comparable. The rule confines
  // the highlight to the leading kind because a terminal-led list is a TERMINAL
  // switcher — Enter must toggle tiles, never silently hop machines.
  it("keeps a terminal-led list's highlight on a terminal row", () => {
    const rows: IndexableItem[] = [
      item("prev-visit", "terminal", {
        visitedAt: 5,
        hostKey: "local",
        terminalId: TID_A,
      }),
      item("gpu-box", "host", {
        visitedAt: 999_999,
        hostKey: "remote:gpu-box",
      }),
    ];
    const idx = defaultSelectionIndex(rows, onLocalTerminal(TID_B), "");
    expect(idx).toBe(0);
    expect(rows[idx]?.row?.kind).toBe("terminal");
  });

  // The leading kind is not a property of the argument — it is what
  // `filterAndRankPaletteItems` (i.e. `kindRank`) put first. Compose the two in
  // the order the palette runs them so a kindRank reorder can never silently
  // turn ⌘K → Enter into a host switch.
  it("takes its leading kind from the ranker, not from raw rank magnitude", () => {
    const rows: IndexableItem[] = [
      item("local", "host", { visitedAt: 3, hostKey: "local" }),
      item("gpu-box", "host", { visitedAt: 2, hostKey: "remote:gpu-box" }),
      item("prev-visit", "terminal", {
        visitedAt: 1,
        hostKey: "local",
        terminalId: TID_B,
      }),
      item("active", "terminal", {
        visitedAt: 900,
        hostKey: "local",
        terminalId: TID_A,
      }),
    ];
    const ranked = filterAndRankPaletteItems(rows, {
      query: "",
      atRoot: true,
      current: onLocalTerminal(TID_A),
    });
    const idx = defaultSelectionIndex(ranked, onLocalTerminal(TID_A), "");
    // Terminals lead (kindRank), so the highlight is a TERMINAL even though a
    // host row carries a larger raw visit stamp.
    expect(ranked[idx]?.row?.kind).toBe("terminal");
    expect(ranked[idx]?.name).toBe("prev-visit");
  });
});

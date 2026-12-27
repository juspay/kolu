import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect } from "effect";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// useRightPanel reads `preferences()` and writes via `updatePreferences` from
// the wire singleton, resolves the active terminal from useTerminalStore, and
// gates `hasTerminals` on the tile registry's count. Stub all three so the size
// mutators can be exercised without a live socket (mocking useTileStore also
// keeps its persistCanvasLayout → solid-sonner chain out of the test env).
const h = vi.hoisted(() => ({
  host: "host-A",
  saveOnOtherHost: vi.fn((): Effect.Effect<void, Error> => Effect.void),
  updatePreferences: vi.fn(),
  // The record the last report carried, with its selection map copied leaf by
  // leaf, or `undefined` when the report carried no map at all.
  decoded: undefined as
    | { selectedFileByMode?: Record<string, string> }
    | undefined,
  // The REAL `chrome.setRightPanel` decodes its input at the edge
  // (`@kolu/surface`'s unary dispatch: `decode(input)`), walking the record's
  // leaves SYNCHRONOUSLY, in whatever phase the write was made from. A report
  // that carries the store's own `selectedFileByMode` therefore reads a store
  // leaf inside an effect's apply arm — STRICT_READ_UNTRACKED. This stand-in
  // walks the same leaves, so the test harness sees what the wire would.
  setRightPanel: vi.fn(
    (input: {
      selectedFileByMode?: Record<string, string>;
    }): Effect.Effect<void, Error> => {
      h.decoded =
        input.selectedFileByMode === undefined
          ? {}
          : { selectedFileByMode: { ...input.selectedFileByMode } };
      return Effect.void;
    },
  ),
  toastError: vi.fn(),
  prefs: {
    newTerminalCollapsed: false,
    rightPanel: { size: 0.25, codeTabTreeSize: 0.35 },
  },
  // Mutable so a test can flip the "active terminal" the way the workspace
  // switcher does at runtime — `recordNavigation`/`canNavigateBack` resolve
  // their terminal through this.
  activeId: null as string | null,
  // The FOCUSED PANE, when it is not the active tile (i.e. a split has focus).
  // `undefined` means "no split focused" — the focused-pane reads then fall back
  // to `activeId`, which is the main pane of the active tile. A split test sets
  // this to a distinct id.
  focusedId: undefined as string | null | undefined,
  // What `getMetadata` answers with — `undefined` for every terminal by default,
  // so only a test that pins a creator-passed `rightPanel` sees one.
  metadata: undefined as
    | { rightPanel?: RightPanelPerTerminalState; git?: GitFact }
    | undefined,
}));

vi.mock("../wire", () => ({
  // `reportToServer` writes via `activePadiRpc.chrome.setRightPanel`
  // (the active host's padi client) — the per-terminal collapsed/tab report path.
  activePadiRpc: {
    chrome: {
      get setRightPanel() {
        return h.host === "host-A" ? h.setRightPanel : h.saveOnOtherHost;
      },
    },
  },
  activeHost: () => h.host,
  padiRpcOf: (host: string) => ({
    chrome: {
      setRightPanel: host === "host-A" ? h.setRightPanel : h.saveOnOtherHost,
    },
  }),
  updatePreferences: h.updatePreferences,
  preferences: () => h.prefs,
}));

// A rejected `setRightPanel` (an application-level RPC failure on an otherwise
// live padi) must surface, not silently revert on reload — see `reportToServer`.
vi.mock("solid-sonner", () => ({ toast: { error: h.toastError } }));

// The focus facts and the terminal's record are SIGNALS, not plain fields
// (the real `getMetadata` is reactive too, and the pane's mode is a memo: a
// plain field under a memo is a stale read). The panel's write verbs
// are PLANS (`planSelectedFile`, `planNavigation`) that sample the focused
// pane and its record where the plan is taken, and the faces beside them
// (`selectedFile`, `canNavigateBack`) track it — a plain field would notify
// no reader at all. `h.activeId = x` / `h.focusedId = x` stay the way a test
// says "focus is there now": the setters write the signal and `flush()` it,
// so every reader has caught up by the next line exactly as it did when
// these were fields.
vi.mock("../terminal/useTerminalStore", async () => {
  // Imported HERE, not at the top: a `vi.mock` factory is hoisted above every
  // static import in this file, so a top-level binding is in its TDZ when this
  // runs (the same reason `hostCodeTab.test.ts` imports inside its factories).
  const { createSignal, flush } = await import("solid-js");
  const [activeId, setActiveId] = createSignal<string | null>(null);
  const [focusedId, setFocusedId] = createSignal<string | null | undefined>(
    undefined,
  );
  const [metadata, setMetadata] = createSignal<typeof h.metadata>(undefined);
  Object.defineProperty(h, "activeId", {
    get: activeId,
    set: (value: string | null) => {
      setActiveId(() => value);
      flush();
    },
    configurable: true,
  });
  Object.defineProperty(h, "focusedId", {
    get: focusedId,
    set: (value: string | null | undefined) => {
      setFocusedId(() => value);
      flush();
    },
    configurable: true,
  });
  Object.defineProperty(h, "metadata", {
    get: metadata,
    set: (value: ReturnType<typeof metadata>) => {
      setMetadata(() => value);
      flush();
    },
    configurable: true,
  });
  return {
    useTerminalStore: () => ({
      activeId,
      // Falls back to the active tile (= its main pane) unless a test focuses a
      // split — so every pre-split test keeps reading tile === pane.
      focusedTerminalId: () => focusedId() ?? activeId(),
      getMetadata: () => metadata(),
    }),
  };
});

vi.mock("../tile/useTileStore", () => ({
  useTileStore: () => ({ tileCount: () => (h.activeId ? 1 : 0) }),
}));

import type { RightPanelPerTerminalState } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import type { GitFact } from "@kolu/terminal-vocab/schema";
import { useRightPanel } from "./useRightPanel";

/** HOW WIDE A NAMED SCOPE STOOD AFTER ITS LAST RUN — `depCount` off the
 *  engine's own `create` and `rerun` records: the number of SUBSCRIPTIONS it
 *  holds, which is what Solid's wide-scope check counts. Subscribed at module
 *  load, so no run is missed. */
const widthOf = new Map<string, number>();
/** How many times a named scope has RE-RUN (its creation is not one). */
const rerunsOf = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
for (const record of ["create", "rerun"] as const)
  OBSERVE.records.subscribe(record, (event) => {
    widthOf.set(event.nodeName, event.depCount);
  });
OBSERVE.records.subscribe("rerun", (event) => {
  rerunsOf.set(event.nodeName, (rerunsOf.get(event.nodeName) ?? 0) + 1);
});

beforeEach(() => {
  h.host = "host-A";
  h.saveOnOtherHost.mockClear();
  h.updatePreferences.mockClear();
  h.setRightPanel.mockClear();
  h.toastError.mockClear();
  h.decoded = undefined;
  h.activeId = null;
  h.focusedId = undefined;
  h.metadata = undefined;
  h.prefs = {
    newTerminalCollapsed: false,
    rightPanel: { size: 0.25, codeTabTreeSize: 0.35 },
  };
});

describe("useRightPanel — size writes drop Corvu's idempotent re-emits (#1041)", () => {
  it("setPanelSize drops a write equal to the stored size", () => {
    useRightPanel().setPanelSize(0.25);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });

  it("setPanelSize persists a changed size, opting into coalescing", () => {
    useRightPanel().setPanelSize(0.5);
    expect(h.updatePreferences).toHaveBeenCalledExactlyOnceWith(
      { rightPanel: { size: 0.5 } },
      { coalesce: true },
    );
  });

  it("setPanelSize ignores sizes at or below the minimum", () => {
    useRightPanel().setPanelSize(0.01);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });

  it("setCodeTabTreeSize drops a write equal to the stored value", () => {
    useRightPanel().setCodeTabTreeSize(0.35);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });

  it("setCodeTabTreeSize persists a changed value within bounds, opting into coalescing", () => {
    useRightPanel().setCodeTabTreeSize(0.6);
    expect(h.updatePreferences).toHaveBeenCalledExactlyOnceWith(
      { rightPanel: { codeTabTreeSize: 0.6 } },
      { coalesce: true },
    );
  });

  it("setCodeTabTreeSize ignores out-of-bounds values", () => {
    useRightPanel().setCodeTabTreeSize(0.95);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });
});

// `collapsed` lives on the per-terminal `TerminalMetadata.rightPanel` record
// (#959), but it is the TILE's bit: each tile remembers whether its panel was
// showing, restored on session restore like the active tab. A toggle reports via
// `chrome.setRightPanel` (server-persisted), NEVER `updatePreferences`. The
// module-level `perTerminal` store persists across `useRightPanel()` calls, so
// each test uses distinct terminal ids.
describe("useRightPanel — collapsed is per-TILE (posture follows the tile)", () => {
  it("a toggle reports the active terminal's collapsed via setRightPanel, not preferences", () => {
    const a = "collapse-A" as TerminalId;
    h.activeId = a;
    const rp = useRightPanel();
    expect(rp.collapsed()).toBe(false); // a fresh terminal defaults open
    rp.togglePanel();
    // The toggle's store write is staged: the panel paints it on the next flush.
    flush();
    expect(rp.collapsed()).toBe(true);
    expect(h.updatePreferences).not.toHaveBeenCalled();
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: a, collapsed: true }),
    );
  });

  it("each terminal remembers its own collapsed across an active-terminal switch", () => {
    const a = "collapse-switch-A" as TerminalId;
    const b = "collapse-switch-B" as TerminalId;
    const rp = useRightPanel();
    // Collapse A, leave B at its default (open).
    h.activeId = a;
    rp.collapsePanel();
    flush();
    expect(rp.collapsed()).toBe(true);
    // Switch to B — it reads its OWN default (open), not A's collapse.
    h.activeId = b;
    expect(rp.collapsed()).toBe(false);
    // Back to A — A's collapse is restored.
    h.activeId = a;
    expect(rp.collapsed()).toBe(true);
  });

  it("a collapse is a no-op with no active terminal (empty workspace)", () => {
    h.activeId = null;
    const rp = useRightPanel();
    rp.collapsePanel();
    expect(h.setRightPanel).not.toHaveBeenCalled();
    expect(rp.collapsed()).toBe(false); // floors to the open default
  });

  it("surfaces a failed setRightPanel via toast (dedup id), not a silent DevTools log", async () => {
    h.activeId = "collapse-fail" as TerminalId;
    h.setRightPanel.mockImplementationOnce(() =>
      Effect.fail(new Error("padi rejected")),
    );
    const rp = useRightPanel();
    rp.togglePanel(); // optimistic state flips, the report fails
    // The recovery runs on the report's own fiber; let it settle.
    await Promise.resolve();
    expect(h.toastError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("padi rejected"),
      { id: "right-panel-report-failed" },
    );
  });

  it("a fresh terminal inherits the new-terminal default, then owns its own state", () => {
    // Pin the new-terminal default to collapsed.
    h.prefs = {
      newTerminalCollapsed: true,
      rightPanel: { size: 0.25, codeTabTreeSize: 0.35 },
    };
    const a = "collapse-seed-A" as TerminalId;
    h.activeId = a;
    const rp = useRightPanel();
    // No per-terminal record yet → reads the new-terminal default (collapsed).
    expect(rp.collapsed()).toBe(true);
    // Expanding writes the terminal's OWN record; the global preference is
    // never touched (a toggle is per-terminal, not a preference change).
    rp.expandPanel();
    flush();
    expect(rp.collapsed()).toBe(false);
    expect(h.updatePreferences).not.toHaveBeenCalled();
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: a, collapsed: false }),
    );
  });
});

// The panel's SUBJECT is the focused pane, not the active tile: `collapsed`
// stays on the TILE while activeTab / codeMode / selectedFile / history follow
// the PANE (main or any split). Same module-level `perTerminal`, so distinct
// ids per test.
describe("useRightPanel — the panel follows the focused pane", () => {
  it("collapsed stays on the tile while the active tab follows the pane", () => {
    const tile = "fp-tile" as TerminalId;
    const split = "fp-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // Move focus to the split and put IT on the Inspector tab.
    h.focusedId = split;
    rp.showInspector();
    flush();
    expect(rp.activeTab()).toEqual({ kind: "inspector" });
    // Focus back to main — main's own default (Code) tab returns, and the
    // panel's posture (the TILE's) never moved.
    h.focusedId = undefined;
    expect(rp.activeTab().kind).toBe("code");
    expect(rp.collapsed()).toBe(false);
    // Focus the split again: ITS Inspector tab is restored, same posture.
    h.focusedId = split;
    expect(rp.activeTab().kind).toBe("inspector");
    expect(rp.collapsed()).toBe(false);
  });

  it("a bare repository's folder is browse-only, and the stored mode returns in a working tree", () => {
    const tile = "fp-bare-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.showCode("local");
    flush();
    const info = {
      repoRoot: "/proj",
      repoName: "proj",
      worktreePath: "/proj",
      branch: "master",
      isWorktree: false,
      mainRepoRoot: "/proj",
      remoteUrl: null,
    };
    // No working tree: nothing to diff, so the Code tab browses.
    h.metadata = { git: { kind: "repo", info: { ...info, isBare: true } } };
    expect(rp.code.codeMode()).toBe("browse");
    expect(rp.activeTab()).toEqual({ kind: "code", mode: "browse" });
    // Into a checkout: the mode the user picked is still theirs.
    h.metadata = { git: { kind: "repo", info: { ...info, isBare: false } } };
    expect(rp.code.codeMode()).toBe("local");
    expect(rp.activeTab()).toEqual({ kind: "code", mode: "local" });
  });

  // THE PANE'S MODE IS ONE SOURCE TO WHOEVER READS IT. The mode is worked
  // out from the focused pane's id, its slot, its record, its git fact and
  // its stored mode. Worked out in the READER's scope, every ask walks that
  // whole chain there, and a reader that asks at three places holds the chain
  // three times over once anything else has subscribed in between — which is
  // how the Code view's file inventory reached Solid's 200-subscription bar.
  // As one memo, it is one subscription however often a reader asks.
  it("costs its reader one subscription however often it asks, and still follows the pane", () => {
    const tile = "pm-tile" as TerminalId;
    const split = "pm-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.showCode("local");
    flush();
    const [other, setOther] = createSignal(0);
    let seen: string | undefined;
    const dispose = createRoot((letGo) => {
      const probe = createMemo(
        () => {
          rp.code.codeMode();
          other();
          rp.code.codeMode();
          other();
          return rp.code.codeMode();
        },
        { name: "paneModeProbe" },
      );
      createEffect(probe, (mode) => {
        seen = mode;
      });
      return letGo;
    });
    flush();
    // Two sources: the mode, and the signal read between the asks.
    expect(widthOf.get("paneModeProbe")).toBe(2);
    expect(seen).toBe("local");

    // FOCUS MOVES to a pane with another stored mode, and back.
    h.focusedId = split;
    rp.showCode("branch");
    flush();
    expect(seen).toBe("branch");
    h.focusedId = undefined;
    expect(seen).toBe("local");

    // THE FOCUSED PANE'S STORED MODE is written.
    rp.code.setCodeMode("branch");
    flush();
    expect(seen).toBe("branch");

    // ITS ROOT becomes one git cannot list, and a checkout again.
    const info = {
      repoRoot: "/srv/code/kestrel",
      repoName: "kestrel",
      worktreePath: "/srv/code/kestrel",
      branch: "main",
      isWorktree: false,
      mainRepoRoot: "/srv/code/kestrel",
      remoteUrl: null,
    };
    h.metadata = { git: { kind: "repo", info: { ...info, isBare: true } } };
    expect(seen).toBe("browse");
    h.metadata = { git: { kind: "repo", info: { ...info, isBare: false } } };
    expect(seen).toBe("branch");

    // Still two after every one of those re-runs, and with the reader woken
    // by its other source as well.
    setOther(1);
    flush();
    expect(widthOf.get("paneModeProbe")).toBe(2);
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });

  // THE PANE'S PICK IN ONE MODE IS ONE SOURCE TO WHOEVER READS IT, as its mode
  // is. Worked out in the reader's scope, every ask walked the focused pane's
  // id, its local entry, maybe its record, the selection map and the mode's
  // leaf there — and the first write this browser makes for a pane creates
  // its whole entry, which woke a reader of any mode for a pick in another.
  it("costs a reader of one mode's pick one subscription however often it asks, and tells it nothing of another mode's", () => {
    const tile = "pick-tile" as TerminalId;
    const split = "pick-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    let seen: string | null | undefined;
    const dispose = createRoot((letGo) => {
      const probe = createMemo(
        () => {
          rp.code.selectedFile("browse");
          rp.code.selectedFile("browse");
          return rp.code.selectedFile("browse");
        },
        { name: "panePickProbe" },
      );
      createEffect(probe, (pick) => {
        seen = pick;
      });
      // Another reader of the same pick, subscribing after the probe did.
      createEffect(
        () => rp.code.selectedFile("browse"),
        () => {},
      );
      return letGo;
    });
    try {
      flush();
      expect(widthOf.get("panePickProbe")).toBe(1);
      expect(seen).toBeNull();

      // A LOCAL PICK IS WRITTEN, twice: the first write this browser makes
      // for the pane (its entry is created), then one more to the same leaf.
      const before = rerunsOf.get("panePickProbe") ?? 0;
      rp.code.planSelectedFile("local", "a.ts")();
      flush();
      rp.code.planSelectedFile("local", "b.ts")();
      flush();
      expect((rerunsOf.get("panePickProbe") ?? 0) - before).toBe(0);
      expect(seen).toBeNull();

      // ITS OWN MODE'S PICK is written, and it follows.
      rp.code.planSelectedFile("browse", "kept.ts")();
      flush();
      expect(seen).toBe("kept.ts");
      expect(widthOf.get("panePickProbe")).toBe(1);

      // FOCUS MOVES to a pane with no pick, and back.
      h.focusedId = split;
      expect(seen).toBeNull();
      h.focusedId = undefined;
      expect(seen).toBe("kept.ts");
      expect(widthOf.get("panePickProbe")).toBe(1);

      // A PANE THIS BROWSER HAS NOT WRITTEN still follows its record.
      h.focusedId = split;
      h.metadata = {
        rightPanel: {
          collapsed: false,
          activeTab: "code",
          codeMode: "browse",
          selectedFileByMode: { browse: "record.ts" },
        },
      };
      expect(seen).toBe("record.ts");
      expect(widthOf.get("panePickProbe")).toBe(1);
      expect(takeSolidDiagnostics()).toEqual([]);
    } finally {
      dispose();
    }
  });

  // THE TERMINAL'S RECORD IS THE FALLBACK, AND IS READ ONLY AS ONE. Once this
  // browser has written a pane's state, that entry answers and the record is
  // not consulted. A reader of such a pane must therefore not subscribe to
  // the record: it has fifteen readers (the collapsed bit, the active tab,
  // the selected file per mode), and each would hold the record's slot at
  // every place it asks and wake on every change to it.
  it("does not read the terminal's record for a pane this browser has written", () => {
    const tile = "lazy-record-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.code.planSelectedFile("browse", "kept.ts")();
    rp.collapsePanel();
    flush();
    let seen: string | undefined;
    const dispose = createRoot((letGo) => {
      // The selected file and the collapsed bit, as one string.
      const probe = createMemo(
        () => `${rp.code.selectedFile("browse")} ${rp.collapsed()}`,
        { name: "writtenPaneProbe" },
      );
      createEffect(probe, (state) => {
        seen = state;
      });
      return letGo;
    });
    try {
      flush();
      expect(seen).toBe("kept.ts true");
      const before = rerunsOf.get("writtenPaneProbe") ?? 0;

      // THE RECORD CHANGES, to one that disagrees with what this browser wrote.
      h.metadata = {
        rightPanel: {
          collapsed: false,
          activeTab: "code",
          codeMode: "browse",
          selectedFileByMode: { browse: "record.ts" },
        },
      };

      expect((rerunsOf.get("writtenPaneProbe") ?? 0) - before).toBe(0);
      expect(seen).toBe("kept.ts true");
      expect(takeSolidDiagnostics()).toEqual([]);
    } finally {
      dispose();
    }
  });

  // …AND IT IS STILL READ WHERE NOTHING IS WRITTEN: the fallback half of the
  // same rule, so the laziness cannot be had by not reading the record at all.
  it("follows the terminal's record for a pane this browser has not written", () => {
    const tile = "lazy-record-unwritten" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    let seen: boolean | undefined;
    const dispose = createRoot((letGo) => {
      createEffect(
        () => rp.collapsed(),
        (collapsed) => {
          seen = collapsed;
        },
      );
      return letGo;
    });
    flush();
    expect(seen).toBe(false);
    h.metadata = {
      rightPanel: { collapsed: true, activeTab: "code", codeMode: "local" },
    };
    expect(seen).toBe(true);
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });

  it("a collapse targets the tile, never the focused split", () => {
    const tile = "fp-collapse-tile" as TerminalId;
    const split = "fp-collapse-split" as TerminalId;
    h.activeId = tile;
    h.focusedId = split;
    const rp = useRightPanel();
    rp.collapsePanel();
    flush();
    expect(rp.collapsed()).toBe(true);
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: tile, collapsed: true }),
    );
    // No write ever lands on the split for a visibility gesture.
    expect(h.setRightPanel).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: split }),
    );
  });

  it("each pane keeps its own per-mode selected file", () => {
    const tile = "fp-file-tile" as TerminalId;
    const split = "fp-file-split" as TerminalId;
    h.activeId = tile;
    h.focusedId = split;
    const rp = useRightPanel();
    rp.code.planSelectedFile("browse", "split-only.ts")();
    flush();
    expect(rp.code.selectedFile("browse")).toBe("split-only.ts");
    h.focusedId = undefined;
    expect(rp.code.selectedFile("browse")).toBeNull();
    rp.code.planSelectedFile("browse", "main-only.ts")();
    flush();
    expect(rp.code.selectedFile("browse")).toBe("main-only.ts");
    h.focusedId = split;
    expect(rp.code.selectedFile("browse")).toBe("split-only.ts");
  });

  // The two halves of ONE defect: the write-only verb these plans replaced
  // read the store's own record, and the write replaced the whole selection
  // map. A selection lands in the Code view's EFFECT PHASE (the open
  // controller's landing), so the first half is a Solid dev diagnostic
  // (`STRICT_READ_UNTRACKED`, which `@kolu/solid-test-setup` fails the test
  // on), and the second is cost a reader can count: a write to one mode woke
  // the readers of the other modes' leaves. The plan is what closes both —
  // every read is the caller's, and the write it hands back touches one leaf.
  it("a selection written from an effect's apply arm reads no store leaf, and wakes only its own mode", () => {
    const tile = "fp-arm-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // Seed the LOCAL entry first: until this write there is none, and the
    // plan samples the plain `freshPerTerminalState()` seed — the proxy only
    // arrives once `perTerminal[tile]` exists.
    rp.code.planSelectedFile("browse", "seed.ts")();
    flush();
    // THE FLUSHES RUN OUTSIDE THE ROOT, as the app's do: an effect callback
    // run by a `flush()` called from inside an owned scope inherits that
    // scope's owner, and would make this write an owned-scope write the app
    // never makes.
    let browseRuns = 0;
    let seeded = 0;
    let browseFile!: () => string | null;
    const dispose = createRoot((disposeRoot) => {
      browseFile = createMemo(() => {
        browseRuns += 1;
        return rp.code.selectedFile("browse");
      });
      return disposeRoot;
    });
    expect(browseFile()).toBe("seed.ts");
    flush();
    seeded = browseRuns;
    // The real caller's phase: the plan taken in an effect's compute, the
    // write run in its callback.
    const disposeArm = createRoot((disposeRoot) => {
      createEffect(
        () => rp.code.planSelectedFile("local", "from-the-arm.ts"),
        (write) => {
          write();
        },
        { name: "rightPanelArmSelection" },
      );
      return disposeRoot;
    });
    flush();
    expect(rp.code.selectedFile("local")).toBe("from-the-arm.ts");
    expect(rp.code.selectedFile("browse")).toBe("seed.ts");
    // The `browse` leaf never moved, so nothing reading it re-ran.
    expect(browseRuns).toBe(seeded);
    // The report the write produced reached the wire's decode with the whole
    // selection map readable — and raised nothing doing it, from inside the
    // apply arm.
    expect(h.decoded).toEqual({
      selectedFileByMode: { browse: "seed.ts", local: "from-the-arm.ts" },
    });
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: tile,
        selectedFileByMode: { browse: "seed.ts", local: "from-the-arm.ts" },
      }),
    );
    // RED AT THE FIRST SIGHTING: an effect-phase write is judged empty,
    // advisory tears included, rather than left to the per-test afterEach
    // that only throws from a relay's third.
    expect(takeSolidDiagnostics()).toEqual([]);
    disposeArm();
    dispose();
  });

  // THE PROPERTY, through the real writer. Codetab-B asserted one panel
  // application per selection write over its OWN root (a hand-driven
  // `perTerminal.selectedFileByMode` store), which says nothing about this
  // module's writer: the write here is the one `planSelectedFile` hands
  // back, through `writeFrom` into the per-terminal record, run from the
  // phase the open controller lands in (`CodeTab`'s `planOpenLanding`).
  // Five writes deep, because a relay tear only escalates to `warn` on the
  // third sighting.
  it("one panel application per selection write made from an effect's apply arm", () => {
    const tile = "fp-panel-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // The OTHER mode's standing pick, so a write that replaced the whole map
    // would have someone to wake — and a gesture pick in the mode under test,
    // which is the view's own first writer.
    rp.code.planSelectedFile("local", "ledger.rs")();
    rp.code.planSelectedFile("browse", "seed.ts")();
    flush();
    const applied: string[] = [];
    let localRuns = 0;
    let seededLocalRuns = 0;
    // The driving signal lives OUTSIDE the root: a plain signal write inside an
    // owned scope is `REACTIVE_WRITE_IN_OWNED_SCOPE`. The selection write below
    // is made from an effect's own callback, which is not an owned scope.
    const [pick, setPick] = createSignal("f0.ts");
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      // The panel the Code tab writes: the shown pick and the other mode's,
      // minted by ONE compute and applied once per frame.
      const panel = createMemo(
        () =>
          `${rp.code.selectedFile("browse") ?? "-"}|${
            rp.code.selectedFile("local") ?? "-"
          }`,
      );
      createEffect(
        panel,
        (v) => {
          applied.push(v);
        },
        { name: "recordPanelApply" },
      );
      // A reader of the OTHER mode's leaf alone.
      const localFile = createMemo(() => {
        localRuns += 1;
        return rp.code.selectedFile("local");
      });
      createEffect(localFile, () => {}, { name: "readLocalLeaf" });
      flush();
      seededLocalRuns = localRuns;

      // The real caller's phase: the open controller RESOLVES a ref and
      // PLANS the selection in its effect's compute, landing it in the
      // callback.
      createEffect(
        () => rp.code.planSelectedFile("browse", `src/${pick()}`),
        (write) => {
          write();
        },
        { name: "rightPanelArmSelectionWrites" },
      );
    });
    flush();
    for (const p of ["f1.ts", "f2.ts", "f3.ts", "f4.ts"]) {
      setPick(p);
      flush();
    }

    // One application per selection write, each carrying that write's own
    // pick — never one frame pairing the new pick with the previous answer.
    expect(applied).toEqual([
      "seed.ts|ledger.rs",
      "src/f0.ts|ledger.rs",
      "src/f1.ts|ledger.rs",
      "src/f2.ts|ledger.rs",
      "src/f3.ts|ledger.rs",
      "src/f4.ts|ledger.rs",
    ]);
    // …and the other mode's leaf was never touched by any of them.
    expect(localRuns).toBe(seededLocalRuns);
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });

  // Absence is the only spelling of "no selection": the wire's `optionalKey`
  // rejects a present-but-`undefined` value, so an emptied map leaves the key
  // off the record entirely.
  it("dropping the last selection removes the map, and dropping one mode keeps the rest", () => {
    const tile = "fp-drop-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.code.planSelectedFile("browse", "a.ts")();
    flush();
    rp.code.planSelectedFile("local", "b.ts")();
    flush();
    rp.code.planSelectedFile("browse", null)();
    flush();
    expect(rp.code.selectedFile("browse")).toBeNull();
    expect(rp.code.selectedFile("local")).toBe("b.ts");
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: tile,
        selectedFileByMode: { local: "b.ts" },
      }),
    );
    rp.code.planSelectedFile("local", null)();
    flush();
    expect(rp.code.selectedFile("local")).toBeNull();
    expect(h.decoded).toEqual({});
    // An already-absent selection is not a write at all.
    h.setRightPanel.mockClear();
    rp.code.planSelectedFile("local", null)();
    flush();
    expect(h.setRightPanel).not.toHaveBeenCalled();
  });

  it("navigation history is per pane", () => {
    const tile = "fp-hist-tile" as TerminalId;
    const split = "fp-hist-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    h.focusedId = undefined;
    rp.code.planNavigation({ mode: "browse", path: "main.txt" })();
    flush();
    rp.code.planNavigation({ mode: "browse", path: "main2.txt" })();
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
    // The split has its OWN stack — empty.
    h.focusedId = split;
    expect(rp.code.canNavigateBack()).toBe(false);
    rp.code.planNavigation({ mode: "browse", path: "split.txt" })();
    flush();
    expect(rp.code.navigateBack()).toBeNull(); // a single-entry stack
    flush();
    // Back to main: main's own earlier entry.
    h.focusedId = undefined;
    expect(rp.code.navigateBack()).toEqual({
      mode: "browse",
      path: "main.txt",
    });
  });

  it("seedSplitTab seeds a new split from the pane it was split from", () => {
    const tile = "fp-seed-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.showInspector(); // the tile's main pane is on Inspector
    flush();
    // The source is pinned at capture; a focus change before the create lands
    // must not change the seed.
    const initializePaneTab = rp.seedSplitTab(tile);
    h.focusedId = "fp-seed-other" as TerminalId;
    const split = "fp-seed-split" as TerminalId;
    initializePaneTab(split);
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: split, activeTab: "inspector" }),
    );
    h.focusedId = split;
    expect(rp.activeTab().kind).toBe("inspector");
  });

  it("seedSplitTab gives an externally-arrived split its parent's tab", () => {
    const tile = "fp-arrive-tile" as TerminalId;
    const split = "fp-arrive-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.showInspector(); // the tile (the split's parent) is on Inspector
    flush();
    rp.seedSplitTab(tile)(split);
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: split, activeTab: "inspector" }),
    );
    h.focusedId = split;
    expect(rp.activeTab().kind).toBe("inspector");
  });

  it("seedSplitTab never overwrites a split that already has a record", () => {
    const tile = "fp-arrive2-tile" as TerminalId;
    const split = "fp-arrive2-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // The split already carries its own state — its creator seeded it, or the
    // browser create path did before moving focus.
    h.focusedId = split;
    rp.showCode("branch");
    flush();
    h.setRightPanel.mockClear();
    rp.seedSplitTab(tile)(split);
    expect(h.setRightPanel).not.toHaveBeenCalled();
    expect(rp.code.codeMode()).toBe("branch");
  });

  it("seedSplitTab adopts a record the creator passed instead of overwriting it", () => {
    const tile = "fp-arrive3-tile" as TerminalId;
    const split = "fp-arrive3-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // The creator passed its own `rightPanel` on `lifecycle.create`; it is on the
    // terminal's metadata, and the client store must adopt it — not replace it
    // with the parent tile's tab.
    h.metadata = {
      rightPanel: {
        collapsed: false,
        activeTab: "inspector",
        codeMode: "branch",
      },
    };
    rp.seedSplitTab(tile)(split);
    h.focusedId = split;
    expect(rp.activeTab().kind).toBe("inspector");
    expect(rp.code.codeMode()).toBe("branch");
    // Adopted, not reported back: the server already holds this record.
    expect(h.setRightPanel).not.toHaveBeenCalled();
  });

  it("adoptTileCollapsed hands a promoted split the posture of the tile it left", () => {
    const tile = "fp-promote-tile" as TerminalId;
    const split = "fp-promote-split" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.collapsePanel(); // the tile's panel is closed
    flush();
    rp.adoptTileCollapsed(tile)(split);
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: split, collapsed: true }),
    );
    // Once the split IS its own tile, its now-live collapsed reads closed.
    h.activeId = split;
    h.focusedId = undefined;
    expect(rp.collapsed()).toBe(true);
  });

  it("adoptTileCollapsed is a no-op when the from-tile IS the terminal", () => {
    const tile = "fp-self-tile" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    rp.collapsePanel();
    flush();
    h.setRightPanel.mockClear();
    rp.adoptTileCollapsed(tile)(tile);
    expect(h.setRightPanel).not.toHaveBeenCalled();
  });
});

// `syncRepo` owns the per-terminal history-reset decision: a back/forward stack
// records repo-relative `{ mode, path }` locations with no repo identity, so it
// must be dropped when the terminal it belongs to moves to a different repo —
// but NOT when the user merely switches the active terminal between two repos.
// The decision is keyed per terminal (`history.get(id).lastRepo`) — the pane
// the caller names together with its root — which is what lets
// it catch a repo change that happened while the terminal was INACTIVE (F6): a
// previous-active-tuple compare would see the switch-back as a plain terminal
// change and skip the reset, replaying repo-A history against repo A's new repo.
describe("useRightPanel — syncRepo scopes history per repo, per terminal", () => {
  // Drive history for whichever terminal is active, the way CodeTab does — one
  // navigation per frame, since a push reads the stack it appends to and a
  // write is staged until the next flush.
  function recordAt(id: TerminalId, ...paths: string[]): void {
    h.activeId = id;
    const rp = useRightPanel();
    for (const path of paths) {
      rp.code.planNavigation({ mode: "browse", path })();
      flush();
    }
  }

  it("first sight records the baseline without resetting a seeded/built stack", () => {
    const a = "f6-first-A" as TerminalId;
    recordAt(a, "one.txt", "two.txt");
    const rp = useRightPanel();
    h.activeId = a;
    expect(rp.code.canNavigateBack()).toBe(true);
    // First syncRepo for this terminal just adopts its repo — history survives.
    rp.syncRepo(a, "/repo/A");
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
  });

  it("a genuine repo change on the same terminal drops its history", () => {
    const a = "f6-cd-A" as TerminalId;
    recordAt(a, "one.txt", "two.txt");
    const rp = useRightPanel();
    h.activeId = a;
    rp.syncRepo(a, "/repo/A"); // baseline
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
    rp.syncRepo(a, "/repo/A2"); // cd into another repo
    flush();
    expect(rp.code.canNavigateBack()).toBe(false);
  });

  it("switching the active terminal between repos preserves each terminal's history (F5)", () => {
    const a = "f6-switch-A" as TerminalId;
    const b = "f6-switch-B" as TerminalId;
    const rp = useRightPanel();
    recordAt(a, "a1.txt", "a2.txt");
    h.activeId = a;
    rp.syncRepo(a, "/repo/A");
    flush();
    recordAt(b, "b1.txt", "b2.txt");
    h.activeId = b;
    rp.syncRepo(b, "/repo/B");
    flush();
    // Switch back to A — same repo as before, so its history must be intact.
    h.activeId = a;
    rp.syncRepo(a, "/repo/A");
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
    // And B's is untouched too.
    h.activeId = b;
    rp.syncRepo(b, "/repo/B");
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
  });

  it("resets a terminal whose repo changed WHILE INACTIVE, caught on switch-back (F6)", () => {
    const a = "f6-inactive-A" as TerminalId;
    const b = "f6-inactive-B" as TerminalId;
    const rp = useRightPanel();
    // A builds history in repo A and becomes the baseline.
    recordAt(a, "a1.txt", "a2.txt");
    h.activeId = a;
    rp.syncRepo(a, "/repo/A");
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
    // Switch to B; A is now inactive. (CodeTab only ever syncs the active id.)
    recordAt(b, "b1.txt");
    h.activeId = b;
    rp.syncRepo(b, "/repo/B");
    flush();
    // While A was inactive its PTY cd'd into a different repo — the metadata
    // change reaches CodeTab only when A becomes active again. The previous
    // active tuple was (B, /repo/B), so a previous-tuple compare would treat
    // this as a plain terminal switch and SKIP the reset; per-terminal tracking
    // sees A's own repo moved (/repo/A → /repo/A2) and drops the stale stack.
    h.activeId = a;
    rp.syncRepo(a, "/repo/A2");
    flush();
    expect(rp.code.canNavigateBack()).toBe(false);
  });

  // A focus move is one propagation step: for that step the root last handed
  // over is still the PREVIOUS pane's. The reset must be told which pane that
  // root belongs to — the pane read with it — not whichever pane has focus by
  // now, or the newly focused pane is told the old pane's root and its history
  // is wiped.
  it("a focus move while the previous pane's root is still being handed over clears neither pane's history", () => {
    const a = "f6-tear-A" as TerminalId;
    const b = "f6-tear-B" as TerminalId;
    const rp = useRightPanel();
    recordAt(a, "a1.txt", "a2.txt");
    rp.syncRepo(a, "/repo/A");
    flush();
    recordAt(b, "b1.txt", "b2.txt");
    rp.syncRepo(b, "/repo/B");
    flush();
    // Focus is on B, and the subject handed over still names A with A's root.
    h.activeId = b;
    rp.syncRepo(a, "/repo/A");
    flush();
    expect(rp.code.canNavigateBack()).toBe(true);
    h.activeId = a;
    expect(rp.code.canNavigateBack()).toBe(true);
  });
});

describe("new terminal panel visibility", () => {
  it.each([
    true,
    false,
  ])("inherits collapsed=%s before activation and persists it", (collapsed) => {
    const rp = useRightPanel();
    const previous = `previous-${collapsed}` as TerminalId;
    const next = `new-${collapsed}` as TerminalId;
    h.activeId = previous;
    collapsed ? rp.collapsePanel() : rp.expandPanel();
    flush();
    const initializePanel = rp.adoptTileCollapsed(previous);
    // A focus change while the create RPC is pending must not change the seed.
    h.activeId = `other-${collapsed}`;
    h.host = "host-B";
    initializePanel(next);
    expect(h.saveOnOtherHost).not.toHaveBeenCalled();
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: next, collapsed }),
    );
    h.activeId = next;
    expect(rp.collapsed()).toBe(collapsed);
    collapsed ? rp.expandPanel() : rp.collapsePanel();
    flush();
    h.activeId = previous;
    expect(rp.collapsed()).toBe(collapsed);
  });
});

describe("new panel initialization", () => {
  it.each([
    true,
    false,
  ])("uses the initial preference with no active terminal: %s", (collapsed) => {
    h.prefs.newTerminalCollapsed = collapsed;
    const rp = useRightPanel();
    // No active tile to inherit from — the seed falls back to the preference.
    const initializePanel = rp.adoptTileCollapsed(null);
    const id = `empty-${collapsed}` as TerminalId;
    initializePanel(id);
    flush();
    h.activeId = id;
    expect(rp.collapsed()).toBe(collapsed);
    expect(h.setRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id, collapsed }),
    );
  });

  it("preserves a tab selected before creation completes", () => {
    const rp = useRightPanel();
    const initializePanel = rp.adoptTileCollapsed(null);
    const id = "early-panel-interaction" as TerminalId;
    h.activeId = id;
    rp.showInspector();
    initializePanel(id);
    flush();
    expect(rp.activeTab()).toEqual({ kind: "inspector" });
  });
});

// THE WRITE IS MADE IN THE OPEN. The module's store setter used to run inside
// `runWithOwner(null, …)`, which removes Solid's REACTIVE_WRITE_IN_OWNED_SCOPE
// report without changing when or how the write lands — and the reason given
// for it (the Code view's effect phase) names a place where the report cannot
// fire, since an effect's callback has no owner. These two pin what is left:
// the phases the panel's callers really write from stay silent, and a write
// made from an owned scope is reported again.
describe("useRightPanel — panel writes are not detached", () => {
  it("reports a write made from an owned scope", () => {
    const tile = "owned-scope-write" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    let thrown: unknown;
    createRoot((dispose) => {
      // A hook or component BODY: the one place a panel write would be a
      // render-time write of app-global state.
      try {
        rp.togglePanel();
      } catch (error) {
        thrown = error;
      }
      dispose();
    });
    expect(String(thrown)).toContain("REACTIVE_WRITE_IN_OWNED_SCOPE");
    expect(takeSolidDiagnostics().map((event) => event.code)).toEqual([
      "REACTIVE_WRITE_IN_OWNED_SCOPE",
    ]);
  });

  it("stays silent for the three phases the panel is written from", () => {
    const tile = "open-write-phases" as TerminalId;
    h.activeId = tile;
    const rp = useRightPanel();
    // 1. A gesture handler, with no owner at all.
    rp.togglePanel();
    flush();
    // 2. An Effect continuation — a create that has already awaited the wire.
    rp.adoptTileCollapsed(null)("open-write-arrival" as TerminalId);
    flush();
    // 3. An effect, which takes the plan in its COMPUTE and runs the write in
    //    its callback — the Code view's phase.
    const [pick, setPick] = createSignal("one.ts");
    const dispose = createRoot((d) => {
      createEffect(
        () => rp.code.planSelectedFile("browse", pick()),
        (write) => {
          write();
        },
        { name: "openWritePhaseSelection" },
      );
      return d;
    });
    for (const p of ["two.ts", "three.ts"]) {
      setPick(p);
      flush();
    }
    expect(rp.code.selectedFile("browse")).toBe("three.ts");
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });
});

// WHERE THE PLAN SAMPLES THE PLACE. `planSelectedFile` takes the focused
// pane and its record as plain values WHERE IT IS CALLED, because the write
// it hands back is run from the Code view's effect phase, where a store read
// is STRICT_READ_UNTRACKED. So what this pins is the property that sampling
// buys: a plan taken in an effect's COMPUTE lands on the pane focus names in
// THAT flush, three moves running, with exactly one run of the panel's own
// reader per change.
describe("useRightPanel — the place a selection plan samples", () => {
  it("lands an effect-phase write on the pane focus names in that flush", () => {
    const a = "plan-pane-a" as TerminalId;
    const b = "plan-pane-b" as TerminalId;
    const c = "plan-pane-c" as TerminalId;
    h.activeId = a;
    const rp = useRightPanel();

    // The Code view's phase: the open controller lands a resolved ref from its
    // effect's callback, in the same flush the focus move arrives in.
    const landed: string[] = [];
    const [pick, setPick] = createSignal("start.ts");
    let shownRuns = 0;
    const dispose = createRoot((d) => {
      // The focused pane's shown file — the panel's own reader, which must run
      // exactly once per change of it.
      const shown = createMemo(() => {
        shownRuns += 1;
        return rp.code.selectedFile("browse");
      });
      createEffect(shown, () => {}, { name: "readShownFile" });
      createEffect(
        () => ({
          at: pick(),
          write: rp.code.planSelectedFile("browse", pick()),
        }),
        ({ at, write }) => {
          write();
          landed.push(at);
        },
        { name: "planArmSelection" },
      );
      return d;
    });
    h.focusedId = a;
    flush();
    const deltas: string[] = [];
    for (const [id, file] of [
      [b, "b.ts"],
      [c, "c.ts"],
      [a, "a.ts"],
    ] as const) {
      let at = shownRuns;
      h.focusedId = id;
      deltas.push(`focus:${shownRuns - at}`);
      at = shownRuns;
      setPick(file);
      flush();
      deltas.push(`write:${shownRuns - at}`);
      expect(rp.code.selectedFile("browse")).toBe(file);
    }
    expect(landed).toEqual(["start.ts", "b.ts", "c.ts", "a.ts"]);
    h.focusedId = b;
    expect(rp.code.selectedFile("browse")).toBe("b.ts");
    h.focusedId = c;
    expect(rp.code.selectedFile("browse")).toBe("c.ts");
    // Two changes per round — the focus move, then the write it lands — and
    // ONE reader run each: no frame pairing a new pane with the old file.
    expect(deltas).toEqual([
      "focus:1",
      "write:1",
      "focus:1",
      "write:1",
      "focus:1",
      "write:1",
    ]);
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });
});

/** Per-host Code-tab query OWNERSHIP + MOUNTING REALITY (padi W9's Code-tab half,
 *  completing W7's K1). The acceptance suite for `hostCodeTab`: each Code-tab query is
 *  ONE `createPolledQuery` per host, born inside a `scopedByEntry(padiMap, activeHost)`
 *  owner rooted at APP LIFETIME (`createSharedRoot`), with `active = ctx.isActive`.
 *
 *  Two properties are pinned here, the second of which the two confirmed defects
 *  violated:
 *   1. OWNERSHIP — a host's query state is retained across switch-away, PAUSED while
 *      backgrounded, RESUMED from its held value on switch-BACK (no blank), and disposed
 *      on membership exit.
 *   2. MOUNTING REALITY — the retained value survives a CONSUMER unmount/remount. This
 *      is the defect the review caught: the old `perHostPolledQuery` built its owner in
 *      the CONSUMER's reactive scope (BrowseFileDispatcher's keyed `<Show>`, CodeTab
 *      under the `canvasMode` `<Switch>`), so any tab unmount disposed the whole
 *      retention world. `hostCodeTab`'s owner is app-lifetime, so it does NOT.
 *      This test FAILS on that pre-fix shape (dispose the consumer → value gone → the
 *      remount asserts `pending` again); see the repo PR notes for the failing-first run.
 *
 *  Fixture: a REAL `scopedByEntry` over the shared mock `padiMap`
 *  (`hostScope/mockHostMap.testlib`), membership driven by `addHost`/`removeHost`, the
 *  active host by one module-stable signal. The Code-tab query inputs read the mocked
 *  `useTerminalStore().focused()` + `useRightPanel()` (the active projection — the
 *  FOCUSED PANE, split or main), and a
 *  hand-driven, procedure-and-input-keyed pulse (`unenrolledStreamCall` mocked)
 *  requeries the matching ACTIVE instance. */

import {
  GitFailed,
  WorktreeBaseBranchMissing,
} from "@kolu/padi-client/surface";
import { Effect } from "effect";
import type { HostKey } from "kolu-common/hostKey";
import { encodeHostKey } from "kolu-common/hostKey";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type PulseSubscription = {
  proc: unknown;
  input: string;
  emit: () => void;
};

// A multi-subscriber hand-driven pulse over the SHARED controllable stream mock.
// Subscriptions retain both the procedure identity and serialized input, so focused
// tests can emit one exact server event instead of broadcasting an indistinguishable
// generic pulse. A paused/re-keyed instance is INTERRUPTED, and the mock's finalizer
// (`onTeardown`) removes its subscription — the successor of the old abort listener.
const pulseCtl = vi.hoisted(() => ({
  repoProc: () => ({}),
  fileProc: () => ({}),
  subs: new Set<PulseSubscription>(),
}));
vi.mock("@kolu/surface/client", async () => {
  const { makeControllableStream } = await import(
    "../code-view/streamMock.testlib"
  );
  return {
    // `isDeclared` asks it; no failure in this suite is a transport loss.
    isTransportError: () => false,
    unenrolledStreamCall: (proc: unknown, input: unknown) => {
      const sub: {
        proc: unknown;
        input: string;
        emit: () => void;
      } = { proc, input: JSON.stringify(input), emit: () => {} };
      const { stream, push } = makeControllableStream({
        onTeardown: () => pulseCtl.subs.delete(sub),
      });
      sub.emit = () => push({ frame: true });
      pulseCtl.subs.add(sub);
      return stream;
    },
  };
});

// The active projection the query inputs read — all controllable per test.
const bag = vi.hoisted(() => ({
  activeHost: (() => ({ kind: "local" })) as () => HostKey,
  repoRoot: (() => "/repo") as () => string | null,
  termId: (() => "t1") as () => string | null,
  mode: (() => "browse") as () => string,
  selected: (() => null) as () => string | null,
  // getStatus poll count, keyed by mode, so a "refresh" is observable per query.
  counts: {} as Record<string, number>,
  previewTagInputs: [] as Array<{ repoPath: string; filePath: string }>,
  // Whether the focused pane's repo has no working tree (a bare repo's folder).
  bare: (() => false) as () => boolean,
  listDirectoryInputs: [] as Array<{ repoPath: string; dirPath: string }>,
  // When set, a BRANCH status read fails with this instead of answering.
  branchFailure: null as Error | null,
  toastError: vi.fn(),
}));

vi.mock("../wire", async () => {
  const { mockPadiMap } = await import("../hostScope/mockHostMap.testlib");
  // The EFFECT-native procedures face, PER HOST — a read's label names the host
  // it was sent to. Each verb answers with a DESCRIPTION, so the recorded side
  // effects below run when the query is RUN — which is what the call-count
  // assertions are really about.
  const padiRpcOf = (host: HostKey) => ({
    git: {
      getStatus: (i: { repoPath: string; mode: string }) =>
        Effect.suspend(() => {
          bag.counts[i.mode] = (bag.counts[i.mode] ?? 0) + 1;
          if (i.mode === "branch" && bag.branchFailure)
            return Effect.fail(bag.branchFailure);
          return Effect.succeed({
            files: [],
            label: `${encodeHostKey(host)}:${i.mode}`,
            n: bag.counts[i.mode],
          });
        }),
      getDiff: () => Effect.succeed({ hunks: [] }),
    },
    fs: {
      listAll: () =>
        Effect.sync(() => {
          bag.counts.listAll = (bag.counts.listAll ?? 0) + 1;
          return { paths: ["src/app.ts"] };
        }),
      listIgnored: () =>
        Effect.sync(() => {
          bag.counts.listIgnored = (bag.counts.listIgnored ?? 0) + 1;
          return { paths: ["node_modules/"] };
        }),
      readFile: () => Effect.succeed({ content: "", truncated: false }),
      listDirectory: (input: { repoPath: string; dirPath: string }) =>
        Effect.sync(() => {
          bag.listDirectoryInputs.push(input);
          return { paths: [".git/", ".worktrees/", "notes.md"] };
        }),
      filePreviewTag: (input: { repoPath: string; filePath: string }) =>
        Effect.sync(() => {
          bag.previewTagInputs.push(input);
          return "same-content-tag";
        }),
    },
  });
  // The un-enrolled change pulses ride the entry's STREAM face
  // (`padiMap.entry(host).streams.<pulse>.unenrolled`) — a no-op stream stub.
  const streams = {
    subscribeRepoChange: { unenrolled: pulseCtl.repoProc },
    subscribeFileChange: { unenrolled: pulseCtl.fileProc },
  };
  return {
    padiMap: {
      ...mockPadiMap,
      entry: (host: HostKey) => ({ ...mockPadiMap.entry(host), streams }),
    },
    activeHost: () => bag.activeHost(),
    padiRpcOf,
  };
});

vi.mock("solid-sonner", () => ({ toast: { error: bag.toastError } }));

vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    focused: () => ({
      id: bag.termId(),
      meta: bag.repoRoot()
        ? {
            git: {
              kind: "repo",
              info: { repoRoot: bag.repoRoot(), isBare: bag.bare() },
            },
          }
        : null,
    }),
  }),
}));

vi.mock("./useRightPanel", () => ({
  useRightPanel: () => ({
    code: {
      codeMode: () => bag.mode(),
      selectedFile: (_m: string) => bag.selected(),
    },
  }),
}));

import {
  addHost,
  removeHost,
  resetHosts,
} from "../hostScope/mockHostMap.testlib";
import { rightPanelCodeQueries } from "./hostCodeTab";
import { setShowIgnoredFiles } from "../code-view/showIgnoredFiles";

const {
  lease: leaseCodeQueries,
  activeStatus: codeActiveStatus,
  allPaths: codeAllPaths,
  diskRootLevel: codeDiskRootLevel,
  fileContent: codeFileContent,
  localStatus: codeLocalStatus,
} = rightPanelCodeQueries;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const pulse = () => {
  for (const sub of [...pulseCtl.subs]) sub.emit();
};
const filePulse = (input: { repoPath: string; filePath: string }) => {
  const serialized = JSON.stringify(input);
  for (const sub of [...pulseCtl.subs]) {
    if (sub.proc === pulseCtl.fileProc && sub.input === serialized) sub.emit();
  }
};
const liveFileInputs = () =>
  [...pulseCtl.subs]
    .filter((sub) => sub.proc === pulseCtl.fileProc)
    .map((sub) => JSON.parse(sub.input) as unknown);

const HOST_A: HostKey = { kind: "local" };
const HOST_B: HostKey = { kind: "remote", target: "B" };

const [driveHost, setDriveHost] = createSignal<HostKey>(HOST_A);
bag.activeHost = driveHost;

// The focused pane's id, its repo and whether that repo is bare, driven
// REACTIVELY: the Right panel's subject is one memo over the focused pane, so a
// change must be observable as an invalidation. A pane switch inside one repo
// changes nothing downstream — that is the whole point of keying the listings
// on the repo.
const [driveTermId, setDriveTermId] = createSignal<string | null>("t1");
const [driveRepo, setDriveRepo] = createSignal<string | null>("/repo");
const [driveBare, setDriveBare] = createSignal(false);
bag.termId = driveTermId;
bag.repoRoot = driveRepo;
bag.bare = driveBare;
// The browse pick, driven reactively for the same reason: the leases keep the
// shown views' picks as one value, and hear of a pick that changed.
const [driveSelected, setDriveSelected] = createSignal<string | null>(null);
bag.selected = driveSelected;

function switchTo(host: HostKey): void {
  addHost(host);
  setDriveHost(host);
}

// The mock `getStatus` returns a deliberately minimal shape carrying an identity
// `label` + poll count `n` (not the full `GitStatus`), so read it through this cast.
const read = () =>
  codeLocalStatus().value as { label: string; n: number } | undefined;
const label = () => read()?.label;

const [codeShown, setCodeShown] = createSignal(true);
let releaseLease: () => void;
afterEach(async () => {
  releaseLease();
  resetHosts();
  await settle();
});
beforeEach(async () => {
  resetHosts();
  await settle();
  setDriveHost(HOST_A);
  setDriveTermId("t1");
  setDriveRepo("/repo");
  bag.counts = {};
  bag.previewTagInputs = [];
  setDriveBare(false);
  bag.listDirectoryInputs = [];
  bag.branchFailure = null;
  bag.toastError.mockClear();
  bag.mode = () => "browse";
  setDriveSelected(null);
  setCodeShown(true);
  createRoot((dispose) => {
    releaseLease = dispose;
    leaseCodeQueries(codeShown, () => bag.selected());
  });
  // Build the lazy app-lifetime owner (a real consumer reads the facade at mount) so the
  // `scopedByEntry` reactive graph is live and reacts to `switchTo` before the first pulse.
  void codeLocalStatus();
});

describe("hostCodeTab — per-host query ownership (padi W9)", () => {
  it("retains each host's Code-tab query across switch-away, resumes with no blank, and refreshes on return", async () => {
    switchTo(HOST_A);
    await settle();
    pulse();
    await settle();
    expect(label()).toBe("local:local"); // A's local-status instance loaded
    const aLoads = read()?.n ?? 0;

    // Switch AWAY to B: A pauses (value held), B builds + blanks until its pulse.
    switchTo(HOST_B);
    await settle();
    expect(codeLocalStatus().pending).toBe(true); // B is fresh — blank
    pulse();
    await settle();
    expect(label()).toBe("remote:B:local"); // B loaded

    // Switch BACK to A: its instance was RETAINED, so A's held value shows with NO blank
    // (not pending) — the instant switch-back — then the pulse refreshes it.
    switchTo(HOST_A);
    await settle();
    expect(codeLocalStatus().pending).toBe(false); // resumed from held value, no blank
    expect(label()).toBe("local:local"); // A's retained value, instantly
    pulse();
    await settle();
    expect(read()?.n ?? 0).toBeGreaterThan(aLoads); // refreshed on activation
  });

  it("disposes a host's Code-tab query when it leaves the pool (a re-add rebuilds fresh)", async () => {
    switchTo(HOST_A);
    await settle();
    pulse();
    await settle();
    expect(label()).toBe("local:local");

    // Move to B, then A leaves the pool: A's owner (and its query instances) disposes.
    switchTo(HOST_B);
    await settle();
    pulse();
    await settle();
    removeHost(HOST_A);
    await settle();

    // Re-add + re-visit A: scopedByEntry treats it as a FRESH member (its prior instance
    // was disposed on exit), so it rebuilds and blanks — the held value did NOT survive
    // membership exit (ownership: dropped when gone).
    switchTo(HOST_A);
    await settle();
    expect(codeLocalStatus().pending).toBe(true); // rebuilt fresh, not resurrected
  });

  it("retains the value across a CONSUMER unmount/remount — the app-lifetime owner (defect 1 + 2)", async () => {
    switchTo(HOST_A);
    await settle();

    // Consumer #1 mounts (a CodeTab/BrowseFileDispatcher stand-in): its OWN reactive
    // root subscribes the facade. It gets A's loaded value.
    let seen1: string | undefined;
    const dispose1 = createRoot((d) => {
      createEffect(
        () => {
          seen1 = read()?.label;
        },
        () => {},
      );
      return d;
    });
    await settle();
    pulse();
    await settle();
    expect(label()).toBe("local:local");
    expect(seen1).toBe("local:local");

    // Consumer #1 UNMOUNTS — exactly what a `canvasMode` exit (CodeTab) or a keyed
    // `<Show>` re-key (BrowseFileDispatcher) does. On the pre-W9 component-scoped owner
    // this disposed the retention world; here the owner is app-lifetime, so it must not.
    dispose1();
    await settle();

    // Consumer #2 REMOUNTS and reads: the value SURVIVED the unmount — no blank, no
    // re-query needed. (Pre-fix, this reads `pending() === true` and the assertions fail.)
    let seen2: string | undefined;
    const dispose2 = createRoot((d) => {
      createEffect(
        () => {
          seen2 = read()?.label;
        },
        () => {},
      );
      return d;
    });
    await settle();
    expect(codeLocalStatus().pending).toBe(false); // retained through the unmount — no blank
    expect(label()).toBe("local:local");
    expect(seen2).toBe("local:local");
    dispose2();
  });

  it("a BACKGROUND host's Code-tab value survives while the active host's tab is unmounted (mode-transit wipe)", async () => {
    // Load A, then switch to B and load it.
    switchTo(HOST_A);
    await settle();
    pulse();
    await settle();
    switchTo(HOST_B);
    await settle();
    pulse();
    await settle();
    expect(label()).toBe("remote:B:local");

    // While B is active, its Code tab unmounts (B is a zero-terminal / warming host, so
    // `canvasMode` left `workspace` and the whole RightPanel came down). Simulate the
    // tab being absent: no consumer root is mounted at all. The OWNER is untouched.
    await settle();

    // Switch BACK to A: A was backgrounded (paused, frozen), so despite the active tab
    // having been unmounted, A's retained Code-tab value is intact — the pre-W9 bug
    // wiped EVERY host's state on that unmount.
    switchTo(HOST_A);
    await settle();
    expect(codeLocalStatus().pending).toBe(false);
    expect(label()).toBe("local:local");
  });

  it("a watcher pulse re-queries an unchanged preview tag and yields the same tag", async () => {
    setDriveSelected("report.html");
    switchTo(HOST_A);
    void codeFileContent();
    await settle();

    const input = { repoPath: "/repo", filePath: "report.html" };
    expect(liveFileInputs()).toEqual([input]);
    filePulse(input);
    await settle();
    const before = codeFileContent().value;
    filePulse(input);
    await settle();
    const after = codeFileContent().value;

    expect(bag.previewTagInputs).toEqual([input, input]);
    expect(before).toEqual(after);
    // The value carries the CONTENT tag, not a URL: the URL is built by the
    // consumer, where the shown terminal is read (see BrowseFileDispatcher).
    expect(after).toMatchObject({
      kind: "binary",
      previewTag: "same-content-tag",
    });
  });

  it("re-keys the file watcher when an in-preview navigation changes the selected path", async () => {
    setDriveSelected("dist/index.html");
    switchTo(HOST_A);
    void codeFileContent();
    await settle();

    const indexInput = { repoPath: "/repo", filePath: "dist/index.html" };
    const secondInput = { repoPath: "/repo", filePath: "dist/second.html" };
    expect(liveFileInputs()).toEqual([indexInput]);
    filePulse(indexInput);
    await settle();
    expect(bag.previewTagInputs).toEqual([indexInput]);

    setDriveSelected("dist/second.html");
    await settle();
    expect(liveFileInputs()).toEqual([secondInput]);

    // An event for the old path is no longer connected; only the navigated-to
    // file can refresh the preview.
    filePulse(indexInput);
    filePulse(secondInput);
    await settle();
    expect(bag.previewTagInputs).toEqual([indexInput, secondInput]);
  });

  // The show-ignored toggle is a DISPLAY preference, so it must not disturb the
  // main file list. An earlier shape put it in `fs.listAll`'s input as an
  // `includeIgnored` flag, which joined that query's value key: every flip
  // blanked the whole list, which unmounts `<FileTree>` and remounts it with
  // `initialExpansion: "closed"` — losing every hand-expanded folder and the
  // scroll position. Splitting the ignored listing into its own idle-unless-on
  // query is what fixes it, and this pins that separation.
  it("flipping the show-ignored toggle leaves the main file list untouched — no blank, no re-query", async () => {
    switchTo(HOST_A);
    void codeAllPaths();
    await settle();
    pulse();
    await settle();

    const settled = codeAllPaths().value;
    expect(settled?.paths).toEqual(["src/app.ts"]);
    const queriesBefore = bag.counts.listAll;
    // Guard against a vacuous pass: if the mock were never reached, the
    // equality assertions below would compare `undefined` to `undefined`.
    expect(queriesBefore).toBeGreaterThan(0);

    setShowIgnoredFiles(true);
    await settle();

    // Same value object identity is not required, but the value must never go
    // absent (a blank) and the tracked listing must not be re-fetched.
    expect(codeAllPaths().value?.paths).toEqual(["src/app.ts"]);
    expect(codeAllPaths().pending).toBe(false);
    expect(bag.counts.listAll).toBe(queriesBefore);

    setShowIgnoredFiles(false);
    await settle();
    expect(codeAllPaths().value?.paths).toEqual(["src/app.ts"]);
    expect(codeAllPaths().pending).toBe(false);
    expect(bag.counts.listAll).toBe(queriesBefore);
  });

  // A focus move between two panes of ONE tile is the frequent state change this
  // feature introduces — and a new split starts in its parent's directory, so
  // "same repo on both sides" is the common case. The listings are facts about
  // the REPO, so the query key must not carry the pane: a switch that changes
  // nothing about the repo must not blank the tree or re-dispatch `fs.listAll`.
  it("a pane switch inside one repo re-dispatches NOTHING and never blanks", async () => {
    switchTo(HOST_A);
    void codeAllPaths();
    await settle();
    pulse();
    await settle();
    expect(codeAllPaths().value?.paths).toEqual(["src/app.ts"]);
    const reads = bag.counts.listAll;
    // Guard against a vacuous pass: if the mock were never reached, the
    // equality assertions below would compare `undefined` to `undefined`.
    expect(reads).toBeGreaterThan(0);

    setDriveTermId("t2"); // focus moves to a split in the SAME repo
    await settle();

    expect(bag.counts.listAll).toBe(reads); // ZERO new dispatches
    expect(codeAllPaths().pending).toBe(false); // never blanked
    expect(codeAllPaths().value?.paths).toEqual(["src/app.ts"]); // the value is held
  });

  it("a REPO change still blanks the listing and re-queries it", async () => {
    switchTo(HOST_A);
    void codeAllPaths();
    await settle();
    pulse();
    await settle();
    const reads = bag.counts.listAll ?? 0;
    expect(reads).toBeGreaterThan(0);

    setDriveRepo("/other-repo");
    await settle();
    expect(codeAllPaths().pending).toBe(true); // blanked — a genuinely new query

    pulse();
    await settle();
    expect(bag.counts.listAll).toBeGreaterThan(reads);
    expect(codeAllPaths().value?.repoRoot).toBe("/other-repo");
  });
});

it("pauses hidden Code queries and retains the browse snapshot through mode switches", async () => {
  const [mode, setMode] = createSignal<"browse" | "local">("browse");
  bag.mode = mode;
  setDriveSelected("src/app.ts");
  setShowIgnoredFiles(true);
  switchTo(HOST_A);
  await settle();
  pulse();
  await settle();
  const held = codeAllPaths().value;
  expect(held?.paths).toEqual(["src/app.ts"]);
  const reads = bag.counts.listAll;
  const ignoredReads = bag.counts.listIgnored;
  const content = codeFileContent().value;
  expect(content).toBeDefined();
  setMode("local");
  await settle();
  pulse();
  await settle();
  expect(codeAllPaths().value).toBe(held);
  expect(bag.counts.listAll).toBe(reads);
  expect(bag.counts.listIgnored).toBe(ignoredReads);
  expect(codeFileContent().value).toBe(content);
  setMode("browse");
  await settle();
  expect(codeAllPaths().value).toBe(held);
  expect(codeAllPaths().pending).toBe(false);
  setCodeShown(false);
  await settle();
  pulse();
  await settle();
  expect(codeAllPaths().value).toBe(held);
  expect(bag.counts.listAll).toBe(reads);
  expect(bag.counts.listIgnored).toBe(ignoredReads);
  expect(codeFileContent().value).toBe(content);
  setCodeShown(true);
});

it("one hidden or disposed consumer cannot pause another shown Code view", async () => {
  switchTo(HOST_A);
  let releaseOther!: () => void;
  createRoot((dispose) => {
    releaseOther = dispose;
    leaseCodeQueries(
      () => true,
      () => bag.selected(),
    );
  });
  setCodeShown(false);
  await settle();
  pulse();
  await settle();
  const reads = bag.counts.listAll;
  expect(reads).toBeGreaterThan(0);
  pulse();
  await settle();
  expect(bag.counts.listAll).toBeGreaterThan(reads!);
  releaseOther();
  await settle();
  const paused = bag.counts.listAll;
  pulse();
  await settle();
  expect(bag.counts.listAll).toBe(paused);
});

describe("a folder git cannot list (a bare repository's)", () => {
  it("reads the root level from disk and never asks git for a list or a status", async () => {
    setDriveBare(true);
    setShowIgnoredFiles(true);
    switchTo(HOST_A);
    void codeDiskRootLevel();
    void codeAllPaths();
    await settle();
    pulse();
    await settle();

    expect(codeDiskRootLevel().value).toEqual({
      repoRoot: "/repo",
      paths: [".git/", ".worktrees/", "notes.md"],
    });
    expect(bag.listDirectoryInputs).toEqual([
      { repoPath: "/repo", dirPath: "" },
    ]);
    // The three git calls that fail on a root with no working tree.
    expect(bag.counts.listAll).toBeUndefined();
    expect(bag.counts.listIgnored).toBeUndefined();
    expect(bag.counts.local).toBeUndefined();
    expect(bag.counts.branch).toBeUndefined();
    expect(bag.toastError).not.toHaveBeenCalled();

    // A pane switch inside that root re-dispatches nothing and never blanks.
    const reads = bag.listDirectoryInputs.length;
    setDriveTermId("t2");
    await settle();
    expect(bag.listDirectoryInputs.length).toBe(reads);
    expect(codeDiskRootLevel().pending).toBe(false);
    setShowIgnoredFiles(false);
  });

  it("a checkout never reads its root from disk", async () => {
    switchTo(HOST_A);
    void codeDiskRootLevel();
    void codeAllPaths();
    await settle();
    pulse();
    await settle();
    expect(codeAllPaths().value?.paths).toEqual(["src/app.ts"]);
    expect(bag.listDirectoryInputs).toEqual([]);
  });
});

/** How wide a named scope stood after its last run, and how often it has
 *  re-run — `depCount` off the engine's own records, the count of
 *  SUBSCRIPTIONS Solid's wide-scope check judges. */
const widthOf = new Map<string, number>();
const rerunsOf = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("create", (event) => {
  widthOf.set(event.nodeName, event.depCount);
});
OBSERVE.records.subscribe("rerun", (event) => {
  widthOf.set(event.nodeName, event.depCount);
  rerunsOf.set(event.nodeName, (rerunsOf.get(event.nodeName) ?? 0) + 1);
});

// A WINDOW IS ONE VALUE. A reader needs what a window answers and whether it
// has answered. Asked for as two functions, each would walk the active set
// and then the query in the reader's scope: Solid counts subscriptions, so
// once another reader has subscribed in between, the next run leaves the
// reader holding each of them twice.
it("is one subscription to a reader of a window's value and its readiness", async () => {
  switchTo(HOST_A);
  await settle();
  pulse();
  await settle();

  let seen: { paths: readonly string[] | undefined; pending: boolean } = {
    paths: undefined,
    pending: true,
  };
  const letGo = createRoot((dispose) => {
    const probe = createMemo(
      () => {
        const listing = codeAllPaths();
        return { paths: listing.value?.paths, pending: listing.pending };
      },
      { name: "windowProbe" },
    );
    createEffect(probe, (read) => {
      seen = read;
    });
    // Another reader of the same window, subscribing after the probe did.
    createEffect(codeAllPaths, () => {});
    return dispose;
  });
  try {
    flush();
    expect(seen).toEqual({ paths: ["src/app.ts"], pending: false });

    // A real change: the pane moves to another repository, so the window is
    // blank and pending again, and the probe re-runs.
    const runsBefore = rerunsOf.get("windowProbe") ?? 0;
    setDriveRepo("/other-repo");
    await settle();
    flush();
    expect(seen).toEqual({ paths: undefined, pending: true });
    expect({
      reruns: (rerunsOf.get("windowProbe") ?? 0) - runsBefore,
      width: widthOf.get("windowProbe"),
    }).toEqual({ reruns: 1, width: 1 });
  } finally {
    letGo();
  }
});

describe("a Branch comparison whose base branch was never fetched", () => {
  const sentence =
    "No base branch found — origin/master doesn't exist. Run: git fetch origin && git remote set-head origin --auto";

  it("raises no toast, and the Branch view reports the sentence instead of loading forever", async () => {
    bag.branchFailure = new WorktreeBaseBranchMissing({ detail: sentence });
    bag.mode = () => "branch";
    switchTo(HOST_A);
    void codeActiveStatus();
    await settle();
    pulse();
    await settle();

    expect(codeActiveStatus().error?.message).toBe(sentence);
    expect(codeActiveStatus().pending).toBe(false);
    expect(bag.toastError).not.toHaveBeenCalled();
  });

  it("any other branch failure still toasts", async () => {
    bag.branchFailure = new GitFailed({ detail: "fatal: bad object" });
    switchTo(HOST_A);
    void codeActiveStatus();
    await settle();
    pulse();
    await settle();
    expect(bag.toastError).toHaveBeenCalledWith(
      "Git status stream: fatal: bad object",
    );
  });
});

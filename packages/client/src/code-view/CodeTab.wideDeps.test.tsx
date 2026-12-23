// @vitest-environment happy-dom
/** THE CODE VIEW OVER A REAL REPOSITORY'S WORTH OF FILES.
 *
 *  A repo has thousands of files and a branch has hundreds of changed ones,
 *  and the tree is built from them by two memos: `treeInventory` (what the
 *  tree lists) and `treeGitStatus` (how its rows are decorated). Both read
 *  the Code view's own reads, which `createPolledQuery` publishes — so what
 *  those reads publish decides how many sources one listing costs.
 *
 *  Published as a reconciled STORE, each path index and each status leaf was
 *  a source of its own: 2,000 tracked files were 2,001 sources on
 *  `treeInventory` and 400 changed files across two layers were ~2,400 on
 *  `treeGitStatus`, both of which Solid's development build judges
 *  `WIDE_SCOPE_DEPS` past 200. Published as a VALUE, one listing is one
 *  source whatever its length, and the tree is handed exactly the same rows
 *  in exactly the same order — which is what this file holds both halves to:
 *  no diagnostic at any size, and the inventory and the decoration set
 *  computed here, independently of the memos that publish them.
 *
 *  The drive is the product's own: the real `buildCodeQueries` over a
 *  hand-pumped pulse, the real `CodeTab`, and a `FileTree` that records what
 *  it was handed. */

import type { CodeTabView } from "@kolu/padi-client/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { GitChangeStatus } from "kolu-git/schemas";
import type { TerminalId } from "kolu-common/surface";
import { render } from "@solidjs/web";
import {
  createEffect,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { Shown } from "../ui/shown";
import type { CodeQueries } from "./codeQueries";
import type { CodeSubject } from "./codeSubject";
import { codeOwner } from "./codeTabOpenController";
import type { CodeDoor } from "./codeDoor";
import type { CodeViewState } from "./codeViewState";

/** The repository this file serves, as the mocked host answers for it, plus
 *  what the tree was last handed. Hoisted, because the module mocks below are
 *  hoisted above this file's own imports. */
const h = vi.hoisted(() => ({
  /** `fs.listAll` — every tracked path, in listing order. */
  tracked: [] as string[],
  /** `fs.listIgnored` — the gitignored overlay's entries. */
  ignored: [] as string[],
  /** `git.getStatus` per mode, as changed-file rows. */
  local: [] as Array<{ path: string; status: string }>,
  branch: [] as Array<{ path: string; status: string }>,
  /** `fs.listDirectory` at the root — the level a folder git cannot list. */
  diskRoot: [] as string[],
  /** `fs.readFile` — the picked file's text. */
  fileBody: "",
  /** Every `git.getDiff` input, in call order. */
  diffInputs: [] as Array<{ filePath: string; mode: string }>,
  /** Every pulse stream opened, as its frame pusher. */
  pulses: [] as Array<(event: { frame: true }) => void>,
  /** What `<FileTree>` was last handed on each channel. */
  paths: undefined as unknown,
  gitStatus: undefined as unknown,
  /** The facts the mounted view hands its open controller, as it reads
   *  them — the one seam the inventory's stamp is published through. */
  snapshot: undefined as
    | (() => { inventoryScope: { owner: string } | null })
    | undefined,
}));

// The REAL open controller, with the snapshot the view hands it kept so a
// case can read which owner the inventory is stamped for.
vi.mock("./codeTabOpenController", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./codeTabOpenController")>();
  return {
    ...actual,
    createCodeTabOpenController: (
      options: Parameters<typeof actual.createCodeTabOpenController>[0],
    ) => {
      h.snapshot = options.snapshot;
      actual.createCodeTabOpenController(options);
    },
  };
});

vi.mock("@kolu/surface/client", async () => {
  const { makeControllableStream } = await import("./streamMock.testlib");
  return {
    unenrolledStreamCall: () => {
      const { stream, push } = makeControllableStream();
      h.pulses.push(push);
      return stream;
    },
  };
});

vi.mock("../wire", async () => {
  const { Effect } = await import("effect");
  // A fresh frame per read, the way a decode off the wire is fresh: nothing
  // downstream may lean on the fixture's own references.
  const status = (mode: string) =>
    mode === "local"
      ? {
          mode: "local",
          files: h.local.map((f) => ({ ...f })),
          branch: { name: "work", upstream: null, ahead: 0, behind: 0 },
          workingTree: {
            staged: 0,
            modified: h.local.length,
            untracked: 0,
          },
        }
      : {
          mode: "branch",
          files: h.branch.map((f) => ({ ...f })),
          base: { ref: "origin/master", sha: "9f1c2d3" },
        };
  const rpc = () => ({
    fs: {
      listAll: () => Effect.succeed({ paths: [...h.tracked] }),
      listIgnored: () => Effect.succeed({ paths: [...h.ignored] }),
      listDirectory: (input: { dirPath: string }) =>
        Effect.succeed({
          paths: input.dirPath === "" ? [...h.diskRoot] : [],
        }),
      readFile: () => Effect.succeed({ content: h.fileBody, truncated: false }),
      filePreviewTag: () => Effect.succeed("tag"),
    },
    git: {
      getStatus: (input: { mode: string }) =>
        Effect.succeed(status(input.mode)),
      getDiff: (input: {
        repoPath: string;
        filePath: string;
        mode: string;
        oldPath?: string;
      }) => {
        h.diffInputs.push(input);
        return Effect.succeed({
          oldFileName: input.oldPath ?? input.filePath,
          newFileName: input.filePath,
          hunks: [`@@ -1 +1 @@\n-before\n+after`],
          binary: false,
        });
      },
    },
  });
  return {
    padiRpcOf: rpc,
    padiMap: {
      live: () => true,
      entry: () => ({
        streams: {
          subscribeRepoChange: { unenrolled: "repo-change" },
          subscribeFileChange: { unenrolled: "file-change" },
        },
      }),
    },
  };
});

vi.mock("@kolu/solid-pierre", async () => {
  const { createRenderEffect } = await import("solid-js");
  return {
    FileTree: (props: { paths: unknown; gitStatus: unknown }) => {
      createRenderEffect(
        () => props.paths,
        (value) => {
          h.paths = value;
        },
      );
      createRenderEffect(
        () => props.gitStatus,
        (value) => {
          h.gitStatus = value;
        },
      );
      return <ul data-testid="tree" />;
    },
    CodeView: () => <div data-testid="pierre-diff-view" />,
    diffItems: () => [],
    useCodeViewSelection: () => () => null,
    rowPathsCss: () => "",
    codeViewItemIdAt: () => undefined,
  };
});
vi.mock("./BrowseFileView", () => ({
  default: () => <pre data-testid="source-view" />,
}));
vi.mock("../right-panel/useRightPanel", () => ({
  MIN_CODE_PANE_SHARE: 0.1,
  useRightPanel: () => ({
    codeTabTreeSize: () => 0.35,
    setCodeTabTreeSize: () => {},
  }),
}));
vi.mock("../settings/useColorScheme", () => ({
  useColorScheme: () => ({ themeTypeLiteral: () => "dark" }),
}));
vi.mock("../useDeepLinks", () => ({ requestDeepLinkNavigation: () => {} }));
vi.mock("solid-sonner", () => ({
  toast: { error: () => {}, success: () => {} },
}));

import CodeTab from "./CodeTab";
import { buildCodeQueries, createCodeListings } from "./codeQueries";
import { setShowIgnoredFiles, showIgnoredFiles } from "./showIgnoredFiles";

const ROOT = "/srv/code/kestrel/.worktrees/export";

/** A repository's worth of tracked files — twenty directories deep enough to
 *  look like a tree, a hundred files each. */
const trackedPaths = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, n) =>
      `src/mod-${String(Math.floor(n / 100)).padStart(2, "0")}/file-${String(n).padStart(4, "0")}.ts`,
  );

const changed = (
  paths: readonly string[],
  status: GitChangeStatus,
): Array<{ path: string; status: string }> =>
  paths.map((path) => ({ path, status }));

/** The word Pierre paints each wire status as — spelled here rather than read
 *  off the product's own mapping, so the decoration set below is computed
 *  independently of what publishes it. */
const WORD: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  "?": "untracked",
};

/** The decoration set, built the way a reader would: the branch layer in its
 *  own order, each row taking the local layer's word where one exists, then
 *  the local-only rows in their order. */
const decorations = (
  primary: ReadonlyArray<{ path: string; status: string }>,
  fallback: ReadonlyArray<{ path: string; status: string }>,
): Array<{ path: string; status: string }> => {
  const local = new Map(primary.map((f) => [f.path, f.status]));
  const seen = new Set<string>();
  const out: Array<{ path: string; status: string }> = [];
  for (const f of fallback) {
    seen.add(f.path);
    const status = local.get(f.path) ?? f.status;
    out.push({ path: f.path, status: WORD[status] as string });
  }
  for (const f of primary) {
    if (seen.has(f.path)) continue;
    out.push({ path: f.path, status: WORD[f.status] as string });
  }
  return out;
};

const [codeMode, setCodeMode] = createSignal<CodeTabView>("browse");
/** The pick of the DIFF modes — browse keeps none unless a case gives it one
 *  below, so the file-content read stays idle and only the diff query's own
 *  input is exercised. */
const [pick, setPick] = createSignal<string | null>(null);
/** The pick of the browse mode: with one, the file-content read runs (the
 *  view shows the pick, so the harness's `showsPick` answers for it). */
const [browsePick, setBrowsePick] = createSignal<string | null>(null);
const place: CodeViewState = {
  codeMode,
  setCodeMode,
  selectedFile: (mode) => (mode === "browse" ? browsePick() : pick()),
  planSelectedFile: () => () => {},
  planNavigation: () => () => {},
  navigateBack: () => null,
  navigateForward: () => null,
  canNavigateBack: () => false,
  canNavigateForward: () => false,
};

/** The view's subject: a repository git lists, or a folder only the disk can
 *  (a bare repository's, whose root level is read with `fs.listDirectory`). */
const subjectListedBy = (lister: "git" | "disk"): CodeSubject => ({
  owner: codeOwner("test-view", "export"),
  host: { kind: "local" },
  git: { kind: "repo", root: ROOT, lister },
  terminalId: "term-1" as TerminalId,
  comments: null,
});

/** A signal, as the subject is in the app: the Right panel's is a memo that
 *  re-answers when focus moves, so a case can move it under a mounted view. */
const [subject, setSubject] = createSignal<CodeSubject>(subjectListedBy("git"));

const door: CodeDoor = {
  pending: () => null,
  open: () => {},
  seat: () => {},
};

let dispose: (() => void) | undefined;

/** The query set the mounted view reads, so a case can read the same queries
 *  from outside it. */
let mounted: Omit<CodeQueries, "lease" | "listings"> | undefined;

/** HOW WIDE EVERY SCOPE STOOD AFTER EACH OF ITS RUNS — `depCount` off the
 *  engine's own `create` and `rerun` records, creation first, kept per scope:
 *  its name, then its node id (a `<For>` over the three modes mints three
 *  scopes of one name). It is the figure `WIDE_SCOPE_DEPS` judges: a count of
 *  SUBSCRIPTIONS, so a source a scope reads at two places can be in it twice.
 *  Subscribed at module load, so no run is missed. */
const series = new Map<string, Map<number, number[]>>();
/** The scopes that write a `RetainedHost`'s element. The engine names every
 *  element written through a spread `div.spread`, so one is told from another
 *  by the owner it was made under. */
const retainedHostScopes = new Set<number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
const observe = OBSERVE;
for (const record of ["create", "rerun"] as const)
  observe.records.subscribe(record, (event, node) => {
    if (
      record === "create" &&
      observe.ownerPath(node)?.at(-2) === "<RetainedHost>"
    )
      retainedHostScopes.add(event.nodeId);
    let named = series.get(event.nodeName);
    if (named === undefined) {
      named = new Map();
      series.set(event.nodeName, named);
    }
    const runs = named.get(event.nodeId);
    if (runs === undefined) named.set(event.nodeId, [event.depCount]);
    else runs.push(event.depCount);
  });
/** Each scope of `name`, as its widths in run order; the scopes in the order
 *  they were created. */
const widthsOf = (name: string): number[][] =>
  [...(series.get(name) ?? [])]
    .sort(([a], [b]) => a - b)
    .map(([, runs]) => runs);
/** `treeInventory`'s widths: the view mints one. */
const inventoryWidths = (): number[] => widthsOf("treeInventory")[0] ?? [];
/** How many times the scopes of `name` have run, creation included. */
const runsOf = (name: string): number => widthsOf(name).flat().length;

/** Readers a case stood up outside the view, to be let go with it. */
const outsiders: Array<() => void> = [];

afterEach(() => {
  for (const letGo of outsiders.splice(0)) letGo();
  mounted = undefined;
  series.clear();
  retainedHostScopes.clear();
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  h.tracked = [];
  h.ignored = [];
  h.local = [];
  h.branch = [];
  h.diskRoot = [];
  h.fileBody = "";
  h.diffInputs.length = 0;
  h.pulses.length = 0;
  h.paths = undefined;
  h.gitStatus = undefined;
  h.snapshot = undefined;
  setCodeMode("browse");
  setPick(null);
  setBrowsePick(null);
  setSubject(subjectListedBy("git"));
  setShowIgnoredFiles(false);
  localStorage.clear();
});

/** Mount the real view over the real query set, reading the fixture above. */
const mount = (): void => {
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => {
    const listings = createCodeListings();
    const built = buildCodeQueries({
      subject,
      state: place,
      // The view shows whatever browse pick a case gave it.
      leases: { shown: () => true, showsPick: (shown) => shown !== null },
      onListing: listings.notify,
    });
    mounted = built;
    const queries: CodeQueries = {
      ...built,
      lease: () => {},
      listings: listings.subscribe,
    };
    return (
      <Shown value={() => true}>
        <CodeTab
          subject={subject()}
          state={place}
          queries={queries}
          door={door}
          arrangement="stacked"
        />
      </Shown>
    );
  }, host);
};

/** One watcher pulse into every open stream, settled and flushed — the frame
 *  that makes each query read, and the frame a later one re-reads on. */
const pump = async (): Promise<void> => {
  for (const push of [...h.pulses]) push({ frame: true });
  for (let tick = 0; tick < 8; tick++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  flush();
};

/** Every finding Solid raised, as its grade, code and sentence — so an `info`
 *  shows in the failure beside a `warn`. */
const findings = (): string[] =>
  takeSolidDiagnostics().map(
    (event) =>
      `[${event.severity ?? "(no severity)"}] ${event.code} ${event.message}`,
  );

it("lists 2,000 tracked files and decorates two status layers, with the overlay off", async () => {
  h.tracked = trackedPaths(2000);
  h.local = [
    ...changed(h.tracked.slice(0, 200), "M"),
    ...changed(
      Array.from({ length: 10 }, (_, n) => `notes/scratch-${n}.md`),
      "?",
    ),
  ];
  h.branch = changed(h.tracked.slice(0, 400), "A");

  mount();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.tracked);
  expect(h.gitStatus).toEqual(decorations(h.local, h.branch));

  // One file added, the way a watcher pulse delivers it: the listing re-reads
  // and the row appears, with nothing else disturbed.
  h.tracked = [...h.tracked, "src/mod-19/file-2000.ts"];
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.tracked);
  expect(h.gitStatus).toEqual(decorations(h.local, h.branch));

  // FIVE PULSES THAT CHANGED NOTHING — what a watcher does between edits, and
  // the streak `UNSTABLE_MEMO_OUTPUT` answers on at four. Each one re-reads
  // the whole listing and the whole status, and each re-read is the content
  // already published, so the tree is handed the very frames it holds.
  const heldPaths = h.paths;
  const heldStatus = h.gitStatus;
  for (let round = 0; round < 5; round++) await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toBe(heldPaths);
  expect(h.gitStatus).toBe(heldStatus);
});

it("lists 2,000 tracked files beside the gitignored overlay, with the overlay on", async () => {
  setShowIgnoredFiles(true);
  h.tracked = trackedPaths(2000);
  h.ignored = Array.from({ length: 300 }, (_, n) => `out/artifact-${n}.log`);
  h.local = changed(h.tracked.slice(0, 120), "M");
  h.branch = changed(h.tracked.slice(0, 250), "A");

  mount();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual([...h.tracked, ...h.ignored]);
  expect(h.gitStatus).toEqual(decorations(h.local, h.branch));

  // One ignored artifact removed: the overlay shrinks by that row alone.
  h.ignored = h.ignored.slice(0, 299);
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual([...h.tracked, ...h.ignored]);
});

it("lists 400 changed files in each diff mode, decorated from that mode's layer", async () => {
  h.tracked = trackedPaths(2000);
  h.local = changed(h.tracked.slice(0, 400), "M");
  h.branch = changed(h.tracked.slice(100, 500), "A");
  setCodeMode("local");

  mount();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.local.map((f) => f.path));
  expect(h.gitStatus).toEqual(decorations(h.local, []));

  // The user switches to the branch diff: the other layer's changed files,
  // decorated from that layer alone.
  setCodeMode("branch");
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.branch.map((f) => f.path));
  expect(h.gitStatus).toEqual(decorations(h.branch, []));

  // One file's status moves while the branch diff stands.
  h.branch = [
    { path: h.branch[0]?.path as string, status: "D" },
    ...h.branch.slice(1),
  ];
  await pump();

  expect(findings()).toEqual([]);
  expect(h.gitStatus).toEqual(decorations(h.branch, []));
});

it("lists a 400-entry root level for a folder git cannot list", async () => {
  // A bare repository's folder: no `git ls-files`, so the tree's one level
  // comes off the disk, and every folder in it is a lazy directory.
  setSubject(subjectListedBy("disk"));
  h.diskRoot = [
    ...Array.from(
      { length: 300 },
      (_, n) => `blob-${String(n).padStart(3, "0")}`,
    ),
    ...Array.from(
      { length: 100 },
      (_, n) => `sub-${String(n).padStart(3, "0")}/`,
    ),
  ];

  mount();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.diskRoot);
  // No git layer to decorate a folder git cannot list.
  expect(h.gitStatus).toEqual([]);

  // One blob written into the folder.
  h.diskRoot = [...h.diskRoot, "blob-300"];
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.diskRoot);
});

it("finds the picked file in a 400-row status to key the diff read", async () => {
  // The diff query's own input scans the active layer for the picked file's
  // row (it carries the rename's `oldPath`), so that scan is tracked by the
  // query's input memo — the whole list when the pick is the LAST row.
  h.tracked = trackedPaths(2000);
  h.local = changed(h.tracked.slice(0, 400), "M");
  h.local[399] = { path: h.tracked[399] as string, status: "R" };
  const picked = h.tracked[399] as string;
  setCodeMode("local");
  setPick(picked);

  mount();
  // Two pulses: the first lands the status the diff's input is keyed off, and
  // the second is the first frame of the pulse that input subscribed.
  await pump();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.paths).toEqual(h.local.map((f) => f.path));
  expect(h.diffInputs.at(-1)).toEqual({
    repoPath: ROOT,
    filePath: picked,
    mode: "local",
    oldPath: undefined,
  });

  // The picked row gains its rename origin: the diff is re-keyed on it, and
  // nothing else about the read changes.
  h.local = [
    ...h.local.slice(0, 399),
    { path: picked, status: "R", oldPath: "src/mod-03/old-name.ts" } as never,
  ];
  // Again two: the re-keyed input subscribes a fresh pulse, and its first
  // frame is what re-reads the diff.
  await pump();
  await pump();

  expect(findings()).toEqual([]);
  expect(h.diffInputs.at(-1)).toEqual({
    repoPath: ROOT,
    filePath: picked,
    mode: "local",
    oldPath: "src/mod-03/old-name.ts",
  });
});

/** A NEW READER OF WHAT THE VIEW'S SCOPES READ, from outside the view and
 *  through the same public doors: the place's mode and its browse pick, the
 *  subject, every read of the set, and the show-ignored preference. The app
 *  is full of these — the
 *  mode buttons, the status badges, the tree's own decoration — and each one
 *  that subscribes after the inventory did becomes the newest subscriber of
 *  those sources. */
const newOutsideReader = (): void => {
  const queries = mounted;
  if (queries === undefined) throw new Error("no view is mounted");
  outsiders.push(
    createRoot((letGo) => {
      createEffect(
        () => {
          place.codeMode();
          place.selectedFile("browse");
          subject();
          for (const read of [
            queries.allPaths,
            queries.ignoredPaths,
            queries.diskRootLevel,
            queries.activeStatus,
            queries.localStatus,
            queries.branchStatus,
            queries.fileContent,
          ])
            read();
          showIgnoredFiles();
        },
        () => {},
      );
      return letGo;
    }),
  );
  flush();
};

// A SCOPE'S WIDTH IS A FACT ABOUT ITS CODE, NOT ABOUT ITS NEIGHBOURS.
//
// Solid gives a scope a second subscription to a source it reads again later
// in the same run, unless its own subscription is still that source's newest.
// So a scope that reads one source at several places gains a subscription per
// re-run for as long as other scopes keep subscribing in between, and its
// width climbs with how busy the page is: in the browser the inventory went
// 39, 47, 56, 79 ... 183 over one scenario and crossed Solid's 200 bar on a
// slow run, and the tree's frame and its host element's effect stood at 17
// and 19 for ten and three things read. A scope that reads each source at ONE
// place can never be counted twice, whoever else is mounted and however often
// it re-runs: its width IS the number of things it reads.
//
// So each scope below is held to the sources NAMED here, in words, for the
// arm it runs in — one width over every run it makes, equal to the count of
// those names. Each arm, eight rounds: a new outside reader, then one thing
// the view really depends on changes.

/** The tree's frame for one mode: frozen while its host is not live, it asks
 *  for the posture alone; live, it asks for everything the tree is handed. */
const FRAME_FROZEN = ["its host's posture"];
const FRAME_LIVE = [
  "its host's posture",
  "the search projection",
  "the git decoration",
  "the shown file",
  "the folder reveal",
  "the inventory",
  "the repo slot",
  "the shadow sheet",
];
/** The effect that writes one mode's host element (a `RetainedHost`): whether
 *  it is shown, whether it is out of reach and its dim class all ask for the
 *  posture, back to back — one subscription. */
const HOST_EFFECT = ["its posture"];
/** The shown file. (The door's pending request is a fifth in the app; this
 *  harness's door answers a constant.) */
const SHOWN_SELECTION = [
  "the repo slot",
  "the stored pick of the shown mode",
  "the pin a fresh read left",
  "the inventory",
];
/** The picked file as the viewer takes it, and why it is not drawn: a text
 *  file needs no terminal, so where its bytes belong is not asked. */
const BROWSE_FILE = ["the file-content read", "the browse pick"];
const BROWSE_ERROR = ["the file-content read", "the browse pick"];

for (const arm of [
  {
    name: "a git-listed tree with the gitignored overlay on",
    inventory: [
      "the mode",
      "whether the disk lists the root",
      "the tracked listing",
      "the gitignored listing",
      "the show-ignored preference",
      "the folder levels opened by hand",
    ],
    prepare: () => {
      setShowIgnoredFiles(true);
      h.tracked = trackedPaths(40);
      h.ignored = ["out/one.log", "out/two.log"];
      setBrowsePick(h.tracked[3] as string);
    },
    // A file added and the picked file rewritten on the odd rounds, the
    // overlay flipped on the even ones (off, on, off, on — so it ends on).
    change: async (round: number) => {
      if (round % 2 === 1) {
        h.tracked = [...h.tracked, `src/added-${round}.ts`];
        h.fileBody = `written in round ${round}`;
        await pump();
      } else {
        setShowIgnoredFiles(round % 4 === 0);
        flush();
      }
    },
    shown: () => [...h.tracked, ...h.ignored],
  },
  {
    name: "a folder only the disk can list",
    inventory: [
      "the mode",
      "whether the disk lists the root",
      "the root level read from disk",
      "the folder levels opened by hand",
    ],
    prepare: () => {
      setSubject(subjectListedBy("disk"));
      h.diskRoot = ["blob-000", "blob-001", "sub-000/"];
      setBrowsePick("blob-001");
    },
    change: async (round: number) => {
      h.diskRoot = [...h.diskRoot, `blob-added-${round}`];
      h.fileBody = `written in round ${round}`;
      await pump();
    },
    shown: () => h.diskRoot,
  },
  {
    name: "a diff mode",
    inventory: ["the mode", "the changed-file status"],
    prepare: () => {
      h.tracked = trackedPaths(40);
      h.local = changed(h.tracked.slice(0, 5), "M");
      setCodeMode("local");
      setBrowsePick(h.tracked[3] as string);
    },
    change: async (round: number) => {
      h.local = [...h.local, { path: `notes/added-${round}.md`, status: "?" }];
      await pump();
    },
    shown: () => h.local.map((f) => f.path),
  },
])
  it(`keeps every scope as wide as what it reads over eight busy rounds: ${arm.name}`, async () => {
    arm.prepare();
    // The mode is a signal write, and the view must be born in that mode.
    flush();
    mount();
    await pump();
    expect(h.paths).toEqual(arm.shown());
    findings();
    const settled = inventoryWidths().length;

    for (let round = 1; round <= 8; round++) {
      newOutsideReader();
      await arm.change(round);
    }

    // Once per round: each change is one the inventory depends on, and none
    // of them is told to it twice.
    expect(
      inventoryWidths().length - settled,
      "runs over the eight rounds",
    ).toBe(8);
    // ONE SCOPE OF THE NAME, the same width after every run it has ever
    // made, creation included — and that width is the count of its sources.
    for (const [name, sources] of [
      ["treeInventory", arm.inventory],
      ["codeTabShownSelection.shownSelection", SHOWN_SELECTION],
      ["browseFile", BROWSE_FILE],
      ["browseError", BROWSE_ERROR],
    ] as const) {
      const scopes = widthsOf(name);
      expect(scopes, `scopes named ${name}`).toHaveLength(1);
      expect(
        [...new Set(scopes[0])],
        `${name}'s widths, in order: ${scopes[0]?.join(", ")}`,
      ).toEqual([sources.length]);
    }
    // THE THREE MODES' FRAMES: every run of each is as wide as a frozen
    // frame or as a live one, and exactly one mode's frame ends live.
    const frames = widthsOf("codeTreeFrame");
    expect(frames, "frames").toHaveLength(3);
    for (const runs of frames)
      expect(
        runs.filter(
          (width) =>
            width !== FRAME_FROZEN.length && width !== FRAME_LIVE.length,
        ),
        `a frame's widths, in order: ${runs.join(", ")}`,
      ).toEqual([]);
    expect(
      frames.filter((runs) => runs.at(-1) === FRAME_LIVE.length),
      "live frames",
    ).toHaveLength(1);
    // THE HOSTS' EFFECTS — a mode has a host once its frame has thawed, so
    // one here — each one subscription wide at every run.
    const hosts = [...(series.get("div.spread") ?? [])]
      .filter(([id]) => retainedHostScopes.has(id))
      .map(([, runs]) => runs);
    expect(hosts, "host effects").toHaveLength(1);
    for (const runs of hosts)
      expect(
        [...new Set(runs)],
        `a host effect's widths, in order: ${runs.join(", ")}`,
      ).toEqual([HOST_EFFECT.length]);
    expect(h.paths).toEqual(arm.shown());
    expect(findings()).toEqual([]);
  });

// THE LIST DOES NOT KNOW WHOSE VIEW IT IS IN. What the tree lists is a fact
// about the repository and the mode; who owns the view is only what the list
// is STAMPED with, for an open to check before it trusts it. A list that
// carried its stamp would be a function of the owner: focus moving between
// two panes of one repository would merge the listing again, make the search
// projection compare it path by path, and rebuild the shadow sheet, for a
// list that had not changed. So the stamp is a value of its own, and it is
// the only thing a new owner moves.
const STAMPED = [
  "treeInventory",
  "codeTabTreeSearch",
  "treeShadowCss",
  "codeTab.inventoryStamp",
] as const;
const runsOfStamped = (): Record<(typeof STAMPED)[number], number> => ({
  treeInventory: runsOf("treeInventory"),
  codeTabTreeSearch: runsOf("codeTabTreeSearch"),
  treeShadowCss: runsOf("treeShadowCss"),
  "codeTab.inventoryStamp": runsOf("codeTab.inventoryStamp"),
});
/** The runs since `before`, per scope. */
const runsSince = (
  before: Record<(typeof STAMPED)[number], number>,
): Record<(typeof STAMPED)[number], number> => {
  const now = runsOfStamped();
  return {
    treeInventory: now.treeInventory - before.treeInventory,
    codeTabTreeSearch: now.codeTabTreeSearch - before.codeTabTreeSearch,
    treeShadowCss: now.treeShadowCss - before.treeShadowCss,
    "codeTab.inventoryStamp":
      now["codeTab.inventoryStamp"] - before["codeTab.inventoryStamp"],
  };
};
/** The owner the inventory is stamped for, as the open controller is told. */
const stampedOwner = (): string | undefined =>
  h.snapshot?.().inventoryScope?.owner;

for (const arm of [
  {
    name: "a git-listed tree with the gitignored overlay on",
    prepare: () => {
      setShowIgnoredFiles(true);
      h.tracked = trackedPaths(40);
      h.ignored = ["out/one.log", "out/two.log"];
    },
    shown: () => [...h.tracked, ...h.ignored],
  },
  {
    name: "a folder only the disk can list",
    prepare: () => {
      setSubject(subjectListedBy("disk"));
      h.diskRoot = ["blob-000", "blob-001", "sub-000/"];
    },
    shown: () => h.diskRoot,
  },
]) {
  it(`re-stamps a browse list, and rebuilds nothing, when only the view's owner changes: ${arm.name}`, async () => {
    arm.prepare();
    flush();
    mount();
    await pump();
    expect(h.paths).toEqual(arm.shown());
    findings();
    expect(stampedOwner()).toBe(codeOwner("test-view", "export"));
    const handed = h.paths;
    const before = runsOfStamped();

    // Another pane of the same repository takes the view.
    const otherPane = codeOwner("test-view", "other-pane");
    setSubject({ ...subject(), owner: otherPane });
    flush();

    expect(runsSince(before)).toEqual({
      treeInventory: 0,
      codeTabTreeSearch: 0,
      treeShadowCss: 0,
      "codeTab.inventoryStamp": 1,
    });
    expect(stampedOwner()).toBe(otherPane);
    expect(h.paths).toBe(handed);
    expect(findings()).toEqual([]);
  });

  it(`runs nothing when the subject is re-emitted saying the same thing: ${arm.name}`, async () => {
    arm.prepare();
    flush();
    mount();
    await pump();
    expect(h.paths).toEqual(arm.shown());
    findings();
    const handed = h.paths;
    const before = runsOfStamped();

    // The same owner, host and terminal around an EQUAL git reading in a new
    // object — what the caller's subject is whenever anything else about the
    // focused pane's record moves.
    const standing = subject();
    setSubject({ ...standing, git: { ...standing.git } });
    flush();

    expect(runsSince(before)).toEqual({
      treeInventory: 0,
      codeTabTreeSearch: 0,
      treeShadowCss: 0,
      "codeTab.inventoryStamp": 0,
    });
    expect(h.paths).toBe(handed);
    expect(findings()).toEqual([]);
  });
}

// THE SAME IN A DIFF MODE, where the list is not stamped at all: the diff
// modes list changed files, so who owns the view is no part of their answer
// or of anything beside it. Focus moving between two panes of one
// repository changes the owner and nothing the diff lists: read up front, the
// scope re-ran the inventory for that, and made the search projection compare
// the whole list again path by path. The tree itself was never handed a new
// array (that comparison keeps the one it holds), so the array check below is
// a guard, not what failed first.
it("does not rebuild a diff mode's list when only the view's owner changes", async () => {
  h.tracked = trackedPaths(40);
  h.local = changed(h.tracked.slice(0, 5), "M");
  setCodeMode("local");
  flush();
  mount();
  await pump();
  expect(h.paths).toEqual(h.local.map((f) => f.path));
  findings();
  const width = inventoryWidths().at(-1);
  const runsBefore = inventoryWidths().length;
  const handed = h.paths;

  // Another pane of the same repository takes the view.
  setSubject({ ...subject(), owner: codeOwner("test-view", "other-pane") });
  flush();

  // Two subscriptions, the mode and the status; no run for the owner alone;
  // and the tree holds the array it held.
  expect({
    width,
    runsForTheOwnerAlone: inventoryWidths().length - runsBefore,
    sameArrayHanded: h.paths === handed,
  }).toEqual({ width: 2, runsForTheOwnerAlone: 0, sameArrayHanded: true });
  expect(findings()).toEqual([]);
});

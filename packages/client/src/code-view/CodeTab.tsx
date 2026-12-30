/** CodeTab — THE Code view, the "Code tab" on screen wherever it is mounted:
 *  code review and browsing for one root.
 *
 * One file tree, three modes:
 *   - All: full repo (git-filtered) — selecting a file shows its content.
 *   - Local: working tree vs HEAD (uncommitted) — selecting a file shows the diff.
 *   - Branch: working tree vs `merge-base(origin/<default>)` — same, with a
 *     branch base. Forge-agnostic "what this branch will ship".
 *
 * The view takes everything it is about as INPUTS, and reads nothing about
 * them from anywhere else:
 *   - `subject` — whose place it shows, the host, where git stands, and a
 *     terminal or none, all from one read by the caller
 *     (`codeSubject.ts`). With no terminal, the tree, the diffs and text still
 *     draw; commenting is off, and a picture or a download says in one line
 *     why it cannot be fetched;
 *   - `state` — where its place (mode, selected file per mode, history) is
 *     kept (`codeViewState.ts`);
 *   - `queries` — its reads, all to the subject's host (`codeQueries.ts`);
 *   - `door` — its own pending "open this file at this line" request and its
 *     own way to make one (`codeDoor.ts`);
 *   - `arrangement` — the tree above the file or beside it, the mounting
 *     place's call from the room it gives (`codeSplit.ts`).
 * Whoever mounts it hands it those five. The one thing it reads besides them
 * is the tree's share of the split, one number per arrangement
 * (`codeSplit.ts`).
 *
 * The toolbar combines two independent filter axes — the scope
 * switcher (the shared `SegmentedControl`) and filename input
 * (`FileSearchInput`) — in one row. Pierre's built-in tree-header search is disabled so the
 * `FileSearchInput` is the single source of filter state, forwarded
 * via `FileTree.searchQuery`. `@kolu/solid-pierre` owns the imperative
 * Pierre lifecycle; this component is just data flow + chrome. */

import { useShown } from "../ui/shown";

import Resizable from "@corvu-next/resizable";
import {
  CODE_TAB_VIEW_ORDER,
  type CodeTabView,
  viewLabel,
} from "@kolu/padi-client/surface";
import { attachBackForwardMouse } from "@kolu/solid-browser";
import { FileTree, rowPathsCss } from "@kolu/solid-pierre";
import { RetainedHost } from "@kolu/solid-retained";
import { toError } from "@kolu/surface/run-stream";
import type { JSX } from "@solidjs/web";
import { Effect } from "effect";
import { encodeHostKey } from "kolu-common/hostKey";
import { buildTerminalFileUrl } from "kolu-common/preview";
import type {
  GitDiffMode,
  GitDiffOutput,
  GitStatusOutput,
} from "kolu-git/schemas";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { toast } from "solid-sonner";
import { CommentComposer } from "../comments/CommentComposer";
import { CommentsTray } from "../comments/CommentsTray";
import { CommentTextSurface } from "../comments/CommentTextSurface";
import { CommentView, createCommentView } from "../comments/commentView";
import { triggerDownload } from "../download";
import { runActionPromise } from "../runAction";
import { sameFields } from "../sameItems";
import { useColorScheme } from "../settings/useColorScheme";
import { filterChipAccent } from "../ui/filterChip";
import {
  mergeGitStatusEntries,
  sameGitStatusEntries,
} from "../ui/gitStatusEntries";
import {
  ChevronRightIcon,
  EyeIcon,
  FileBrowseIcon,
  FileDiffIcon,
  GitBranchIcon,
} from "../ui/Icons";
import { type ResolvedRef, resolveRef } from "../ui/lineRef";
import DocLink from "../ui/DocLink";
import { makeTreeContextMenu } from "../ui/pierreAdapters";
import {
  pierreIconConfig,
  pierreTreesIgnoredRowDecl,
  pierreTreesShadowCss,
  pierreTreesStyle,
} from "../ui/pierreTheme";
import SegmentedControl, {
  type SegmentedControlOption,
} from "../ui/SegmentedControl";
import { Z_HANDLE_INNER } from "../ui/stackLayers";
import { RESIZE_HANDLE_CLASS } from "../ui/corvuResizable";
import { MIN_CODE_PANE_SHARE } from "../right-panel/useRightPanel";
import { requestDeepLinkNavigation } from "../useDeepLinks";
import { isDesktop, isTouch } from "../useMobile";
import { padiRpcOf } from "../wire";
import BrowseDiffView from "./BrowseDiffView";
import BrowseFileDispatcher from "./BrowseFileDispatcher";
import {
  type BrowseInventory,
  diffInventory,
  diskInventory,
  mergeBrowseInventory,
} from "./browseInventory";
import type {
  CodeListingLanding,
  CodeQueries,
  ScopedCodePaths,
} from "./codeQueries";
import { readFreshCodePaths } from "./codeQueries";
import { type CodeArrangement, createCodeSplit } from "./codeSplit";
import { type CodeSubject, noTerminalToFetch } from "./codeSubject";
import {
  type CodeTabLandedInventory,
  type CodeTabOpenResolutionSource,
  type CodeTabScope,
  codeTabRepoSlotKey,
  createCodeTabOpenController,
  type OpenInCodeTabRequest,
} from "./codeTabOpenController";
import {
  codeTabShownSelection,
  type CodeTabSelectOptions,
  createCodeTabSelect,
} from "./codeTabSelectionReconcile";
import type { BrowserLocation, CodeViewState } from "./codeViewState";
import FileSearchInput from "./FileSearchInput";
import { projectFileTreeSearch } from "./fileSearch";
import type { FileWithSource, FileWithUrl } from "@kolu/solid-fileview";
import type { CodeDoor } from "./codeDoor";
import { attachPierreTouchScroll } from "./pierreTouchScroll";
import { setShowIgnoredFiles, showIgnoredFiles } from "./showIgnoredFiles";

const EMPTY_STATE: Record<GitDiffMode, string> = {
  local: "No local changes",
  branch: "No changes vs base",
};

const NO_BRANCH_BASE = "No branch base to compare";

/** The listing the shown mode's tree is built from: whether it has answered,
 *  and the failure that answered instead. */
interface TreeListing {
  readonly ready: boolean;
  readonly error: Error | undefined;
}

/** Still to answer, with no failure to show instead. */
const isLoading = (listing: TreeListing): boolean =>
  !listing.ready && listing.error === undefined;

/** How one mode's tree host stands: hidden while another mode is shown,
 *  dimmed while its own listing is loading or failed, live otherwise. */
type TreePosture = "hidden" | "dimmed" | "live";

/** What the diff pane draws: nothing yet, the failure, the binary
 *  placeholder, the rename hint, the no-changed-lines placeholder, or the diff
 *  itself. */
type DiffPane =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly error: Error }
  | { readonly kind: "binary"; readonly fileName: string | null }
  | {
      readonly kind: "renamed";
      readonly oldFileName: string;
      readonly newFileName: string;
    }
  | { readonly kind: "no-lines"; readonly fileName: string | null }
  | { readonly kind: "diff"; readonly diff: GitDiffOutput };

/** `pane` when it is of `kind`, for a `<Match>` to narrow on: one read of the
 *  pane per arm, and the arm's callback gets it typed. */
const paneOf = <K extends DiffPane["kind"]>(
  pane: DiffPane,
  kind: K,
): Extract<DiffPane, { kind: K }> | undefined =>
  pane.kind === kind ? (pane as Extract<DiffPane, { kind: K }>) : undefined;

/** The ONE empty lazy-level map: every slot that has opened no folder — and
 *  every read of another slot's levels — returns this same reference, so the
 *  merge memo and the tree below it stay silent (`UNSTABLE_MEMO_OUTPUT`). */
const NO_LOADED_LEVELS: ReadonlyMap<string, readonly string[]> = new Map();

/** The slot a listing may be stamped with: the one being shown, and only when
 *  the listing really was read for that slot's repo. An ACTIVE query re-keys
 *  and the inventory's read happen in the same flush, so the live instance
 *  needs no such guard; a PAUSED one does — it answers off the stamp its own
 *  store still carries (`createPolledQuery`'s `shownKey`), which is the whole
 *  point of the pause, so the listing's OWN repo is what refuses a value
 *  produced for the repo we left. (Both listings are keyed on the same repo,
 *  so in the steady state either both stamp or neither does.)
 *
 *  The scope is HANDED IN — the one the stamp's memo read — rather than read
 *  here: it stamps two listings, and reading the scope once per listing is
 *  reading it at two places. */
const stampOf = (
  listing: ScopedCodePaths | undefined,
  scope: CodeTabScope | null,
): CodeTabScope | null =>
  scope !== null && listing?.repoRoot === scope.repoRoot ? scope : null;

/** The flag pair for leaving kolu in a new tab, fire-and-forget: `noopener`
 *  denies the new tab a handle on kolu's `window`, `noreferrer` keeps kolu's
 *  URL — which can carry a terminal id — out of the target's `Referer`. One
 *  named constant rather than a literal at the call site, because a hand-typed
 *  copy of this pair has drifted before (`exportSessionAsHtml.ts` carries
 *  `noopener` alone, missing the second flag). */
const EXTERNAL_OPEN_FLAGS = "noopener,noreferrer";

const FileSelectHint: Component<{ label: string }> = (props) => (
  <div class="flex flex-col items-center justify-center h-full text-fg-3/40 gap-2">
    <FileDiffIcon class="w-8 h-8 opacity-40" />
    <span class="text-[11px]">{props.label}</span>
  </div>
);

/** The pane for a file whose diff has nothing to draw, and why. */
const NoDiffHint: Component<{
  testId: string;
  label: string;
  fileName: string | null;
}> = (props) => (
  <div
    class="flex flex-col items-center justify-center h-full text-fg-3/40 gap-2"
    data-testid={props.testId}
  >
    <FileDiffIcon class="w-8 h-8 opacity-40" />
    <span class="text-[11px]">{props.label}</span>
    <span class="text-[10px] text-fg-3/30">{props.fileName}</span>
  </div>
);

// The Code-tab toolbar's icon button — ONE chrome for every toolbar affordance
// (the nav arrows, the show-ignored eye), so the shared hit target and its
// touch sizing (driven by the toolbar row's `data-touch` via the group variant)
// live here rather than in hand-synced copies. `pressed` paints via `class`
// so the ARIA fact and the paint share one source, per the convention
// `KavalAttachSection` documents.
const ToolbarIconButton: Component<{
  testId: string;
  label: string;
  title: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
  children: JSX.Element;
}> = (props) => (
  <button
    type="button"
    data-testid={props.testId}
    aria-label={props.label}
    aria-pressed={
      props.pressed === undefined ? undefined : props.pressed ? "true" : "false"
    }
    title={props.title}
    disabled={props.disabled}
    onClick={props.onClick}
    // The repo's one accent-vs-neutral toggle grammar, shared with the dock's
    // activity-window and ☾ chips — so a change to what "actively filtering"
    // looks like is one edit, not three that drift apart.
    class={[
      "grid h-5 w-5 group-data-touch/toolbar:h-7 group-data-touch/toolbar:w-7 shrink-0 place-items-center rounded transition-colors hover:bg-surface-2/60 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent",
      filterChipAccent(props.pressed === true),
    ]}
  >
    {props.children}
  </button>
);

// Browser-style back/forward toolbar button — the two variants differ only by
// direction.
const NavButton: Component<{
  direction: "back" | "forward";
  disabled: boolean;
  onClick: () => void;
}> = (props) => {
  const back = props.direction === "back";
  return (
    <ToolbarIconButton
      testId={`code-tab-${props.direction}-button`}
      label={back ? "Go back" : "Go forward"}
      title={back ? "Go back (Alt+←)" : "Go forward (Alt+→)"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <ChevronRightIcon class={["h-3.5 w-3.5", { "rotate-180": back }]} />
    </ToolbarIconButton>
  );
};

const CodeTab: Component<{
  /** What the view is about — see the header. */
  subject: CodeSubject;
  /** Where its place is kept. */
  state: CodeViewState;
  /** Its reads, all to the subject's host. */
  queries: CodeQueries;
  /** Its own open-request door. */
  door: CodeDoor;
  /** The tree above the file, or beside it. */
  arrangement: CodeArrangement;
}> = (props) => {
  const { themeTypeLiteral: diffTheme } = useColorScheme();
  const shown = useShown();
  // The query set is the view's for its whole life: it leases its visibility
  // on it once, here, and reads every query off that same set. Read ONCE, as
  // a snapshot (`untrack`), because that is what "for its whole life" means —
  // every mounting place hands the same set over for as long as the view
  // lives, so a body-level read of `props.queries` can never go stale, and
  // reading it untracked keeps a component body free of a reactive read.
  const {
    localStatus,
    branchStatus,
    activeStatus,
    allPaths,
    ignoredPaths,
    diskRootLevel,
    diff,
    fileContent,
    lease,
    listings,
  } = untrack(() => props.queries);
  // The shown pick rides on the same lease, through a thunk because
  // `shownFile` is derived further down: it is what pauses the file-content
  // query once this view stops showing that file.
  lease(shown, () => shownFile());
  // The tree's share is a preference per arrangement, not part of a view's
  // place.
  const split = createCodeSplit(() => props.arrangement);

  // ── ONE VALUE IS ONE MEMO, AND A SCOPE READS EACH SOURCE AT ONE PLACE ──
  // The rule every scope in this file follows. Solid counts SUBSCRIPTIONS,
  // not distinct sources: a scope that reads a source, then something else,
  // then that source again holds it twice once any other scope has subscribed
  // in between, so a scope that reads one thing at several places grows wider
  // the busier the page is. So each fact below is worked out in ONE scope of
  // its own, and a scope that needs it reads that memo once and binds it to a
  // local. A helper that hides a reactive read is a read wherever it is
  // called; the helpers here are therefore memos, or pure functions of a
  // value their caller has already read.
  //
  // THE SUBJECT'S FACTS. The subject is one value from the caller, re-emitted
  // whenever anything about the focused pane moves; each fact a scope below
  // needs is taken from it once, here, and is silent while that fact stands.
  /** Where the subject stands with git. A fresh record per subject, so it is
   *  gated on its fields: the same root, listed the same way, is the same
   *  reading. */
  const git = createMemo(() => props.subject.git, {
    name: "codeTab.git",
    equals: sameFields,
  });
  /** The terminal whose route serves a file's bytes, or none. */
  const terminalId = createMemo(() => props.subject.terminalId, {
    name: "codeTab.terminalId",
  });

  // Read `codeMode` directly rather than projecting it from `activeTab`.
  // CodeTab now stays mounted across the Inspector tab toggle (#818); a
  // projection-with-fallback (`activeTab.kind === "code" ? mode : "local"`)
  // would flip `view()` from the persisted mode (e.g. `"browse"`) to the
  // fallback `"local"` while Inspector is active, then back on return —
  // a real value transition that fires the `slotKey` effect and
  // wipes selection on every Inspector round-trip in non-local modes.
  const view = () => props.state.codeMode();
  const setView = (mode: CodeTabView) => props.state.setCodeMode(mode);

  // Tree right-click menu: "Copy path" and "Download", plus view-switch
  // entries (All files ⇄ Local / Branch diff). Built once — the hooks are read
  // fresh on each right-click, so the closure tracks the live mode even though
  // Pierre snapshots the menu config at mount. For a file row, navigation seeds
  // the destination view's selection slot *before* switching so the same file
  // lands selected there (a file absent from that view's changed set — e.g. an
  // untracked file in Branch mode, or anything in a base-less Branch — is
  // written to a slot that is not the shown one, so the reconcile judges it on
  // the frame the switch publishes and clears it there; the view still
  // switches, the asked-for behavior). For a directory row `path` is null
  // (directories aren't selectable), so the target keeps its own last pick.
  const renderTreeMenu = makeTreeContextMenu({
    view,
    navigate: (target, path) => {
      // This guard is the *single* enforcement point for the adapter's
      // documented "null = leave the target's slot untouched" contract
      // (pierreAdapters.ts `TreeContextMenuHooks.navigate`): a null path is the
      // adapter's "directories aren't selectable" verdict, so the target keeps
      // its own last pick. It is load-bearing, not removable defensive code —
      // the adapter never calls setSelectedFile itself, so the no-op lives only
      // here. `select` can't absorb the guard: its unconditional setSelectedFile
      // runs before the record check, so `select(target, null)` would *delete*
      // the slot (useRightPanel.ts) — the opposite of "keep last pick". The
      // no-op must stay in front of the funnel unless those null semantics
      // change first.
      //
      // A real pick routes through `select` — the same funnel tree clicks and
      // the terminal-link front door use — so this cross-mode jump records a
      // (target, path) history entry like every other navigation. (It used to
      // call setSelectedFile directly and skip recordNavigation, so back/forward
      // stepped straight over right-click "Open in <mode>" jumps.)
      if (path !== null) select(target, path);
      setView(target);
    },
    viewsAvailable: () => lister() !== "disk",
    // The tree's own decoration, read at right-click time — the adapter uses
    // its `deleted` rows to withhold Download (a diff view's deleted file has
    // no bytes left to fetch). Read through a thunk: `treeGitStatus` is declared
    // below this factory (the hooks are only ever invoked at click time, but the
    // object literal itself is built now).
    gitStatus: () => treeGitStatus(),
    // Save the row's bytes under its base name, through the same per-terminal
    // file route the preview pipeline streams from — on the SUBJECT's host, so
    // a remote host's file is read on THAT host, not the local default. The
    // route is a terminal's, so with no terminal in the subject there is no
    // address, and the menu says so. The download must be triggered
    // synchronously inside the click — an `await` here would spend the user
    // gesture and the browser could refuse the save.
    download: (path) => {
      const id = terminalId();
      if (id === null) {
        // Surfaced, not swallowed: the menu's click handler closes on return,
        // so a failure here would otherwise leave the user with nothing at all.
        toast.error(noTerminalToFetch(path));
        return;
      }
      triggerDownload(
        buildTerminalFileUrl(encodeHostKey(props.subject.host), id, path),
        path.slice(path.lastIndexOf("/") + 1),
      );
    },
  });

  // Where the subject stands with git: still being sensed, outside any repo,
  // or in one. The empty-state copy tells "not checked yet" apart from "not a
  // repo".
  const gitKind = createMemo(() => git().kind, { name: "codeTab.gitKind" });
  // The repo root to browse, or `null` when there is nothing to browse yet or
  // at all — every consumer of a root needs a root, whichever case it is.
  const repoPath = createMemo(
    () => {
      const reading = git();
      return reading.kind === "repo" ? reading.root : null;
    },
    { name: "codeTab.repoPath" },
  );
  // Who lists that root — git, or the disk when git cannot (a bare
  // repository's folder). Disk mode is browse-only (the state's `codeMode`
  // answers "browse" there, through `codeModeFor`), has no scope switch or eye
  // toggle, and builds its tree from one level per opened folder.
  const lister = createMemo(
    () => {
      const reading = git();
      return reading.kind === "repo" ? reading.lister : null;
    },
    { name: "codeTab.lister" },
  );
  const readsFromDisk = createMemo(() => lister() === "disk", {
    name: "codeTab.readsFromDisk",
  });
  const isDiffView = createMemo(() => view() !== "browse", {
    name: "codeTab.isDiffView",
  });

  // Selection is per owner, keyed by mode, kept by the state (the Right
  // panel's in `TerminalMetadata.rightPanel.selectedFileByMode`, per pane).
  // Each (owner, mode) slot owns its own pick — switching modes restores that
  // mode's last file; switching panes (main ⇄ split) restores that pane's last
  // (file, mode) pair.
  //
  // The complete Code-tab owner is one value. Navigation requests, async
  // completion guards, and slot resets all use this same host + owner + repo
  // + mode identity, so switching between equivalent-looking pane slots
  // still retires owner-scoped work. The owner and the root come from the
  // SAME subject — one read by the caller — never an owner from one source
  // joined with a root from another.
  //
  // ONE VALUE IS ONE MEMO: a reader holds one subscription to the scope
  // however often it asks, instead of walking the subject and the mode in its
  // own scope each time. Gated on its fields, so a subject re-emitted with the
  // same host, owner, root and mode is the same scope.
  const currentScope = createMemo(
    (): CodeTabScope | null => {
      // The subject, read ONCE: the owner, the host and the root of one
      // emission, never an owner from one joined with a root from another.
      const { owner, host, git: reading } = props.subject;
      if (owner === null || reading.kind !== "repo") return null;
      return { host, owner, repoRoot: reading.root, mode: view() };
    },
    { name: "codeTab.scope", equals: sameFields },
  );
  /** WHERE A FILE'S BYTES AND ITS COMMENTS BELONG — the subject's host and
   *  terminal, or `null` with no terminal: then a text file still draws and
   *  only commenting is off. */
  const fileAt = createMemo(
    () => {
      const { terminalId: id, host } = props.subject;
      return id === null ? null : { host: encodeHostKey(host), terminalId: id };
    },
    {
      // Two strings rebuilt into a record on every subject tick: compare the
      // strings, so a re-emitted subject naming the same terminal does not
      // republish an equal location to the viewer and its comment plumbing.
      equals: (a, b) => a?.host === b?.host && a?.terminalId === b?.terminalId,
    },
  );
  /** THE SELECTED FILE, as the viewer takes it — the query's wire variant
   *  projected onto `@kolu/solid-fileview`'s two shapes.
   *
   *  The URL for a binary is built HERE, where the terminal is read, and not
   *  in the query: the query is keyed on (repo, file) so a focus move between
   *  two panes showing the same file never blanks the view, and the terminal
   *  named in the URL therefore has to come from the subject being SHOWN — a
   *  URL left naming a pane that has since closed would 404 the preview. `?v=`
   *  is the content hash, so a real change reloads the img/iframe while an
   *  identical-content rewrite does not. With no terminal there is no URL to
   *  build; {@link browseError} says why. */
  const browseFile = createMemo((): FileWithSource | FileWithUrl | null => {
    const content = fileContent().value;
    const path = props.state.selectedFile("browse");
    if (content === undefined || path === null) return null;
    if (content.kind === "text")
      return {
        path,
        source: { content: content.content, truncated: content.truncated },
      };
    const at = fileAt();
    return at === null
      ? null
      : {
          path,
          url: `${buildTerminalFileUrl(at.host, at.terminalId, path)}?v=${content.previewTag}`,
        };
  });
  /** Why the selected file is not drawn: the read failed, or it is bytes only
   *  a terminal's route can fetch and the subject has none. */
  const browseError = createMemo((): Error | undefined => {
    const read = fileContent();
    if (read.error !== undefined) return read.error;
    const path = props.state.selectedFile("browse");
    return path !== null && read.value?.kind === "binary" && fileAt() === null
      ? new Error(noTerminalToFetch(path))
      : undefined;
  });
  /** The STORED pick of the shown mode — one value, so one memo: its readers
   *  hold it once instead of the mode and that mode's pick each. */
  const selectedPath = createMemo(
    (): string | null => props.state.selectedFile(view()),
    { name: "codeTab.selectedPath" },
  );
  // The single selection funnel, grounded in the standing inventory frame:
  // see `createCodeTabSelect`. `treeInventory` is declared below, so it is
  // reached through a thunk. It PLANS — every read the write needs happens
  // when the plan is taken — and `select` is the gesture form: plan and run
  // in one breath, which is what a click is.
  const planSelect = createCodeTabSelect({
    view,
    inventory: () => {
      const { paths, pending } = treeInventory();
      return { paths, pending };
    },
    planSelectedFile: (mode, path) => props.state.planSelectedFile(mode, path),
    planNavigation: (loc) => props.state.planNavigation(loc),
  });
  const select = (
    mode: CodeTabView,
    path: string | null,
    opts?: CodeTabSelectOptions,
  ): void => planSelect(mode, path, opts)();
  const repoSlotKey = createMemo(() => codeTabRepoSlotKey(currentScope()));

  // This view's own comment draft and its composer (`createCommentView`),
  // provided to every surface drawn inside it. The composer is dismissed on
  // navigation, below — the anchor it keys on reads the SHOWN file, which is
  // derived further down.
  const comments = createCommentView();
  const composer = comments.composer;

  // Filename filter — drives Pierre's tree filter externally. STAMPED with the
  // repo slot it was typed for, and read back only for that slot: the needle
  // was scoped to the previous file set, so another slot reads the default
  // instead of an effect clearing it one flush after the switch (which
  // published a tree filtered by the previous repo's needle for that frame).
  // Written `untrack`ed — `finishOpenRequest` writes it from the effect phase.
  const [searchState, setSearchState] = createSignal<{
    slot: string | null;
    needle: string;
  }>({ slot: null, needle: "" });
  const searchQuery = createMemo(
    (): string => {
      const state = searchState();
      return state.slot === repoSlotKey() ? state.needle : "";
    },
    { name: "codeTab.searchQuery" },
  );
  const setSearchQuery = (needle: string): void => {
    const slot = untrack(repoSlotKey);
    // A write of the needle this slot already READS is not a change: retyping
    // the same text, or the folder reveal below clearing a filter that is
    // already clear, would otherwise mint a fresh state object and wake every
    // reader of the projected tree. Hand back the held object instead, so the
    // signal's identity check keeps them all silent. The comparison is the
    // one `searchQuery` makes — a stamp from another slot reads as the empty
    // default, so re-stamping it with that same empty needle changes nothing
    // on screen either.
    setSearchState((prev) =>
      (prev.slot === slot ? prev.needle : "") === needle
        ? prev
        : { slot, needle },
    );
  };

  // ── Selection-stability invariants ─────────────────────────────────
  // CodeTab survives right-panel tab toggles and panel collapse (#818)
  // — every reactive surface stays alive across UI state changes that
  // previously destroyed and rebuilt it. Two independent sources of
  // spurious `selectedPath = null` would fire without explicit guards:
  //
  //   1. `pending()` gate on the membership check — gitStatus / fsList
  //      stream resubscribes briefly drop the tree's paths to `[]`; without
  //      the gate, the membership check reads transient empty as
  //      "selected file is missing" and deletes the slot.
  //   2. `handleSelect` ignores Pierre's `null` events — Pierre fires
  //      `onSelectionChange([])` from `resetPaths` and tear-down, not
  //      just user deselect; the Code tab has no UX for explicit
  //      deselect anyway (user switches by clicking another file).
  //
  // (Repo / view transitions used to be a third churn source — the
  // resetKey effect cleared selection on every (repoPath, view) change.
  // Per-slot storage above makes that clear obsolete: the new slot's
  // value is already correct without writing through. slotKey effect now
  // only clears `searchQuery`, which is genuinely shared across slots.)

  // The three git status streams, the browse file list, and the diff come from
  // the query set this view was handed — for the Right panel, STABLE windows
  // over the shown host's RETAINED set (`hostCodeTab`, padi W9), so a
  // switch-BACK — and a `canvasMode` round-trip that unmounts this tab — reads
  // the held value with no blank and no `pending` window. The local names are
  // the readers' (`treeGitStatus`, `scopeSegments`, the diff Match, the
  // selection-stability effects, `treeListing`).
  // `localStatus`/`branchStatus` stay warm whenever there's a repo (Local /
  // Branch badges, base/ref, browse overlay); in Branch, the un-fetched-base
  // `WorktreeBaseBranchMissing` raises no toast from the passive `branchStatus`
  // but shows its sentence in this view's error banner. `activeStatus`
  // is the view-keyed active read — entering Branch performs a fresh read, never a stale
  // error. The queries' INPUTS are the caller's (subject + state); this
  // component only READS their values and WRITES selection.
  //
  // EACH READ IS ONE VALUE — what it answers, whether it has answered, and
  // the failure that answered instead (`createPolledQuery.ts`'s reading) — so
  // a scope below asks a read once and takes the fields it needs.

  // RETIRE THE READS STILL IN FLIGHT when the REPO SLOT changes. That is all
  // this effect does: the slot-scoped STATE — the filename filter, the standing
  // folder reveal and the lazily-loaded folder levels — is stamped with the
  // slot it was written for and reads the default under any other slot, so
  // none of it has to be cleared by a write one flush after the switch. (It
  // used to be, and that frame published the NEW repo's paths with the OLD
  // repo's loaded levels, needle and reveal.)
  //
  // A read of the previous repo resolving afterwards would otherwise write its
  // listing under an identical folder name — repo-relative keys collide across
  // repos (`out/` exists in both). Aborting is belt; the landing's own
  // issued-slot check is braces. The tree's own record of which lazy
  // directories are open is invalidated by the same key, via `lazyEpoch` below.
  //
  // `repoSlotKey` is memoized, so this fires only when the tuple genuinely
  // changes — a compute that rebuilt the tuple inline would re-run on every
  // incidental tick of `repoPath()` (metadata cell) or `view()` (per-terminal
  // in-memory store).
  createEffect(
    repoSlotKey,
    () => {
      for (const ctl of inFlight.values()) ctl.abort();
      inFlight.clear();
    },
    { defer: true, name: "retireSlotReads" },
  );

  // Highlight-session record for the latest handled door request. Holds
  // the full request object (reference identity discriminates two
  // structurally-identical clicks — every door mints a fresh object per
  // call) alongside the resolved path. Storing the request here lets
  // `selectedRange` derive its value without re-running `resolveRef`
  // (single resolution site per request). Reset by a manual tree-click to a
  // different file so navigating back doesn't resurrect the line range.
  const [handled, setHandled] = createSignal<{
    request: OpenInCodeTabRequest;
    resolvedPath: string | null;
  } | null>(null);
  const [freshSelection, setFreshSelection] = createSignal<{
    request: OpenInCodeTabRequest;
    path: string;
  } | null>(null);

  // Directory-reveal target for the terminal folder-link front door. A folder
  // ref (`packages/client/`) isn't a selectable file, so instead of `select`ing
  // it we hand the tree a "reveal this directory" request — expand it + its
  // ancestors and scroll it into view, leaving the shown file untouched. The
  // request **stands** (it is not consumed) so `FileTree` re-applies it on every
  // remount: the live `fsListAll` stream resubscribes under load and briefly
  // unmounts/remounts the tree, and a consume-once reveal was lost in that
  // window (the folder came back collapsed — a darwin-CI flake). It is cleared
  // on the next real navigation instead — a file pick (`handleSelect`) — and a
  // reveal asked for one repo slot is simply not read under another, so it
  // never re-scrolls to a stale folder. A fresh object per request re-fires the
  // reveal on a repeat click of the same folder.
  const [revealState, setRevealState] = createSignal<{
    slot: string | null;
    dir: { path: string } | null;
  }>({ slot: null, dir: null });
  const revealDir = createMemo(
    (): { path: string } | null => {
      const state = revealState();
      return state.slot === repoSlotKey() ? state.dir : null;
    },
    { name: "codeTab.revealDir" },
  );
  const setRevealDir = (dir: { path: string } | null): void => {
    setRevealState({ slot: untrack(repoSlotKey), dir });
  };

  // One level of contents per lazy directory the user has opened, keyed by
  // Pierre's folder key. `fs.listIgnored` collapses a wholly-ignored
  // directory to its name alone — one `node_modules/` row instead of thousands
  // — which left those rows expandable but empty (#2091); this holds what an
  // expand read back so the merge can substitute it for the collapsed key. On a
  // folder git cannot list, every folder is such a directory.
  //
  // STAMPED with the repo slot the levels were read under, because those keys
  // are repo-relative and collide across repos (`out/` exists in both): reading
  // them back only under their own slot is what keeps one repo's build output
  // out of another's tree — including in the frame the slot itself moves, which
  // a clearing write could only reach one flush later. A landing re-checks the
  // slot it was ISSUED under, so a read that outlives its repo writes nothing.
  //
  // Deliberately NOT a `createPolledQuery` beside the two listings in the
  // query set: those are keyed by REPO and refreshed by the repo-change
  // pulse, whereas this is keyed by DIRECTORY and driven by a click. The
  // watcher's ignore set is built from `listIgnored`, so an ignored path emits
  // no pulse by construction — there is no pulse to ride, and inventing one
  // would mean watching exactly the churn (`node_modules`, build output) the
  // ignore set exists to keep out. Re-expanding a folder is the refresh
  // instead: the wrapper reports every expansion, so a collapse-and-reopen
  // re-reads the level.
  const [loadedState, setLoadedState] = createSignal<{
    slot: string | null;
    levels: ReadonlyMap<string, readonly string[]>;
  }>({ slot: null, levels: NO_LOADED_LEVELS });
  const loadedChildren = createMemo(
    (): ReadonlyMap<string, readonly string[]> => {
      const state = loadedState();
      return state.slot === repoSlotKey() ? state.levels : NO_LOADED_LEVELS;
    },
    { name: "codeTab.loadedChildren" },
  );
  /** Record one lazy level under the slot the read was ISSUED for. A fresh Map
   *  per write: the merge memo reads this by reference, and an in-place `set`
   *  would leave the tree painting the previous level. */
  const recordLoadedLevel = (
    slot: string | null,
    dirPath: string,
    paths: readonly string[],
  ): void => {
    if (slot !== untrack(repoSlotKey)) return;
    setLoadedState((previous) => ({
      slot,
      levels: new Map(
        previous.slot === slot ? previous.levels : NO_LOADED_LEVELS,
      ).set(dirPath, paths),
    }));
  };

  // The newest read per directory, as a controller rather than a bookkeeping
  // pair. A rapid expand → collapse → expand is three store ticks, so the
  // second expand fires before the first read resolves — two calls in flight
  // for one `dirPath`, resolving in completion order rather than issue order.
  // A repo/host switch supersedes every read the same way, since
  // `loadedChildren` is keyed by a REPO-RELATIVE path and those collide across
  // repos by construction (`out/`, `dist/`, `node_modules/`).
  //
  // Aborting the predecessor makes "is this response still wanted" ONE fact
  // both callbacks read, rather than two conditions each has to repeat and can
  // drift on. Not reactive: nothing renders from it.
  //
  // The controller is now the INTERRUPTION driver, not just a bookkeeping flag:
  // `runActionPromise(effect, signal)` ties the read's fiber to it, so an abort
  // really tears the in-flight read down here rather than merely disowning its
  // answer. What it still cannot do is stop the host: a padi procedure carries
  // no cancellation token over the wire (D10/#18), so a superseded read runs to
  // completion there — one bounded `readdir` per superseded expand, which is
  // cheap. The `.aborted` checks below stay for the reason `attachAttempts`
  // states: interruption is asynchronous, so a frame already past its last
  // suspension can still arrive, and the gate is what refuses it.
  //
  // `<FileTree>`'s lazy-load contract is a `Promise` (it is
  // `@kolu/solid-pierre`'s, not ours), so this is a run edge — through the
  // package's one named bridge.
  const inFlight = new Map<string, AbortController>();

  const loadLazyDirectory = (dirPath: string): Promise<void> => {
    const p = untrack(repoPath);
    if (!p) return Promise.resolve();
    // The slot this read is issued under: its answer belongs to that slot and
    // to no other.
    const slot = untrack(repoSlotKey);
    inFlight.get(dirPath)?.abort();
    const ctl = new AbortController();
    inFlight.set(dirPath, ctl);
    return runActionPromise(
      padiRpcOf(props.subject.host)
        .fs.listDirectory({ repoPath: p, dirPath })
        .pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (ctl.signal.aborted) return;
              recordLoadedLevel(slot, dirPath, result.paths);
            }),
          ),
          Effect.tapError((err) =>
            Effect.sync(() => {
              // A superseded read owns no outcome — neither the write nor the
              // toast, since a failure that belongs to a repo the user has already
              // left is not theirs to see.
              if (ctl.signal.aborted) return;
              toast.error(`Failed to list ${dirPath}: ${toError(err).message}`);
            }),
          ),
          // The failure PROPAGATES (this rejects the promise) so `<FileTree>`
          // forgets the expansion it recorded: without that the folder stays
          // open-and-empty for the rest of the mount with no way to refetch short
          // of collapsing it by hand.
          Effect.asVoid,
          // `ensuring`, so this also runs when the fiber is INTERRUPTED — the case
          // a `.finally` on a promise Effect had already stopped awaiting would
          // have missed. Retire this read's own entry, guarded on identity so a
          // newer read for the same directory keeps its controller. Without it the
          // map only ever shrank on a repo switch, so browsing many ignored
          // folders in one repo accumulated a settled entry per directory for the
          // life of the session.
          Effect.ensuring(
            Effect.sync(() => {
              if (inFlight.get(dirPath) === ctl) inFlight.delete(dirPath);
            }),
          ),
        ),
      ctl.signal,
    );
  };

  /** THE LANDING, PLANNED. The open controller hands its answer over from
   *  three phases — the handler that raised the request, its own effect's
   *  COMPUTE, and the fresh read's fibre — and only the writes below may run
   *  in the effect phase. So everything that READS (the grounding frame, and
   *  the place the selection is written to) happens HERE, when the plan is
   *  taken, and what comes back writes and reads nothing. */
  const planOpenLanding = (
    req: OpenInCodeTabRequest,
    resolved: Exclude<ReturnType<typeof resolveRef>, null>,
    source: CodeTabOpenResolutionSource,
  ): (() => void) => {
    if (resolved.kind === "directory") {
      // A folder ref reveals (expands + scrolls to) the directory in the
      // tree without changing the shown file — selection stays put, and
      // the request leaves no line highlight, mirroring the not-found
      // branch. The reveal isn't a content navigation, so it's not
      // recorded in back/forward history.
      //
      // Resolution ran against the full inventory's paths, but the mounted
      // tree shows `treeSearch().projectedPaths` — a *filtered* set when a
      // browse search is active. A folder outside the current filter has no
      // row to reveal, so the request would be silently consumed with
      // nothing on screen. Clear the search first: the projection falls
      // back to the full tree, the target row exists, and the reveal lands.
      return () => {
        setSearchQuery("");
        setRevealDir({ path: resolved.path });
        setFreshSelection(null);
        setHandled({ request: req, resolvedPath: null });
      };
    }
    const rel = resolved.path;
    // Record the front-door open in history *with* its line ref, so a
    // later back() re-issues it through this same pipeline and repaints
    // the highlight (cheap-v1 "restore where you were"). Idempotent on
    // mode+path, so a re-click of the same path:line refreshes the entry
    // in place rather than deepening history. A programmatic
    // `select(..., rel)` no longer echoes back through `onSelect` — the
    // #1841 provenance gate drops any selection no user gesture caused — so
    // this ref is safe; only a later USER re-click of the same file reaches
    // `handleSelect`, whose `record` guard keeps it from clobbering the ref.
    // The writes share one microtask flush, so downstream readers see them
    // together — and that is why the fresh read's proof is declared to the
    // plan directly: the pin the write below mints is not readable by the
    // grounding, which would otherwise judge a just-proved path against a
    // retained inventory that has not published it.
    const seat = planSelect(req.scope.mode, rel, {
      proven: source === "fresh",
      ref:
        req.ref.startLine !== null && req.ref.endLine !== null
          ? { startLine: req.ref.startLine, endLine: req.ref.endLine }
          : undefined,
    });
    return () => {
      setFreshSelection(
        source === "fresh" ? { request: req, path: rel } : null,
      );
      seat();
      setHandled({ request: req, resolvedPath: rel });
    };
  };

  // Highlight range derives from the consume-once record: if the
  // request we last handled matches the latest pending one AND its
  // resolved path is still the rendered file, surface the line
  // range. Any navigation away (user tree-click, mode switch) flips
  // `selectedPath` and naturally invalidates the memo — no second
  // resolution call.
  //
  // No `equals` override: two clicks on the same `path:line` produce
  // structurally identical `{start, end}` but distinct request
  // objects (every open on a door mints a fresh one), so the
  // memo emits a fresh value on every click. Pierre's
  // `InteractionManager.setSelection` re-renders when the selection
  // is "dirty" — and tearing down the gutter (panel collapse,
  // virtualizer recreate) leaves `renderedSelectionRange === null`,
  // which dirties it. Re-emitting per click is what re-paints the
  // highlight in that case; the same content equality the old
  // override gated on would silently drop the re-paint.
  const selectedRange = createMemo<{
    start: number;
    end: number;
  } | null>(() => {
    const req = props.door.pending();
    if (!req) return null;
    const h = handled();
    if (!h || h.request !== req || h.resolvedPath === null) return null;
    if (h.resolvedPath !== selectedPath()) return null;
    // No-line refs (`src/Main.hs` with no `:N`) open the file with no
    // highlight — the user asked for the file, not a specific line.
    if (req.ref.startLine === null || req.ref.endLine === null) return null;
    return { start: req.ref.startLine, end: req.ref.endLine };
  });

  /** The tree's file inventory AND its readiness, minted together as ONE
   *  value — never a bare array a consumer then pairs with a readiness it
   *  picks itself. Browse now has TWO authorities (the tracked `fs.listAll`
   *  listing and the idle-unless-toggled gitignored overlay), landing at
   *  different ticks; a consumer that reads the merged array while checking
   *  only `allPaths.pending()` treats a half-loaded tree as authoritative and
   *  drops the user's selection in that window. Same rule the surface's
   *  `health().live` states: read the complete fact, never hand-AND one leg.
   *  Adding a third source later changes this memo and nothing else.
   *
   *  The overlay's `pending` leg is gated on the toggle because an idle query
   *  reports `pending` forever (`createPolledQuery`'s reading answers nothing
   *  and stays pending while the input key is `null`) — with the toggle off it
   *  is idle by design, not loading.
   *
   *  WHOSE VIEW THIS IS, IS NOT PART OF IT. The list is a fact about the
   *  repository and the mode; the owner it may be trusted for is
   *  {@link inventoryStamp}'s, a value of its own. Were the two one value, a
   *  focus move between two panes of one repository (a new owner, the same
   *  root and mode) would merge the whole listing again, have the search
   *  projection compare it path by path, and rebuild the shadow sheet, for a
   *  list that had not changed.
   *
   *  EACH SOURCE IS READ AT ONE PLACE PER RUN — the mode, and each
   *  listing with its readiness. Solid counts subscriptions, not distinct
   *  sources: a scope that reads a source again later in the same run is
   *  given a second subscription to it whenever another scope has subscribed
   *  in between. This memo used to ask the mode at four places and each
   *  listing through two faces, so it gained subscriptions at every re-run
   *  (39, 47, 56 … 183 over one browser scenario, and Solid's wide-scope
   *  check judges 200). Read at one place, a source can never be counted
   *  twice: the memo's width is its distinct sources, whatever else is
   *  mounted and however often it re-runs. `CodeTab.wideDeps.test.tsx` holds
   *  that flat for every arm below. */
  const treeInventory = createMemo<BrowseInventory>(() => {
    // The diff views list CHANGED files, where a gitignored path can't appear —
    // so there is no overlay and no collapsed directory to expand. Built
    // through the type's own constructor so a new field can't be forgotten here.
    if (view() !== "browse") {
      const changed = activeStatus();
      return diffInventory(
        changed.value?.files.map((f) => f.path) ?? [],
        changed.pending,
      );
    }
    // Copy `paths` out rather than handing a listing's own array on:
    // everything downstream of this memo — the search projection, the frozen
    // tree frame, Pierre's own expansion reconcile — decides whether anything
    // moved by REFERENCE, so each published inventory must be its own array.
    // `mergeBrowseInventory` spreads for exactly that reason (its own note
    // says so), matching the diff branch's `.map()` below.
    //
    // One source per listing, and a listing that re-read the same content
    // keeps its reference: `createPolledQuery` publishes the whole answer as a
    // VALUE gated on `framesEqual`, so this memo tracks one source per query
    // however many thousand paths a repository has, and a watcher pulse that
    // changed nothing never re-runs it at all.
    //
    // The gitignored overlay rides its own idle-unless-toggled query, so its
    // entries join here: collapsed paths whose trailing slash marks a
    // fully-ignored directory — one childless row, so `node_modules` never
    // enumerates. The merge's three rules (absent≠empty, tracked wins the
    // overlap, readiness covers only the consulted sources) live in
    // `mergeBrowseInventory`, where a table test pins each one.
    if (readsFromDisk()) {
      const rootLevel = diskRootLevel();
      return diskInventory(
        rootLevel.value?.paths,
        loadedChildren(),
        rootLevel.pending,
      );
    }
    const tracked = allPaths();
    const ignored = ignoredPaths();
    return mergeBrowseInventory(
      tracked.value?.paths,
      ignored.value?.paths,
      loadedChildren(),
      {
        trackedPending: tracked.pending,
        ignoredPending: ignored.pending,
        showIgnored: showIgnoredFiles(),
      },
    );
  });

  /** THE OWNER THE INVENTORY MAY BE TRUSTED FOR — the shown scope, when every
   *  listing the tree was built from was read for that scope's repository
   *  ({@link stampOf}'s rule), else `null`. The open controller checks an
   *  open against it before answering off the inventory.
   *
   *  It reads what the stamp is made of and nothing of the list: the scope
   *  (which carries the mode), who lists the root, each consulted listing's
   *  own root, and the show-ignored preference — the overlay is consulted
   *  only while it is on. The diff modes stamp nothing: their changed-file
   *  status is not owner-stamped, and a user open there takes the
   *  fixed-host fresh-read path instead of trusting the inventory.
   *
   *  It answers the scope memo's own object, so a listing that lands for
   *  the same repository re-runs this and tells its reader nothing. */
  const inventoryStamp = createMemo(
    (): CodeTabScope | null => {
      const scope = currentScope();
      if (scope === null || scope.mode !== "browse") return null;
      if (readsFromDisk()) return stampOf(diskRootLevel().value, scope);
      const trackedStamp = stampOf(allPaths().value, scope);
      if (trackedStamp === null || !showIgnoredFiles()) return trackedStamp;
      return stampOf(ignoredPaths().value, scope);
    },
    { name: "codeTab.inventoryStamp" },
  );

  /** A LISTING THAT HAS JUST ANSWERED, as an inventory THIS view may land an
   *  open off — or `null` when it is not one.
   *
   *  The landed listing's own paths, not the merged tree
   *  (`treeInventory`): this is read from the query's completion, before the
   *  flush, where every write Solid has taken is still staged — so the merge
   *  would answer with the listing this one replaces. The other sources are
   *  readable because the answer did not touch them, but there is nothing to
   *  gain: an open the landed listing cannot resolve falls to the
   *  authoritative fresh read, which is where it was headed anyway.
   *
   *  Only the listing the SHOWN view lists from, and only in browse: the
   *  diff modes list changed files, a disk-listed root is listed by
   *  `fs.listDirectory` alone, and the gitignored overlay is part of the
   *  tree only while the toggle is on. The stamp is `stampOf`'s rule — a
   *  listing answers for the repo it was read for, and no other. */
  const landedInventory = (
    landed: CodeListingLanding,
  ): CodeTabLandedInventory<readonly string[]> | null => {
    if (view() !== "browse") return null;
    const fromDisk = readsFromDisk();
    const listed =
      landed.source === "disk"
        ? fromDisk
        : !fromDisk && (landed.source === "tracked" || showIgnoredFiles());
    if (!listed) return null;
    const current = currentScope();
    return current === null || landed.answer.repoRoot !== current.repoRoot
      ? null
      : { scope: current, paths: landed.answer.paths };
  };

  // The controller owns the volatile open lifecycle. This presenter exposes
  // current facts and atomic UI outcomes; it does not carry request/controller
  // slots or reconstruct supersession in promise callbacks.
  createCodeTabOpenController<readonly string[], ResolvedRef>({
    snapshot: () => {
      const inventory = treeInventory();
      return {
        request: props.door.pending(),
        scope: currentScope(),
        inventoryScope: inventoryStamp(),
        paths: inventory.paths,
        inventoryPending: inventory.pending,
        includeIgnored: showIgnoredFiles(),
        lister: lister(),
      };
    },
    seat: props.door.seat,
    // The listing's own landing, as this view reads it: a stream callback
    // outside the graph, so what it reads there it reads `untrack`ed.
    seatInventory: (landing) =>
      listings((landed) => {
        const inventory = untrack(() => landedInventory(landed));
        if (inventory !== null) landing(inventory);
      }),
    resolve: (request, paths) =>
      resolveRef({
        rawPath: request.ref.path,
        repoRoot: request.scope.repoRoot,
        cwd: request.cwd,
        repoPaths: paths,
        allowBasenameFallback: request.allowBasenameFallback,
        // A `:N` line suffix means the user pointed at a *file* line — a
        // directory match would wrongly reveal the folder and drop the line.
        hasLine: request.ref.startLine !== null,
      }),
    readFresh: (request, from) =>
      // Every fact comes from the snapshot: the read is issued in the effect
      // phase, where reading `lister()` or the toggle would be a reactive read
      // (STRICT_READ_UNTRACKED). The request only reaches here while its scope
      // is the one shown, so that snapshot's lister is the request's.
      from.lister === null
        ? Effect.fail(new Error("No repository to read"))
        : readFreshCodePaths(
            request.scope.host,
            request.scope.repoRoot,
            from.lister,
            from.includeIgnored,
          ),
    planResolved: planOpenLanding,
    onNotFound: (request) => {
      toast.error(`File reference not found: ${request.ref.path}`);
      setFreshSelection(null);
      setHandled({ request, resolvedPath: null });
    },
    onError: (request, error) => {
      toast.error(`File list refresh: ${error.message}`);
      setFreshSelection(null);
      setHandled({ request, resolvedPath: null });
    },
  });

  const treeSearch = createMemo(
    () => projectFileTreeSearch(treeInventory().paths, searchQuery()),
    {
      name: "codeTabTreeSearch",
      // Equal inventories are not fresh reveal requests. A status refresh must
      // not reopen a folder the user collapsed while the filter stays active.
      equals: (a, b) =>
        a.projectedPaths.length === b.projectedPaths.length &&
        a.projectedPaths.every((path, i) => path === b.projectedPaths[i]) &&
        a.expandedAncestors.length === b.expandedAncestors.length &&
        a.expandedAncestors.every((path, i) => path === b.expandedAncestors[i]),
    },
  );

  // Everything kolu paints inside Pierre's shadow root, as ONE string on the one
  // channel the wrapper exposes.
  //
  // The gitignored rows are dimmed by this sheet rather than handed to Pierre as
  // `gitStatus` entries carrying its own `"ignored"` status, even though that
  // status exists. Pierre rolls EVERY `gitStatus` entry up into its ancestors'
  // change counters (`incrementAncestorChangeCounts` runs unguarded by status),
  // setting `data-item-contains-git-change` on each ancestor — which the theme
  // paints as modified. Routing the overlay through that channel therefore marks
  // every ancestor of an ignored entry as "contains changes": measured on the
  // kolu repo, 47 extra directories on top of a real 77, and 68 on an
  // otherwise-clean checkout. "Contains a change" and "contains something git
  // ignores" are different facts, so the overlay keys on `data-item-path` and
  // the roll-up stays honest.
  //
  // Deliberately NOT narrowed to the search projection: a `[data-item-path=…]`
  // selector matching no row is inert (the browser buckets by attribute name and
  // only tests rows that exist), so filtering by the visible set would buy
  // nothing and put a full sheet rebuild + shadow-root re-parse on the
  // per-keystroke path. Memoized on the string, so the identical sheet a repo
  // pulse re-derives never reaches `replaceSync`.
  const treeShadowCss = createMemo(() => {
    const ignored = treeInventory().ignored;
    if (ignored.length === 0) return pierreTreesShadowCss;
    return `${pierreTreesShadowCss}\n${rowPathsCss(ignored, pierreTreesIgnoredRowDecl)}`;
  });

  /** THE SHOWN FILE — the stored pick of the shown mode, judged against the
   *  retained inventory in the same pass that publishes it
   *  (`codeTabShownSelection`). Everything that PAINTS the selection reads
   *  this; `selectedPath` above is the stored slot, which keeps its pick. */
  const shownFile = codeTabShownSelection({
    selectedPath,
    repoSlotKey,
    inventory: () => {
      const { paths, pending } = treeInventory();
      return { paths, pending };
    },
    freshSelection,
    pendingRequest: () => props.door.pending(),
  });

  // Dismiss any open comment composer when the user navigates away from the
  // terminal / file / mode / repo the draft was anchored to. Without this, the
  // composer floats over different content and the user has to dismiss it
  // manually; worse, a save would attach the stale draft to whatever terminal
  // is now active. Draft body is lost, which matches every other
  // modal-on-navigate behavior in kolu.
  //
  // Key on the VALUE string, not the raw signals: an effect re-runs on every
  // INVALIDATION of what its compute read, so a compute returning an array
  // (a fresh reference each run) re-closes the composer on any incidental
  // invalidation (a same-repo active-terminal *clock* tick re-evaluates
  // `repoPath()` to the same string). A primitive-string memo (the
  // `repoSlotKey` precedent above) notifies only on a real navigation.
  // `terminalId` is in the key because a comment saves against the subject's
  // terminal: switching to another terminal (or host — a terminal is
  // host-bound) at the same file must drop the draft even when repo/file/mode
  // coincide. The file is the SHOWN one, so a draft over a file the tree has
  // just dropped is dismissed with it. `\0` separators keep the key
  // collision-safe without embedding literal NUL bytes in the source.
  //
  // The draft is THIS view's own (`createCommentView`), provided to every
  // surface drawn inside it — so this close drops this view's draft only, and
  // another Code view or reader mounted at the same time keeps its own.
  const composerAnchor = createMemo(
    () =>
      `${terminalId() ?? ""}\0${shownFile() ?? ""}\0${view()}\0${repoPath() ?? ""}`,
  );
  createEffect(
    composerAnchor,
    () => {
      composer.close();
    },
    { defer: true, name: "closeComposerOnNavigate" },
  );

  const treeGitStatus = createMemo(
    () => {
      // Browse overlays both layers (local primary, branch fallback). Outside
      // browse, decoration comes straight off the active mode's `status` stream.
      if (view() === "browse") {
        const local = localStatus().value?.files ?? [];
        const branch = branchStatus().value?.files ?? [];
        return mergeGitStatusEntries(local, branch);
      }
      const s = activeStatus().value;
      return s ? mergeGitStatusEntries(s.files, []) : undefined;
    },
    {
      // The merge mints a fresh array per status pulse, and a watcher pulses
      // whether or not anything changed. Pierre itself absorbs the equal set —
      // it returns the PREVIOUS state on a matching `getGitStatusSignature`,
      // before any ancestor roll-up — so what this gate saves is everything on
      // THIS side of that cache key: the memo's re-notification, the tree
      // wrapper's `setGitStatus` effect run, the array spread, the signature
      // build, and the `UNSTABLE_MEMO_OUTPUT` a fourth equal republish raises
      // (`sameGitStatusEntries` carries the reference).
      equals: sameGitStatusEntries,
    },
  );

  const handleSelect = (path: string | null) => {
    // Pierre fires null in many situations beyond user intent — including
    // `resetPaths` clearing its selection during stream resubscribe, and
    // tear-down on unmount. The Code tab has no UX affordance for
    // deselect (user switches selection by clicking another file), so
    // ignore null and only honor explicit non-null selections. Keeping
    // the previous signal value through Pierre's internal churn lets the
    // selected file survive right-panel tab toggles (#818).
    if (path === null) return;
    // A genuine file pick is a navigation away from any standing folder reveal,
    // so retire it — otherwise its directory would keep re-expanding on every
    // remount. (The picked file's own ancestors keep that folder open anyway.)
    setRevealDir(null);
    // Tree-click to a different file ends the click-targeted-highlight
    // session — otherwise navigating back to the originally-targeted
    // file in the tree would resurrect the line range, surprising the
    // user who treated their tree click as a fresh intent. A user re-clicking
    // the SAME front-door-opened file doesn't trip this branch (its path
    // equals `handled.resolvedPath`), leaving the highlight intact for the
    // lifetime of the request. (A programmatic `select(..., rel)` never reaches
    // here at all now — the #1841 gate drops its echo.)
    const h = handled();
    if (h && h.resolvedPath !== null && h.resolvedPath !== path) {
      setHandled(null);
    }
    // Record the visit — unless the user re-clicked the same file a front-door
    // open just resolved (its resolution effect already recorded it *with* the
    // line ref; re-recording here would overwrite the ref with a plain entry).
    // A genuine tree/iframe pick of a DIFFERENT file records a (mode, path)
    // entry, dropping the line highlight exactly as the selection itself does.
    select(view(), path, { record: h?.resolvedPath !== path });
  };

  // Re-apply a history location on back/forward. A location carrying a line
  // ref is re-issued through this view's own door — the same pipeline a
  // terminal `path:N` click takes — so the existing resolve → `handled` →
  // `selectedRange` pipeline
  // repaints the line (cheap-v1 "restore where you were"); a plain selection
  // just moves the mode + file. Either way the `recordNavigation` these
  // re-applies trigger is idempotent on mode+path, so re-applying never
  // deepens or forks history — the cursor stays where back()/forward() left it.
  const applyLocation = (loc: BrowserLocation) => {
    if (loc.ref && loc.path !== null) {
      if (repoPath() === null) return;
      props.door.open({
        ref: {
          path: loc.path,
          startLine: loc.ref.startLine,
          endLine: loc.ref.endLine,
        },
        targetMode: loc.mode,
        allowBasenameFallback: false,
      });
      return;
    }
    setView(loc.mode);
    select(loc.mode, loc.path, { record: false });
  };
  const goBack = () => {
    const loc = props.state.navigateBack();
    if (loc) applyLocation(loc);
  };
  const goForward = () => {
    const loc = props.state.navigateForward();
    if (loc) applyLocation(loc);
  };
  // Browser-style back/forward, scoped to the Code tab via imperative listeners
  // on its root so the inputs only act while the user is *in* the browser, never
  // in a terminal. Two channels:
  //   - keyboard: Alt+←/→ (cross-platform; not in the global shortcut registry,
  //     so it can't shadow a PTY byte the way a `mod`-based chord would);
  //   - mouse: the dedicated back/forward (X1/X2) buttons, decoded by
  //     `@kolu/solid-browser`'s shared `attachBackForwardMouse` — it owns the
  //     button-number truth and the swallow-on-down / act-on-up /
  //     preventDefault-on-both protocol so the buttons drive the Code tab, not
  //     the SPA.
  // Both bubble through Pierre's shadow root, so an event over a tree row or the
  // preview reaches here.
  //
  // The ref only RECORDS the element; both channels are bound in the effect
  // phase, which returns the one disposer that unbinds them. A `ref` callback
  // can register no cleanup of its own (CLEANUP_IN_FORBIDDEN_SCOPE), and the
  // disposer belongs to the element it was bound to, not to the whole
  // component's life: a re-bound element unbinds the previous one.
  const [navInputsEl, setNavInputsEl] = createSignal<HTMLDivElement>();
  createEffect(navInputsEl, (el) => {
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
      }
    };
    el.addEventListener("keydown", onKeyDown);
    const detachMouse = attachBackForwardMouse(el, {
      onBack: goBack,
      onForward: goForward,
    });
    return () => {
      el.removeEventListener("keydown", onKeyDown);
      detachMouse();
    };
  });

  /** THE LISTING THE SHOWN MODE'S TREE IS BUILT FROM — whether it has
   *  answered, and the failure that answered instead — as one value: the
   *  changed-file status in a diff mode, and in browse git's listing, or the
   *  root level read from disk.
   *
   *  "Is there a tree to paint at all" is the TRACKED authority's question
   *  alone — deliberately not `treeInventory().pending`. The gitignored
   *  overlay is additive decoration; waiting on it here would hold the whole
   *  tree behind a second `git ls-files` the user is only ever offered as an
   *  extra. The selection/resolution guards read the merged readiness because
   *  they ask a different question: is this inventory complete enough to
   *  conclude a path is absent.
   *
   *  `ready` is a BOOLEAN, not the listing: its readers ask whether there is
   *  one, and a listing that re-reads to new content is no news to them. */
  const treeListing = createMemo(
    (): TreeListing => {
      const read =
        view() !== "browse"
          ? activeStatus()
          : readsFromDisk()
            ? diskRootLevel()
            : allPaths();
      return { ready: read.value !== undefined, error: read.error };
    },
    { name: "codeTab.treeListing", equals: sameFields },
  );
  /** Branch base, off a branch status the caller has read — the always-on
   *  `branchStatus`, so it is correct in any view (the scope switcher
   *  annotates the Branch segment even from Local/Browse). `undefined` while
   *  pending; `null` once loaded with no resolvable base (a remote-less repo,
   *  #1244, degrades to an empty diff rather than erroring); a `{ ref, sha }`
   *  object otherwise. `base` lives only on the `branch` arm of the status
   *  union — this stream always requests `mode: "branch"`, so the narrow is
   *  exhaustive, never a real "wrong arm". */
  const branchBaseOf = (status: GitStatusOutput | undefined) =>
    status?.mode === "branch" ? status.base : undefined;
  /** What the tree pane says in place of an empty tree, or `null` while the
   *  tree is loading, failed or has rows. The *actionable* no-base case is
   *  its own line: Branch is the shown view AND it has no resolvable base, so
   *  the empty tree is "nothing to compare against", not "clean". */
  const emptyTreeLabel = createMemo(
    (): string | null => {
      const listing = treeListing();
      if (!listing.ready || listing.error !== undefined) return null;
      if (treeInventory().paths.length !== 0) return null;
      const mode = view();
      if (mode === "browse")
        return readsFromDisk() ? "Empty folder" : "Empty repository";
      return mode === "branch" && branchBaseOf(branchStatus().value) === null
        ? NO_BRANCH_BASE
        : EMPTY_STATE[mode];
    },
    { name: "codeTab.emptyTreeLabel" },
  );

  // Scope catalog — attaches each view's label, tooltip, icon, change count,
  // and group divider to the canonical `CODE_TAB_VIEW_ORDER`. The order itself
  // lives in `surface.ts` (shared with the right-click "jump to view" menu);
  // this memo only supplies the per-view metadata. The shared
  // `SegmentedControl` is purely a presenter.
  //
  // Each always-on status is read once: the change-count badges on the Local
  // and Branch segments (`0` until the streams land; the segment hides the
  // pill at 0), and the branch's base.
  const scopeSegments = createMemo<SegmentedControlOption<CodeTabView>[]>(
    () => {
      const local = localStatus().value;
      const branch = branchStatus().value;
      const base = branchBaseOf(branch);
      const ref = base?.ref ?? null;
      const noBase = base === null;
      const meta: Record<
        CodeTabView,
        Omit<SegmentedControlOption<CodeTabView>, "value" | "label">
      > = {
        browse: {
          hint: "Browse the whole repo",
          icon: FileBrowseIcon,
        },
        local: {
          hint: "Working tree vs HEAD",
          icon: GitBranchIcon,
          badge: local?.files.length ?? 0,
          // First git segment — set apart from the whole-repo browse tree.
          dividerBefore: true,
        },
        branch: {
          hint: ref
            ? `Working tree vs ${ref}`
            : noBase
              ? NO_BRANCH_BASE
              : "Working tree vs branch base",
          icon: GitBranchIcon,
          // No base ⇒ not badgeable, so omit the field entirely rather than
          // carry a value the presenter has to special-case. With a base, the
          // badge is the change count (the presenter hides it when 0).
          ...(noBase ? {} : { badge: branch?.files.length ?? 0 }),
        },
      };
      return CODE_TAB_VIEW_ORDER.map((value) => ({
        value,
        label: viewLabel(value),
        ...meta[value],
      }));
    },
  );

  /** WHAT THE DIFF PANE DRAWS, as one value — the failure, the binary
   *  placeholder, the rename hint, the no-changed-lines placeholder, the diff
   *  itself, or nothing yet — so the `<Switch>` below asks the diff read once,
   *  through this, rather than once per arm with other reads in between.
   *
   *  The arms are mutually exclusive IN THE DATA, in the order the pane has
   *  always tried them: a failure first; then binary; then a pure rename (no
   *  hunks, both old and new file names present and different); then any other
   *  diff with no hunks (an empty new file, a mode change, a staged change
   *  undone on disk), which would otherwise draw a blank pane. Binary is
   *  excluded from the rename arm by coming first: a binary rename satisfies
   *  `hunks.length === 0` with distinct names *and* `binary === true`, and
   *  must draw the binary placeholder. A `<Switch>` refactor cannot flip
   *  that, since each arm matches one `kind`. */
  const diffPane = createMemo(
    (): DiffPane => {
      const read = diff();
      if (read.error !== undefined) return { kind: "error", error: read.error };
      const d = read.value;
      if (!d) return { kind: "loading" };
      const { oldFileName, newFileName } = d;
      if (d.binary)
        return { kind: "binary", fileName: newFileName ?? oldFileName ?? null };
      if (
        d.hunks.length === 0 &&
        oldFileName &&
        newFileName &&
        oldFileName !== newFileName
      )
        return { kind: "renamed", oldFileName, newFileName };
      if (d.hunks.length === 0)
        return {
          kind: "no-lines",
          fileName: newFileName ?? oldFileName ?? null,
        };
      return { kind: "diff", diff: d };
    },
    // A fresh record per run around the same leaves is the same pane.
    { name: "codeTab.diffPane", equals: sameFields },
  );

  return (
    <CommentView value={comments}>
      <Show
        when={repoPath()}
        fallback={
          // Unresolved stays blank: saying "Not in a git repository" before git
          // has answered would be a guess.
          <Show
            when={gitKind() === "none"}
            fallback={<div class="h-full" data-testid="diff-git-unresolved" />}
          >
            <div
              class="flex flex-col items-center justify-center h-full text-fg-3/40 gap-2 text-[11px]"
              data-testid="diff-no-repo"
            >
              <GitBranchIcon class="w-8 h-8 opacity-40" />
              Not in a git repository
            </div>
          </Show>
        }
      >
        <div
          class="flex flex-col h-full min-h-0 text-[11px]"
          data-testid="diff-tab"
          ref={setNavInputsEl}
        >
          {/* Toolbar grows roomier on a coarse pointer (back/fwd + each scope
           *  segment clear the WCAG 2.2 24px tap floor); `overflow-x-auto`
           *  +`scrollbar-none` is a clip safety net for the narrowest phones,
           *  where the segments + filter can't all fit the width the view is
           *  given (a phone's drawer, a picked work on a phone). */}
          <div
            data-testid="code-tab-toolbar"
            data-touch={isTouch()}
            class="group/toolbar flex items-center h-7 data-touch:h-10 px-1.5 bg-surface-1/30 border-b border-edge shrink-0 gap-2 overflow-x-auto scrollbar-none"
          >
            <div class="flex items-center gap-0.5 shrink-0">
              <NavButton
                direction="back"
                disabled={!props.state.canNavigateBack()}
                onClick={goBack}
              />
              <NavButton
                direction="forward"
                disabled={!props.state.canNavigateForward()}
                onClick={goForward}
              />
            </div>
            <Show when={!readsFromDisk()}>
              <SegmentedControl
                options={scopeSegments()}
                value={view()}
                onChange={setView}
                testIdPrefix="diff-mode"
                ariaRole="toolbar"
                ariaLabel="File scope"
                dataMode
                touch={isTouch()}
              />
            </Show>
            <FileSearchInput
              value={searchQuery()}
              onChange={setSearchQuery}
              touch={isTouch()}
            />
            {/* Show-ignored toggle — browse only (the diff modes list changed
             *  files, where gitignored paths can't appear). Device-local pref;
             *  flipping it arms the SEPARATE fs.listIgnored query in
             *  `hostCodeTab` — fs.listAll is untouched, so the mounted tree keeps
             *  its expansion and scroll. */}
            <Show when={view() === "browse" && !readsFromDisk()}>
              <ToolbarIconButton
                testId="code-tab-show-ignored-toggle"
                label="Show gitignored files"
                title={
                  showIgnoredFiles()
                    ? "Hide gitignored files"
                    : "Show gitignored files"
                }
                pressed={showIgnoredFiles()}
                onClick={() => setShowIgnoredFiles((v) => !v)}
              >
                <EyeIcon class="h-3.5 w-3.5" />
              </ToolbarIconButton>
            </Show>
          </div>

          <Show when={readsFromDisk()}>
            <div
              class="shrink-0 border-b border-edge bg-surface-1/30 px-2 py-1 text-fg-3"
              data-testid="code-tab-disk-notice"
            >
              <span class="font-semibold text-fg-2">Bare repository.</span> Git
              has no file list for this folder, so kolu reads it from disk, one
              folder at a time.{" "}
              <DocLink slug="code-tab" anchor="a-folder-git-cannot-list">
                Learn more
              </DocLink>
            </div>
          </Show>

          {/* The split between tree and file, stacked or beside as
           *  `arrangement` says (`codeSplit.ts`). One `Resizable` for both:
           *  a changed orientation moves the same panels, so the tree keeps
           *  its open folders and scroll. */}
          <Resizable
            orientation={split.layout().orientation}
            sizes={split.sizes()}
            onSizesChange={split.onSizesChange}
            class="flex-1 min-h-0 overflow-hidden"
          >
            <Resizable.Panel
              as="div"
              data-testid="diff-file-list"
              // Pierre renders its scroller inside a shadow root. The mobile
              // right-panel host is a Corvu bottom-sheet drawer that walks up
              // from the event target looking for a `data-corvu-no-drag` opt-out
              // before claiming a vertical drag as a sheet-dismiss; without it,
              // Corvu eats every drag and the tree can't scroll. So this is
              // necessary — but NOT sufficient on real hardware: with Corvu out
              // of the way, iOS Safari's own native scroll still can't reach the
              // shadow-rooted scroller below the portaled drawer. The manual
              // touch-scroll driver below closes that gap. Inert on desktop (no
              // Corvu drawer there). The sibling diff panel scrolls fine — its
              // `overflow-auto` is a light-DOM scroller Corvu can see.
              data-corvu-no-drag=""
              class={`min-h-0 min-w-0 ${split.layout().treeEdge} border-edge`}
              minSize={MIN_CODE_PANE_SHARE}
            >
              <div class="relative h-full w-full">
                <Show when={treeListing().error}>
                  {(err) => (
                    <div
                      class="absolute inset-x-0 top-0 z-10 bg-surface-0 px-2 py-1 text-danger"
                      data-testid="diff-error"
                    >
                      Error: {err().message}
                    </div>
                  )}
                </Show>
                <Show when={isLoading(treeListing())}>
                  <div class="absolute inset-x-0 top-0 z-10 bg-surface-0 px-2 py-1 text-fg-3/50">
                    Loading…
                  </div>
                </Show>
                <Show when={emptyTreeLabel()}>
                  {(label) => (
                    <div
                      class="absolute inset-x-0 top-0 z-10 bg-surface-0 px-2 py-4 text-fg-3/50 text-center"
                      data-testid="diff-empty"
                    >
                      {label()}
                    </div>
                  )}
                </Show>
                <For each={CODE_TAB_VIEW_ORDER}>
                  {(mode) => {
                    // HOW THIS MODE'S HOST STANDS, as one value: hidden while
                    // another mode is shown, dimmed while its own listing is
                    // loading or failed, live otherwise. The host below is
                    // written from it and nothing else, and the frame thaws
                    // on it. A hidden mode
                    // asks only for the mode, so its host is silent through
                    // every listing the shown mode lands.
                    const posture = createMemo(
                      (): TreePosture => {
                        if (view() !== mode) return "hidden";
                        const listing = treeListing();
                        return listing.ready && listing.error === undefined
                          ? "live"
                          : "dimmed";
                      },
                      { name: "codeTreePosture" },
                    );
                    // A mode owns its tree, scroll and expansion. Freeze its input
                    // while hidden or awaiting a new answer; never swap another
                    // mode's inventory into this instance.
                    const frame = createMemo(
                      (
                        previous:
                          | {
                              paths: string[];
                              expanded: readonly string[];
                              gitStatus: ReturnType<typeof treeGitStatus>;
                              selected: string | null;
                              reveal: ReturnType<typeof revealDir>;
                              lazy: readonly string[];
                              epoch: string | null;
                              css: string;
                            }
                          | undefined,
                      ) => {
                        if (posture() !== "live") return previous;
                        const search = treeSearch();
                        return {
                          paths: search.projectedPaths,
                          expanded: search.expandedAncestors,
                          gitStatus: treeGitStatus(),
                          selected: shownFile(),
                          reveal: revealDir(),
                          lazy: treeInventory().lazyDirs,
                          epoch: repoSlotKey(),
                          css: treeShadowCss(),
                        };
                      },
                      {
                        name: "codeTreeFrame",
                        // THE FROZEN FRAME IS A VALUE, so equal facts are the
                        // same frame. The one input that moves without its
                        // leaves is `treeInventory` — ungated by design, since
                        // its `paths` spread is what makes an in-place add
                        // surface — and this memo reads just its `lazyDirs`,
                        // a shared frozen empty whenever nothing is lazy.
                        // Ungated, every equal listing pulse published a
                        // new-but-equivalent frame (`UNSTABLE_MEMO_OUTPUT` on
                        // the fourth, here and again on the `<Show>` condition
                        // that carries it) and re-drove every `FileTree` prop
                        // effect for facts that did not move.
                        equals: (a, b) =>
                          a === b ||
                          (a !== undefined &&
                            b !== undefined &&
                            a.paths === b.paths &&
                            a.expanded === b.expanded &&
                            a.gitStatus === b.gitStatus &&
                            a.selected === b.selected &&
                            a.reveal === b.reveal &&
                            a.lazy === b.lazy &&
                            a.epoch === b.epoch &&
                            a.css === b.css),
                      },
                    );
                    // The host element of this mode's tree, recorded by its
                    // `ref` and driven from the effect phase below: the manual
                    // touch-scroll driver hands its disposer back, and a `ref`
                    // callback can neither register a cleanup nor read
                    // `isDesktop()` (both are forbidden there). Reading the
                    // modality in the compute also means a 2-in-1 that docks
                    // mid-mount unwires the driver, and one that undocks wires
                    // it, instead of both following whatever was true when the
                    // tree first mounted.
                    const [treeHost, setTreeHost] =
                      createSignal<HTMLDivElement>();
                    createEffect(
                      () => ({ el: treeHost(), desktop: isDesktop() }),
                      ({ el, desktop }) => {
                        // A cleanup ON PURPOSE: the detach the touch-scroll
                        // driver hands back, which Solid calls before the next
                        // run and at dispose.
                        return el && !desktop
                          ? attachPierreTouchScroll(el)
                          : undefined;
                      },
                    );
                    return (
                      <Show when={frame()}>
                        {(current) => (
                          // Each mode's tree is kept while the other is
                          // looked at (`RetainedHost`). The shown one is
                          // dimmed and out of reach while its listing is
                          // loading or failed.
                          <RetainedHost
                            shown={posture() !== "hidden"}
                            inert={posture() === "dimmed"}
                            data-code-tree-mode={mode}
                            ref={setTreeHost}
                            class={[
                              "absolute inset-0 h-full w-full min-h-0",
                              { "opacity-40": posture() === "dimmed" },
                            ]}
                          >
                            <FileTree
                              paths={current().paths}
                              gitStatus={current().gitStatus}
                              selectedPath={current().selected}
                              onSelect={handleSelect}
                              revealRequest={current().reveal}
                              lazyDirectories={current().lazy}
                              onExpandLazyDirectory={loadLazyDirectory}
                              lazyEpoch={current().epoch}
                              initialExpansion={
                                mode === "browse" ? "closed" : "open"
                              }
                              search={false}
                              expandPaths={current().expanded}
                              icons={pierreIconConfig}
                              shadowCss={current().css}
                              contextMenu={{
                                enabled: true,
                                triggerMode: "both",
                                render: renderTreeMenu,
                              }}
                              onError={(err) =>
                                toast.error(
                                  `File tree render failed: ${err.message}`,
                                )
                              }
                              density={
                                // Coarse-pointer modality (`isTouch`, the
                                // input axis — not the `layoutMode` size/fork
                                // axis): roomier rows are a tap-target
                                // affordance, so a coarse-pointer device
                                // wants them in every layout (phone, compact,
                                // and a touch desktop). Read HERE, where it
                                // is handed over: Pierre captures `density`
                                // once at construction (like
                                // `initialExpansion`), so this is a snapshot
                                // however it is written — and reading it in
                                // the component body would be a reactive read
                                // there.
                                isTouch() ? "relaxed" : undefined
                              }
                              class="h-full w-full"
                              style={pierreTreesStyle}
                            />
                          </RetainedHost>
                        )}
                      </Show>
                    );
                  }}
                </For>
              </div>
            </Resizable.Panel>

            <Resizable.Handle
              data-testid="diff-tree-content-handle"
              aria-label="Resize tree pane"
              // Disable startIntersection (the handle's leading end): Corvu's
              // registerHandle keeps a *module-level* handles[] and pairs
              // handles whose orientations differ and rects touch at the
              // corner. Without this opt-out, a stacked view's left edge
              // equals the outer handle's (in `App.tsx`) right edge → the two
              // are coupled, and clicks on the outer handle near the file-tree
              // row land on the inner handle instead. The outer handle carries
              // the symmetric `startIntersection={false}` so both sides are
              // defended.
              startIntersection={false}
              onHandleDrag={split.onHandleDrag}
              onHandleDragEnd={split.onHandleDragEnd}
              // `Z_HANDLE_INNER` raises the ::before pseudo-element above
              // Pierre's tree (the previous flex sibling). Without it, the
              // tree's bottom 4px shadow the upper half of the handle's hit
              // area — Pierre's row hit-targets paint above the handle's
              // absolute ::before because both use auto z-index and the tree
              // comes first in document order with positioned descendants.
              // Setting the explicit z-index creates a stacking context that
              // lifts the ::before in front of the tree's interior.
              // See `ui/stackLayers.ts` for the full layering contract.
              class={RESIZE_HANDLE_CLASS[split.layout().orientation]}
              style={{ "z-index": Z_HANDLE_INNER }}
            />

            <Resizable.Panel
              as="div"
              data-testid="diff-content"
              // Focusable programmatically (tabindex -1: click-focusable, not in
              // the Tab order) so a click on the rendered file content moves focus
              // OUT of the terminal and into the Code tab — Pierre's source/diff
              // rows and the rendered markdown aren't focusable on their own. With
              // focus no longer in a terminal, ⌘F defers to the browser's native
              // find-in-page (input/actions.ts `focusScopeMarker`). Off macOS,
              // Ctrl+F is never kolu's to begin with.
              // `outline-none` since no keyboard user ever tabs here.
              tabindex={-1}
              class="min-h-0 min-w-0 overflow-auto outline-none"
              minSize={MIN_CODE_PANE_SHARE}
            >
              <Show
                when={shownFile()}
                keyed
                fallback={
                  <FileSelectHint
                    label={
                      isDiffView()
                        ? "Select a file to view its diff"
                        : "Select a file to view its content"
                    }
                  />
                }
              >
                {(path) => (
                  // `keyed` remounts this subtree whenever the selected file
                  // changes — line refs don't survive across files, so the
                  // `useLineSelection` controller resets cleanly with the
                  // surrounding subtree. The inner `<CodeView>` would also
                  // accept an in-place item swap via `updateItemId`, but
                  // remount is the simpler idiom here and the right semantic
                  // for the per-file menu state.
                  <Switch>
                    <Match when={isDiffView()}>
                      <Switch
                        fallback={
                          <div class="px-2 py-1 text-fg-3/50">
                            Loading diff…
                          </div>
                        }
                      >
                        <Match when={paneOf(diffPane(), "error")}>
                          {(failed) => (
                            <div class="px-2 py-1 text-danger">
                              Error: {failed().error.message}
                            </div>
                          )}
                        </Match>
                        <Match when={paneOf(diffPane(), "binary")}>
                          {(binary) => (
                            <NoDiffHint
                              testId="diff-binary"
                              label="Binary file — not displayable"
                              fileName={binary().fileName}
                            />
                          )}
                        </Match>
                        <Match when={paneOf(diffPane(), "no-lines")}>
                          {(unchanged) => (
                            <NoDiffHint
                              testId="diff-no-lines"
                              label="No changed lines to show"
                              fileName={unchanged().fileName}
                            />
                          )}
                        </Match>
                        <Match when={paneOf(diffPane(), "renamed")}>
                          {(rename) => (
                            <div class="flex items-center justify-center h-full text-fg-3/50">
                              File renamed: {rename().oldFileName} →{" "}
                              {rename().newFileName}
                            </div>
                          )}
                        </Match>
                        <Match when={paneOf(diffPane(), "diff")}>
                          {(shown) => (
                            // The comment capture surface is applied here at the
                            // seam — `BrowseDiffView` is a pure presenter, exactly
                            // like `BrowseFileView`, so "is this commentable?"
                            // lives in one place per view family rather than being
                            // re-open-coded inside the leaf. `contentTick` is the
                            // raw hunk string so the highlight overlay re-anchors
                            // when a live edit re-diffs the file.
                            //
                            // The queue is read through `props.subject` INSIDE
                            // the JSX — this `Match` callback only runs on a
                            // falsy→truthy entry, and a subject switch between
                            // two showing the same file never re-enters it (the
                            // diff query key carries no queue), so a snapshot
                            // here would leave the surface wired to the
                            // previous queue. With none, the same drawn diff
                            // stays, with commenting off.
                            <CommentTextSurface
                              queue={props.subject.comments}
                              path={path}
                              contentTick={shown().diff.hunks[0] ?? ""}
                              class="h-full w-full"
                              lineAnchored={true}
                            >
                              <BrowseDiffView
                                onOpen={(ref) =>
                                  props.door.open({ ref, targetMode: "browse" })
                                }
                                path={path}
                                hunk={shown().diff.hunks[0] ?? ""}
                                theme={diffTheme()}
                              />
                            </CommentTextSurface>
                          )}
                        </Match>
                      </Switch>
                    </Match>
                    <Match when={!isDiffView()}>
                      {/* Same reactive read as the diff arm above: the subject's
                        terminal rides in through `fileAt()` so a terminal
                        switch updates the dispatcher's props in place instead
                        of leaving it pinned to the terminal that was shown
                        when this branch was entered. */}
                      <BrowseFileDispatcher
                        at={fileAt()}
                        comments={props.subject.comments}
                        open={props.door.open}
                        filePath={path}
                        file={browseFile()}
                        error={browseError()}
                        // The live repo FILE list — the vault a `[[wikilink]]`
                        // in the previewed doc resolves against, pathless.
                        // Both halves come off `treeInventory()`, the one
                        // value that mints the snapshot and its readiness
                        // together, so the click guard reads the readiness of
                        // the very list it resolves against, never a drifted
                        // pair (a stream resubscribe briefly empties it, and
                        // the overlay lands on its own clock).
                        repoVault={treeInventory()}
                        theme={diffTheme()}
                        initialSelectedLines={selectedRange()}
                        // Following a link inside an HTML preview is the
                        // same intent as a tree click: move selection to the
                        // new file and drop any line-range highlight.
                        onNavigate={handleSelect}
                        // The mouse back/forward (X1/X2) buttons pressed over
                        // the sandboxed preview can't reach the Code-tab
                        // listener (the frame traps them), so the in-iframe
                        // SDK forwards them here to drive the same history.
                        onHistory={(direction) =>
                          direction === "back" ? goBack() : goForward()
                        }
                        // An external link in the sandboxed preview can't open
                        // a tab itself (no `allow-popups`); the in-iframe SDK
                        // forwards the http(s) URL and we open it in a real
                        // browser tab with `noopener,noreferrer` (severs the
                        // opener — the new tab can't script back into kolu).
                        //
                        // Trust boundary: `open-external` is an unauthenticated
                        // postMessage. The previewed HTML runs arbitrary scripts
                        // under the opaque origin, so any of them — not just the
                        // SDK's click trap — can post this message. We therefore
                        // treat it as exactly that: a request from untrusted
                        // in-frame content to open an http(s) foreground tab.
                        // `observeIframeOpenExternal` re-checks the URL is http(s)
                        // AND cross-origin to kolu (`isCrossOriginHttpUrl`), so
                        // `javascript:`/`data:` and a same-origin preview URL
                        // (which would load the file unsandboxed at kolu's
                        // origin) never reach `window.open`. That origin check is
                        // bypassable via host aliases; the load-bearing control
                        // is the preview route's `Content-Security-Policy:
                        // sandbox`, which keeps any top-level load opaque-origin.
                        onOpenExternal={(url) =>
                          window.open(url, "_blank", EXTERNAL_OPEN_FLAGS)
                        }
                        // A kolu deep link clicked in the preview routes the
                        // app through the SAME pipeline a typed `#/…` URL
                        // takes (safe: the router is view-only by law).
                        onDeepLink={requestDeepLinkNavigation}
                      />
                    </Match>
                  </Switch>
                )}
              </Show>
            </Resizable.Panel>
          </Resizable>
          {/* Commenting needs a queue to file the comments in: with none, the
            tray and the composer are absent. */}
          <Show when={props.subject.comments}>
            {(queue) => (
              <>
                <CommentsTray
                  queue={queue()}
                  onJumpTo={(comment) => {
                    // Two complementary highlights on land:
                    //   1. Pierre's blue line bar (full-row selection)
                    //      via this view's door when we have a stored
                    //      `lineRange` — the same machinery terminal
                    //      `path:line` clicks use.
                    //   2. The CSS Custom Highlight overlay's yellow
                    //      underline on the exact quote — applied by
                    //      `highlightOverlay` after the file mounts.
                    // Plus a scroll request so the matched range lands
                    // in view even if Pierre's `scrollToLine` and our
                    // re-find disagree on the row.
                    if (comment.lineRange) {
                      props.door.open({
                        ref: {
                          path: comment.path,
                          startLine: comment.lineRange.start,
                          endLine: comment.lineRange.end,
                        },
                        targetMode: "browse",
                      });
                    } else {
                      setView("browse");
                      // A no-line comment jump moves the visible file just like a
                      // tree click — `select` records it so back/forward retraces
                      // it too. The lineRange branch above records via the
                      // door → resolution-effect pipeline. Idempotent
                      // on mode+path, so jumping to the already-shown file is a
                      // harmless in-place refresh, not a duplicate entry.
                      select("browse", comment.path);
                    }
                    // Carry the comment's surface so the dispatcher flips the
                    // Source ⇄ Rendered toggle back to it before the overlay
                    // re-finds the quote: a prose ("Hello Doc") comment landing
                    // on the source view ("# Hello Doc") would fail to re-anchor
                    // (and the source view wouldn't even highlight it). When the
                    // file is already open in the other mode, `select` is a
                    // no-op selection (same path → no remount), so the toggle
                    // flip is the only thing that moves the user back to the
                    // right view.
                    comments.scroll.set({
                      commentId: comment.id,
                      path: comment.path,
                      surface: comment.surface,
                    });
                  }}
                />
                <CommentComposer queue={queue()} />
              </>
            )}
          </Show>
        </div>
      </Show>
    </CommentView>
  );
};

export default CodeTab;

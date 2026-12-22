/** WHERE A CODE VIEW'S PLACE IS KEPT — the one interface the view reads and
 *  writes its place through, whoever keeps it, and the pieces every home is
 *  built from.
 *
 *  The place is the mode (All / Local / Branch), the file selected in each
 *  mode, and the back/forward history. The view never knows where it lives:
 *  the Right panel keeps it per pane (`useRightPanel`'s `code`), a work per
 *  work (`conductor/workCodeView.ts`). Both build their history from
 *  {@link createCodeHistories} and {@link codeHistoryVerbs}, and their
 *  per-mode selection from {@link selectionWith}, so the two homes cannot
 *  come to disagree about what back/forward or a deselect does.
 *
 *  What is NOT here: the tree's share of the split, a preference per
 *  arrangement (`codeSplit.ts`), and the visible file content, which is read
 *  through the view's query set. */

import type {
  CodeTabView,
  RightPanelPerTerminalState,
} from "@kolu/padi-client/surface";
import {
  type Browser,
  createBrowser,
  DEFAULT_MAX_ENTRIES,
} from "@kolu/solid-browser";
import { type Accessor, createMemo, untrack } from "solid-js";

/** A spot in the Code tab's navigable space — the unit `@kolu/solid-browser`'s
 *  history records. `mode` is the All/Local/Branch sub-view, carried *inside*
 *  the location so back/forward cross modes naturally; `path` is the selected
 *  repo-relative file (null when the mode has no selection yet); `ref` is an
 *  optional line range to re-highlight when the entry is revisited (terminal
 *  `path:N` links, comment jumps), absent for plain file picks. */
export type BrowserLocation = {
  mode: CodeTabView;
  path: string | null;
  ref?: { startLine: number; endLine: number };
};

/** Two locations name the "same page" — same file in the same mode — when
 *  their mode+path match. `navigate` then refreshes the entry's `ref` in place
 *  instead of recording a duplicate (re-opening the current file at a new line
 *  doesn't deepen history). This idempotence is what lets every navigation
 *  funnel — including Pierre's echoed re-selects — call `recordNavigation`
 *  without risking double history entries. */
const SAME_LOCATION = (a: BrowserLocation, b: BrowserLocation): boolean =>
  a.mode === b.mode && a.path === b.path;

/** Single owner of a Code view history controller's construction contract:
 *  `isSameEntry: SAME_LOCATION` (idempotent on mode+path) and the explicit
 *  `DEFAULT_MAX_ENTRIES` cap, wired in exactly one place. Always an empty
 *  stack — seeding (session restore) and clearing (repo change) happen *in
 *  place* via `browser.reset(...)`, never by building a replacement, so the
 *  instance (and the toolbar's reactive subscriptions to its enablement
 *  signals) survives every reset. */
function createCodeHistory(): Browser<BrowserLocation> {
  return createBrowser<BrowserLocation>({
    isSameEntry: SAME_LOCATION,
    maxEntries: DEFAULT_MAX_ENTRIES,
  });
}

/** Back/forward for many owners — one stack per key (a pane, a work), each
 *  bundled with the root it was last recorded under. Both fields share one
 *  lifecycle (seeded together, dropped together, reset together on a root
 *  change), so they live in one entry rather than two maps kept in step by
 *  hand. */
export interface CodeHistories<K> {
  /** The key's stack, created on first use and then NEVER replaced — resets
   *  clear it in place — so a reader subscribed to its `canBack` stays
   *  subscribed across every reset. */
  readonly browserFor: (key: K) => Browser<BrowserLocation>;
  /** Reconcile the key's stack with the root its view shows now. The stack
   *  records root-relative locations with no root of their own, so it is
   *  dropped when the KEY'S OWN root has moved since it was last recorded;
   *  the first call for a key only records the baseline, so a restored stack
   *  survives the first mount. `undefined` is "no root recorded yet",
   *  distinct from `null` ("recorded, and it is in no repository"). */
  readonly syncRepo: (key: K, root: string | null) => void;
  /** Start the key over at `at` (or empty), with no root recorded — a fresh
   *  start, the next {@link syncRepo} re-adopts the root without resetting. */
  readonly seed: (key: K, at: BrowserLocation | undefined) => void;
  /** The key is gone. */
  readonly forget: (key: K) => void;
}

export function createCodeHistories<K>(): CodeHistories<K> {
  const held = new Map<
    K,
    { browser: Browser<BrowserLocation>; lastRepo: string | null | undefined }
  >();
  const entryFor = (key: K) => {
    let entry = held.get(key);
    if (entry === undefined) {
      entry = { browser: createCodeHistory(), lastRepo: undefined };
      held.set(key, entry);
    }
    return entry;
  };
  return {
    browserFor: (key) => entryFor(key).browser,
    syncRepo: (key, root) => {
      const entry = entryFor(key);
      const was = entry.lastRepo;
      entry.lastRepo = root;
      if (was !== undefined && root !== was) entry.browser.reset();
    },
    seed: (key, at) => {
      const entry = entryFor(key);
      entry.browser.reset(at);
      entry.lastRepo = undefined;
    },
    forget: (key) => {
      held.delete(key);
    },
  };
}

/** A PLAN WITH NOTHING TO WRITE — what either home answers with when there
 *  is no place to write to, or the record already says what was asked for.
 *  One shared constant so a caller may compare against it. */
export const NO_WRITE = (): void => {};

/** The five history verbs of {@link CodeViewState}, over whichever stack is
 *  the place's NOW — `null` while there is no owner to have one (no pane),
 *  where every verb answers "nowhere to go".
 *
 *  `browser` MAY read reactive state, and a home keyed on focus does: the
 *  recording verb is PLANNED, so the lookup happens where the caller asks for
 *  the plan — a handler, or an effect's COMPUTE — and what the effect phase
 *  runs is the write alone. That lookup is SAMPLED: a plan taken in a compute
 *  must not enrol that computation in the place it is about to write, which
 *  is a cycle Solid reports as EFFECT_WRITES_OWN_SOURCE. The two ENABLEMENT
 *  accessors are read in JSX and call `browser` TRACKED, exactly as the two
 *  navigating verbs do, so a home keyed on live focus re-reads them when the
 *  key moves. */
export function codeHistoryVerbs(
  browser: () => Browser<BrowserLocation> | null,
): Pick<
  CodeViewState,
  | "planNavigation"
  | "navigateBack"
  | "navigateForward"
  | "canNavigateBack"
  | "canNavigateForward"
> {
  return {
    planNavigation: (loc) => {
      const stack = untrack(browser);
      return () => stack?.navigate(loc);
    },
    navigateBack: () => browser()?.back() ?? null,
    navigateForward: () => browser()?.forward() ?? null,
    canNavigateBack: () => browser()?.canBack() ?? false,
    canNavigateForward: () => browser()?.canForward() ?? false,
  };
}

/** THE FILE SELECTED IN EACH MODE, ONE MEMO PER MODE — the
 *  {@link CodeViewState.selectedFile} every home hands out.
 *
 *  `pick` is the home's own read of one mode's file: whose place it is, that
 *  place's record, the mode's leaf. A plain function would walk that chain
 *  in the ASKER's scope on every ask, and Solid counts subscriptions, not
 *  distinct sources, so an asker would hold the chain once per ask. Each
 *  mode's chain is walked in one scope, and an asker holds one subscription
 *  per mode it asks about, however often it asks. A change the mode's own file does not
 *  show — another mode's pick, the record being created around it — re-runs
 *  that scope and tells the asker nothing.
 *
 *  Built under the home's owner: the three memos live as long as it does.
 *  `name` prefixes theirs, so a width report says whose pick it is. */
export function createSelectedFiles(
  name: string,
  pick: (mode: CodeTabView) => string | null,
): CodeViewState["selectedFile"] {
  const of = (mode: CodeTabView): Accessor<string | null> =>
    createMemo(() => pick(mode), { name: `${name}.${mode}` });
  // Total by type: a mode added to `CodeTabView` does not compile until it
  // has its memo here, so an ask cannot miss.
  const byMode: Record<CodeTabView, Accessor<string | null>> = {
    local: of("local"),
    branch: of("branch"),
    browse: of("browse"),
  };
  return (mode) => byMode[mode]();
}

/** The file selected in each mode, as every home stores it. */
export type SelectedFiles = NonNullable<
  RightPanelPerTerminalState["selectedFileByMode"]
>;

/** The per-mode selection with `mode` set to `path`, or dropped for `null` —
 *  `"unchanged"` when that is what it already says. A REBUILT map, never a
 *  mutation: the deselect arm drops the mode's key rather than writing
 *  `undefined` into it (an optional key on the wire refuses a present-but-
 *  undefined value), and an emptied map is `undefined` — absence is the only
 *  spelling of "no selection".
 *
 *  `files` MUST BE A PLAIN SNAPSHOT, never a store's own map: the decision
 *  below reads the map's leaves (`mode in cur`, `cur[mode]`, the rest spread),
 *  and both homes copy their record before handing it in
 *  (`conductor/workCodeView.ts`'s `plainView`,
 *  `right-panel/useRightPanel.ts`'s `plainRecord`) so the leaves a write
 *  compares against are its own values and not a proxy it would have to read
 *  again while writing.
 *
 *  The rebuilt map is the DECISION, not necessarily the write: a home whose
 *  record lives in a store writes the one leaf it names, and reads this result
 *  only to tell "unchanged" from "the last selection went away" (`undefined`).
 *
 *  ONE DIRECTION. The snapshot flows in, the decision flows out, and the
 *  home's write callback is read DOWNSTREAM of it — snapshot → decision →
 *  the one leaf written. Nothing reads this result back into `files`: the
 *  next decision reads the record again, never this map. A home that fed its
 *  own output back in would be building a cycle, which 2.0.4 does not report
 *  — it crashes. */
export function selectionWith(
  files: SelectedFiles | undefined,
  mode: CodeTabView,
  path: string | null,
): SelectedFiles | undefined | "unchanged" {
  const cur = files ?? {};
  if (path === null) {
    if (!(mode in cur)) return "unchanged";
    const { [mode]: _dropped, ...rest } = cur;
    return Object.keys(rest).length > 0 ? rest : undefined;
  }
  return cur[mode] === path ? "unchanged" : { ...cur, [mode]: path };
}

/** A Code view's place, behind one interface. Every read is reactive.
 *
 *  Whose place it is and which root it shows are NOT asked here: they come
 *  together in the view's subject, from one read by the caller. The home
 *  keeps its own history in step with its root — history records
 *  repo-relative locations with no root of their own, so a stack built under
 *  one root is dropped by the home when the root moves (the Right panel's:
 *  `useRightPanel().syncRepo`, fed by `RightPanel` from that same read). */
export interface CodeViewState {
  /** The mode the view SHOWS — the stored mode through `codeModeFor`, so a
   *  root git cannot list always browses.
   *
   *  ONE MEMO BEHIND IT, in every home: an asker holds one subscription to
   *  the mode however often it asks, and hears of it only when it moves. */
  readonly codeMode: Accessor<CodeTabView>;
  readonly setCodeMode: (mode: CodeTabView) => void;
  /** The file selected in `mode`, repo-relative, or `null`.
   *
   *  ONE MEMO PER MODE BEHIND IT, in every home
   *  ({@link createSelectedFiles}): one subscription per ask, and a pick
   *  written in another mode tells an asker nothing. */
  readonly selectedFile: (mode: CodeTabView) => string | null;
  /** PLAN a selection: `path` in `mode`, `null` to drop the mode's. Every
   *  read the write needs — which place this is, and the record the next one
   *  is built from — is made HERE, and what comes back is the write alone.
   *
   *  Two phases reach a selection: a click, which plans and runs in one
   *  breath, and the open controller's landing, which plans in its effect's
   *  COMPUTE and runs the write in the effect's callback. That is why there
   *  is no eager `setSelectedFile`: a verb that read its place in the effect
   *  phase would be STRICT_READ_UNTRACKED, and a home holding a plain mirror
   *  to dodge that hides the finding rather than repairing it
   *  (`CHEATSHEET.md` § Diagnostics: "extract values in the compute phase").
   *
   *  A plan is a POINT-IN-TIME decision: it is made for the place as it
   *  stands when it is planned, and running it later writes what was
   *  decided then. Plan in the pass you mean to write in. */
  readonly planSelectedFile: (
    mode: CodeTabView,
    path: string | null,
  ) => () => void;
  /** PLAN a visit — idempotent on mode+path. Records only; the selected file
   *  stays the render truth. Same two phases as {@link planSelectedFile}:
   *  which stack the visit lands in is read here, the write is what comes
   *  back. */
  readonly planNavigation: (loc: BrowserLocation) => () => void;
  /** Step back / forward, returning the location to re-apply, or `null`. */
  readonly navigateBack: () => BrowserLocation | null;
  readonly navigateForward: () => BrowserLocation | null;
  readonly canNavigateBack: Accessor<boolean>;
  readonly canNavigateForward: Accessor<boolean>;
}

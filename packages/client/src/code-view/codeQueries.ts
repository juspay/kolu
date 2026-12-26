/** A CODE VIEW'S READS — one builder for the query set a Code view stands on,
 *  from what the view is about (a {@link CodeSubject}) and where its place is
 *  kept (a {@link CodeViewState}).
 *
 *  The set is the pulse-then-requery reads: the three git status streams
 *  (local / branch / active-view), the browse file list, the gitignored
 *  overlay, the from-disk root level of a folder git cannot list, the diff,
 *  and the browse file-content — each one {@link createPolledQuery}. Every one
 *  of them calls THE SUBJECT'S HOST: its procedures and its change pulses are
 *  that host's, so a view about a worktree on one machine never reads the
 *  machine the page happens to show.
 *
 *  Who OWNS a set is the caller's business. The Right panel keeps one retained
 *  set per host and hands its view a window over the shown host's
 *  (`hostCodeTab.ts`); another caller builds one under its own owner.
 *
 *  NOTHING READS WHILE NOBODY LOOKS: a set is idle unless its own
 *  {@link createCodeLeases} say a view is shown. Each mounted view leases its
 *  visibility on the set it was handed, so a view shown somewhere else never
 *  wakes a set it does not read. A view also leases the PICK it is showing,
 *  which is what pauses the file-content read the moment the tree stops
 *  showing that file. */

import type { CodeTabView } from "@kolu/padi-client/surface";
import { Effect } from "effect";
import { type HostKey, hostKeysEqual } from "kolu-common/hostKey";
import { isBinaryPreviewable } from "kolu-common/preview";
import type { GitDiffOutput, GitStatusOutput } from "kolu-git/schemas";
import { type Accessor, createMemo, createSignal, onSettled } from "solid-js";
import { toast } from "solid-sonner";
import {
  FILE_GONE,
  isDeclared,
  WORKTREE_BASE_BRANCH_MISSING,
} from "../rpc/declaredErrors";
import { sameFields } from "../sameItems";
import { sameMembers } from "@kolu/surface/solid";
import { padiMap, padiRpcOf } from "../wire";
import { diskInventory, mergeBrowseInventory } from "./browseInventory";
import type { CodeLister } from "./codeLister";
import type { CodeSubject } from "./codeSubject";
import type { CodeViewState } from "./codeViewState";
import {
  createPolledQuery,
  type PolledQueryConfig,
  type QueryReading,
} from "./createPolledQuery";
import { showIgnoredFiles } from "./showIgnoredFiles";

/** The client-side text|binary partition, off the wire. `padiSurface`'s
 *  `fs.readFile` is TEXT-ONLY, so binary vs text is decided here, where the
 *  query lives. A binary-previewable file reads a CONTENT hash
 *  (`fs.filePreviewTag`), from which the view builds the
 *  `/api/terminals/:host/:id/file?v=<tag>` URL so a real content change bumps
 *  the URL (img/iframe reload) while an identical-content rewrite leaves it
 *  stable; a text file reads its content. */
export type BrowseFileContent =
  | { kind: "text"; content: string; truncated: boolean }
  | { kind: "binary"; previewTag: string };

/** A file listing stamped with the REPO it was read for. The terminal is
 *  deliberately absent: a listing is a fact about the repo, so the query is keyed
 *  on the repo alone — a focus move between two panes of one repo must not
 *  refetch it — and the consumer builds the `CodeTabScope` stamp from this repo
 *  plus the owner it is showing. */
export interface ScopedCodePaths {
  repoRoot: string;
  /** `readonly`, because it IS the decoded wire array (Effect's `Schema.Array`
   *  decodes to a readonly array) — carried through rather than copied. */
  paths: readonly string[];
}

/** A LISTING THAT HAS JUST ANSWERED, as the read's own completion hands it
 *  over: which of the browse listings it is, and what it read. The source
 *  matters because the three answer different questions — the tracked file
 *  list, the gitignored overlay, and the one level a disk-listed root shows
 *  — and only the one the shown view actually lists can answer an open. */
export interface CodeListingLanding {
  source: "tracked" | "ignored" | "disk";
  answer: ScopedCodePaths;
}

/** One read of the set: what it answers now, as one value
 *  (`createPolledQuery.ts`). A reader asks once and takes the fields it
 *  needs. */
type CodeQuery<T> = Accessor<QueryReading<T>>;

/** The reads a Code view is handed. */
export interface CodeQueries {
  readonly localStatus: CodeQuery<GitStatusOutput>;
  readonly branchStatus: CodeQuery<GitStatusOutput>;
  readonly activeStatus: CodeQuery<GitStatusOutput>;
  readonly allPaths: CodeQuery<ScopedCodePaths>;
  readonly diskRootLevel: CodeQuery<ScopedCodePaths>;
  readonly ignoredPaths: CodeQuery<ScopedCodePaths>;
  readonly diff: CodeQuery<GitDiffOutput>;
  readonly fileContent: CodeQuery<BrowseFileContent>;
  /** Lease the mounted view's visibility AND the pick it is SHOWING on THIS
   *  set; disposal withdraws it. */
  readonly lease: (
    shown: Accessor<boolean>,
    shownPick: Accessor<string | null>,
  ) => void;
  /** THE LISTINGS' OWN LANDINGS: run `listener` on the read's completion,
   *  in the frame the answer is published in and BEFORE the flush, with
   *  that answer in hand. A query set is shared by every view mounted over
   *  it, so this is a subscription and not a seat; it returns the
   *  unsubscribe.
   *
   *  What it exists for: an open raised while a listing was still pending
   *  must land in the frame that listing arrives in, not one flush later
   *  from an effect that read it (`codeTabOpenController.ts`'s inventory
   *  seat). */
  readonly listings: (
    listener: (landing: CodeListingLanding) => void,
  ) => () => void;
}

/** A set's reads alone: what {@link buildCodeQueries} builds, before the
 *  lease and the listings' landings the set is handed out with. */
export type CodeReads = Omit<CodeQueries, "lease" | "listings">;

/** What a set's leases answer: whether any mounted view is shown, and which
 *  browse pick a shown view is showing. */
export interface CodeLeases {
  /** Is any leasing view shown? */
  readonly shown: Accessor<boolean>;
  /** Is a SHOWN view showing this pick? True only while `shown` is. */
  readonly showsPick: (pick: string | null) => boolean;
}

/** The visibility leases of ONE query set: each mounted view adds its own
 *  `shown` and its own shown pick, and the set reads while any of them is
 *  shown. The pick rides along so a query whose subject is a FILE can ask
 *  whether anyone is looking at that file — a read out of the view, never a
 *  write back into it.
 *
 *  EACH QUESTION IS ONE VALUE: every query's gate asks the leases, and a gate
 *  that walked them would hold each lease's sources for itself.
 *
 *  AND THEY ARE TWO VALUES, NOT ONE. A view works its pick out from the
 *  listings of this very set (`codeTabShownSelection`), so the picks depend
 *  on those queries. `shown` is what a listing's gate asks, and it reads no
 *  pick: were it one value with the picks, a listing would wait on the pick
 *  that waits on the listing. */
export function createCodeLeases(): CodeLeases & {
  readonly lease: (
    shown: Accessor<boolean>,
    shownPick: Accessor<string | null>,
  ) => void;
} {
  const [leases, setLeases] = createSignal<
    readonly { shown: Accessor<boolean>; shownPick: Accessor<string | null> }[]
  >([]);
  const anyShown = createMemo(() => leases().some((lease) => lease.shown()), {
    name: "codeLeases.shown",
  });
  /** The picks the shown views are showing. */
  const shownPicks = createMemo(
    (): readonly string[] => {
      const picks: string[] = [];
      for (const lease of leases()) {
        if (!lease.shown()) continue;
        const pick = lease.shownPick();
        if (pick !== null) picks.push(pick);
      }
      return picks;
    },
    { name: "codeLeases.shownPicks", equals: sameMembers },
  );
  return {
    // Called from a view's COMPONENT BODY, where writing a signal is
    // REACTIVE_WRITE_IN_OWNED_SCOPE. So the lease is added once the mounting
    // frame has settled and dropped by the cleanup that `onSettled` returns,
    // which runs on the leasing view's disposal — the lifetime the body-level
    // `onCleanup` used to give it, and the canonical "do this once and clean
    // it up on dispose" primitive (`CHEATSHEET.md` § Effects). The only
    // change from the body-level pair is that the set reports itself shown
    // from the mounting flush on, rather than from the middle of the body.
    lease: (shown, shownPick) => {
      const lease = { shown, shownPick };
      onSettled(() => {
        setLeases((previous) => [...previous, lease]);
        return () =>
          setLeases((previous) => previous.filter((v) => v !== lease));
      });
    },
    shown: anyShown,
    showsPick: (pick) => pick !== null && shownPicks().includes(pick),
  };
}

/** THE LISTING LANDINGS OF ONE QUERY SET — a plain fan-out, NOT reactive
 *  state: it is run from a read's own completion, before any flush, and a
 *  signal written there would publish the thing its listeners exist to beat.
 *  Every view mounted over the set subscribes; `notify` is what the queries
 *  themselves call ({@link PolledQueryConfig.onLanded}). */
export function createCodeListings(): {
  readonly notify: (landing: CodeListingLanding) => void;
  readonly subscribe: (
    listener: (landing: CodeListingLanding) => void,
  ) => () => void;
} {
  const listeners = new Set<(landing: CodeListingLanding) => void>();
  return {
    notify: (landing) => {
      for (const listener of [...listeners]) listener(landing);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Build one Code view's queries. `subject` names the host every read goes
 *  to and the root it reads; `state` names the mode and the selected file;
 *  `leases` are the set's own ({@link createCodeLeases}): a query reads while
 *  a view is shown, and the file-content query while a shown view is SHOWING
 *  its pick; `hostShown` is the Right panel's "this set's host is the shown
 *  one", for the caller whose sets are one per host;
 *  `onListing` is run by each browse listing on its own landing, the
 *  {@link createCodeListings} fan-out this set's views subscribe to.
 *
 *  A GATE ASKS THE LEASES ONCE. The file-content gate asks `showsPick`, which
 *  is true only while a view is shown, so it does not also ask `shown`. */
export function buildCodeQueries(input: {
  subject: Accessor<CodeSubject>;
  state: Pick<CodeViewState, "codeMode" | "selectedFile">;
  leases: CodeLeases;
  hostShown?: Accessor<boolean>;
  onListing: (landing: CodeListingLanding) => void;
}): CodeReads {
  const { subject, state, leases, onListing } = input;
  /** The caller's gate beside the leases: a set with no host of its own to
   *  wait for is always on its host. */
  const hostShown = input.hostShown ?? (() => true);
  // The host is one value: every query's key reads it beside its own input,
  // which reads the subject too. A plain function here would be the subject
  // read at two places in one key.
  const host = createMemo((): HostKey => subject().host, {
    name: "codeQueries.host",
    equals: hostKeysEqual,
  });
  const rpc = () => padiRpcOf(host());
  const streams = () => padiMap.entry(host()).streams;

  const shownRepoPath = (): string | null => {
    const git = subject().git;
    return git.kind === "repo" ? git.root : null;
  };
  // The root, when `by` is who lists it: git, or the disk when git cannot (a
  // bare repo's folder). Every git read below asks for "git", so the failing
  // `git ls-files` / `git status` calls on a root with no working tree are
  // simply never made; the one disk read asks for "disk".
  const rootListedBy = (by: CodeLister): string | null => {
    const git = subject().git;
    return git.kind === "repo" && git.lister === by ? git.root : null;
  };
  const codeView = (): CodeTabView => state.codeMode();

  // The ownership authorities, injected once — `live` is the map's transport
  // liveness, `pulseHost` is the subject's host (a bare host change on the same
  // input value still re-keys the pulse), `active` is the caller's gate.
  const authorities = {
    live: () => padiMap.live(),
    pulseHost: host,
    active: () => hostShown() && leases.shown(),
  } as const;

  // The three git status reads + the browse file list share the repo-change
  // pulse keyed on `repoPath`. A local helper — this is the only site, so it is
  // a leaf, not a receptacle.
  function repoQuery<Input extends { repoPath: string }, Result>(
    config: Omit<
      PolledQueryConfig<Input, { repoPath: string }, unknown, Result>,
      "live" | "pulseHost" | "active" | "pulseProc" | "pulseInput"
    > & { enabled?: () => boolean },
  ): CodeQuery<Result> {
    return createPolledQuery({
      ...config,
      ...authorities,
      active: () => authorities.active() && (config.enabled?.() ?? true),
      pulseProc: () => streams().subscribeRepoChange.unenrolled,
      pulseInput: (i) => ({ repoPath: i.repoPath }),
    });
  }

  // Always-on local status — feeds the Local badge/count and the browse-tree
  // overlay, independent of the active view.
  const localStatus = repoQuery({
    input: () => {
      const p = rootListedBy("git");
      return p ? { repoPath: p, mode: "local" as const } : null;
    },
    query: (i) => rpc().git.getStatus(i),
    onError: (err) => toast.error(`Git status stream: ${err.message}`),
  });

  // Always-on branch status — feeds the Branch badge/count, base/ref, and overlay.
  // The un-fetched-base case (`WorktreeBaseBranchMissing`) raises no toast: this
  // passive read runs in every view and only feeds a badge. The Branch view
  // itself shows the error's sentence (with its `git fetch` fix) in its banner,
  // through `activeStatus.error`; any other failure toasts.
  const branchStatus = repoQuery({
    input: () => {
      const p = rootListedBy("git");
      return p ? { repoPath: p, mode: "branch" as const } : null;
    },
    query: (i) => rpc().git.getStatus(i),
    onError: (err) => {
      if (isDeclared(err, WORKTREE_BASE_BRANCH_MISSING)) return;
      toast.error(`Git status stream: ${err.message}`);
    },
  });

  // Reuse the retained status reads; mode changes do not create a second
  // query. ONE MEMO: the mode once, and the chosen query's reading once.
  // Gated on the reading's fields, so a switch between two reads that both
  // have nothing to report yet is no change.
  const activeStatus = createMemo(
    (): QueryReading<GitStatusOutput> =>
      (codeView() === "branch" ? branchStatus : localStatus)(),
    { name: "codeQueries.activeStatus", equals: sameFields },
  );

  // "The browse tree is live" — spelled once, so the two listings that feed it
  // cannot drift into querying for different views (a new view mode added to one
  // and not the other would silently fetch an overlay for a tree that isn't
  // mounted). The diff modes read the status files instead of either listing.
  //
  // Keyed on the REPO alone, never the pane: the listing is a fact about the
  // repo, and focus moves between panes are far more frequent than tile
  // switches — with the terminal id in the key, every click between two panes of
  // one repo blanked the tree and re-dispatched `fs.listAll` for a fact that had
  // not changed.
  const browseInput = (): { repoPath: string } | null => {
    const repoPath = rootListedBy("git");
    return repoPath === null ? null : { repoPath };
  };

  // The whole-repo file list.
  const allPaths = repoQuery({
    enabled: () => codeView() === "browse",
    input: browseInput,
    query: (i) =>
      rpc()
        .fs.listAll({ repoPath: i.repoPath })
        .pipe(
          Effect.map(
            (result): ScopedCodePaths => ({
              repoRoot: i.repoPath,
              paths: result.paths,
            }),
          ),
        ),
    onError: (err) => toast.error(`File list stream: ${err.message}`),
    // THE LANDING, passed on in its own frame: a view with an open waiting
    // on this listing answers it here (`CodeTab`'s inventory seat).
    onLanded: (answer) => onListing({ source: "tracked", answer }),
  });

  // The root level of a folder git cannot list (a bare repository's folder),
  // read from disk — the `allPaths` of disk mode. One level: every folder in it
  // is opened on click, through the same lazy-directory read the ignored
  // overlay uses. It rides the same repo-change pulse as the git reads, which
  // on such a root moves only with HEAD and the index; nothing new is watched.
  const diskRootLevel = repoQuery({
    enabled: () => codeView() === "browse",
    input: () => {
      const repoPath = rootListedBy("disk");
      return repoPath === null ? null : { repoPath };
    },
    query: (i) =>
      rpc()
        .fs.listDirectory({ repoPath: i.repoPath, dirPath: "" })
        .pipe(
          Effect.map(
            (result): ScopedCodePaths => ({
              repoRoot: i.repoPath,
              paths: result.paths,
            }),
          ),
        ),
    onError: (err) => toast.error(`Folder listing: ${err.message}`),
    onLanded: (answer) => onListing({ source: "disk", answer }),
  });

  // The gitignored overlay — a SEPARATE query, idle (null input) unless the
  // show-ignored toggle is on. Keeping it off `allPaths` is what lets the toggle
  // flip without disturbing the main file list: as a field on that query's input
  // it would join its value key, so every flip would blank the list, unmount
  // `<FileTree>`, and remount it collapsed — losing every hand-expanded folder
  // and the scroll position. Idling the input instead means the toggle costs the
  // extra `git ls-files` spawn only while the user actually wants the overlay.
  const ignoredPaths = repoQuery({
    enabled: () => codeView() === "browse",
    input: () => (showIgnoredFiles() ? browseInput() : null),
    query: (i) =>
      rpc()
        .fs.listIgnored({ repoPath: i.repoPath })
        .pipe(
          Effect.map(
            (result): ScopedCodePaths => ({
              repoRoot: i.repoPath,
              paths: result.paths,
            }),
          ),
        ),
    onError: (err) => toast.error(`Ignored file list: ${err.message}`),
    onLanded: (answer) => onListing({ source: "ignored", answer }),
  });

  // The active file's diff — its input reads THIS set's own `activeStatus`
  // result to find the file's `oldPath` (a cross-query dependency that rides
  // one owner).
  const diff = repoQuery({
    input: () => {
      const p = rootListedBy("git");
      const mode = codeView();
      const s = state.selectedFile(mode);
      if (!p || !s || mode === "browse") return null;
      const file = activeStatus().value?.files.find((f) => f.path === s);
      if (!file) return null;
      return { repoPath: p, filePath: s, mode, oldPath: file.oldPath };
    },
    query: (i) => rpc().git.getDiff(i),
    onError: (err) => toast.error(`Git diff stream: ${err.message}`),
  });

  // The browse file-content read — pulses on `subscribeFileChange` (repo+file).
  // Idle outside browse mode / with no selected file. Keyed on (repo, file),
  // NEVER the terminal: the bytes are a fact about the file, so switching focus
  // between two panes showing the same file must not blank the view — and the
  // one thing that DOES need a terminal, the binary preview URL, is built where
  // the subject's terminal is read (the view), so the URL can never go stale.
  //
  // IT READS ONLY WHILE A SHOWN VIEW IS SHOWING THAT PICK. The input is the
  // stored pick, but the gate is the leases' `showsPick`: the view hands its
  // own shown file (`codeTabShownSelection`) over the same channel it already
  // leases its visibility on, so the query learns the view's verdict as a
  // READ — no re-derivation here, and no clear written back into the
  // selection store. Once the tree stops showing a condemned pick the query
  // PAUSES, which retires the refcounted (repo, file) watcher pair
  // (`git: file-change` = HEAD + working tree), its asker row in the Padi
  // diagnostics panel, and the per-pulse re-read whose non-`ENOENT` failure
  // would otherwise raise a `File content stream:` toast every frame for a
  // file nobody is looking at. That is what master's clear retired, without
  // master's write.
  //
  // A PAUSE, not a null input: the stamped answer is frozen, so a file that
  // comes back is shown with its content already there and refreshed in place
  // by the resumed pulse's first frame — no blank. And the gate stays OPEN in
  // the window between a delete and the listing that proves it, because the
  // view still shows the pick until its inventory says otherwise.
  const fileContent = createPolledQuery<
    { repoPath: string; filePath: string },
    { repoPath: string; filePath: string },
    unknown,
    BrowseFileContent
  >({
    ...authorities,
    active: () =>
      hostShown() &&
      codeView() === "browse" &&
      leases.showsPick(state.selectedFile("browse")),
    input: () => {
      const p = shownRepoPath();
      const s = state.selectedFile("browse");
      return p && s ? { repoPath: p, filePath: s } : null;
    },
    pulseProc: () => streams().subscribeFileChange.unenrolled,
    pulseInput: (i) => i,
    query: (i) =>
      isBinaryPreviewable(i.filePath)
        ? rpc()
            .fs.filePreviewTag({ repoPath: i.repoPath, filePath: i.filePath })
            .pipe(
              Effect.map(
                // Cache-bust by CONTENT hash, not mtime: a real change bumps the
                // tag (so the consumer's URL changes and the img/iframe reloads)
                // while an identical-content rewrite leaves it stable.
                (previewTag): BrowseFileContent => ({
                  kind: "binary",
                  previewTag,
                }),
              ),
            )
        : rpc()
            .fs.readFile({ repoPath: i.repoPath, filePath: i.filePath })
            .pipe(
              Effect.map(
                ({ content, truncated }): BrowseFileContent => ({
                  kind: "text",
                  content,
                  truncated,
                }),
              ),
            ),
    onError: (err) => toast.error(`File content stream: ${err.message}`),
    // Delete-while-viewing parity: a file removed under the open view fails
    // with padi's declared `FileGone`; swallow it (keep the last content until
    // the selection changes).
    swallowError: (err) => isDeclared(err, FILE_GONE),
  });

  return {
    localStatus,
    branchStatus,
    activeStatus,
    allPaths,
    diskRootLevel,
    ignoredPaths,
    diff,
    fileContent,
  };
}

/** Read a fresh authoritative browse inventory for a user-initiated open.
 *
 * The retained `allPaths` window is intentionally allowed to stay visible
 * while its repo-change pulse refreshes in place. That makes the tree stable,
 * but also means a terminal link can arrive in the short interval after a file
 * was created and before the pulse's requery lands. A not-found verdict must
 * therefore confirm against a direct read before consuming the navigation
 * request. The request's captured host selects the padi procedures: an
 * in-flight confirmation must not follow the active-host projection when the
 * user switches hosts. Keep that read beside the query set so both paths
 * use the same partition: git's tracked listing (plus the ignored overlay),
 * or, for a root git cannot list (`lister` `"disk"`), the root's own level read
 * from disk — the failing `git ls-files` is never fired there.
 *
 * No cancellation token: a padi procedure call carries none under Effect
 * (D10/#18). Interrupting this effect's fiber IS the cancellation, and a
 * superseded read is ALSO discarded by `codeTabOpenController`'s own `isCurrent`
 * gate — both, deliberately: interruption is asynchronous, so a read already
 * past its last suspension can still answer after the interrupt is requested,
 * and the gate is what refuses that answer. */
export function readFreshCodePaths(
  host: HostKey,
  repoPath: string,
  lister: CodeLister,
  includeIgnored: boolean,
): Effect.Effect<string[], unknown> {
  const rpc = padiRpcOf(host);
  // No loaded levels in either arm: this read resolves a terminal link against
  // the authoritative listing, and a lazily-expanded directory's contents are a
  // VIEW concern — a path only reachable by hand-opening a folder is not
  // something a `path:line` ref can name.
  if (lister === "disk")
    return rpc.fs
      .listDirectory({ repoPath, dirPath: "" })
      .pipe(
        Effect.map((root) => diskInventory(root.paths, undefined, false).paths),
      );
  return Effect.all(
    [
      rpc.fs.listAll({ repoPath }),
      includeIgnored
        ? rpc.fs.listIgnored({ repoPath })
        : Effect.succeed(undefined),
    ],
    // The two listings are independent reads of the same repo — concurrent, as
    // the `Promise.all` they replace was. A failure now INTERRUPTS the sibling
    // rather than leaving it running into a rejection nobody reads.
    { concurrency: 2 },
  ).pipe(
    Effect.map(
      ([tracked, ignored]) =>
        mergeBrowseInventory(tracked.paths, ignored?.paths, undefined, {
          trackedPending: false,
          ignoredPending: false,
          showIgnored: includeIgnored,
        }).paths,
    ),
  );
}

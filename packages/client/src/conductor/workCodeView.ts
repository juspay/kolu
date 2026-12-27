/** A WORK'S CODE VIEW, AS THIS BROWSER KEEPS IT — the work's home behind the
 *  Code view's one state interface (`code-view/codeViewState.ts`), as
 *  `useRightPanel().code` is the Right panel's.
 *
 *  Three layers, the Right panel's three for a pane:
 *
 *  - **The view kolu-server keeps** — the `workCodeViews` collection, keyed by
 *    work id: the mode and the file open in each mode. It is what a reload,
 *    and another browser, come back to.
 *  - **This browser's own write**, held here FIRST and reported AFTER
 *    (`conductor.setWorkCodeView`, the whole view): a file click moves the
 *    view at once, and the report rides behind it. A refused report says so
 *    in ONE toast — one stable id, so a server that refuses every click is
 *    one toast and not one per click. Once this browser has written a work's
 *    view it reads its own for the rest of the session, as the Right panel
 *    does for a pane.
 *  - **Back/forward**, in the browser only, keyed by the work — never on the
 *    wire, as the Right panel's is not.
 *
 *  What the view does NOT keep here: the tree's width (one preference every
 *  Code view shares), and whose place and which root it shows (those come in
 *  the view's subject, from one read by its caller). */

import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import { DEFAULT_WORK_CODE_VIEW, type WorkCodeView } from "kolu-common/works";
import type { WorkId } from "kolu-work";
import {
  type Accessor,
  createEffect,
  createMemo,
  createStore,
  untrack,
} from "solid-js";
import { toast } from "solid-sonner";
import { createSharedRoot } from "../createSharedRoot";
import { type CodeLister, codeModeFor } from "../code-view/codeLister";
import {
  type CodeViewState,
  type SelectedFiles,
  codeHistoryVerbs,
  createCodeHistories,
  createSelectedFiles,
  NO_WRITE,
  selectionWith,
} from "../code-view/codeViewState";
import { runAction } from "../runAction";
import { app } from "../wire";
import { useWorkKeys } from "./useWorks";

/** The views this browser has written, by work — the layer read first, and
 *  a DERIVATION of which works there are.
 *
 *  A WORK THAT GOES TAKES ITS VIEW WITH IT, here as on kolu-server. A work's
 *  id is its branch, so the same branch opened again later is the same id:
 *  without this, a declined work (or one off the finished list) would come
 *  back holding this browser's old view and write the old view back on the
 *  next click. The view is let go of in the store's own derive, in the pass
 *  the works move, and the writes below stand across every derive pass.
 *
 *  ITS HISTORY GOES TOO, but from the EFFECT below rather than from the
 *  derive: `histories` is a plain map outside this store, and dropping an
 *  entry is an act, not part of deriving what the store holds. A derive is
 *  re-run whenever Solid needs the value — the act would run with it.
 *
 *  MEMBERSHIP ALONE ({@link useWorkKeys}): which works there are is the
 *  whole question here, so this reads no record and nothing it holds grows
 *  with the fleet. In a shared root, so it is built when the first view of a
 *  work asks for it and app-lifetime from then on. */
const views = createSharedRoot(() => {
  const keys = useWorkKeys();
  const store = createStore<Record<WorkId, WorkCodeView>>(
    (draft) => {
      const live = new Set<string>(keys());
      for (const id of Object.keys(draft)) {
        if (live.has(id)) continue;
        delete draft[id as WorkId];
      }
    },
    {},
    { name: "workCodeViews" },
  );
  // THE DEPARTURES, ONCE EACH. The compute is the membership; the function
  // drops each departed work's back/forward stack and writes no reactive
  // state — `histories` is a plain map, so nothing here is a source anybody
  // reads.
  let known = new Set<string>();
  createEffect(
    () => new Set<string>(keys()),
    (live) => {
      for (const id of known) if (!live.has(id)) histories.forget(id as WorkId);
      known = live;
    },
    { name: "workCodeViews.forgetDeparted" },
  );
  return store;
});

/** ... and the ones kolu-server keeps: one subscription for the app. */
const served = createSharedRoot(() => app.collections.workCodeViews.use());

/** Back/forward per work, with the root it was recorded under. */
const histories = createCodeHistories<WorkId>();

/** The view as it stands: this browser's write, else the one kolu keeps,
 *  else where a fresh pane stands. */
function viewOf(work: WorkId): WorkCodeView {
  return views()[0][work] ?? served().byKey(work)?.() ?? DEFAULT_WORK_CODE_VIEW;
}

/** A held record AS A DRAFT: the decoded view type is readonly, and the store
 *  write below assigns its leaves one at a time. */
type WorkCodeDraft = {
  -readonly [K in keyof Omit<
    WorkCodeView,
    "selectedFileByMode"
  >]: WorkCodeView[K];
} & {
  selectedFileByMode?: {
    -readonly [M in keyof SelectedFiles]: SelectedFiles[M];
  };
};

/** ONE DESCRIPTION OF THE CHANGE, written and reported. ONE LEAF PER WRITE:
 *  assigning a rebuilt `selectedFileByMode` over the map the store already
 *  holds is `IMMUTABLE_UPDATE_IN_STORE` — two keys written, one of them
 *  unchanged — and wakes every reader of the other modes' leaves for a
 *  one-mode change. So `mutate` is that per-leaf write, made on the store's
 *  draft — or, for a work this browser holds no entry for yet, on a plain copy
 *  of where the view `standing` has it — and the whole-view report the wire
 *  takes is a plain copy of THAT record, taken inside the setter after the
 *  mutation: a caller says the change once, and the browser cannot come to
 *  show one thing while the server was told another. Read from the draft, not
 *  from the store outside the setter, because a store read before the flush
 *  answers the value of the last flush: two writes in one turn would report
 *  the second without the first. The same rule, and the same four branches,
 *  as the Right panel's `writeFrom` arm (`right-panel/useRightPanel.ts`), the
 *  other face of this interface. */
function write(
  work: WorkId,
  standing: WorkCodeView,
  mutate: (draft: WorkCodeDraft) => void,
): void {
  // Assigned inside the setter below, which the store runs synchronously.
  let reported!: WorkCodeDraft;
  views()[1]((all) => {
    const held = all[work] as WorkCodeDraft | undefined;
    const state = held ?? plainCopy(standing);
    mutate(state);
    if (!held) all[work] = state;
    reported = plainCopy(state);
  });
  runAction(
    "save a work's Code view",
    app.procedures.conductor
      .setWorkCodeView({
        work,
        view: {
          codeMode: reported.codeMode,
          // SPREAD, never an explicit `undefined`: the field is an optional
          // KEY on the wire, and the bound face refuses a present-but-
          // undefined one (the Right panel's report says the same).
          ...(reported.selectedFileByMode !== undefined && {
            selectedFileByMode: reported.selectedFileByMode,
          }),
        },
      })
      .pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            toast.error(
              `Failed to save where this work's Code view was: ${toError(err).message}`,
              { id: "work-code-view-report-failed" },
            );
          }),
        ),
      ),
  );
}

/** A VIEW AS PLAIN VALUES — a copy, never the store's own objects, so
 *  whoever compares against it, changes it or reports it reads no store
 *  property. */
function plainCopy(now: WorkCodeView): WorkCodeDraft {
  return now.selectedFileByMode === undefined
    ? { codeMode: now.codeMode }
    : {
        codeMode: now.codeMode,
        selectedFileByMode: { ...now.selectedFileByMode },
      };
}

/** ... for the work's view as it stands. */
const plainView = (work: WorkId): WorkCodeView => plainCopy(viewOf(work));

/** A WORK'S CODE VIEW STATE — the interface the view reads, for `work`.
 *  `lister` is who lists the work's root, for the one browse-only rule.
 *
 *  THE WRITE IS PLANNED, NOT MIRRORED. A selection is reached from a click
 *  and from the open controller's landing, and the record the next write is
 *  built from used to be kept in a plain field here so that landing — which
 *  runs in an effect's callback — would not raise STRICT_READ_UNTRACKED.
 *  That hid the finding. The record is read HERE, where the plan is taken
 *  (a handler, or the controller's effect COMPUTE), and what comes back is
 *  the write alone. Two writes in one frame still compose: each write lands
 *  on the store's own draft, which carries the earlier write of that frame,
 *  and the report is read from that draft.
 *
 *  THE TWO READS ARE MEMOS, built here under the caller's owner (the view
 *  that shows the work): the mode is one, and each mode's picked file is one
 *  (`createSelectedFiles`), so an asker holds one subscription per ask rather
 *  than walking this browser's views and the served view in its own scope. */
export function workCodeState(
  work: WorkId,
  lister: Accessor<CodeLister | null>,
): CodeViewState {
  const codeMode = createMemo(
    () => codeModeFor(lister(), viewOf(work).codeMode),
    { name: "workCode.codeMode" },
  );
  const selectedFile = createSelectedFiles(
    "workCode.selectedFile",
    (mode) => viewOf(work).selectedFileByMode?.[mode] ?? null,
  );
  return {
    codeMode,
    setCodeMode: (mode) => {
      const standing = plainView(work);
      if (standing.codeMode === mode) return;
      write(work, standing, (s) => {
        s.codeMode = mode;
      });
    },
    selectedFile,
    // SAMPLED: a plan is a point-in-time decision, and the caller taking it
    // is often the computation whose callback writes this very record —
    // tracking the read there would make that effect a reader of its own
    // write (EFFECT_WRITES_OWN_SOURCE).
    planSelectedFile: (mode, path) => {
      const standing = untrack(() => plainView(work));
      const next = selectionWith(standing.selectedFileByMode, mode, path);
      if (next === "unchanged") return NO_WRITE;
      return () =>
        write(work, standing, (s) => {
          if (next === undefined) {
            // The last selection went away. ABSENCE — not a present
            // `undefined` — is the only spelling of "no selection".
            delete s.selectedFileByMode;
          } else if (s.selectedFileByMode === undefined) {
            s.selectedFileByMode = { ...next };
          } else if (path === null) {
            delete s.selectedFileByMode[mode];
          } else {
            s.selectedFileByMode[mode] = path;
          }
        });
    },
    // The stack is this work's own and is not keyed on anything reactive, so
    // its plan reads nothing — the shape is shared with the Right panel's,
    // where it is.
    ...codeHistoryVerbs(() => histories.browserFor(work)),
  };
}

/** Keep a work's back/forward in step with the root its view shows: dropped
 *  when the root moves, kept on the first call so a fresh mount does not lose
 *  a stack. The caller hands the work and its root as one pair, read
 *  together. */
export function syncWorkCodeRoot(work: WorkId, root: string | null): void {
  histories.syncRepo(work, root);
}

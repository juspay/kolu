/** A PICKED WORK'S CODE VIEW — the Right panel's Code tab, about the work's
 *  own worktree, on the work's own host.
 *
 *  Not a copy: it is the one Code view (`code-view/CodeTab.tsx`), handed
 *  the work's five inputs.
 *
 *  - **What it is about**, from the one reading of a work's worktree
 *    (`workPlaceOf`): its host and path; who lists the root, from the git
 *    reading of a member standing in it (git with none); the terminal a
 *    picture's or a download's bytes are fetched through, or none. With none,
 *    the tree, the diffs, text and comments still work, and a picture or a
 *    download says in a line why it cannot be fetched. Its place and its
 *    comments are the WORK's, whichever terminal is up.
 *  - **Where its place is kept**: kolu-server, per work
 *    (`workCodeView.ts`), so the mode and the open file come back after a
 *    reload and in another browser.
 *  - **Its reads**, its own set, to the work's host, read only while it is
 *    shown — it is mounted only while Code is the view in front of a picked
 *    work, and leases the Conductor's own shown fact.
 *  - **Its own door**: a link, a wikilink, "Open path:N" and a history step
 *    land in THIS view, and never touch the Right panel.
 *  - **Its arrangement**, from its own box's width, not the window's: the
 *    work shares the window with the chat and a sidebar a person sizes. A
 *    wide box stands the tree beside the file, a narrow one (every phone)
 *    stacks it above (`codeArrangement`). The view is not built until the
 *    box has been measured once, so it is built in the arrangement its width
 *    calls for; after that a change of width turns it and never rebuilds it.
 *
 *  An open work whose worktree kolu has not read yet, or whose branch git
 *  says is checked out nowhere, says so in one line, the Worktree part's
 *  own. A finished work has no switch, so no Code view. */

import { decodeHostKey } from "kolu-common/hostKey";
import type { Work, WorkId } from "kolu-work";
import { createElementSize } from "@solid-primitives/resize-observer";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";
import CodeTab from "../code-view/CodeTab";
import {
  buildCodeQueries,
  createCodeLeases,
  createCodeListings,
} from "../code-view/codeQueries";
import type { CodeSubject } from "../code-view/codeSubject";
import { codeOwner } from "../code-view/codeTabOpenController";
import { codeArrangement } from "../code-view/codeSplit";
import { createCodeDoor } from "../code-view/codeDoor";
import { paneHeight } from "./livePanes";
import { syncWorkCodeRoot, workCodeState } from "./workCodeView";
import type { MemberLine } from "./workFacts";
import {
  type WorkPlace,
  WORKTREE_ABSENT,
  WORKTREE_UNREAD,
  workPlaceOf,
} from "./workFile";

/** The view, over a worktree kolu has read. */
const Read: Component<{
  id: WorkId;
  place: WorkPlace;
}> = (props) => {
  // The work is fixed for this mount: a card is one work's, and every card is
  // built keyed by that id (`WorkColumn.tsx`). READ ONCE, so the body takes no
  // reactive read of its own — the owner and the view state are built from
  // this id and never re-made.
  const work = untrack(() => props.id);
  const owner = codeOwner("work", work);
  const subject = createMemo(
    (): CodeSubject => ({
      owner,
      host: decodeHostKey(props.place.host),
      git: {
        kind: "repo",
        root: props.place.repoPath,
        lister: props.place.lister,
      },
      terminalId: props.place.terminalId,
      // A WORK'S COMMENTS ARE THE WORK'S: whichever member is up, or none.
      comments: { kind: "work", id: props.id },
    }),
  );
  const state = workCodeState(work, () => props.place.lister);
  const leases = createCodeLeases();
  // This view's own listing landings: the queries run them as each browse
  // listing answers, and the open controller takes a seat on them.
  const listings = createCodeListings();
  const queries = {
    ...buildCodeQueries({
      subject,
      state,
      active: leases.shown,
      showsPick: leases.showsPick,
      onListing: listings.notify,
    }),
    lease: leases.lease,
    listings: listings.subscribe,
  };
  const door = createCodeDoor((mode) => ({
    host: subject().host,
    owner,
    repoRoot: props.place.repoPath,
    mode,
  }));
  // The work's back/forward follows its root.
  createEffect(
    () => props.place.repoPath,
    (root) => {
      syncWorkCodeRoot(work, root);
    },
  );
  const [box, setBox] = createSignal<HTMLDivElement>();
  const boxSize = createElementSize(box);
  // The box's width once it has been measured, and from then on. A fresh
  // object per width keeps the gate below truthy at a width of 0, so it opens
  // once and stays open.
  const measured = createMemo((was: { px: number } | undefined) =>
    boxSize.width === null ? was : { px: boxSize.width },
  );
  return (
    <div
      ref={setBox}
      data-testid="work-code"
      class="min-h-0"
      style={{ height: paneHeight("stack", 1) }}
    >
      <Show when={measured()}>
        {(width) => (
          <CodeTab
            subject={subject()}
            state={state}
            queries={queries}
            door={door}
            arrangement={codeArrangement(width().px)}
          />
        )}
      </Show>
    </div>
  );
};

const WorkCode: Component<{
  id: WorkId;
  work: Work;
  members: ReadonlyArray<MemberLine>;
}> = (props) => {
  const place = createMemo(() => workPlaceOf(props.work, props.members));
  const line = (testid: string, words: string) => (
    <p data-testid={testid} class="m-0 font-mono text-[0.62rem] text-fg-3">
      {words}
    </p>
  );
  // ONE ARM PER ANSWER git gave for the work's folder, as the Worktree part
  // draws them: never "not read yet" for a branch git placed nowhere.
  return (
    <Switch>
      <Match when={props.work.worktree.kind === "unread"}>
        {line("work-code-unread", WORKTREE_UNREAD)}
      </Match>
      <Match when={props.work.worktree.kind === "absent"}>
        {line("work-code-absent", WORKTREE_ABSENT)}
      </Match>
      <Match when={place()}>
        {(at) => <Read id={props.id} place={at()} />}
      </Match>
    </Switch>
  );
};

export default WorkCode;

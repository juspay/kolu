/** ONE PIECE OF WORK — a card on the board, a needs-you card, a line of the
 *  Finished list, or the picked work.
 *
 *  ON THE BOARD a card is a few lines and answers the only question a person
 *  has while something is running: what is this, where is it in the stage
 *  board, what is happening in it, who is on it, and for how long. Its top
 *  line names the repository and the machine; its title wraps whole; its
 *  status line says what is happening in plain words (`Building · 7/12`,
 *  `In review · round 3`, `Nobody working · in Build`); its foot holds one
 *  icon per terminal, the pull request as a link, and a bar for its checks.
 *  A card nobody is working on has a dashed edge and a quieter title.
 *  Pressing it picks the work.
 *
 *  A WORK THAT NEEDS YOU is a full-width card above the board, with its
 *  question on it (the SAME form as the chat, so answering either settles the
 *  one question), or — for a green PR handed over — one line and the way to
 *  the PR. Its head names its stage in a chip and how long it has waited.
 *
 *  A FINISHED WORK is a LINE of the Finished list: title, repository, how it
 *  ended, how long it ran and when.
 *
 *  PICKED, it is the work the screen is about, with a switch between three
 *  views. **Terminals** is a live pane per terminal (`WorkLive.tsx`), in
 *  front while one is up. **Code** is the Code view of the work's worktree
 *  (`WorkCode.tsx`), in front only when a person chose it. **Details** is
 *  the record behind the face, short however long the work runs: one row per
 *  terminal; the files; the pull request; the setup as one line and the
 *  latest three decisions; and the timeline of ONE stage — the map is its
 *  index: pressing a stage shows that stage's events — with the TRAIL of
 *  every visit above it, whose segments index it by visit; "whole timeline"
 *  unfolds all of it in place. Then **Stop**, one of the two ways a piece of
 *  work is ended on purpose. The picked work keeps the stage map, the
 *  subtitle and the terminals' table; the board card does not.
 *
 *  A CARD IS DRAWN FROM THE STATE SUM, and the faces are built from different
 *  values. An ENDED work says how it ended, what was kept and where the time
 *  went, and offers **Reopen** — and it has no terminals, no lock and no open
 *  question anywhere on it, because the ended half of the sum has nowhere to
 *  put them and this component has nothing to read them from.
 *
 *  NOTHING HERE IS STORED TWICE. The card reads `kolu-work`'s folds over the
 *  record (`standing`, `stages`, `took`) and the three live facts a browser
 *  has anyway — how a member terminal stands, which agent is in it, and a PR's
 *  check runs. A number that moves every second is never written down.
 *
 *  A WORK CHIP ELSEWHERE CAN ASK FOR THIS WORK (`./workListing.ts`'s
 *  `showWork`): it is picked, and once it is on screen it scrolls itself into
 *  view and flashes once. */

import { PrPip } from "@kolu/solid-dockrow";
import { identityColor, recencyText } from "@kolu/solid-dockrow/rowValues";
import { NeedsYouCapsule } from "@kolu/solid-statepip";
import { dualPhrase } from "@kolu/terminal-vocab/duration";
import { Option } from "effect";
import { DASH } from "kolu-common/surface";
import {
  type Doubt,
  lifetime,
  openAsks,
  type StageName,
  type Work,
  type WorkId,
} from "kolu-work";
import type { JSX } from "@solidjs/web";
import {
  type Component,
  createEffect,
  createMemo,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createEdgeState } from "../createEdgeState";
import { sameFields } from "../sameItems";
import { elapsedSince } from "../time/duration";
import RepoMonogram from "../ui/RepoMonogram";
import WorkSubtitle from "./WorkSubtitle";
import { useShown, useShownClock } from "../ui/shown";
import Tip from "../ui/Tip";
import WorkCardActions from "./WorkCardActions";
import WorkQuestion from "./WorkQuestion";
import StageMap from "./StageMap";
import WorkDetails from "./WorkDetails";
import WorkLive from "./WorkLive";
import ChecksBar from "./ChecksBar";
import PrText from "./PrText";
import WorkMemberIcons from "./WorkMemberIcons";
import { PICKED_VIEWS, type PickedView, pickedView } from "./livePanes";
import { workFileSource } from "./workFile";
import {
  cardShown,
  cardWaiting,
  chooseView,
  chosenView,
  isPicked,
  pickWork,
  stageAskedFor,
  togglePick,
  wantedCard,
} from "./workListing";
import { createWorkFacts } from "./workFacts";
import { type TimelinePick, timelineShown } from "./timelineView";
import WorkStanding, { standingClock } from "./WorkStanding";
import {
  cardPrWords,
  columnOf,
  latestNote,
  outcomeWords,
  repoName,
  restingStages,
  sameStages,
  STAGE_INK,
  STAGE_LABEL,
  stagesOf,
  timeSpentOnYou,
  WORK_DOT,
  workHost,
  worktreeKeptLine,
  workWhere,
} from "./workReadings";
import WorkTerminals from "./WorkTerminals";
import WorkHeld from "./WorkHeld";
import WorkWorktree from "./WorkWorktree";
import WorkCode from "./WorkCode";

/** What each of the picked work's views is called on its switch. */
const VIEW_WORD: Record<PickedView, string> = {
  terminals: "Terminals",
  code: "Code",
  details: "Details",
};

/** TWO PRESSES THAT ASK FOR THE SAME PART OF THE TIMELINE. A press mints its
 *  pick, so identity says nothing about what it asked for; the stage or the
 *  visit it names is the whole of it. */
const samePick = (
  a: TimelinePick | undefined,
  b: TimelinePick | undefined,
): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind === "stage") return b.kind === "stage" && a.stage === b.stage;
  return b.kind === "visit" && a.visit === b.visit;
};

/** ONE OPEN QUESTION'S PLACE ON THE CARD — what a route onto that question
 *  scrolls to. Whether the question is in view is the question's own to say
 *  (`WorkQuestion`), wherever it is drawn. */
const AskSlot: Component<{
  ask: string;
  boxes: Map<string, HTMLElement>;
  children: JSX.Element;
}> = (props) => {
  let box!: HTMLDivElement;
  onSettled(() => {
    props.boxes.set(props.ask, box);
    return () => props.boxes.delete(props.ask);
  });
  return (
    <div ref={box} data-testid="work-ask-slot" class="mb-2.5 scroll-m-3">
      {props.children}
    </div>
  );
};

const WorkCard: Component<{
  /** The id the work is filed under — its key, canonical. The record carries
   *  no id of its own, so every act about this work (answering it, stopping
   *  it, opening a file of it) names this. */
  id: WorkId;
  work: Work;
  /** HOW IT IS DRAWN. `card` is a card on the board: the work in progress,
   *  in its stage's column. `needs` is the full-width card above the board
   *  for a work waiting on you, with its question. `line` is a finished work
   *  in the Finished list. `picked` is the work the screen is about, with its
   *  Terminals and Details. A press on any of them picks it; a press on the
   *  picked one unpicks it. */
  shape: "needs" | "card" | "line" | "picked";
}> = (props) => {
  // The column's clock, stopped while nobody is looking at the pane: every
  // duration on this card ticks from it, and a hidden pane ticks for nobody.
  const now = useShownClock();
  /** Its record as one read, its members, its own PR and checks, and where
   *  it stands — the one reading the work's line in the sidebar and its
   *  chip read too. Every fold below reads `record()`: a fold is a total
   *  function of the record, and reading the store leaf by leaf subscribes
   *  one node per leaf where this subscribes one per record. */
  const { record, members, pr, checks, at } = createWorkFacts(
    () => props.id,
    () => props.work,
  );

  const isOpen = () => isPicked(props.id);

  /** A ROUTE ASKED FOR THIS CARD: once it is on screen, scroll it into view
   *  and flash it once — onto the question the route named, when it named
   *  one. Asked of `shown`, as every retained view asks before touching the
   *  page — a request made while the column is hidden waits for it to come
   *  back. */
  let card!: HTMLElement;
  /** The open questions' boxes, by ask — what a route onto one scrolls to. */
  const askBoxes = new Map<string, HTMLElement>();
  const onScreen = useShown();
  let frame: number | undefined;
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  });
  createEffect(
    () => ({ want: wantedCard(), id: props.id, onScreen: onScreen() }),
    ({ want, id, onScreen: visible }) => {
      if (want === null || want.id !== id || !visible) return;
      // ANSWERED ALREADY: the request stands after it is served (it names the
      // work that is still picked), so what tells a new ask from a standing
      // one is the cards' own cursor, not the request going away.
      if (!cardWaiting(want.seq)) return;
      cardShown(want.seq);
      if (frame !== undefined) cancelAnimationFrame(frame);
      // After the frame that laid the card out: a card the listing has just
      // opened, or a band that has just come out, has no box until then. What
      // happens in that frame is DOM end to end — the box is measured, and the
      // mark is an attribute the stylesheet animates once
      // (`index.css`, `.work-card[data-flash]`), so the ring ends with the
      // animation instead of with a timer. A second ask restarts it the way a
      // CSS animation is restarted: off, let the layout notice, on again.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const question = want.ask === null ? undefined : askBoxes.get(want.ask);
        (question ?? card).scrollIntoView({ block: "nearest" });
        if (card.hasAttribute("data-flash")) {
          card.removeAttribute("data-flash");
          void card.offsetWidth;
        }
        card.setAttribute("data-flash", "");
      });
    },
    // An effect takes no name from the compiler, and its findings are
    // reported at its OWNER's JSX site, so this one says which effect it is.
    { name: "wantedCard" },
  );

  /** WHAT IS BEING ASKED, or `undefined` for a work that is over. EVERY open
   *  ask: a Conductor that asks about a failing check while a plan approval
   *  is still open has put two things to the human, and a face that draws
   *  one of them makes the second answerable nowhere. */
  const live = createMemo(() => {
    const work = record();
    return work.state.kind === "open" ? { asks: openAsks(work) } : undefined;
  });
  /** All the time this work has waited on you, while it is still running. */
  const onYou = createMemo(() => {
    const work = record();
    return work.state.kind === "open"
      ? timeSpentOnYou(work, new Date(now()).toISOString())
      : 0;
  });

  /** WHERE THE FILES COME FROM — the one derivation, shared with the reader a
   *  file row opens (`workFile.ts`): the live worktree while a member reports
   *  one, kolu's kept copy otherwise. The card never asks which it got. */
  const source = createMemo(() =>
    workFileSource(props.id, record(), members()),
  );

  /** THE STAGES, read once for the map, the trail and the timeline they
   *  index — and gated on what they say: the fold walks the whole timeline
   *  again on every tick of the clock, so a card whose stages have not moved
   *  would redraw its map, its trail and every timeline row each second. */
  const read = createMemo(
    () => stagesOf(record(), new Date(now()).toISOString()),
    { equals: sameStages },
  );
  /** WHAT THE PICKED WORK SHOWS OF ITS TIMELINE — the stage pressed on the
   *  map or the visit pressed on the trail (none: the stage the work is in)
   *  and whether the whole timeline is out. The face's own, seeded from the
   *  press that picked it: a work unpicked forgets both, so the next time it
   *  is picked it follows the work again.
   *
   *  DERIVED ON THE PICK EDGE, not reset from an effect's apply arm — see
   *  `createEdgeState`, which owns that mechanism and the reason for it. */
  const [pressed, setPressed] = createEdgeState<TimelinePick | undefined>(
    "workCardPressed",
    isOpen,
    {
      open: untrack(isOpen),
      // READ ONCE, deliberately: the seed is the press that picked this work,
      // and a later press writes this derivation rather than re-seeding it.
      value: untrack(() => {
        const asked = stageAskedFor();
        return isOpen() && asked !== undefined
          ? { kind: "stage", stage: asked }
          : undefined;
      }),
    },
    // A pick keeps what the press that made it wrote; an unpick forgets.
    (prev, open) => (open ? prev : undefined),
    samePick,
  );
  const [whole, setWhole] = createEdgeState<boolean>(
    "workCardWhole",
    isOpen,
    { open: untrack(isOpen), value: false },
    (prev, open) => (open ? prev : false),
  );
  /** ... read ONCE per redraw, for the map, the trail and the timeline. */
  const view = createMemo(() =>
    timelineShown(record(), read(), pressed(), whole()),
  );
  /** The stage, or doubt, pressed on the map: the place whose events the
   *  picked work shows, none while it is not picked, a visit is shown or the
   *  whole timeline is out. */
  const shownStage = (): StageName | Doubt | undefined => {
    const shown = view().view;
    return isOpen() && shown.kind === "stage" && shown.stage !== "setup"
      ? shown.stage
      : undefined;
  };
  /** ... and the visit pressed on the trail. */
  const shownVisit = (): number | undefined => {
    const shown = view().view;
    return shown.kind === "visit" ? shown.visit : undefined;
  };

  /** A line is one line of the Finished list, which draws the edges. */
  const flat = () => props.shape === "line";
  /** The repository a branch work is in; a watch has none. */
  const repo = (): string | undefined =>
    props.work.key.kind === "branch"
      ? repoName(props.work.key.repo)
      : undefined;
  /** The machine, as a person says it. */
  const hostName = (): string | undefined =>
    Option.getOrUndefined(workHost(props.work));
  /** WHERE THE WORK RUNS, in the card's top line: its repository (when it
   *  has one) and its machine. */
  const whereTop = (): string =>
    [repo(), hostName()]
      .filter((one): one is string => one !== undefined)
      .join(" · ");
  /** THE COLUMN the board has this work in — the stage it is in, as the
   *  board's own reading says, so a test reads where a work is without the
   *  map. */
  const column = createMemo(() => columnOf(restingStages(record())));
  /** NOBODY IS WORKING ON IT — the standing the card draws apart. */
  const quiet = () => at().quiet;
  /** THE STAGE a needs-you card names in its chip: the exact place it stands
   *  in (`Approve`, `Merge`), not the board's wider column. */
  const chip = createMemo(
    () => {
      const stages = restingStages(record());
      if (stages.kind === "staged") {
        const place = stages.where.place;
        return { name: STAGE_LABEL[place], ink: STAGE_INK[place] };
      }
      return {
        name: stages.kind === "none" ? "Watching" : "Setup",
        ink: STAGE_INK.setup,
      };
    },
    { equals: sameFields },
  );
  /** How a finished work ended; nothing for one still in progress. */
  const endedHow = (): string | undefined =>
    props.work.state.kind === "ended"
      ? outcomeWords(props.work.state.outcome)
      : undefined;
  /** When it ended, as an age: "2d ago". */
  const endedAgo = (): string => {
    const elapsed = elapsedSince(at().since, now());
    return elapsed === DASH ? "just now" : `${elapsed} ago`;
  };
  /** The pull request's number, as a card's foot words it (`#77 draft`). */
  const prWords = createMemo(() =>
    Option.getOrUndefined(cardPrWords(record())),
  );

  /** A terminal of the work is up: there is a screen to watch. */
  const anyUp = () => members().some((one) => one.up);
  /** THE PICKED WORK'S VIEW IN FRONT. A work that is over has no terminals,
   *  so its details are all it has. */
  const shownView = (): PickedView =>
    live() === undefined ? "details" : pickedView(chosenView(), anyUp());

  /** WHAT THE CARD'S TOOLTIP SAYS, when the card has no room for it: the
   *  branch it is on, what the agent at work says it is doing, and the
   *  Conductor's latest note with its age. */
  const tip = createMemo(() => {
    const where = workWhere(record());
    const doing = members().find((one) => one.doing !== null)?.doing;
    const note = Option.getOrUndefined(latestNote(record()));
    return [
      where.kind === "branch" ? where.branch : "watching",
      doing,
      note === undefined
        ? undefined
        : `${note.text} · ${elapsedSince(note.at, now())} ago`,
    ]
      .filter((one): one is string => one !== undefined)
      .join("\n");
  });

  /** THE SWITCH between the picked work's three views, in its head. */
  const views = () => (
    <div
      data-testid="work-views"
      class="mt-2 inline-flex rounded-md border border-edge bg-surface-1 p-0.5"
    >
      <For each={PICKED_VIEWS}>
        {(one) => (
          <button
            type="button"
            data-testid="work-view"
            data-view={one}
            aria-pressed={shownView() === one ? "true" : "false"}
            class={[
              "cursor-pointer rounded px-2.5 py-0.5 text-[0.72rem]",
              shownView() === one
                ? "bg-surface-0 font-semibold text-fg shadow-sm"
                : "text-fg-2 hover:text-fg",
            ]}
            onClick={() => chooseView(one)}
          >
            {VIEW_WORD[one]}
          </button>
        )}
      </For>
    </div>
  );

  /** The parts the picked work draws, each in one place. */
  const age = () => (
    <Tip
      class="pointer-events-auto shrink-0"
      label="How long this piece of work has run"
    >
      <span
        data-testid="work-age"
        class="shrink-0 font-mono text-[0.62rem] tabular-nums text-fg-3"
      >
        {dualPhrase(lifetime(record(), new Date(now()).toISOString()))}
      </span>
    </Tip>
  );
  const subtitle = () => (
    <>
      <p class="m-0 mt-0.5 flex min-w-0 items-center gap-2 font-mono text-[0.62rem] text-fg-3">
        {/* THE SNAPSHOT, like every other fold on this card. */}
        <WorkSubtitle work={record()} pr={pr()} />
        {/* HOW LONG IT HAS WAITED ON YOU, all told — from a whole second, so a
            setup answered in a blink does not read "you 0s". */}
        <Show when={onYou() >= 1000}>
          <span data-testid="work-on-you" class="shrink-0 text-alert">
            you {dualPhrase(onYou())}
          </span>
        </Show>
      </p>
      <WorkHeld work={props.work} />
    </>
  );
  const title = () => (
    <span
      data-testid="work-card-title"
      class="min-w-0 flex-1 truncate text-base font-semibold text-fg"
    >
      {props.work.title}
    </span>
  );
  const standing = () => (
    <WorkStanding
      work={record()}
      line={at()}
      clock={standingClock(at(), now())}
      testId="work-standing"
    />
  );
  /** THE MAP — each stage that has happened is a button that picks the work
   *  on that stage's events: an index into the timeline. */
  const map = () => (
    <StageMap
      stages={read()}
      size="full"
      testId="stage-map"
      index={{
        shown: shownStage,
        show: (stage) => {
          setPressed({ kind: "stage", stage });
          setWhole(false);
          if (isOpen()) chooseView("details");
          else pickWork(props.id, stage);
        },
      }}
    />
  );
  /** ITS TERMINALS, ON THE FACE — every work in progress lists them without
   *  being opened. An ended work has none (`live` is the open arm of the
   *  state sum). */
  const terminals = () => (
    <Show when={live() !== undefined}>
      <WorkTerminals work={record()} members={members()} now={now()} />
    </Show>
  );
  /** The face's press: a button laid UNDER the text rather than wrapped
   *  round it, so the PR number the text names can be a link of its own and
   *  the map's stages and the terminals' controls buttons of their own —
   *  the text lets presses through to it, and only those take them. */
  const head = () => (
    <button
      type="button"
      data-testid="work-card-head"
      aria-expanded={isOpen() ? "true" : "false"}
      aria-label={props.work.title}
      class={["absolute inset-0 cursor-pointer", { "rounded-xl": !flat() }]}
      onClick={() => togglePick(props.id)}
    />
  );
  /** THE FOOT of a card: one icon per terminal (a press opens that
   *  terminal's Look), then the pull request as a link and its checks bar. A
   *  needs-you card adds how long the work has run, which its head has no room
   *  for. */
  const foot = (runtime?: JSX.Element) => (
    <div class="mt-1.5 flex min-w-0 items-center gap-1.5">
      <WorkMemberIcons members={members()} />
      <span class="grow" />
      <Show when={Option.getOrUndefined(pr())}>
        {(one) => <PrPip pr={one()} />}
      </Show>
      <Show when={prWords()}>
        {(words) => (
          <span class="shrink-0 font-mono text-[0.6rem] text-fg-3">
            <PrText work={record()} text={words()} />
          </span>
        )}
      </Show>
      <Show when={Option.getOrUndefined(checks())}>
        {(tally) => <ChecksBar tally={tally()} />}
      </Show>
      {runtime}
    </div>
  );
  /** THE QUESTIONS, ON THE FACE — a work that needs you is answered where it
   *  stands, without opening it. EVERY open ask, not the oldest. Drawn once
   *  per face, so the picked work does not carry a second copy. */
  const asks = () => (
    <Show when={live()}>
      {(asking) => (
        <Show when={asking().asks.length > 0}>
          <div data-testid="work-asks" class="px-2.5 pb-2">
            <For each={asking().asks}>
              {(ask) => (
                <AskSlot ask={ask} boxes={askBoxes}>
                  <WorkQuestion
                    work={record()}
                    id={props.id}
                    ask={ask}
                    from="card"
                  />
                </AskSlot>
              )}
            </For>
          </div>
        </Show>
      )}
    </Show>
  );

  return (
    <article
      ref={card}
      data-testid="work-card"
      data-shape={props.shape}
      data-work={props.id}
      data-who={at().who}
      data-stage={column()}
      data-quiet={quiet() ? "" : undefined}
      data-open={isOpen() ? "" : undefined}
      data-view={isOpen() ? shownView() : undefined}
      data-state={props.work.state.kind}
      data-outcome={
        props.work.state.kind === "ended"
          ? props.work.state.outcome.kind
          : undefined
      }
      title={props.shape === "card" ? tip() : undefined}
      // A card has its own border, and its needs-you edge is the one piece of
      // colour a card on the board carries: a column of works must say which
      // one is on you without being read. A card nobody is working on has a
      // dashed one. A work a chip asked for flashes once (`index.css`,
      // `.work-card`).
      class={[
        "work-card min-w-0 scroll-m-3 overflow-hidden bg-surface-0",
        { "rounded-xl border": !flat() },
        { "border-alert/55": props.shape === "needs" },
        {
          "border-edge":
            (props.shape === "picked" || props.shape === "card") && !quiet(),
        },
        {
          "border-dashed border-edge bg-surface-1":
            props.shape === "card" && quiet(),
        },
      ]}
    >
      <Show
        when={props.shape === "line"}
        fallback={
          <Show
            when={props.shape === "picked"}
            fallback={
              <Show
                when={props.shape === "needs"}
                fallback={
                  // THE BOARD'S CARD.
                  <div class="relative px-2.5 py-2">
                    {head()}
                    <div class="pointer-events-none relative [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
                      <div class="flex min-w-0 items-center gap-1.5 font-mono text-[0.6rem] text-fg-3">
                        <Show
                          when={repo()}
                          fallback={
                            <span
                              aria-hidden="true"
                              class={`mx-0.5 h-2 w-2 shrink-0 rounded-full ${WORK_DOT[at().who]}`}
                            />
                          }
                        >
                          {(name) => (
                            <RepoMonogram
                              group={name()}
                              color={identityColor(name())}
                              size="xs"
                            />
                          )}
                        </Show>
                        <span class="min-w-0 flex-1 truncate">
                          {whereTop()}
                        </span>
                        <span
                          data-testid="work-card-since"
                          title={
                            quiet()
                              ? "Since the last agent stopped"
                              : "In this state for"
                          }
                          class="shrink-0 tabular-nums"
                        >
                          {standingClock(at(), now())}
                        </span>
                      </div>
                      <div
                        data-testid="work-card-title"
                        class={[
                          "mt-1.5 text-[0.78rem] font-semibold leading-snug",
                          quiet() ? "text-fg-2" : "text-fg",
                        ]}
                      >
                        {props.work.title}
                      </div>
                      <div class="mt-1.5 flex min-w-0 items-center">
                        <WorkStanding
                          work={record()}
                          line={at()}
                          testId="work-card-standing"
                        />
                      </div>
                      {foot()}
                    </div>
                  </div>
                }
              >
                {/* THE NEEDS-YOU CARD: its head names the stage and how long
                    it has waited; its question, or a merge's one line, is
                    answered where it stands. */}
                <>
                  <div class="relative px-2.5 py-2">
                    {head()}
                    <div class="pointer-events-none relative [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
                      <div class="flex min-w-0 items-center gap-2">
                        <Show
                          when={repo()}
                          fallback={
                            <span
                              aria-hidden="true"
                              class={`mx-0.5 h-2 w-2 shrink-0 rounded-full ${WORK_DOT[at().who]}`}
                            />
                          }
                        >
                          {(name) => (
                            <RepoMonogram
                              group={name()}
                              color={identityColor(name())}
                              size="xs"
                            />
                          )}
                        </Show>
                        <span
                          data-testid="work-card-title"
                          class="min-w-0 flex-1 truncate text-[0.8rem] font-semibold text-fg"
                        >
                          {props.work.title}
                        </span>
                        <span class="min-w-0 max-w-[40%] truncate font-mono text-[0.6rem] text-fg-3">
                          {whereTop()}
                        </span>
                        <span
                          data-testid="work-stage-chip"
                          class="inline-flex shrink-0 items-center gap-1 rounded-full border border-edge px-1.5 text-[0.6rem] text-fg-2"
                        >
                          <i
                            aria-hidden="true"
                            class={`inline-block h-1.5 w-1.5 rounded-full ${chip().ink.fill}`}
                          />
                          {chip().name}
                        </span>
                        <NeedsYouCapsule
                          testid="work-card-wait"
                          title="How long this work has waited on you"
                        >
                          {recencyText(
                            "wait-chip",
                            Date.parse(at().since),
                            now(),
                          )}
                        </NeedsYouCapsule>
                      </div>
                      <Show when={at().clock === "green"}>
                        <div class="mt-1.5 flex min-w-0 items-center">
                          <WorkStanding
                            work={record()}
                            line={at()}
                            testId="work-standing"
                          />
                        </div>
                      </Show>
                      <WorkCardActions id={props.id} work={record()} />
                    </div>
                  </div>
                  {asks()}
                  <div class="px-2.5 pb-2">
                    {foot(
                      <span class="ms-auto shrink-0 font-mono text-[0.6rem] tabular-nums text-fg-3">
                        running{" "}
                        {dualPhrase(
                          lifetime(record(), new Date(now()).toISOString()),
                        )}
                      </span>,
                    )}
                  </div>
                </>
              </Show>
            }
          >
            {/* THE PICKED WORK: head, map, and the ways on — its three views,
                then its questions and its body. */}
            <>
              <div class="relative px-2.5 py-2">
                {head()}
                <div class="pointer-events-none relative">
                  <div class="flex min-w-0 items-baseline gap-2">
                    {title()}
                    {age()}
                  </div>
                  {subtitle()}
                  <div class="pointer-events-auto">{standing()}</div>
                </div>
              </div>
              <div class="px-2.5 pb-2">
                {map()}
                <WorkCardActions id={props.id} work={record()} />
                <Show when={live() !== undefined}>{views()}</Show>
              </div>
              {asks()}
              <Show when={isOpen()}>
                <Switch>
                  <Match when={shownView() === "terminals"}>
                    <div class="border-t border-edge px-2.5 py-2">
                      <WorkLive members={members()} />
                    </div>
                  </Match>
                  <Match when={shownView() === "code"}>
                    <div class="border-t border-edge px-2.5 py-2">
                      <WorkCode
                        id={props.id}
                        work={props.work}
                        members={members()}
                      />
                    </div>
                  </Match>
                  <Match when={shownView() === "details"}>
                    {/* THE DETAILS: its terminals, one row each — each unfolding
                      into what is about that terminal — then what is about its
                      worktree, once, then the record behind the face. */}
                    <div class="border-t border-edge px-2.5 py-2">
                      <Show when={live() !== undefined}>
                        <div class="mb-2">
                          <WorkTerminals
                            work={record()}
                            members={members()}
                            now={now()}
                            unfolds
                          />
                        </div>
                      </Show>
                      <WorkWorktree work={props.work} pr={pr()} />
                      <WorkDetails
                        id={props.id}
                        work={record()}
                        source={source()}
                        checks={checks()}
                        shown={view()}
                        onWhole={() => setWhole((was) => !was)}
                        stages={read()}
                        trail={{
                          shown: shownVisit,
                          show: (visit) => {
                            setPressed({ kind: "visit", visit });
                            setWhole(false);
                          },
                        }}
                        now={now()}
                      />
                    </div>
                  </Match>
                </Switch>
              </Show>
            </>
          </Show>
        }
      >
        {/* THE LINE: a finished work in its group's list — what it was and
            where, how it ended, how long it ran, and when it ended, on one
            line. Pressing it picks it, and its details offer Reopen. */}
        <div class="relative px-3 py-1.5">
          {head()}
          <div class="pointer-events-none relative flex min-w-0 items-baseline gap-4 text-[0.74rem]">
            <span class="min-w-0 flex-1 truncate">
              <span class="text-fg">{props.work.title}</span>
              <Show when={repo()}>
                {(name) => (
                  <span class="font-mono text-[0.62rem] text-fg-3">
                    {" · "}
                    {name()}
                  </span>
                )}
              </Show>
            </span>
            <Show when={endedHow()}>
              {(how) => (
                <span
                  data-testid="work-line-outcome"
                  class={[
                    "w-32 shrink-0 truncate font-mono text-[0.64rem] max-sm:w-24",
                    props.work.state.kind === "ended" &&
                    props.work.state.outcome.kind === "merged"
                      ? "text-accent"
                      : "text-fg-2",
                  ]}
                >
                  {how()}
                </span>
              )}
            </Show>
            <span class="w-14 shrink-0 text-end font-mono text-[0.62rem] tabular-nums text-fg-3 max-sm:hidden">
              {dualPhrase(lifetime(record(), new Date(now()).toISOString()))}
            </span>
            <span class="w-14 shrink-0 text-end font-mono text-[0.62rem] tabular-nums text-fg-3">
              {endedAgo()}
            </span>
          </div>
          {/* ONE LINE WHEN THE FOLDER WAS KEPT AND WHY. */}
          <Show when={worktreeKeptLine(props.work)}>
            {(said) => (
              <p
                data-testid="work-line-worktree"
                class="pointer-events-none m-0 mt-0.5 truncate font-mono text-[0.6rem] text-fg-3"
              >
                {said()}
              </p>
            )}
          </Show>
        </div>
      </Show>
    </article>
  );
};

export default WorkCard;

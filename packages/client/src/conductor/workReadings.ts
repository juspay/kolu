/** WHAT THE WORK COLUMN SAYS — every reading the browser adds on top of
 *  `kolu-work`'s folds, as plain functions over the record.
 *
 *  `kolu-work` answers what a work IS (who it waits on, the bar, the
 *  durations, which keys the setup has); this module answers what a READER is
 *  shown: the words beside each timeline dot, the ink each waiter wears, the
 *  sentence under a card's title, the labels the setup is drawn under and how
 *  long a drawn line may be. None of it is stored and none of it is reactive —
 *  the card calls these with the work it already has, so a tick of a clock
 *  re-renders words and never re-reads the wire.
 *
 *  THE ENGLISH AND THE TYPOGRAPHY ARE THE BROWSER'S. A package the server,
 *  the MCP face and the state ladder all read owns no face's words: the MCP
 *  `works` resource renders the same tokens for an agent, and a card restyle
 *  ("the limit is 60 at this breakpoint") must not be an edit to the package
 *  that holds the store's rung type. So `SETUP_LABEL`, the drawing order, the
 *  line limits, `oneLine` and `decisionLabel` live here, beside the five word
 *  tables that were already here.
 *
 *  It stays free of Solid and of the fleet index on purpose: the one live
 *  fact the column mixes in — a PR's check runs, read off the member
 *  terminal's record — arrives as an argument ({@link ChecksTally}), so every
 *  sentence here is testable without a browser. */

import { dualPhrase } from "@kolu/terminal-vocab/duration";
import { Option } from "effect";
import type { ConductorReadingLevel } from "kolu-common/conductor";
import type { MemoryNeed } from "kolu-common/conductorMemory";
import { decodeHostKey, isEncodedHostKey } from "kolu-common/hostKey";
import { fleetTerminalRef } from "kolu-mcp/fleetRef";
import {
  type AnswerFrom,
  type Count,
  type Decision,
  type Driver,
  type EventAbout,
  type EventBy,
  hostOf,
  isAbout,
  isCheckEvent,
  isOnGreen,
  isOwnDecision,
  isSettled,
  type MadeForYou,
  type Membership,
  type NeedsYou,
  type OnGreen,
  type Outcome,
  isOpenDraft,
  policyOf,
  prOf,
  saidWords,
  roleRank,
  roleSetupOf,
  setupKeyOf,
  type SetupKey,
  setupOf,
  standing,
  type Filed,
  type Stage,
  type StageName,
  type Stages,
  type StandingWhy,
  type StageState,
  type Visit,
  stages,
  timeSpent,
  type Waiter,
  WAITER_OF,
  visitedTimes,
  wantedWords,
  type Work,
  type WorkEvent,
  type WorkId,
  type WorkMember,
  type WorktreeKeptWhy,
  type WorkMode,
  WORK_ROLES,
  type WorkRole,
  waterfallFileName,
  workIdOf,
  worktreeKeptWords,
  worktreeSaid,
} from "kolu-work";
import { type NonEmpty, nonEmpty } from "nonempty";
import { hostLabel } from "../host/hostChipTone";
import { type ChecksTally, mergeWords } from "./prReadings";
import { sameEach } from "../sameItems";
import { sameMembers } from "@kolu/surface/solid";

/** THE THREE INKS, by who is being waited on — violet for you, amber for CI,
 *  teal for the agents. One table, read by the standing line, the work
 *  chip's dot, the timeline's dots and the legend, so a wait and the
 *  sentence about it are never two different colours. */
export const WAITER_INK: Record<
  Waiter,
  { readonly text: string; readonly fill: string }
> = {
  agent: { text: "text-accent", fill: "bg-accent" },
  you: { text: "text-alert", fill: "bg-alert" },
  ci: { text: "text-attention", fill: "bg-attention" },
};

/** A WORK'S DOT, by who it waits on — the waiter's fill, pulsing when it is
 *  you, and the finished colour once it is over. */
export const WORK_DOT: Record<Waiter | "done", string> = {
  agent: WAITER_INK.agent.fill,
  you: `${WAITER_INK.you.fill} motion-safe:animate-pulse`,
  ci: WAITER_INK.ci.fill,
  done: "bg-ok",
};

/** What each place is called on the map and the trail — the six stages, the
 *  setup no cell holds, and the two doubts between a pair of stages. */
export const STAGE_LABEL: Record<Filed, string> = {
  setup: "Setup",
  "plan-or-approve": "Plan or Approve",
  "build-or-review": "Build or Review",
  plan: "Plan",
  approve: "Approve",
  build: "Build",
  review: "Review",
  checks: "Checks",
  merge: "Merge",
};

/** THE HATCH — the one ink of a doubt, on the trail, on a map box that may
 *  have been it, and on the doubt's own mark: kolu did not record which of
 *  two stages that time was. */
export const HATCH = {
  fill: "bg-[repeating-linear-gradient(135deg,color-mix(in_oklch,var(--color-fg-3)_45%,transparent)_0_2px,transparent_2px_5px)]",
  edge: "border-dashed border-fg-3",
  tint: "bg-fg-3/20",
  text: "text-fg-2",
} as const;

/** THE COLOUR THAT NAMES A STAGE — the same on the map and on the trail, so a
 *  run of Review and Build visits reads as one at a glance. A stage's hue
 *  (`--color-stage-*`, `@kolu/theme`) says WHICH stage, never whose time it
 *  was: that stays in a stage's title and spoken label. The setup is a quiet
 *  grey, and a doubt is the {@link HATCH}, so it is drawn apart from every
 *  stage. `fill` paints a trail segment (and the hatch a map box), `edge` a
 *  map box's border, and `tint` a map box or doubt mark whose events the
 *  timeline shows. */
export const STAGE_INK: Record<
  Filed,
  {
    readonly fill: string;
    readonly edge: string;
    readonly tint: string;
    /** The stage's hue as WORDS — the status line's own word while the
     *  agents have the work (`Planning`, `In review`). A stage's name, never
     *  whose time it was. */
    readonly text: string;
  }
> = {
  setup: {
    fill: "bg-fg-3/40",
    edge: "border-fg-3",
    tint: "bg-fg-3/20",
    text: "text-fg-2",
  },
  "plan-or-approve": HATCH,
  "build-or-review": HATCH,
  plan: {
    fill: "bg-stage-plan",
    edge: "border-stage-plan",
    tint: "bg-stage-plan/20",
    text: "text-stage-plan",
  },
  approve: {
    fill: "bg-stage-approve",
    edge: "border-stage-approve",
    tint: "bg-stage-approve/20",
    text: "text-stage-approve",
  },
  build: {
    fill: "bg-stage-build",
    edge: "border-stage-build",
    tint: "bg-stage-build/20",
    text: "text-stage-build",
  },
  review: {
    fill: "bg-stage-review",
    edge: "border-stage-review",
    tint: "bg-stage-review/20",
    text: "text-stage-review",
  },
  checks: {
    fill: "bg-stage-checks",
    edge: "border-stage-checks",
    tint: "bg-stage-checks/20",
    text: "text-stage-checks",
  },
  merge: {
    fill: "bg-stage-merge",
    edge: "border-stage-merge",
    tint: "bg-stage-merge/20",
    text: "text-stage-merge",
  },
};

/** THE RING ON WHERE A WORK IS NOW — its stage on the map, its visit on the
 *  trail. */
export const NOW_RING = "ring-2 ring-fg ring-offset-1 ring-offset-surface-0";

/** THE STAGES of a work, under its own policy. */
export function stagesOf(work: Work, now: string): Stages {
  return stages(work, policyOf(work), now);
}

/** THE STAGES READ AT REST — folded to the work's LAST EVENT, never to the
 *  ticking clock. Where a work is and how many visits it has made do not
 *  depend on the second they are read, so a face that only asks "which column
 *  is this work in" recomputes when the record moves, not once a second per
 *  work. Every walk is {@link stages}' own; only the instant handed in is
 *  different. */
export function restingStages(work: Work): Stages {
  const last = work.events.at(-1);
  return stagesOf(work, last === undefined ? work.startedAt : last.at);
}

/** THE FOUR PLACES OF THE BOARD, in the order a work meets them. A fixed
 *  reading of its own: the board draws four columns and the sidebar four
 *  groups, and both take their names and hues from here. */
export type ColumnKey = "plan" | "build" | "review" | "checks";

export interface BoardColumn {
  readonly key: ColumnKey;
  readonly name: string;
  /** The stage whose hue names the column — its edge and its heading's dot. */
  readonly stage: StageName;
}

export const BOARD_COLUMNS = [
  { key: "plan", name: "Plan", stage: "plan" },
  { key: "build", name: "Build", stage: "build" },
  { key: "review", name: "Review", stage: "review" },
  { key: "checks", name: "Checks & merge", stage: "checks" },
] as const satisfies ReadonlyArray<BoardColumn>;

/** WHICH COLUMN A WORK IS IN — a total function of where its stages say it
 *  is. Undefined for a work whose mode has no stages (a watch), which the
 *  board keeps under Watching instead. A work that needs you is not in a
 *  column either; the caller puts it in the Needs you block before asking. */
export function columnOf(stages: Stages): ColumnKey | undefined {
  switch (stages.kind) {
    // A mode nobody has answered is still being set up: it is before Plan.
    case "unset":
      return "plan";
    case "none":
      return undefined;
    case "staged":
      switch (stages.where.place) {
        case "plan":
        case "approve":
        case "plan-or-approve":
          return "plan";
        case "build":
        case "build-or-review":
        case "setup":
          return "build";
        case "review":
          return "review";
        case "checks":
        case "merge":
          return "checks";
        default:
          return stages.where.place satisfies never;
      }
  }
}

/** TWO READINGS OF THE STAGES THAT SAY THE SAME THING — field by field, as
 *  the map, the trail and the timeline read them. The fold walks the whole
 *  timeline again on every move of the record and on every tick of the clock,
 *  and mints every cell, every filing and every visit fresh, so nothing
 *  smaller than this can close the gate on it. */
export const sameStages = (a: Stages, b: Stages): boolean => {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind !== "staged" || b.kind !== "staged") return true;
  return (
    a.where.kind === b.where.kind &&
    a.where.place === b.where.place &&
    sameMembers(a.events, b.events) &&
    sameStageRows(a.stages, b.stages) &&
    sameTrail(a.trail, b.trail)
  );
};

const sameStageState = (a: StageState, b: StageState): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === "done" && b.kind === "done")
    return a.ms === b.ms && a.who === b.who;
  if (a.kind === "now" && b.kind === "now")
    return a.ms === b.ms && a.here === b.here && a.who === b.who;
  return true;
};

const sameVisit = (a: Visit, b: Visit): boolean =>
  a.stage === b.stage &&
  a.from === b.from &&
  Option.getOrUndefined(a.until) === Option.getOrUndefined(b.until) &&
  a.time.agent === b.time.agent &&
  a.time.you === b.time.you &&
  a.time.ci === b.time.ci &&
  a.events.from === b.events.from &&
  a.events.until === b.events.until;

/** The two row lists {@link sameStages} walks, each by what its row SAYS: the
 *  fold mints every stage and every visit fresh on each run. */
const sameStageRows = sameEach<Stage>(
  (one, other) =>
    one.name === other.name && sameStageState(one.state, other.state),
);
const sameTrail = sameEach<Visit>(sameVisit);

/** The same three, plus kolu's own — the ink of a timeline dot, by who the
 *  event is BY. kolu's own events (membership, the end, files kept) are the
 *  quiet ink: they are bookkeeping, not somebody working. */
export const EVENT_INK: Record<EventBy, string> = {
  you: "bg-alert",
  agent: "bg-accent",
  ci: "bg-attention",
  kolu: "bg-fg-3",
};

/** How a role reads in a sentence. `other` is a terminal the human pointed
 *  the Conductor at, which has no part in a waterfall — so it is named by
 *  what it is rather than given a job title it does not hold. */
export const ROLE_WORD: Record<WorkRole, string> = {
  planner: "Planner",
  implementor: "Implementor",
  other: "Terminal",
};

/** What "on green" says to a person — the one decision the card shows
 *  plainly, because it is the one kolu and the script both read at the end. */
export const ON_GREEN_WORD: Record<OnGreen, string> = {
  merge: "merge it",
  "hand-over": "hand over",
};

/** WHAT PICKING A MODE DOES, in a line — drawn under the word in the setup
 *  form. The words are kolu's own vocabulary, so the lines are kolu's too:
 *  nobody asks the Conductor for them and nothing stores them with a work.
 *  Total by type, as `MODE_RUNS` is: a mode added to the vocabulary without a
 *  line does not compile. Each line says which roles that mode's `MODE_RUNS`
 *  row runs. None says that nothing is typed into a terminal: a watch's
 *  `driven` is false, which means no lock and nothing the waterfall drives,
 *  and the Conductor can still speak to the agent in a watched terminal. */
export const MODE_MEANING: Record<WorkMode, string> = {
  full: "A planner writes a plan for you to approve, an implementor builds it, and the planner reviews it.",
  trivial:
    "One implementor builds straight from your request. No plan and no review.",
  watch:
    "No planner and no implementor. kolu watches the work's terminals and tells the Conductor when one stops or asks.",
};

/** WHAT EACH "ON GREEN" CHOICE DOES, in a line — drawn under the word in the
 *  setup form, and total by type for the same reason. */
export const ON_GREEN_MEANING: Record<OnGreen, string> = {
  merge:
    "The Conductor merges the pull request once its checks pass and GitHub allows it.",
  "hand-over":
    "The Conductor leaves the passing pull request for you to merge.",
};

/** WHAT EACH SETUP ANSWER IS CALLED on a card. The host is not among them:
 *  a work IS its host, repo and branch, which the subtitle says, so there is
 *  nothing there to decide. */
export const SETUP_LABEL: Record<SetupKey, string> = {
  mode: "Mode",
  "planner.harness": "Planner",
  "planner.model": "Planner",
  "implementor.harness": "Implementor",
  "implementor.model": "Implementor",
  "on-green": "On green",
};

/** THE SETUP, GROUPED INTO ROWS, in the order the card draws them — one row
 *  per label, so a role's harness and its model are one line and never two.
 *  The grouping is a fact about the KEYS (`setupKeyOf`), which kolu-work
 *  owns; the order and the labels are this card's. */
export const SETUP_ROWS: ReadonlyArray<ReadonlyArray<SetupKey>> = [
  ["mode"],
  ...WORK_ROLES.map((role) =>
    (["harness", "model"] as const).flatMap((what) =>
      Option.match(setupKeyOf(role, what), {
        onNone: (): ReadonlyArray<SetupKey> => [],
        onSome: (key): ReadonlyArray<SetupKey> => [key],
      }),
    ),
  ).filter((keys) => keys.length > 0),
  ["on-green"],
];

/** HOW LONG A DRAWN LINE MAY BE. The card's rows are one line each: a
 *  decision, a timeline event. Past this the line is cut and the rest sits
 *  behind a press — never wrapped into a paragraph, which is how the same
 *  seven facts came to fill a screen three times over. */
export const LINE_LIMIT = 72;

/** ... and how long a LABEL may be: a few words, not a sentence. */
export const LABEL_LIMIT = 34;

/** One line of text, and whether anything was left behind it. */
export interface OneLine {
  readonly line: string;
  /** `true` when the line is not the whole of what was given — it was cut, or
   *  it had line breaks the one line flattened. What a press reveals. */
  readonly rest: boolean;
}

/** THE ONE-LINE RULE, in one place. Whitespace (line breaks included) becomes
 *  single spaces, and anything past `limit` is cut at the last word boundary
 *  with an ellipsis. */
export function oneLine(text: string, limit: number = LINE_LIMIT): OneLine {
  const whole = text.trim();
  const flat = whole.replace(/\s+/g, " ");
  if (flat.length <= limit) return { line: flat, rest: flat !== whole };
  const cut = flat.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  const kept = space > limit / 2 ? cut.slice(0, space) : cut;
  return { line: `${kept.replace(/[\s,.;:—-]+$/, "")}…`, rest: true };
}

/** WHAT A DECISION IS CALLED on a card: the setup key's own name, else the
 *  header the asker gave it, else the first few words of the question. The
 *  question itself is never the label — a Conductor that reasons inside its
 *  question ("Full or trivial? I'd pick full: …") would otherwise have its
 *  prose drawn as a heading.
 *
 *  A question about the work whose header is `none` stands in a few words of
 *  its own question: that stand-in is this FACE's reading, which is why the
 *  record has an arm saying there is no header rather than an empty one. */
export function decisionLabel(decision: Decision): string {
  switch (decision.topic) {
    case "setup":
      return SETUP_LABEL[decision.key];
    case "work":
      return oneLine(
        decision.header.kind === "header"
          ? decision.header.text
          : decision.question,
        LABEL_LIMIT,
      ).line;
    default:
      return decision satisfies never;
  }
}

/** ONE MEMBER of a piece of work: the terminal's ref, and what the one
 *  members map says about it. */
export interface WorkMemberRow {
  readonly terminal: string;
  readonly member: WorkMember;
}

/** THE MEMBERS OF ONE WORK, in the order a waterfall runs them — read out of
 *  the ONE members map, which is keyed by terminal, so a terminal appears
 *  under exactly one work and "who is in this work" has a single answer.
 *
 *  A work that has ENDED has no members at all: ending removes them in the
 *  same step, so this answers the empty list for one by construction. */
export function membersIn(
  members: ReadonlyMap<string, WorkMember>,
  work: WorkId,
): ReadonlyArray<WorkMemberRow> {
  return membersByWork(members).get(work) ?? [];
}

/** EVERY WORK'S MEMBERS, in one pass over the map — each work's in the order
 *  {@link membersIn} gives. For a reader that wants many works at once. */
export function membersByWork(
  members: ReadonlyMap<string, WorkMember>,
): ReadonlyMap<string, ReadonlyArray<WorkMemberRow>> {
  const by = new Map<string, WorkMemberRow[]>();
  for (const [terminal, member] of members) {
    const rows = by.get(member.work);
    if (rows === undefined) by.set(member.work, [{ terminal, member }]);
    else rows.push({ terminal, member });
  }
  for (const rows of by.values())
    rows.sort((a, b) => roleRank(a.member.role) - roleRank(b.member.role));
  return by;
}

/** THE TWO DRIVERS THAT ARE A LOCK. `nobody` — a watch, a mode nobody has
 *  answered yet — is not one: there is no banner to draw for it, so the
 *  faces below cannot be asked for one. */
export type Lock = Exclude<Driver, "nobody">;

/** THE LOCK'S BANNER — who drives this terminal, the part it plays and the
 *  work it plays it in, in the tile's title area and above the phone's key
 *  bar. The same sentence in both places, from the same membership reading,
 *  so a person who takes a terminal over on the phone and reads it on the
 *  desktop is told one thing.
 *
 *  The driver is handed in NARROWED ({@link Lock}): the caller has already
 *  decided there is a lock to draw, so this has no "nothing to say" answer
 *  to invent. */
export function lockWords(at: Membership, driver: Lock): string {
  const who = driver === "you" ? "Taken over" : "Driven by the Conductor";
  return `${who} · ${ROLE_WORD[at.role]} · ${at.title}`;
}

/** THE CARD'S FACE — what a terminal says when a person types at a keyboard
 *  it does not own. One line: who is driving, and the part this terminal
 *  plays, which is the whole of what a reader needs before pressing Take
 *  over. Never a silent swallow — a terminal that ignores typing without
 *  saying why reads as broken — and never the work's title either, which is
 *  a sentence the card's own terminal already sits inside.
 *
 *  A driver of `nobody` raises no card (nothing is gated), so this is only
 *  ever asked about a terminal the Conductor drives. */
export function lockCardWords(at: Membership): string {
  return `The Conductor is driving this terminal · ${ROLE_WORD[at.role]}`;
}

/** MAY A PERSON TYPE into this terminal? The lock's whole rule, in one
 *  place: the Conductor DRIVING a terminal is the only thing that blocks a
 *  person's input. A terminal they have taken over is theirs, a terminal
 *  whose work drives nothing (`nobody`: a watch, a mode nobody has answered
 *  yet) never left their hands, and a terminal the membership index does not
 *  name at all — the ordinary case, and the `none` here — was never the
 *  Conductor's.
 *
 *  Here rather than beside the guard that calls it (`personInput.ts`, which
 *  reaches the wire for the active host) so the rule is statable — and
 *  tested — without a browser. */
export function inputAllowed(at: Option.Option<Membership>): boolean {
  return !Option.exists(at, (one) => one.driver === "conductor");
}

/** IS THE CONDUCTOR DRIVING THIS TERMINAL — the same rule as
 *  {@link inputAllowed}, asked of the membership index by fleet ref. The
 *  Conductor answers its own agents (it is woken about them), so a terminal
 *  it drives makes no sound and no popup, and gets no unread mark and no
 *  place in its host tab's unread count. Blocked on a prompt, it still
 *  counts as needs-you. One the human has taken over, a member of a watch
 *  and a terminal in no work reach the person as any terminal does. */
export function drivenByConductor(
  membership: ReadonlyMap<string, Membership>,
  encHost: string,
  id: string,
): boolean {
  return !inputAllowed(
    Option.fromUndefinedOr(membership.get(fleetTerminalRef(encHost, id))),
  );
}

/** EVERY TERMINAL THE CONDUCTOR DRIVES, by fleet ref — {@link
 *  drivenByConductor}'s rule over the whole index, for a reader that must act
 *  as a terminal comes under the Conductor (attention lifts its unread mark
 *  then). Strings, so a list over it keeps each terminal's entry while others
 *  come and go. */
export function drivenRefs(
  membership: ReadonlyMap<string, Membership>,
): string[] {
  const refs: string[] = [];
  for (const [ref, at] of membership)
    if (!inputAllowed(Option.some(at))) refs.push(ref);
  return refs;
}

/** The repository as a person names it: the last segment of its path. */
export function repoName(repo: string): string {
  const trimmed = repo.replace(/\/+$/, "");
  return trimmed === "" ? "" : trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** THE HOST a work runs on, as a person says it — read off the work's KEY,
 *  which is where the machine lives: it identifies the work, so it was never
 *  a question that could go unanswered. None for a key with no host. */
export function workHost(work: Work): Option.Option<string> {
  const given = hostOf(work);
  if (given === "") return Option.none();
  return Option.some(
    isEncodedHostKey(given) ? hostLabel(decodeHostKey(given)) : given,
  );
}

/** WHERE A WORK IS, as its key says it: a branch work's repository (named by
 *  its last segment) and branch — the two words the card paints in the
 *  Dock's identity colours — or a watch, which has neither. */
export type WorkWhere =
  | { readonly kind: "branch"; readonly repo: string; readonly branch: string }
  | { readonly kind: "watch" };

export function workWhere(work: Work): WorkWhere {
  return work.key.kind === "branch"
    ? { kind: "branch", repo: repoName(work.key.repo), branch: work.key.branch }
    : { kind: "watch" };
}

/** The line under a card's title, in its two halves: WHERE the work is
 *  ({@link workWhere}) and the REST — the host as a person names it, the
 *  mode, and the PR once there is one (`draft PR #7` while it is an open
 *  draft). Each word is dropped when it is not known yet rather than drawn
 *  as a blank or a dash. */
export interface WorkSubtitleParts {
  readonly where: WorkWhere;
  readonly rest: ReadonlyArray<string>;
}

export function workSubtitleParts(
  work: Work,
  hostName: Option.Option<string>,
): WorkSubtitleParts {
  const setup = setupOf(work);
  const where = workWhere(work);
  return {
    where,
    rest: [
      ...Option.toArray(hostName),
      // A watch's mode is its key: the lead already says "watching".
      ...(where.kind === "watch" ? [] : Option.toArray(setup.mode)),
      ...Option.toArray(
        Option.map(
          prOf(work),
          (pr) => `${isOpenDraft(pr) ? "draft " : ""}PR #${pr.number}`,
        ),
      ),
    ].filter((part) => part !== ""),
  };
}

/** The same line as words: `repo · branch` for a branch work and
 *  "watching" for a watch, then the rest. */
export function workSubtitle(
  work: Work,
  hostName: Option.Option<string>,
): ReadonlyArray<string> {
  const { where, rest } = workSubtitleParts(work, hostName);
  const lead =
    where.kind === "branch" ? [where.repo, where.branch] : ["watching"];
  return [...lead.filter((part) => part !== ""), ...rest];
}

/** THE WORK'S PULL REQUEST, IN A CARD'S FOOT: `#77`, or `#77 draft` while it
 *  is an open draft. The text a card hands {@link PrText}, which makes the
 *  number a link to the address the work's own timeline recorded. */
export const cardPrWords = (work: Work): Option.Option<string> =>
  Option.map(prOf(work), (pr) =>
    isOpenDraft(pr) ? `#${pr.number} draft` : `#${pr.number}`,
  );

/** THE CONDUCTOR'S LATEST NOTE on a work — the last `note` event's words and
 *  when it was said. A card's tooltip says it, because a note is what the
 *  Conductor wants a person to know and the card has no room for it. */
export interface LatestNote {
  readonly text: string;
  readonly at: string;
}

export const latestNote = (work: Work): Option.Option<LatestNote> => {
  for (let index = work.events.length - 1; index >= 0; index -= 1) {
    const event = work.events[index];
    if (event?.kind === "note")
      return Option.some({ text: event.text, at: event.at });
  }
  return Option.none();
};

/** HOW A WORK ENDED, in the words the card says it in. There are three ways
 *  and no more — the forge merged it, the forge closed it, or somebody
 *  stopped it — so this is total over the outcome sum and cannot be asked
 *  about a work still in flight. There is no "abandoned": nothing kolu merely
 *  fails to SEE ends a piece of work. */
export function outcomeWords(outcome: Outcome): string {
  switch (outcome.kind) {
    case "merged":
      return `Merged #${outcome.pr}`;
    case "closed":
      return `Closed #${outcome.pr}`;
    case "stopped":
      switch (outcome.by) {
        case "you":
          return "Stopped by you";
        case "conductor":
          return "Stopped by the Conductor";
        case "kolu":
          return "Stopped by kolu: its branch runs as another work";
        default:
          return outcome.by satisfies never;
      }
  }
}

/** WHY A WORK IS STILL UNDER ITS OLD KEY — the card's line. A work whose
 *  root's key already belonged to another work when git first answered for
 *  it keeps its old key, `held`; the line names the work holding the branch
 *  now — by its title, or "another work" once that one has dropped off the
 *  finished list. A key that is not held reads none.
 *
 *  The holder is asked for BY ITS ID rather than looked up in a map of every
 *  work, so the card's line depends on the one work it names and not on the
 *  whole mirror. */
export const heldWords = (
  work: Work,
  holderOf: (id: WorkId) => Work | undefined,
): Option.Option<string> => {
  const key = work.key;
  if (key.kind !== "branch" || key.repoBy.kind !== "held") return Option.none();
  const root = key.repoBy.root;
  const holder = holderOf(workIdOf({ ...key, repo: root }));
  const who = holder === undefined ? "another work" : `«${holder.title}»`;
  return Option.some(
    `Kept under its old key: ${who} holds ${key.branch} in ${repoName(root)}`,
  );
};

/** WHAT ONE MEMBER TERMINAL IS DOING RIGHT NOW, as only a browser can read it
 *  — kolu's watch of it (`useSeen`, `watchLevelOf`) and what the agent in it
 *  says of itself. A face that holds no members (a chip's own name line, the
 *  palette's rows) has none of this, and says the stage's words instead
 *  ({@link standingFace}). */
export interface MemberLive {
  /** The level kolu's watch has the terminal at, or null where the watch has
   *  none for it — which is also "kolu does not know yet" (still being
   *  found, its machine not connected). */
  readonly level: ConductorReadingLevel | null;
  /** What the agent in it says it is doing, when it says anything. */
  readonly doing: string | null;
  /** How far through its own tasks it is, when it reports a list. */
  readonly tasks: {
    readonly done: number;
    readonly total: number;
  } | null;
}

/** THE LIVE HALF OF A WORK'S STATUS LINE — its stage folds, read at
 *  {@link restingStages} and only when the word needs them, and one reading
 *  per member the face holds. A face with no members passes `null` for them
 *  and says the stage's words. */
export interface WorkLive {
  /** The work's stages, folded once per face and shared by its column, its
   *  chip and its status line. */
  readonly stages: () => Stages;
  readonly members: ReadonlyArray<MemberLive> | null;
}

/** WHERE IT STANDS, in the words every face draws: the word that differs
 *  (`Planning`, `Building · 7/12`, `In review · round 2`, `Checks running ·
 *  14/23`, `Nobody working · in Build`), the detail after it, and the ink the
 *  word wears.
 *
 *  `standing()` answers a TOKEN — who is waited on and why — and every word
 *  below is this module's, except what a wait on the human ASKS FOR: that is
 *  `kolu-work`'s `wantedWords`, the words the palette and the notification say
 *  too. */
export interface StandingLine {
  readonly who: Waiter | "done";
  /** WHY IT WAITS — the standing's own token. A face that must know it waits
   *  on the human for a merge reads that, never how the clock is worded. */
  readonly reason: StandingWhy;
  /** THE WORD for where it stands. A face under a heading that already says
   *  "Needs you" says this alone; every other face leads with `Needs you`
   *  first ({@link leadUnderHeading}). */
  readonly lead: string;
  /** The detail after the word — none when the word has none to give (the
   *  agents are simply at work), which a face draws as nothing at all rather
   *  than as an empty clause. */
  readonly what: Option.Option<string>;
  /** The task fraction the word names, when it names one (`Building · 7/12`),
   *  so a card can draw the bar beside the same number. */
  readonly tasks: Option.Option<{
    readonly done: number;
    readonly total: number;
  }>;
  /** The class the word wears: the stage's own hue while the agents have it,
   *  violet when it is yours, amber while checks run, red when they fail, and
   *  muted when nobody is working. */
  readonly ink: string;
  /** NOBODY IS WORKING ON IT — the one standing whose face is drawn apart (a
   *  dashed edge, a quieter title), so a card reads it by what it is rather
   *  than by parsing the word. */
  readonly quiet: boolean;
  readonly since: string;
  /** HOW THE CLOCK AFTER IT READS — a plain duration, `asked … ago` for a
   *  question, `green for …` for a merge, `… ago` for a work that is over. */
  readonly clock: "for" | "asked" | "green" | "ended";
}

/** THE LEAD a face with no "Needs you" heading over it says: the wait is
 *  named before what it wants. The hover card, the palette's rows and the
 *  picked work say it; the sidebar's pinned group and the board have headings
 *  of their own, and say the word alone. */
export const NEEDS_YOU = "Needs you";

export const leadUnderHeading = (line: StandingLine): string =>
  line.who === "you" ? NEEDS_YOU : line.lead;

const sameTasks = (
  a: StandingLine["tasks"],
  b: StandingLine["tasks"],
): boolean => {
  const left = Option.getOrUndefined(a);
  const right = Option.getOrUndefined(b);
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.done === right.done &&
      left.total === right.total)
  );
};

/** TWO STANDING LINES THAT SAY THE SAME THING. The fold builds a fresh line
 *  (and a fresh `Option` inside it) on every move of the record, so the only
 *  comparison that can close a gate on it is this one, field by field. */
export const sameStandingLine = (
  a: StandingLine | undefined,
  b: StandingLine | undefined,
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.who === b.who &&
    a.reason === b.reason &&
    a.lead === b.lead &&
    a.since === b.since &&
    a.clock === b.clock &&
    a.ink === b.ink &&
    sameTasks(a.tasks, b.tasks) &&
    Option.getOrUndefined(a.what) === Option.getOrUndefined(b.what));

/** WHO A WORK WAITS ON, off its own record alone — the standing line's dot,
 *  for a face that draws the dot and nothing else (a work's chip). The live
 *  checks change only the standing line's words, never who it waits on. */
export const waiterOf = (work: Work): Waiter | "done" =>
  WAITER_OF[standing(work, policyOf(work)).why];

/** WHETHER A MEMBER IS AT WORK — the three watch levels that mean an agent is
 *  doing something. A work with no member at one of them is one nobody is
 *  working on, at once: no timer, no threshold. */
const AT_WORK: ReadonlySet<ConductorReadingLevel> = new Set([
  "working",
  "starting",
  "resuming",
]);

/** HOW A TERMINAL CAME TO REST, for the clock: its turn ended (a stop, or
 *  an ask), or it was lost in the middle of one. */
type Resting = "turn" | "lost";

/** WHEN THE WORK LAST STOPPED, off the work's OWN TIMELINE — the last time
 *  any of its terminals went from working to not working, which is the one
 *  clock that outlives a kolu restart and a terminal being put to sleep.
 *  None when no agent has ever stopped on it.
 *
 *  A TERMINAL IS STOPPED UNTIL IT IS TOLD TO WORK AGAIN. A stop or an ask
 *  ends a turn; going to sleep, exiting, being cut off or leaving counts
 *  only while the terminal was still in one. A terminal that was already
 *  stopped and is then slept, cut off or lost is not a second stop. A return
 *  continues the turn only when what it lost was a turn in progress — a
 *  return after a turn ended is idle, and the stop still stands. Being told
 *  something by the Conductor starts a new turn. The clock is the newest
 *  counted moment across the work's terminals. */
const lastStoppedAt = (work: Work): Option.Option<string> => {
  const resting = new Map<string, Resting>();
  let last: string | undefined;
  const count = (at: string): void => {
    if (last === undefined || Date.parse(at) > Date.parse(last)) last = at;
  };
  for (const event of work.events) {
    const terminal =
      event.about.kind === "member" ? event.about.terminal : undefined;
    if (terminal === undefined) continue;
    switch (event.kind) {
      case "stopped":
      case "asking":
        resting.set(terminal, "turn");
        count(event.at);
        break;
      case "asleep":
      case "exited":
      case "cut-off":
      case "left":
        if (resting.has(terminal)) break;
        resting.set(terminal, "lost");
        count(event.at);
        break;
      case "resumed":
        // MID-TURN ONLY: a resume after a lost turn continues it; after a
        // turn ended it came back idle.
        if (resting.get(terminal) === "lost") resting.delete(terminal);
        break;
      case "joined":
      case "told":
        resting.delete(terminal);
        break;
      default:
        break;
    }
  }
  return Option.fromUndefinedOr(last);
};

/** THE MEMBER THE AGENTS' WORDS ARE ABOUT: the one at work, else the first
 *  that says anything of itself. */
const atWork = (members: ReadonlyArray<MemberLive>): MemberLive | undefined =>
  members.find((one) => one.level !== null && AT_WORK.has(one.level));

/** HOW A REVIEW COUNT READS after the word: `round 2`, `round 2+` when a
 *  doubt could hide another. */
const roundWords = (rounds: Count): string =>
  `round ${rounds.times}${rounds.kind === "at-least" ? "+" : ""}`;

/** HOW MANY CHECKS HAVE LANDED, of how many — the live tally, the one number
 *  only true for the instant it was read. */
const checksFraction = (
  checks: Option.Option<ChecksTally>,
): Option.Option<string> =>
  Option.map(checks, (one) => `${one.pass + one.fail}/${one.total}`);

/** HOW MANY CHECKS ARE RED — the live tally while it is there, else the last
 *  result the timeline kept. None when nothing is red. */
const failingChecks = (
  work: Work,
  checks: Option.Option<ChecksTally>,
): Option.Option<number> =>
  Option.isSome(checks)
    ? checks.value.fail > 0
      ? Option.some(checks.value.fail)
      : Option.none()
    : Option.flatMap(
        Option.filter(prOf(work), (pr) => pr.checks === "failed"),
        (pr) => Option.map(pr.lastCheck, (event) => event.failing.length),
      );

/** THE STATUS LINE — one reading, every face. `members` is the face's live
 *  half: the array it holds says whether anybody is working (an empty array
 *  means a work with no members, which is nobody), and `null` means the face
 *  holds no members at all and says the stage's words instead. */
const statusOf = (
  work: Work,
  checks: Option.Option<ChecksTally>,
  stagesOf: () => Stages,
  members: ReadonlyArray<MemberLive> | null,
): StandingLine => {
  const at = standing(work, policyOf(work));
  const line = (
    lead: string,
    what: Option.Option<string>,
    ink: string,
    clock: StandingLine["clock"],
    quiet = false,
    since: string = at.since,
    tasks: StandingLine["tasks"] = Option.none(),
  ): StandingLine => ({
    who: WAITER_OF[at.why],
    reason: at.why,
    lead,
    what,
    tasks,
    ink,
    quiet,
    since,
    clock,
  });
  switch (at.why) {
    // WHAT IS WANTED, not "Needs you": the heading says that, where there is
    // one, and where there is not the face names it ({@link leadUnderHeading}).
    case "question":
      return line(wantedWords(at), Option.none(), WAITER_INK.you.text, "asked");
    case "merge":
      return line(
        wantedWords(at),
        Option.some("green"),
        WAITER_INK.you.text,
        "green",
      );
    // The LIVE tally is the only honest detail while checks run: the timeline
    // says they are running, how many have landed is true only for the
    // instant it is read.
    case "ci":
      return line(
        "Checks running",
        checksFraction(checks),
        WAITER_INK.ci.text,
        "for",
      );
    case "watching": {
      const doing = members?.find((one) => one.doing !== null)?.doing;
      return line(
        "Watching",
        Option.fromUndefinedOr(doing ?? undefined),
        "text-fg-2",
        "for",
      );
    }
    case "working": {
      // NOBODY WORKING, AT ONCE — and only when kolu KNOWS: true the moment
      // no member's watch level is one of the three that mean an agent is
      // doing something, provided every member's state is known. A terminal
      // still being found, or on a machine that is not connected, is its own
      // case: while one is unknown the stage's words stand, as they do for a
      // face that holds no members at all. A work with no members is
      // included. Its clock is the last time an agent stopped, read off the
      // work's own timeline so it survives a restart; the time in this
      // standing is the fallback when no agent ever stopped.
      if (
        members !== null &&
        !members.some((one) => one.level !== null && AT_WORK.has(one.level)) &&
        !members.some((one) => one.level === null)
      ) {
        const stages = stagesOf();
        return line(
          "Nobody working",
          stages.kind === "staged"
            ? Option.some(`in ${STAGE_LABEL[stages.where.place]}`)
            : Option.none(),
          "text-fg-3",
          "for",
          true,
          Option.getOrElse(lastStoppedAt(work), () => at.since),
        );
      }
      const stages = stagesOf();
      const failing = failingChecks(work, checks);
      if (Option.isSome(failing))
        return line(
          "Fixing checks",
          Option.map(failing, (count) => `${count} failing`),
          "text-danger",
          "for",
        );
      const conflicts = Option.exists(
        prOf(work),
        (pr) => pr.merge.kind === "cannot" && pr.merge.why === "conflicts",
      );
      if (stages.kind === "unset")
        return line("Setting up", Option.none(), "text-fg-2", "for");
      if (stages.kind === "none")
        return line("Watching", Option.none(), "text-fg-2", "for");
      const place = stages.where.place;
      if (conflicts)
        return line(
          "Resolving conflicts",
          Option.none(),
          STAGE_INK[place].text,
          "for",
        );
      switch (place) {
        case "plan":
          return line("Planning", Option.none(), STAGE_INK.plan.text, "for");
        case "approve":
          return line(
            "Starting the build",
            Option.none(),
            STAGE_INK.approve.text,
            "for",
          );
        case "build": {
          const rounds = visitedTimes(stages.trail, "review");
          if (rounds.times > 0)
            return line(
              "Fixing review",
              Option.some(roundWords(rounds)),
              STAGE_INK.build.text,
              "for",
            );
          const working = members === null ? undefined : atWork(members);
          const tasks = working?.tasks ?? null;
          return line(
            "Building",
            Option.fromUndefinedOr(
              tasks === null ? undefined : `${tasks.done}/${tasks.total}`,
            ),
            STAGE_INK.build.text,
            "for",
            false,
            at.since,
            tasks === null
              ? Option.none()
              : Option.some({ done: tasks.done, total: tasks.total }),
          );
        }
        case "review":
          return line(
            "In review",
            Option.some(roundWords(visitedTimes(stages.trail, "review"))),
            STAGE_INK.review.text,
            "for",
          );
        case "checks":
          return line(
            "Checks running",
            checksFraction(checks),
            WAITER_INK.ci.text,
            "for",
          );
        case "merge":
          return line("Merging", Option.none(), STAGE_INK.merge.text, "for");
        case "setup":
          return line("Setting up", Option.none(), STAGE_INK.setup.text, "for");
        case "plan-or-approve":
          return line(
            "Planning or starting the build",
            Option.none(),
            STAGE_INK["plan-or-approve"].text,
            "for",
          );
        case "build-or-review":
          return line(
            "Building or in review",
            Option.none(),
            STAGE_INK["build-or-review"].text,
            "for",
          );
        default:
          return place satisfies never;
      }
    }
    // HOW it ended, which for a stopped work is the whole fact: a person
    // reading "Stopped" wants to know whether they did it.
    default:
      return line(
        outcomeWords(at.outcome),
        Option.none(),
        "text-fg-2",
        "ended",
      );
  }
};

/** WHERE A WORK STANDS, with its live members — the card's line, the
 *  sidebar's entry, the hover card and the picked work. */
export function standingLine(
  work: Work,
  checks: Option.Option<ChecksTally>,
  live: WorkLive,
): StandingLine {
  return statusOf(work, checks, live.stages, live.members);
}

/** THE SAME LINE for a face that holds no members (the palette's works, the
 *  chip's own name line): it says the stage's words, never "Nobody working",
 *  because it cannot know. */
export function standingFace(
  work: Work,
  checks: Option.Option<ChecksTally>,
): StandingLine {
  // Folded at most once, and only if the word asks where the work is.
  let stages: Stages | undefined;
  return statusOf(work, checks, () => (stages ??= restingStages(work)), null);
}

/** ALL THE TIME A WORK HAS WAITED ON YOU — the card's "you 12m". */
export function timeSpentOnYou(work: Work, now: string): number {
  return timeSpent(work, policyOf(work), now).you;
}

/** WHERE THE TIME WENT, for a finished card — the three figures in one line,
 *  with the buckets that got none left out. */
export function timeSpentWords(work: Work, now: string): string {
  const spent = timeSpent(work, policyOf(work), now);
  return (
    [
      { ms: spent.agent, word: "Agents" },
      { ms: spent.you, word: "waiting on you" },
      { ms: spent.ci, word: "CI" },
    ] as const
  )
    .filter((part) => part.ms > 0)
    .map((part) => `${part.word} ${dualPhrase(part.ms)}`)
    .join(" · ");
}

/** The role a member terminal held, for an event that is ABOUT one — read
 *  off the TIMELINE's own `joined` events rather than the members map.
 *
 *  A terminal that has left is not in the map at all (leaving is removal and
 *  an event), and the timeline must still be able to say "Implementor left":
 *  the part it played is a fact about what happened, which is what the
 *  timeline is. None for an event about the work itself, and for a terminal
 *  no `joined` event on this timeline names. */
function roleOf(work: Work, about: EventAbout): Option.Option<string> {
  if (about.kind === "work") return Option.none();
  for (let at = work.events.length - 1; at >= 0; at -= 1) {
    const event = work.events[at];
    if (
      event !== undefined &&
      event.kind === "joined" &&
      isAbout(event, about.terminal)
    )
      return Option.some(ROLE_WORD[event.role]);
  }
  return Option.none();
}

/** The first decision of an ask that was actually PUT to the human — what a
 *  `question` / `answered` event points at. A setup answer the request already
 *  gave rides the same ask but nobody was asked it, so it never names the
 *  ask. The timeline never copies the words; it holds the ask's id and reads
 *  them here, so a question and the Decisions section can never disagree. */
function askedIn(work: Work, ask: string): Option.Option<Decision> {
  return Option.fromUndefinedOr(
    work.decisions.find(
      (one) =>
        one.ask === ask &&
        !(
          isSettled(one) &&
          one.answer.how !== "dropped" &&
          one.answer.from === "request"
        ),
    ),
  );
}

/** WHAT WAS PICKED FOR THE HUMAN, in words — the one joining of a decision's
 *  picks that every face says it by, and every draft quotes back. */
export function pickedWords(item: MadeForYou): string {
  return item.picked.join(" · ");
}

/** What a decision came to, in one phrase: the value a setup question was
 *  answered with, what was said to a question about the work — or how it
 *  ended when nobody answered it, and `waiting` while it is still asked. */
export function answerWords(decision: Decision): string {
  if (!isSettled(decision)) return "waiting";
  switch (decision.topic) {
    case "setup": {
      const answer = decision.answer;
      return answer.how === "answered" ? answer.value : answer.how;
    }
    case "work": {
      const answer = decision.answer;
      return answer.how === "answered" ? saidWords(answer.said) : answer.how;
    }
    default:
      return decision satisfies never;
  }
}

/** WHERE AN ANSWER CAME FROM, said plainly — the card, the chat, the reader,
 *  the request itself, an earlier record it was carried over from, or the
 *  Conductor itself while the human was away. None for a question still
 *  asked, and for one that was DROPPED: nobody answered it, so there is no
 *  face it came from.
 *
 *  EXHAUSTIVE over the sources, so a new one cannot reach a reader as the
 *  word `from the <literal>`: `away` is not a face at all, and it reads as
 *  what happened rather than as a place somebody pressed a button. */
export function answerSource(decision: Decision): Option.Option<string> {
  if (!isSettled(decision)) return Option.none();
  const answer = decision.answer;
  if (answer.how === "dropped") return Option.none();
  switch (answer.from) {
    case "card":
    case "chat":
    case "reader":
    case "popout":
    case "request":
    case "carried-over":
      return Option.some(`from the ${answer.from}`);
    case "away":
      return Option.some("decided by the Conductor while you were away");
    default:
      return answer satisfies never;
  }
}

/** WHY A SETUP ANSWER IS NOT THE PERSON'S — the one setup answer `from:
 *  "away"` is kolu's hand-over on green beside a decision the Conductor made
 *  while they were away, and the card says so under the Setup line. */
const SET_BY_KOLU =
  "set by kolu: the Conductor decided something here while you were away";

/** AN `answered` ROW, naming WHO answered — the human; the Conductor, for a
 *  question it decided itself while they were away; or kolu, for the
 *  hand-over on green it wrote beside such a decision. Read off the answer's
 *  own source, where "away" is recorded, and its topic: kolu's hand-over is
 *  the one `away` answer to a setup question. */
function answeredWords(decision: Decision): string {
  const away =
    isSettled(decision) &&
    decision.answer.how === "answered" &&
    decision.answer.from === "away";
  if (!away) return `You: ${answerWords(decision)}`;
  return decision.topic === "setup"
    ? `kolu: ${setupAnswer(decision)}`
    : `Conductor, while you were away: ${answerWords(decision)}`;
}

/** WHEN A DECISION SETTLED — the answer's own time, or when it was put for
 *  one still open. The clock is handed in: the card speaks one format, and it
 *  is the card's. */
export function answeredWhen(
  decision: Decision,
  clock: (at: string) => string,
): string {
  return isSettled(decision)
    ? `answered ${clock(decision.answer.at)}`
    : `asked ${clock(decision.at)}`;
}

/** The head commit a check event is about — none for every other kind, and
 *  none for a host whose record reported no commit at all. The one reader of
 *  that field, so the switch below stays about words. */
function headOf(event: WorkEvent): Option.Option<string> {
  return isCheckEvent(event) && event.head.kind === "commit"
    ? Option.some(event.head.sha)
    : Option.none();
}

/** THE COMMIT A CHECK EVENT NAMES, as a person reads it — ` · 4f21a9c`, and
 *  nothing at all while every check event on the timeline is about the same
 *  commit. The oid is on the record so a new push's run can be told from the
 *  one before it; a work that has been pushed once has nothing to tell apart,
 *  and forty characters of hex beside "CI running" would be the card's
 *  loudest word for its least interesting fact.
 *
 *  `heads` is the TIMELINE'S fact, not the row's: it is computed once for the
 *  whole card ({@link eventReader}) rather than walked per row. */
function commitWords(heads: ReadonlySet<string>, event: WorkEvent): string {
  if (heads.size < 2) return "";
  return Option.match(headOf(event), {
    onNone: () => "",
    onSome: (head) => ` · ${head.slice(0, 7)}`,
  });
}

/** WHY A MEMBER'S TERMINAL IS NO LONGER IN THE WORK, in words. `gone` is the
 *  only one kolu reads rather than is told, and it now means the terminal is
 *  REALLY gone: a host that has not finished saying what it has says nothing
 *  at all. */
const LEFT_WORD: Record<"closed" | "released" | "gone", string> = {
  closed: "its terminal was closed",
  released: "released",
  gone: "its terminal is gone",
};

/** THE TIMELINE'S WORDS, as a reader built ONCE for a card.
 *
 *  Two facts are about the whole timeline rather than about a row — which
 *  commits its check events name, and which decision an ask points at — and
 *  asking them per row is how a twenty-event card came to walk its own events
 *  twenty times a frame. The card builds this reader when the work moves and
 *  calls it per row. */
export function eventReader(work: Work): (event: WorkEvent) => string {
  const heads = new Set(
    work.events.flatMap((one) => Option.toArray(headOf(one))),
  );
  return (event: WorkEvent): string => {
    /** The part the terminal an event is about plays — "A terminal" for one
     *  no `joined` event names, and for an event about the work itself,
     *  which none of the arms below that use it can be. */
    const who = Option.getOrElse(roleOf(work, event.about), () => "A terminal");
    /** ... the same, in a sentence about the lock. */
    const part = Option.match(roleOf(work, event.about), {
      onNone: () => "terminal",
      onSome: (role) => role.toLowerCase(),
    });
    switch (event.kind) {
      case "requested":
        return "You asked for it";
      case "carried-over":
        return "Carried over from an earlier record";
      case "joined":
        return `${ROLE_WORD[event.role]} joined`;
      case "left":
        return `${who} left · ${LEFT_WORD[event.why]}`;
      case "ready":
        return `${who} is up`;
      case "stopped":
        return `${who} stopped`;
      case "asking":
        return `${who} is asking`;
      case "exited":
        return event.why.kind === "reason"
          ? `${who} exited · ${event.why.text}`
          : `${who} exited`;
      case "asleep":
        return `${who} went to sleep`;
      case "cut-off":
        return `${who} was cut off`;
      case "resumed":
        return event.why.kind === "reason"
          ? `${who} is back · ${event.why.text}`
          : `${who} is back`;
      case "file":
        return `Wrote ${event.path}`;
      // THE TIMELINE DOES NOT QUOTE QUESTIONS. It names the decision — the
      // label the Decisions list draws it under — and the answer. The
      // question's own words are one press away in that list, and saying them
      // here was how one sentence came to be on the card three times.
      case "question":
        return `Asked: ${Option.match(askedIn(work, event.ask), {
          onNone: () => "something",
          onSome: decisionLabel,
        })}`;
      // WHO ANSWERED IS PART OF THE ROW. Most answers are the person's; one
      // the Conductor recorded for itself while they were away is not, and
      // neither is kolu's own hand-over — a timeline that said `You:` to
      // either would be the record telling the human they did something
      // they did not do.
      case "answered":
        return Option.match(askedIn(work, event.ask), {
          onNone: () => "You answered",
          onSome: answeredWords,
        });
      // PART OF A FORM, and the rest of it still open — what a person pressing
      // Answer with one question blank does. The ask stays on screen with the
      // blank ones on it, so the timeline says so rather than claiming the
      // question was answered.
      case "answered-part":
        return `You answered part of it · the rest is still open`;
      case "question-dropped":
        return "The question went away unanswered";
      case "pr-opened":
        return `Opened ${event.draft === "draft" ? "draft " : ""}#${event.pr} ${event.title}`.trim();
      case "checks-running":
        return `CI running${commitWords(heads, event)}`;
      case "checks-passed":
        return `Checks passed${commitWords(heads, event)}`;
      case "checks-failed":
        return `Checks failed${event.failing.length === 0 ? "" : ` · ${event.failing.join(", ")}`}${commitWords(heads, event)}`;
      case "merged":
        return `Merged #${event.pr}`;
      case "worktree-removed":
        return removedWorktreeLine(event.branch);
      case "worktree-kept":
        return keptWorktreeLine({ why: event.why });
      case "pr-closed":
        return `Closed #${event.pr}`;
      case "merge-state":
        return `${mergeWords(event.merge)}${commitWords(heads, event)}`;
      case "draft-state":
        return event.draft === "ready"
          ? `#${event.pr} is ready for review`
          : `#${event.pr} is a draft`;
      case "note":
        return event.text;
      // THE LOCK, as the timeline tells it: an act of the person's, named by
      // the part the terminal plays rather than its ref — the same words the
      // tile's banner says, in the past tense.
      case "taken-over":
        return `You took over the ${part}`;
      case "handed-back":
        return `You handed the ${part} back`;
      // The bound: a stretch of agent-state events kolu dropped, counted where
      // they happened, so the timeline still says WHEN the quiet stretch was.
      case "folded":
        return `${event.count} earlier agent state changes`;
      case "ended":
        return outcomeWords(event.outcome);
      // ...AND BACK. A work that ended is not gone: it is opened again, with
      // everything it decided and everything it did still on it.
      case "reopened":
        return "Opened again";
      case "kept":
        return `${event.count} files kept`;
      case "keep-failed":
        return `Not kept · ${event.why}`;
      // A HAND-OFF: the Conductor gave the work to this member.
      case "told":
        return `Handed to the ${part}`;
      case "hand-offs-kept":
        return "kolu began keeping who holds the work";
      default:
        return event satisfies never;
    }
  };
}

/** ... and the one row a run of files written into one folder becomes
 *  (`./timelineView.ts`'s folder row): `Wrote mockup/ · 49 files`, spelled
 *  beside the `Wrote …` of a single file. */
export const folderRowWords = (folder: string, files: number): string =>
  `Wrote ${waterfallFileName(folder)} · ${files} files`;

/** ONE ROW OF THE CARD'S DECISIONS — `label — answer`, one line of it.
 *
 *  The setup is NOT a second section saying the same things: its answers are
 *  the first rows of this one list, labelled by their keys, with a role's
 *  harness and model on the single row the role owns. Everything else — the
 *  full question, when it was answered, where from — is behind a press on the
 *  row, which is what `decisions` carries. */
export interface DecisionRow {
  /** The row's own id (its first decision's), for the open-state set. */
  readonly id: string;
  /** WHAT THE ROW IS ABOUT — one of the setup's keys, or a question about
   *  the work, which has no key at all. The row's own arm rather than a key
   *  that may be missing: "this row is the mode" and "this row is a question
   *  somebody asked" are two different things. */
  readonly topic:
    | { readonly kind: "setup"; readonly key: SetupKey }
    | { readonly kind: "work" };
  readonly label: string;
  /** The answer, already cut to one line. */
  readonly answer: string;
  /** Whether the answer was cut — the rest is behind the press. */
  readonly rest: boolean;
  /** Where the answer came from, for the row's own mark — none while nobody
   *  has answered any of the questions this row stands for. */
  readonly from: Option.Option<AnswerFrom>;
  /** What the press opens: the question(s) this row stands for, in full. */
  readonly decisions: ReadonlyArray<Decision>;
}

/** TWO READINGS OF ONE DECISION ROW. The fold mints a row — and the topic,
 *  the source and the list inside it — on every run, so a card's rows are
 *  compared by what they SAY and by which decisions they stand for. */
export const sameDecisionRow = (a: DecisionRow, b: DecisionRow): boolean =>
  a.id === b.id &&
  a.label === b.label &&
  a.answer === b.answer &&
  a.rest === b.rest &&
  a.topic.kind === b.topic.kind &&
  (a.topic.kind !== "setup" ||
    (b.topic.kind === "setup" && a.topic.key === b.topic.key)) &&
  Option.getOrUndefined(a.from) === Option.getOrUndefined(b.from) &&
  a.decisions.length === b.decisions.length &&
  a.decisions.every((one, at) => b.decisions[at] === one);

/** A setup answer as a PERSON reads it: what to do on green in the words the
 *  rest of the card uses. */
function setupAnswer(decision: Decision): string {
  const words = answerWords(decision);
  if (!isSettled(decision) || decision.topic !== "setup") return words;
  if (decision.answer.how !== "answered") return words;
  const value = decision.answer.value;
  return decision.key === "on-green" && isOnGreen(value)
    ? ON_GREEN_WORD[value]
    : words;
}

/** WHERE THE ROW'S ANSWER CAME FROM — the first of its decisions anybody
 *  answered or declined. None while they are all still asked (and for one
 *  that was dropped, which nobody answered). */
function rowFrom(
  decisions: ReadonlyArray<Decision>,
): Option.Option<AnswerFrom> {
  for (const one of decisions)
    if (isSettled(one) && one.answer.how !== "dropped")
      return Option.some(one.answer.from);
  return Option.none();
}

/** ONE ROW, OVER THE DECISIONS IT STANDS FOR — at least one, said in the
 *  type: a row IS its first decision (its id, where the answer came from),
 *  and the caller that groups them already holds the witness that the group
 *  is not empty. */
function decisionRow(
  topic: DecisionRow["topic"],
  label: string,
  answer: string,
  decisions: NonEmpty<Decision>,
): DecisionRow {
  const cut = oneLine(answer);
  return {
    id: decisions[0].id,
    topic,
    label,
    answer: cut.line,
    rest: cut.rest,
    from: rowFrom(decisions),
    decisions,
  };
}

/** EVERY DECISION THIS WORK HOLDS, as the rows the card draws: the setup
 *  first, in {@link SETUP_ROWS} order, then every other question in the order
 *  it was put. A setup key nobody has answered yet still has a row —
 *  "waiting" is an answer a person wants to see — and a key never asked has
 *  none. */
export function decisionRows(work: Work): ReadonlyArray<DecisionRow> {
  const rows: DecisionRow[] = [];
  for (const group of SETUP_ROWS) {
    // The KEY comes with the decision it found, so the row's label is read
    // off the key the group was walked by rather than off the decision.
    const found = group.flatMap((key) => {
      const one = work.decisions.findLast(
        (decision) => decision.topic === "setup" && decision.key === key,
      );
      return one === undefined ? [] : [{ key, decision: one }];
    });
    const head = found[0];
    const decisions = nonEmpty(found.map((one) => one.decision));
    if (head === undefined || decisions === null) continue;
    rows.push(
      decisionRow(
        { kind: "setup", key: head.key },
        SETUP_LABEL[head.key],
        found.map((one) => setupAnswer(one.decision)).join(" · "),
        decisions,
      ),
    );
  }
  for (const decision of work.decisions)
    if (decision.topic === "work")
      rows.push(
        decisionRow(
          { kind: "work" },
          decisionLabel(decision),
          answerWords(decision),
          [decision],
        ),
      );
  return rows;
}

/** ONE PART OF THE SETUP LINE — `full`, `planner omp/Fable 5.2`, `on green:
 *  hand over` — with what was recorded and where it came from, which the
 *  line carries as data, and — for a part kolu set itself — why, in words
 *  the card shows. */
export interface SetupPart {
  readonly key: SetupKey;
  readonly text: string;
  /** The answers AS RECORDED (`hand-over`, not "hand over"). */
  readonly answer: string;
  readonly from: Option.Option<AnswerFrom>;
  /** WHY KOLU SET IT ({@link SET_BY_KOLU}) — its hand-over beside a decision
   *  the Conductor made while the human was away. None for an answer a
   *  person gave: the card does not explain their own choice. */
  readonly setByKolu: Option.Option<string>;
}

/** Two readings of one setup part — minted by the same fold, and so never
 *  the object it was. */
export const sameSetupPart = (a: SetupPart, b: SetupPart): boolean =>
  a.key === b.key &&
  a.text === b.text &&
  a.answer === b.answer &&
  Option.getOrUndefined(a.from) === Option.getOrUndefined(b.from);

/** THE SETUP, AS ONE LINE: the mode, each role's harness and model, and what
 *  happens on green — the setup's own rows ({@link decisionRows}), each said
 *  in a few words, so the card spends one line on what the human answered
 *  once at the start. */
export function setupLine(work: Work): ReadonlyArray<SetupPart> {
  return decisionRows(work).flatMap((row): ReadonlyArray<SetupPart> => {
    if (row.topic.kind !== "setup") return [];
    const key = row.topic.key;
    const said = row.decisions.map(setupAnswer);
    const text =
      key === "mode"
        ? said.join(" · ")
        : key === "on-green"
          ? `on green: ${said.join(" · ")}`
          : `${row.label.toLowerCase()} ${said.join("/")}`;
    return [
      {
        key,
        text,
        answer: row.decisions.map((one) => answerWords(one)).join(" · "),
        from: row.from,
        setByKolu: Option.exists(row.from, (from) => from === "away")
          ? Option.some(SET_BY_KOLU)
          : Option.none(),
      },
    ];
  });
}

/** EVERY OTHER DECISION — the questions put about the work, in the order
 *  they were put, leaving out the ones the Conductor decided itself: those
 *  are the card's “Decided for you” section, which lists every one (and says
 *  whether it has been read). A card shows the latest three of these. */
export function otherDecisions(work: Work): ReadonlyArray<DecisionRow> {
  return decisionRows(work).filter(
    (row) => row.topic.kind === "work" && !row.decisions.some(isOwnDecision),
  );
}

/** TWO READINGS OF ONE DECIDED ITEM are the same when they say the same thing
 *  — the read mark, the work's standing and the picks included — so a work's
 *  row memo holds its answer and the join beside it does not re-publish for a
 *  record that moved elsewhere. */
export const sameMadeForYou = (a: MadeForYou, b: MadeForYou): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** The hour and minute an event or a decision carries — the one clock
 *  format a card speaks. */
export const clockOf = (at: string): string =>
  new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

/** THE DAY NAMES A ROW SAYS, pinned to English: the browser's own language
 *  would put the weekday in one language and "today" in another, and a row
 *  must read in one. */
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** WHEN A DECISION WAS MADE, as the list says it: the clock alone for today,
 *  **yesterday** for the day before, the weekday for the rest of the week,
 *  and from seven days back the date — day and month, and the year when it
 *  is not this one. kolu keeps twenty finished works, so the list spans
 *  weeks, and a bare weekday would be read as last week's. `now` is the
 *  caller's clock, so the reading is tested by handing it one. */
export function whenOf(at: string, now: Date): string {
  const then = new Date(at);
  const dayOf = (one: Date): number =>
    new Date(one.getFullYear(), one.getMonth(), one.getDate()).getTime();
  const days = Math.round((dayOf(now) - dayOf(then)) / 86_400_000);
  const clock = clockOf(at);
  if (days <= 0) return `today ${clock}`;
  if (days === 1) return `yesterday ${clock}`;
  if (days < 7) return `${WEEKDAYS[then.getDay()] ?? ""} ${clock}`;
  const date = `${then.getDate()} ${MONTHS[then.getMonth()] ?? ""}${
    then.getFullYear() === now.getFullYear() ? "" : ` ${then.getFullYear()}`
  }`;
  return `${date} ${clock}`;
}

/** WHAT A MEMBER RUNS, for its row — `omp/Opus 5.5`. The harness is the one
 *  the setup chose for its role, else the agent kolu sees in the terminal;
 *  the model is the one the agent's SESSION reports (the Dock's reading),
 *  else the one the setup chose. Either half is left out while it is not
 *  known, and the whole is none when neither is. */
export function roleRuns(
  work: Work,
  role: WorkRole,
  seen: {
    readonly agent: string | undefined;
    readonly model: string | undefined;
  },
): Option.Option<string> {
  const chosen = roleSetupOf(work, role);
  const harness = chosen.kind === "not-chosen" ? seen.agent : chosen.harness;
  const model =
    seen.model ??
    (chosen.kind === "harness-and-model" ? chosen.model : undefined);
  const parts = [harness, model].filter(
    (part): part is string => part !== undefined && part !== "",
  );
  return parts.length === 0 ? Option.none() : Option.some(parts.join("/"));
}

/** HOW MANY THINGS WAIT ON THE HUMAN — the tab's one number.
 *
 *  Every item of the one needs-you reading (`kolu-work`'s `needsYou`: a work
 *  waiting on you counts once however many questions it holds, the card is
 *  the one place to go), plus every question the conversation asks about NO
 *  work — `ownAsks`, the conductor cell's own list, which never holds a
 *  work's question — plus ONE for memory while any proposal waits, however
 *  many (`memoryNeed`): the Memory sheet is the one place to go. */
export function waitingCount(
  needs: ReadonlyArray<NeedsYou>,
  ownAsks: ReadonlyArray<string>,
  memory: MemoryNeed | null | undefined,
): number {
  return (
    needs.length +
    ownAsks.length +
    (memory === null || memory === undefined ? 0 : 1)
  );
}

/** The sentence the status line reads: `N pieces of work · M need you` — the
 *  column's own word, "Needs you" — with a part that would read zero left
 *  out entirely. Empty when there is nothing to say, which is what keeps
 *  `0 pieces of work` off the screen. `waiting` is {@link waitingCount}'s. */
export function worksStatusWords(live: number, waiting: number): string {
  const parts: string[] = [];
  if (live > 0)
    parts.push(`${live} ${live === 1 ? "piece of work" : "pieces of work"}`);
  if (waiting > 0)
    parts.push(`${waiting} ${waiting === 1 ? "needs" : "need"} you`);
  return parts.join(" · ");
}

// ── What the card says about the worktree ────────────────────────────────

/** ONE REMOVAL, in words — the timeline row and Details say the same one,
 *  with the branch when it stayed. */
const removedWorktreeLine = (branch: "deleted" | "kept"): string =>
  branch === "kept" ? "Worktree removed · branch kept" : "Worktree removed";

/** ONE KEPT LINE, in words — the timeline row, the card's face and its
 *  Details all open the same way, for a recorded reason or for the ending
 *  that kept the folder on purpose (the person may reopen the work). */
const keptWorktreeLine = (
  kept:
    | { readonly why: WorktreeKeptWhy }
    | { readonly ending: "closed" | "stopped" },
): string =>
  `Worktree kept · ${
    "why" in kept
      ? worktreeKeptWords(kept.why)
      : kept.ending === "closed"
        ? "the pull request was closed without merging"
        : "the work was stopped"
  }`;

/** THE FINISHED CARD'S FACE, when the worktree was KEPT — one line. None for
 *  every other ending: a removal is said in Details, where a person asking
 *  "where did it go" looks, and a work with nothing to say says nothing. */
export const worktreeKeptLine = (work: Work): string | undefined => {
  const said = worktreeSaid(work);
  switch (said.kind) {
    case "kept":
    case "kept-unasked":
      return keptWorktreeLine(said);
    case "removed":
    case "silent":
      return undefined;
    default:
      said satisfies never;
      return undefined;
  }
};

/** ... and DETAILS' line, for every ending with something to say: removed
 *  (with the branch, when it stayed), or kept with why. */
export const worktreeWords = (work: Work): string | undefined => {
  const said = worktreeSaid(work);
  switch (said.kind) {
    case "removed":
      return removedWorktreeLine(said.branch);
    case "kept":
    case "kept-unasked":
      return keptWorktreeLine(said);
    case "silent":
      return undefined;
    default:
      said satisfies never;
      return undefined;
  }
};

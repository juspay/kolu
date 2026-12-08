/** WHERE A WORK STANDS, in one line — the word that differs (`Building ·
 *  7/12`, `In review · round 2`, `Checks running · 14/23`), the detail after
 *  it, and how long it has stood there.
 *
 *  ONE LINE, DRAWN THE SAME WAY on the card, in the sidebar, on the hover card
 *  and on the picked work: the word in its ink (a stage's own hue while the
 *  agents have it, violet when it is yours, amber while checks run, red when
 *  they fail, muted when nobody is working), the detail after it muted, and
 *  the task bar beside the fraction it names. A face under a heading that
 *  already says "Needs you" (the sidebar's pinned group, the board) says the
 *  word alone; every other face leads with "Needs you" first.
 *
 *  The clock is the face's own placement: the picked work and the hover card
 *  draw it after the line, and the card and the sidebar put the time in their
 *  own corner and leave it out here. */

import { DASH } from "kolu-common/surface";
import { Option } from "effect";
import type { Work } from "kolu-work";
import { type Component, Show } from "solid-js";
import { elapsedSince } from "../time/duration";
import PrText from "./PrText";
import { NEEDS_YOU, type StandingLine } from "./workReadings";

/** HOW LONG A WORK HAS STOOD WHERE IT IS, in its standing line's own words:
 *  `asked 37m ago` for a question, `green for 12m` for a merge, `… ago` once
 *  the work has ended ("just now" inside the first second, where the elapsed
 *  readout has no figure to give), and the plain duration otherwise. The one
 *  reading of it: the line itself and the sidebar both say it this way. */
export function standingClock(line: StandingLine, now: number): string {
  const elapsed = elapsedSince(line.since, now);
  switch (line.clock) {
    case "asked":
      return elapsed === DASH ? "asked just now" : `asked ${elapsed} ago`;
    case "green":
      return `green for ${elapsed}`;
    case "ended":
      return elapsed === DASH ? "just now" : `${elapsed} ago`;
    case "for":
      return elapsed;
    default:
      return line.clock satisfies never;
  }
}

/** THE TASK BAR beside the fraction a line names (`7/12`): the agent's own
 *  count, as a bar, so progress through a long build is read at a glance. */
const TaskBar: Component<{
  done: number;
  total: number;
}> = (props) => (
  <span
    data-testid="work-task-bar"
    title={`${props.done} of ${props.total} tasks done`}
    class="inline-flex h-1 w-10 shrink-0 overflow-hidden rounded-full bg-edge-bright align-middle"
  >
    <span
      class="h-full bg-busy"
      style={{
        width: `${props.total === 0 ? 0 : (100 * props.done) / props.total}%`,
      }}
    />
  </span>
);

const WorkStanding: Component<{
  work: Work;
  line: StandingLine;
  /** The face it is drawn on — the card's own line, the copy in a chip's hover
   *  card, the sidebar's entry — so two faces are never one test id on one
   *  screen. */
  testId:
    | "work-standing"
    | "work-chip-standing"
    | "works-rail-standing"
    | "work-card-standing";
  /** The line's clock, when the face draws it here (the picked work and the
   *  hover card). A card or a sidebar entry that puts the time in its own
   *  corner leaves it out. */
  clock?: string;
  /** A heading over the line already says "Needs you" (the sidebar's pinned
   *  group): the word stands alone. */
  underNeedsYou?: boolean;
}> = (props) => (
  <span
    data-testid={props.testId}
    data-who={props.line.who}
    class="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[0.7rem]"
  >
    <Show when={props.line.who === "you" && props.underNeedsYou !== true}>
      <b class={["shrink-0", props.line.ink]}>{NEEDS_YOU}</b>
      <span aria-hidden="true" class="text-fg-3">
        ·
      </span>
    </Show>
    <b
      data-testid="work-standing-lead"
      class={["min-w-0 truncate", props.line.ink]}
    >
      <PrText work={props.work} text={props.line.lead} />
    </b>
    <Show when={Option.getOrUndefined(props.line.what)}>
      {(what) => (
        <span
          data-testid="work-standing-what"
          class="min-w-0 truncate text-fg-3"
        >
          · <PrText work={props.work} text={what()} />
        </span>
      )}
    </Show>
    <Show when={Option.getOrUndefined(props.line.tasks)}>
      {(tasks) => <TaskBar done={tasks().done} total={tasks().total} />}
    </Show>
    <Show when={props.clock}>
      {(one) => (
        <span
          data-testid="work-standing-clock"
          class="shrink-0 font-mono text-[0.62rem] tabular-nums text-fg-3"
        >
          · {one()}
        </span>
      )}
    </Show>
  </span>
);

export default WorkStanding;

/** A PICKED WORK'S TIMELINE — one stage of it, or one visit, until the whole
 *  is asked for.
 *
 *  A card stays short however long its work runs: the timeline shows the
 *  events of ONE stage (the stage the work is in, or the one pressed on the
 *  map) or of one visit pressed on the trail — the map and the trail are its
 *  index — and "whole timeline · N events" unfolds all of it in place and
 *  folds it back. Which part is shown is the card's one reading
 *  (`./timelineView.ts`), handed in, so the map, the trail and this never
 *  disagree. A watch has no stages, so its card shows its latest few events
 *  instead.
 *
 *  EACH ROW IS ONE LINE: its time, who it was by, its words, and how long that
 *  step took. Words longer than the line are cut, with a "more" beside them
 *  rather than the row becoming a button — so the PR number a row names is a
 *  link whether the row was cut or not. A `Wrote …` row opens its file. A run
 *  of files one terminal wrote into one folder is ONE row (`Wrote mockup/ ·
 *  49 files`), whose "more" unfolds the per-file rows. */

import { dualPhrase } from "@kolu/terminal-vocab/duration";
import { took, type Work, type WorkEvent, type WorkId } from "kolu-work";
import {
  type Component,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
} from "solid-js";
import { holdsPath } from "./namedFiles";
import PrText from "./PrText";
import { openReader, readerTarget } from "./reader/useReader";
import {
  rowKey,
  type TimelineRow,
  type TimelineShown,
  type TimelineView,
  WATCH_EVENTS_SHOWN,
} from "./timelineView";
import { sameFields, sameItems } from "./sameItems";
import { gapWordsFor, timelineGap } from "./timelineGap";
import { mergeReason } from "./prReadings";
import {
  clockOf,
  EVENT_INK,
  eventReader,
  folderRowWords,
  oneLine,
  STAGE_LABEL,
} from "./workReadings";

/** A view's name, as the heading and the fold-back control say it. */
const viewWord = (view: TimelineView): string => {
  switch (view.kind) {
    case "stage":
      return STAGE_LABEL[view.stage];
    case "visit":
      return view.of > 1
        ? `${STAGE_LABEL[view.stage]}, visit ${view.nth} of ${view.of}`
        : STAGE_LABEL[view.stage];
    case "latest":
      return `latest ${WATCH_EVENTS_SHOWN}`;
    case "whole":
      return "whole";
    default:
      return view satisfies never;
  }
};

/** THE RAIL, drawn by the ROW (not by its stamp): from the row's top to its
 *  bottom, so an unfolded folder's file list and the gap's padding are both
 *  covered and the line reaches the next dot. The first row starts at its
 *  dot, the last ends at its dot, and a timeline of one row has no line. */
const TimelineRail: Component<{ first: boolean; last: boolean }> = (props) => (
  <Show when={!props.first || !props.last}>
    <span
      data-testid="timeline-rail"
      aria-hidden="true"
      class="absolute left-[45px] w-px bg-edge"
      style={{
        top: props.first ? "0.35em" : "0",
        ...(props.last ? { height: "0.35em" } : { bottom: "0" }),
      }}
    />
  </Show>
);

/** THE RAIL A ROW SITS ON — what makes the timeline a line rather than a list:
 *  the gap below the dot (from the wait to the next event) and the words that
 *  gap prints when it is long. Absent inside a folder's unfolded file rows,
 *  which are one event's detail, not their own moments. */
interface Rail {
  readonly first: boolean;
  readonly last: boolean;
  readonly gapPx: number;
  readonly words: string | undefined;
}

/** TWO READINGS OF ONE ROW, by what the row SAYS: a view read again mints a
 *  fresh row per event, and a folder row carries its own list of them, so
 *  neither the row nor its indices can be compared by reference. */
const sameRow = (
  a: TimelineRow | undefined,
  b: TimelineRow | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.kind === "event") return b.kind === "event" && a.index === b.index;
  return (
    b.kind === "folder" &&
    a.folder === b.folder &&
    sameItems(a.indices, b.indices)
  );
};

/** A ROW'S TIME AND WHO IT WAS BY — the clock cell and the coloured dot,
 *  drawn the same at the head of an event row and of a folder row. */
const RowStamp: Component<{
  at: string;
  by: WorkEvent["by"];
}> = (props) => (
  <>
    <span class="w-9 shrink-0 whitespace-nowrap font-mono text-[0.6rem] tabular-nums text-fg-3">
      {clockOf(props.at)}
    </span>
    <span class="relative flex w-1.5 shrink-0 justify-center self-stretch">
      <span
        aria-hidden="true"
        class={`relative mt-[0.35em] h-1.5 w-1.5 shrink-0 rounded-full ${EVENT_INK[props.by]}`}
      />
    </span>
  </>
);

/** THE TIME A LONG GAP TOOK, printed on the line itself when the gap is near
 *  its maximum — the one thing a long stretch of line cannot say by its
 *  length alone. `aria-hidden`: the row's own time and the record carry it. */
const GapWords: Component<{ rail: Rail }> = (props) => (
  <Show when={props.rail.words}>
    {(words) => (
      <span
        aria-hidden="true"
        data-testid="timeline-gap-words"
        class="pointer-events-none absolute left-12 bottom-1 font-mono text-[0.55rem] text-fg-3"
      >
        {words()}
      </span>
    )}
  </Show>
);

const WorkTimeline: Component<{
  id: WorkId;
  /** The record, as the card read it once (`createWorkRecord`): a snapshot,
   *  so every fold here — and every row's reading of its own event — tracks
   *  that one reading rather than the store's leaves. */
  work: Work;
  /** What the card shows of the timeline, read once by the card. */
  shown: TimelineShown;
  /** Unfold the whole timeline, or fold it back. */
  onWhole: () => void;
  /** The clock a running step is measured to. */
  now: number;
}> = (props) => {
  /** Which rows are open — a cut row's whole words, or a folder row's file
   *  rows — by {@link rowKey}, which no two rows share. Dies with the card. */
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (key: string): void => {
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const shown = () => props.shown;
  /** THE TIMELINE'S WORDS, built once per move of the record rather than per
   *  row: the two facts a row needs about the WHOLE timeline (which commits
   *  its check events name, which decision an ask points at) are computed
   *  once by the reader this returns. */
  const words = createMemo(() => eventReader(props.work));
  /** HOW LONG EACH STEP TOOK, with each row's own reading kept across a
   *  tick: `took` folds the whole timeline again on every move of the clock
   *  and mints a `{ ms, open }` per event, so a row whose step is settled
   *  would be handed an equal-but-new reading every second. The rows that
   *  did not move keep the object they had, and the list keeps its identity
   *  when none of them did — so only the step still running wakes. */
  const steps = createMemo<ReadonlyArray<{ ms: number; open: boolean }>>(
    (prev = []) =>
      took(props.work, new Date(props.now).toISOString()).map((one, index) => {
        const was = prev[index];
        return was !== undefined && sameFields(was, one) ? was : one;
      }),
    { equals: sameItems },
  );
  /** The control's words: what a press does from here — unfold the whole,
   *  or fold back to the part the card shows when folded. */
  const unfold = (): string => {
    if (shown().view.kind !== "whole")
      return `whole timeline · ${shown().total} events`;
    const folded = shown().folded;
    return folded.kind === "latest"
      ? viewWord(folded)
      : `only ${viewWord(folded)}`;
  };
  /** The stage the view is about — a stage's own, or a visit's. */
  const viewStage = () => {
    const view = shown().view;
    return view.kind === "stage" || view.kind === "visit"
      ? view.stage
      : undefined;
  };

  /** ONE EVENT'S ROW — drawn the same at the top level and inside an
   *  unfolded folder row. */
  const EventRow: Component<{ index: number; rail?: Rail }> = (row) => {
    const event = () => props.work.events[row.index];
    return (
      <Show when={event()}>
        {(one) => {
          const whole = () => words()(one());
          const cut = () => oneLine(whole());
          const key = () => rowKey({ kind: "event", index: row.index });
          const open = () => opened().has(key());
          return (
            <li
              data-testid="work-event"
              data-kind={one().kind}
              data-by={one().by}
              data-merge={(() => {
                const it = one();
                return it.kind === "merge-state"
                  ? mergeReason(it.merge)
                  : undefined;
              })()}
              data-draft={(() => {
                const it = one();
                return it.kind === "draft-state" ? it.draft : undefined;
              })()}
              class="relative flex min-w-0 items-baseline gap-1.5 text-[0.7rem]"
              style={
                row.rail === undefined
                  ? undefined
                  : { "padding-bottom": `${row.rail.gapPx}px` }
              }
            >
              <Show when={row.rail}>
                {(rail) => (
                  <TimelineRail first={rail().first} last={rail().last} />
                )}
              </Show>
              <RowStamp at={one().at} by={one().by} />
              <Show when={row.rail}>
                {(rail) => <GapWords rail={rail()} />}
              </Show>
              <Switch
                fallback={
                  <>
                    <span
                      class={[
                        "min-w-0 flex-1 text-fg-2",
                        open()
                          ? "whitespace-pre-wrap break-words"
                          : "truncate",
                      ]}
                    >
                      <PrText
                        work={props.work}
                        text={open() ? whole() : cut().line}
                      />
                    </span>
                    <Show when={cut().rest}>
                      <button
                        type="button"
                        data-testid="work-event-more"
                        aria-expanded={open() ? "true" : "false"}
                        class="shrink-0 cursor-pointer rounded-sm px-1 font-mono text-[0.58rem] text-accent hover:underline"
                        onClick={() => toggle(key())}
                      >
                        {open() ? "less" : "more"}
                      </button>
                    </Show>
                  </>
                }
              >
                {/* A FILE THE WORK WROTE OPENS FROM ITS ROW — the event names
                    the work and the path, so there is nothing to match; a link
                    only where the reader can open it (for a work that ended, a
                    kept copy). */}
                <Match
                  when={(() => {
                    const it = one();
                    return it.kind === "file" && holdsPath(props.work, it.path)
                      ? it.path
                      : undefined;
                  })()}
                >
                  {(path) => {
                    const current = () => {
                      const target = readerTarget();
                      return (
                        target !== null &&
                        target.work === props.id &&
                        target.path === path()
                      );
                    };
                    return (
                      <button
                        type="button"
                        data-testid="work-event-file"
                        data-path={path()}
                        aria-label={`Open ${path()}`}
                        aria-current={current() ? "true" : undefined}
                        class={[
                          "min-w-0 flex-1 cursor-pointer truncate rounded-sm text-start hover:underline",
                          current() ? "text-accent" : "text-fg-2",
                        ]}
                        onClick={() =>
                          openReader({ work: props.id, path: path() })
                        }
                      >
                        {cut().line}
                      </button>
                    );
                  }}
                </Match>
              </Switch>
              {/* HOW LONG THAT STEP TOOK — the step still running keeps
                  counting, with the ellipsis that says so. */}
              <span class="shrink-0 font-mono text-[0.6rem] tabular-nums text-fg-3">
                <Show when={steps()[row.index]}>
                  {(step) => (
                    <>
                      {step().ms === 0 && !step().open
                        ? ""
                        : `${dualPhrase(step().ms)}${step().open ? "…" : ""}`}
                    </>
                  )}
                </Show>
              </span>
            </li>
          );
        }}
      </Show>
    );
  };

  /** ONE FOLDER'S ROW — the run of files one terminal wrote into one folder,
   *  said once, with its own more/less to unfold the per-file rows. */
  const FolderRow: Component<{
    row: Extract<TimelineRow, { kind: "folder" }>;
    rail?: Rail;
  }> = (folder) => {
    const event = () => props.work.events[folder.row.indices[0] ?? 0];
    const open = () => opened().has(rowKey(folder.row));
    return (
      <Show when={event()}>
        {(one) => (
          <li
            data-testid="work-event-folder"
            data-path={folder.row.folder}
            class="relative"
            style={
              folder.rail === undefined
                ? undefined
                : { "padding-bottom": `${folder.rail.gapPx}px` }
            }
          >
            <Show when={folder.rail}>
              {(rail) => (
                <TimelineRail first={rail().first} last={rail().last} />
              )}
            </Show>
            <div class="flex min-w-0 items-baseline gap-1.5 text-[0.7rem]">
              <RowStamp at={one().at} by={one().by} />
              <Show when={folder.rail}>
                {(rail) => <GapWords rail={rail()} />}
              </Show>
              <span class="min-w-0 flex-1 truncate text-fg-2">
                {folderRowWords(folder.row.folder, folder.row.indices.length)}
              </span>
              <button
                type="button"
                data-testid="work-event-more"
                aria-expanded={open() ? "true" : "false"}
                class="shrink-0 cursor-pointer rounded-sm px-1 font-mono text-[0.58rem] text-accent hover:underline"
                onClick={() => toggle(rowKey(folder.row))}
              >
                {open() ? "less" : "more"}
              </button>
            </div>
            <Show when={open()}>
              <ul class="m-0 ml-4 flex list-none flex-col gap-0.5 border-l border-edge p-0 pl-2">
                <For each={folder.row.indices}>
                  {(index) => <EventRow index={index} />}
                </For>
              </ul>
            </Show>
          </li>
        )}
      </Show>
    );
  };

  return (
    <section
      data-testid="work-timeline"
      data-view={shown().view.kind}
      data-stage={viewStage()}
      class="mt-2.5"
    >
      <h4 class="m-0 font-mono text-[0.58rem] uppercase tracking-[0.1em] text-fg-3">
        Timeline · {viewWord(shown().view)}
      </h4>
      <ul class="m-0 mt-1 flex list-none flex-col p-0">
        {/* KEYED (`<For keyed>`, not a plain `<For>`): the view is read again
            on every tick of the clock and mints fresh row objects, so an
            unkeyed `<For>` over them would rebuild every row each time. */}
        <For each={shown().rows} keyed={rowKey}>
          {(row, index) => {
            /** WHEN THIS ROW'S EVENT HAPPENED, for the wait to the next one. */
            const at = (one: TimelineRow): number => {
              const i =
                one.kind === "event" ? one.index : (one.indices[0] ?? 0);
              const event = props.work.events[i];
              // A row always names an event that exists. A missing one is a
              // broken row, and `NaN` would only become `padding-bottom:
              // NaNpx` — say so where it happens.
              if (event === undefined)
                throw new Error(`timeline row ${rowKey(one)} names no event`);
              return Date.parse(event.at);
            };
            /** THE RAIL UNDER THIS ROW — a memo, and gated: the view mints
             *  fresh rows on every tick, so an ungated rail would hand the
             *  row's `<Show>`s and its padding an equal-but-new object every
             *  second. */
            const rail = createMemo(
              (): Rail => {
                const rows = shown().rows;
                const i = index();
                const next = rows[i + 1];
                const gapMs =
                  next === undefined ? 0 : Math.max(0, at(next) - at(row()));
                return {
                  first: i === 0,
                  last: next === undefined,
                  gapPx: next === undefined ? 0 : timelineGap(gapMs),
                  words: next === undefined ? undefined : gapWordsFor(gapMs),
                };
              },
              { equals: sameFields },
            );
            /** THE ROW, NARROWED TO ITS KIND — each arm its own gated memo,
             *  so the `<Match>` holding it is not handed a rebuilt row that
             *  says exactly what the last one did. */
            const eventRow = createMemo(
              () => {
                const it = row();
                return it.kind === "event" ? it : undefined;
              },
              { equals: sameRow },
            );
            const folderRow = createMemo(
              () => {
                const it = row();
                return it.kind === "folder" ? it : undefined;
              },
              { equals: sameRow },
            );
            return (
              <Switch>
                <Match when={eventRow()}>
                  {(it) => <EventRow index={it().index} rail={rail()} />}
                </Match>
                <Match when={folderRow()}>
                  {(it) => <FolderRow row={it()} rail={rail()} />}
                </Match>
              </Switch>
            );
          }}
        </For>
      </ul>
      <Show
        when={
          shown().view.kind === "whole" || shown().rows.length < shown().total
        }
      >
        <button
          type="button"
          data-testid="work-timeline-whole"
          aria-expanded={shown().view.kind === "whole" ? "true" : "false"}
          class="mt-1 cursor-pointer text-[0.66rem] text-accent hover:underline"
          onClick={() => props.onWhole()}
        >
          {unfold()}
        </button>
      </Show>
    </section>
  );
};

export default WorkTimeline;

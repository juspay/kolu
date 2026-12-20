/** THE WORKS BOARD'S “DECIDED FOR YOU”, as a desk — a one-line index of the
 *  unread decisions on the left, the selected decision in full on the right.
 *
 *  The index is what a person scans: one line per decision, grouped by the
 *  work it was on, carrying the question's short label, what the Conductor
 *  picked and when. The record beside it holds the whole question, every
 *  option with the picked one marked, the reason, when it was read back, the
 *  hand-over line and the three actions. Nothing is cut and nothing is
 *  graded; the decisions already read are not here at all.
 *
 *  The selection is the reader's: a press on a row, or the arrow keys over the
 *  index, moves which record stands beside it; `r` sets the human's mark on
 *  the decision in front of them. The mark itself is the work's record — the
 *  same verb every other face writes — so this face never holds a second
 *  answer.
 *
 *  THE DESK ASKS FOR WIDTH, AND SAYS SO. Its own container decides: below
 *  46rem of desk the record moves under the index instead of beside it, and a
 *  press on a row brings the record into view. It is the same two things, one
 *  above the other, never a different reading. */

import { Option } from "effect";
import type { MadeForYou, WorkId } from "kolu-work";
import { type Component, createMemo, createSignal, For, Show } from "solid-js";
import { useShownClock } from "../ui/shown";
import DecidedDetail from "./DecidedDetail";
import { followUpDraft, reverseDraft } from "./decidedDrafts";
import { useConductor } from "./useConductor";
import { ACTION } from "./WorkCardActions";
import { outcomeWords, pickedWords, whenOf } from "./workReadings";
import { showWork } from "./workListing";

/** HOW A WORK STANDS, in the words every face says it by. */
const standingWords = (item: MadeForYou): string =>
  item.stands.kind === "open"
    ? "in progress"
    : outcomeWords(item.stands.outcome);

/** THE INDEX'S ONE LINE — a decision as something to scan, and the press that
 *  makes it the record beside it. */
const DecidedIndexRow: Component<{
  readonly item: MadeForYou;
  readonly current: boolean;
  readonly onSelect: () => void;
  /** The desk's keys, held where the focus is: an arrow walks the index, and
   *  `r` sets the mark on the decision in front of the person. */
  readonly onKeyDown: (event: KeyboardEvent) => void;
}> = (props) => {
  const now = useShownClock();
  return (
    <li>
      <button
        type="button"
        data-testid="decided-row"
        data-unread="true"
        data-key={props.item.key}
        aria-current={props.current ? "true" : undefined}
        tabindex={props.current ? 0 : -1}
        class={[
          "grid w-full min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-sm px-1.5 py-1 text-start",
          props.current ? "bg-surface-2" : "hover:bg-surface-1",
        ]}
        onClick={props.onSelect}
        onKeyDown={props.onKeyDown}
      >
        <span
          aria-hidden="true"
          class="h-1.5 w-1.5 shrink-0 rounded-full border border-attention bg-attention"
        />
        <span class="flex min-w-0 items-baseline gap-1.5">
          <span class="max-w-[45%] shrink-0 truncate text-[0.68rem] text-fg-3">
            {props.item.label}
          </span>
          <span class="shrink-0 text-fg-3" aria-hidden="true">
            —
          </span>
          <span class="min-w-0 flex-1 truncate text-[0.7rem] font-medium text-fg">
            {pickedWords(props.item)}
          </span>
        </span>
        <span class="font-mono text-[0.58rem] tabular-nums text-fg-3">
          {whenOf(props.item.at, new Date(now()))}
        </span>
      </button>
    </li>
  );
};

const DecidedDesk: Component<{
  readonly unread: ReadonlyArray<MadeForYou>;
}> = (props) => {
  const conductor = useConductor();
  const [selected, setSelected] = createSignal<string | null>(null);
  /** THE INDEX, and the record that answers it. Both live in this one element
   *  so a keyboard move can find the rows it is moving between. */
  let desk: HTMLDivElement | undefined;
  let pane: HTMLElement | undefined;

  /** The unread decisions, one group per work, in the order the works first
   *  appear. A work's standing is its own, read off any one of its items —
   *  they all stood the same when the list was read. */
  const groups = createMemo(() => {
    const order: WorkId[] = [];
    const byWork = new Map<WorkId, MadeForYou[]>();
    for (const one of props.unread) {
      const mine = byWork.get(one.work);
      if (mine === undefined) {
        byWork.set(one.work, [one]);
        order.push(one.work);
      } else mine.push(one);
    }
    return order.map((work) => {
      const items = byWork.get(work) ?? [];
      const first = items[0];
      return {
        work,
        title: first?.title ?? "",
        standing: first === undefined ? "" : standingWords(first),
        items,
      };
    });
  });

  /** THE RECORD THE DESK SHOWS: the selected one while it is still in the
   *  list, otherwise the first unread. Reading it moves it out of the list,
   *  and the next unread takes its place. */
  const chosen = createMemo(() => {
    const key = selected();
    const picked =
      key === null ? undefined : props.unread.find((one) => one.key === key);
    if (picked !== undefined) return picked;
    // THE GROUP ABOVE THE DESK is drawn only while one of these exists, so
    // an empty list here is a broken caller, never an empty state to draw.
    const [one] = props.unread;
    if (one === undefined) {
      throw new Error("the decided desk was drawn with nothing unread");
    }
    return one;
  });

  const rows = (): ReadonlyArray<HTMLElement> => [
    ...(desk?.querySelectorAll<HTMLElement>('[data-testid="decided-row"]') ??
      []),
  ];

  const focusRow = (key: string): void => {
    rows()
      .find((row) => row.dataset.key === key)
      ?.focus();
  };

  /** A PRESS SELECTS — and on a stacked desk brings the record under the
   *  index into view. `nearest` is a no-op where the desk stands beside the
   *  index, so the wide face does not move when it did not need to. */
  const select = (key: string): void => {
    setSelected(key);
    pane?.scrollIntoView?.({ block: "nearest" });
  };

  /** THE ARROW KEYS MOVE THE SELECTION, Home and End take its ends, and `r`
   *  sets the mark on the decision in front of the person. Held on the desk
   *  rather than on each row, so the keys read the index the way the person
   *  does; a move never scrolls, because the index is what is being walked. */
  const onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest("input, textarea, select") !== null) return;
    if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      const item = chosen();
      conductor.markDecisions(item.work, [item.decision], "read");
      return;
    }
    const row = target.closest<HTMLElement>('[data-testid="decided-row"]');
    if (row === null) return;
    const all = rows();
    const at = all.indexOf(row);
    const next =
      event.key === "ArrowDown"
        ? all[at + 1]
        : event.key === "ArrowUp"
          ? all[at - 1]
          : event.key === "Home"
            ? all[0]
            : event.key === "End"
              ? all[all.length - 1]
              : undefined;
    if (next === undefined) return;
    const key = next.dataset.key;
    if (key === undefined) return;
    event.preventDefault();
    setSelected(key);
    focusRow(key);
  };

  return (
    <div ref={desk} data-testid="decided-desk" class="@container/desk">
      <div class="grid grid-cols-[minmax(0,1fr)_19.5rem] overflow-hidden rounded-xl border border-edge @max-[46rem]/desk:grid-cols-1">
        <div class="min-w-0 self-start p-1">
          <For each={groups()}>
            {(group) => (
              <section class="mb-0.5">
                {/* THE WORK'S NAME, AND ITS OWN WAY IN — the row the sidebar
                    keeps for it, named the way every face names one. */}
                <button
                  type="button"
                  data-testid="decided-work"
                  class="flex w-full min-w-0 cursor-pointer items-baseline gap-1.5 rounded-sm px-1.5 pb-0.5 pt-1.5 text-start hover:bg-surface-1"
                  onClick={() => showWork(group.work)}
                >
                  <span class="min-w-0 truncate text-[0.7rem] font-semibold text-fg">
                    {group.title}
                  </span>
                  <span class="shrink-0 font-mono text-[0.58rem] text-fg-3">
                    {group.standing}
                  </span>
                </button>
                <ul class="m-0 flex list-none flex-col p-0">
                  <For each={group.items}>
                    {(item) => (
                      <DecidedIndexRow
                        item={item}
                        current={chosen().key === item.key}
                        onSelect={() => select(item.key)}
                        onKeyDown={onKeyDown}
                      />
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
        <aside
          ref={pane}
          data-testid="decided-pane"
          class="flex min-w-0 flex-col border-s border-edge bg-surface-1 p-3 @max-[46rem]/desk:border-s-0 @max-[46rem]/desk:border-t"
        >
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span class="min-w-0 truncate text-[0.68rem] font-semibold text-fg-2">
              {chosen().title}
            </span>
            <span class="shrink-0 font-mono text-[0.58rem] text-fg-3">
              {standingWords(chosen())}
            </span>
          </div>
          <h4 class="m-0 mt-1.5 text-[0.8rem] font-semibold text-fg-2">
            {chosen().label}
          </h4>
          <p class="m-0 mt-0.5 text-[0.95rem] font-medium leading-tight text-fg">
            {pickedWords(chosen())}
          </p>
          <Show when={Option.getOrUndefined(chosen().because)}>
            {(because) => (
              <p class="m-0 mt-1.5 text-[0.72rem] text-fg-2">“{because()}”</p>
            )}
          </Show>
          <div class="mt-2 border-t border-edge pt-2">
            <DecidedDetail item={chosen()} />
          </div>
          <div class="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              data-testid="decided-read"
              class={ACTION}
              onClick={() => {
                const item = chosen();
                conductor.markDecisions(item.work, [item.decision], "read");
              }}
            >
              Mark read
            </button>
            <Show when={chosen().stands.kind === "open"}>
              <button
                type="button"
                data-testid="decided-reverse"
                title="Tell the Conductor you want something else. Nothing is sent until you press Send."
                class={ACTION}
                onClick={() => reverseDraft(chosen())}
              >
                Reverse…
              </button>
            </Show>
            <button
              type="button"
              data-testid="decided-follow-up"
              title="Draft a request for a new piece of work about this. Nothing is sent until you press Send."
              class={ACTION}
              onClick={() => followUpDraft(chosen())}
            >
              Follow up…
            </button>
          </div>
          <p class="m-0 mt-1.5 font-mono text-[0.56rem] text-fg-3">
            <kbd class="rounded border border-edge px-1 text-fg-2">↑</kbd>{" "}
            <kbd class="rounded border border-edge px-1 text-fg-2">↓</kbd> move
            · <kbd class="rounded border border-edge px-1 text-fg-2">r</kbd>{" "}
            mark read
          </p>
        </aside>
      </div>
    </div>
  );
};

export default DecidedDesk;

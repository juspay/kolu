/** THE OPTIONS OF ONE QUESTION, pressable — and, past a handful of them, a
 *  box that searches the list and a list that rests on what was used before.
 *
 *  Two questions in a work's setup are drawn from a list kolu reads live: the
 *  harnesses this kolu carries, and the models a harness offers on the work's
 *  host. The second of those is routinely dozens of ids, and a row of ninety
 *  chips is not a list a person reads — so the same component that draws four
 *  options draws ninety as the few this person has used before, a box that
 *  searches all of them, and a line that unfolds the rest
 *  ({@link optionsShown}). Nothing else about a question changes with its
 *  length.
 *
 *  Searching is a plain case-insensitive contains over the value, the note
 *  beside it and the description under it, the reading
 *  {@link AgentsProfileList}'s add-field already uses
 *  for its suggestions. It is NOT the palette's ranking: these options are a
 *  closed list a person is looking AT, and a ranked reorder would move the
 *  thing they were reaching for.
 *
 *  Each option is drawn by {@link AskChip}, with its description under its
 *  name; a list in which any option has one is drawn one option per row.
 */

import { Option } from "effect";
import { type Component, createMemo, createSignal, For, Show } from "solid-js";
import { sameEach, sameFields } from "../sameItems";
import AskChip, { askChipListClass } from "./AskChip";

/** One option as the list draws it. */
export interface AskOption {
  /** What answering with it sends, verbatim. */
  readonly value: string;
  /** How it is otherwise known — a harness's title (`Claude Code` beside
   *  `claude`); `""` for an option that is its own name. */
  readonly note: string;
  /** What picking it means, drawn under it; `""` for an option that came
   *  with no description. */
  readonly description: string;
}

/** AN OPTION THAT IS ITS OWN NAME — the one way to make an option with no
 *  note beside it: a model id, one of kolu's own words, an option a work's
 *  asker offered. It says what picking it means when it is given the line,
 *  and nothing more when it is not. */
export const askOption = (value: string, description = ""): AskOption => ({
  value,
  note: "",
  description,
});

/** THE DEFAULT IS DRAWN FIRST. What this person chose last time leads the
 *  list wherever it is drawn, so the thing already selected is also the thing
 *  under their eyes; the rest keep the order they came in. A value that is
 *  not among them (nothing remembered, or a model this host no longer lists)
 *  leaves the list exactly as it was. */
export function defaultFirst(
  options: ReadonlyArray<AskOption>,
  value: Option.Option<string>,
): ReadonlyArray<AskOption> {
  const want = Option.getOrUndefined(value);
  if (want === undefined) return options;
  const first = options.find((one) => one.value === want);
  if (first === undefined) return options;
  return [first, ...options.filter((one) => one !== first)];
}

/** More options than this and the list gets a box to search it and rests on
 *  what was used before — about where a row of chips stops being something
 *  read at a glance. */
export const OPTION_SEARCH_FROM = 8;

/** The options whose value, note or description contains `text`, any case. */
function matching(
  options: ReadonlyArray<AskOption>,
  text: string,
): ReadonlyArray<AskOption> {
  const needle = text.trim().toLowerCase();
  return options.filter(
    (one) =>
      one.value.toLowerCase().includes(needle) ||
      one.note.toLowerCase().includes(needle) ||
      one.description.toLowerCase().includes(needle),
  );
}

/** What one list draws, and how many of its options that leaves out. */
export interface ShownOptions {
  readonly shown: ReadonlyArray<AskOption>;
  readonly hidden: number;
}

/** WHAT A LIST DRAWS, and how many of its options that leaves out.
 *
 *  - A short list is drawn whole.
 *  - A search draws what matches in the WHOLE list.
 *  - Unfolded, a long list is drawn whole.
 *  - At rest, a long list draws what this person used before and what is
 *    picked now (so a model picked from a search stays under their eyes once
 *    the box is cleared), in the list's own order — which leads with the last
 *    one chosen ({@link defaultFirst}). Nothing used before draws nothing:
 *    the head of an alphabetical list is not a recommendation.
 *
 *  `hidden` counts what the rest state leaves out; it is 0 wherever the whole
 *  list, or a search of it, is drawn. */
export function optionsShown(list: {
  readonly options: ReadonlyArray<AskOption>;
  readonly usedBefore: ReadonlyArray<string>;
  readonly picked: (value: string) => boolean;
  readonly search: string;
  readonly unfolded: boolean;
}): ShownOptions {
  if (list.options.length <= OPTION_SEARCH_FROM)
    return { shown: list.options, hidden: 0 };
  if (list.search.trim() !== "")
    return { shown: matching(list.options, list.search), hidden: 0 };
  if (list.unfolded) return { shown: list.options, hidden: 0 };
  const used = new Set(list.usedBefore);
  const shown = list.options.filter(
    (one) => used.has(one.value) || list.picked(one.value),
  );
  return { shown, hidden: list.options.length - shown.length };
}

/** TWO READINGS OF THE LIST THAT DRAW THE SAME CHIPS — each option by what
 *  it says rather than by reference, because a question's options are minted
 *  afresh every time the question is read ({@link askOption}), and the same
 *  number left out. What the gate this gives {@link optionsShown}'s memo
 *  keeps is the chips themselves: a pick, or a work that moved, redraws
 *  nothing while the list on screen is the list that was there. */
const sameShown = sameEach<AskOption>(sameFields);
const sameView = (a: ShownOptions, b: ShownOptions): boolean =>
  a.hidden === b.hidden && sameShown(a.shown, b.shown);

const BOX_CLASS =
  "mt-1.5 w-full rounded-md border border-edge-bright bg-surface-0 px-2 py-1 text-fg outline-none focus:border-accent";

const LINK_CLASS =
  "cursor-pointer text-accent underline-offset-2 hover:underline";

const AskOptions: Component<{
  /** The decision these answer — every test id below carries it, so two
   *  questions open at once are told apart by the field and not by order. */
  field: string;
  options: ReadonlyArray<AskOption>;
  /** What this person answered this question with before, most recent
   *  first — what a long list rests on ({@link optionsShown}). */
  usedBefore: ReadonlyArray<string>;
  picked: (value: string) => boolean;
  onPick: (value: string) => void;
  /** What the box searches ("models", "harnesses"). */
  searchLabel: string;
}> = (props) => {
  const [text, setText] = createSignal("");
  const [unfolded, setUnfolded] = createSignal(false);
  /** Read by the list and by the two lines under it — GATED on what it
   *  draws: a question read again hands over options minted afresh around
   *  the same values, and a pick re-runs the fold (the rest state draws what
   *  is picked now) without changing which chips are on screen. */
  const view = createMemo(
    () =>
      optionsShown({
        options: props.options,
        usedBefore: props.usedBefore,
        picked: props.picked,
        search: text(),
        unfolded: unfolded(),
      }),
    { equals: sameView },
  );
  const long = () => props.options.length > OPTION_SEARCH_FROM;
  return (
    <>
      <Show when={long()}>
        <input
          type="text"
          data-testid="conductor-ask-search"
          data-field={props.field}
          placeholder={`Search ${props.searchLabel}`}
          value={text()}
          class={BOX_CLASS}
          onInput={(event) => setText(event.currentTarget.value)}
        />
      </Show>
      <Show when={view().shown.length > 0}>
        {/* ONE PER ROW when any option of the QUESTION says what it means,
            whichever of them a search or the rest state is drawing. */}
        <div
          class={askChipListClass(props.options.map((one) => one.description))}
        >
          {/* KEYED ON THE OPTION'S VALUE, which is its identity: the chips
              survive a list handed over again, so a press lands on the
              button it was aimed at and focus stays where it was. */}
          <For each={view().shown} keyed={(one) => one.value}>
            {(option) => (
              <AskChip
                field={props.field}
                value={option().value}
                label={option().value}
                note={option().note}
                description={option().description}
                active={props.picked(option().value)}
                onPick={() => props.onPick(option().value)}
              />
            )}
          </For>
        </div>
      </Show>
      {/* THE REST OF A LONG LIST, said in one line: how many more, and the
          two ways to them. Folds back the same way once unfolded. */}
      <Show
        when={
          long() && text().trim() === "" && (unfolded() || view().hidden > 0)
        }
      >
        <p
          data-testid="conductor-ask-more"
          data-field={props.field}
          data-hidden={view().hidden}
          class="mt-1.5 m-0 font-mono text-[0.62rem] text-fg-3"
        >
          <Show
            when={unfolded()}
            fallback={
              <>
                {view().hidden} more · search, or{" "}
                <button
                  type="button"
                  data-testid="conductor-ask-all"
                  data-field={props.field}
                  aria-expanded="false"
                  class={LINK_CLASS}
                  onClick={() => setUnfolded(true)}
                >
                  show all
                </button>
              </>
            }
          >
            <button
              type="button"
              data-testid="conductor-ask-all"
              data-field={props.field}
              aria-expanded="true"
              class={LINK_CLASS}
              onClick={() => setUnfolded(false)}
            >
              show fewer
            </button>
          </Show>
        </p>
      </Show>
      <Show when={text().trim() !== "" && view().shown.length === 0}>
        <p
          data-testid="conductor-ask-nomatch"
          class="mt-1.5 m-0 font-mono text-[0.62rem] text-fg-3"
        >
          Nothing here matches “{text()}”.
        </p>
      </Show>
    </>
  );
};

export default AskOptions;
export { AskOptions };

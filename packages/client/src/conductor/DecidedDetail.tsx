/** THE WHOLE RECORD OF ONE DECISION MADE FOR THE HUMAN — the question it
 *  answered, every option with the picked ones marked and what each one meant
 *  under it, when it was read back,
 *  and the line that says this decision made kolu hand the work's pull
 *  request over on green.
 *
 *  Two faces draw it: a work's own card, where the record opens under the row
 *  it belongs to, and the works board's desk, where it is the selected
 *  decision's body. The wrapper belongs to the face — what it says belongs
 *  here, once. */

import { type MadeForYou, optionDescription } from "kolu-work";
import { type Component, For, Show } from "solid-js";
import { useShownClock } from "../ui/shown";
import { whenOf } from "./workReadings";

/** ONE OPTION, as the record marks it. A component rather than a row built in
 *  the mapping callback: the pick is read in JSX, where it is tracked, and
 *  the list itself walks the option STRINGS the decision holds — one value
 *  per option, so a redraw keeps the rows it had instead of minting new ones.
 *  (A list of freshly built `{option, picked}` objects trips Solid's
 *  `UNSTABLE_LIST_IDENTITY` on the development runtime, which the e2e lane
 *  fails on.) */
const DecidedOption: Component<{
  readonly item: MadeForYou;
  readonly option: string;
}> = (props) => {
  const picked = (): boolean => props.item.picked.includes(props.option);
  return (
    <li class={["text-[0.68rem]", picked() ? "text-fg" : "text-fg-2"]}>
      {picked() ? "● " : "○ "}
      {props.option}
      <Show when={picked()}>
        <span class="text-[0.58rem] text-fg-3">
          {" — picked by the Conductor"}
        </span>
      </Show>
      {/* WHAT THE OPTION MEANT, under it — for the one picked and for the
          ones that were not, which is what was turned down. */}
      <Show when={optionDescription(props.item.descriptions, props.option)}>
        {(words) => (
          <span
            data-testid="decided-option-description"
            class="block pl-[1.1em] text-[0.62rem] leading-snug text-fg-2"
          >
            {words()}
          </span>
        )}
      </Show>
    </li>
  );
};

const DecidedDetail: Component<{ readonly item: MadeForYou }> = (props) => {
  // "TODAY", "YESTERDAY" AND A WEEKDAY need a clock, and the one the board's
  // clocks read moves once a minute.
  const now = useShownClock();
  const when = (at: string): string => whenOf(at, new Date(now()));
  return (
    <>
      <p class="m-0 text-[0.7rem] text-fg-2">{props.item.question}</p>
      <ul class="m-0 mt-1.5 list-none p-0">
        <For each={props.item.options}>
          {(option) => <DecidedOption item={props.item} option={option} />}
        </For>
      </ul>
      <Show when={props.item.read.kind === "read" ? props.item.read : null}>
        {(read) => (
          <p class="m-0 mt-1.5 text-[0.62rem] text-fg-3">
            Read at {when(read().at)}
          </p>
        )}
      </Show>
      <Show when={props.item.handedOver}>
        <p class="m-0 mt-1.5 text-[0.62rem] text-fg-3">
          Because of this, kolu set the work to hand over on green: its pull
          request waits for you to merge.
        </p>
      </Show>
    </>
  );
};

export default DecidedDetail;

/** THE WHOLE RECORD OF ONE DECISION MADE FOR THE HUMAN — the question it
 *  answered, every option with the picked ones marked, when it was read back,
 *  and the line that says this decision made kolu hand the work's pull
 *  request over on green.
 *
 *  Two faces draw it: a work's own card, where the record opens under the row
 *  it belongs to, and the works board's desk, where it is the selected
 *  decision's body. The wrapper belongs to the face — what it says belongs
 *  here, once.
 */

import type { MadeForYou } from "kolu-work";
import { type Component, createMemo, For, Show } from "solid-js";
import { useShownClock } from "../ui/shown";
import { whenOf } from "./workReadings";

const DecidedDetail: Component<{ readonly item: MadeForYou }> = (props) => {
  // "TODAY", "YESTERDAY" AND A WEEKDAY need a clock, and the one the board's
  // clocks read moves once a minute.
  const now = useShownClock();
  const when = (at: string): string => whenOf(at, new Date(now()));
  /** THE OPTIONS WITH THE PICK ALREADY READ, in one tracked derivation: a
   *  row's options are read in a mapping callback, where reading the item
   *  again would be a read outside the tracker. */
  const options = createMemo(() =>
    props.item.options.map((option) => ({
      option,
      picked: props.item.picked.includes(option),
    })),
  );
  return (
    <>
      <p class="m-0 text-[0.7rem] text-fg-2">{props.item.question}</p>
      <ul class="m-0 mt-1.5 list-none p-0">
        <For each={options()}>
          {(one) => {
            return (
              <li
                class={["text-[0.68rem]", one.picked ? "text-fg" : "text-fg-2"]}
              >
                {one.picked ? "● " : "○ "}
                {one.option}
                <Show when={one.picked}>
                  <span class="text-[0.58rem] text-fg-3">
                    {" — picked by the Conductor"}
                  </span>
                </Show>
              </li>
            );
          }}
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

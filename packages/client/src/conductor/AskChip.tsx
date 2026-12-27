/** ONE OPTION OF A QUESTION, pressable — and what it means, under its name.
 *
 *  Every form that offers options draws them here: the Conductor's own
 *  question in the chat (`ConductorAsk`, its choices and its Yes/No) and
 *  kolu's question about a piece of work on the card, in the chat and in the
 *  reader (`AskOptions`). So an option looks and answers the same wherever it
 *  is asked, and its markup and its class are written once.
 *
 *  AN OPTION SAYS WHAT IT MEANS. Its description is drawn on its own line
 *  under the label, always on screen: a form is read without the reply that
 *  introduced it, on a phone there is nothing to hover, and a person choosing
 *  between two words needs to know what each one does before pressing. The
 *  note beside the label is a different thing: how the option is otherwise
 *  known (a harness's title beside its name).
 *
 *  A LIST WITH DESCRIPTIONS IS READ DOWN, NOT ACROSS. A question with at least
 *  one described option lists its options one per row at full width
 *  ({@link askChipListClass}), so a description has the width to wrap in and
 *  the options line up. A question with none keeps its wrapping chips.
 *
 *  The SELECTED state is layered on through the `class` object, so the shape
 *  of a chip is written once and only the two colours branch. */

import { type Component, Show } from "solid-js";

/** HOW THE OPTIONS OF ONE QUESTION ARE LAID OUT, from the descriptions their
 *  chips are handed (`""` for an option that has none): one per row when any
 *  of them says something, wrapping chips when none does. The one statement
 *  of that rule, for every form that draws options. */
export const askChipListClass = (
  descriptions: ReadonlyArray<string>,
): string =>
  descriptions.some((description) => description !== "")
    ? "mt-1.5 flex flex-col gap-1.5"
    : "mt-1.5 flex flex-wrap gap-1.5";

const AskChip: Component<{
  /** The question this option answers. Every option carries it, so two
   *  questions open at once are told apart by the field and not by order. */
  field: string;
  /** What answering with it sends, verbatim. */
  value: string;
  /** What it is called on screen. */
  label: string;
  /** How it is otherwise known, drawn beside the label; `""` for none. */
  note: string;
  /** What picking it means, drawn under the label; `""` for none. */
  description: string;
  /** Whether it reads as the answer. */
  active: boolean;
  onPick: () => void;
  /** Keyboard focus arriving on and leaving the option, for a form that
   *  shows something about the option a person is on before they pick. */
  onFocus?: () => void;
  onBlur?: () => void;
}> = (props) => (
  <button
    type="button"
    data-testid="conductor-ask-option"
    data-field={props.field}
    data-value={props.value}
    data-active={props.active ? "" : undefined}
    class={[
      "rounded-md border px-2.5 py-1 text-left text-fg cursor-pointer",
      {
        "border-accent bg-accent/15": props.active,
        "border-edge-bright bg-surface-2": !props.active,
      },
    ]}
    onClick={() => props.onPick()}
    onFocus={() => props.onFocus?.()}
    onBlur={() => props.onBlur?.()}
  >
    {props.label}
    <Show when={props.note !== ""}>
      <span class="ml-1.5 text-fg-3">{props.note}</span>
    </Show>
    <Show when={props.description !== ""}>
      <span
        data-testid="conductor-ask-option-description"
        class="mt-0.5 block text-[0.72rem] leading-snug text-fg-2 break-words"
      >
        {props.description}
      </span>
    </Show>
  </button>
);

export default AskChip;

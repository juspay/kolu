/** ONE QUESTION IN A FORM, WHEREVER IT IS ASKED — the question's own words
 *  at full contrast, an optional hint under them, a divider above every
 *  question but the first, and the controls that answer it inside the same
 *  block.
 *
 *  Two forms ask a person something: the Conductor's own question in the chat
 *  (`ConductorAsk`) and kolu's question about a piece of work, drawn on the
 *  card, in the chat and in the reader (`WorkQuestion`). They hold different
 *  things — a schema field's label and hint, a decision's question — but the
 *  block a person reads is one, so it is drawn here once. A question is not a
 *  label: it is set in the body face, in the case it was written, and it is
 *  the most legible thing in its block. The divider is what tells two
 *  questions apart when one form carries both. */

import type { JSX } from "@solidjs/web";
import { type Component, Show } from "solid-js";

const QuestionBlock: Component<{
  /** The words the person is answering. Absent for a field the agent sent
   *  without one; the hint and controls still stand. */
  readonly question?: string | null;
  /** A sentence of help, set under the question rather than beside its
   *  controls. */
  readonly hint?: string | null;
  /** Whether this is the form's first question: only the later ones get a
   *  divider above them. */
  readonly first: boolean;
  /** The decision this question belongs to, where a face names it (the work
   *  form's tests and its record do). */
  readonly decision?: string;
  readonly children: JSX.Element;
}> = (props) => (
  <>
    <Show when={!props.first}>
      <div class="mt-3 border-t border-alert/25" aria-hidden="true" />
    </Show>
    <fieldset
      data-decision={props.decision}
      class="m-0 mt-2 min-w-0 border-0 p-0"
    >
      <Show when={props.question}>
        {(words) => (
          <legend class="m-0 p-0 text-[0.82rem] font-medium leading-snug text-fg">
            {words()}
          </legend>
        )}
      </Show>
      <Show when={props.hint}>
        {(words) => (
          <p class="m-0 mt-0.5 text-[0.72rem] text-fg-2">{words()}</p>
        )}
      </Show>
      {props.children}
    </fieldset>
  </>
);

export default QuestionBlock;

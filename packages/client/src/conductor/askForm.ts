/** ONE ASK'S FORM, as the draft holds it — the keys a question keeps beside
 *  its own, the single-answer behaviour every face shares, and THE RULE THAT
 *  TELLS AN UNTOUCHED QUESTION FROM A CLEARED ONE.
 *
 *  WHY A DEFAULT AT ALL. A setup question opens with what this person chose
 *  last time on this host ({@link SetupMemory}), already selected, so that
 *  with nothing changed one press of Answer sends the whole setup. "Already
 *  selected" has to be the ANSWER and not a highlight: `answers()` reads the
 *  form through {@link draftOf}, so the default travels exactly as a pick
 *  does and nothing remembers a second kind of selection.
 *
 *  IT IS READ, NOT WRITTEN. The draft holds what a person did, and nothing
 *  else: a question with NO ENTRY is one nobody has touched, and an entry of
 *  no values is one they cleared on purpose. That distinction is the whole
 *  reason the default cannot be written into the draft — a write makes the
 *  two look alike a flush later, and the writer has to carry a mark saying
 *  which it was. Reading through the default keeps them apart for free.
 *
 *  THE DEFAULT IS DERIVED BY THE FORM, ONE ROW PER QUESTION. What this
 *  person may answer with here is a fact about the options drawn — and, for a
 *  model, about the harness answered beside it and what the host says that
 *  harness offers. Every reader of a default is inside the form that draws the
 *  question (its chips, its box, and its Answer button's fold), so the form
 *  derives it in the question's row and hands it to each reader as a value
 *  ({@link draftOf}). Nothing is lent out of the form: a reader never asks
 *  another form — least of all one being torn down in the same flush, whose
 *  props a `<Show>` has already let go of — and a form opens on its default in
 *  its first run rather than one pass later.
 *
 *  THE PICK IS SHARED; THE DEFAULT IS EACH FACE'S OWN. What a person chose is
 *  kept per ask in `./drafts`, so a form half-filled on the card and finished
 *  in the reader holds the same picks. Each face derives the default from the
 *  same inputs, so two faces of one ask open on the same value unless they
 *  have drawn different lists.
 */

import { Option } from "effect";
import type { Recalled } from "kolu-work";
import { type Accessor, createMemo } from "solid-js";
import { type AskOption, defaultFirst } from "./AskOptions";
import { askDraftEntry, dropAskFields, setAskDraft } from "./drafts";

/** The free-text half of a question, under its own key beside the decision's
 *  — `~` because a decision id is a uuid and never contains one. */
export const typedKey = (decision: string): string => `${decision}~typed`;

/** The default as values of the kind asked for: a default that was PICKED is
 *  the pick, one that was TYPED is the words in the box, and neither is the
 *  other. None when the question has no default to open on. */
const defaultValues = (
  standing: Option.Option<Recalled>,
  chosen: Recalled["chosen"],
): ReadonlyArray<string> =>
  Option.toArray(
    Option.map(
      Option.filter(standing, (one) => one.chosen === chosen),
      (one) => one.value,
    ),
  );

/** Two readings of a question's default that say the same thing — the gate a
 *  row's default memo closes with, since `SetupMemory.last` mints a fresh
 *  record per run. */
export const sameStanding = (
  a: Option.Option<Recalled> | undefined,
  b: Option.Option<Recalled> | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (Option.isNone(a) || Option.isNone(b))
    return Option.isNone(a) && Option.isNone(b);
  return a.value.value === b.value.value && a.value.chosen === b.value.chosen;
};

/** WHAT A QUESTION'S PICK IS: what this person chose in this form, or — while
 *  nobody has touched it — the default it opens on, which its form's row
 *  derives (`standing`). A field they CLEARED has an entry of no values, which
 *  is not untouched and is not defaulted. */
export function draftOf(
  ask: string,
  field: string,
  standing: Option.Option<Recalled>,
): ReadonlyArray<string> {
  return askDraftEntry(ask, field) ?? defaultValues(standing, "picked");
}

/** ... and the words in its box, the same way: a default that was typed goes
 *  back in the box, so it is sent as typed again. */
export function typedDraftOf(
  ask: string,
  field: string,
  standing: Option.Option<Recalled>,
): ReadonlyArray<string> {
  return (
    askDraftEntry(ask, typedKey(field)) ?? defaultValues(standing, "typed")
  );
}

/** An option pressed on a SINGLE-answer question: it keeps the one pressed
 *  last and empties the box beside it — the options and the box are two
 *  halves of one question. Both keys are written, so the question is touched
 *  whichever half the answer ends up in. */
export function pickOnly(ask: string, field: string, value: string): void {
  setAskDraft(ask, field, [value]);
  setAskDraft(ask, typedKey(field), []);
}

/** Words typed beside a single-answer question's options. The first character
 *  of an own answer drops the pick, as you watch. */
export function typeOnly(ask: string, field: string, text: string): void {
  setAskDraft(ask, typedKey(field), text === "" ? [] : [text]);
  if (text !== "") setAskDraft(ask, field, []);
}

/** A QUESTION'S CHIPS, DEFAULT FIRST: the default leads the options drawn
 *  ({@link defaultFirst}), the same default its draft is read through
 *  ({@link draftOf}). A standing answer of NONE is a question with no default
 *  to open on — the options have not arrived, or there is no memory behind
 *  it — and it reads as untouched until somebody touches it. */
export function askChips(
  options: () => ReadonlyArray<AskOption>,
  standing: Accessor<Option.Option<Recalled>>,
): Accessor<ReadonlyArray<AskOption>> {
  return createMemo(
    () =>
      defaultFirst(
        options(),
        Option.map(standing(), (one) => one.value),
      ),
    { name: "askChips" },
  );
}

/** THE QUESTIONS WHOSE DRAFT IS NO LONGER ANYBODY'S UNSENT TEXT — the ones
 *  the record TOOK, and the model question whose harness has just changed
 *  under it. Both of a question's keys go together (its pick and its words),
 *  which is why the spelling of them lives here rather than at the form that
 *  sends.
 *
 *  A question the record did not take keeps everything: a person who filled
 *  in three of four questions and pressed Answer still has the fourth in
 *  front of them, with whatever they had started typing in it. A question
 *  emptied this way is UNTOUCHED again, so it opens on whatever it now
 *  defaults to. */
export function forgetAskFields(
  ask: string,
  fields: ReadonlyArray<string>,
): void {
  dropAskFields(
    ask,
    fields.flatMap((field) => [field, typedKey(field)]),
  );
}

/** WHICH OPTION'S PREVIEW A QUESTION SHOWS, as one pure rule — the same rule
 *  olai's chat draws by.
 *
 *  An option may carry a preview: a mockup, a snippet, a comparison the agent
 *  wrote to show what picking it means (`AskChoice.preview`). A question shows
 *  ONE of them, under its options:
 *
 *   1. the option that has keyboard focus — looking before picking;
 *   2. else the one picked last — what you chose;
 *   3. else the first option that has a preview — so a question that has
 *      previews shows one before anything is touched.
 *
 *  If the option that rule lands on has no preview, nothing is shown: a box
 *  showing another option's preview beside the one you are on would be read
 *  as this one's. Only `choice` and `choices` questions have options to
 *  preview, and one none of whose options has a preview draws as it always
 *  did. */

import type { AskChoice, AskField } from "kolu-common/conductor";

/** The preview a question shows: which option, its name, and the text as the
 *  agent wrote it. */
export interface AskPreview {
  readonly value: string;
  readonly label: string;
  readonly text: string;
}

export const askPreview = (
  field: AskField,
  picked: ReadonlyArray<string>,
  focused: string | null,
): AskPreview | null => {
  if (field.kind !== "choice" && field.kind !== "choices") return null;
  const choiceOf = (value: string | null | undefined): AskChoice | undefined =>
    value == null
      ? undefined
      : field.choices.find((choice) => choice.value === value);
  const shown =
    choiceOf(focused) ??
    choiceOf(picked.at(-1)) ??
    field.choices.find((choice) => choice.preview !== null);
  return shown === undefined || shown.preview === null
    ? null
    : { value: shown.value, label: shown.label, text: shown.preview };
};

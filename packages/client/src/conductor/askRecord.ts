/** AN ANSWERED QUESTION, READ BACK — the one reading shared by the card and
 *  the clipboard.
 *
 *  A question that has been answered is still a question: what a person wants
 *  to see a day later is *what was asked* and *what they said*, and a card
 *  that collapses to the bare word `answered` has thrown both away. The row
 *  already carries everything needed to say it — the fields the agent sent and
 *  the values that went back ({@link ConductorAskRow}'s `ask.outcome.answers`,
 *  kept since the conversation was first written to disk) — so this is a
 *  reading rather than a new fact on the wire.
 *
 *  Pure, and its own module, because TWO things draw it: the settled card
 *  ({@link ./ConductorAsk.tsx}) and `Copy transcript`
 *  ({@link ./transcript.ts}). A clipboard cannot reach into a component, and a
 *  transcript that said something different from the screen would be the kind
 *  of disagreement nobody notices until they paste it into an issue.
 *
 *  VALUES ARE SHOWN AS THEY WERE PICKED, not as they travel: an answer is
 *  always strings on the wire ({@link AskAnswer}), so `30` is what the browser
 *  sent for a chip labelled `30 days` and `true` is what it sent for `Yes`.
 *  The label the person actually pressed is in the field's own `choices`, and
 *  that is what a record of the conversation has to say back. */

import {
  type AskAnswer,
  type AskField,
  type ConductorAskRow,
  YES_NO,
} from "kolu-common/conductor";

/** One question, with what was said to it. `answer` is `null` when nothing was
 *  recorded for it — a field left alone, a declined form, or a card settled
 *  before answers were kept at all. The question is still listed: that it went
 *  unanswered is part of the record. */
export interface AskRecordLine {
  readonly key: string;
  readonly question: string;
  readonly answer: string | null;
}

/** Several picks (a multi-select, or a choice plus its "Other" box) on one
 *  line. The same separator the panel uses between facts elsewhere. */
const JOIN = " · ";

/** The fields that are questions in their own right — an `attachedTo` field is
 *  the free-text "other" for the one it names and belongs inside that
 *  question's block, never as a question of its own. */
export const askQuestions = (row: ConductorAskRow): ReadonlyArray<AskField> =>
  row.ask.fields.filter((field) => field.attachedTo === null);

/**
 * THE ASK'S OWN SENTENCE, when it is worth printing, else `null`.
 *
 * It is withheld in one case only: there is at least one question and EVERY
 * question carries its own sentence (its `hint`). In every other case it is
 * the row's text.
 *
 * The reason is the two shapes the Claude Code adapter sends an
 * `AskUserQuestion` in (`askUserQuestionsToCreateRequest`):
 *   - ONE question: its sentence is the form's message, and its field carries
 *     only the header as its label, with no hint. The message IS the
 *     question, so a form that dropped it would show a one-word header over a
 *     row of options and never say what was asked.
 *   - SEVERAL questions: each field carries its header as its label and its
 *     own sentence as its hint, and the message is the adapter's filler,
 *     `Please answer the following questions.`. Every question is already
 *     said in its own block, so the filler is noise above them.
 * An ask with no fields at all (a permission request, a sign-in link) has
 * nothing but its message, and a field with neither label nor hint has
 * nothing but the message to be asked by. Both print it.
 */
export const askLead = (row: ConductorAskRow): string | null => {
  const questions = askQuestions(row);
  return questions.length > 0 && questions.every((field) => field.hint !== null)
    ? null
    : row.text;
};

/** What to call one question on its line. Its label (the header the agent
 *  gave it), or — for a single unlabelled field, whose only words are the
 *  ask's message — that message. A key is the last resort rather than the
 *  first: `question_0` says nothing. */
const questionText = (
  row: ConductorAskRow,
  field: AskField,
  questions: ReadonlyArray<AskField>,
): string => {
  if (field.label !== null) return field.label;
  return questions.length === 1 ? row.text : field.key;
};

/** One value as it was offered. A chip's label for a choice, `Yes`/`No` for a
 *  boolean, and the typed characters for everything else — a text box's answer
 *  is already what was written. */
const valueText = (field: AskField, value: string): string => {
  const choice = field.choices.find((one) => one.value === value);
  if (choice !== undefined) return choice.label;
  if (field.kind === "boolean") {
    if (value === YES_NO.yes) return "Yes";
    if (value === YES_NO.no) return "No";
  }
  return value;
};

/** Every value recorded for one key, in the order they were sent. */
const valuesFor = (
  answers: ReadonlyArray<AskAnswer>,
  key: string,
): ReadonlyArray<string> =>
  answers.filter((answer) => answer.key === key).flatMap((one) => one.values);

/**
 * The ask as a record: each question, with the answer on its line.
 *
 * The "Other" box's text joins the question it was attached to rather than
 * appearing as a line of its own, because that is how it was asked and how it
 * was answered — one question, a pick and the words beside it
 * (`Implementor — omp · anthropic/claude-opus-5-5`).
 *
 * Works on an UNSETTLED row too (every answer `null`), so the clipboard can
 * carry a question still waiting without a second shape for it.
 */
export const askRecord = (
  row: ConductorAskRow,
): ReadonlyArray<AskRecordLine> => {
  const answers = row.ask.outcome?.answers ?? [];
  const questions = askQuestions(row);
  return questions.map((field) => {
    const other = row.ask.fields.find((one) => one.attachedTo === field.key);
    const values = [
      ...valuesFor(answers, field.key).map((value) => valueText(field, value)),
      ...(other === undefined
        ? []
        : valuesFor(answers, other.key).map((value) =>
            valueText(other, value),
          )),
    ];
    return {
      key: field.key,
      question: questionText(row, field, questions),
      answer: values.length === 0 ? null : values.join(JOIN),
    };
  });
};

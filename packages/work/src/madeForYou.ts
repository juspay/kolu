/**
 * WHAT WAS DECIDED FOR THE HUMAN — the decisions made in their place, as a
 * list: one item for every question the Conductor answered itself while they
 * were away, with what it picked, why, and whether they have read it back.
 *
 * The one meaning: a choice about a work that somebody other than the human
 * made, which would have been theirs. Today there is one source — a question
 * about the work the Conductor answered while they were away (`from: "away"`
 * in the record) — and a call an agent makes without a question is a note,
 * which nothing reads to decide anything, so it is not an item.
 *
 * It is the ONE reading every face takes: the "Decided for you" group on the
 * works board, the section on the work's own card, the line before a merge,
 * the quiet count on the tab and the phone's, and the notice on the human's
 * return. No face filters decisions on its own, so none can list a different
 * thing — and nothing here grades an item: every one is listed.
 *
 * The human's read mark rides on the decision itself, at its source
 * (`./schema.ts`'s `ReadSchema`), so every device reads the one value off
 * the work and only the human ever sets it. Decisions saved before kolu kept
 * the mark start unread (the 1.70.0 rung).
 */

import { Option } from "effect";
import type { WorkRow } from "./folds.ts";
import { isOwnDecision, questionLabel, type OwnDecision } from "./readings.ts";
import type { Outcome, Read, Work, WorkId } from "./schema.ts";

/** One thing decided for the human. */
export interface MadeForYou {
  /** The item's identity — the work and the decision. JSON, so no part can be
   *  read as the boundary of another. */
  readonly key: string;
  /** The id the work is filed under. */
  readonly work: WorkId;
  /** The work's title. */
  readonly title: string;
  /** The decision's id in the work, as the record keeps it. */
  readonly decision: string;
  /** HOW THE WORK STANDS, so a face never reads the work again for it: in
   *  progress, or the outcome it ended with. */
  readonly stands: MadeForYouStanding;
  /** When the decision was made. */
  readonly at: string;
  /** The question's short header, or the question when it was given none. */
  readonly label: string;
  /** The whole question that was asked. */
  readonly question: string;
  /** The options it offered. */
  readonly options: ReadonlyArray<string>;
  /** What was picked, AS PICKED — a face joins them in the words it says
   *  them with, and marks its options against this list. */
  readonly picked: ReadonlyArray<string>;
  /** Why — none when the Conductor gave no reason. */
  readonly because: Option.Option<string>;
  /** Whether the human has read it back. */
  readonly read: Read;
  /** Whether the work holds the `on-green` hand-over kolu wrote because of
   *  this decision, so its pull request waits for the human to merge. */
  readonly handedOver: boolean;
}

/** HOW THE WORK AN ITEM IS ON STANDS — a sum, so no face needs a fallback
 *  word for one it could not read. */
export type MadeForYouStanding =
  | { readonly kind: "open" }
  | { readonly kind: "ended"; readonly outcome: Outcome };

/** WHAT WAS SAID, read in one place and total over its three arms: the picks,
 *  or the words typed when there were no options to pick, and — only when
 *  both were given — the words as the reason. */
const itemOf = (id: WorkId, record: Work, one: OwnDecision): MadeForYou => {
  // WHAT WAS SAID, read in one place and total over its three arms: the
  // picks, or the words typed when there were no options to pick, and —
  // only when both were given — the words as the reason.
  const said = one.answer.said;
  return {
    key: JSON.stringify([id, one.id]),
    work: id,
    title: record.title,
    decision: one.id,
    stands:
      record.state.kind === "ended"
        ? { kind: "ended", outcome: record.state.outcome }
        : { kind: "open" },
    at: one.at,
    label: questionLabel(one),
    question: one.question,
    options: one.options,
    picked: said.kind === "typed" ? [said.text] : [...said.picked],
    because:
      said.kind === "picked-and-typed" ? Option.some(said.text) : Option.none(),
    read: one.answer.read,
    handedOver: record.decisions.some(
      (decision) =>
        decision.topic === "setup" &&
        decision.key === "on-green" &&
        decision.kind === "settled" &&
        decision.answer.how === "answered" &&
        decision.answer.from === "away" &&
        decision.id === `${one.id}:on-green`,
    ),
  };
};

/** THE ONE WORK'S DECISIONS MADE FOR THE HUMAN, in the record's order. */
export const madeForYouOf = (
  id: WorkId,
  record: Work,
): ReadonlyArray<MadeForYou> =>
  record.decisions.filter(isOwnDecision).map((one) => itemOf(id, record, one));

/** EVERY DECISION MADE FOR THE HUMAN, across the works given, oldest first. */
export const madeForYou = (
  works: ReadonlyArray<WorkRow>,
): ReadonlyArray<MadeForYou> =>
  works
    .flatMap(([id, record]) => madeForYouOf(id, record))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

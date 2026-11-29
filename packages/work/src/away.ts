/**
 * A QUESTION ABOUT THE WORK, PUT WHILE THE HUMAN IS AWAY — the one door, as a
 * pure function of the record.
 *
 * Every question carries a {@link WhenAway}. While the human is away, one
 * that says `decide` is written down as the Conductor's own decision
 * ({@link decideOwn}) under an ask of its own, and nobody is asked; one that
 * says `hold` is asked as always. Three guards are kolu's, whatever the asker
 * says:
 *
 *  - only an offered option is recorded: the caller refuses a call with any
 *    {@link whenAwayFaults}, whether or not the human is away, before it
 *    gets here;
 *  - at most {@link AWAY_DECISIONS_PER_WORK} own decisions per work per Away
 *    period — the next is held as `spend`;
 *  - a work the Conductor decided anything on no longer merges by itself:
 *    an `on-green` that reads `merge` is answered `hand-over`
 *    ({@link handOverOnGreen}).
 *
 * Its own module rather than `./record.ts` because it reads what to do on
 * green (`./waterfall.ts`), which itself reads `./record.ts`.
 */

import { Option } from "effect";
import { ownDecisionsSince, questionLabel } from "./readings.ts";
import {
  type AboutWorkQuestion,
  askQuestions,
  decideOwn,
  handOverOnGreen,
} from "./record.ts";
import { AWAY_DECISIONS_PER_WORK, type AwayHold, type Work } from "./schema.ts";
import { onGreenOf } from "./waterfall.ts";

/** WHAT PUTTING QUESTIONS ABOUT A WORK CAME TO — the answer of the one door,
 *  read off what it recorded, as `SetupReading` is `work_open`'s. Every face
 *  takes it from here: the host answers it, `work_ask` renders it.
 *
 *  - `here` — the human is here: every question was asked, under `ask`;
 *  - `away` — each question the Conductor could decide is its own decision,
 *    under an ask of its own; the rest were held for the human under `ask`
 *    (none when nothing was held); `bound` marks a question held as `spend`
 *    because the work already holds {@link AWAY_DECISIONS_PER_WORK} of its
 *    decisions; `handedOver` says this call turned `onGreen` to
 *    `hand-over`. Each question is named by its {@link questionLabel}. */
export type WorkAsked =
  | { readonly kind: "here"; readonly ask: string }
  | {
      readonly kind: "away";
      readonly ask: Option.Option<string>;
      readonly decided: ReadonlyArray<{
        readonly ask: string;
        readonly header: string;
        readonly picked: ReadonlyArray<string>;
      }>;
      readonly held: ReadonlyArray<{
        readonly header: string;
        readonly why: AwayHold;
        readonly bound: boolean;
      }>;
      readonly handedOver: boolean;
    };

/** WHAT THE DOOR DID: the work it became, the questions it held for the
 *  human (asked under `ask`, as one ordinary ask — what the chat says), and
 *  what the call came to. */
export interface AwayPut {
  readonly work: Work;
  readonly held: ReadonlyArray<AboutWorkQuestion>;
  readonly asked: Extract<WorkAsked, { readonly kind: "away" }>;
}

/** QUESTIONS ABOUT THE WORK, PUT WHILE THE HUMAN IS AWAY since `since`.
 *  `ask` is the id the held questions are asked under, when any are. The
 *  caller has checked every `whenAway` ({@link whenAwayFaults}). */
export const askWhileAway = (
  work: Work,
  asked: {
    readonly ask: string;
    readonly questions: ReadonlyArray<AboutWorkQuestion>;
    readonly since: string;
    readonly at: string;
  },
): AwayPut => {
  const { at } = asked;
  let next = work;
  let made = ownDecisionsSince(work, asked.since).length;
  let handedOver = false;
  const decided: Array<AwayPut["asked"]["decided"][number]> = [];
  const held: Array<AboutWorkQuestion> = [];
  const holds: Array<AwayPut["asked"]["held"][number]> = [];
  const hold = (question: AboutWorkQuestion, why: AwayHold, bound: boolean) => {
    held.push(question);
    holds.push({ header: questionLabel(question), why, bound });
  };
  for (const question of asked.questions) {
    const when = question.whenAway;
    if (when.kind === "hold") {
      hold(question, when.why, false);
      continue;
    }
    if (made >= AWAY_DECISIONS_PER_WORK) {
      hold(question, "spend", true);
      continue;
    }
    // ONE ASK PER DECIDED QUESTION, so its `answered` event closes nothing
    // anybody is still being asked.
    const ask = `away:${question.id}`;
    next = decideOwn(next, {
      question,
      ask,
      at,
      picked: when.picked,
      because: when.because,
    });
    made += 1;
    decided.push({ ask, header: questionLabel(question), picked: when.picked });
    if (Option.exists(onGreenOf(next), (value) => value === "merge")) {
      next = handOverOnGreen(next, {
        id: `${question.id}:on-green`,
        ask: `away:on-green:${question.id}`,
        at,
      });
      handedOver = true;
    }
  }
  if (held.length > 0)
    next = askQuestions(next, { ask: asked.ask, questions: held, at });
  return {
    work: next,
    held,
    asked: {
      kind: "away",
      ask: held.length > 0 ? Option.some(asked.ask) : Option.none(),
      decided,
      held: holds,
      handedOver,
    },
  };
};

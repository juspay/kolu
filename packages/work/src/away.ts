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
 *  - only an offered option is recorded ({@link whenAwayFaults}): a call with
 *    one fault records nothing;
 *  - at most {@link AWAY_DECISIONS_PER_WORK} own decisions per work per Away
 *    period — the next is held as `spend`;
 *  - a work the Conductor decided anything on no longer merges by itself:
 *    an `on-green` that reads `merge` is answered `hand-over`
 *    ({@link handOverOnGreen}).
 *
 * Its own module rather than `./record.ts` because it reads what to do on
 * green (`./waterfall.ts`), which itself reads `./record.ts`.
 */

import { Array as Arr, Option } from "effect";
import { ownDecisionsSince, questionLabel } from "./readings.ts";
import {
  type AboutWorkQuestion,
  askQuestions,
  decideOwn,
  handOverOnGreen,
  type WhenAwayFault,
  whenAwayFaults,
} from "./record.ts";
import { AWAY_DECISIONS_PER_WORK, type AwayHold, type Work } from "./schema.ts";
import { onGreenOf } from "./waterfall.ts";

/** A question the Conductor decided itself, and the ask it was recorded as. */
export interface AwayDecided {
  readonly question: AboutWorkQuestion;
  readonly ask: string;
  readonly picked: Arr.NonEmptyReadonlyArray<string>;
  readonly because: string;
}

/** A question held for the human, and why: the asker's reason, or `spend`
 *  because the bound was reached (`bound`). */
export interface AwayHeld {
  readonly question: AboutWorkQuestion;
  readonly why: AwayHold;
  readonly bound: boolean;
}

/** WHAT THE DOOR DID: refused the whole call (nothing recorded), or put it —
 *  the work it became, what was decided, what was held (asked under `ask`,
 *  as one ordinary ask) and whether this call handed the PR over on green. */
export type AwayAsked =
  | {
      readonly kind: "refused";
      readonly faults: Arr.NonEmptyReadonlyArray<WhenAwayFault>;
    }
  | {
      readonly kind: "put";
      readonly work: Work;
      readonly decided: ReadonlyArray<AwayDecided>;
      readonly held: ReadonlyArray<AwayHeld>;
      readonly handedOver: boolean;
    };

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
        readonly picked: Arr.NonEmptyReadonlyArray<string>;
      }>;
      readonly held: ReadonlyArray<{
        readonly header: string;
        readonly why: AwayHold;
        readonly bound: boolean;
      }>;
      readonly handedOver: boolean;
    };

/** What a call PUT while the human is away came to, the held questions
 *  asked under `ask`. */
export const awayAsked = (
  put: Extract<AwayAsked, { readonly kind: "put" }>,
  ask: string,
): WorkAsked => ({
  kind: "away",
  ask: put.held.length > 0 ? Option.some(ask) : Option.none(),
  decided: put.decided.map((one) => ({
    ask: one.ask,
    header: questionLabel(one.question),
    picked: one.picked,
  })),
  held: put.held.map((one) => ({
    header: questionLabel(one.question),
    why: one.why,
    bound: one.bound,
  })),
  handedOver: put.handedOver,
});

/** QUESTIONS ABOUT THE WORK, PUT WHILE THE HUMAN IS AWAY since `since`.
 *  `ask` is the id the held questions are asked under, when any are. */
export const askWhileAway = (
  work: Work,
  asked: {
    readonly ask: string;
    readonly questions: ReadonlyArray<AboutWorkQuestion>;
    readonly since: string;
    readonly at: string;
  },
): AwayAsked => {
  const faults = whenAwayFaults(asked.questions);
  if (Arr.isReadonlyArrayNonEmpty(faults)) return { kind: "refused", faults };
  const { at } = asked;
  let next = work;
  let made = ownDecisionsSince(work, asked.since).length;
  let handedOver = false;
  const decided: AwayDecided[] = [];
  const held: AwayHeld[] = [];
  for (const question of asked.questions) {
    const when = question.whenAway;
    if (when.kind === "hold") {
      held.push({ question, why: when.why, bound: false });
      continue;
    }
    if (made >= AWAY_DECISIONS_PER_WORK) {
      held.push({ question, why: "spend", bound: true });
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
    decided.push({ question, ask, picked: when.picked, because: when.because });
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
    next = askQuestions(next, {
      ask: asked.ask,
      questions: held.map((one) => one.question),
      at,
    });
  return { kind: "put", work: next, decided, held, handedOver };
};

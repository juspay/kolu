/** KOLU'S OWN QUESTION ABOUT A PIECE OF WORK, drawn wherever a person is.
 *
 *  THE RECORD IS THE FORM. A question about a work is a DECISION on that work
 *  with no answer yet — not a call somebody is holding open — so this draws
 *  straight off the work's own decisions and answers through
 *  `conductor.answerWork`. That is what lets the same question be answered
 *  from the card, from the chat, from the reader a plan is open in, or from
 *  that reader popped out into a window of its own: four faces, one decision,
 *  and whichever one answers settles it.
 *
 *  It is also what lets a person take their time. Nothing is waiting on them:
 *  the Conductor was told its question had been put and ended its turn, and
 *  the answer reaches it as a wake whenever it comes — ten seconds or an hour
 *  later, across a restart, across a "New session".
 *
 *  A FORM MAY BE ANSWERED IN PARTS. An ask is as many questions as its asker
 *  put in it, and pressing Answer records the ones that were FILLED IN: the
 *  blank ones stay asked, in the same ask, and this form keeps drawing them
 *  with what was already said listed above them. So the three questions a
 *  person could answer are answered now, and the fourth — the model whose
 *  list has not arrived, the plan they have not read yet — is still there
 *  when they can. Answer is dead while nothing at all is filled in: a press
 *  that would record nothing is not offered.
 *
 *  ONE QUESTION, ONE ANSWER. For a single-answer question the options and the
 *  box beside them are two halves of the same question: typing replaces the
 *  pick and picking replaces the words. A `multiple` question is a list by
 *  definition and keeps both.
 *
 *  KOLU'S OWN WORDS, FOR KOLU'S OWN QUESTIONS. The mode and what to do on
 *  green are answered from their options and from nowhere else — their
 *  answers are a vocabulary the record and the start command both read, and
 *  an answer outside it is refused where it is recorded. So those two draw no
 *  box to type in, and each of their words has kolu's own line under it
 *  saying what picking it does. A question ABOUT THE WORK is the asker's own
 *  and keeps a box: its answer is words.
 *
 *  WHAT EACH OPTION MEANS IS ON THE OPTION. A question about the work was
 *  asked with a one-line description for every option, kept on the decision,
 *  and each is drawn under its option on every face.
 *
 *  WHOSE OPTIONS THEY ARE. Most questions are drawn from the options their
 *  asker gave. The four setup questions about a role's harness and its model
 *  are not: nobody but kolu knows which agents this build carries or which
 *  models the work's host offers, so those are drawn by
 *  {@link WorkChoiceQuestion}, from the listing and from that host's own
 *  answer, live.
 *
 *  WHAT YOU CHOSE LAST TIME IS ALREADY CHOSEN. Every setup question opens on
 *  this person's last answer on this host, read off the SAVED works
 *  (`setupMemoryOf`) rather than off a conversation — so a new conversation, a
 *  restart and a second tab all offer the same thing — drawn first and
 *  selected, which means one press of Answer sends the whole setup. Nothing
 *  is written into the draft for it ({@link draftOf}): the form derives the
 *  default in the question's own row and READS the draft through it, which is
 *  what keeps "nobody has touched this" and "they took the pick off" apart.
 *
 *  Drafts are kept per ask (`./drafts`), so half-filling a form, opening the
 *  plan and coming back does not lose the pick — and the draft is shared by
 *  every face, because they are one question. What a press of Answer forgets
 *  is exactly what the record TOOK ({@link forgetAskFields}): a question the
 *  record left open keeps the words that were in it.
 */

import { Option } from "effect";
import {
  type AnsweredFromFace,
  hostOf,
  isAsked,
  isKoluChoice,
  isSettled,
  type KoluChoice,
  type Offered,
  optionDescription,
  type Recalled,
  type SentAnswer,
  type SetupMemory,
  setupMemoryOf,
  type Work,
  type WorkId,
} from "kolu-work";
import {
  type Accessor,
  type Component,
  createMemo,
  For,
  mapArray,
  Show,
} from "solid-js";
import AskOptions, { type AskOption } from "./AskOptions";
import {
  askChips,
  draftOf,
  forgetAskFields,
  pickOnly,
  sameStanding,
  typedDraftOf,
  typedKey,
  typeOnly,
} from "./askForm";
import { forgetAskDraft, setAskDraft, toggleAskDraft } from "./drafts";
import QuestionBlock from "./QuestionBlock";
import { openReader } from "./reader/useReader";
import { sameFields } from "../sameItems";
import { sameMembers } from "@kolu/surface/solid";
import { useConductor } from "./useConductor";
import { useSetupAnswers } from "./useWorks";
import WorkChip from "./WorkChip";
import WorkChipFace from "./WorkChipFace";
import WorkChoiceQuestion, {
  type ChoiceField,
  createChoiceField,
} from "./WorkChoiceQuestion";
import { workFileName } from "./workFile";
import {
  answerWords,
  decisionLabel,
  MODE_MEANING,
  ON_GREEN_MEANING,
} from "./workReadings";

/** WHAT TO CALL THE BUTTON THAT OPENS THE FILE. The plan is the file this
 *  exists for, so it is named rather than described; anything else is read by
 *  the name every face of a work says it by ({@link workFileName}). */
const readWords = (path: string): string => {
  const name = workFileName(path);
  return name === "plan.md" ? "Read the plan" : `Read ${name}`;
};

/** THE OPTIONS OF A QUESTION ITS ASKER DREW THEM FOR, each with what picking
 *  it means. A question about the work carries the line its asker wrote for
 *  each option. The mode and what to do on green are answered in kolu's own
 *  words, so their lines are kolu's: read off the two tables by the
 *  question's key, never asked of the Conductor and never stored. */
const offeredOptions = (decision: Offered): ReadonlyArray<AskOption> => {
  if (decision.topic === "work")
    return decision.options.map((value) => ({
      value,
      note: "",
      description: optionDescription(decision.descriptions, value),
    }));
  switch (decision.key) {
    case "mode":
      return decision.options.map((value) => ({
        value,
        note: "",
        description: MODE_MEANING[value],
      }));
    case "on-green":
      return decision.options.map((value) => ({
        value,
        note: "",
        description: ON_GREEN_MEANING[value],
      }));
    default:
      return decision satisfies never;
  }
};

/** Whether this question takes more than one answer — a fact of a question
 *  ABOUT THE WORK alone: the setup's own questions each take one value, by
 *  type, so there is nowhere on them to say otherwise. */
const takesSeveral = (decision: Offered): boolean =>
  decision.topic === "work" && decision.multiple;

/** TWO READINGS OF THE FORM AS IT WOULD BE SENT: the same questions, each
 *  carrying the same answer. A value is a list of picks or the one thing
 *  typed, and both are rebuilt per run, so neither can be compared by
 *  reference.
 *
 *  Absent on either side is answered, as `sameMembers` answers it: Solid hands
 *  a comparator the memo's previous value, which is `undefined` while the
 *  memo has none. */
const sameAnswers = (
  a: Record<string, SentAnswer> | undefined,
  b: Record<string, SentAnswer> | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const one = a[key];
    const other = b[key];
    if (one === undefined || other === undefined) return false;
    if (Array.isArray(one))
      return Array.isArray(other) && sameMembers(one, other);
    return !Array.isArray(other) && sameFields(one, other);
  });
};

/** ONE OPEN QUESTION OF THIS FORM, as the form holds it: the decision, and
 *  the default it opens on — derived HERE, in the question's own row, because
 *  every reader of it (the chips, the box, the Answer fold) is in this form.
 *  A kolu-choice question carries its whole state ({@link ChoiceField}). */
type Field =
  | {
      readonly decision: Offered;
      readonly standing: Accessor<Option.Option<Recalled>>;
      readonly choice?: undefined;
    }
  | {
      readonly decision: KoluChoice;
      readonly standing: Accessor<Option.Option<Recalled>>;
      readonly choice: ChoiceField;
    };

/** The default a question its ASKER drew the options for opens on: the last
 *  answer, when it is one of the options drawn here. A question about the
 *  work has no last time to open on — it is this work's own question, asked
 *  once. */
const offeredStanding = (
  decision: Offered,
  memory: SetupMemory,
): Option.Option<Recalled> => {
  if (decision.topic !== "setup") return Option.none();
  return Option.filter(memory.last(decision.key, Option.none()), (want) =>
    (decision.options as ReadonlyArray<string>).includes(want.value),
  );
};

const WorkQuestion: Component<{
  /** The work's own record as ONE read (`createWorkRecord`), which every
   *  face that draws this form hands it: the three lists below walk ALL of
   *  the work's decisions, so off the store's proxy a work asked a hundred
   *  things would put several hundred nodes on one memo. */
  work: Work;
  /** The id the work is filed under — what answering it names. */
  id: WorkId;
  /** The ask to draw — one form, however many questions it carries. */
  ask: string;
  /** WHICH FACE this copy is. The vocabulary is the record's own
   *  ({@link AnsweredFromFace}): `request` is not a face a browser may claim,
   *  and the decision records which of the four it was, which is the only
   *  thing that tells them apart afterwards. */
  from: AnsweredFromFace;
  /** What the reader has to send WITH the answer: the comments a person left
   *  on the file. Appended to whatever they typed, and counted on screen so
   *  nothing travels invisibly. */
  attach?: { count: number; text: () => string };
}> = (props) => {
  const orch = useConductor();
  /** The questions of this ask, in the order they were asked. A question the
   *  REQUEST answered is not drawn: nobody is asked what they already said.
   *
   *  The three lists are GATED on their rows: each filter mints a new list
   *  around the same decision records on every move of the work, and the
   *  `<For>`s and the Answer button below read all three. */
  const questions = createMemo(
    () =>
      props.work.decisions.filter(
        (one) =>
          one.ask === props.ask &&
          !(
            isSettled(one) &&
            one.answer.how !== "dropped" &&
            one.answer.from === "request"
          ),
      ),
    { name: "workQuestion.questions", equals: sameMembers },
  );
  /** The ones still asked — the fields — and the ones already settled, which
   *  are drawn as the record of what was said ABOVE them. A form answered in
   *  parts is both at once. */
  const open = createMemo(() => questions().filter((one) => isAsked(one)), {
    name: "workQuestion.open",
    equals: sameMembers,
  });
  const recorded = createMemo(
    () => questions().filter((one) => isSettled(one)),
    { name: "workQuestion.recorded", equals: sameMembers },
  );
  const settled = () => open().length === 0;

  /** WHAT THIS PERSON CHOSE BEFORE on this work's host, off the saved works.
   *  Read by every setup question in the form — the two drawn here and the
   *  four {@link WorkChoiceQuestion} draws — and the answers themselves are
   *  the APP's one reading ({@link useSetupAnswers}), read work by work: the
   *  four faces an ask is drawn in share that fold, and this memo's own
   *  scope is the answers and this work's host. */
  const setupAnswers = useSetupAnswers();
  const memory = createMemo(
    () => setupMemoryOf(setupAnswers(), hostOf(props.work)),
    { name: "memory" },
  );

  /** THE FORM'S ROWS, one per open question, each with the default it opens
   *  on. `mapArray` owns each row and drops it in the same computation that
   *  drops it from the list, so a reader of `fields()` never holds a row on
   *  its way out — and nothing here is lent to, or asked of, any other form. */
  const fields = mapArray(
    open,
    (decision): Field => {
      if (isKoluChoice(decision)) {
        const choice = createChoiceField({
          work: () => props.work,
          ask: () => props.ask,
          decision,
          memory,
        });
        return { decision, standing: choice.standing, choice };
      }
      return {
        decision,
        standing: createMemo(() => offeredStanding(decision, memory()), {
          name: "workQuestion.standing",
          equals: sameStanding,
        }),
      };
    },
    { name: "workQuestion.fields" },
  );

  /** An option pressed. A single-answer question keeps the one pressed last
   *  and empties its box; a `multiple` question toggles. */
  const pick = (decision: Offered, value: string): void => {
    if (takesSeveral(decision)) {
      toggleAskDraft(props.ask, decision.id, value);
      return;
    }
    pickOnly(props.ask, decision.id, value);
  };

  /** Words typed beside the options. The first character of an own answer to
   *  a single-answer question drops the pick, as you watch. */
  const type = (decision: Offered, text: string): void => {
    if (!takesSeveral(decision)) {
      typeOnly(props.ask, decision.id, text);
      return;
    }
    setAskDraft(props.ask, typedKey(decision.id), text === "" ? [] : [text]);
  };

  /** A QUESTION ITS ASKER DREW THE OPTIONS FOR: the options with what this
   *  person chose last time first and read as the answer while nobody has
   *  touched it, and — for a question about the work, whose answer is words —
   *  the box beside them. Its default is its row's ({@link fields}). */
  const OfferedQuestion: Component<{
    decision: Offered;
    standing: Accessor<Option.Option<Recalled>>;
  }> = (one) => {
    const chips = askChips(
      () => offeredOptions(one.decision),
      () => one.standing(),
    );
    return (
      <>
        <AskOptions
          field={one.decision.id}
          options={chips()}
          usedBefore={Option.match(one.standing(), {
            onSome: (last) => [last.value],
            onNone: () => [],
          })}
          picked={(value) =>
            draftOf(props.ask, one.decision.id, one.standing()).includes(value)
          }
          onPick={(value) => pick(one.decision, value)}
          searchLabel="options"
        />
        {/* THE BOX IS FOR QUESTIONS ABOUT THE WORK. The mode and what to do
            on green are answered in kolu's own words — the record takes no
            other, and the start command reads them back — so offering a box
            there would be offering an answer that is refused. */}
        <Show when={one.decision.topic === "work"}>
          <input
            type="text"
            data-testid="conductor-ask-other"
            data-field={one.decision.id}
            placeholder="or say it in your own words"
            value={
              typedDraftOf(props.ask, one.decision.id, one.standing())[0] ?? ""
            }
            class="mt-1.5 w-full rounded-md border border-edge-bright bg-surface-0 px-2 py-1 text-fg outline-none focus:border-accent"
            onInput={(event) => type(one.decision, event.currentTarget.value)}
          />
        </Show>
      </>
    );
  };

  /** WHAT ONE QUESTION SENDS: what they picked, plus what they typed — and,
   *  from the reader, the comments that go with the answer appended to those
   *  words. None is a question they left alone, which is sent as nothing at
   *  all and STAYS ASKED.
   *
   *  A setup question sends EXACTLY ONE value and no rider: its answer is one
   *  of kolu's words (or, for a harness or a model, one name). A model the
   *  person TYPED is sent as typed — the record keeps how it was chosen, and
   *  a typed model is never held to the host's list. */
  const sentOf = (field: Field, rider: string): Option.Option<SentAnswer> => {
    const decision = field.decision;
    const chosen = draftOf(props.ask, decision.id, field.standing());
    const typed =
      typedDraftOf(props.ask, decision.id, field.standing())[0] ?? "";
    switch (decision.topic) {
      case "setup": {
        // A question kolu drew the options for answers from its field's ONE
        // reading — what its chips draw as selected is what is sent, and a
        // pick the list has dropped is no answer at all.
        const choice = field.choice;
        if (choice !== undefined)
          return Option.map(choice.answer(), (one) =>
            one.chosen === "typed" ? { typed: one.value } : [one.value],
          );
        // The mode and what to do on green: the pick the draft holds, and
        // nothing when it holds none (a cleared field is not untouched).
        const one = chosen[0];
        return one === undefined || one === ""
          ? Option.none()
          : Option.some([one]);
      }
      case "work": {
        const words = [typed, rider].filter((part) => part !== "").join("\n\n");
        const values = [...chosen, ...(words === "" ? [] : [words])];
        return values.length === 0 ? Option.none() : Option.some(values);
      }
      default:
        return decision satisfies never;
    }
  };

  /** The whole form, as it is sent: only the questions that have something in
   *  them. Gated on what it holds — the record and the values inside it are
   *  rebuilt on every keystroke elsewhere in the form, and the Answer
   *  button's dead-or-alive rule is drawn from this. */
  const answers = createMemo(
    (): Record<string, SentAnswer> => {
      const sending: Record<string, SentAnswer> = {};
      const rider = props.attach?.text() ?? "";
      for (const field of fields()) {
        const sent = sentOf(field, rider);
        if (Option.isSome(sent)) sending[field.decision.id] = sent.value;
      }
      return sending;
    },
    { equals: sameAnswers },
  );

  /** NOTHING FILLED IN IS NOTHING TO SEND — the one rule the Answer button
   *  is dead by. */
  const filled = () => Object.keys(answers()).length > 0;

  /** ANSWER. What the record TOOK is forgotten; what it left open keeps its
   *  draft, so a question whose value the record would not take is still
   *  there with the words that were in it. */
  const send = (values: Record<string, SentAnswer>): void => {
    const sent = Object.keys(values);
    orch.answerWork(props.id, props.ask, values, props.from, (outcome) => {
      switch (outcome.kind) {
        case "answered":
        case "declined":
          forgetAskDraft(props.ask);
          return;
        case "part":
          forgetAskFields(
            props.ask,
            sent.filter((id) => !outcome.open.includes(id)),
          );
          return;
        // The record took nothing — another face got there first, or none of
        // it was still open. Everything stays where it is.
        case "nothing-open":
          return;
        default:
          return outcome satisfies never;
      }
    });
  };

  /** DECLINE, which settles every question still open in this ask — so the
   *  whole of the form's draft goes with it. */
  const decline = (): void => {
    orch.answerWork(props.id, props.ask, null, props.from);
    forgetAskDraft(props.ask);
  };

  return (
    <section
      data-testid="work-question"
      data-ask={props.ask}
      data-from={props.from}
      data-settled={settled() ? "" : undefined}
      class="rounded-xl border border-alert/55 bg-alert/[0.08] px-3 py-2.5 text-xs"
    >
      <header class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 mb-1">
        <span class="text-alert text-base leading-none">✱</span>
        <b class="text-[0.78rem]">Conductor asks you</b>
        {/* WHICH WORK IT IS ABOUT, as the chip every other face names a work
            with — never on the card, which already is the work. In the chat
            it is the chip that brings the card; in a reader, whose header
            already carries that chip, it is the same face, not pressed. */}
        <Show when={props.from !== "card"}>
          <span data-testid="work-question-work" class="min-w-0">
            <Show
              when={props.from === "chat"}
              fallback={<WorkChipFace work={props.work} />}
            >
              <WorkChip id={props.id} work={props.work} />
            </Show>
          </span>
        </Show>
      </header>

      {/* THE RECORD: what was asked and what was said, one line each — drawn
          for every ending, so a declined or dropped question lists how it
          ended instead, which is exactly what happened to it. It sits ABOVE
          the fields, because in a form answered in parts these are the
          questions that are already behind the person. */}
      <Show when={recorded().length > 0}>
        <ul class="mt-2 list-none m-0 p-0 flex flex-col gap-0.5">
          <For each={recorded()}>
            {(decision) => (
              <li
                data-testid="conductor-ask-answer"
                data-field={decision.id}
                class="text-fg-2"
              >
                <span class="text-[0.66rem] text-fg-2">
                  {decisionLabel(decision)}
                </span>
                <span class="text-fg"> — {answerWords(decision)}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={!settled()}>
        <For each={fields()}>
          {(field, index) => (
            <QuestionBlock
              question={field.decision.question}
              first={index() === 0}
              decision={field.decision.id}
            >
              {/* WHOSE QUESTION THIS IS, branched once: a decision is one
                  shape or the other for as long as it exists. */}
              {field.choice !== undefined ? (
                <WorkChoiceQuestion
                  work={props.work}
                  ask={props.ask}
                  decision={field.decision}
                  field={field.choice}
                />
              ) : (
                <OfferedQuestion
                  decision={field.decision}
                  standing={field.standing}
                />
              )}
              {/* THE ONE THING THEY MUST READ BEFORE ANSWERING. Offered
                  where the reader is not already open — in the reader
                  itself the file IS on screen, and a button to open what
                  you are looking at is noise. */}
              <Show
                when={
                  field.decision.topic === "work" &&
                  field.decision.file.kind === "file" &&
                  (props.from === "card" || props.from === "chat")
                    ? field.decision.file.path
                    : undefined
                }
              >
                {(path) => (
                  <button
                    type="button"
                    data-testid="work-question-read"
                    data-path={path()}
                    class="mt-1.5 rounded-md border border-edge-bright px-2.5 py-1 text-fg-2 hover:text-fg cursor-pointer"
                    onClick={() => openReader({ work: props.id, path: path() })}
                  >
                    {readWords(path())}
                  </button>
                )}
              </Show>
            </QuestionBlock>
          )}
        </For>

        {/* WHAT TRAVELS WITH THE ANSWER, said out loud: comments left on the
            file are appended to the words, and a person must know that before
            they press. */}
        <Show when={(props.attach?.count ?? 0) > 0}>
          <p
            data-testid="work-question-attach"
            class="mt-2 m-0 font-mono text-[0.62rem] text-fg-3"
          >
            {props.attach?.count === 1
              ? "1 comment goes with your answer"
              : `${props.attach?.count} comments go with your answer`}
          </p>
        </Show>

        <div class="mt-2.5 flex gap-2">
          <button
            type="button"
            data-testid="conductor-ask-submit"
            // DEAD WHILE THERE IS NOTHING TO RECORD. A press that answered
            // nothing used to read as an answer; now the button says before
            // the press that there is nothing in the form yet.
            disabled={!filled()}
            class="rounded-md bg-accent px-3 py-1 font-semibold text-surface-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => send(answers())}
          >
            Answer
          </button>
          <button
            type="button"
            data-testid="conductor-ask-dismiss"
            class="rounded-md border border-edge-bright px-3 py-1 text-fg-2 hover:text-fg cursor-pointer"
            // DECLINE, not a silent close: the Conductor is told you would not
            // say, never handed a choice you did not make.
            onClick={decline}
          >
            I'd rather not say
          </button>
        </div>
      </Show>
    </section>
  );
};

export default WorkQuestion;
export { WorkQuestion };

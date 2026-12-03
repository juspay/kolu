/** AN OPEN CARD'S DECISIONS — the setup as one line, then the latest three of
 *  everything else asked, with "all N" to unfold the rest in place.
 *
 *  The setup is what the human answered once, at the start: the mode, each
 *  role's harness and model, and what happens on green. It is ONE line
 *  (`setupLine`), each part carrying what was recorded and where it came
 *  from as data. Every other decision is one line too — `label — answer`, cut
 *  with an ellipsis — and a press on it shows the question in full, when it
 *  was answered and where from. They outlive the end: a work stopped and
 *  opened again still says what was decided about it.
 *
 *  BESIDE THEM, its own section: **Decided for you** — every question the
 *  Conductor answered itself while the human was away, unread first and never
 *  cut, with the read mark the human sets. Those decisions are NOT among the
 *  rows above: one item is drawn in one place. */

import { Option } from "effect";
import { type MadeForYou, madeForYouOf, type Work, workIdOf } from "kolu-work";
import { type Component, createMemo, createSignal, For, Show } from "solid-js";
import DecidedRow from "./DecidedRow";
import { sameEach } from "../sameItems";
import {
  answerSource,
  answeredWhen,
  answerWords,
  clockOf,
  otherDecisions,
  sameDecisionRow,
  sameSetupPart,
  setupLine,
} from "./workReadings";

/** How many of the other decisions a card shows before "all N". */
const DECISIONS_SHOWN = 3;

/** The card's folds, compared row by row. */
const sameDecisionRows = sameEach(sameDecisionRow);
const sameSetupParts = sameEach(sameSetupPart);
/** ... and its decided items, by what each says — the read mark included. */
const sameDecided = sameEach<MadeForYou>(
  (one, other) => JSON.stringify(one) === JSON.stringify(other),
);

const WorkDecisions: Component<{ work: Work }> = (props) => {
  // THE SETUP LINE, gated the same way and for the same reason: its parts
  // are minted per run too.
  const setup = createMemo(() => setupLine(props.work), {
    equals: sameSetupParts,
  });
  // THE SAME DECISIONS, READ AGAIN: the fold mints a row per decision on
  // every run, so the gate is on what each row SAYS — a list compared by
  // reference could never close, and without it the `<For>` and the "all N"
  // control re-run on any other move of the work.
  const others = createMemo(() => otherDecisions(props.work), {
    equals: sameDecisionRows,
  });
  // WHAT WAS DECIDED FOR THE HUMAN ON THIS WORK — every one, never cut to
  // three, UNREAD FIRST so what is still to read is at the top of the
  // section. The card's own rows; the board's group lists the same items.
  const decided = createMemo(
    () => {
      const items = madeForYouOf(workIdOf(props.work.key), props.work);
      return [
        ...items.filter((one) => one.read.kind === "unread"),
        ...items.filter((one) => one.read.kind === "read"),
      ];
    },
    { equals: sameDecided },
  );
  /** Every decision out, rather than the latest three. Dies with the open
   *  card, as the card's own view does. */
  const [all, setAll] = createSignal(false);
  const shown = createMemo(() =>
    all() ? others() : others().slice(-DECISIONS_SHOWN),
  );
  /** Which rows have their question out. Dies with the card. */
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (id: string): void => {
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  return (
    <>
      <Show when={setup().length > 0}>
        <section class="mt-2.5">
          <h4 class="m-0 font-mono text-[0.58rem] uppercase tracking-[0.1em] text-fg-3">
            Setup
          </h4>
          <p
            data-testid="work-setup"
            title={setup()
              .map((part) => part.text)
              .join(" · ")}
            class="m-0 mt-1 truncate text-[0.7rem] text-fg"
          >
            <For each={setup()}>
              {(part, index) => (
                <>
                  <Show when={index() > 0}>
                    <span class="text-fg-3"> · </span>
                  </Show>
                  <span
                    data-testid="work-setup-part"
                    data-key={part.key}
                    data-from={Option.getOrUndefined(part.from)}
                    data-answer={part.answer}
                  >
                    {part.text}
                  </span>
                </>
              )}
            </For>
          </p>
          {/* WHAT KOLU SET ITSELF says so, and why, visibly: a person who
              answered `merge` must not find `hand over` on this line with
              nothing saying they did not choose it. */}
          <For each={setup().flatMap((part) => Option.toArray(part.setByKolu))}>
            {(why) => (
              <p
                data-testid="work-setup-set-by-kolu"
                class="m-0 mt-1 text-[0.62rem] text-fg-3"
              >
                {why}
              </p>
            )}
          </For>
        </section>
      </Show>

      <Show when={others().length > 0}>
        <section data-testid="work-decisions" class="mt-2.5">
          <h4 class="m-0 font-mono text-[0.58rem] uppercase tracking-[0.1em] text-fg-3">
            Decisions
          </h4>
          <ul class="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
            <For each={shown()}>
              {(row) => (
                <li
                  data-testid="work-decision"
                  data-from={Option.getOrUndefined(row.from)}
                  // The answer AS RECORDED, beside the one a person reads.
                  data-answer={row.decisions
                    .map((one) => answerWords(one))
                    .join(" · ")}
                  class="min-w-0 text-[0.7rem]"
                >
                  <button
                    type="button"
                    data-testid="work-decision-row"
                    aria-expanded={opened().has(row.id) ? "true" : "false"}
                    class="flex w-full min-w-0 cursor-pointer items-baseline gap-1 rounded-sm text-start hover:bg-surface-1"
                    onClick={() => toggle(row.id)}
                  >
                    <span class="shrink-0 text-fg-3">{row.label}</span>
                    <span class="min-w-0 flex-1 truncate text-fg">
                      — {row.answer}
                    </span>
                  </button>
                  <Show when={opened().has(row.id)}>
                    <div
                      data-testid="work-decision-detail"
                      class="mb-1 mt-0.5 border-s border-edge ps-1.5"
                    >
                      <For each={row.decisions}>
                        {(decision) => (
                          <p class="m-0 text-[0.65rem] text-fg-2">
                            {decision.question}
                            <span class="font-mono text-[0.6rem] text-fg-3">
                              {" · "}
                              {answeredWhen(decision, clockOf)}
                              <Show
                                when={Option.getOrUndefined(
                                  answerSource(decision),
                                )}
                              >
                                {(from) => <> · {from()}</>}
                              </Show>
                            </span>
                          </p>
                        )}
                      </For>
                    </div>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={others().length > DECISIONS_SHOWN}>
            <button
              type="button"
              data-testid="work-decisions-all"
              aria-expanded={all() ? "true" : "false"}
              class="mt-1 cursor-pointer text-[0.66rem] text-accent hover:underline"
              onClick={() => setAll((was) => !was)}
            >
              {all() ? `latest ${DECISIONS_SHOWN}` : `all ${others().length}`}
            </button>
          </Show>
        </section>
      </Show>

      <Show when={decided().length > 0}>
        <section data-testid="work-decided" class="mt-2.5">
          <h4 class="m-0 font-mono text-[0.58rem] uppercase tracking-[0.1em] text-fg-3">
            Decided for you
          </h4>
          <ul class="m-0 mt-1 flex list-none flex-col gap-1.5 p-0">
            <For each={decided()}>{(one) => <DecidedRow item={one} />}</For>
          </ul>
        </section>
      </Show>
    </>
  );
};

export default WorkDecisions;

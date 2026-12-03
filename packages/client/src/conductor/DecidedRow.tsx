/** ONE THING DECIDED FOR THE HUMAN — a decision the Conductor made in their
 *  place while they were away: what the question was, what it picked and why,
 *  when, and whether they have read it back. A press opens the whole
 *  question, every option with the picked one marked, and how this decision
 *  handed the work's pull request over on green.
 *
 *  The same row is drawn on the works board (where it also says which work
 *  it was on, and how that work stands) and on the work's own card (where it
 *  is already obvious). Everything it says is read off the item; the mark is
 *  the human's alone and moves the work's record through
 *  `conductor.markDecisions`, so every device reads the one value.
 */

import { Option } from "effect";
import type { MadeForYou } from "kolu-work";
import { type Component, createSignal, For, Show } from "solid-js";
import { useShownClock } from "../ui/shown";
import { aboutWork, showAllChat } from "./chatScope";
import { putDraftInComposer } from "./drafts";
import { setPhoneView } from "./phoneView";
import { useConductor } from "./useConductor";
import { ACTION } from "./WorkCardActions";
import { outcomeWords, whenOf } from "./workReadings";
import { showWork } from "./workListing";

const DecidedRow: Component<{
  readonly item: MadeForYou;
  /** On the works board the row names its work and says how it stands; on
   *  the work's own card both would only repeat the card. */
  readonly onBoard?: boolean;
}> = (props) => {
  const [opened, setOpened] = createSignal(false);
  const conductor = useConductor();
  // "TODAY", "YESTERDAY" AND A WEEKDAY need a clock, and the one the board's
  // clocks read moves once a minute: a row mounted before midnight says
  // "yesterday" after it.
  const now = useShownClock();
  const when = (at: string): string => whenOf(at, new Date(now()));
  return (
    <li
      data-testid="decided-row"
      data-unread={props.item.read.kind === "unread" ? "true" : "false"}
      data-key={props.item.key}
      class="min-w-0 px-2 py-1.5 text-[0.7rem]"
    >
      <button
        type="button"
        aria-expanded={opened() ? "true" : "false"}
        class="flex w-full min-w-0 cursor-pointer items-baseline gap-1.5 rounded-sm text-start hover:bg-surface-1"
        onClick={() => setOpened((was) => !was)}
      >
        <span
          aria-hidden="true"
          class={[
            "mt-1 h-1.5 w-1.5 shrink-0 rounded-full",
            props.item.read.kind === "unread"
              ? "border border-fg-3 bg-fg-3"
              : "border border-edge",
          ]}
        />
        <span class="shrink-0 text-fg-3">{props.item.label}</span>
        <span class="min-w-0 flex-1 truncate text-fg">
          {" — "}
          {props.item.picked.join(" · ")}
        </span>
        <Show when={props.onBoard === true}>
          <span class="shrink-0 text-[0.6rem] text-fg-3">
            {props.item.stands.kind === "open"
              ? "in progress"
              : outcomeWords(props.item.stands.outcome)}
          </span>
        </Show>
      </button>
      <Show when={Option.getOrUndefined(props.item.because)}>
        {(because) => (
          <p class="m-0 ps-3 text-[0.66rem] text-fg-2">“{because()}”</p>
        )}
      </Show>
      <p class="m-0 ps-3 text-[0.6rem] text-fg-3">
        {when(props.item.at)}
        <Show when={props.onBoard === true}>
          {" · on "}
          <button
            type="button"
            class="cursor-pointer text-accent hover:underline"
            onClick={() => showWork(props.item.work)}
          >
            {props.item.title}
          </button>
        </Show>
      </p>
      <Show when={opened()}>
        <div
          data-testid="decided-detail"
          class="mb-1 mt-1 border-s border-edge ps-1.5"
        >
          <p class="m-0 text-[0.66rem] text-fg-2">{props.item.question}</p>
          <ul class="m-0 mt-1 list-none p-0">
            <For each={props.item.options}>
              {(option) => (
                <li
                  class={[
                    "text-[0.66rem]",
                    props.item.picked.includes(option)
                      ? "text-fg"
                      : "text-fg-2",
                  ]}
                >
                  {props.item.picked.includes(option) ? "● " : "○ "}
                  {option}
                  <Show when={props.item.picked.includes(option)}>
                    <span class="text-fg-3"> — picked by the Conductor</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={props.item.read.kind === "read" ? props.item.read : null}>
            {(read) => (
              <p class="m-0 mt-1 text-[0.62rem] text-fg-3">
                Read at {when(read().at)}
              </p>
            )}
          </Show>
          <Show when={props.item.handedOver}>
            <p class="m-0 mt-1 text-[0.62rem] text-fg-3">
              Because of this, kolu set the work to hand over on green: its pull
              request waits for you to merge.
            </p>
          </Show>
        </div>
      </Show>
      <div class="flex flex-wrap gap-1.5 ps-3 pt-1">
        <button
          type="button"
          data-testid={
            props.item.read.kind === "unread"
              ? "decided-read"
              : "decided-unread"
          }
          class={ACTION}
          onClick={() =>
            conductor.markDecisions(
              props.item.work,
              [props.item.decision],
              props.item.read.kind === "unread" ? "read" : "unread",
            )
          }
        >
          {props.item.read.kind === "unread" ? "Mark read" : "Mark unread"}
        </button>
        {/* REVERSE asks the Conductor for something else on the SAME work —
            only while it is in progress, because there is nothing left to
            change on a finished one. It points the chat at the work and puts
            the words in the box; nothing is sent. */}
        <Show when={props.item.stands.kind === "open"}>
          <button
            type="button"
            data-testid="decided-reverse"
            title="Tell the Conductor you want something else. Nothing is sent until you press Send."
            class={ACTION}
            onClick={() => {
              aboutWork(props.item.work);
              putDraftInComposer(
                `About “${props.item.label}” on this work: while I was away, “${props.item.picked.join(
                  " · ",
                )}” was decided for me. I want this instead: `,
              );
            }}
          >
            Reverse…
          </button>
        </Show>
        {/* FOLLOW UP asks for a NEW piece of work about it, on any work — the
            whole chat, because the request is not about this one. */}
        <button
          type="button"
          data-testid="decided-follow-up"
          title="Draft a request for a new piece of work about this. Nothing is sent until you press Send."
          class={ACTION}
          onClick={() => {
            showAllChat();
            setPhoneView("chat");
            const was = `Start a new piece of work that follows up on «${props.item.title}». There, “${props.item.label}: ${props.item.picked.join(
              " · ",
            )}” was decided for me`;
            const because = Option.match(props.item.because, {
              onNone: () => ".",
              onSome: (text) => `, because “${text}”.`,
            });
            putDraftInComposer(`${was}${because} What I want done: `);
          }}
        >
          Follow up…
        </button>
      </div>
    </li>
  );
};

export default DecidedRow;

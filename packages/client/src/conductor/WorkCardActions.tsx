/** A CARD'S WAY OUT — under its stage map, on every card.
 *
 *  - **Before you merge: N decisions were made for you here.** (or without
 *    the first words when no merge waits) while the human has not read
 *    something the Conductor decided in their place on this work. A press
 *    opens the work with its Details in front, where the decisions are.
 *  - **Open PR #N ↗**, while a green PR waits on you to merge it: a plain
 *    link out to the forge. The merge itself is yours to press there.
 *
 *  It used to carry **About this work** (picking the card already points the
 *  chat at it) and **Copy link** (the work's address, which no card needs to
 *  hand out when the work is one press away). Both were removed from the
 *  card; the chip that names a work in the conversation still offers
 *  **About this work**, because there is no card to pick there. */

import { Option } from "effect";
import {
  type GreenPr,
  madeForYouOf,
  needsYouOf,
  type Work,
  type WorkId,
} from "kolu-work";
import { type Component, createMemo, Show } from "solid-js";
import { showWork } from "./workListing";

export const ACTION =
  "cursor-pointer rounded-md border border-edge px-1.5 py-px font-mono text-[0.6rem] text-fg-2 hover:border-edge-bright hover:text-fg";

const WorkCardActions: Component<{ id: WorkId; work: Work }> = (props) => {
  /** The wait on the human, when it is a merge: the strip's "before you
   *  merge" and the PR link below both read it. */
  const mergeWait = createMemo(() => {
    const wait = Option.getOrUndefined(needsYouOf(props.id, props.work));
    return wait !== undefined && wait.why.why === "merge"
      ? wait.why
      : undefined;
  });
  /** The green PR a merge wait is about, with an address to link to. */
  const pr = createMemo((): (GreenPr & { href: string }) | undefined => {
    const wait = mergeWait();
    if (wait === undefined) return undefined;
    const green = Option.getOrUndefined(wait.pr);
    return green?.link.kind === "link"
      ? { ...green, href: green.link.href }
      : undefined;
  });
  /** HOW MANY DECISIONS MADE FOR THE HUMAN HERE HAVE NOT BEEN READ — the
   *  line before the merge, and why it is there at all. */
  const toRead = createMemo(
    () =>
      madeForYouOf(props.id, props.work).filter(
        (one) => one.read.kind === "unread",
      ).length,
  );
  /** Whether the line is about ONE decision — its words' singular. */
  const oneRead = createMemo(() => toRead() === 1);
  return (
    <div
      data-testid="work-card-actions"
      class="mt-1.5 flex flex-wrap items-center gap-1.5"
    >
      <Show when={toRead() > 0}>
        <button
          type="button"
          data-testid="work-decided-strip"
          class="basis-full cursor-pointer rounded-md border border-edge px-1.5 py-1 text-start text-[0.66rem] text-fg-2 hover:border-edge-bright hover:text-fg"
          onClick={() => showWork(props.id, null, "details")}
        >
          {mergeWait() === undefined ? "" : "Before you merge: "}
          {toRead()}{" "}
          {oneRead()
            ? "decision was made for you here."
            : "decisions were made for you here."}{" "}
          {oneRead() ? "Read it →" : "Read them →"}
        </button>
      </Show>
      <Show when={pr()}>
        {(green) => (
          <a
            data-testid="work-pr-link"
            href={green().href}
            target="_blank"
            rel="noopener noreferrer"
            class={`${ACTION} border-alert/60 text-alert hover:text-alert`}
          >
            Open PR #{green().number} ↗
          </a>
        )}
      </Show>
    </div>
  );
};

export default WorkCardActions;

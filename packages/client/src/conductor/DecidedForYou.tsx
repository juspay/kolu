/** “DECIDED FOR YOU” — everything the Conductor decided in the human's place
 *  while they were away, as one group on the works board: the unread ones
 *  first, under a count, then a shut fold holding the ones already read.
 *
 *  It draws nothing when there is nothing: the list announces itself only
 *  when it has something to say. With nothing unread and something read it
 *  says so in one line and keeps the fold — a person coming back to work
 *  should be able to see that they have read everything.
 *
 *  Every item is drawn: nothing is graded, and no face cuts the list down to
 *  a "latest few". A finished work's decisions are here too, so a return to
 *  an empty board still shows what was decided while away.
 *
 *  THE GROUP IS A DESK: the index and the selected record are one thing
 *  ({@link ./DecidedDesk}), because what the person came back to read is a
 *  decision, not a stack of rows.
 */

import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  Show,
} from "solid-js";
import type { WorkId } from "kolu-work";
import DecidedDesk from "./DecidedDesk";
import { useConductor } from "./useConductor";
import { useMadeForYou } from "./useWorks";
import { decidedWanted } from "./workListing";

/** THE LAST REQUEST THIS GROUP ANSWERED. The group is taken down while a
 *  work is picked, so a request made from the sidebar then is answered when
 *  the board comes back. Without a memory of the one it answered, every
 *  later return to the board would scroll a list the reader did not ask to
 *  see again. */
let answered = 0;

const DecidedForYou: Component = () => {
  const made = useMadeForYou();
  const [readOpen, setReadOpen] = createSignal(false);
  /** THE GROUP'S OWN ELEMENT — what the rail's row scrolls to. A ref rather
   *  than a query: the request is answered where the group is. */
  let section: HTMLElement | undefined;
  createEffect(
    () => decidedWanted(),
    (seq) => {
      // IN THE APPLY ARM, against the element this run reads: the board is
      // drawn before the effect runs, so a frame of wait would only let the
      // scroll land after something else had moved. Served ONCE — on the
      // mount that follows the press, or here when the group is already up.
      if (seq <= answered) return;
      answered = seq;
      section?.scrollIntoView?.({ block: "nearest" });
    },
  );
  const unread = createMemo(() =>
    made().filter((one) => one.read.kind === "unread"),
  );
  const read = createMemo(() =>
    made().filter((one) => one.read.kind === "read"),
  );
  /** MARK ALL READ — one call per work that has unread rows, so a work is
   *  written once however many of its decisions are in the list. The verb is
   *  reached HERE rather than at mount, so a board with nothing to read does
   *  not subscribe to the conversation. */
  const markAll = (): void => {
    const byWork = new Map<WorkId, string[]>();
    for (const one of unread()) {
      const ids = byWork.get(one.work);
      if (ids === undefined) byWork.set(one.work, [one.decision]);
      else ids.push(one.decision);
    }
    const conductor = useConductor();
    for (const [work, ids] of byWork) {
      const [first, ...rest] = ids;
      if (first !== undefined) {
        conductor.markDecisions(work, [first, ...rest], "read");
      }
    }
  };
  return (
    <Show when={made().length > 0}>
      <section ref={section} data-testid="decided-for-you" class="mb-4">
        <div class="mb-1.5 flex items-baseline justify-between gap-2">
          <h3 class="m-0 font-mono text-[0.58rem] uppercase tracking-[0.12em] text-fg-3">
            Decided for you
            <Show when={unread().length > 0}>
              {" · "}
              {unread().length} to read
            </Show>
          </h3>
          <Show when={unread().length > 1}>
            <button
              type="button"
              data-testid="decided-read-all"
              class="cursor-pointer text-[0.62rem] text-accent hover:underline"
              onClick={markAll}
            >
              Mark all read
            </button>
          </Show>
        </div>
        <DecidedDesk
          unread={unread()}
          read={read()}
          readOpen={readOpen()}
          onReadFold={() => setReadOpen((was) => !was)}
        />
      </section>
    </Show>
  );
};

export default DecidedForYou;

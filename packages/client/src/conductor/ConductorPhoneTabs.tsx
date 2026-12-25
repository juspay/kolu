/** A PHONE'S TWO TABS under the Conductor — **Work** and **Chat**, one view at
 *  a time (`phoneView.ts`). Each carries, in the needs-you violet, how many
 *  things in it need you, and nothing when none do: the Work tab the works
 *  waiting on you, the Chat tab the memory's proposals — one thing however
 *  many wait, as the Conductor's own tab counts them. The Work tab also
 *  carries the Conductor tab's quieter mark — `N to read`, outlined and in
 *  neutral ink — for decisions made for you that you have not read. */

import { type Component, createMemo, For, Show } from "solid-js";
import { useMemoryNeed } from "./memory/useMemory";
import { type PhoneView, phoneView, setPhoneView } from "./phoneView";
import { sameFields } from "../sameItems";
import { useNeedsYou, useUnreadDecisions } from "./useWorks";

const TABS: ReadonlyArray<{ readonly view: PhoneView; readonly word: string }> =
  [
    { view: "work", word: "Work" },
    { view: "chat", word: "Chat" },
  ];

const ConductorPhoneTabs: Component = () => {
  const needs = useNeedsYou();
  const memory = useMemoryNeed();
  const unread = useUnreadDecisions();
  /** What was decided for you and not read — the Work tab's quiet mark, the
   *  same reading the Conductor tab's is taken from. */
  const toRead = createMemo(() => unread().length);
  /** What needs you in each view — a work with two questions is one, and the
   *  memory's proposals are one. Gated on the two counts: the needs-you list
   *  is rebuilt whenever any work moves, and both tabs' capsules read this. */
  const waiting = createMemo(
    (): Record<PhoneView, number> => ({
      work: new Set(needs().map((one) => one.work)).size,
      chat: memory() ? 1 : 0,
    }),
    { equals: sameFields },
  );
  return (
    <div
      data-testid="conductor-phone-tabs"
      role="tablist"
      aria-label="The Conductor"
      class="grid shrink-0 grid-cols-2 border-t border-edge bg-surface-1"
    >
      <For each={TABS}>
        {(tab) => (
          <button
            type="button"
            role="tab"
            data-testid="conductor-phone-tab"
            data-tab={tab.view}
            aria-selected={phoneView() === tab.view ? "true" : "false"}
            class={[
              "relative flex cursor-pointer items-center justify-center gap-1.5 py-3 text-sm font-semibold",
              phoneView() === tab.view
                ? "text-fg shadow-[inset_0_2px_0_0_var(--color-accent)]"
                : "text-fg-3",
            ]}
            onClick={() => setPhoneView(tab.view)}
          >
            {tab.word}
            <Show when={tab.view === "work" && toRead() > 0}>
              <span
                data-testid="conductor-phone-to-read"
                class="rounded-full border border-edge px-1 text-[0.6rem] font-normal text-fg-3 tabular-nums"
              >
                {toRead()} to read
              </span>
            </Show>
            <Show when={waiting()[tab.view] > 0}>
              <span
                data-testid="conductor-phone-tab-badge"
                class="rounded-full bg-alert px-1.5 text-[0.65rem] leading-4 text-surface-0 tabular-nums"
              >
                {waiting()[tab.view]}
              </span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
};

export default ConductorPhoneTabs;

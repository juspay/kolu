/** A WORK'S TERMINALS AS ICONS — one per member, on the card and on a
 *  needs-you card. Each icon is a press of its own that opens that terminal's
 *  Look, the live window the dock row and the terminal's own row open; a
 *  sleeping or gone terminal has no screen, so its icon is not a button, and
 *  its tooltip says what it is. The full table of terminals, with roles,
 *  names and Take over, is in the picked work. */

import { StatePip } from "@kolu/solid-statepip";
import { TITLE_PIP_BOX } from "@kolu/solid-statepip/pipVariant";
import { type Component, For, Show } from "solid-js";
import { CONTEXTUAL_TIPS } from "../settings/tips";
import { useTips } from "../settings/useTips";
import { useShown } from "../ui/shown";
import { openPeek } from "./peek/usePeek";
import { terminalStatus } from "./terminalStatus";
import type { MemberLine } from "./workFacts";
import { ROLE_WORD } from "./workReadings";
import MemberPip from "./MemberPip";

const WorkMemberIcons: Component<{
  members: ReadonlyArray<MemberLine>;
}> = (props) => {
  // THE MOMENT an icon is worth announcing: a card is on screen with a
  // terminal that has a window to open. `announceTip` folds in the rest (this
  // surface shows tips, and this browser has not seen this one).
  const shown = useShown();
  useTips().announceTip(
    CONTEXTUAL_TIPS.workLook,
    () => shown() && props.members.some((one) => one.up),
  );
  return (
    <span
      data-testid="work-member-icons"
      class="flex min-w-0 shrink-0 items-center gap-1"
    >
      <For each={props.members} keyed={(one) => one.terminal}>
        {(one) => {
          const words = () => {
            const standing = one().standing;
            return standing === undefined
              ? "a terminal kolu cannot read"
              : terminalStatus(standing).state;
          };
          const label = () => `${ROLE_WORD[one().member.role]} · ${words()}`;
          return (
            <Show
              when={one().up ? one().split : null}
              fallback={
                <Show
                  when={one().split}
                  fallback={
                    <span
                      data-testid="work-member-icon"
                      data-ref={one().terminal}
                      title={label()}
                      class="flex shrink-0 items-center"
                    >
                      <StatePip variant="empty" class={TITLE_PIP_BOX} />
                    </span>
                  }
                >
                  {(ref) => (
                    <span
                      data-testid="work-member-icon"
                      data-ref={one().terminal}
                      title={label()}
                      class="flex shrink-0 items-center opacity-60"
                    >
                      <MemberPip at={ref()} standing={one().standing} />
                    </span>
                  )}
                </Show>
              }
            >
              {(ref) => (
                <button
                  type="button"
                  data-testid="work-member-icon"
                  data-ref={one().terminal}
                  data-up={one().up ? "" : undefined}
                  aria-label={`Look at ${label()}`}
                  title={`${label()} · press to look`}
                  class="flex cursor-pointer items-center rounded hover:bg-surface-2"
                  onClick={() => openPeek({ host: ref().host, id: ref().id })}
                >
                  <MemberPip at={ref()} standing={one().standing} />
                </button>
              )}
            </Show>
          );
        }}
      </For>
    </span>
  );
};

export default WorkMemberIcons;

/** The ONE Agents choice — two things that never fold into one: the SWITCH
 *  (the harnesses on a new terminal's PATH) and the PROFILE LIST stacked over
 *  them (`AgentsProfileList`), plus the agents the switch brings as chips, the
 *  fleet line, and the one writer behind all of them with its toasts.
 *  Settings → Agents and the welcome card's first-run step both render it, so
 *  neither keeps a copy of the control, the writer or a sentence; each lays
 *  the parts out in its own row (`children` receives them).
 *
 *  Settings' list writes each edit at once — the whole list, never touching
 *  the switch. The welcome step's list is DEFERRED: it starts EMPTY, whatever
 *  is stored (a list kept from before agents were switched off included —
 *  Juspay is never there unless picked in this step, from its one-click row
 *  above the list), is held here, and is written only by the step's button
 *  (`accept`: agents on with the list), so "Not now" leaves nothing chosen.
 *
 *  It writes only the preference; kolu-server pushes it to every host, and each
 *  host applies it to its NEXT new terminal. */

import type { Hint } from "../settings/SettingRow";
import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { agentDistroSettingEqual } from "@kolu/agent-distro/schema";
import { toast } from "solid-sonner";
import Toggle from "../ui/Toggle";
import { preferences, updatePreferences } from "../wire";
import {
  AGENTS_OFF_MEANS,
  type AgentsChange,
  agentChips,
  agentDistroChoice,
  agentDistroSettingOf,
  agentProfileRows,
  agentProfileTitle,
  agentToast,
  agentsHint,
  agentsStepHint,
  profileSuggestions,
  rememberProfiles,
} from "@kolu/agent-distro/status";
import AgentChips from "./AgentChips";
import AgentsFleetLine from "./AgentsFleetLine";
import AgentsProfileList from "./AgentsProfileList";
import { agentDistroToastIcon } from "./toastMark";
import {
  agentDistroListing,
  agentDistroSetting,
  agentDistroStored,
  agentFleetNow,
  agentProfilesNow,
  localAgentReceipt,
} from "./useAgentDistro";

/** Write the change — whole, through the one builder — and say what it did
 *  (colocated per the toast rule). A choice that changes nothing writes
 *  nothing. A reference the change adds is remembered for the add field's
 *  suggestions. A list edit while agents are off says nothing: it changes
 *  nothing new terminals get until they are on. */
function choose(change: AgentsChange): void {
  const stored = agentDistroStored();
  const next = agentDistroChoice(change, stored);
  if (next === undefined) return;
  if (stored !== null && agentDistroSettingEqual(next, stored)) return;
  const before = agentDistroSettingOf(stored).profiles;
  const added = next.profiles.filter((p) => !before.includes(p));
  updatePreferences({
    agentDistro: next,
    ...(added.length > 0
      ? {
          agentProfilesRecent: [
            ...rememberProfiles(preferences().agentProfilesRecent, added),
          ],
        }
      : {}),
  });
  if (!next.enabled) {
    if (change.on === false)
      toast(agentToast.off, {
        description: AGENTS_OFF_MEANS,
        icon: agentDistroToastIcon(),
      });
    return;
  }
  toast.success(agentToast.on(next.profiles), {
    icon: agentDistroToastIcon(),
  });
}

/** The parts a host row lays out. */
export interface AgentsChooserParts {
  /** The switch. */
  readonly control: JSX.Element;
  /** What off means (`undefined` until the listing arrives, and while agents
   *  are on) — the Settings form. */
  readonly hint: () => Hint | undefined;
  /** The welcome card's line: the package's agents by name. */
  readonly stepHint: () => string | undefined;
  /** The profile list — present only while agents are on, or in a deferred
   *  chooser (the welcome step, where it comes before the button). */
  readonly profiles: JSX.Element;
  /** The agents the setting brings, one chip each. */
  readonly chips: JSX.Element;
  /** The ONE fleet line — present only while agents are on. */
  readonly fleet: JSX.Element;
  /** Take the list held RIGHT NOW as the setting — the welcome step's button
   *  ("Done" while the agents are already on, "Turn on" when someone switched
   *  them off). A no-op until the listing arrives
   *  ({@link AgentsChooserParts.canAccept}). */
  readonly accept: () => void;
  /** Can the step's button be pressed? False until the listing arrives, and in
   *  a kolu built without agents. */
  readonly canAccept: () => boolean;
}

export default function AgentsChooser(props: {
  /** Hold the list until {@link AgentsChooserParts.accept} (the welcome step,
   *  which writes nothing until its button is pressed). */
  deferred?: boolean;
  children: (parts: AgentsChooserParts) => JSX.Element;
}): JSX.Element {
  const available = () => agentDistroListing()?.kind === "available";
  /** The deferred list: empty to start with, edited here, written by the
   *  step's button. */
  const [held, setHeld] = createSignal<readonly string[]>([]);
  const list = () =>
    props.deferred === true ? (
      // Its profiles are not the setting's yet, so kolu-server has built none
      // of them: the rows keep to their names.
      <AgentsProfileList
        rows={held().map((reference) => ({
          reference,
          title: agentProfileTitle(reference),
        }))}
        suggestions={profileSuggestions({
          recent: preferences().agentProfilesRecent,
          profiles: held(),
        })}
        prominentJuspay
        onChange={setHeld}
      />
    ) : (
      <AgentsProfileList
        rows={agentProfileRows(agentDistroSetting(), agentProfilesNow())}
        suggestions={profileSuggestions({
          recent: preferences().agentProfilesRecent,
          profiles: agentDistroSetting().profiles,
        })}
        onChange={(profiles) => choose({ profiles })}
      />
    );
  return props.children({
    control: (
      <Toggle
        enabled={agentDistroSetting().enabled}
        onChange={(on) => choose({ on })}
        testId="agents-switch"
        label="Coding agents in new terminals"
      />
    ),
    hint: () =>
      agentsHint({
        stored: agentDistroStored(),
        listing: agentDistroListing(),
      }),
    stepHint: () => agentsStepHint(agentDistroListing()),
    profiles: (
      <Show
        when={
          available() &&
          (props.deferred === true || agentDistroSetting().enabled)
        }
      >
        {list()}
      </Show>
    ),
    chips: (
      <AgentChips
        chips={agentChips({
          setting: agentDistroSetting(),
          listing: agentDistroListing(),
          localReceipt: localAgentReceipt(),
        })}
      />
    ),
    fleet: (
      <Show when={agentDistroSetting().enabled}>
        <AgentsFleetLine groups={agentFleetNow()} />
      </Show>
    ),
    // Read at PRESS time, never at mount: the list is edited after this
    // object is built, and a value captured here would freeze the first one.
    accept: () => {
      if (!available()) return;
      choose({ on: true, profiles: held() });
    },
    canAccept: available,
  });
}

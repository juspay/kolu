/** The tile header's agent-distro pill: the agent-distro mark, the profile in
 *  effect in the terminal (`agentChipProfile`) — as agent-distro answered for
 *  it after the spawn (`agents.effective`: a repository's own `plugin.json`
 *  composes over the stack), else the stack it was spawned
 *  with; nothing when it has neither — and the short hash of the exact package
 *  it pinned (dimmer). ONE button in the theme pill's treatment — the caller
 *  passes the tile chrome's shared class — and no pill at all when agents were
 *  off at spawn (the caller renders this only for a record that carries them).
 *
 *  Current, a click opens Settings at the Agents row, where the profiles for
 *  NEW terminals are changed. STALE (`agentStalenessOf`: a new terminal on this host
 *  would get different agents) the profile and hash dim, and — once there is
 *  something to restart into — the same pill grows a thin divider and an accent
 *  "↻ Restart", and the WHOLE pill becomes the restart: one element, one target.
 *  A live agent arms it first ("↻ Restart agent", or "Kill agent and restart"
 *  when agents are now off, for 5 s); a restart in flight dims the pill
 *  (`restartGuard.ts`). The tooltip says what this terminal has, what new ones
 *  get, and what a restart does.
 *
 *  The first pill a user ever sees is the moment to say where the setting lives,
 *  so it hands that moment (simply this pill being on screen) to `announceTip`,
 *  which folds "has this browser seen it" in: a pill that appears before the
 *  saved preferences do announces when they land instead of losing its tip. */

import { type Component, Show } from "solid-js";
import type { TerminalAgents } from "@kolu/agent-distro/schema";
import { CONTEXTUAL_TIPS } from "../settings/tips";
import { useTips } from "../settings/useTips";
import Tip from "../ui/Tip";
import AgentDistroLogo from "@kolu/agent-distro/solid";
import { agentBundleShortHash } from "@kolu/agent-distro/bundle";
import {
  agentChipLabel,
  agentChipProfile,
  type agentRestartAction,
  type AgentStaleness,
  agentStaleLabel,
} from "@kolu/agent-distro/status";
import { createRestartGuard } from "./restartGuard";

/** A stale pill's restart, when there is something to restart into. */
export interface ChipRestart {
  /** A live agent — the first press arms instead of acting. */
  readonly guarded: boolean;
  /** What the restart does (`agentRestartAction`): its labels, and whether it
   *  ends a live agent (painted in the warning colour when armed). */
  readonly action: ReturnType<typeof agentRestartAction>;
  /** Runs the restart (the caller selects the tile first); settles when done. */
  readonly run: (e: MouseEvent) => Promise<unknown>;
}

const AgentProfileChip: Component<{
  /** The terminal record's `agents`. */
  agents: TerminalAgents;
  /** The tile chrome's shared button class (`TILE_BUTTON_CLASS`). */
  buttonClass: string;
  /** A click on a pill that is not restarting (opens Settings). */
  onClick: (e: MouseEvent) => void;
  /** This terminal's agents against what a new one gets (default current). */
  staleness?: AgentStaleness;
  /** The terminal's host, named as the host tab names it (`agentsWhere`). */
  where: string;
  /** Present when the pill is stale AND restartable: the pill IS the restart. */
  restart?: ChipRestart;
}> = (props) => {
  // The chip being on screen IS the moment: the first agent pill a user
  // sees is where to say the setting lives. The rest of the decision (this
  // surface shows tips, no browser has seen this one) is `announceTip`'s,
  // which re-answers it when the saved preferences land.
  useTips().announceTip(CONTEXTUAL_TIPS.agents, () => true);
  const stale = () =>
    props.staleness?.kind === "stale" ? props.staleness : undefined;
  let lastClick: MouseEvent | undefined;
  const guard = createRestartGuard({
    guarded: () => props.restart?.guarded ?? false,
    restart: () => {
      const r = props.restart;
      const e = lastClick;
      return r === undefined || e === undefined ? Promise.resolve() : r.run(e);
    },
  });
  const label = () => {
    const s = stale();
    return s === undefined
      ? agentChipLabel(props.agents)
      : agentStaleLabel(s, props.where);
  };
  const action = () => {
    const a = props.restart?.action;
    return a === undefined ? "" : guard.armed() ? a.armedLabel : a.label;
  };
  return (
    <Tip label={<span class="block max-w-sm">{label()}</span>}>
      <button
        type="button"
        data-testid="tile-agent-chip"
        data-profile={agentChipProfile(props.agents)}
        data-hash={agentBundleShortHash(props.agents.bundle)}
        data-stale={stale() ? "" : undefined}
        data-restart={props.restart ? "" : undefined}
        data-armed={guard.armed() ? "" : undefined}
        disabled={guard.busy()}
        aria-busy={guard.busy() ? "true" : "false"}
        class={[
          `${props.buttonClass} gap-1.5 px-2 text-xs`,
          {
            "opacity-50 cursor-wait": guard.busy(),
            // Armed: the pill itself says "the next press acts" — a faint accent
            // wash, no heavier text.
            "bg-accent/10": guard.armed(),
          },
        ]}
        style={{ color: "var(--color-fg-3, currentColor)" }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (props.restart === undefined) {
            props.onClick(e);
            return;
          }
          e.stopPropagation();
          lastClick = e;
          guard.press();
        }}
        aria-label={`${props.restart ? `${action()} — ` : ""}${label()} Package: ${props.agents.bundle}`}
      >
        <AgentDistroLogo size={14} />
        <Show when={agentChipProfile(props.agents)}>
          {(profile) => (
            <span
              data-testid="tile-agent-profile"
              class={{ "opacity-75": stale() !== undefined }}
            >
              {profile()}
            </span>
          )}
        </Show>
        <span class="opacity-60 tabular-nums">
          {agentBundleShortHash(props.agents.bundle)}
        </span>
        <Show when={props.restart}>
          <span aria-hidden="true" class="h-3.5 w-px bg-current opacity-25" />
          <span
            data-testid="tile-agent-restart"
            class={
              guard.armed() && props.restart?.action.destructive
                ? "text-warning"
                : "text-accent"
            }
          >
            ↻ {action()}
          </span>
        </Show>
      </button>
    </Tip>
  );
};

export default AgentProfileChip;

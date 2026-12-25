/** `◆ Conductor` — the conversation's own tab, FIRST in the chrome bar's tab
 *  row.
 *
 *  The conversation is a PLACE you go, like a host, so it is drawn the way a
 *  place is drawn in this row: a tab, the same shape as the host tabs beside
 *  it (`.host-tab` — rounded top, sitting on the rail floor, a raised belly
 *  when it is where you are). It goes FIRST because it is the one place that
 *  reaches every host, and because a tab pinned before the hosts never moves
 *  when one joins or leaves.
 *
 *  What keeps it from reading as a host is everything a host tab carries that
 *  it does not: no connection dot (there is no connection of its own to
 *  report), the ◆ mark — and its OWN COLOUR, which no
 *  host has. `--color-conductor` is a theme token (light and dark, in
 *  `@kolu/theme`) and it stands in as this tab's `--host-hue`, so the host
 *  tabs' shared hover and lit belly paint it in the conductor's colour; unlike
 *  a host, it wears that colour AT REST too, because it is not one of a set
 *  you are choosing between — it is the one place that reaches all of them,
 *  and in grey it read as the weakest tab on the row. It is not a host
 *  anywhere else either: no host key, no entry in the host map, nothing in the
 *  host switcher's data model, and it is mounted beside the host strip, not
 *  inside it.
 *
 *  EXACTLY ONE TAB LOOKS CURRENT. While the conversation is on screen this tab
 *  is lit and no host tab is (`useActiveHostSelector` folds the conductor in);
 *  the host you came from is still remembered for the way back, just not
 *  painted. Pressing it enters the conversation and pressing it again does
 *  nothing, as with any tab — a host tab is the way back. `⌘⇧O` still toggles
 *  both ways.
 *
 *  Its badge is a TO-DO COUNT: how many things are waiting on YOU — each
 *  piece of work whose standing is "waiting on you", plus every question the
 *  conversation has asked that belongs to no work. It sits on the tab's
 *  top-right CORNER rather than inline, so the tab's width does not move when
 *  the number changes. ABSENT at zero, never a `0`: a badge that renders its
 *  own silence is one every reader has to parse before ignoring.
 *
 *  ONE VIOLET BADGE, AND ONE QUIETER MARK BESIDE IT. The badge is always the
 *  needs-you violet, because it only ever counts one thing: your turn. The
 *  mark says how many decisions made in your place you have not read — `N to
 *  read`, outlined and in neutral ink, never violet, because nothing waits on
 *  you there: it is something to read back. The two are differently shaped on
 *  purpose, so they are never read as one sum; the count of work in flight
 *  stays on the status line above the composer, where there is room to say
 *  what it counts. The tab itself washes violet while it is not the current
 *  one, the same `data-asking` channel a host tab uses. */

import { type Component, Show } from "solid-js";
import { ACTIONS } from "../input/actions";
import { formatKeybind } from "../input/keyboard";
import Tip from "../ui/Tip";
import { awayEndsAt } from "./awayClock";
import { useConductorAway, useConductorBadge } from "./useConductorFacts";
import { enterConductorMode, conductorMode } from "./useConductorMode";

const ConductorTab: Component = () => {
  // THE ONE DERIVATION, shared with the phone's entry (`useConductorFacts`):
  // two memos over primitives, so this tab re-renders when the count of work
  // or the ask moves and not when a row lands or a terminal somewhere ticks.
  const badge = useConductorBadge();
  // AWAY IS VISIBLE FROM A HOST TAB. A mode that changes who answers a
  // question must be readable without entering the conversation, so the mark
  // goes hollow and the tip says so — off the one shared derivation, the
  // same one the phone's entry reads.
  const away = useConductorAway();
  /** The tab's tip — and, while Away is on, until when: a tab marked away
   *  always carries the end, so this narrows rather than defaulting. */
  const awayTip = (): string => {
    const on = away();
    return on === null
      ? ""
      : ` · away until ${awayEndsAt(on.until)}: it decides what it can for you`;
  };
  /** ... and what has been decided for them and not read: quiet, because it
   *  is something to read back rather than something waiting on them. */
  const toReadTip = (): string =>
    badge.toRead() > 0
      ? ` · ${badge.toRead()} decided for you, not read yet`
      : "";
  return (
    <Tip
      label={`Conductor (${formatKeybind(ACTIONS.toggleConductor.keybind)})${awayTip()}${toReadTip()}`}
    >
      <button
        type="button"
        data-testid="conductor-tab"
        data-away={away() !== null}
        data-active={conductorMode() ? "" : undefined}
        data-asking={badge.waiting() > 0 && !conductorMode() ? "" : undefined}
        aria-current={conductorMode() ? "page" : undefined}
        // `--host-hue` and the resting ink come from `.conductor-tab`
        // (index.css), which feeds the host tabs' shared hover / lit-belly
        // rules with `--color-conductor` — the tab's own theme token, defined
        // light and dark in `@kolu/theme`. No colour is spelled here: a raw
        // hex on a tab is a tab that is wrong in one of the two themes.
        class={[
          "host-tab conductor-tab",
          conductorMode() ? "host-tab-active" : "host-tab-idle",
          "pointer-events-auto relative -mb-px flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-conductor/50",
        ]}
        onClick={() => enterConductorMode()}
      >
        {/* The ◆ inherits the tab's ink (`currentColor`): at rest that is the
            conductor's own colour, and on the lit tab it is the foreground the
            shared `.host-tab-active` sets — one mark, never two colour sources
            to disagree about which state it is in. */}
        <span aria-hidden="true">{away() === null ? "◆" : "◇"}</span>
        Conductor
        {/* A SECOND, QUIETER MARK: decisions made for you that you have not
            read. Outlined and in neutral ink rather than violet, because it
            is not a call to act — nothing waits on you — and differently
            shaped from the count, so the two are never read as one sum. */}
        <Show when={badge.toRead() > 0}>
          <span
            data-testid="conductor-to-read"
            data-to-read={badge.toRead()}
            class="rounded-full border border-edge px-1 text-[0.58rem] font-normal text-fg-3 tabular-nums"
          >
            {badge.toRead()} to read
          </span>
        </Show>
        <Show when={badge.waiting() > 0}>
          <span
            data-testid="conductor-badge"
            // The needs-you fact rides a DATA channel rather than a class
            // name: what a reader (and a test) asks is "is this the needs-you
            // badge", and reading that off a utility class would pin the
            // paint instead of the fact.
            data-asking=""
            data-waiting={badge.waiting()}
            // VIOLET, and only ever a number: this badge counts the things
            // waiting on you, so there is no second colour for a second
            // meaning and no dot standing in for a count of nothing.
            class="absolute -top-1.5 -right-1.5 min-w-4 rounded-full bg-alert px-1 text-center text-[0.6rem] font-semibold leading-4 text-surface-0"
          >
            {badge.waiting()}
          </span>
        </Show>
      </button>
    </Tip>
  );
};

export default ConductorTab;

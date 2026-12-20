/** The conversation's one-line readout: who it is signed in as, what it is
 *  running on, how full its context is — and the `⋯` that opens everything
 *  else it can be asked. What it is DOING is not here; it is the status line
 *  above the composer.
 *
 *  The context meter draws a FRACTION — `148k/200k` — never a percentage. The
 *  denominator is the compaction point, which is not a constant (200k and 1M
 *  are both ordinary, and it moves when the model does), so "80%" would read
 *  the same either way while meaning quite different amounts of work left.
 *  The denominator is the half you act on; the model's size is in the hover.
 *
 *  TWO POPOVERS, two triggers, two subjects: the model name opens the
 *  ADAPTER'S settings (every row there is an option the agent advertised),
 *  and the `⋯` opens what kolu can do to the conversation itself. Neither
 *  acts on its own press. */

import {
  AWAY_HOURS,
  type ConductorRow,
  type ConductorState,
} from "kolu-common/conductor";
import { type Component, createSignal, Show } from "solid-js";
import Tip from "../ui/Tip";
import { OptionMenu } from "../ui/OptionMenu";
import { getClockNow } from "../time/clock";
import { remainingUntil } from "../time/duration";
import { isDesktop } from "../useMobile";
import { awayEndsAt } from "./awayClock";
import ConductorMenu from "./ConductorMenu";
import ConductorSettings from "./ConductorSettings";
import MemoryChip from "./memory/MemoryChip";
import { helpSheet } from "./helpContent";
import { useShown } from "../ui/shown";
import { compactsTip } from "./compactsTip";
import { useConductor } from "./useConductor";
import { tokens } from "./tokens";

/** NO PHASE CHIP HERE. What the conversation is doing moved to the ONE status
 *  line directly above the composer (`ConductorStatus`), where a person is
 *  looking when they are about to speak to it — and where there is room to say
 *  what it is doing and for how long, not only one word. Two readouts of one
 *  fact, a column apart, is how a header chip comes to say `working` over a
 *  conversation that finished. */

const ConductorHeader: Component<{
  state: ConductorState;
  /** The transcript as it is drawn, for the menu's `Copy transcript`. */
  rows: readonly ConductorRow[];
  /** Opens the sign-in row from the menu's `Sign in…` / `Sign in again…`. */
  onSignIn: () => void;
}> = (props) => {
  // Both triggers as SIGNALS, handed to their popovers as READS: a bare
  // identifier prop is compiled to a snapshot taken when the popover is
  // created, so a plain `let` would anchor a panel to whatever the variable
  // held at that instant — `undefined` for a trigger built later.
  const [modelEl, setModelEl] = createSignal<HTMLButtonElement>();
  const [menuEl, setMenuEl] = createSignal<HTMLButtonElement>();
  // BOTH POPOVERS WITHDRAW WHEN THE PANE GOES BEHIND A HOST TAB. They are
  // PORTALLED to the document, so they are not hidden by the pane's own
  // `content-visibility` — an open `⋯` panel would stay on screen over
  // somebody's terminals, taking clicks and `Escape` for a conversation that
  // is no longer the view. Closing them is the retained pane's side of the
  // bargain: everything IN the pane is kept, everything it put on top of the
  // page is taken back.
  //
  // Each flag is EDITABLE STATE RESET BY A SOURCE, which is what the
  // function form of `createSignal` is: the press writes it, and the pane
  // going behind a tab takes it back in that same flush — no effect closing
  // them one pass later.
  const shown = useShown();
  const [settingsOpen, setSettingsOpen] = createSignal<boolean>(
    (prev) => shown() && (prev ?? false),
  );
  const [menuOpen, setMenuOpen] = createSignal<boolean>(
    (prev) => shown() && (prev ?? false),
  );
  /** The context meter, only when both facts it draws are here: how full the
   *  conversation is, and where it is compacted. */
  const meter = () => {
    const usage = props.state.usage;
    const compactsAt = props.state.compactsAt;
    return usage === null || compactsAt === null
      ? null
      : { used: usage.used, size: usage.size, compactsAt };
  };
  const identity = () => props.state.identity;
  const conductor = useConductor();
  /** Away, as this row draws it — off the state the pane already hands in,
   *  the same field every other face reads. */
  const away = () => props.state.away;
  const [awayEl, setAwayEl] = createSignal<HTMLButtonElement>();
  // THE MENU THE PRESS OPENS, while Away is OFF — a length has to be picked
  // before it can be on. Same function-form flag as the two above, and closed
  // by the same two sources: the pane going behind a tab, and Away no longer
  // being off (the server turned it on, or the frame says it ended).
  const [awayOpen, setAwayOpen] = createSignal<boolean>(
    (prev) => shown() && away() === null && (prev ?? false),
  );
  /** The five lengths, as menu rows — the very list the server decodes, so
   *  the menu cannot offer a length it would refuse. */
  const awayOptions = AWAY_HOURS.map((hours) => ({
    value: String(hours),
    label: hours === 1 ? "1 hour" : `${hours} hours`,
  }));
  /** The browser's clock, once — every readout below ticks off this one
   *  shared interval rather than starting a second. */
  const now = getClockNow();
  /** WHAT THE PILL SAYS: the time left while it is on, on that clock. The
   *  ladder draws its dash if the clock has run past the end and no frame
   *  has arrived yet. */
  const awayPill = (): string => {
    const on = away();
    return on === null ? "Away" : `Away · ${remainingUntil(on.until, now())}`;
  };
  /** WHAT THE SWITCH DOES, and — while it is on — until when. */
  const awayTip = (): string => {
    const on = away();
    return on === null
      ? "Pick how long you will be gone: the Conductor decides what it can and holds the rest for you."
      : `Away until ${awayEndsAt(on.until)}. Press when you are back.`;
  };
  /** KNOWN signed in — which only changes what the menu's door is CALLED. The
   *  cell's rule is that silence is not logged out, so `null` reads as
   *  `Sign in…`: an agent that never said is one a person may still have to
   *  sign in. */
  const signedIn = () => {
    const who = identity();
    return who !== null && who.kind !== "none";
  };

  return (
    /* ONE TYPE SIZE AND ONE LINE-HEIGHT FOR THE WHOLE ROW, set here and
       inherited by every child (`leading-4` is a LENGTH, so it does not
       re-scale per font-size the way an inherited unitless 1.5 does).

       This row read as five different heights because each child carried its
       own size and its own leading, and two of them sit inside a `Tip`
       wrapper whose line box was struck at the row's old 16px/24px: a 10px
       pill baseline-aligned inside a 16px strut sits ~3px BELOW the centre of
       everything beside it. One inherited line-height removes the strut
       mismatch; `items-center` then centres every box on one line. A child
       that needs its own size (the mark) may still set one — what it must
       never set is its own line-height. */
    <header class="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-edge font-mono text-[0.65rem] leading-4">
      {/* The mark and the name, on a desktop only: on a phone the pull handle
          right above already reads `◆ Conductor`, and a screen that says the
          same name twice reads as two things. */}
      <Show when={isDesktop()}>
        <span
          data-testid="conductor-header-name"
          class="flex items-center gap-2.5"
        >
          {/* Its own SIZE (a mark reads small at the row's 10px), never its own
              leading — `/4` holds the row's 16px line box, which is what keeps
              its box the same height as the words beside it. A bare `text-sm`
              would ship Tailwind's own 20px leading and quietly make this one
              child a taller line than the row. */}
          <span class="text-busy text-sm/4">◆</span>
          <span class="font-extrabold tracking-[0.14em] text-fg-2">
            CONDUCTOR
          </span>
        </span>
      </Show>
      {/* The phase chip stood here — see the note above this component. */}
      {/* ABSENT when the agent said nothing. Silence is not "logged out" — a
          known logged-out state arrives as its own payload and says so here.
          It is the one chip that GIVES WAY (`min-w-0`, its words truncated):
          the row heads a chat panel of fixed measure, and with the memory's
          chip on it too a narrow desktop would otherwise push the `?` and
          the `⋯` menu past the panel's edge. */}
      <Show when={identity()}>
        {(who) => (
          <Tip
            class="flex min-w-0 items-center"
            label={who().account?.email ?? who().detail ?? who().label}
          >
            <span
              data-testid="conductor-identity"
              data-identity-kind={who().kind ?? undefined}
              class="text-fg-3 rounded-full border border-edge px-2 py-px truncate max-w-[12rem]"
            >
              {who().kind === "none" ? "not signed in" : who().label}
            </span>
          </Tip>
        )}
      </Show>
      {/* The agent's name stands in until it has said which model it is on —
          the control is the session's settings door either way, and a door
          that appears only once a model is known is a door you cannot find
          when the model is the thing you wanted to set.

          Its dashed line is an UNDERLINE, not a bottom border: a border is
          part of the box, so it pushed the words half a pixel up off the row's
          centre line. The affordance has to be free of the layout. */}
      <button
        type="button"
        ref={setModelEl}
        data-testid="conductor-model"
        class="text-fg-3 hover:text-fg underline decoration-dashed decoration-edge-bright underline-offset-[3px] cursor-pointer truncate max-w-[14rem]"
        onClick={() => setSettingsOpen(!settingsOpen())}
      >
        {props.state.model?.name ?? props.state.agentName}
      </button>
      <div class="flex-1" />
      {/* THE AWAY SWITCH — the one control on this row that changes WHO
          ANSWERS a question, so it stands on the row a person reads before
          they speak, and it says which way it is at rest rather than only in
          its tip. Off, the press opens the five lengths and asks the server
          nothing; a pick turns Away on. On, the pill reads the time left and
          one press turns it off at once, with no confirm: nothing happens
          until the next question, and every decision it leads to is recorded
          and marked on the work. */}
      <Tip class="flex items-center" label={awayTip()}>
        <button
          type="button"
          ref={setAwayEl}
          role="switch"
          data-testid="conductor-away"
          aria-checked={away() === null ? "false" : "true"}
          aria-label="Away"
          aria-haspopup={away() === null ? "menu" : undefined}
          aria-expanded={
            away() === null ? (awayOpen() ? "true" : "false") : undefined
          }
          // ON is the conductor's own theme token, filled; OFF is the
          // outline every quiet chip on this row wears. No hex here: a raw
          // colour is one that is wrong in one of the two themes.
          class={[
            "cursor-pointer rounded-full border px-2 py-px",
            away() === null
              ? "border-edge text-fg-3 hover:text-fg"
              : "border-conductor bg-conductor font-semibold text-surface-0",
          ]}
          onClick={() =>
            away() === null
              ? setAwayOpen(!awayOpen())
              : conductor.setAway({ kind: "back" })
          }
        >
          {awayPill()}
        </button>
      </Tip>
      <OptionMenu
        triggerRef={() => awayEl()}
        open={awayOpen}
        onDismiss={() => setAwayOpen(false)}
        anchor="bottom-end"
        heading="Away for"
        options={awayOptions}
        onSelect={(value) => {
          const hours = AWAY_HOURS.find((one) => String(one) === value);
          // The rows are built from this same list, so a value outside it can
          // only mean the two have drifted apart — say so rather than
          // swallowing a pick.
          if (hours === undefined)
            throw new Error(
              `the Away menu offered ${JSON.stringify(value)}, which is not one of the lengths kolu offers`,
            );
          conductor.setAway({ kind: "away", hours });
        }}
        testIdPrefix="conductor-away"
      />
      <MemoryChip />
      <Show when={meter()}>
        {(m) => (
          <Tip
            class="flex items-center"
            label={
              <>
                <span class="block">
                  Context used — tokens in the conversation, and where it is
                  compacted.
                </span>
                <span class="block" data-testid="conductor-usage-compacts">
                  {compactsTip(props.state.agentName, m().compactsAt, m().size)}
                </span>
              </>
            }
          >
            <span
              data-testid="conductor-usage"
              class="flex items-center gap-1.5"
            >
              <span class="block h-1 w-16 rounded-full bg-surface-3 overflow-hidden">
                <span
                  class="block h-full bg-accent"
                  style={{
                    width: `${Math.min(100, Math.round((m().used / m().compactsAt) * 100))}%`,
                  }}
                />
              </span>
              <span class="text-fg-3">
                {tokens(m().used)}/{tokens(m().compactsAt)}
              </span>
            </span>
          </Tip>
        )}
      </Show>
      {/* THE HELP, ONE PRESS AWAY on a desktop: the same sheet the `⋯`
          menu's How to use opens. A phone has the menu entry alone — its
          header is one short row under the pull handle. Its own size, like
          the mark; the row's `leading-4` keeps its box the row's height. */}
      <Show when={isDesktop()}>
        <Tip class="flex items-center" label="How to use the Conductor">
          <button
            type="button"
            data-testid="conductor-help-open"
            aria-label="How to use the Conductor"
            class="text-fg-3 hover:text-fg cursor-pointer px-1 text-sm/4 font-semibold"
            onClick={() => helpSheet.openDialog()}
          >
            ?
          </button>
        </Tip>
      </Show>
      {/* A MENU AFFORDANCE, and nothing else. This button used to start a
          new session on the press — a `⋯` that acted, which is the one thing
          a `⋯` may never do.

          Its own size, like the mark — a `⋯` at the row's 10px is a speck; the
          row's `leading-4` keeps its box the same height as the rest. */}
      <Tip class="flex items-center" label="Conversation menu">
        <button
          type="button"
          ref={setMenuEl}
          data-testid="conductor-menu"
          aria-haspopup="menu"
          aria-expanded={menuOpen() ? "true" : "false"}
          class="text-fg-3 hover:text-fg cursor-pointer px-1 text-base/4"
          onClick={() => setMenuOpen(!menuOpen())}
        >
          ⋯
        </button>
      </Tip>
      <ConductorSettings
        options={props.state.options}
        triggerRef={modelEl()}
        open={settingsOpen()}
        onOpenChange={setSettingsOpen}
      />
      <ConductorMenu
        rows={props.rows}
        triggerRef={menuEl()}
        open={menuOpen()}
        onOpenChange={setMenuOpen}
        working={props.state.phase === "working"}
        signedIn={signedIn()}
        onSignIn={props.onSignIn}
        servers={props.state.servers}
      />
    </header>
  );
};

export default ConductorHeader;

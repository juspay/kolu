/**
 * Tip state — singleton module. Persists seen tips in server state.
 * Tips render via `<TipBanner />` (top-center floating pill), kept
 * separate from the bottom-right toast stream so they don't get lost
 * among success / error notifications.
 *
 * WHO DECIDES AND WHO WRITES. A contextual tip has three parties, and they
 * are deliberately three:
 *
 *  - the SURFACE that knows the moment worth announcing (a second dock
 *    section, the first steerable conversation). It folds {@link tipDue} into
 *    its own effect's COMPUTE, so the moment and "has this browser seen it"
 *    are one tracked fact and the effect phase only acts;
 *  - this module's {@link raiseTip}, the act: it gives the tip the banner and
 *    reads nothing, so it is safe from an effect's second function;
 *  - the LET-GO — the auto-dismiss timer and the dismiss button — which
 *    writes the seen mark. A tip is seen when it has HAD the banner, and both
 *    of those are outside the reactive graph, so the mark can never feed back
 *    into the effect that decided to show it.
 *
 * WHY THE MARK IS NOT WRITTEN AT THE SHOW. It used to be: the show and the
 * mark were one act, so a reload inside a tip's eight seconds never showed
 * it again. That act can no longer exist. The surface decides in its
 * compute, which READS the seen list, so a mark written from its arm is the
 * effect writing its own source (`EFFECT_WRITES_OWN_SOURCE`), and a mark
 * read there is a strict read; moving the write to a second effect over
 * `activeTip` only relays the same cycle through two effects, which Solid
 * reports as well. So the mark lands at the let-go, and the one behaviour
 * that differs is a reload within the display window: that tip shows once
 * more.
 */

import type { TerminalId } from "kolu-common/surface";
import {
  type Accessor,
  createEffect,
  createSignal,
  onCleanup,
} from "solid-js";
import { showsAmbientTips } from "../capabilities";
import { preferences, preferencesArrived, updatePreferences } from "../wire";
import { AMBIENT_TIPS, type Tip, type TipId } from "./tips";

const isPWA = window.matchMedia("(display-mode: standalone)").matches;
// Drop the install tip only when already installed. Its "install from your
// browser menu" copy works over plain http too — manual install isn't gated on a
// secure context (only the one-click prompt and the app badge are).
const ambientPool = AMBIENT_TIPS.filter(
  (t) => !(isPWA && t.id === "amb-pwa-install"),
);

// HOST-SCOPING: host-INDEPENDENT by design — tips derive from the host-independent
// `preferences().seenTips`/`.startupTips` and browser `matchMedia`; onboarding has no
// per-host fact (no terminal ids/layout/focus/MRU).
const [activeTipSignal, setActiveTip] = createSignal<Tip | null>(null);

/** Reactive accessor for the tip currently displayed by `<TipBanner />`. */
export const activeTip: Accessor<Tip | null> = activeTipSignal;

/** WHICH TIP HAS THE BANNER — the banner's own imperative state, written by
 *  the acts below (never from a compute) and read by those same acts:
 *  {@link dismissTip} needs the tip it is letting go of, and the startup
 *  trigger's arm needs "is a tip already showing". It is not a mirror of
 *  {@link activeTip}: that signal is for READERS of the banner, this fact is
 *  the banner's own, and the arm that asks it is the arm that writes it. */
let bannerHolder: Tip | null = null;

/** How long a tip stays on screen before the banner auto-dismisses it.
 *  Owned here (not in the banner) so the state module fully controls
 *  "how a tip is displayed and for how long" — the banner is just the
 *  rendering surface. */
const TIP_DURATION_MS = 8000;
let autoDismissTimer: number | null = null;

/** The app's opening second: a startup tip waits it out before taking the
 *  banner, so the first thing a new workspace shows is the workspace. */
const STARTUP_TIP_DELAY_MS = 1000;

function cancelAutoDismiss() {
  if (autoDismissTimer !== null) {
    window.clearTimeout(autoDismissTimer);
    autoDismissTimer = null;
  }
}

/** THE BANNER LETS `tip` GO — it has had its turn on screen, so it is seen.
 *  Reached from the auto-dismiss timer and the dismiss button, both outside
 *  the reactive graph: the mark is written where it is CAUSED (the showing
 *  ended), never from the effect whose compute reads it. */
function letGo(tip: Tip) {
  bannerHolder = null;
  setActiveTip(null);
  markSeen(tip.id);
}

/** Give `tip` the banner. Reads nothing reactive, so an effect's second
 *  function may call it — the decision belongs to the caller's compute
 *  ({@link tipDue}). A tip that replaces another leaves the one it replaced
 *  UNMARKED: it never had its turn, so its next trigger shows it. */
function present(tip: Tip) {
  cancelAutoDismiss();
  bannerHolder = tip;
  setActiveTip(tip);
  autoDismissTimer = window.setTimeout(() => {
    autoDismissTimer = null;
    letGo(tip);
  }, TIP_DURATION_MS);
}

/** Hide the active tip (banner slides away) — the dismiss button's handler.
 *  Dismissing IS having seen it, so it marks. */
export const dismissTip = () => {
  const showing = bannerHolder;
  cancelAutoDismiss();
  if (showing === null) {
    setActiveTip(null);
    return;
  }
  letGo(showing);
};

function seen(): Set<TipId> {
  return new Set(preferences().seenTips);
}

/** Mark tip `id` seen. Before the saved preferences arrive `seenTips` reads
 *  the empty default, and a write built from it would overwrite the user's
 *  whole list — so marking then is a caller bug, and it throws. No tip can be
 *  shown before they arrive ({@link tipDue}), so no let-go can either. */
function markSeen(id: TipId) {
  if (!preferencesArrived())
    throw new Error(
      `markSeen(${id}) before the saved preferences arrived — it would overwrite seenTips`,
    );
  const s = seen();
  s.add(id);
  updatePreferences({ seenTips: [...s] });
}

/** IS `tip` STILL DUE — does this surface show tips, have the saved
 *  preferences (which answer "seen") arrived, and is it unseen. A TRACKED
 *  read, for a compute: a surface watching for the moment worth announcing
 *  folds it into its own effect's compute beside the moment, so the arm has
 *  nothing left to read. Before the preferences arrive it is simply false,
 *  and the compute re-answers when they land — a moment that happened too
 *  early waits by derivation, with nothing queued anywhere. */
function tipDue(tip: Tip): boolean {
  return showsAmbientTips() && preferencesArrived() && !seen().has(tip.id);
}

/** Show `tip` — the act behind a due decision, for the arm of the effect
 *  that decided it. It marks nothing: the let-go does that. */
function raiseTip(tip: Tip) {
  present(tip);
}

/** Raise a contextual tip from OUTSIDE the graph — a click handler, a
 *  command, a component's `onSettled`. It consults {@link tipDue} itself,
 *  which those callers may do, and shows the tip in the turn they called.
 *
 *  An effect's second function must NOT use this: its reads would be strict
 *  reads there. Such a caller asks `tipDue` in its compute and calls
 *  {@link raiseTip}. */
function showTipOnce(tip: Tip) {
  if (!tipDue(tip)) return;
  present(tip);
}

/** Internal pure peek — picks a tip without marking it seen. A tracked read
 *  (JSX, a compute); before the saved preferences arrive it has nothing to
 *  pick from. */
function pickAmbientTip(): Tip | null {
  if (!showsAmbientTips()) return null;
  if (!preferencesArrived()) return null;
  const unseen = ambientPool.filter((t) => !seen().has(t.id));
  const pool = unseen.length > 0 ? unseen : ambientPool;
  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}

/** Text-only peek for surfaces that render tip text without "consuming"
 *  the tip (palette footer). Does not mark the tip seen so the banner's
 *  unseen pool is not drained by incidental glances. */
function peekAmbientTipText(): string {
  return pickAmbientTip()?.text ?? "";
}

/**
 * Wire up state-driven tip triggers. Call once from the app root.
 * Event-driven tips (pill click, theme button) stay at their call sites.
 */
function initTipTriggers(deps: { terminalIds: Accessor<TerminalId[]> }) {
  // THE STARTUP TIP waits for the app's opening second AFTER THE FIRST
  // TERMINAL: the banner belongs beside a workspace, and a workspace that
  // has only just appeared is the thing to show first, so the second is
  // counted from the terminal that appeared, not from the app's own start
  // (over an empty workspace there is nothing to show a tip over, and
  // nothing to wait out). The wait is on wall-clock time, which the graph
  // does not contain; it is armed once and cleared with the triggers, so a
  // disposed root cancels it instead of firing into a gone view.
  const [openingSecondPassed, setOpeningSecondPassed] = createSignal(false);
  let openingWait: number | null = null;
  onCleanup(() => {
    if (openingWait !== null) window.clearTimeout(openingWait);
  });
  createEffect(
    () => deps.terminalIds().length > 0,
    (hasTerminal) => {
      if (!hasTerminal || openingWait !== null) return;
      openingWait = window.setTimeout(
        () => setOpeningSecondPassed(true),
        STARTUP_TIP_DELAY_MS,
      );
    },
    { name: "startupTipOpeningSecond" },
  );
  let startupFired = false;
  createEffect(
    // WHICH TIP, decided here: the setting, the surface and the unseen pool
    // are all read in the compute, so the arm only shows what it is handed.
    () =>
      openingSecondPassed() &&
      deps.terminalIds().length > 0 &&
      preferencesArrived() &&
      preferences().startupTips
        ? pickAmbientTip()
        : null,
    (tip) => {
      if (startupFired || tip === null) return;
      // A contextual tip that got there first keeps the banner: shown once
      // and already on screen, it must not be replaced a second after it
      // appeared, before anyone read it. The plain holder answers that here.
      if (bannerHolder !== null) return;
      startupFired = true;
      present(tip);
    },
    { name: "startupTip" },
  );
}

export function useTips() {
  return {
    showTipOnce,
    tipDue,
    raiseTip,
    peekAmbientTipText,
    initTipTriggers,
    startupTips: () => preferences().startupTips,
    setStartupTips: (on: boolean) => updatePreferences({ startupTips: on }),
  } as const;
}

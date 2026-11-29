/**
 * Tip state — singleton module. Persists seen tips in server state.
 * Tips render via `<TipBanner />` (top-center floating pill), kept
 * separate from the bottom-right toast stream so they don't get lost
 * among success / error notifications.
 */

import type { TerminalId } from "kolu-common/surface";
import {
  type Accessor,
  createEffect,
  createSignal,
  onSettled,
  untrack,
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

/** WHICH TIP HAS THE BANNER, answered in the frame it was taken. The signal
 *  above is the rendering mirror: a write to it is staged, so a reader in the
 *  same frame — the pre-preferences queue drains in ONE synchronous loop — is
 *  served the committed value and every queued tip would believe the banner
 *  free. This plain variable is the authority those decisions read. */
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

function present(tip: Tip) {
  cancelAutoDismiss();
  bannerHolder = tip;
  setActiveTip(tip);
  autoDismissTimer = window.setTimeout(() => {
    autoDismissTimer = null;
    bannerHolder = null;
    setActiveTip(null);
  }, TIP_DURATION_MS);
}

/** Hide the active tip (banner slides away). */
export const dismissTip = () => {
  cancelAutoDismiss();
  bannerHolder = null;
  setActiveTip(null);
};

/** THE POLICY A RAISE CONSULTS, as PLAIN FACTS: whether this surface shows
 *  tips at all, whether a startup tip is wanted, and which tips this browser
 *  has already seen. Null until the saved preferences arrive — "once, ever"
 *  has no answer before them.
 *
 *  Plain, not read off the signals, because of where a raise happens. The
 *  common caller is the second function of an effect watching for the moment
 *  worth announcing, and a reactive read there is a strict read Solid tells
 *  you to move into a tracking scope — while moving THIS read into those
 *  surfaces' compute would feed every raise back into the effect that made
 *  it (the mark is what the compute would read). So the facts are taken in
 *  the compute of the ONE effect that owns them ({@link initTipTriggers})
 *  and every raise reads the plain copy — the same split `bannerHolder`
 *  makes for "which tip has the banner". */
let policy: {
  shows: boolean;
  startupTips: boolean;
  seen: Set<TipId>;
} | null = null;

/** Mark tip `id` seen — in the policy this browser answers from, and in the
 *  saved preferences behind it. Before those arrive there is no list to
 *  extend and a write built from the empty default would overwrite the
 *  user's whole list, so marking then is a caller bug, and it throws. */
function markSeen(id: TipId) {
  if (policy === null)
    throw new Error(
      `markSeen(${id}) before the saved preferences arrived — it would overwrite seenTips`,
    );
  policy.seen.add(id);
  updatePreferences({ seenTips: [...policy.seen] });
}

/** Work waiting for the saved preferences: until they arrive, "seen" cannot be
 *  answered, so a tip cannot be shown "once". Drained by `initTipTriggers`. */
const awaitingPreferences: (() => void)[] = [];

/** Run `fn` now if the saved preferences are here, else once they arrive. */
function whenPreferencesArrive(fn: () => void) {
  if (policy !== null) fn();
  else awaitingPreferences.push(fn);
}

/** Raise a contextual tip: show it once, ever, and mark it seen.
 *
 *  A COMMAND, answered in the turn it was raised. Callable from ANYWHERE — a
 *  click handler, a component's `onSettled`, and (the common shape) the
 *  second function of an effect that watches for the moment worth
 *  announcing. Each of those reads its own cause in its own compute; the
 *  consult below reads no reactive state at all (see {@link policy}), so
 *  there is nothing here to defer to a later callback.
 *
 *  Raised before the saved preferences arrive it waits for them — "seen"
 *  cannot be answered yet — and if another tip is showing by the time they
 *  land it is dropped unmarked, so its next trigger shows it. */
function showTipOnce(tip: Tip) {
  if (policy === null) {
    whenPreferencesArrive(() => {
      if (bannerHolder === null) showTipOnce(tip);
    });
    return;
  }
  if (!policy.shows) return;
  if (policy.seen.has(tip.id)) return;
  markSeen(tip.id);
  present(tip);
}

/** Internal pure peek — picks a tip without marking it seen. Reads the plain
 *  policy, as every act here does: a peek can be taken from the palette's
 *  JSX, from a timer, or from an effect's second function, and the module
 *  answers all three the same way. Before the saved preferences arrive it
 *  has nothing to pick from (callers wait or peek again). */
function pickAmbientTip(): Tip | null {
  const now = policy;
  if (now === null || !now.shows) return null;
  const unseen = ambientPool.filter((t) => !now.seen.has(t.id));
  const pool = unseen.length > 0 ? unseen : ambientPool;
  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}

/** Text-only peek for surfaces that render tip text without "consuming"
 *  the tip (palette footer). Does not mark the tip seen so the banner's
 *  unseen pool is not drained by incidental glances. */
function peekAmbientTipText(): string {
  return pickAmbientTip()?.text ?? "";
}

/** Atomic: pick an ambient tip, mark it seen, show it in the banner. */
function showAmbientTip() {
  const tip = pickAmbientTip();
  if (!tip) return;
  markSeen(tip.id);
  present(tip);
}

/** Show a random tip in the banner on startup, if the setting is on — unless a
 *  tip is already showing: a contextual tip (shown once, already marked seen)
 *  must not be replaced a second after it appeared, before anyone read it. */
function showStartupTip() {
  if (policy === null) {
    whenPreferencesArrive(showStartupTip);
    return;
  }
  if (bannerHolder !== null) return;
  if (policy.startupTips) showAmbientTip();
}

/**
 * Wire up state-driven tip triggers. Call once from the app root.
 * Event-driven tips (pill click, theme button) stay at their call sites.
 */
function initTipTriggers(deps: { terminalIds: Accessor<TerminalId[]> }) {
  // THE POLICY, TAKEN IN THIS COMPUTE and seated as the plain facts a raise
  // consults from anywhere (see `policy`) — and with it, the tips raised
  // before the saved preferences arrived, run in the flush they arrive in.
  // A queued tip is a command consulting the preferences it waited for,
  // exactly as a click-raised tip does.
  //
  // The ARRIVAL and the startup setting are TRACKED, so a saved frame and a
  // settings toggle both move the policy. The SEEN LIST is a deliberate
  // one-time snapshot: it is the seed of this browser's own record (Solid's
  // shape for the seed of local editable state), and tracking it would put
  // this effect downstream of the marks a raise writes — releasing a queued
  // tip marks it, so the release would relay its own cause.
  createEffect(
    () => {
      const shows = showsAmbientTips();
      if (!preferencesArrived()) return null;
      return {
        shows,
        startupTips: preferences().startupTips,
        seed: untrack(() => [...preferences().seenTips]),
      };
    },
    (taken) => {
      if (taken === null) return;
      policy = {
        shows: taken.shows,
        startupTips: taken.startupTips,
        seen: policy?.seen ?? new Set(taken.seed),
      };
      for (const fn of awaitingPreferences.splice(0)) fn();
    },
    { name: "tipPolicy" },
  );
  // THE STARTUP TIP waits for two facts, and neither is a deferral. The
  // first is the app's own opening second — a wait this module SETS UP and
  // tears down with the triggers, so a disposed root cancels it instead of
  // firing into a gone view. The second is a terminal to show the tip over:
  // the banner belongs beside a workspace, not over the empty state.
  const [openingSecondPassed, setOpeningSecondPassed] = createSignal(false);
  onSettled(() => {
    const timer = window.setTimeout(
      () => setOpeningSecondPassed(true),
      STARTUP_TIP_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  });
  let startupFired = false;
  createEffect(
    () => openingSecondPassed() && deps.terminalIds().length > 0,
    (due) => {
      if (startupFired || !due) return;
      startupFired = true;
      showStartupTip();
    },
    { name: "startupTip" },
  );
}

export function useTips() {
  return {
    showTipOnce,
    peekAmbientTipText,
    initTipTriggers,
    startupTips: () => preferences().startupTips,
    setStartupTips: (on: boolean) => updatePreferences({ startupTips: on }),
  } as const;
}

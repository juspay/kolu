// @vitest-environment happy-dom
/**
 * WHO DECIDES, WHO SHOWS, WHO MARKS.
 *
 * A contextual tip is decided in the COMPUTE of the surface that knows the
 * moment (`tipDue` beside the moment itself), shown by an arm that reads
 * nothing (`raiseTip`), and marked seen by the LET-GO — the auto-dismiss
 * timer or the dismiss button, both outside the reactive graph. That last
 * split is what keeps the decision honest: the deciding effect READS the
 * seen list, so a mark written from that same effect would be an effect
 * feeding its own source, and a mark written from a compute-assigned mirror
 * would be the same hiding one level down.
 *
 * The reader here is the REAL one: `<TipBanner />`, mounted, beside a reader
 * of `activeTip()` that records every value it is handed. Each case drives
 * its source at least three times, counts the reader, and asserts an empty
 * diagnostics drain — the drain is what would catch a reactive read in an
 * effect callback (`STRICT_READ_UNTRACKED`), a mark feeding back into the
 * compute that decided it (`EFFECT_WRITES_OWN_SOURCE`) or a torn frame
 * (`EFFECT_RELAY_TEAR`).
 */

import type { TerminalId } from "kolu-common/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import TipBanner from "./TipBanner";
import type { Tip } from "./tips";
import { activeTip, dismissTip, useTips } from "./useTips";

const TERMINAL = "11111111-1111-4111-8111-111111111111" as TerminalId;

type Prefs = { seenTips: string[]; startupTips: boolean };

const state = vi.hoisted(() => ({
  arrive: undefined as unknown as () => void,
  seenTips: undefined as unknown as () => string[],
  setStartupTips: undefined as unknown as (on: boolean) => void,
}));

// The saved preferences are the wire's own cell, and the fake is its shape:
// a STORE whose leaves move (`useCell`'s local-authority arm is a
// `createStore` a patch reconciles into), seeded once when the first server
// frame arrives.
vi.mock("../wire", async () => {
  const { createStore } = await import("solid-js");
  const [cell, setCell] = createStore<{ saved: Prefs | undefined }>({
    saved: undefined,
  });
  state.arrive = () => {
    setCell((s) => {
      if (s.saved === undefined) s.saved = { seenTips: [], startupTips: false };
    });
  };
  state.seenTips = () => [...(cell.saved?.seenTips ?? [])];
  state.setStartupTips = (on: boolean) => {
    setCell((s) => {
      if (s.saved) s.saved.startupTips = on;
    });
  };
  return {
    preferencesArrived: () => cell.saved !== undefined,
    preferences: () => cell.saved ?? { seenTips: [], startupTips: false },
    updatePreferences: (p: Partial<Prefs>) => {
      setCell((s) => {
        if (!s.saved) return;
        // The cell RECONCILES a patch into its store, so the fake does too:
        // a mark lands as an appended item, not as a fresh array over the
        // same values.
        for (const id of p.seenTips ?? [])
          if (!s.saved.seenTips.includes(id)) s.saved.seenTips.push(id);
        if (p.startupTips !== undefined) s.saved.startupTips = p.startupTips;
      });
    },
  };
});
vi.mock("../capabilities", () => ({ showsAmbientTips: () => true }));

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

// The tip module is a singleton that outlives one test: every tip it marks
// seen stays seen, so each case mints its own.
let minted = 0;
function mintTip(): Tip {
  minted += 1;
  return { id: `t-${minted}`, text: `tip ${minted}` };
}

/** What the mounted banner shows, or null when it shows nothing. */
const onScreen = (): string | null =>
  document.querySelector<HTMLElement>('[data-testid="tip-banner"]')
    ?.textContent ?? null;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  dismissTip();
  document.body.replaceChildren();
});

/** The app's wiring: the real banner, the real triggers, and a reader that
 *  records what the banner is handed. */
function mountTips(terminalIds: () => TerminalId[] = () => []): string[] {
  const handed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const disposeBanner = render(() => <TipBanner />, host);
  const disposeRest = createRoot((d) => {
    useTips().initTipTriggers({ terminalIds });
    createEffect(
      () => activeTip(),
      (tip) => {
        handed.push(tip?.id ?? "none");
      },
    );
    return d;
  });
  dispose = () => {
    disposeRest();
    disposeBanner();
  };
  flush();
  handed.length = 0;
  return handed;
}

/** A surface that announces a moment, in the shape every one of them has:
 *  the moment handed to the tip module, which decides and shows. */
function announcerOver(
  tip: Tip,
  moment: () => boolean,
): { dispose: () => void } {
  const { announceTip } = useTips();
  const disposeRoot = createRoot((d) => {
    announceTip(tip, moment);
    return d;
  });
  return { dispose: disposeRoot };
}

function announcer(tip: Tip): {
  moment: (on: boolean) => void;
  dispose: () => void;
} {
  const [moment, setMoment] = createSignal(false);
  return { moment: setMoment, ...announcerOver(tip, moment) };
}

it("announces a moment that happened too early once the preferences land", () => {
  // No queue anywhere: the surface's compute simply has no answer yet, and
  // re-answers when the saved preferences arrive.
  const handed = mountTips();
  const tip = mintTip();
  const surface = announcer(tip);
  try {
    surface.moment(true);
    flush();
    expect(onScreen()).toBe(null);
    expect(handed).toEqual([]);

    state.arrive();
    flush();
    expect(onScreen()).toContain(tip.text);
    expect(handed).toEqual([tip.id]);
    expect(findings()).toEqual([]);
  } finally {
    surface.dispose();
  }
});

it("announces a surface's moment in the flush it happened in, three over", () => {
  state.arrive();
  const handed = mountTips();
  const tips = [mintTip(), mintTip(), mintTip()];

  for (const tip of tips) {
    const surface = announcer(tip);
    try {
      flush();
      expect(handed).toEqual([]);
      surface.moment(true);
      flush();
      expect(onScreen(), `${tip.id} is announced`).toContain(tip.text);
      expect(handed, `${tip.id} ran the reader once`).toEqual([tip.id]);
      handed.length = 0;
      // Nothing is marked by the showing itself — the let-go marks.
      expect(state.seenTips()).not.toContain(tip.id);
      // Dismissed: the tip has had its turn, so now it is seen, and the
      // reader runs exactly once more for the empty banner.
      dismissTip();
      flush();
      expect(handed).toEqual(["none"]);
      expect(state.seenTips()).toContain(tip.id);
      handed.length = 0;
    } finally {
      surface.dispose();
    }
  }
  expect(findings()).toEqual([]);
});

it("announces once, ever — the moment returning after the let-go says nothing", () => {
  state.arrive();
  const handed = mountTips();
  const tip = mintTip();
  const surface = announcer(tip);
  try {
    surface.moment(true);
    flush();
    expect(handed).toEqual([tip.id]);
    handed.length = 0;
    dismissTip();
    flush();
    handed.length = 0;

    // Three more turns of the moment, and the banner is never handed it
    // again: the let-go marked it seen, so the compute answers false.
    for (let i = 0; i < 3; i++) {
      surface.moment(false);
      flush();
      surface.moment(true);
      flush();
    }
    expect(handed).toEqual([]);
    expect(onScreen()).toBe(null);
    expect(state.seenTips().filter((id) => id === tip.id)).toEqual([tip.id]);
    expect(findings()).toEqual([]);
  } finally {
    surface.dispose();
  }
});

it("shows a handler's raise in the turn it was raised, three over", () => {
  state.arrive();
  const handed = mountTips();
  const { showTipOnce } = useTips();

  // The other caller family: a click handler, a command, a body's
  // `onSettled` — all outside the graph, so they consult and act at once.
  for (let i = 0; i < 3; i++) {
    const tip = mintTip();
    showTipOnce(tip);
    flush();
    expect(onScreen(), `${tip.id} is on the banner`).toContain(tip.text);
    expect(handed, `${tip.id} ran the reader once`).toEqual([tip.id]);
    handed.length = 0;
    dismissTip();
    flush();
    expect(state.seenTips()).toContain(tip.id);
    handed.length = 0;
  }
  expect(findings()).toEqual([]);
});

it("marks a tip seen when the banner's own wait runs out", () => {
  vi.useFakeTimers();
  try {
    state.arrive();
    const handed = mountTips();
    const { showTipOnce } = useTips();
    const tip = mintTip();

    showTipOnce(tip);
    flush();
    expect(state.seenTips()).not.toContain(tip.id);

    // The banner lets go on its own after the display duration, and THAT is
    // what writes the mark — from a timer, outside the graph.
    vi.advanceTimersByTime(8000);
    flush();
    expect(onScreen()).toBe(null);
    expect(handed).toEqual([tip.id, "none"]);
    expect(state.seenTips()).toContain(tip.id);
    expect(findings()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

/** THE STARTUP TIP's wait is the app's opening second AFTER the first
 *  terminal — the banner belongs beside a workspace, and a workspace that
 *  has only just appeared is the thing to show first. The wait is armed by
 *  that terminal and cleared when the triggers go, and the show is the
 *  effect's act once both facts hold. */
it("shows the startup tip once the opening second and a terminal are both in", () => {
  vi.useFakeTimers();
  try {
    state.arrive();
    state.setStartupTips(true);
    const [terminals, setTerminals] = createSignal<TerminalId[]>([]);
    const handed = mountTips(terminals);

    // A terminal inside the opening second announces nothing yet.
    setTerminals([TERMINAL]);
    flush();
    expect(handed).toEqual([]);
    expect(onScreen()).toBe(null);

    vi.advanceTimersByTime(1000);
    flush();
    expect(handed).toHaveLength(1);
    expect(onScreen()).not.toBe(null);
    expect(findings()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("starts the opening second at the first terminal, not at app start", () => {
  vi.useFakeTimers();
  try {
    state.arrive();
    state.setStartupTips(true);
    const [terminals, setTerminals] = createSignal<TerminalId[]>([]);
    const handed = mountTips(terminals);

    // Seconds pass over an empty workspace — a new install looking at the
    // welcome card. Nothing has been shown over, so nothing is waited out.
    vi.advanceTimersByTime(5000);
    flush();
    expect(handed).toEqual([]);

    // The user opens their first terminal: the second starts HERE, so the
    // tip does not land on top of the workspace as it appears.
    setTerminals([TERMINAL]);
    flush();
    vi.advanceTimersByTime(999);
    flush();
    expect(handed, "still inside the opening second").toEqual([]);
    expect(onScreen()).toBe(null);

    vi.advanceTimersByTime(1);
    flush();
    expect(handed).toHaveLength(1);
    expect(onScreen()).not.toBe(null);
    expect(findings()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

/** A TIP THAT IS REPLACED STAYS UNMARKED: it never had its turn on screen,
 *  so the next trigger shows it. Only the let-go marks, and the replaced
 *  tip never reaches one. */
it("leaves a replaced tip unmarked, so its next trigger shows it", () => {
  state.arrive();
  const handed = mountTips();
  const { showTipOnce } = useTips();
  const replaced = mintTip();
  const replacer = mintTip();

  showTipOnce(replaced);
  flush();
  expect(onScreen()).toContain(replaced.text);

  // A second tip arrives while the first is still on screen and takes the
  // banner from it.
  showTipOnce(replacer);
  flush();
  expect(onScreen()).toContain(replacer.text);
  expect(handed).toEqual([replaced.id, replacer.id]);
  expect(state.seenTips()).not.toContain(replaced.id);
  handed.length = 0;

  // The replacer has its turn and is marked; the replaced tip's next
  // trigger shows it, because nothing ever marked it.
  dismissTip();
  flush();
  expect(state.seenTips()).toContain(replacer.id);
  showTipOnce(replaced);
  flush();
  expect(onScreen()).toContain(replaced.text);
  expect(handed).toEqual(["none", replaced.id]);
  expect(findings()).toEqual([]);
});

it("drops the startup wait when the triggers go", () => {
  vi.useFakeTimers();
  try {
    state.setStartupTips(true);
    const [terminals] = createSignal<TerminalId[]>([TERMINAL]);
    mountTips(terminals);
    flush();
    const seenBefore = state.seenTips();

    dispose?.();
    dispose = undefined;
    vi.advanceTimersByTime(1000);
    flush();
    // The wait was torn down with the triggers: nothing fires into a view
    // that is gone, so no tip took the banner and none was marked.
    expect(onScreen()).toBe(null);
    expect(state.seenTips()).toEqual(seenBefore);
    expect(findings()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

/** A SURFACE THAT KEEPS RE-DECIDING — the dock's tree is a new object on
 *  every dock change, so the moment is re-answered again and again while
 *  the tip is on screen. The decision is a memo, so the show happens once:
 *  the banner's eight seconds run from THAT show, and the let-go marks. */
it("shows a re-deciding surface's tip once, and lets it go on time", () => {
  vi.useFakeTimers();
  try {
    state.arrive();
    const handed = mountTips();
    const tip = mintTip();
    const [tree, setTree] = createSignal({ groups: 2 });
    const surface = announcerOver(tip, () => tree().groups > 1);
    try {
      flush();
      expect(onScreen()).toContain(tip.text);
      expect(handed).toEqual([tip.id]);

      // Five dock changes inside the tip's eight seconds.
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(1000);
        setTree({ groups: 2 });
        flush();
      }
      expect(handed, "shown once").toEqual([tip.id]);

      vi.advanceTimersByTime(3000);
      flush();
      expect(onScreen(), "gone eight seconds after the show").toBe(null);
      expect(handed).toEqual([tip.id, "none"]);
      expect(state.seenTips()).toContain(tip.id);
      expect(findings()).toEqual([]);
    } finally {
      surface.dispose();
    }
  } finally {
    vi.useRealTimers();
  }
});

/** A MULTI-INSTANCE SURFACE — a chip per tile, a line per tool card, a card
 *  per proposal. Each copy has its own decision, and an effect runs its
 *  function when it is created, so a second copy mounting while the tip is
 *  on the banner asks to show it again. That is the same show: the banner's
 *  eight seconds keep running from the first one. */
it("keeps a tip's turn when a second copy of its surface mounts", () => {
  vi.useFakeTimers();
  try {
    state.arrive();
    const handed = mountTips();
    const tip = mintTip();
    const first = announcerOver(tip, () => true);
    const copies: { dispose: () => void }[] = [];
    try {
      flush();
      expect(onScreen()).toContain(tip.text);

      // Two more copies mount inside the tip's eight seconds.
      for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(3000);
        copies.push(announcerOver(tip, () => true));
        flush();
      }
      expect(handed, "shown once").toEqual([tip.id]);

      // Eight seconds after the FIRST show, not after the last mount.
      vi.advanceTimersByTime(2000);
      flush();
      expect(onScreen(), "gone eight seconds after the show").toBe(null);
      expect(handed).toEqual([tip.id, "none"]);
      expect(state.seenTips()).toContain(tip.id);
      expect(findings()).toEqual([]);
    } finally {
      first.dispose();
      for (const copy of copies) copy.dispose();
    }
  } finally {
    vi.useRealTimers();
  }
});

/** THE STARTUP PICK IS ROLLED ONCE: the compute answers the pool, the arm
 *  rolls, so a workspace that keeps changing does not re-pick. */
it("rolls the startup tip once, however often its compute re-runs", () => {
  vi.useFakeTimers();
  const roll = vi.spyOn(Math, "random");
  try {
    state.arrive();
    state.setStartupTips(true);
    const [terminals, setTerminals] = createSignal<TerminalId[]>([]);
    const handed = mountTips(terminals);

    setTerminals([TERMINAL]);
    flush();
    vi.advanceTimersByTime(1000);
    flush();
    expect(handed).toHaveLength(1);
    expect(roll.mock.calls.length, "one roll for one pick").toBe(1);

    // The workspace keeps changing while the tip is on screen: a new list
    // each time, every fact the pick reads unchanged.
    for (let i = 0; i < 4; i++) {
      setTerminals([TERMINAL]);
      flush();
    }
    expect(roll.mock.calls.length, "the pick is not re-rolled").toBe(1);
    expect(findings()).toEqual([]);
  } finally {
    roll.mockRestore();
    vi.useRealTimers();
  }
});

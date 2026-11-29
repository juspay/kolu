// @vitest-environment happy-dom
/**
 * RAISING A TIP IS A COMMAND, answered in the turn it was raised.
 *
 * `showTipOnce` consults the tip policy (does this surface show tips, which
 * tips has this browser already seen) and acts: it marks the tip seen and
 * gives it the banner. Its callers are a click handler, a component's
 * `onSettled`, and the second function of an effect watching for the moment
 * worth announcing — each already reads its own cause in its own compute, and
 * the policy is plain, so there is nothing for the act to wait for and
 * nothing it may read reactively.
 *
 * The reader here is the REAL one: `<TipBanner />`, mounted, beside a reader
 * of `activeTip()` that records every value it is handed. Three raises, three
 * reader runs, each tip on the banner in the flush its raise happened in, and
 * an empty diagnostics drain — the drain is what would catch the raise
 * reading preferences in an effect callback (`STRICT_READ_UNTRACKED`) or the
 * seen mark feeding back into the compute that decided it
 * (`EFFECT_WRITES_OWN_SOURCE`).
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
  /** Every tip id this browser asked the cell to save, as it was asked. */
  asked: [] as string[],
}));

// The saved preferences are the wire's own cell, and the fake is its shape:
// a STORE whose leaves move (`useCell`'s local-authority arm is a
// `createStore` a patch reconciles into), seeded once when the first server
// frame arrives. That is what makes a mark a LEAF write — a reader of "have
// they arrived" is not woken by one — and a fake that collapsed the cell
// into one immutable value would invent a dependency the app does not have.
vi.mock("../wire", async () => {
  const { createStore } = await import("solid-js");
  const [cell, setCell] = createStore<{ saved: Prefs | undefined }>({
    saved: undefined,
  });
  state.arrive = () => {
    setCell((s) => {
      // The first server frame, once. A second one would be a reconcile into
      // the same record, not a fresh object.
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
      // What the cell was ASKED for, recorded as the call lands: a store
      // write is staged, so the store itself cannot answer "did this turn do
      // it" — the ask can.
      if (p.seenTips) state.asked.push(...p.seenTips);
      setCell((s) => {
        if (!s.saved) return;
        // The cell RECONCILES a patch into its store, so the fake does too:
        // the marks this browser adds land as appended items, not as a fresh
        // array over the same values.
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

// FIRST: the pre-preferences queue, which only exists before the policy is
// seated — and the policy, once seated, stays seated for this module's life.
it("drains tips raised before the preferences in the flush they arrive in", () => {
  const handed = mountTips();
  const { showTipOnce } = useTips();
  const queued = [mintTip(), mintTip(), mintTip()];

  for (const tip of queued) showTipOnce(tip);
  flush();
  // None could decide: the preferences had not arrived, so "seen" had no
  // answer and nothing was shown or marked.
  expect(onScreen()).toBe(null);
  expect(handed).toEqual([]);
  expect(state.seenTips()).toEqual([]);

  state.arrive();
  flush();
  // The queue drains in the flush the preferences landed in: the first takes
  // the banner, the others are dropped UNMARKED so their next trigger shows
  // them. The mark that release writes is a LEAF of the preferences cell,
  // and nothing in this module's graph reads that leaf — the policy effect
  // takes the seen list as a one-time snapshot — so the release relays
  // nothing and the drain is empty.
  const [first, ...dropped] = queued;
  expect(onScreen()).toContain(first?.text);
  expect(handed).toEqual([first?.id]);
  expect(state.seenTips()).toEqual([first?.id]);
  expect(findings()).toEqual([]);
  handed.length = 0;

  // The dropped ones on their next trigger: one reader run each, still no
  // finding — the release path runs again for every tip that waited.
  for (const tip of dropped) {
    showTipOnce(tip);
    flush();
    expect(onScreen()).toContain(tip.text);
    expect(handed).toEqual([tip.id]);
    expect(state.seenTips()).toContain(tip.id);
    expect(findings()).toEqual([]);
    handed.length = 0;
  }
});

it("lands each raise on the banner in the turn it was raised", () => {
  const handed = mountTips();
  const { showTipOnce } = useTips();

  // Three raises from a plain call — a click handler's shape, and the shape
  // every command here has.
  for (let i = 0; i < 3; i++) {
    const tip = mintTip();
    showTipOnce(tip);
    // ANSWERED IN THIS TURN, before any flush: the consult ran and the mark
    // was asked for here, not in a callback scheduled for later. (Both the
    // cell and the banner COMMIT on the flush below, as every write does.)
    expect(state.asked, `${tip.id} was marked where it was raised`).toContain(
      tip.id,
    );
    flush();
    expect(onScreen(), `${tip.id} is on the banner`).toContain(tip.text);
    expect(handed, `${tip.id} ran the reader once`).toEqual([tip.id]);
    handed.length = 0;
  }
  expect(findings()).toEqual([]);
});

it("lands an effect-raised tip in the flush its moment happened in", () => {
  const handed = mountTips();
  const { showTipOnce } = useTips();
  const tips = [mintTip(), mintTip(), mintTip()];

  // The caller shape of `ConductorLook`, `ConductorComposer`, `Dock`,
  // `MemoryProposalCard` and the host strip: the MOMENT is the compute's, the
  // raise is the act.
  const [moment, setMoment] = createSignal(0);
  const disposeCaller = createRoot((d) => {
    createEffect(
      () => moment(),
      (n) => {
        const tip = tips[n - 1];
        if (tip) showTipOnce(tip);
      },
      { name: "momentWorthAnnouncing" },
    );
    return d;
  });
  flush();
  handed.length = 0;

  try {
    for (const [i, tip] of tips.entries()) {
      setMoment(i + 1);
      flush();
      expect(onScreen(), `${tip.id} is announced`).toContain(tip.text);
      expect(handed, `${tip.id} ran the reader once`).toEqual([tip.id]);
      expect(state.seenTips(), `${tip.id} was marked`).toContain(tip.id);
      handed.length = 0;
    }
  } finally {
    disposeCaller();
  }
  expect(findings()).toEqual([]);
});

it("shows a tip once, ever — a repeated moment announces nothing", () => {
  const handed = mountTips();
  const { showTipOnce } = useTips();
  const tip = mintTip();

  showTipOnce(tip);
  flush();
  expect(handed).toEqual([tip.id]);
  handed.length = 0;
  dismissTip();
  flush();
  handed.length = 0;

  for (let i = 0; i < 3; i++) {
    showTipOnce(tip);
    flush();
  }
  expect(handed).toEqual([]);
  expect(onScreen()).toBe(null);
  expect(state.seenTips().filter((id) => id === tip.id)).toEqual([tip.id]);
  expect(findings()).toEqual([]);
});

/** THE STARTUP TIP's wait is component SETUP, not a timer an effect's arm
 *  schedules: it is started once the triggers are wired and cleared when
 *  they go, and the show itself is the effect's act once both facts hold —
 *  the opening second has passed and there is a terminal to show it over. */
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

it("drops the startup wait when the triggers go", () => {
  vi.useFakeTimers();
  try {
    state.setStartupTips(true);
    const [terminals] = createSignal<TerminalId[]>([TERMINAL]);
    mountTips(terminals);
    flush();
    const askedBefore = [...state.asked];

    dispose?.();
    dispose = undefined;
    vi.advanceTimersByTime(1000);
    flush();
    // The wait was torn down with the triggers: nothing fires into a view
    // that is gone, so no tip was shown and none was marked seen. (The ask
    // is what answers here — the reader went with the root.)
    expect(state.asked).toEqual(askedBefore);
    expect(onScreen()).toBe(null);
    expect(findings()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

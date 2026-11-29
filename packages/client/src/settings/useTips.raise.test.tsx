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

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import TipBanner from "./TipBanner";
import type { Tip } from "./tips";
import { activeTip, dismissTip, useTips } from "./useTips";

type Prefs = { seenTips: string[]; startupTips: boolean };

const state = vi.hoisted(() => ({
  arrive: undefined as unknown as () => void,
  seenTips: undefined as unknown as () => string[],
}));

// The saved preferences are the wire's ONE CELL: "have they arrived" and
// "which tips are seen" are two reads of the same node there, so they are
// here too — a fake that split them would hide a mark feeding back into a
// compute that watched the arrival.
vi.mock("../wire", async () => {
  const { createSignal: signal } = await import("solid-js");
  const [cell, setCell] = signal<Prefs | undefined>(undefined);
  // The cell's own plain copy, as the wire's cell keeps one: a patch merges
  // server-side state, it does not read the signal back.
  let saved: Prefs = { seenTips: [], startupTips: false };
  state.arrive = () => setCell(saved);
  state.seenTips = () => saved.seenTips;
  return {
    preferencesArrived: () => cell() !== undefined,
    preferences: () => cell() ?? saved,
    updatePreferences: (p: Partial<Prefs>) => {
      saved = { ...saved, ...p };
      setCell(saved);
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
function mountTips(): string[] {
  const handed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const disposeBanner = render(() => <TipBanner />, host);
  const disposeRest = createRoot((d) => {
    useTips().initTipTriggers({ terminalIds: () => [] });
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
  const first = mintTip();
  const second = mintTip();

  showTipOnce(first);
  showTipOnce(second);
  flush();
  // Neither could decide: the preferences had not arrived, so "seen" had no
  // answer and nothing was shown or marked.
  expect(onScreen()).toBe(null);
  expect(handed).toEqual([]);

  state.arrive();
  flush();
  // The queue drains in the flush the preferences landed in: the first takes
  // the banner, the second is dropped UNMARKED so its next trigger shows it.
  expect(onScreen()).toContain(first.text);
  expect(handed).toEqual([first.id]);
  expect(state.seenTips()).toEqual([first.id]);
  // The ONE advisory finding this module can raise, and only here: releasing
  // a queued tip MARKS it, which writes the very preferences cell the seed
  // memo read in that same flush, so Solid reports the memo's second run as
  // an `info` relay tear — the cost of answering work that waited outside
  // the graph. The latch keeps it to once: the memo answers from its
  // previous value afterwards and drops the cell, so no later mark re-runs
  // anything.
  const drained = findings();
  expect(drained).toHaveLength(1);
  expect(drained[0]).toContain("[info] EFFECT_RELAY_TEAR");
  expect(drained[0]).toContain('memo "tipsSeenAtArrival"');

  // Nothing on the repeats: three more raises, three reader runs, no finding.
  for (let i = 0; i < 3; i++) {
    const tip = mintTip();
    showTipOnce(tip);
    flush();
    expect(handed.at(-1)).toBe(tip.id);
  }
  expect(findings()).toEqual([]);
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
    // was written here, not in a callback scheduled for later. (The banner
    // signal commits on the flush below, as every write does.)
    expect(state.seenTips(), `${tip.id} was marked where it was raised`).toContain(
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

// @vitest-environment happy-dom
/**
 * A SURFACE THAT ANNOUNCES A MOMENT, end to end, on the REAL tip module.
 *
 * `ConductorLook` is the shape every state-driven tip has: the moment worth
 * announcing is the effect's COMPUTE (`shown() && lookable()`), and raising
 * the tip is the act its second function performs. Nothing is scheduled for
 * later — a raise consults plain facts and writes — so the banner holds the
 * tip in the flush the moment happened in, the tip is spent ONCE however
 * often the moment returns, and the diagnostics drain is empty (it is what
 * catches a reactive read in the effect callback, or the seen mark feeding
 * back into the compute that decided it).
 */

import type { TerminalId } from "kolu-common/surface";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FleetTerminalStanding } from "../palette/fleetTerminals";

const TERMINAL = "11111111-1111-4111-8111-111111111111" as TerminalId;

type Prefs = { seenTips: string[]; startupTips: boolean };

const state = vi.hoisted(() => ({
  arrive: undefined as unknown as () => void,
  seenTips: undefined as unknown as () => string[],
}));

// The saved preferences are the wire's ONE CELL — "have they arrived" and
// "which tips are seen" are two reads of the same node, and a patch applies
// locally and synchronously (`useCell`: "`set` / `patch` apply locally
// synchronously"), so the fake does both.
vi.mock("../wire", async () => {
  const { createSignal: signal } = await import("solid-js");
  const [cell, setCell] = signal<Prefs | undefined>(undefined);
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

const [standing, setStanding] = createSignal<FleetTerminalStanding>({
  kind: "gone",
});
vi.mock("../palette/fleetTerminals", () => ({
  fleetTerminalStanding: () => standing(),
}));
vi.mock("./peek/usePeek", () => ({ openPeek: () => {} }));

import ConductorLook from "./ConductorLook";
import TipBanner from "../settings/TipBanner";
import { CONTEXTUAL_TIPS } from "../settings/tips";
import { activeTip, dismissTip, useTips } from "../settings/useTips";
import { Shown } from "../ui/shown";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

/** A terminal with a live agent — the standing that makes Look worth telling
 *  somebody about. */
const live = (): FleetTerminalStanding => ({
  kind: "here",
  meta: {
    state: "active",
    foreground: null,
    agent: {
      kind: "claude-code",
      state: "thinking",
      summary: "writing the plan",
      taskProgress: null,
    },
  } as never,
});

let dispose: (() => void) | undefined;

beforeEach(() => {
  setStanding({ kind: "gone" });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

/** The real row, the real banner, the real triggers, and a reader recording
 *  every tip the banner is handed. */
function mount(): string[] {
  const handed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const disposeRow = render(
    () => (
      <>
        <Shown value={() => true}>
          <ConductorLook host="remote:nix@example" id={TERMINAL} />
        </Shown>
        <TipBanner />
      </>
    ),
    host,
  );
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
    disposeRow();
  };
  flush();
  handed.length = 0;
  return handed;
}

const onScreen = (): string | null =>
  document.querySelector<HTMLElement>('[data-testid="tip-banner"]')
    ?.textContent ?? null;

it("announces Look in the flush the agent line gained it, once ever", () => {
  state.arrive();
  const handed = mount();

  setStanding(live());
  flush();
  expect(onScreen()).toContain(CONTEXTUAL_TIPS.conductorLook.text);
  expect(handed).toEqual([CONTEXTUAL_TIPS.conductorLook.id]);
  // Shown, not yet spent: the mark is written when the banner lets go.
  expect(state.seenTips()).toEqual([]);
  handed.length = 0;

  dismissTip();
  flush();
  expect(handed).toEqual(["none"]);
  expect(state.seenTips()).toEqual([CONTEXTUAL_TIPS.conductorLook.id]);
  handed.length = 0;

  // Three more turns of the moment: the row loses its live arm and regains
  // it, and the tip is never announced again — the row's own compute reads
  // the mark its dismissal wrote.
  for (let i = 0; i < 3; i++) {
    setStanding({ kind: "gone" });
    flush();
    setStanding(live());
    flush();
  }
  expect(handed).toEqual([]);
  expect(onScreen()).toBe(null);
  expect(state.seenTips()).toEqual([CONTEXTUAL_TIPS.conductorLook.id]);
  expect(findings()).toEqual([]);
});

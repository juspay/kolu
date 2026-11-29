// @vitest-environment happy-dom
/**
 * THE CHIP'S ONE-SHOT TIP, over the real tip state and the real banner.
 *
 * The first agent pill a user ever sees is the moment to say where the
 * setting lives — and that moment regularly happens BEFORE the saved
 * preferences land, because the first tile is on screen while the first
 * `preferences` frame is still in flight. "Has this browser seen it" is only
 * answerable once they arrive, so the chip folds `tipDue` into its own
 * effect's compute beside its mounting: the decision re-answers when the
 * preferences land, and the arm only shows what it was handed. Nothing is
 * queued, and nothing is dropped.
 *
 * The reader here is the real one — `<TipBanner />`, mounted — beside a
 * reader of `activeTip()` that records every value it is handed, so the
 * runs are counted and the whole diagnostics drain is asserted.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createEffect, createRoot, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { TerminalAgents } from "@kolu/agent-distro/schema";
import TipBanner from "../settings/TipBanner";
import { CONTEXTUAL_TIPS } from "../settings/tips";
import { activeTip, dismissTip } from "../settings/useTips";
import AgentProfileChip from "./AgentProfileChip";

type Prefs = { seenTips: string[]; startupTips: boolean };

const state = vi.hoisted(() => ({
  arrive: undefined as unknown as (seenTips?: string[]) => void,
  seenTips: undefined as unknown as () => string[],
  forget: undefined as unknown as () => void,
}));

// The saved preferences are the wire's own cell, and the fake is its shape: a
// STORE whose leaves move, seeded once when the first server frame arrives.
vi.mock("../wire", async () => {
  const { createStore } = await import("solid-js");
  const [cell, setCell] = createStore<{ saved: Prefs | undefined }>({
    saved: undefined,
  });
  state.arrive = (seenTips: string[] = []) => {
    setCell((s) => {
      if (s.saved === undefined) s.saved = { seenTips, startupTips: false };
    });
  };
  state.seenTips = () => [...(cell.saved?.seenTips ?? [])];
  // Back to "no server frame yet" between cases: the tip module is a
  // singleton that outlives one test, and every tip it marks would stay
  // marked for the next.
  state.forget = () => {
    setCell((s) => {
      s.saved = undefined;
    });
  };
  return {
    preferencesArrived: () => cell.saved !== undefined,
    preferences: () => cell.saved ?? { seenTips: [], startupTips: false },
    updatePreferences: (p: Partial<Prefs>) => {
      setCell((s) => {
        if (!s.saved) return;
        for (const id of p.seenTips ?? [])
          if (!s.saved.seenTips.includes(id)) s.saved.seenTips.push(id);
      });
    },
  };
});
vi.mock("../capabilities", () => ({ showsAmbientTips: () => true }));

const BUNDLE = "/nix/store/nd11nx5f1dkf02cr9dhxqq4axg23vzgc-agent-distro";
const AGENTS: TerminalAgents = {
  bundle: BUNDLE,
  profiles: [
    {
      reference: "github:juspay/skills",
      name: "juspay",
      path: "/nix/store/p-juspay",
    },
  ],
};

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

/** What the mounted banner shows, or null when it shows nothing. */
const onScreen = (): string | null =>
  document.querySelector<HTMLElement>('[data-testid="tip-banner"]')
    ?.textContent ?? null;

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0).reverse()) d();
  // Dismissed while the preferences are still here — the mark it writes is
  // the real let-go — and only then is the fixture forgotten.
  dismissTip();
  state.forget();
  document.body.replaceChildren();
});

/** The real banner plus a reader that records what it is handed. */
function mountBanner(): string[] {
  const handed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(render(() => <TipBanner />, host));
  disposers.push(
    createRoot((d) => {
      createEffect(
        () => activeTip(),
        (tip) => {
          handed.push(tip?.id ?? "none");
        },
      );
      return d;
    }),
  );
  flush();
  handed.length = 0;
  return handed;
}

/** One tile header's pill. Disposes once, however it is reached. */
function mountChip(): () => void {
  const host = document.createElement("div");
  document.body.append(host);
  const disposeRender = render(
    () => (
      <AgentProfileChip
        agents={AGENTS}
        buttonClass="chip"
        onClick={() => {}}
        where="this machine"
      />
    ),
    host,
  );
  let gone = false;
  const dispose = () => {
    if (gone) return;
    gone = true;
    disposeRender();
    host.remove();
  };
  disposers.push(dispose);
  flush();
  return dispose;
}

it("shows the chip's tip when the preferences land after the chip", () => {
  const handed = mountBanner();
  mountChip();

  // Mounted first: "has this browser seen it" has no answer yet, so the
  // chip announces nothing and the banner is empty.
  expect(onScreen()).toBe(null);
  expect(handed).toEqual([]);

  state.arrive();
  flush();

  // The decision re-answers in the flush the preferences land in.
  expect(onScreen()).toContain(CONTEXTUAL_TIPS.agents.text);
  expect(handed).toEqual([CONTEXTUAL_TIPS.agents.id]);
  expect(findings()).toEqual([]);
});

it("says nothing for a chip that mounts when the tip is already seen, three over", () => {
  const handed = mountBanner();
  state.arrive([CONTEXTUAL_TIPS.agents.id]);
  flush();

  // Three pills come and go — a tile opened, closed, opened again — and
  // none of them raises a tip this browser has already had.
  for (let i = 0; i < 3; i++) {
    const dispose = mountChip();
    expect(onScreen(), `pill ${i} is silent`).toBe(null);
    expect(handed).toEqual([]);
    dispose();
    flush();
  }
  expect(state.seenTips()).toEqual([CONTEXTUAL_TIPS.agents.id]);
  expect(findings()).toEqual([]);
});

/** THE HOST TAB'S QUIET DOT, COUNTED AT THE REAL HOST CHIP BINDING — three
 *  finishes and three host switches.
 *
 *  Both legs of that dot are DERIVED from the frame the chip reads beside it.
 *  `useAttention`'s per-host fold (a `createMemo` carrying the previous frame
 *  and the previous unseen set) raises it on a background finish and drops it
 *  the moment the host you switch to becomes active; nothing writes a tally.
 *  The reader that proves it is the host chip's tab binding
 *  (`host/HostSelectorStrip.tsx:262-266`), which folds BOTH legs in a single
 *  computation: `marks.asking()` and `marks.unseenFinished()` together with
 *  `isActive()`. Published by a write from the engine's effect instead, that
 *  binding answers each finish twice (once for the frame, once for the mark)
 *  and each switch twice (once with the stale dot).
 *
 *  So the case COUNTS that binding's runs — exactly one per chip per change —
 *  beside the state it shows, and drains Solid's diagnostics empty, `info`
 *  included. Each round switches TO a host that has an unseen finish waiting,
 *  the only case the dot has anything to drop. Three of each, because an
 *  advisory tear escalates to a warning on the third.
 *
 *  The `./wire` stand-in is the SEAT: the active-host signal plus the real
 *  `hostSeated` announcement over it, only on a real host change — which is
 *  what `wire.ts` does at the write. The trail hangs off that announcement;
 *  the dot reads the active host itself. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import type { Preferences, TerminalId } from "kolu-common/surface";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
} from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const bag = vi.hoisted(() => ({
  active: (): HostKey => ({ kind: "local" }),
  setActive: (_h: HostKey) => {},
}));

vi.mock("../wire", async () => {
  const { createSignal } = await import("solid-js");
  const { hostSeated } = await import("../host/hostSeat");
  const [active, setActive] = createSignal<HostKey>({ kind: "local" });
  bag.active = active;
  // THE SEAT, spelled as `wire.ts` spells it: write the active-host pref, then
  // announce the switch — synchronously, and only when the ENCODED host
  // changed.
  bag.setActive = (h: HostKey) => {
    const enc = encodeHostKey(h);
    const switched = enc !== encodeHostKey(active());
    setActive(h);
    if (switched) hostSeated(enc);
  };
  return {
    // THE ROOT both legs of the chip binding share: a switch is driven the way
    // every surface drives it — by writing the active host.
    activeHost: () => active(),
    setActiveHost: () => {},
    preferencesArrived: () => true,
    preferences: () => ({ attentionAlerts: true }) as Preferences,
  };
});
vi.mock("./useAttentionFacts", () => ({ useAttentionFacts: () => ({}) }));
vi.mock("../conductor/useConductorFacts", () => ({
  conductorAsks: () => undefined,
  useConductorFacts: () => () => undefined,
  useConductorBadge: () => ({ waiting: () => 0 }),
  useConductorAway: () => () => null,
}));
vi.mock("../conductor/useWorks", () => ({
  useMembership: () => () => new Map(),
  useNeedsYou: () => () => [],
  useWorkMap: () => () => new Map(),
  useWorkKeys: () => () => [],
  useWorkAt: () => undefined,
}));
vi.mock("../conductor/useConductorMode", () => ({
  conductorMode: () => false,
  enterConductorMode: () => {},
}));
vi.mock("../conductor/workListing", () => ({ showWork: () => {} }));
vi.mock("../conductor/memory/useMemory", () => ({
  memorySheet: { openDialog: () => {} },
  useMemoryNeed: () => () => undefined,
}));
vi.mock("../attentionNotify", () => ({
  notify: {
    requestPermission: async () => {},
    show: async () => {},
    onClick: () => () => {},
  },
}));

import { hostMarks, leaseHost, setHostMarked } from "./attentionMarks";
import { attentionRecordOf } from "./savedAttention";
import { useAttention } from "./useAttention";

const A = "11111111-1111-4111-8111-111111111111" as TerminalId;

const HOSTS = ["remote:box-1", "remote:box-2", "remote:box-3"] as const;
const keyOf = (enc: string): HostKey => ({
  kind: "remote",
  target: enc.slice("remote:".length),
});

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A host whose attention frame this case drives by hand. */
function drivenHost(encHost: string) {
  const [frame, setFrame] = createSignal<{
    asking: TerminalId[];
    working: TerminalId[];
    linger: TerminalId[];
    finished: TerminalId[];
  }>({ asking: [], working: [], linger: [], finished: [] });
  leaseHost(encHost, {
    facts: () => ({
      reported: true,
      live: true,
      liveIds: [],
      byClass: frame(),
    }),
  });
  setHostMarked(encHost, true);
  return {
    finish: (id: TerminalId) =>
      setFrame({ asking: [], working: [], linger: [], finished: [id] }),
    work: (id: TerminalId) =>
      setFrame({ asking: [], working: [id], linger: [], finished: [] }),
  };
}

/** THE READER: the host chip's tab binding, its two data attributes folded from
 *  the marks store and `isActive()` in ONE computation, exactly as
 *  `HostSelectorStrip.tsx:262-266` writes them. Every run is recorded in
 *  `runs`, so a switch that reaches the chip twice — once stale — is counted,
 *  not just looked at after the dust settles. */
function chipTab(encHost: string, runs: string[]) {
  return createMemo(
    () => {
      const marks = hostMarks(encHost);
      const isActive = encodeHostKey(bag.active()) === encHost;
      runs.push(encHost);
      return {
        asking: marks.asking() > 0 && !isActive ? "" : undefined,
        unseen:
          marks.unseenFinished() > 0 && marks.asking() === 0 && !isActive
            ? ""
            : undefined,
      };
    },
    { name: `HostSelectorStrip.tab.${encHost}` },
  );
}

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});
beforeEach(() => {
  localStorage.clear();
  for (const enc of HOSTS) attentionRecordOf(enc).clearAllUnread();
  vi.restoreAllMocks();
});

it("raises and clears the dot in one chip run per change, three of each", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

  /** Which chip binding ran, one entry per run. */
  const runs: string[] = [];
  const driven = HOSTS.map((enc) => drivenHost(enc));
  const tabs = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    useAttention({
      activeId: () => null,
      focusedId: () => null,
      activate: () => {},
      activeSubject: () => ({ title: "t", description: undefined }),
      terminalIds: () => [],
      activeAgentState: () => undefined,
      activeProgramLine: () => null,
    });
    const built = HOSTS.map((enc) => chipTab(enc, runs));
    // STANDING, as a mounted strip holds them: a binding nobody reads never
    // re-runs, and a reader that never re-runs cannot be torn.
    for (const tab of built) createEffect(tab, () => {});
    return built;
  });
  await settle();

  // Every host finishes a turn while you are on none of them: three dots,
  // and ONE chip run each. The dot is folded from the same frame the chip
  // reads beside it (`useAttention`'s per-host memo), so there is no second
  // pass carrying the mark — published by a write from the observer effect,
  // each chip answered this finish twice.
  runs.length = 0;
  for (const host of driven) host.finish(A);
  await settle();
  expect([...runs].sort()).toEqual([...HOSTS].sort());
  for (const [i, enc] of HOSTS.entries()) {
    expect(hostMarks(enc).unseenFinished()).toBe(1);
    expect(tabs[i]?.().unseen).toBe("");
  }
  expect(diagnostics()).toEqual([]);

  for (const [round, enc] of HOSTS.entries()) {
    runs.length = 0;
    bag.setActive(keyOf(enc));
    flush();
    await settle();

    // ONE RUN PER CHIP: every chip reads the active host, so a switch moves
    // all three — each exactly once, with the dot already off the host you
    // arrived on. A relayed clear runs the arriving chip a second time.
    expect([...runs].sort()).toEqual([...HOSTS].sort());

    // SHOWN STATE: the host you switched to is seen — no dot, tally zero — and
    // every host you have not visited yet still wears its own.
    expect(hostMarks(enc).unseenFinished()).toBe(0);
    expect(tabs[round]?.().unseen).toBe(undefined);
    expect(tabs[round]?.().asking).toBe(undefined);
    for (const [i, other] of HOSTS.entries()) {
      if (i <= round) continue;
      expect(hostMarks(other).unseenFinished()).toBe(1);
      expect(tabs[i]?.().unseen).toBe("");
    }
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here.
    expect(diagnostics()).toEqual([]);
  }
});

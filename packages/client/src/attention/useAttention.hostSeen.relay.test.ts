/** THREE HOST SWITCHES, COUNTED AT THE REAL HOST CHIP BINDING.
 *
 *  `useAttention` clears a host's unseen-finished dot WHERE THE HOST IS SEATED
 *  (`wire.ts`'s `seatActiveHost` → `host/hostSeat.ts`), in the same
 *  synchronous frame as the active-host write. The reader that proves it is
 *  the host chip's tab binding (`host/HostSelectorStrip.tsx:262-266`), which
 *  folds BOTH legs of one switch in a single computation: `marks.asking()` and
 *  `marks.unseenFinished()` — which that clear moves — together with
 *  `isActive()`, read off the same active host. Cleared from an effect
 *  instead, the binding answers TWICE per switch: once for the switch itself
 *  (new active host, STALE dot) and again when the mark lands.
 *
 *  So the case counts that binding's runs — EXACTLY ONE per chip the switch
 *  moved — beside the state it shows, and drains Solid's diagnostics empty,
 *  `info` included. Each round switches TO a host that has an unseen finish
 *  waiting, which is the only case `markHostSeen` writes in at all
 *  (`attentionCore.ts:242-248` writes only when the set is non-empty). Three
 *  switches, because an advisory tear escalates to a warning on the third.
 *
 *  The `./wire` stand-in is the SEAT: the active-host signal plus the real
 *  `hostSeated` announcement over it, only on a real host change — which is
 *  what `wire.ts` does at the write. */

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

import { hostMarks, registerHostFacts, writeHostMarks } from "./attentionMarks";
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
  registerHostFacts(encHost, () => ({
    reported: true,
    live: true,
    liveIds: [],
    byClass: frame(),
  }));
  writeHostMarks(encHost, {});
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

it("clears a visited host's dot in one chip run per switch, three times", async () => {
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
    });
    const built = HOSTS.map((enc) => chipTab(enc, runs));
    // STANDING, as a mounted strip holds them: a binding nobody reads never
    // re-runs, and a reader that never re-runs cannot be torn.
    for (const tab of built) createEffect(tab, () => {});
    return built;
  });
  await settle();

  // Every host finishes a turn while you are on none of them: three dots.
  for (const host of driven) host.finish(A);
  await settle();
  for (const [i, enc] of HOSTS.entries()) {
    expect(hostMarks(enc).unseenFinished()).toBe(1);
    expect(tabs[i]?.().unseen).toBe("");
  }
  // THE DOT-RAISING LEG, which is not this case's subject, TEARS — pinned
  // here rather than thrown away. `core.observe` writes the unseen tally
  // from the observer effect's apply arm (`useAttention.ts:436-455`), so
  // each chip memo answers the finish twice: once for the frame, once for
  // the mark. The tally is accumulated and persisted state, not a fold of
  // the frame, so the repair is `attentionCore`'s, not this file's.
  expect(
    takeSolidDiagnostics().map(
      (event) =>
        `[${event.severity}] ${event.code} ${event.nodeName} ← ` +
        `${String(event.data?.root)} relayed by ${String(event.data?.relay)} ` +
        `writing ${String(event.data?.wrote)}`,
    ),
  ).toEqual(
    HOSTS.map(
      (enc) =>
        `[info] EFFECT_RELAY_TEAR HostSelectorStrip.tab.${enc} ← ` +
        "drivenHost.frame relayed by effect writing marks.unseenFinished",
    ),
  );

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

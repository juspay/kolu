// @vitest-environment happy-dom
/** THE STRIP IS ACTUALLY OBSERVED — through the REAL `createResizeObserver`.
 *
 *  The sibling `hostStripChipFits.test.tsx` mocks
 *  `@solid-primitives/resize-observer` and calls the captured reporter itself,
 *  so it can pass while the product never registers the row with a real
 *  observer at all. This file mocks the PLATFORM instead: a fake global
 *  `ResizeObserver` records every `observe(el)` the primitive makes and lets
 *  the test deliver entries. What it pins is the thing the mock hid — that the
 *  strip's own root is handed to the observer, so the row's available width is
 *  a measurement rather than a permanent 0.
 *
 *  Why it can regress: the primitive reads its target inside an effect's
 *  COMPUTE, which runs while the component body is still executing — before
 *  the returned JSX assigns any `ref`. A non-reactive target therefore reads
 *  `undefined` once and is never revisited, the row's width stays 0, the fit
 *  budget goes negative and the strip folds every host that fits into "⋯ +N".
 *  A signal written from the `ref` re-runs the compute the frame the element
 *  lands. */

import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { testMembershipId } from "@kolu/surface-map/testing";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";

/** Six hosts: the local one, then five remotes. */
const hosts: HostKey[] = [
  { kind: "local" },
  ...Array.from(
    { length: 5 },
    (_, n) => ({ kind: "remote", target: `h${n}` }) as HostKey,
  ),
];
const keys = hosts.map(encodeHostKey);

const CHIP_WIDTH = 100;
/** Room for all six chips plus both reserves, with slack to spare. */
const WIDE_ROW = 900;
/** Room for two chips beside the "⋯ +N" trigger and the "+" affordance. */
const NARROW_ROW = 300;

const [activeHostSignal, setActiveHostSignal] = createSignal<HostKey>(
  hosts[0] as HostKey,
);

vi.mock("../wire", () => ({
  activeHost: () => activeHostSignal(),
  hostKeys: () => hosts,
  padiMap: {
    entry: () => ({
      state: () => ({
        kind: "connected",
        membershipId: testMembershipId(),
        clockOffset: 0,
      }),
    }),
  },
  updatePreferences: () => {},
}));

vi.mock("./isActiveHost", () => ({
  useActiveHostSelector: () => (key: string) =>
    key === encodeHostKey(activeHostSignal()),
}));
vi.mock("../attention/attentionMarks", () => ({
  hostMarks: () => ({
    active: () => 0,
    asking: () => 0,
    unseenFinished: () => 0,
  }),
}));
vi.mock("../attention/attentionNav", () => ({ jumpToAsking: () => {} }));
vi.mock("../forwards/useForwards", () => ({ forwardsForHost: () => [] }));
vi.mock("./useHostKaval", () => ({
  useHostKavalChain: () => () => ({ kind: "serving" }),
}));
vi.mock("../kaval/useDaemonStatus", () => ({
  activeKavalPresence: () => ({ kind: "connected" }),
}));
vi.mock("../useServerIdentity", () => ({
  useServerIdentity: () => ({ hostname: () => "box" }),
}));
vi.mock("./useHostDiagnosticsOpen", () => ({
  useHostDiagnosticsSelector: () => () => false,
  toggleHostDiagnostics: () => {},
  releaseHostDiagnosticsAnchor: () => {},
}));
vi.mock("../settings/useTips", () => ({
  useTips: () => ({ showTipOnce: () => {} }),
}));
vi.mock("../agents/AgentDistroHostMark", () => ({ default: () => null }));
vi.mock("./addHost", () => ({ addHost: () => {} }));
vi.mock("./removeHost", () => ({ removeHost: () => {} }));
vi.mock("./selectHostTab", () => ({
  selectHostTab: (host: HostKey) => setActiveHostSignal(host),
}));
vi.mock("../runAction", () => ({ runAction: () => {} }));

/** The platform observer, recorded. Every live instance keeps the elements it
 *  was handed, so a test can ask "was the row ever observed?" and can deliver
 *  a size to exactly the elements the product registered. */
type FakeEntry = {
  target: Element;
  contentRect: { width: number; height: number };
};
class FakeResizeObserver {
  static readonly live: FakeResizeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(private readonly callback: (entries: FakeEntry[]) => void) {
    FakeResizeObserver.live.push(this);
  }
  observe(el: Element): void {
    this.targets.add(el);
  }
  unobserve(el: Element): void {
    this.targets.delete(el);
  }
  disconnect(): void {
    this.targets.clear();
  }
  /** Deliver one size per currently observed element, as the browser would. */
  deliver(sizeOf: (el: Element) => number | undefined): void {
    const entries: FakeEntry[] = [];
    for (const target of this.targets) {
      const width = sizeOf(target);
      if (width === undefined) continue;
      entries.push({ target, contentRect: { width, height: 32 } });
    }
    if (entries.length > 0) this.callback(entries);
  }
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);

const { default: HostSelectorStrip } = await import("./HostSelectorStrip");

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
  setActiveHostSignal(hosts[0] as HostKey);
  FakeResizeObserver.live.length = 0;
});

const observedEverywhere = (): Set<Element> => {
  const all = new Set<Element>();
  for (const ro of FakeResizeObserver.live)
    for (const el of ro.targets) all.add(el);
  return all;
};

/** Report the row's own width and every measuring twin's chip width, through
 *  whichever observers the product actually registered. */
function deliver(rowWidth: number): void {
  for (const ro of FakeResizeObserver.live)
    ro.deliver((el) =>
      el instanceof HTMLElement && el.dataset.hostKey !== undefined
        ? CHIP_WIDTH
        : el.getAttribute("data-testid") === "host-selector-strip"
          ? rowWidth
          : undefined,
    );
  flush();
}

const seated = (): (string | null)[] =>
  Array.from(
    root?.querySelectorAll(
      '[data-testid="host-chip-row"] [data-testid="host-chip"]',
    ) ?? [],
  ).map((el) => el.getAttribute("data-host"));

const overflowTrigger = (): Element | null =>
  root?.querySelector('[data-testid="host-overflow-trigger"]') ?? null;

it("measures its own row and seats every host that fits", () => {
  takeSolidDiagnostics();
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <HostSelectorStrip />, root);
  flush();

  const strip = root.querySelector('[data-testid="host-selector-strip"]');
  expect(strip).not.toBeNull();
  // The whole bug in one assertion: the row the budget is measured from has
  // to reach a real observer.
  expect(observedEverywhere().has(strip as Element)).toBe(true);

  deliver(WIDE_ROW);
  expect(seated()).toEqual(keys);
  expect(overflowTrigger()).toBeNull();
  expect(diagnostics()).toEqual([]);

  // Narrowed: the prefix that fits beside the "⋯ +N" trigger, and the trigger.
  deliver(NARROW_ROW);
  expect(seated()).toEqual(keys.slice(0, 2));
  expect(overflowTrigger()).not.toBeNull();
  expect(diagnostics()).toEqual([]);
});

// @vitest-environment happy-dom
/** THE TIP'S CHIP ROW REFITS WHEN THE TILE RESIZES — through the REAL
 *  `createResizeObserver`.
 *
 *  `TileTip.test.tsx` pins the fit the row makes at MOUNT, which a mount-time
 *  effect produces whether or not an observer was ever registered. The row's
 *  width, though, moves with the tile long after mount, and the only thing
 *  that notices is the observer. This file mocks the PLATFORM — a fake global
 *  `ResizeObserver` recording every `observe(el)` — so it can ask the question
 *  the mount-time fit cannot: was the row handed to an observer at all, and
 *  does a delivered resize re-decide the chips?
 *
 *  Why it can regress: the primitive reads its target inside an effect's
 *  COMPUTE, which runs while the component body is still executing — before
 *  the returned JSX assigns any `ref`. A non-reactive target is read once as
 *  `undefined` and never revisited, so the row is never observed and a tile
 *  that narrows keeps showing chips that no longer fit. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tipsOn: undefined as unknown as () => boolean,
  setTipsOn: undefined as unknown as (v: boolean) => void,
  meta: undefined as unknown as () => unknown,
  setMeta: undefined as unknown as (v: unknown) => void,
  activeId: undefined as unknown as () => string | null,
  setActiveId: undefined as unknown as (v: string | null) => void,
  collapsed: undefined as unknown as () => boolean,
  setCollapsed: undefined as unknown as (v: boolean) => void,
}));

vi.mock("../wire", () => ({
  preferences: () => ({ tipBarCollapsed: state.collapsed() }),
  updatePreferences: (p: { tipBarCollapsed: boolean }) =>
    state.setCollapsed(p.tipBarCollapsed),
}));
vi.mock("../ui/Tip", async () => {
  // The factory runs before this module's own imports, so solid is only
  // reachable from inside it.
  const { createRenderEffect } = await import("solid-js");
  const { insert } = await import("@solidjs/web");
  return {
    default: (p: { label: string; children: unknown }) => {
      const el = document.createElement("div");
      createRenderEffect(
        () => p.label,
        (label) => {
          el.dataset.tooltip = label;
        },
      );
      insert(el, () => p.children);
      return el;
    },
  };
});
vi.mock("../capabilities", () => ({
  showsAmbientTips: () => state.tipsOn(),
}));
vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    getMetadata: () => state.meta(),
    activeId: () => state.activeId(),
  }),
}));
vi.mock("../terminal/useTerminalCrud", () => ({
  useTerminalCrud: () => ({
    handleTypeInto: (id: string, text: string, enter: boolean) => ({
      id,
      text,
      enter,
    }),
  }),
}));
vi.mock("../runAction", () => ({ runAction: () => {} }));
const HARNESSES = vi.hoisted(() => [
  "claude",
  "codex",
  "opencode",
  "pi",
  "omp",
]);
vi.mock("./useAgentDistro", () => ({
  agentDistroListing: () => ({
    kind: "available",
    harnesses: HARNESSES.map((name) => ({ name, title: name, version: "1" })),
  }),
}));

/** The platform observer, recorded: which elements the primitive registered,
 *  and a door to deliver a size to them. */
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
  deliver(width: number): void {
    const entries = [...this.targets].map((target) => ({
      target,
      contentRect: { width, height: 24 },
    }));
    if (entries.length > 0) this.callback(entries);
  }
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);

{
  const [tipsOn, setTipsOn] = createSignal(true);
  const [meta, setMeta] = createSignal<unknown>(undefined);
  const [activeId, setActiveId] = createSignal<string | null>("t-1");
  const [collapsed, setCollapsed] = createSignal(false);
  const settles =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      flush();
    };
  Object.assign(state, {
    collapsed,
    setCollapsed: settles(setCollapsed),
    tipsOn,
    setTipsOn: settles(setTipsOn),
    meta,
    setMeta: settles(setMeta),
    activeId,
    setActiveId: settles(setActiveId),
  });
}

const { default: TileTip } = await import("./TileTip");

const AGENTS = {
  bundle: "/nix/store/abc-agent-distro",
  profiles: [
    {
      reference: "github:juspay/skills",
      name: "juspay",
      path: "/nix/store/p-juspay",
    },
  ],
};

let dispose: (() => void) | undefined;
let host: HTMLDivElement;

/** The row's own width, read through `clientWidth`; every chip is 60px wide. */
let rowWidth = 2000;

beforeEach(() => {
  rowWidth = 2000;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(60);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => rowWidth,
  );
  state.setTipsOn(true);
  state.setActiveId("t-1");
  state.setCollapsed(false);
  state.setMeta({
    state: "active",
    git: { kind: "repo", info: { repoName: "kolu" } },
    foreground: { name: "zsh", title: null, shell: true },
    agent: null,
    promptedAt: null,
    agents: AGENTS,
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  FakeResizeObserver.live.length = 0;
  vi.restoreAllMocks();
});

const chips = (): (string | null)[] =>
  Array.from(document.querySelectorAll('[data-testid="tile-tip-chip"]')).map(
    (c) => c.textContent,
  );
const more = (): Element | null =>
  document.querySelector('[data-testid="tile-tip-more"]');
const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

it("observes its chip row, so a narrowed tile refits the chips", () => {
  takeSolidDiagnostics();
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <TileTip id={"t-1" as never} />, host);
  flush();

  // Wide: every chip fits, nothing behind `+N`.
  expect(chips()).toEqual(HARNESSES);
  expect(more()).toBeNull();

  const row = document.querySelector('[data-testid="tile-tip-chips"]');
  expect(row).not.toBeNull();
  const observed = new Set<Element>();
  for (const ro of FakeResizeObserver.live)
    for (const el of ro.targets) observed.add(el);
  // The whole bug in one assertion: the row whose width decides the fit has to
  // reach a real observer.
  expect(observed.has(row as Element)).toBe(true);

  // The tile narrows: 200px holds two 60px chips beside the `+N`.
  rowWidth = 200;
  for (const ro of FakeResizeObserver.live) ro.deliver(rowWidth);
  flush();

  expect(chips()).toEqual(["claude", "codex"]);
  expect(more()?.textContent).toBe("+3");
  expect(diagnostics()).toEqual([]);
});

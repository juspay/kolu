// @vitest-environment happy-dom
/** THE TIP'S CHIP ROW REFITS — through the REAL `createResizeObserver`, over
 *  the shared recording `ResizeObserver` fake.
 *
 *  `TileTip.test.tsx` pins the fit the row makes at MOUNT. The row's width and
 *  the chip list both move long after mount, and the only thing that notices a
 *  size is the observer. This file fakes the PLATFORM — the shared recording
 *  `ResizeObserver` and its layout table — so it can ask what a mount-time fit
 *  cannot: is the row handed to an observer at all, does a delivered resize
 *  re-decide the chips, and does a CHANGED CHIP LIST get its own answer rather
 *  than the previous list's.
 *
 *  Why it can regress: the primitive reads its target inside an effect's
 *  COMPUTE, which runs while the component body is still executing — before
 *  the returned JSX assigns any `ref`. A non-reactive target is read once as
 *  `undefined` and never revisited, so the row is never observed and a tile
 *  that narrows keeps showing chips that no longer fit. And a count WRITTEN
 *  from an effect, rather than derived from the measurements, survives the
 *  chip list it was computed for. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { installResizeObserver } from "@kolu/solid-test-setup/fakes";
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
  harnesses: undefined as unknown as () => readonly string[],
  setHarnesses: undefined as unknown as (v: readonly string[]) => void,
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
    isActiveTile: (id: string) => state.activeId() === id,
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
    harnesses: state
      .harnesses()
      .map((name) => ({ name, title: name, version: "1" })),
  }),
}));

const world = installResizeObserver();

{
  const [tipsOn, setTipsOn] = createSignal(true);
  const [meta, setMeta] = createSignal<unknown>(undefined);
  const [activeId, setActiveId] = createSignal<string | null>("t-1");
  const [collapsed, setCollapsed] = createSignal(false);
  const [harnesses, setHarnesses] = createSignal<readonly string[]>(HARNESSES);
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
    harnesses,
    setHarnesses: settles(setHarnesses),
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

/** Every chip twin's CONTENT measures the same; the `+N` twin is narrower. */
const CHIP_WIDTH = 60;
const PLUS_WIDTH = 40;

/** Lay the row out at `rowWidth` and every twin at its own width, then
 *  deliver — the order a browser has: observed first, sized after.
 *
 *  `padding` is what a chip's `px-[10px]` adds around its text: the twins'
 *  border boxes are that much wider than their content boxes, and the row a
 *  chip has to fit in holds the border box. */
function deliver(rowWidth: number, padding = 0): void {
  const padded = (width: number) => ({
    width,
    height: 24,
    borderWidth: width + padding,
    borderHeight: 24 + padding,
  });
  for (const el of world.observed()) {
    if (el instanceof HTMLElement && el.dataset.chipLabel !== undefined)
      world.setSize(el, padded(CHIP_WIDTH));
    else if (el.getAttribute("data-testid") === "tile-tip-chips")
      world.setSize(el, { width: rowWidth, height: 24 });
    else world.setSize(el, padded(PLUS_WIDTH));
  }
  world.deliver();
  flush();
}

beforeEach(() => {
  state.setTipsOn(true);
  state.setActiveId("t-1");
  state.setCollapsed(false);
  state.setHarnesses(HARNESSES);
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
  world.sizes.clear();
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

const mount = (): void => {
  expect(diagnostics()).toEqual([]);
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <TileTip id={"t-1" as never} />, host);
  flush();
};

it("observes its chip row, so a narrowed tile refits the chips", () => {
  mount();

  // Wide: every chip fits, nothing behind `+N`.
  deliver(2000);
  expect(chips()).toEqual(HARNESSES);
  expect(more()).toBeNull();

  const row = document.querySelector('[data-testid="tile-tip-chips"]');
  expect(row).not.toBeNull();
  // The whole bug in one assertion: the row whose width decides the fit has to
  // reach a real observer.
  expect(world.isObserved(row as Element)).toBe(true);

  // The tile narrows: 200px holds two 60px chips beside the `+N`.
  deliver(200);

  expect(chips()).toEqual(["claude", "codex"]);
  expect(more()?.textContent).toBe("+3");
  expect(diagnostics()).toEqual([]);
});

it("answers each CHANGED chip list with its own fit, never the last one's", () => {
  mount();
  // A narrow row from the start: 200px seats two 60px chips beside the `+N`.
  deliver(200);
  expect(chips()).toEqual(["claude", "codex"]);
  expect(more()?.textContent).toBe("+3");
  expect(diagnostics()).toEqual([]);

  // 1. Three chips: 3×60 + 2×6 = 192, which fits 200 whole — no `+N` at all.
  //    A count kept from the five-chip list would still hide one.
  state.setHarnesses(["claude", "codex", "pi"]);
  deliver(200);
  expect(chips()).toEqual(["claude", "codex", "pi"]);
  expect(more()).toBeNull();
  expect(diagnostics()).toEqual([]);

  // 2. Eight chips: the same two fit, six go behind the `+N`. Each new chip's
  //    twin is a newly observed element, so its width arrives from the
  //    observer and nothing has to re-measure the old ones.
  state.setHarnesses([
    "claude",
    "codex",
    "opencode",
    "pi",
    "omp",
    "aider",
    "goose",
    "cline",
  ]);
  deliver(200);
  expect(chips()).toEqual(["claude", "codex"]);
  expect(more()?.textContent).toBe("+6");
  expect(diagnostics()).toEqual([]);

  // 3. Four chips: 4×60 + 3×6 = 258 over the row, so two sit beside a `+2`.
  state.setHarnesses(["claude", "codex", "opencode", "pi"]);
  deliver(200);
  expect(chips()).toEqual(["claude", "codex"]);
  expect(more()?.textContent).toBe("+2");
  expect(diagnostics()).toEqual([]);
});

it("seats chips by the box they occupy, padding and all", () => {
  mount();
  // A chip's `px-[10px]` makes its border box 20px wider than its text: an
  // 80px chip whose content measures 60, beside a `+N` of 60 over 40.
  //
  // 200px of row holds ONE chip beside the `+N`: 80 + 6 + 60 = 146, where a
  // second takes 80 + 6 + 80 + 6 + 60 = 232. Measured by the content box the
  // same row looks to hold two (60 + 6 + 60 + 6 + 40 = 172), and the row is
  // `shrink-0`, so the chip that does not fit overflows the tip.
  deliver(200, 20);

  expect(chips()).toEqual(["claude"]);
  expect(more()?.textContent).toBe("+4");
  expect(diagnostics()).toEqual([]);

  // Wide enough for every border box: 5×80 + 4×6 = 424.
  deliver(430, 20);
  expect(chips()).toEqual(HARNESSES);
  expect(more()).toBeNull();
  expect(diagnostics()).toEqual([]);

  // 420 is 4px short of that, so the last chip folds: 4×80 + 3×6 = 338, and
  // 338 + 6 + 60 = 404 fits.
  deliver(420, 20);
  expect(chips()).toEqual(["claude", "codex", "opencode", "pi"]);
  expect(more()?.textContent).toBe("+1");
  expect(diagnostics()).toEqual([]);
});

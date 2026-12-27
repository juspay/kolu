// @vitest-environment happy-dom
/**
 * The tile tip's bar, mounted against mocked app state. It renders the fold's
 * answer and nothing else:
 *  - each tip: its lead, chips, rest and source;
 *  - the chips are the only click targets, and type for you: each launch chip
 *    launches its own harness (name + Enter), the skill chip inserts `/kolu `
 *    with no Enter — whichever harness is in front;
 *  - the launch chips that do not fit go behind a `+N` chip whose menu launches
 *    the picked one;
 *  - the bar opens while its state holds and folds away otherwise (another
 *    tile active, a command in front, an agent at work), with a 220ms height
 *    transition that reduced motion turns off;
 *  - a press on the bar neither selects nor drags the tile;
 *  - two sizes, one preference: the bar's chevron folds it to a tab hanging
 *    from the title bar, the tab opens the bar again, and both follow the
 *    state;
 *  - tone "Tint": accent-washed surface, accent lead and left edge, a solid
 *    accent chip, a muted source;
 *  - ambient tips off, or a sleeping terminal: no tip;
 *  - the in-body overlay is gone: the terminal does not mount it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installResizeObserver } from "@kolu/solid-test-setup/fakes";
import { createSignal, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // Filled in below, once solid-js is importable.
  tipsOn: undefined as unknown as () => boolean,
  setTipsOn: undefined as unknown as (v: boolean) => void,
  meta: undefined as unknown as () => unknown,
  setMeta: undefined as unknown as (v: unknown) => void,
  activeId: undefined as unknown as () => string | null,
  setActiveId: undefined as unknown as (v: string | null) => void,
  typed: [] as { id: string; text: string; enter: boolean }[],
  collapsed: undefined as unknown as () => boolean,
  setCollapsed: undefined as unknown as (v: boolean) => void,
}));

// The size is one preference: read and written through the wire.
vi.mock("../wire", () => ({
  preferences: () => ({ tipBarCollapsed: state.collapsed() }),
  updatePreferences: (p: { tipBarCollapsed: boolean }) =>
    state.setCollapsed(p.tipBarCollapsed),
}));
// The tooltip renders its trigger and keeps its words where a test can read
// them — through the same doors a component uses, so the prop reads are
// tracked rather than strict reads in a component body. (`vi.mock`'s factory
// runs BEFORE this module's imports, so solid can only be reached from inside
// it.)
vi.mock("../ui/Tip", async () => {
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
// The store's selection, as the real one answers it: the per-key "is this the
// active tile" selector over the active id. (A `vi.mock` factory is hoisted
// above this module's imports, so the selector can only be imported from
// inside it.)
vi.mock("../terminal/useTerminalStore", async () => {
  const { createKeySelector } = await import("../createKeySelector");
  return {
    useTerminalStore: () => ({
      getMetadata: () => state.meta(),
      activeId: () => state.activeId(),
      isActiveTile: createKeySelector(() => state.activeId()),
    }),
  };
});
vi.mock("../terminal/useTerminalCrud", () => ({
  useTerminalCrud: () => ({
    handleTypeInto: (id: string, text: string, enter: boolean) => ({
      id,
      text,
      enter,
    }),
  }),
}));
// The send path is mocked: running an action records what it would type.
vi.mock("../runAction", () => ({
  runAction: (
    _label: string,
    a: { id: string; text: string; enter: boolean },
  ) => state.typed.push(a),
}));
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
    harnesses: HARNESSES.map((name) => ({
      name,
      title: name,
      version: "1",
    })),
  }),
}));

{
  const [tipsOn, setTipsOn] = createSignal(true);
  const [meta, setMeta] = createSignal<unknown>(undefined);
  const [activeId, setActiveId] = createSignal<string | null>("t-1");
  const [collapsed, setCollapsed] = createSignal(false);
  // A write from another surface, as this terminal sees it: on the frame
  // after, which is when Solid has it.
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

/** The row's and the chip twins' sizes reach the tip the way a browser
 *  delivers them: through its own `ResizeObserver`. happy-dom lays nothing
 *  out, so the fake's layout table is where every width comes from. */
const world = installResizeObserver();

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
const REPO = { kind: "repo", info: { repoName: "kolu" } };
const NO_REPO = { kind: "none" };
const SHELL = { name: "zsh", title: null, shell: true };
/** `name` in front of the shell. */
const running = (name: string) => ({ name, title: null, shell: false });
const CLAUDE_STARTED = { foreground: running("claude") };
const CLAUDE_WAITING = {
  foreground: running("claude"),
  agent: { kind: "claude-code", state: "waiting" },
};

/** A live terminal's record at the shell in a repo, only the fields the tip
 *  reads. */
function live(over: Record<string, unknown> = {}) {
  return {
    state: "active",
    git: REPO,
    foreground: SHELL,
    agent: null,
    promptedAt: null,
    agents: AGENTS,
    ...over,
  };
}

let dispose: (() => void) | undefined;
let host: HTMLDivElement;
function mount() {
  dispose?.();
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <TileTip id={"t-1" as never} />, host);
}
const slot = () =>
  document.querySelector<HTMLElement>('[data-testid="tile-tip-slot"]');
const bar = () =>
  document.querySelector<HTMLElement>('[data-testid="tile-tip"]');
const tab = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="tile-tip-tab"]');
const collapse = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-testid="tile-tip-collapse"]',
  );
const tabOpen = () => tab()?.hasAttribute("data-open") ?? false;
const chip = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="tile-tip-chip"]');
const chips = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="tile-tip-chip"]',
    ),
  );
const isOpen = () => bar()?.hasAttribute("data-open") ?? false;

beforeEach(() => {
  state.setTipsOn(true);
  state.setActiveId("t-1");
  state.setCollapsed(false);
  state.setMeta(live());
  state.typed.length = 0;
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

describe("TileTip — the bar for each rung", () => {
  it("launch an agent: one chip per harness in the listing's order, no sentence after, agent-distro with the profile as the source", () => {
    mount();
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-launch-agent");
    expect(chips().map((c) => c.textContent)).toEqual(HARNESSES);
    expect(document.querySelector('[data-testid="tile-tip-rest"]')).toBeNull();
    expect(document.querySelector('[data-testid="tile-tip-more"]')).toBeNull();
    expect(
      document
        .querySelector('[data-testid="tile-tip-source"]')
        ?.textContent?.trim(),
    ).toBe("agent-distro · juspay");
    expect(
      document.querySelector(
        '[data-testid="tile-tip-source"] [data-testid="agent-distro-logo"]',
      ),
    ).not.toBeNull();
  });

  it("try a skill: the skill chip and its sentence, and the kolu plugin as the source", () => {
    state.setMeta(live(CLAUDE_STARTED));
    mount();
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-skill:claude");
    expect(chip()?.textContent).toBe("/kolu");
    expect(
      document.querySelector('[data-testid="tile-tip-rest"]')?.textContent,
    ).toBe("— drive one AI agent from another through kolu's terminals");
    expect(
      document
        .querySelector('[data-testid="tile-tip-source"]')
        ?.textContent?.trim(),
    ).toBe("kolu plugin");
    // The agent-distro logo marks agent-distro only.
    expect(
      document.querySelector('[data-testid="agent-distro-logo"]'),
    ).toBeNull();
  });

  it("tone Tint: the surface washed with the accent, an accent lead and left edge, a solid accent chip, a muted source; light mode deepens the lead and the chip to 4.5:1", () => {
    mount();
    const cls = bar()?.className ?? "";
    expect(cls).toContain(
      "bg-[color-mix(in_oklch,var(--color-accent)_22%,var(--color-surface-0))]",
    );
    expect(cls).toContain("text-fg");
    expect(cls).toContain("border-l-4");
    expect(cls).toContain("border-accent");
    const lead = bar()?.querySelector(".font-bold")?.className ?? "";
    expect(lead).toContain("text-accent");
    expect(lead).toContain(
      "[:root:not(.dark)_&]:text-[color-mix(in_oklch,var(--color-accent)_70%,var(--color-fg))]",
    );
    expect(chip()?.className).toContain("bg-accent");
    expect(chip()?.className).toContain(
      "[:root:not(.dark)_&]:bg-[color-mix(in_oklch,var(--color-accent)_85%,var(--color-fg))]",
    );
    expect(chip()?.className).toContain("text-surface-0");
    expect(
      document.querySelector('[data-testid="tile-tip-source"]')?.className,
    ).toContain("text-fg-2");
    expect(collapse()?.className).toContain("text-fg-2");
  });
});

describe("TileTip — the chip types for you", () => {
  it("each launch chip launches its own harness in this terminal (name + Enter)", () => {
    mount();
    expect(chips().map((c) => c.getAttribute("aria-label"))).toEqual(
      HARNESSES.map((h) => `Launch ${h}`),
    );
    for (const c of chips()) c.click();
    expect(state.typed).toEqual(
      HARNESSES.map((text) => ({ id: "t-1", text, enter: true })),
    );
  });

  it("the skill chip inserts /kolu into the agent's input, no Enter — as soon as the harness starts, before the agent is detected", () => {
    state.setMeta(live(CLAUDE_STARTED));
    mount();
    expect(chip()?.getAttribute("aria-label")).toBe(
      "Type “/kolu” into the input",
    );
    chip()?.click();
    expect(state.typed).toEqual([{ id: "t-1", text: "/kolu ", enter: false }]);
  });

  it("the same slash command in omp, pi, codex and opencode", () => {
    for (const harness of ["omp", "pi", "codex", "opencode"]) {
      state.typed.length = 0;
      state.setMeta(live({ foreground: running(harness) }));
      mount();
      expect(slot()?.getAttribute("data-tip-id")).toBe(`tip-skill:${harness}`);
      chip()?.click();
      expect(state.typed).toEqual([
        { id: "t-1", text: "/kolu ", enter: false },
      ]);
    }
  });

  it("the rest of the bar is not a click target", () => {
    state.setMeta(live(CLAUDE_STARTED));
    mount();
    // The chip, and the chevron that folds the bar.
    expect(
      Array.from(bar()?.querySelectorAll("button") ?? []).map((b) =>
        b.getAttribute("data-testid"),
      ),
    ).toEqual(["tile-tip-chip", "tile-tip-collapse"]);
    document
      .querySelector<HTMLElement>('[data-testid="tile-tip-rest"]')
      ?.click();
    bar()?.click();
    expect(state.typed).toEqual([]);
  });

  it("a press on the bar neither selects nor drags the tile", () => {
    mount();
    const seen: string[] = [];
    for (const type of ["mousedown", "pointerdown"])
      host.addEventListener(type, () => seen.push(type));
    bar()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    bar()?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(seen).toEqual([]);
  });
});

describe("TileTip — rung 2's chips that do not fit go behind +N", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    world.sizes.clear();
  });

  /** Every chip 60px wide, in a 200px row: two fit beside the `+N`. The sizes
   *  arrive the way the browser delivers them — after the mount that got the
   *  elements observed. */
  function narrow() {
    for (const el of world.observed()) {
      if (el instanceof HTMLElement && el.dataset.chipLabel !== undefined)
        world.setSize(el, { width: 60, height: 24 });
      else if (el.getAttribute("data-testid") === "tile-tip-chips")
        world.setSize(el, { width: 200, height: 24 });
      else world.setSize(el, { width: 40, height: 24 });
    }
    world.deliver();
    flush();
  }

  it("keeps the whole chips that fit, then +N for the rest", () => {
    mount();
    narrow();
    expect(chips().map((c) => c.textContent)).toEqual(["claude", "codex"]);
    const more = document.querySelector('[data-testid="tile-tip-more"]');
    expect(more?.textContent).toBe("+3");
    expect(more?.getAttribute("aria-label")).toBe("3 more");
  });

  it("the +N menu lists the rest, and picking one launches it", () => {
    mount();
    narrow();
    document
      .querySelector<HTMLButtonElement>('[data-testid="tile-tip-more"]')
      ?.click();
    flush();
    const menu = document.querySelector('[data-testid="tile-tip-more-menu"]');
    expect(
      Array.from(menu?.querySelectorAll("button") ?? []).map(
        (b) => b.textContent,
      ),
    ).toEqual(["opencode", "pi", "omp"]);
    document
      .querySelector<HTMLButtonElement>(
        '[data-testid="tile-tip-more-option-pi"]',
      )
      ?.click();
    flush();
    expect(state.typed).toEqual([{ id: "t-1", text: "pi", enter: true }]);
    expect(
      document.querySelector('[data-testid="tile-tip-more-menu"]'),
    ).toBeNull();
  });

  it("with room for all, there is no +N", () => {
    mount();
    expect(chips()).toHaveLength(HARNESSES.length);
    expect(document.querySelector('[data-testid="tile-tip-more"]')).toBeNull();
  });
});

describe("TileTip — pops in and out", () => {
  it("is 36px open and 0 folded, with a 220ms ease-out height transition off under reduced motion", () => {
    mount();
    expect(bar()?.style.height).toBe("36px");
    const cls = bar()?.className ?? "";
    expect(cls).toContain("transition-[height]");
    expect(cls).toContain("duration-[220ms]");
    expect(cls).toContain("ease-[cubic-bezier(.2,.8,.2,1)]");
    expect(cls).toContain("motion-reduce:transition-none");
    state.setActiveId("t-2");
    expect(isOpen()).toBe(false);
    expect(bar()?.style.height).toBe("0px");
  });

  it("keeps its words while folding, and takes no input folded", () => {
    mount();
    state.setActiveId("t-2");
    expect(chip()?.textContent).toBe("claude");
    expect(bar()?.hasAttribute("inert")).toBe(true);
    expect(slot()?.getAttribute("aria-label")).toBeNull();
  });

  it("follows the state: launching a harness turns the launch tip into the skill tip, and back at the shell", () => {
    mount();
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-launch-agent");
    state.setMeta(live(CLAUDE_STARTED));
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-skill:claude");
    state.setMeta(live(CLAUDE_WAITING));
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-skill:claude");
    state.setMeta(live());
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-launch-agent");
  });

  it("folds outside a repo (there is no cd tip)", () => {
    state.setMeta(live({ git: NO_REPO }));
    mount();
    expect(isOpen()).toBe(false);
  });

  it("folds on the first live turn", () => {
    state.setMeta(live(CLAUDE_WAITING));
    mount();
    expect(isOpen()).toBe(true);
    state.setMeta(live({ ...CLAUDE_WAITING, promptedAt: 1000 }));
    expect(isOpen()).toBe(false);
  });

  it("folds while an agent works, and opens again when it is earned again", () => {
    state.setMeta(live({ agent: CLAUDE_WAITING }));
    mount();
    expect(isOpen()).toBe(true);
    state.setMeta(
      live({
        foreground: running("claude"),
        agent: { kind: "claude-code", state: "thinking" },
      }),
    );
    expect(isOpen()).toBe(false);
    state.setMeta(live({ agent: CLAUDE_WAITING }));
    expect(isOpen()).toBe(true);
  });

  it("folds with a command in front of the shell", () => {
    mount();
    state.setMeta(
      live({ foreground: { name: "make", title: null, shell: false } }),
    );
    expect(isOpen()).toBe(false);
  });

  it("git not resolved yet stays folded — then the launch tip", () => {
    state.setMeta(live({ git: { kind: "unresolved" } }));
    mount();
    expect(isOpen()).toBe(false);
    expect(chip()).toBeNull();
    state.setMeta(live());
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-launch-agent");
  });
});

describe("TileTip — two sizes: the bar and the tab", () => {
  it("the bar's chevron folds it to the tab: the terminal gets its rows back, the tab shows the lead", () => {
    mount();
    expect(isOpen()).toBe(true);
    expect(tabOpen()).toBe(false);
    expect(tab()?.closest("[inert]")).not.toBeNull();
    collapse()?.click();
    expect(state.collapsed()).toBe(true);
    expect(isOpen()).toBe(false);
    expect(bar()?.style.height).toBe("0px");
    expect(tabOpen()).toBe(true);
    expect(tab()?.closest("[inert]")).toBeNull();
    expect(tab()?.textContent).toBe("Launch an agent");
    expect(tab()?.getAttribute("aria-label")).toBe(
      "Open the tip: Launch an agent",
    );
    expect(slot()?.getAttribute("data-size")).toBe("tab");
    // Folding typed nothing.
    expect(state.typed).toEqual([]);
  });

  it("the tab carries the whole sentence as its tooltip, and opens the bar", () => {
    state.setCollapsed(true);
    state.setMeta(live(CLAUDE_STARTED));
    mount();
    expect(tab()?.textContent).toBe("Try a skill");
    expect(tab()?.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toBe(
      "Try a skill: /kolu — drive one AI agent from another through kolu's terminals",
    );
    tab()?.click();
    expect(state.collapsed()).toBe(false);
    expect(isOpen()).toBe(true);
    expect(tabOpen()).toBe(false);
    expect(state.typed).toEqual([]);
  });

  it("the tab slides down from under the title bar with the same 220ms motion", () => {
    state.setCollapsed(true);
    mount();
    expect(tab()?.style.transform).toBe("none");
    const cls = tab()?.className ?? "";
    expect(cls).toContain("duration-[220ms]");
    expect(cls).toContain("motion-reduce:transition-none");
    state.setActiveId("t-2");
    expect(tabOpen()).toBe(false);
    expect(tab()?.style.transform).toBe("translateY(-100%)");
  });

  it("the tab follows the state too: no tip, no tab", () => {
    state.setCollapsed(true);
    mount();
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-launch-agent");
    state.setMeta(live(CLAUDE_STARTED));
    expect(slot()?.getAttribute("data-tip-id")).toBe("tip-skill:claude");
    expect(tab()?.textContent).toBe("Try a skill");
    state.setMeta(live({ ...CLAUDE_WAITING, promptedAt: 1000 }));
    expect(tabOpen()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(slot()?.hasAttribute("data-tip-id")).toBe(false);
  });

  it("the tab takes the same tone", () => {
    state.setCollapsed(true);
    mount();
    const cls = tab()?.className ?? "";
    expect(cls).toContain(
      "bg-[color-mix(in_oklch,var(--color-accent)_22%,var(--color-surface-0))]",
    );
    expect(cls).toContain("border-accent");
    expect(tab()?.querySelector("span")?.className).toContain("text-accent");
  });

  it("a press on the tab neither selects nor drags the tile", () => {
    state.setCollapsed(true);
    mount();
    const seen: string[] = [];
    for (const type of ["mousedown", "pointerdown"])
      host.addEventListener(type, () => seen.push(type));
    tab()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    tab()?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(seen).toEqual([]);
  });
});

describe("TileTip — where there is none", () => {
  it("with the ambient tips off", () => {
    state.setTipsOn(false);
    mount();
    expect(isOpen()).toBe(false);
    state.setCollapsed(true);
    expect(tabOpen()).toBe(false);
  });

  it("on a sleeping terminal", () => {
    state.setMeta({ state: "sleeping" });
    mount();
    expect(isOpen()).toBe(false);
  });
});

describe("TileTip — a switch is the business of the two tiles it moves between", () => {
  it("re-asks the tip of the tile left and the tile reached, and not a third", () => {
    if (OBSERVE === undefined)
      throw new Error("this file needs Solid's development build");
    // Which tips' `answer` re-ran, by the engine's own node identity.
    const asked = new Set<number>();
    const unsubscribe = OBSERVE.records.subscribe("rerun", (event) => {
      if (event.nodeName === "answer") asked.add(event.nodeId);
    });
    dispose?.();
    host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <>
          <TileTip id={"t-1" as never} />
          <TileTip id={"t-2" as never} />
          <TileTip id={"t-3" as never} />
        </>
      ),
      host,
    );
    flush();
    try {
      asked.clear();
      state.setActiveId("t-2");
      expect(asked.size).toBe(2);
    } finally {
      unsubscribe();
    }
  });
});

describe("TileTip — the bar is tile chrome, not part of the terminal", () => {
  const src = (rel: string) =>
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), "utf8");

  it("the terminal does not mount it, and App hands it to the tile", () => {
    expect(src("../terminal/Terminal.tsx")).not.toMatch(/TileTip/);
    expect(src("../App.tsx")).toMatch(/renderTileBar=\{\(id\) => <TileTip/);
  });
});

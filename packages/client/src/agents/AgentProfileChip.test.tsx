// @vitest-environment happy-dom
/**
 * The tile header's agent-distro pill: ONE button in the theme pill's
 * treatment, wearing agent-distro's mark — the profile in effect (none with
 * no profile) and the package's dimmer short hash.
 *
 *  - current: a click is the caller's (the tile chrome opens Settings);
 *  - stale with nothing to restart into yet: dimmed, still opens Settings;
 *  - stale and restartable: the same pill grows "↻ Restart" and the WHOLE pill
 *    is the restart — a plain shell restarts on the first press; a live agent
 *    arms first (the armed text for 5 s), lapses, disarms when the agent goes
 *    quiet; a restart in flight disables the pill, so a double click is one.
 */

import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentChipLabel,
  agentRestartAction,
  type AgentStaleness,
} from "@kolu/agent-distro/status";
import type { TerminalAgents } from "@kolu/agent-distro/schema";
import type { ChipRestart } from "./AgentProfileChip";
import { RESTART_ARM_MS } from "./restartGuard";

const bag = vi.hoisted(() => ({ tips: [] as string[] }));

// The chip decides its one-shot tip in its own effect's compute and shows it
// from the arm, so the double answers both halves: due until it is raised.
vi.mock("../settings/useTips", () => ({
  useTips: () => ({
    tipDue: (tip: { id: string }) => !bag.tips.includes(tip.id),
    raiseTip: (tip: { id: string }) => {
      bag.tips.push(tip.id);
    },
  }),
}));

const { default: AgentProfileChip } = await import("./AgentProfileChip");

const BUNDLE = "/nix/store/nd11nx5f1dkf02cr9dhxqq4axg23vzgc-agent-distro";
const JUSPAY = {
  reference: "github:juspay/skills",
  name: "juspay",
  path: "/nix/store/p-juspay",
};
/** A terminal with Juspay's profile over the package. */
const WITH_JUSPAY: TerminalAgents = { bundle: BUNDLE, profiles: [JUSPAY] };
const STALE: AgentStaleness = {
  kind: "stale",
  had: { stack: "juspay", hash: "nd11nx5f" },
  now: { kind: "set", stack: "juspay", hash: "ivzki9f3" },
};

/** The action for a stale terminal whose agents stay on. */
const RESTART_AGENT = agentRestartAction(STALE);

let dispose: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose?.();
  document.body.innerHTML = "";
  bag.tips = [];
  vi.useRealTimers();
});

function mount(opts: {
  agents?: TerminalAgents;
  onClick?: (e: MouseEvent) => void;
  staleness?: AgentStaleness;
  restart?: ChipRestart;
  guarded?: boolean;
}) {
  const [guarded, setGuarded] = createSignal(opts.guarded ?? false);
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <AgentProfileChip
        agents={opts.agents ?? WITH_JUSPAY}
        buttonClass="tile-button"
        where="naiveintent"
        onClick={opts.onClick ?? (() => {})}
        staleness={opts.staleness}
        restart={
          opts.restart === undefined
            ? undefined
            : { ...opts.restart, guarded: guarded() }
        }
      />
    ),
    root,
  );
  const chip = root.querySelector<HTMLButtonElement>(
    '[data-testid="tile-agent-chip"]',
  );
  if (!chip) throw new Error("no chip rendered");
  const action = () =>
    chip.querySelector('[data-testid="tile-agent-restart"]')?.textContent;
  return { chip, action, setGuarded };
}

function restartable(run = vi.fn(() => Promise.resolve())) {
  return {
    run,
    restart: { guarded: false, action: RESTART_AGENT, run },
  };
}

describe("AgentProfileChip — current", () => {
  it("is a button in the tile chrome's class, wearing the agent-distro mark", () => {
    const { chip } = mount({});
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.className).toContain("tile-button");
    expect(
      chip.querySelector('[data-testid="agent-distro-logo"] svg'),
    ).not.toBeNull();
  });

  it("shows the profile, then the bundle's 8-character short hash, and no action", () => {
    const { chip, action } = mount({});
    const spans = [...chip.querySelectorAll(":scope > span")].map(
      (s) => s.textContent,
    );
    expect(spans.slice(1)).toEqual(["juspay", "nd11nx5f"]);
    expect(action()).toBeUndefined();
  });

  it("with no profile, shows the hash alone", () => {
    const { chip } = mount({ agents: { bundle: BUNDLE, profiles: [] } });
    const spans = [...chip.querySelectorAll(":scope > span")].map(
      (s) => s.textContent,
    );
    expect(spans.slice(1)).toEqual(["nd11nx5f"]);
    expect(chip.hasAttribute("data-profile")).toBe(false);
  });

  it("says what the terminal got and what a click does; the store path is in the accessible name only", () => {
    const { chip } = mount({});
    const agents = WITH_JUSPAY;
    expect(agentChipLabel(agents)).toBe(
      "This terminal started with the coding agents (nd11nx5f) and juspay. Click to choose what new terminals get.",
    );
    expect(chip.getAttribute("aria-label")).toBe(
      `${agentChipLabel(agents)} Package: ${BUNDLE}`,
    );
  });

  it("names the profile in effect once agent-distro said, else the stack — the tooltip says where it came from", () => {
    const reference: TerminalAgents = {
      bundle: BUNDLE,
      profiles: [
        { reference: "github:me/profile", name: "mine", path: "/nix/store/m" },
      ],
    };
    const before = mount({ agents: reference }).chip;
    expect(before.getAttribute("data-profile")).toBe("mine");
    dispose?.();
    document.body.innerHTML = "";
    const effective = {
      ...reference,
      effective: {
        name: "mine + ekala",
        description: "Ekala's agents",
        source: "from /home/me/ekala-ai-skills/plugin.json",
      },
    };
    const { chip } = mount({ agents: effective });
    const spans = [...chip.querySelectorAll(":scope > span")].map(
      (s) => s.textContent,
    );
    expect(spans.slice(1)).toEqual(["mine + ekala", "nd11nx5f"]);
    expect(chip.getAttribute("aria-label")).toContain(
      "from /home/me/ekala-ai-skills/plugin.json",
    );
  });

  it("hands its click to the caller (the tile chrome opens Settings)", () => {
    const onClick = vi.fn();
    const { chip } = mount({ onClick });
    chip.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("raises the one-shot agents tip when it first appears", () => {
    mount({});
    expect(bag.tips).toEqual(["agents"]);
  });
});

describe("AgentProfileChip — stale", () => {
  it("nothing to restart into yet: dimmed, no strikethrough, no action, still opens Settings", () => {
    const onClick = vi.fn();
    const { chip, action } = mount({ onClick, staleness: STALE });
    expect(chip.hasAttribute("data-stale")).toBe(true);
    expect(chip.hasAttribute("data-restart")).toBe(false);
    expect(chip.innerHTML).not.toContain("line-through");
    expect(action()).toBeUndefined();
    chip.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("restartable: the whole pill is the restart — a plain shell restarts on the first press", () => {
    const onClick = vi.fn();
    const { run, restart } = restartable();
    const { chip, action } = mount({ onClick, staleness: STALE, restart });
    expect(action()).toBe("↻ Restart");
    chip.click();
    flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("a live agent: the first press arms with the caller's text, the second restarts", () => {
    const { run, restart } = restartable();
    const { chip, action } = mount({
      staleness: STALE,
      restart,
      guarded: true,
    });
    chip.click();
    flush();
    expect(run).not.toHaveBeenCalled();
    expect(action()).toBe("↻ Restart agent");
    expect(chip.hasAttribute("data-armed")).toBe(true);
    chip.click();
    flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("an armed pill lapses after 5 s, and the next press only arms again", () => {
    const { run, restart } = restartable();
    const { chip, action } = mount({
      staleness: STALE,
      restart,
      guarded: true,
    });
    chip.click();
    flush();
    vi.advanceTimersByTime(RESTART_ARM_MS - 1);
    flush();
    expect(action()).toBe("↻ Restart agent");
    vi.advanceTimersByTime(1);
    flush();
    expect(action()).toBe("↻ Restart");
    chip.click();
    flush();
    expect(run).not.toHaveBeenCalled();
  });

  it("the agent going quiet while armed disarms it", () => {
    const { restart } = restartable();
    const { chip, action, setGuarded } = mount({
      staleness: STALE,
      restart,
      guarded: true,
    });
    chip.click();
    flush();
    setGuarded(false);
    flush();
    expect(action()).toBe("↻ Restart");
    expect(chip.hasAttribute("data-armed")).toBe(false);
  });

  it("in flight: the pill is disabled and dimmed, so a double click is one restart", async () => {
    let settle!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((r) => {
          settle = r;
        }),
    );
    const { chip } = mount({
      staleness: STALE,
      restart: { guarded: false, action: RESTART_AGENT, run },
    });
    chip.click();
    flush();
    chip.click();
    flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(chip.disabled).toBe(true);
    expect(chip.className).toContain("opacity-50");
    settle();
    await vi.waitFor(() => expect(chip.disabled).toBe(false));
  });
});

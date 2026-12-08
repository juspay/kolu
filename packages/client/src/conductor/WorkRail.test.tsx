// @vitest-environment happy-dom
/**
 * THE SIDEBAR — what each work's entry says and where it sits: the wait chip
 * only while the work waits on you, three terminal marks then a count, the
 * works that need you pinned above the rest, Finished folded on the
 * overview's switch, and the way back to all the works only while one is
 * picked.
 */

import { Option } from "effect";
import type { Work, WorkId, WorkRow } from "kolu-work";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StandingLine } from "./workReadings";

const NOW = Date.parse("2026-01-01T00:10:00Z");

const world = vi.hoisted(() => ({
  facts: new Map<string, { members: number; at: unknown }>(),
  /** The record moved: what makes the face read its work's standing again. */
  moved: () => {},
}));

const unread = vi.hoisted(() => ({
  value: (() => []) as () => readonly unknown[],
}));

vi.mock("./workFacts", async () => {
  // The factory is hoisted above this file's imports, so the primitive it
  // needs is reached from inside it.
  const solid = await import("solid-js");
  const [moves, setMoves] = solid.createSignal(0);
  world.moved = () => setMoves((n) => n + 1);
  // A LINE THAT DID NOT MOVE KEEPS ITS OBJECT, as the real fold's does, so
  // the marks under it are not what this file measures.
  const lines = new Map<string, ReadonlyArray<unknown>>();
  return {
    createWorkFacts: (id: () => string) => {
      const one = () => world.facts.get(id());
      return {
        members: () => {
          const count = one()?.members ?? 0;
          const key = `${id()}:${count}`;
          const was = lines.get(key);
          if (was !== undefined) return was;
          const next = Array.from({ length: count }, (_, i) => ({
            terminal: `local/${i}`,
            split: { host: "local", id: `t${i}` },
            standing: undefined,
          }));
          lines.set(key, next);
          return next;
        },
        pr: () => Option.none(),
        checks: () => Option.none(),
        // A FRESH LINE PER READ, which is what the real fold returns: the
        // gate the rail closes on it is the thing under test, so a mock
        // handing back one kept object would prove nothing.
        at: () => {
          moves();
          const line = one()?.at as StandingLine | undefined;
          return line === undefined ? undefined : { ...line };
        },
      };
    },
  };
});
vi.mock("./MemberPip", () => ({
  default: () => <span data-testid="member-pip-stub" />,
}));
vi.mock("./useWorks", () => ({ useUnreadDecisions: () => unread.value }));
vi.mock("../ui/shown", async (actual) => ({
  ...(await actual<typeof import("../ui/shown")>()),
  useShownClock: () => () => NOW,
}));

import WorkRail from "./WorkRail";
import {
  decidedWanted,
  isFinishedOpen,
  pickedWork,
  pickWork,
  toggleFinished,
  unpickWork,
} from "./workListing";
import { createSignal, flush } from "solid-js";
import { standingClock } from "./WorkStanding";

const standing = (who: StandingLine["who"], lead: string): StandingLine => ({
  who,
  reason:
    who === "you"
      ? "question"
      : who === "ci"
        ? "ci"
        : who === "agent"
          ? "working"
          : "merged",
  lead,
  what: Option.none(),
  tasks: Option.none(),
  ink: who === "you" ? "text-alert" : "text-fg-2",
  quiet: false,
  since: "2026-01-01T00:07:00Z",
  clock: "for",
});

const row = (id: string, title: string): WorkRow =>
  [
    id as WorkId,
    {
      key: { kind: "watch", host: "local", id: "a" },
      title,
      events: [],
      decisions: [],
      startedAt: "2026-01-01T00:00:00Z",
      state: { kind: "open" },
      worktree: { kind: "unread" },
    } as Work,
  ] as WorkRow;

/** The same work on a BRANCH, read again — a fresh record with a fresh key,
 *  which is what the collection hands the sidebar on every frame. */
const branchRow = (id: string, title: string): WorkRow =>
  [
    id as WorkId,
    {
      key: {
        kind: "branch",
        host: "local",
        repo: "/home/me/code/kolu",
        branch: "csv-export",
        repoBy: { kind: "git" },
      },
      title,
      events: [],
      decisions: [],
      startedAt: "2026-01-01T00:00:00Z",
      state: { kind: "open" },
      worktree: { kind: "unread" },
    } as Work,
  ] as WorkRow;

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

beforeEach(() => {
  world.facts = new Map();
  unpickWork();
  if (isFinishedOpen()) toggleFinished();
});
afterEach(() => {
  dispose?.();
  root?.remove();
  unread.value = () => [];
});

type Groups = {
  waiting?: WorkRow[];
  moving?: WorkRow[];
  finished?: WorkRow[];
};

/** Hand the sidebar new groups, as the column does on any work's change. */
let setGroups: (groups: Groups) => void = () => {};

function mount(initial: Groups): HTMLElement {
  const [groups, set] = createSignal(initial);
  setGroups = set;
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <WorkRail
        groups={{
          get waiting() {
            return groups().waiting ?? [];
          },
          get plan() {
            return groups().moving ?? [];
          },
          build: [],
          review: [],
          checks: [],
          watching: [],
          get finished() {
            return groups().finished ?? [];
          },
        }}
      />
    ),
    root,
  );
  return root;
}

const entry = (el: HTMLElement, id: string) => {
  const found = el.querySelector<HTMLElement>(`[data-rail-work="${id}"]`);
  if (found === null) throw new Error(`no entry for ${id}`);
  return found;
};

describe("the works sidebar", () => {
  it("says what a work wants in the strip's tooltip, not just who it waits on", () => {
    world.facts.set("a", {
      members: 1,
      at: {
        ...standing("you", "Merge PR #77"),
        reason: "merge",
        what: Option.some("green"),
        clock: "green",
      } satisfies StandingLine,
    });
    const el = mount({ waiting: [row("a", "Dark mode")] });
    expect(entry(el, "a").title).toContain("Needs you · Merge PR #77 · green");
  });

  it("shows the wait chip only while the work waits on you", () => {
    world.facts.set("a", {
      members: 1,
      at: standing("you", "Approve the plan?"),
    });
    world.facts.set("b", {
      members: 1,
      at: standing("agent", "Building"),
    });
    const el = mount({
      waiting: [row("a", "Dark mode")],
      moving: [row("b", "CSV export")],
    });
    expect(
      entry(el, "a").querySelector('[data-testid="works-rail-wait"]')
        ?.textContent,
    ).toBe("3m");
    expect(
      entry(el, "b").querySelector('[data-testid="works-rail-wait"]'),
    ).toBeNull();
    // The card's own clock for a work at work (`standingClock`): a plain
    // duration, not an age.
    expect(
      entry(el, "b").querySelector('[data-testid="works-rail-since"]')
        ?.textContent,
    ).toBe(standingClock(standing("agent", "Building"), NOW));
    expect(
      entry(el, "b").querySelector('[data-testid="works-rail-standing"]')
        ?.textContent,
    ).toBe("Building");
  });

  it("keeps an entry and its marks when the works are handed over again", () => {
    world.facts.set("a", {
      members: 2,
      at: standing("agent", "Building"),
    });
    world.facts.set("b", {
      members: 1,
      at: standing("agent", "Building"),
    });
    const el = mount({ moving: [row("a", "CSV export"), row("b", "Docs")] });
    const before = entry(el, "a");
    const marks = [
      ...before.querySelectorAll('[data-testid="member-pip-stub"]'),
    ];
    // Another work's record changes: every row is minted afresh.
    setGroups({ moving: [row("a", "CSV export"), row("b", "Docs, again")] });
    flush();
    expect(entry(el, "a")).toBe(before);
    // Its own record changes.
    setGroups({ moving: [row("a", "CSV export, renamed"), row("b", "Docs")] });
    flush();
    const after = entry(el, "a");
    expect(after).toBe(before);
    const now = [...after.querySelectorAll('[data-testid="member-pip-stub"]')];
    expect(now).toHaveLength(marks.length);
    expect(now.every((mark, i) => mark === marks[i])).toBe(true);
    expect(after.textContent).toContain("CSV export, renamed");
  });

  it("says the card's own status line, and draws no agent mark and no PR pip", () => {
    world.facts.set("a", {
      members: 5,
      at: standing("agent", "Building"),
    });
    const one = entry(mount({ moving: [row("a", "Busy work")] }), "a");
    expect(
      one.querySelector('[data-testid="works-rail-standing"]')?.textContent,
    ).toBe("Building");
    expect(one.querySelector('[data-testid="member-pip-stub"]')).toBeNull();
    expect(one.querySelector('[data-testid="dock-row-pr-pip"]')).toBeNull();
  });

  it("pins the works that need you above the rest", () => {
    world.facts.set("a", {
      members: 0,
      at: standing("you", "Approve the plan?"),
    });
    world.facts.set("b", {
      members: 0,
      at: standing("agent", "Building"),
    });
    const el = mount({
      waiting: [row("a", "Dark mode")],
      moving: [row("b", "CSV export")],
    });
    const pinned = el.querySelector('[data-testid="works-rail-pinned"]');
    expect(pinned?.querySelector('[data-rail-work="a"]')).not.toBeNull();
    expect(pinned?.querySelector('[data-rail-work="b"]')).toBeNull();
    expect(pinned?.textContent).toContain("Needs you · 1");
  });

  it("keeps an entry's clock and its repository while the record moves five times", () => {
    world.facts.set("a", {
      members: 1,
      at: standing("agent", "Building"),
    });
    const el = mount({ moving: [branchRow("a", "CSV export")] });
    const before = entry(el, "a");
    const clock = before.querySelector(
      '[data-testid="works-rail-since"]',
    )?.textContent;
    const monogram = before.querySelector('[data-testid="repo-monogram"]');
    // Five, not four: the diagnostic fires at four equal publishes, so the
    // run must go past it rather than stop on it.
    for (let move = 1; move <= 5; move += 1) {
      setGroups({ moving: [branchRow("a", "CSV export")] });
      world.moved();
      flush();
    }
    const after = entry(el, "a");
    expect(after).toBe(before);
    expect(
      after.querySelector('[data-testid="works-rail-since"]')?.textContent,
    ).toBe(clock);
    expect(after.querySelector('[data-testid="repo-monogram"]')).toBe(monogram);
  });

  it("folds Finished on the overview's switch", () => {
    world.facts.set("f", { members: 0, at: standing("done", "Merged #7") });
    const el = mount({ finished: [row("f", "Old work")] });
    expect(el.querySelector('[data-rail-work="f"]')).toBeNull();
    el.querySelector<HTMLElement>(
      '[data-testid="works-rail-finished-toggle"]',
    )?.click();
    flush();
    expect(isFinishedOpen()).toBe(true);
    expect(el.querySelector('[data-rail-work="f"]')).not.toBeNull();
  });

  it("offers the way back to all the works only while one is picked", () => {
    world.facts.set("a", {
      members: 0,
      at: standing("agent", "Building"),
    });
    const el = mount({ moving: [row("a", "CSV export")] });
    expect(el.querySelector('[data-testid="works-all"]')).toBeNull();
    pickWork("a" as WorkId);
    flush();
    expect(el.querySelector('[data-testid="works-all"]')).not.toBeNull();
  });

  it("pins how much is decided for you, and goes back to all work", () => {
    unread.value = () => [{}, {}];
    world.facts.set("a", {
      members: 0,
      at: standing("agent", "Building"),
    });
    pickWork("a" as WorkId);
    const el = mount({ moving: [row("a", "CSV export")] });
    const line = el.querySelector<HTMLElement>(
      '[data-testid="works-rail-decided"]',
    );
    expect(line?.textContent).toContain("Decided for you");
    expect(line?.textContent).toContain("2 to read");
    const before = decidedWanted();
    line?.click();
    flush();
    expect(decidedWanted()).toBe(before + 1);
    expect(pickedWork()).toBeNull();
  });
});

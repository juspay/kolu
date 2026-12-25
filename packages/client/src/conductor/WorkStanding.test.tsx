// @vitest-environment happy-dom
/**
 * A STANDING LINE DRAWS THE TASK BAR BESIDE THE FRACTION IT NAMES. The count
 * is the agent's own (`Building · 7/12`), so the bar is a second reading of
 * the same number, never a separate one.
 */

import { Option } from "effect";
import type { Work } from "kolu-work";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import WorkStanding from "./WorkStanding";
import type { StandingLine } from "./workReadings";

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
});

const WORK = {
  key: { kind: "watch", host: "local", id: "a" },
  title: "Export the ledger",
  events: [],
  decisions: [],
  startedAt: "2026-01-01T09:00:00.000Z",
  state: { kind: "open" },
  worktree: { kind: "unread" },
} as unknown as Work;

const line = (over: Partial<StandingLine> = {}): StandingLine => ({
  who: "agent",
  reason: "working",
  lead: "Building",
  what: Option.none(),
  tasks: Option.none(),
  ink: "text-stage-build",
  quiet: false,
  since: "2026-01-01T09:00:00.000Z",
  clock: "for",
  ...over,
});

describe("a standing line with a task count", () => {
  it("draws the fraction and a bar with the same count", () => {
    root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <WorkStanding
          work={WORK}
          line={line({
            what: Option.some("7/12"),
            tasks: Option.some({ done: 7, total: 12 }),
          })}
          testId="work-card-standing"
        />
      ),
      root,
    );
    expect(
      root.querySelector('[data-testid="work-standing-what"]')?.textContent,
    ).toContain("7/12");
    const bar = root.querySelector<HTMLElement>(
      '[data-testid="work-task-bar"]',
    );
    expect(bar?.title).toBe("7 of 12 tasks done");
    expect((bar?.firstElementChild as HTMLElement | null)?.style.width).toBe(
      `${(100 * 7) / 12}%`,
    );
  });

  it("draws no bar when the line names no count", () => {
    root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <WorkStanding work={WORK} line={line()} testId="work-card-standing" />
      ),
      root,
    );
    expect(root.querySelector('[data-testid="work-task-bar"]')).toBeNull();
  });
});

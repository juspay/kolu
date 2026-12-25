// @vitest-environment happy-dom
/**
 * THE RING A ROUTE LEAVES ON A CARD IS THE STYLESHEET'S, AND IT ENDS ITSELF.
 *
 * `.work-card[data-flash]` is a one-shot keyframe animation (`index.css`),
 * so the mark comes off when the animation is over — the browser's business,
 * not a signal's. The card used to hold a `flash` signal and take it down
 * from a bare `setTimeout` a second later: a reactive write landing in no
 * flush anyone asked for, long after the ask it belongs to, and a second ask
 * inside that second needed a whole extra frame to restart the animation.
 *
 * What is pinned here: three asks for the same card, each one marking it in
 * the frame it scrolls in (the one frame the layout owes, see
 * `WorkCard.wanted.test.tsx`), the attribute written exactly twice for a
 * restart — off and on, inside that frame — and nothing written afterwards,
 * however long the test waits.
 */

import { openWork, type Work, type WorkId, workIdOf } from "kolu-work";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";

vi.mock("../palette/fleetTerminals", () => ({
  fleetTerminalStanding: () => ({ kind: "gone" }),
}));
vi.mock("./useWorks", () => ({
  useWorkMap: () => () => new Map(),
  useWorkAt: () => undefined,
  useWorkMembers: () => () => new Map(),
  useWorkPrs: () => () => new Map(),
  // No terminal of this work has a reading of its own here.
  useSeen: () => () => new Map(),
}));
vi.mock("./WorkCode", () => ({ default: () => <div /> }));
vi.mock("./WorkLive", () => ({ default: () => <div /> }));
vi.mock("./WorkTerminals", () => ({ default: () => <div /> }));
vi.mock("./WorkSubtitle", () => ({ default: () => <p /> }));

import { Shown } from "../ui/shown";
import WorkCard from "./WorkCard";
import { showWork, unpickWork } from "./workListing";

const KEY = {
  kind: "branch",
  host: "local",
  repo: "/r",
  branch: "flash",
  repoBy: { kind: "git" },
} as const;
const ID: WorkId = workIdOf(KEY);

const work = (): Work =>
  openWork({
    key: KEY,
    title: "The work a route points at",
    at: "2026-11-16T01:00:00.000Z",
    request: { kind: "none" },
  });

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

Object.defineProperty(Element.prototype, "scrollIntoView", {
  writable: true,
  value: () => {},
});

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  unpickWork();
  vi.useRealTimers();
});

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

it("marks the card in the frame it scrolls in, and writes nothing after it", () => {
  vi.useFakeTimers();
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <Shown value={() => true}>
        <WorkCard id={ID} work={work()} shape="needs" />
      </Shown>
    ),
    root,
  );
  flush();
  expect(findings()).toEqual([]);

  const card = document.querySelector<HTMLElement>('[data-testid="work-card"]');
  if (!card) throw new Error("no card");
  /** Every write of the mark, in order — the card's own, and any that arrives
   *  later from somewhere else. */
  const marks: string[] = [];
  const watcher = new MutationObserver((records) => {
    for (const _ of records)
      marks.push(card.hasAttribute("data-flash") ? "on" : "off");
  });
  watcher.observe(card, { attributes: true, attributeFilter: ["data-flash"] });

  for (let ask = 1; ask <= 3; ask += 1) {
    showWork(ID);
    flush();
    // The frame the layout owes, and nothing else.
    vi.advanceTimersToNextFrame();
    flush();
    marks.push(...watcher.takeRecords().map(() => "x"));
    expect(card.getAttribute("data-flash")).toBe("");
    // The first ask puts the mark on; each later one takes it off and back on
    // inside the same frame, which is how a CSS animation is restarted.
    expect(marks.length).toBe(ask === 1 ? 1 : 1 + (ask - 1) * 2);
    // A second later — the whole of the animation and more — nothing more is
    // written: the browser ends the ring, not a timer.
    vi.advanceTimersByTime(2000);
    flush();
    marks.push(...watcher.takeRecords().map(() => "x"));
    expect(card.getAttribute("data-flash")).toBe("");
    expect(marks.length).toBe(ask === 1 ? 1 : 1 + (ask - 1) * 2);
    expect(findings()).toEqual([]);
  }
  watcher.disconnect();
});

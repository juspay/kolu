// @vitest-environment happy-dom
/**
 * THE WELCOME IN THE WORKS COLUMN — what it does, not what it says.
 *
 * A new conversation left the wide side of the Conductor saying one bare
 * line. The panel now welcomes whoever has nothing in progress, offers three
 * requests, and they go into the composer's own draft where a person can
 * edit them. These tests hold the behaviour: when it is there, that a press
 * writes that button's own words and sends nothing, and that the `?` opens
 * the manual.
 */

import { type Accessor, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endWork,
  type NeedsYou,
  openWork,
  type Work,
  type WorkId,
  type WorkRow,
  workIdOf,
} from "kolu-work";
import { composerText, composerDraftRequest, setComposerText } from "./drafts";
import { helpSheet } from "./helpContent";
import { Shown } from "../ui/shown";
import WorkColumn from "./WorkColumn";

const mirror = vi.hoisted(() => ({
  works: (() => []) as Accessor<ReadonlyArray<WorkRow>>,
  needs: (() => []) as Accessor<ReadonlyArray<NeedsYou>>,
}));
// `await import` and not a static one: a mock factory is hoisted above this
// file's imports, so the folds it builds on have to be reached inside it.
vi.mock("./useWorks", async () => {
  // The board's two halves, cut from the SAME rows by the real folds — the
  // column still draws exactly what these works say it should.
  const { finished, inProgress } = await import("kolu-work");
  return {
    useWorks: () => mirror.works,
    useNeedsYou: () => mirror.needs,
    useMadeForYou: () => () => [],
    useUnreadDecisions: () => () => [],
    useWorkRecords: () => () =>
      new Map(mirror.works().map(([id, one]) => [id, () => one] as const)),
    useWorkSplit: () => ({
      live: () => inProgress(mirror.works()),
      done: () => finished(mirror.works()),
    }),
  };
});
vi.mock("./WorkCard", () => ({
  default: (props: { id: WorkId }) => (
    <div data-testid="work-card-stub" data-work={props.id} />
  ),
}));
// The sidebar reads each work's terminals; what these cases hold is the
// board beside it.
vi.mock("./WorkRail", () => ({
  default: () => <nav data-testid="works-rail-stub" />,
}));

const WORK: WorkId = "branch:local/%2Fr/welcome" as WorkId;
const opened = (): Work =>
  openWork({
    key: {
      kind: "branch",
      host: "local",
      repo: "/r",
      branch: "welcome",
      repoBy: { kind: "git" },
    },
    title: "Something in flight",
    at: "2026-11-16T01:00:00.000Z",
    request: { kind: "none" },
  });
const LIVE: ReadonlyArray<WorkRow> = [[WORK, opened()]];
const FINISHED: ReadonlyArray<WorkRow> = [
  [
    WORK,
    endWork(opened(), {
      outcome: { kind: "stopped", by: "you" },
      at: "2026-11-16T02:00:00.000Z",
    }),
  ],
];

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

function mount(works: ReadonlyArray<WorkRow>): HTMLElement {
  mirror.works = () => works;
  mirror.needs = () => [];
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <Shown value={() => true}>
        <WorkColumn />
      </Shown>
    ),
    root,
  );
  return root;
}

const examples = (el: HTMLElement): ReadonlyArray<HTMLButtonElement> => [
  ...el.querySelectorAll<HTMLButtonElement>(
    '[data-testid="work-welcome-example"]',
  ),
];

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  mirror.works = () => [];
  mirror.needs = () => [];
  setComposerText("");
  helpSheet.close();
});

describe("the works column with nothing in progress", () => {
  it("welcome is there, with three asks", () => {
    const el = mount([]);

    expect(
      el.querySelector('[data-testid="work-column-empty"]'),
    ).not.toBeNull();
    expect(examples(el)).toHaveLength(3);
  });

  it("stays for a person whose only works have finished", () => {
    // Deliberate: the panel says what the Conductor is for whenever nothing
    // is in progress, not only on the first ever visit.
    const el = mount(FINISHED);
    expect(
      el.querySelector('[data-testid="work-column-empty"]'),
    ).not.toBeNull();
  });

  it("puts an example's own words in the request the composer answers", () => {
    const el = mount([]);
    const second = examples(el)[1];
    expect(second).toBeDefined();
    const words = (second?.textContent ?? "").trim().replace(/^“|”$/g, "");

    second?.click();
    flush();

    // The works panel cannot write the box (the composer owns it); it
    // publishes this request, and the composer's own test proves it writes
    // the words and puts the caret after them.
    expect(composerDraftRequest()?.text).toBe(words);
    expect(composerText()).toBe("");
  });

  it("opens the help from the ? beside the line", () => {
    const el = mount([]);
    expect(helpSheet.open()).toBe(false);

    el.querySelector<HTMLButtonElement>(
      '[data-testid="work-welcome-help"]',
    )?.click();
    flush();

    expect(helpSheet.open()).toBe(true);
  });
});

describe("the works column with a work in progress", () => {
  it("draws the work, and not the welcome", () => {
    const el = mount(LIVE);

    expect(el.querySelector('[data-testid="work-column-empty"]')).toBeNull();
    expect(el.querySelector('[data-testid="work-card-stub"]')).not.toBeNull();
  });
});

describe("the board's columns", () => {
  /** Two open works in the same column, each in its own repository. */
  const workIn = (branch: string, title: string): WorkRow => {
    const work = openWork({
      key: {
        kind: "branch",
        host: "local",
        repo: "/r",
        branch,
        repoBy: { kind: "git" },
      },
      title,
      at: "2026-11-16T01:00:00.000Z",
      request: { kind: "none" },
    });
    return [workIdOf(work.key), work];
  };

  it("keeps the work started first on top when a younger one changes", () => {
    const older = workIn("older", "Started first");
    const younger = workIn("younger", "Started later");
    const [works, setWorks] = createSignal<ReadonlyArray<WorkRow>>([
      older,
      younger,
    ]);
    mirror.works = works;
    mirror.needs = () => [];
    root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <Shown value={() => true}>
          <WorkColumn />
        </Shown>
      ),
      root,
    );
    const order = (): ReadonlyArray<string> =>
      [...root!.querySelectorAll('[data-testid="work-card-stub"]')].map(
        (one) => one.getAttribute("data-work") ?? "",
      );
    expect(order()).toEqual([older[0], younger[0]]);
    // The younger work's record moves — a fresh row, a new title — and the
    // list must not reshuffle: the order is the membership's, oldest first.
    setWorks([older, [younger[0], { ...younger[1], title: "Changed" }]]);
    flush();
    expect(order()).toEqual([older[0], younger[0]]);
  });
});

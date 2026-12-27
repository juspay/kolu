/**
 * THE WORDS THE COLUMN SAYS, pinned without a browser.
 *
 * `kolu-work` already tests what a work IS (who it waits on, the bar, the
 * durations). What is this module's own is the reading a PERSON gets: the
 * labels the setup is drawn under, the typography of a one-line row, the
 * sentence under a title, the line beside a timeline dot, and the one number
 * on the tab — which is the only fold here that two surfaces share, so it is
 * the one that must not be re-derived anywhere else.
 */

import { Option } from "effect";
import {
  ABOUT_WORK,
  aboutMember,
  type BranchKey,
  type AnswerFrom,
  type Asked,
  type Decision,
  handBack,
  type KoluChoiceKey,
  type MergeState,
  membershipOf,
  needsYou,
  needsYouOf,
  openWork,
  ON_GREEN,
  type OnGreen,
  type Said,
  type Settled,
  SETUP_KEYS,
  type Stages,
  type Filed,
  type Visit,
  takeOver,
  WORK_MODES,
  type Work,
  type WorkEvent,
  type WorkId,
  type WorkMember,
  type WorkMode,
  workIdOf,
} from "kolu-work";
import { describe, expect, it } from "vitest";
import { checksTally, failingLine, prSection } from "./prReadings";
import { workPrOf } from "./workPr";
import { timelineShown } from "./timelineView";
import {
  answerSource,
  answerWords,
  columnOf,
  BOARD_COLUMNS,
  type MemberLive,
  restingStages,
  standingFace,
  standingLine,
  type WorkLive,
  decisionLabel,
  decisionRows,
  eventReader,
  heldWords,
  inputAllowed,
  LINE_LIMIT,
  lockCardWords,
  lockWords,
  membersByWork,
  membersIn,
  oneLine,
  otherDecisions,
  outcomeWords,
  whenOf,
  repoName,
  SETUP_ROWS,
  setupLine,
  sameStages,
  stagesOf,
  timeSpentOnYou,
  waitingCount,
  workHost,
  workSubtitle,
  worksStatusWords,
  worktreeKeptLine,
  worktreeWords,
} from "./workReadings";

const AT = "2026-01-01T10:00:00.000Z";
const WORK = "branch:local/%2Fhome%2Fsrid%2Fcode%2Fkolu/update-errors";

/** What every decision carries, whatever it is about. */
interface Over {
  readonly id?: string;
  readonly ask?: string;
  readonly question?: string;
}

const common = (over: Over, fallbackId: string) => ({
  kind: "asked" as const,
  id: over.id ?? fallbackId,
  ask: over.ask ?? "ask-1",
  at: AT,
  question: over.question ?? "Approve the plan?",
});

/** A QUESTION ABOUT THE WORK — the asker's own, with its header, its options
 *  and the file it is about. Each absence is an ARM: a question with no
 *  header is `{kind:"none"}`, never an empty string. */
const asked = (
  over: Over & {
    readonly header?: string;
    readonly options?: ReadonlyArray<string>;
    readonly multiple?: boolean;
    readonly file?: string;
  } = {},
): Extract<Asked, { topic: "work" }> => ({
  ...common(over, "d1"),
  topic: "work",
  header:
    over.header === undefined
      ? { kind: "none" }
      : { kind: "header", text: over.header },
  options: over.options ?? ["Approve", "Ask for changes"],
  descriptions: {},
  multiple: over.multiple ?? false,
  file:
    over.file === undefined
      ? { kind: "none" }
      : { kind: "file", path: over.file },
});

/** ... answered, with what was SAID: a sum with no "answered with nothing"
 *  arm, which is the whole point of this round. The Conductor's own answer
 *  carries `read`; a person's has nothing to read. */
const said = (
  value: Said,
  over: Parameters<typeof asked>[0] = {},
  from: AnswerFrom = "chat",
): Settled => ({
  ...asked(over),
  kind: "settled",
  answer:
    from === "away"
      ? {
          how: "answered",
          at: AT,
          from,
          said: value,
          read: { kind: "unread" },
        }
      : { how: "answered", at: AT, from, said: value },
});

const picked = (
  one: string,
  over: Parameters<typeof asked>[0] = {},
  from: AnswerFrom = "chat",
): Settled => said({ kind: "picked", picked: [one] }, over, from);

/** A question about the work nobody would answer. */
const declined = (over: Parameters<typeof asked>[0] = {}): Settled => ({
  ...asked(over),
  kind: "settled",
  answer: { how: "declined", at: AT, from: "card" },
});

/** THE SETUP'S OWN QUESTIONS, by key — labelled by the key's own name, with
 *  no header and no file to carry. */
const modeAsked = (
  over: Over = {},
): Extract<Asked, { topic: "setup"; key: "mode" }> => ({
  ...common(over, "m"),
  topic: "setup",
  key: "mode",
  options: [...WORK_MODES],
});

const mode = (value: WorkMode, over: Over = {}): Settled => ({
  ...modeAsked(over),
  kind: "settled",
  answer: { how: "answered", at: AT, from: "chat", value },
});

const onGreenAsked = (
  over: Over = {},
): Extract<Asked, { topic: "setup"; key: "on-green" }> => ({
  ...common(over, "g"),
  topic: "setup",
  key: "on-green",
  options: [...ON_GREEN],
});

const onGreen = (value: OnGreen, over: Over = {}): Settled => ({
  ...onGreenAsked(over),
  kind: "settled",
  answer: { how: "answered", at: AT, from: "chat", value },
});

const choiceAsked = (
  key: KoluChoiceKey,
  over: Over = {},
): Extract<Asked, { topic: "setup"; key: KoluChoiceKey }> => ({
  ...common(over, key),
  topic: "setup",
  key,
});

const choice = (
  key: KoluChoiceKey,
  value: string,
  over: Over = {},
): Settled => ({
  ...choiceAsked(key, over),
  kind: "settled",
  answer: { how: "answered", at: AT, from: "chat", value, chosen: "picked" },
});

const work = (over: Partial<Work> = {}): Work => ({
  key: {
    kind: "branch",
    host: "local",
    repo: "/home/srid/code/kolu",
    branch: "update-errors",
    repoBy: { kind: "git" },
  },
  title: "Show agent-distro update errors",
  events: [],
  decisions: [],
  startedAt: "2026-01-01T09:00:00.000Z",
  state: { kind: "open" },
  worktree: { kind: "unread" },
  ...over,
});

/** The ONE members map, as the wire hands it over: terminal to its membership
 *  of a work. */
const members = (
  role: WorkMember["role"] = "planner",
  terminal = "local/a",
): ReadonlyMap<string, WorkMember> =>
  new Map([[terminal, { work: WORK, role, joinedAt: AT }]]);

const event = (over: Partial<WorkEvent> & Pick<WorkEvent, "kind">): WorkEvent =>
  ({
    at: AT,
    by: "kolu",
    about: ABOUT_WORK,
    ...over,
  }) as WorkEvent;

/** A member joined, as the TIMELINE says it — which is where a role is read
 *  from, so a terminal that has since left is still named by its part. */
const joined = (terminal = "local/a", role: WorkMember["role"] = "planner") =>
  event({ kind: "joined", about: aboutMember(terminal), role });

const words = (one: Work, of: WorkEvent): string => eventReader(one)(of);

describe("what a card's head says", () => {
  it("names the repo by its last segment, and nothing for a plain watch", () => {
    expect(repoName("/home/srid/code/kolu")).toBe("kolu");
    expect(repoName("/home/srid/code/kolu/")).toBe("kolu");
    expect(repoName("")).toBe("");
  });

  it("says where the work IS — the repo and the branch of its key", () => {
    // Setup unanswered: no mode, no PR — the line is the identity alone.
    expect(workSubtitle(work(), Option.none())).toEqual([
      "kolu",
      "update-errors",
    ]);
    expect(
      workSubtitle(
        work({
          decisions: [mode("trivial")],
          events: [
            event({
              kind: "pr-opened",
              pr: 178,
              title: "Slim it",
              url: { kind: "unrecorded" },
              draft: "unrecorded",
              by: "kolu",
            }),
          ],
        }),
        Option.some("naiveintent"),
      ),
    ).toEqual(["kolu", "update-errors", "naiveintent", "trivial", "PR #178"]);
  });

  it("says an open draft is a draft, and stops once it is ready", () => {
    const draftOpened = event({
      kind: "pr-opened",
      pr: 7,
      title: "Page chats open in a pane",
      url: { kind: "link", href: "https://github.com/o/r/pull/7" },
      draft: "draft",
    });
    const subtitle = (events: ReadonlyArray<WorkEvent>) =>
      workSubtitle(
        work({ decisions: [mode("full")], events }),
        Option.none(),
      ).at(-1);
    expect(subtitle([draftOpened])).toBe("draft PR #7");
    expect(
      subtitle([
        draftOpened,
        event({ kind: "draft-state", pr: 7, draft: "ready" }),
      ]),
    ).toBe("PR #7");
  });

  it("says a watch is a watch, which has no repo to name", () => {
    expect(
      workSubtitle(
        work({ key: { kind: "watch", host: "local", id: "a" } }),
        Option.some("naiveintent"),
      ),
    ).toEqual(["watching", "naiveintent"]);
  });
});

/** A PR's life on the timeline: opened, checks passed on one commit, and
 *  then what GitHub said about merging it. */
const HEAD = { kind: "commit", sha: "abc1234" } as const;
const opened = event({
  kind: "pr-opened",
  pr: 9,
  title: "Slim it",
  url: { kind: "link", href: "https://github.com/o/r/pull/9" },
  draft: "ready",
  by: "agent",
});
const passed = event({
  kind: "checks-passed",
  by: "ci",
  pr: 9,
  head: HEAD,
  failing: [],
});
const failed = event({
  kind: "checks-failed",
  by: "ci",
  pr: 9,
  head: HEAD,
  failing: ["ci::nix", "ci::biome"],
});
const mergeSays = (merge: MergeState): WorkEvent =>
  event({ kind: "merge-state", by: "ci", pr: 9, head: HEAD, merge });
const handingOver = (events: ReadonlyArray<WorkEvent>): Work =>
  work({ decisions: [mode("trivial"), onGreen("hand-over")], events });

describe("the stages a card draws", () => {
  it("draws none for a plain watch, and quiet ones before the mode is known", () => {
    expect(stagesOf(work({ decisions: [mode("watch")] }), AT).kind).toBe(
      "none",
    );
    expect(stagesOf(work(), AT).kind).toBe("unset");
  });

  it("says a trivial work did not plan, approve or review: its mode has no such stages", () => {
    const read = stagesOf(work({ decisions: [mode("trivial")] }), AT);
    if (read.kind !== "staged") throw new Error(`read ${read.kind}`);
    expect(
      read.stages
        .filter((one) => one.state.kind === "skipped")
        .map((one) => one.name),
    ).toEqual(["plan", "approve", "review"]);
  });
});

describe("whether a work waits on you", () => {
  /** By the one needs-you reading. */
  const waitsOnYou = (one: Work): boolean =>
    Option.isSome(needsYouOf("w", one));

  it("does not hand a green PR over while GitHub still will not merge it", () => {
    const blocked = handingOver([
      opened,
      passed,
      mergeSays({ kind: "cannot", why: "review" }),
    ]);
    expect(waitsOnYou(blocked)).toBe(false);
    const clean = handingOver([opened, passed, mergeSays({ kind: "can" })]);
    expect(waitsOnYou(clean)).toBe(true);
  });

  it("never waits on you to merge a work that merges itself", () => {
    const merging = work({
      decisions: [mode("trivial"), onGreen("merge")],
      events: [opened, passed, mergeSays({ kind: "can" })],
    });
    expect(waitsOnYou(merging)).toBe(false);
  });

  it("counts the time it has waited on you, to the clock it is read at", () => {
    const asking = work({
      decisions: [asked()],
      events: [event({ kind: "question", by: "agent", ask: "ask-1" })],
    });
    expect(timeSpentOnYou(asking, "2026-01-01T10:05:00.000Z")).toBe(300_000);
  });
});

describe("where a work runs", () => {
  it("names the host a work's key carries, and none for a key with none", () => {
    expect(workHost(work())).toEqual(Option.some("local"));
    expect(
      workHost(
        work({
          key: {
            kind: "branch",
            host: "",
            repo: "/r",
            branch: "b",
            repoBy: { kind: "git" },
          },
        }),
      ),
    ).toEqual(Option.none());
  });
});

describe("the Pull request section", () => {
  it("says the last check reading, its red gates, and why GitHub will not merge", () => {
    const section = prSection(
      handingOver([
        opened,
        failed,
        mergeSays({ kind: "cannot", why: "behind" }),
      ]),
      Option.none(),
    );
    expect(section).toEqual(
      Option.some({
        number: 9,
        state: "open",
        draft: false,
        checks: Option.some("Checks failed"),
        failing: ["ci::nix", "ci::biome"],
        merge: Option.some({
          words: "GitHub cannot merge it yet · the branch is behind its base",
          reason: "behind",
        }),
      }),
    );
  });

  it("names the first red gates in one line and counts the rest", () => {
    expect(
      failingLine([
        "ci::nix",
        "ci::unit",
        "ci::e2e",
        "ci::biome",
        "ci::docs",
        "ci::home",
        "ci::mcp",
      ]),
    ).toBe("7 failing: ci::nix, ci::unit, +5");
    expect(failingLine(["ci::nix"])).toBe("1 failing: ci::nix");
  });

  it("leaves a live tally to the Work section, and says when GitHub has not answered", () => {
    const section = Option.getOrThrow(
      prSection(
        handingOver([opened, passed]),
        Option.some({ pass: 3, pending: 1, fail: 0, total: 4 }),
      ),
    );
    // The recorded "Checks passed" is not said over a live reading.
    expect(section.checks).toEqual(Option.none());
    expect(Option.map(section.merge, (merge) => merge.reason)).toEqual(
      Option.some("unknown"),
    );
  });

  it("forgets GitHub's answer once checks name another commit", () => {
    const pushed = event({
      kind: "checks-running",
      by: "ci",
      pr: 9,
      head: { kind: "commit", sha: "def5678" },
      failing: [],
    });
    const section = Option.getOrThrow(
      prSection(
        handingOver([opened, passed, mergeSays({ kind: "can" }), pushed]),
        Option.none(),
      ),
    );
    expect(Option.map(section.merge, (merge) => merge.reason)).toEqual(
      Option.some("unknown"),
    );
    expect(
      Option.isSome(
        needsYouOf(
          "w",
          handingOver([opened, passed, mergeSays({ kind: "can" }), pushed]),
        ),
      ),
    ).toBe(false);
  });

  it("drops the merge answer once the PR is merged", () => {
    const done = handingOver([
      opened,
      passed,
      mergeSays({ kind: "can" }),
      event({ kind: "merged", by: "agent", pr: 9 }),
    ]);
    const section = Option.getOrThrow(prSection(done, Option.none()));
    expect(section.state).toBe("merged");
    expect(section.merge).toEqual(Option.none());
  });

  it("says the open PR is a draft, and that GitHub's answer does not make it mergeable", () => {
    const draft = event({
      kind: "pr-opened",
      pr: 9,
      title: "Slim it",
      url: { kind: "link", href: "https://github.com/o/r/pull/9" },
      draft: "draft",
    });
    const section = Option.getOrThrow(
      prSection(
        handingOver([draft, passed, mergeSays({ kind: "can" })]),
        Option.none(),
      ),
    );
    expect(section.draft).toBe(true);
    expect(Option.map(section.merge, (merge) => merge.reason)).toEqual(
      Option.some("draft"),
    );
    // A PR whose word kolu never kept claims nothing.
    const unrecorded = event({
      kind: "pr-opened",
      pr: 9,
      title: "Slim it",
      url: { kind: "unrecorded" },
      draft: "unrecorded",
    });
    expect(
      Option.getOrThrow(prSection(handingOver([unrecorded]), Option.none()))
        .draft,
    ).toBe(false);
  });

  it("is absent for a work with no PR", () => {
    expect(prSection(work(), Option.none())).toEqual(Option.none());
  });
});

describe("what an open card shows of the setup and the decisions", () => {
  it("says the setup in one line, each part carrying what was recorded", () => {
    const one = work({
      decisions: [
        mode("full"),
        choice("planner.harness", "omp"),
        choice("planner.model", "fable-5.2"),
        onGreen("hand-over"),
        picked("Approve", { id: "w1", ask: "a1" }),
      ],
    });
    const line = setupLine(one);
    expect(line.map((part) => part.text)).toEqual([
      "full",
      "planner omp/fable-5.2",
      "on green: hand over",
    ]);
    expect(line.find((part) => part.key === "on-green")?.answer).toBe(
      "hand-over",
    );
    // ... and a question about the work is not part of it.
    expect(otherDecisions(one).map((row) => row.answer)).toEqual(["Approve"]);
  });
});

describe("which events an open card shows", () => {
  const minute = (n: number): string =>
    new Date(Date.parse(AT) + n * 60_000).toISOString();
  const said = (terminal: string, n: number): WorkEvent =>
    event({
      kind: "told",
      by: "agent",
      about: aboutMember(terminal),
      at: minute(n),
    });
  const stopped = (terminal: string, n: number): WorkEvent =>
    event({
      kind: "stopped",
      by: "agent",
      about: aboutMember(terminal),
      why: { kind: "none" },
      at: minute(n),
    });
  // Planned, built, handed to the planner for a review, and built again.
  const timeline = [
    event({ kind: "requested", by: "you" }),
    joined("local/p", "planner"),
    stopped("local/p", 10),
    { ...joined("local/i", "implementor"), at: minute(10) },
    { ...opened, at: minute(20) },
    said("local/p", 25),
    stopped("local/p", 30),
  ];
  const one = work({ decisions: [mode("full")], events: timeline });
  const rowsOfEvents = (indices: ReadonlyArray<number>) =>
    indices.map((index) => ({ kind: "event", index }));

  it("shows the stage the work is in, until a stage is pressed", () => {
    const read = stagesOf(one, minute(40));
    // Every Build visit's events, both of them.
    expect(timelineShown(one, read, undefined, false)).toMatchObject({
      view: { kind: "stage", stage: "build" },
      rows: rowsOfEvents([2, 3, 4, 6]),
    });
    const plan = { kind: "stage", stage: "plan" } as const;
    expect(timelineShown(one, read, plan, false)).toMatchObject({
      view: { kind: "stage", stage: "plan" },
      rows: rowsOfEvents([0, 1]),
    });
    // ... and the whole of it folds back to the stage it came from.
    expect(timelineShown(one, read, plan, true).folded).toEqual(plan);
    expect(timelineShown(one, read, plan, true).rows).toHaveLength(7);
  });

  it("shows one visit's events when a visit is pressed on the trail", () => {
    const read = stagesOf(one, minute(40));
    if (read.kind !== "staged") throw new Error(read.kind);
    expect(read.trail.map((visit) => visit.stage)).toEqual([
      "plan",
      "build",
      "review",
      "build",
    ]);
    expect(
      timelineShown(one, read, { kind: "visit", visit: 2 }, false),
    ).toMatchObject({
      view: { kind: "visit", visit: 2, stage: "review", nth: 1, of: 1 },
      rows: rowsOfEvents([5]),
    });
    // The second Build: only what happened in it, not the first one's.
    expect(
      timelineShown(one, read, { kind: "visit", visit: 3 }, false),
    ).toMatchObject({
      view: { kind: "visit", visit: 3, stage: "build", nth: 2, of: 2 },
      rows: rowsOfEvents([6]),
    });
  });

  it("says two readings of unmoved stages are the same, and a moved one is not", () => {
    // The card re-folds on every tick of the clock and on every move of the
    // record, and mints every cell, filing and visit afresh — so the gate on
    // it has to read them rather than compare references.
    const read = stagesOf(one, minute(40));
    expect(sameStages(read, stagesOf(one, minute(40)))).toBe(true);
    // A later clock moves the open stage's time, which is a real change.
    expect(sameStages(read, stagesOf(one, minute(41)))).toBe(false);
    // ... and so is an event that puts the work somewhere else.
    const moved = work({
      decisions: [mode("full")],
      events: [...timeline, said("local/i", 35)],
    });
    expect(sameStages(read, stagesOf(moved, minute(40)))).toBe(false);
  });

  it("shows a doubt's events when its mark is pressed, under the doubt's name", () => {
    // The same work saved before kolu kept hand-offs: no `told`, and the
    // upgrade's marker at its last event.
    const saved = work({
      decisions: [mode("full")],
      events: [
        ...timeline.filter((one) => one.kind !== "told"),
        event({ kind: "hand-offs-kept", at: minute(30) }),
      ],
    });
    const read = stagesOf(saved, minute(40));
    if (read.kind !== "staged") throw new Error(read.kind);
    expect(read.trail.map((visit) => visit.stage)).toEqual([
      "plan",
      "build-or-review",
    ]);
    const doubt = { kind: "stage", stage: "build-or-review" } as const;
    expect(timelineShown(saved, read, doubt, false)).toMatchObject({
      view: doubt,
      rows: rowsOfEvents([2, 3, 4, 5, 6]),
    });
  });

  it("shows a watch's latest few, a watch having no stages", () => {
    const watch = work({
      decisions: [mode("watch")],
      events: Array.from({ length: 9 }, () => joined()),
    });
    const shown = timelineShown(watch, stagesOf(watch, AT), undefined, false);
    expect(shown.view).toEqual({ kind: "latest" });
    expect(shown.rows).toEqual(rowsOfEvents([4, 5, 6, 7, 8]));
  });

  it("draws one row where the forge merged a PR and the work ended merged", () => {
    const outcome = { kind: "merged", pr: 9 } as const;
    const done = work({
      state: { kind: "ended", at: AT, outcome, kept: [] },
      decisions: [mode("watch")],
      events: [
        opened,
        event({ kind: "merged", by: "kolu", pr: 9 }),
        event({ kind: "ended", outcome }),
      ],
    });
    const shown = timelineShown(done, stagesOf(done, AT), undefined, true);
    expect(shown.rows).toEqual(rowsOfEvents([0, 1]));
    expect(shown.total).toBe(2);
  });

  describe("a folder the work wrote into", () => {
    const wrote = (path: string, terminal = "local/p") =>
      event({ kind: "file", by: "agent", about: aboutMember(terminal), path });
    const whole = (events: ReadonlyArray<WorkEvent>) => {
      const it = work({ decisions: [mode("watch")], events: [...events] });
      return timelineShown(it, stagesOf(it, AT), undefined, true);
    };

    it("is one row for a run of files in it, deeper folders counted in", () => {
      const shown = whole([
        joined("local/p"),
        wrote(".waterfall/plan.md"),
        wrote(".waterfall/mockup/a.html"),
        wrote(".waterfall/mockup/b.html"),
        wrote(".waterfall/mockup/fonts/x.woff2"),
      ]);
      expect(shown.rows).toEqual([
        { kind: "event", index: 0 },
        { kind: "event", index: 1 },
        { kind: "folder", folder: ".waterfall/mockup/", indices: [2, 3, 4] },
      ]);
      // THE TOTAL COUNTS ROWS AS DRAWN, not the events under them.
      expect(shown.total).toBe(3);
    });

    it("splits where another event, or another terminal, comes between", () => {
      const shown = whole([
        wrote(".waterfall/mockup/a.html"),
        wrote(".waterfall/mockup/b.html"),
        joined("local/i", "implementor"),
        wrote(".waterfall/mockup/c.html"),
        wrote(".waterfall/mockup/d.html"),
        wrote(".waterfall/mockup/e.html", "local/i"),
      ]);
      expect(shown.rows).toEqual([
        { kind: "folder", folder: ".waterfall/mockup/", indices: [0, 1] },
        { kind: "event", index: 2 },
        { kind: "folder", folder: ".waterfall/mockup/", indices: [3, 4] },
        { kind: "event", index: 5 },
      ]);
    });

    it("leaves a lone file in a folder, and top-level files, as plain rows", () => {
      const shown = whole([
        wrote(".waterfall/plan.md"),
        wrote(".waterfall/notes.md"),
        wrote(".waterfall/mockup/a.html"),
        wrote(".waterfall/review.md"),
      ]);
      expect(shown.rows).toEqual(rowsOfEvents([0, 1, 2, 3]));
      expect(shown.total).toBe(4);
    });
  });
});

/** A STAGE READING, hand-built for a status case: the reading uses where the
 *  work is (`where`) and the visits it made (`trail`), and nothing else. */
const staged = (place: Filed, trail: ReadonlyArray<Visit> = []): Stages => ({
  kind: "staged",
  stages: [],
  events: [],
  where: { kind: "in", place },
  trail,
});

/** One visit to a place — the trail's shape, for counting rounds. */
const visit = (stage: Filed): Visit => ({
  stage,
  from: AT,
  until: Option.none(),
  time: { agent: 0, you: 0, ci: 0 },
  events: { from: 0, until: 0 },
});

/** What a browser reads of one member terminal. */
const member = (over: Partial<MemberLive> = {}): MemberLive => ({
  level: "working",
  doing: null,
  tasks: null,
  ...over,
});

const live = (
  stages: Stages,
  members: ReadonlyArray<MemberLive> = [member()],
): WorkLive => ({ stages: () => stages, members });

/** A full waterfall that has not gone anywhere yet: its agents have it, in
 *  Plan. */
const planning = (events: ReadonlyArray<WorkEvent> = []): Work =>
  work({ decisions: [mode("full")], events });

describe("where it stands", () => {
  it("says what is wanted, in violet, while a question waits on you", () => {
    const asking = work({
      decisions: [asked()],
      events: [event({ kind: "question", by: "agent", ask: "ask-1" })],
    });
    const line = standingLine(asking, Option.none(), live(staged("plan")));
    expect(line.who).toBe("you");
    // WHAT IS WANTED, not "Needs you": the heading says that where there is
    // one, and a face without one names it (`leadUnderHeading`).
    expect(line.lead).toBe("Approve the plan?");
    expect(line.what).toEqual(Option.none());
    expect(line.ink).toBe("text-alert");
    expect(line.clock).toBe("asked");
  });

  it("says Merge PR #n, green, for a green PR handed over", () => {
    const merging = handingOver([opened, passed, mergeSays({ kind: "can" })]);
    const line = standingLine(merging, Option.none(), live(staged("merge")));
    expect(line.who).toBe("you");
    expect(line.lead).toBe("Merge PR #9");
    expect(line.what).toEqual(Option.some("green"));
    expect(line.ink).toBe("text-alert");
    expect(line.clock).toBe("green");
  });

  it("says Checks running, with the live tally, in amber", () => {
    const ci = work({
      decisions: [mode("full")],
      events: [
        opened,
        event({
          kind: "checks-running",
          by: "ci",
          pr: 9,
          head: { kind: "unreported" },
          failing: [],
        }),
      ],
    });
    const line = standingLine(
      ci,
      Option.some({ pass: 14, pending: 9, fail: 0, total: 23 }),
      live(staged("checks")),
    );
    expect(line.who).toBe("ci");
    expect(line.lead).toBe("Checks running");
    // 14 landed of 23 — the one number the record cannot hold, because it is
    // only true for the instant it was read.
    expect(line.what).toEqual(Option.some("14/23"));
    expect(line.ink).toBe("text-attention");
  });

  it("says Watching, with what the watched terminal says it is doing", () => {
    const watching = work({
      key: { kind: "watch", host: "local", id: "a" },
    });
    const line = standingLine(
      watching,
      Option.none(),
      live(staged("plan"), [member({ level: "shell", doing: "at the shell" })]),
    );
    expect(line.who).toBe("agent");
    expect(line.lead).toBe("Watching");
    expect(line.what).toEqual(Option.some("at the shell"));
    expect(line.ink).toBe("text-fg-2");
  });

  it("says Nobody working the moment no member is at work, and counts from the last stop in the work's own history", () => {
    const lastStop = "2026-01-01T09:50:00.000Z";
    // A stop on the work's timeline, then a later event: the standing's own
    // clock is the later event, so only the history can give the stop.
    const idle = planning([
      event({
        kind: "stopped",
        by: "agent",
        about: aboutMember("local/a"),
        why: { kind: "none" },
        at: lastStop,
      }),
      event({ kind: "requested", by: "you", at: "2026-01-01T10:00:00.000Z" }),
    ]);
    const line = standingLine(
      idle,
      Option.none(),
      live(staged("build"), [
        member({ level: "asking" }),
        member({ level: "stopped" }),
      ]),
    );
    expect(line.lead).toBe("Nobody working");
    expect(line.what).toEqual(Option.some("in Build"));
    expect(line.ink).toBe("text-fg-3");
    expect(line.quiet).toBe(true);
    // The clock is the stop, not the moment the standing began and not a
    // clock a browser keeps: a restart or a terminal going to sleep cannot
    // move it.
    expect(line.since).toBe(lastStop);
    expect(line.since).not.toBe(idle.startedAt);
    // It clears the moment a member works again.
    const back = standingLine(
      planning(),
      Option.none(),
      live(staged("build"), [
        member({ level: "stopped" }),
        member({ level: "working" }),
      ]),
    );
    expect(back.lead).toBe("Building");
    expect(back.quiet).toBe(false);
  });

  it("keeps the stage's words while a terminal's state is unknown", () => {
    // A terminal still being found, or on a machine not connected: kolu does
    // not know nobody is working, so it does not say so.
    const line = standingLine(
      planning(),
      Option.none(),
      live(staged("build"), [
        member({ level: "stopped" }),
        member({ level: null }),
      ]),
    );
    expect(line.lead).toBe("Building");
    expect(line.quiet).toBe(false);
  });

  describe("the clock's last working-to-not-working move", () => {
    const at = (minute: number): string =>
      new Date(
        Date.parse("2026-01-01T09:00:00.000Z") + minute * 60_000,
      ).toISOString();
    const on = (
      kind: "stopped" | "asking" | "asleep" | "exited" | "cut-off" | "left",
      terminal: string,
      minute: number,
    ): WorkEvent =>
      event({
        kind,
        about: aboutMember(terminal),
        at: at(minute),
        why: { kind: "none" },
      } as never) as WorkEvent;
    const back = (
      kind: "ready" | "resumed" | "told" | "joined",
      terminal: string,
      minute: number,
    ): WorkEvent =>
      event({
        kind,
        about: aboutMember(terminal),
        at: at(minute),
      } as never) as WorkEvent;
    const idle = (events: ReadonlyArray<WorkEvent>): string => {
      const line = standingLine(
        planning(events),
        Option.none(),
        live(staged("build"), [member({ level: "stopped" })]),
      );
      expect(line.lead).toBe("Nobody working");
      return line.since;
    };

    it("counts a stop, and a sleep after it does not move the clock", () => {
      expect(
        idle([on("stopped", "local/a", 10), on("asleep", "local/a", 50)]),
      ).toBe(at(10));
    });

    it("counts a stop, and a cut-off after it does not move the clock", () => {
      expect(
        idle([
          on("stopped", "local/a", 10),
          on("cut-off", "local/a", 50),
          back("ready", "local/a", 60),
        ]),
      ).toBe(at(10));
    });

    it("counts a cut-off that lands while the terminal is working", () => {
      expect(
        idle([back("ready", "local/a", 5), on("cut-off", "local/a", 50)]),
      ).toBe(at(50));
      // ... and a return in the middle of that turn clears it, so the next
      // loss is its own moment.
      expect(
        idle([
          back("ready", "local/a", 5),
          on("cut-off", "local/a", 20),
          back("resumed", "local/a", 30),
          on("asleep", "local/a", 50),
        ]),
      ).toBe(at(50));
    });

    it("keeps the stop when a stopped terminal is cut off, comes back idle and sleeps", () => {
      expect(
        idle([
          on("stopped", "local/a", 10),
          on("cut-off", "local/a", 20),
          back("resumed", "local/a", 30),
          on("asleep", "local/a", 50),
        ]),
      ).toBe(at(10));
    });

    it("counts an agent that stops to ask", () => {
      expect(
        idle([back("ready", "local/a", 5), on("asking", "local/a", 50)]),
      ).toBe(at(50));
    });
  });

  it("says Nobody working for a work with no members at all", () => {
    const line = standingLine(
      planning(),
      Option.none(),
      live(staged("plan"), []),
    );
    expect(line.lead).toBe("Nobody working");
    expect(line.since).toBe(planning().startedAt);
  });

  it("says Fixing checks, with how many failed, in red", () => {
    const red = handingOver([opened, failed]);
    const tally = Option.some({ pass: 3, pending: 0, fail: 2, total: 5 });
    const line = standingLine(red, tally, live(staged("build")));
    expect(line.lead).toBe("Fixing checks");
    expect(line.what).toEqual(Option.some("2 failing"));
    expect(line.ink).toBe("text-danger");
    // With no live tally it is the record's last check that counts them.
    const recorded = standingLine(red, Option.none(), live(staged("build")));
    expect(recorded.what).toEqual(Option.some("2 failing"));
  });

  it("says Resolving conflicts, in the stage's colour", () => {
    const conflicted = handingOver([
      opened,
      passed,
      mergeSays({ kind: "cannot", why: "conflicts" }),
    ]);
    const line = standingLine(conflicted, Option.none(), live(staged("build")));
    expect(line.lead).toBe("Resolving conflicts");
    expect(line.what).toEqual(Option.none());
    expect(line.ink).toBe("text-stage-build");
  });

  it("says Planning, in Plan's colour", () => {
    const line = standingLine(planning(), Option.none(), live(staged("plan")));
    expect(line.lead).toBe("Planning");
    expect(line.ink).toBe("text-stage-plan");
  });

  it("says Starting the build in Approve", () => {
    const line = standingLine(
      planning(),
      Option.none(),
      live(staged("approve")),
    );
    expect(line.lead).toBe("Starting the build");
    expect(line.ink).toBe("text-stage-approve");
  });

  it("says Building with the working agent's task progress, in Build's colour", () => {
    const line = standingLine(
      planning(),
      Option.none(),
      live(staged("build"), [
        member({ level: "working", tasks: { done: 7, total: 12 } }),
      ]),
    );
    expect(line.lead).toBe("Building");
    expect(line.what).toEqual(Option.some("7/12"));
    expect(Option.getOrNull(line.tasks)).toEqual({ done: 7, total: 12 });
    expect(line.ink).toBe("text-stage-build");
  });

  it("says Fixing review with the round after a review, and counts a doubt from below", () => {
    const twice = standingLine(
      planning(),
      Option.none(),
      live(
        staged("build", [
          visit("review"),
          visit("build"),
          visit("review"),
          visit("build"),
        ]),
      ),
    );
    expect(twice.lead).toBe("Fixing review");
    expect(twice.what).toEqual(Option.some("round 2"));
    const doubted = standingLine(
      planning(),
      Option.none(),
      live(
        staged("build", [
          visit("review"),
          visit("build"),
          visit("build-or-review"),
        ]),
      ),
    );
    expect(doubted.what).toEqual(Option.some("round 1+"));
  });

  it("says In review with the round, in Review's colour", () => {
    const line = standingLine(
      planning(),
      Option.none(),
      live(staged("review", [visit("review")])),
    );
    expect(line.lead).toBe("In review");
    expect(line.what).toEqual(Option.some("round 1"));
    expect(line.ink).toBe("text-stage-review");
  });

  it("says Setting up before a mode is answered, and in the setup's place", () => {
    const unset = work();
    expect(
      standingLine(unset, Option.none(), live({ kind: "unset" })).lead,
    ).toBe("Setting up");
    const line = standingLine(planning(), Option.none(), live(staged("setup")));
    expect(line.lead).toBe("Setting up");
    expect(line.ink).toBe("text-fg-2");
  });

  it("names each doubt in words, in the text ink", () => {
    const planOrApprove = standingLine(
      planning(),
      Option.none(),
      live(staged("plan-or-approve")),
    );
    expect(planOrApprove.lead).toBe("Planning or starting the build");
    expect(planOrApprove.ink).toBe("text-fg-2");
    const buildOrReview = standingLine(
      planning(),
      Option.none(),
      live(staged("build-or-review")),
    );
    expect(buildOrReview.lead).toBe("Building or in review");
    expect(buildOrReview.ink).toBe("text-fg-2");
  });

  it("names the outcome once it is over — and there is no 'abandoned'", () => {
    const outcome = { kind: "merged", pr: 7 } as const;
    const over = work({
      state: { kind: "ended", at: AT, outcome, kept: [] },
      events: [event({ kind: "ended", outcome })],
    });
    // Said once: "Merged #7", never "Merged · Merged #7".
    expect(
      standingLine(over, Option.none(), live(staged("merge"))),
    ).toMatchObject({
      who: "done",
      lead: "Merged #7",
      what: Option.none(),
      clock: "ended",
    });
  });

  it("says WHO stopped a work that somebody stopped", () => {
    expect(outcomeWords({ kind: "stopped", by: "you" })).toBe("Stopped by you");
    expect(outcomeWords({ kind: "stopped", by: "conductor" })).toBe(
      "Stopped by the Conductor",
    );
    expect(outcomeWords({ kind: "closed", pr: 12 })).toBe("Closed #12");
  });

  it("says the stage's words on a face that holds no members, never Nobody working", () => {
    const line = standingFace(planning(), Option.none());
    expect(line.lead).toBe("Planning");
    expect(line.quiet).toBe(false);
  });

  it("reads the stages at rest: the last event, not the ticking clock", () => {
    const moved = planning([
      event({
        kind: "pr-opened",
        pr: 9,
        title: "Slim it",
        url: { kind: "unrecorded" },
        draft: "ready",
        by: "agent",
      }),
    ]);
    const early = restingStages(moved);
    const late = stagesOf(moved, "2026-06-01T00:00:00.000Z");
    expect(early.kind).toBe("staged");
    if (early.kind !== "staged" || late.kind !== "staged")
      throw new Error("a full work has stages");
    expect(early.where).toEqual(late.where);
    expect(early.trail.map((one) => one.stage)).toEqual(
      late.trail.map((one) => one.stage),
    );
  });
});

describe("which column a work is in", () => {
  it("is a total function of where the work is", () => {
    expect(columnOf({ kind: "unset" })).toBe("plan");
    expect(columnOf({ kind: "none" })).toBeUndefined();
    const cases: ReadonlyArray<readonly [Filed, string]> = [
      ["plan", "plan"],
      ["approve", "plan"],
      ["plan-or-approve", "plan"],
      ["build", "build"],
      ["build-or-review", "build"],
      ["setup", "build"],
      ["review", "review"],
      ["checks", "checks"],
      ["merge", "checks"],
    ];
    for (const [place, column] of cases)
      expect(columnOf(staged(place))).toBe(column);
  });

  it("names four columns, in the order a work meets them", () => {
    expect(BOARD_COLUMNS.map((one) => one.name)).toEqual([
      "Plan",
      "Build",
      "Review",
      "Checks & merge",
    ]);
  });
});

describe("the members of one work", () => {
  it("reads them out of the ONE map, in the order a waterfall runs them", () => {
    const map = new Map<string, WorkMember>([
      ["local/b", { work: WORK, role: "implementor", joinedAt: AT }],
      ["local/a", { work: WORK, role: "planner", joinedAt: AT }],
      [
        "local/c",
        {
          work: "branch:local/x/y",
          role: "other",
          joinedAt: AT,
        },
      ],
    ]);
    expect(membersIn(map, WORK).map((one) => one.terminal)).toEqual([
      "local/a",
      "local/b",
    ]);
  });

  it("yields exactly one row per terminal, over every work", () => {
    // THE INVARIANT EVERY PANE RESTS ON: the rows are read out of the ONE
    // members map, keyed by terminal, so a terminal names exactly one row and
    // appears under exactly one work. `conductor/WorkLive.tsx` draws a pane
    // per row and keys it by that ref; a ref that came back twice would
    // attach one terminal's stream twice and leave every readout matching two
    // elements. Pinned here, where the rows are made.
    const map = new Map<string, WorkMember>([
      ["local/a", { work: WORK, role: "planner", joinedAt: AT }],
      ["local/b", { work: WORK, role: "implementor", joinedAt: AT }],
      ["local/c", { work: WORK, role: "implementor", joinedAt: AT }],
      ["other/a", { work: "branch:local/x/y", role: "other", joinedAt: AT }],
    ]);
    const by = membersByWork(map);
    const rows = [...by.values()].flat();
    expect(rows).toHaveLength(map.size);
    expect(rows.map((one) => one.terminal).sort()).toEqual([
      "local/a",
      "local/b",
      "local/c",
      "other/a",
    ]);
    // And within one work, each terminal once.
    expect(membersIn(map, WORK).map((one) => one.terminal)).toEqual([
      "local/a",
      "local/b",
      "local/c",
    ]);
  });

  it("answers the empty list for a work nothing is a member of", () => {
    expect(membersIn(new Map(), WORK)).toEqual([]);
  });
});

describe("the timeline's words", () => {
  const plan = work({
    decisions: [picked("Approve", { header: "Plan approval" }, "card")],
    events: [joined()],
  });

  it("says a draft opening, being marked ready, and being turned back", () => {
    expect(
      words(
        plan,
        event({
          kind: "pr-opened",
          pr: 7,
          title: "Title",
          url: { kind: "unrecorded" },
          draft: "draft",
        }),
      ),
    ).toBe("Opened draft #7 Title");
    expect(
      words(plan, event({ kind: "draft-state", pr: 7, draft: "ready" })),
    ).toBe("#7 is ready for review");
    expect(
      words(plan, event({ kind: "draft-state", pr: 7, draft: "draft" })),
    ).toBe("#7 is a draft");
  });

  it("names the decision rather than copying the question's words", () => {
    // THE DEFECT THIS GUARDS: the timeline used to quote the question, so a
    // sentence a person already read on the card was read to them twice.
    expect(words(plan, event({ kind: "question", ask: "ask-1" }))).toBe(
      "Asked: Plan approval",
    );
    expect(words(plan, event({ kind: "answered", ask: "ask-1" }))).toBe(
      "You: Approve",
    );
  });

  it("says a form answered in parts is answered in parts", () => {
    // BUG 2, on the timeline: what was filled in is recorded and the rest of
    // the ask is still in front of the person, so the line must not read as
    // an answer to the whole of it.
    const line = words(plan, event({ kind: "answered-part", ask: "ask-1" }));
    expect(line).toContain("part");
    expect(line).toContain("still open");
  });

  it("never draws an ask id, not even for a question nobody can find", () => {
    const orphan = { kind: "question", ask: "ask:29b0c4f1:1" } as const;
    for (const kind of ["question", "answered", "question-dropped"] as const)
      expect(words(plan, event({ ...orphan, kind }))).not.toContain("ask:");
    expect(words(plan, event(orphan))).toBe("Asked: something");
  });

  it("says which commit a check event is about once there are two", () => {
    const HEAD = "4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3";
    const PUSHED = "9b7e3d1aa5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5";
    const check = (
      kind: "checks-running" | "checks-passed" | "checks-failed",
      sha: string,
      failing: string[] = [],
    ) =>
      event({ kind, by: "ci", pr: 7, head: { kind: "commit", sha }, failing });
    // One commit: the oid is on the record, and saying it would be the
    // card's loudest word for its least interesting fact.
    const one = work({
      events: [check("checks-running", HEAD), check("checks-passed", HEAD)],
    });
    expect(words(one, one.events[0] as WorkEvent)).toBe("CI running");
    // A push: now the two runs have to be told apart.
    const pushed = work({
      events: [
        ...one.events,
        check("checks-running", PUSHED),
        check("checks-failed", PUSHED, ["ci::biome", "ci::unit"]),
      ],
    });
    expect(words(pushed, pushed.events[0] as WorkEvent)).toBe(
      "CI running · 4f21a9c",
    );
    expect(words(pushed, pushed.events[1] as WorkEvent)).toBe(
      "Checks passed · 4f21a9c",
    );
    expect(words(pushed, pushed.events[3] as WorkEvent)).toBe(
      "Checks failed · ci::biome, ci::unit · 9b7e3d1",
    );
  });

  it("draws a check event whose reading named no commit", () => {
    const old = work({
      events: [
        event({
          kind: "checks-failed",
          by: "ci",
          pr: 7,
          head: { kind: "unreported" },
          failing: ["build"],
        }),
      ],
    });
    expect(words(old, old.events[0] as WorkEvent)).toBe(
      "Checks failed · build",
    );
  });

  it("names a member by the part it played, even after it left", () => {
    expect(
      words(
        plan,
        event({
          kind: "stopped",
          about: aboutMember("local/a"),
          why: { kind: "none" },
        }),
      ),
    ).toBe("Planner stopped");
    expect(
      words(
        plan,
        event({ kind: "left", about: aboutMember("local/a"), why: "gone" }),
      ),
    ).toBe("Planner left · its terminal is gone");
    expect(
      words(plan, event({ kind: "file", path: ".waterfall/plan.md" })),
    ).toBe("Wrote .waterfall/plan.md");
  });

  it("says why an agent exited when its terminal gave a reason", () => {
    expect(
      words(
        plan,
        event({
          kind: "exited",
          about: aboutMember("local/a"),
          why: { kind: "reason", text: "killed" },
        }),
      ),
    ).toBe("Planner exited · killed");
    expect(
      words(
        plan,
        event({
          kind: "exited",
          about: aboutMember("local/a"),
          why: { kind: "none" },
        }),
      ),
    ).toBe("Planner exited");
  });

  it("says a member was cut off, and that it is back", () => {
    const said = (kind: "cut-off" | "resumed", why: string | null) =>
      words(
        plan,
        event({
          kind,
          about: aboutMember("local/a"),
          why: why === null ? { kind: "none" } : { kind: "reason", text: why },
        }),
      );
    expect(said("cut-off", null)).toBe("Planner was cut off");
    expect(said("resumed", null)).toBe("Planner is back");
    expect(said("resumed", "cut off mid-turn")).toBe(
      "Planner is back · cut off mid-turn",
    );
  });

  it("says the end and the way back in the words there are only four of", () => {
    expect(
      words(
        plan,
        event({ kind: "ended", outcome: { kind: "stopped", by: "you" } }),
      ),
    ).toBe("Stopped by you");
    expect(words(plan, event({ kind: "reopened" }))).toBe("Opened again");
  });

  it("says how an answer ended when nobody gave one", () => {
    expect(answerWords(asked())).toBe("waiting");
    expect(answerWords(declined())).toBe("declined");
  });

  it("says what was SAID — the picks, then the words typed", () => {
    expect(answerWords(picked("Approve"))).toBe("Approve");
    expect(answerWords(said({ kind: "typed", text: "keep the guides" }))).toBe(
      "keep the guides",
    );
    expect(
      answerWords(
        said({
          kind: "picked-and-typed",
          picked: ["Approve"],
          text: "but rename it",
        }),
      ),
    ).toBe("Approve · but rename it");
  });
});

describe("the lock, as a person meets it", () => {
  /** A work the Conductor DRIVES — mode answered, one planner in the members
   *  map. The driver is read off the record by `kolu-work`; what is tested
   *  here is the browser's two answers to it: may this person type, and what
   *  does the banner say. */
  const driven = work({ decisions: [mode("full")], events: [joined()] });
  const membershipAt = (one: Work) => {
    const at = membershipOf(new Map([[WORK, one]]), members()).get("local/a");
    if (at === undefined) throw new Error("the planner must be a member");
    return at;
  };

  it("blocks a person's input only while the Conductor is driving", () => {
    // The three cases every input site passes through this one rule: driven,
    // taken over, and a terminal the index does not name at all.
    expect(inputAllowed(Option.some(membershipAt(driven)))).toBe(false);
    const mine = takeOver(driven, "local/a", AT);
    expect(inputAllowed(Option.some(membershipAt(mine)))).toBe(true);
    expect(inputAllowed(Option.none())).toBe(true);
  });

  it("says who is driving, which part and which work", () => {
    const at = membershipAt(driven);
    expect(lockWords(at, "conductor")).toBe(
      "Driven by the Conductor · Planner · Show agent-distro update errors",
    );
    // Taken over: the SAME index, read after the act — so the banner, the
    // dock's mark and the keystroke gate cannot disagree.
    const mine = takeOver(driven, "local/a", AT);
    expect(membershipAt(mine).driver).toBe("you");
    expect(lockWords(membershipAt(mine), "you")).toBe(
      "Taken over · Planner · Show agent-distro update errors",
    );
    expect(membershipAt(handBack(mine, "local/a", AT)).driver).toBe(
      "conductor",
    );
  });

  it("names the Conductor and the part on the card typing raises", () => {
    // ONE LINE, and no work title in it: the card is centred over the very
    // terminal it is about, so the words say who holds the keyboard and what
    // this terminal is for, and nothing a reader can already see.
    expect(lockCardWords(membershipAt(driven))).toBe(
      "The Conductor is driving this terminal · Planner",
    );
  });

  it("drives NOBODY in a work that drives nothing — a watch", () => {
    const watched = work({ decisions: [mode("watch")], events: [joined()] });
    // An arm of its own, not an absence: the terminal is a member, and
    // nothing types into it but the person in front of it.
    expect(membershipAt(watched).driver).toBe("nobody");
    expect(inputAllowed(Option.some(membershipAt(watched)))).toBe(true);
  });

  it("tells the timeline what the person did, by the part they took", () => {
    expect(
      words(
        driven,
        event({ kind: "taken-over", by: "you", about: aboutMember("local/a") }),
      ),
    ).toBe("You took over the planner");
    expect(
      words(
        driven,
        event({
          kind: "handed-back",
          by: "you",
          about: aboutMember("local/a"),
        }),
      ),
    ).toBe("You handed the planner back");
    // The bound's own event: a count, in words, where the stretch happened.
    expect(words(driven, event({ kind: "folded", count: 42 }))).toBe(
      "42 earlier agent state changes",
    );
  });
});

describe("the card's own vocabulary and typography", () => {
  it("labels a setup decision by its key's own name, one label per role", () => {
    expect(decisionLabel(modeAsked())).toBe("Mode");
    expect(decisionLabel(onGreenAsked())).toBe("On green");
    // A role is ONE row: its harness and its model answer under one label.
    expect(decisionLabel(choiceAsked("planner.harness"))).toBe("Planner");
    expect(decisionLabel(choiceAsked("planner.model"))).toBe("Planner");
    expect(decisionLabel(choiceAsked("implementor.model"))).toBe("Implementor");
    // Every key has a row, and no key has two. The HOST is not among them:
    // a work IS its host, so there is nothing there to decide.
    expect([...SETUP_ROWS].flat().sort()).toEqual([...SETUP_KEYS].sort());
  });

  it("labels any other decision by its header", () => {
    expect(decisionLabel(asked({ header: "Plan approval" }))).toBe(
      "Plan approval",
    );
  });

  it("stands in a few words of the question for a header of none", () => {
    expect(decisionLabel(asked())).toBe("Approve the plan?");
    // THE DEFECT THIS GUARDS: a Conductor that reasons inside its question
    // had that whole paragraph drawn as the row's label.
    expect(
      decisionLabel(
        asked({
          question:
            "Full or trivial? I'd pick full: a docs rewrite has choices of scope and voice worth seeing in a plan.",
        }),
      ),
    ).toBe("Full or trivial? I'd pick full: a…");
  });

  it("cuts a line at a word, says there is more, and leaves a short one alone", () => {
    expect(oneLine("Checks passed")).toEqual({
      line: "Checks passed",
      rest: false,
    });
    const whole =
      "Which host should this run on? ~/code/odu is a different checkout on each machine, so it matters";
    const long = oneLine(whole);
    expect(long.rest).toBe(true);
    expect(long.line.endsWith("…")).toBe(true);
    expect(long.line.length).toBeLessThanOrEqual(LINE_LIMIT + 1);
    expect(whole.startsWith(long.line.slice(0, -1))).toBe(true);
  });

  it("flattens line breaks into the one line, and says the rest is behind it", () => {
    expect(oneLine("Opened #7\nRewrite the parser")).toEqual({
      line: "Opened #7 Rewrite the parser",
      rest: true,
    });
  });
});

describe("the decisions, as the rows a card draws", () => {
  const set = work({
    decisions: [
      mode("trivial"),
      choice("implementor.harness", "omp", { id: "ih" }),
      choice("implementor.model", "Opus 5.5", { id: "im" }),
      onGreen("hand-over"),
    ],
  });

  it("draws the setup first, one row per label", () => {
    expect(
      decisionRows(set).map((row) => `${row.label} — ${row.answer}`),
    ).toEqual([
      "Mode — trivial",
      // ONE row for the role: its harness and its model, not two questions.
      "Implementor — omp · Opus 5.5",
      "On green — hand over",
    ]);
    // Nothing asked: no rows at all.
    expect(decisionRows(work())).toEqual([]);
  });

  it("keeps the question and where it was answered behind the row", () => {
    const row = decisionRows(set)[0];
    expect(row?.from).toEqual(Option.some("chat"));
    expect(row?.topic).toEqual({ kind: "setup", key: "mode" });
    expect(row?.decisions.map((one) => one.question)).toEqual([
      "Approve the plan?",
    ]);
  });

  it("says a setup question nobody has answered is still waiting", () => {
    const open = work({ decisions: [modeAsked()] });
    const row = decisionRows(open)[0];
    expect(row?.answer).toBe("waiting");
    expect(row?.from).toEqual(Option.none());
  });

  it("labels a question that is not setup by its header, and cuts a long answer", () => {
    const long = work({
      decisions: [
        picked(
          "Change it: the rewrite should keep the reference pages as they are and only touch the guides",
          { id: "p", header: "Plan approval" },
        ),
      ],
    });
    const row = decisionRows(long)[0];
    expect(row?.label).toBe("Plan approval");
    expect(row?.topic).toEqual({ kind: "work" });
    expect(row?.rest).toBe(true);
    expect(row?.answer.endsWith("…")).toBe(true);
  });
});

describe("the tab's one number", () => {
  const waitingWork = work({
    decisions: [asked({ ask: "ask-work" })],
    events: [event({ kind: "question", by: "agent", ask: "ask-work" })],
  });
  /** The count over the one needs-you reading of these works and the
   *  conversation's OWN open asks (the cell's `openAsks`, which never holds
   *  a work's question). */
  const needsOf = (works: ReadonlyArray<Work>) =>
    needsYou(works.map((one, at): [string, Work] => [`w${at}`, one]));
  const count = (works: ReadonlyArray<Work>, own: ReadonlyArray<string>) =>
    waitingCount(needsOf(works), own, null);

  it("counts a work waiting on you ONCE, however many questions it holds", () => {
    const two = work({
      decisions: [
        asked({ id: "d1", ask: "ask-work" }),
        asked({ id: "d2", ask: "ask-work" }),
      ],
      events: waitingWork.events,
    });
    expect(count([two], [])).toBe(1);
  });

  it("adds each question the conversation asks about no work", () => {
    expect(count([waitingWork], ["ask-chat"])).toBe(2);
    expect(count([], ["ask-chat"])).toBe(1);
    expect(count([work()], [])).toBe(0);
  });

  it("adds ONE for memory while proposals wait, however many", () => {
    expect(
      waitingCount(needsOf([waitingWork]), [], {
        identity: "u1",
        count: 5,
        title: null,
      }),
    ).toBe(2);
    expect(waitingCount([], [], null)).toBe(0);
  });

  it("leaves a part that would read zero out of the status line", () => {
    expect(worksStatusWords(1, 0)).toBe("1 piece of work");
    expect(worksStatusWords(0, 1)).toBe("1 needs you");
    expect(worksStatusWords(2, 2)).toBe("2 pieces of work · 2 need you");
    expect(worksStatusWords(0, 0)).toBe("");
  });
});

describe("a PR's checks", () => {
  it("says nothing at all when no checks are configured", () => {
    const opened = work({
      events: [
        event({
          kind: "pr-opened",
          pr: 1,
          title: "t",
          url: { kind: "link", href: "u" },
          draft: "ready",
        }),
      ],
    });
    const pr = workPrOf(opened, {
      kind: "ok",
      value: {
        number: 1,
        title: "t",
        url: "u",
        state: "open",
        checks: null,
        checkRuns: [],
        reviewDecision: null,
        mergeStateStatus: "UNKNOWN",
        headSha: null,
        isDraft: false,
        closedAt: null,
      },
    });
    expect(pr._tag).toBe("Some");
    expect(checksTally(pr)).toEqual(Option.none());
    expect(checksTally(Option.none())).toEqual(Option.none());
  });
});

/** The sum's two arms, as the card reads them — a compile-time claim as much
 *  as a runtime one: an ended work has no `members` and no open asks to draw,
 *  because the ended arm of {@link Decision}'s neighbour has nowhere to put
 *  them. */
describe("a finished card has nothing to draw terminals or questions from", () => {
  it("has no members in the one map once the work has ended", () => {
    // Ending removes a work's members in the same step, so the map simply has
    // no row pointing at it.
    expect(membersIn(new Map(), WORK)).toEqual([]);
  });

  it("keeps its decisions and its timeline across the end", () => {
    const decided: ReadonlyArray<Decision> = [onGreen("hand-over")];
    const over = work({
      decisions: [...decided],
      state: {
        kind: "ended",
        at: AT,
        outcome: { kind: "stopped", by: "you" },
        kept: [],
      },
      events: [
        joined(),
        event({ kind: "ended", outcome: { kind: "stopped", by: "you" } }),
        event({ kind: "reopened" }),
      ],
    });
    expect(decisionRows(over).map((row) => row.label)).toEqual(["On green"]);
    expect(over.events.map((one) => words(over, one))).toEqual([
      "Planner joined",
      "Stopped by you",
      "Opened again",
    ]);
  });
});

describe("the card's line for a work kept under its old key (T30)", () => {
  // By title while kolu still has the holder, "another work" once it dropped
  // off the finished list; gone once the key is git's or never said.
  const keyAt = (repo: string, repoBy: BranchKey["repoBy"]): BranchKey => ({
    kind: "branch",
    host: "local",
    repo,
    branch: "csv",
    repoBy,
  });
  const work = (key: BranchKey, title: string): Work =>
    openWork({
      key,
      title,
      at: "2026-11-24T19:00:00.000Z",
      request: { kind: "none" },
    });
  /** The mirror as `heldWords` asks it: one work, by its id. */
  const lookup =
    (...works: Work[]) =>
    (id: WorkId): Work | undefined =>
      new Map(works.map((one) => [workIdOf(one.key), one])).get(id);
  const held = work(
    keyAt("/repo/.worktrees/csv", { kind: "held", root: "/repo" }),
    "old",
  );

  it("names the work holding the branch", () => {
    const holder = work(keyAt("/repo", { kind: "git" }), "holder");
    expect(heldWords(held, lookup(held, holder))).toEqual(
      Option.some("Kept under its old key: «holder» holds csv in repo"),
    );
  });

  it("says another work once the holder is gone", () => {
    expect(heldWords(held, lookup(held))).toEqual(
      Option.some("Kept under its old key: another work holds csv in repo"),
    );
  });

  it("is absent for a key that is git's or not said", () => {
    const moved = work(keyAt("/repo", { kind: "git" }), "old");
    expect(heldWords(moved, lookup(moved))).toEqual(Option.none());
    const written = work(keyAt("/repo/sub", { kind: "as-written" }), "old");
    expect(heldWords(written, lookup(written))).toEqual(Option.none());
  });
});

describe("a decision the Conductor made while you were away", () => {
  /** The Conductor's own decision as the record holds it: a question about
   *  the work, settled with the pick and the reason, its source `away`. */
  const own = said(
    {
      kind: "picked-and-typed",
      picked: ["Approve"],
      text: "It covers every point of the request.",
    },
    { id: "p", header: "Plan approval", ask: "away:q1" },
    "away",
  );
  /** ... and the hand-over kolu appends beside it: the setup's on-green,
   *  answered from away, with its own ask. */
  const handedOver: Settled = {
    ...onGreenAsked({ id: "g", ask: "away:on-green:q1" }),
    kind: "settled",
    answer: { how: "answered", at: AT, from: "away", value: "hand-over" },
  };
  const night = work({
    decisions: [own, handedOver],
    events: [
      event({ kind: "answered", by: "agent", ask: "away:q1" }),
      event({ kind: "answered", by: "kolu", ask: "away:on-green:q1" }),
    ],
  });

  it("says WHO decided it, never `from the away`", () => {
    expect(answerSource(own)).toEqual(
      Option.some("decided by the Conductor while you were away"),
    );
    // Every other source is untouched.
    expect(answerSource(picked("Approve"))).toEqual(
      Option.some("from the chat"),
    );
  });

  it("carries `away` on the decision's row, and keeps it out of the card's other rows", () => {
    const row = decisionRows(night).find((one) => one.topic.kind === "work");
    expect(row?.from).toEqual(Option.some("away"));
    expect(row?.label).toBe("Plan approval");
    expect(answerWords(own)).toBe(
      "Approve · It covers every point of the request.",
    );
    // ... and the card's own list is the person's decisions: the Conductor's
    // are drawn in the “Decided for you” section, so nothing is drawn twice.
    expect(otherDecisions(night).map((one) => one.label)).not.toContain(
      "Plan approval",
    );
  });

  it("never says `You:` on the timeline for an answer you did not give", () => {
    expect(words(night, event({ kind: "answered", ask: "away:q1" }))).toBe(
      "Conductor, while you were away: Approve · It covers every point of the request.",
    );
    // kolu's own row reads as kolu's, in the words the rest of the card uses
    // for on green.
    expect(
      words(
        night,
        event({ kind: "answered", by: "kolu", ask: "away:on-green:q1" }),
      ),
    ).toBe("kolu: hand over");
    // A person's answer still reads as theirs.
    const mine = work({
      decisions: [picked("Approve", { id: "p", header: "Plan approval" })],
    });
    expect(words(mine, event({ kind: "answered", ask: "ask-1" }))).toBe(
      "You: Approve",
    );
  });

  it("says on the Setup line why on green changed, and only when kolu changed it", () => {
    const part = setupLine(night).find((one) => one.key === "on-green");
    expect(part?.text).toBe("on green: hand over");
    expect(part?.setByKolu).toEqual(
      Option.some(
        "set by kolu: the Conductor decided something here while you were away",
      ),
    );
    const chosen = setupLine(work({ decisions: [onGreen("hand-over")] })).find(
      (one) => one.key === "on-green",
    );
    expect(chosen?.setByKolu).toEqual(Option.none());
  });
});

describe("when a decision was made", () => {
  const now = new Date(2026, 11, 5, 9, 0, 0);
  const at = (
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
  ): string => new Date(year, month, day, hour, minute).toISOString();

  it("says today, yesterday, the weekday, then the date", () => {
    expect(whenOf(at(2026, 11, 5, 3, 5), now)).toBe("today 03:05");
    expect(whenOf(at(2026, 11, 4, 23, 58), now)).toBe("yesterday 23:58");
    // The rest of the week is a weekday, in English whatever the machine's
    // language is.
    expect(whenOf(at(2026, 11, 3, 22, 15), now)).toBe("Thursday 22:15");
    // SIX days back is still inside the week...
    expect(whenOf(at(2026, 10, 29, 22, 15), now)).toBe("Sunday 22:15");
    // ... and SEVEN days back is a date: a bare weekday there would be read
    // as last week's, and kolu keeps weeks of finished works.
    expect(whenOf(at(2026, 10, 28, 22, 15), now)).toBe("28 November 22:15");
    // The year is said when it is not this one.
    expect(whenOf(at(2025, 11, 31, 22, 15), now)).toBe(
      "31 December 2025 22:15",
    );
  });
});

describe("what the card says about a finished work's worktree", () => {
  /** A MERGED work in a linked folder — the only kind kolu ever asks about. */
  const merged = (over: Partial<Work> = {}): Work =>
    work({
      worktree: { kind: "at", path: "/srv/code/kestrel/.worktrees/update" },
      state: {
        kind: "ended",
        at: AT,
        outcome: { kind: "merged", pr: 9 },
        kept: [],
      },
      ...over,
    });

  it("keeps a removal off the face and says it in Details", () => {
    const said = event({ kind: "worktree-removed", branch: "deleted" });
    const removed = merged({
      events: [
        event({ kind: "ended", outcome: { kind: "merged", pr: 9 } }),
        said,
      ],
      worktree: { kind: "absent" },
    });
    expect(words(removed, said)).toBe("Worktree removed");
    expect(worktreeKeptLine(removed)).toBeUndefined();
    expect(worktreeWords(removed)).toBe("Worktree removed");
  });

  it("says the branch stayed, on both the timeline and the card", () => {
    const said = event({ kind: "worktree-removed", branch: "kept" });
    const removed = merged({
      events: [
        event({ kind: "ended", outcome: { kind: "merged", pr: 9 } }),
        said,
      ],
      worktree: { kind: "absent" },
    });
    expect(words(removed, said)).toBe("Worktree removed · branch kept");
    expect(worktreeWords(removed)).toBe("Worktree removed · branch kept");
  });

  it("puts a kept reason on the face and in Details, in one phrasing", () => {
    const said = event({
      kind: "worktree-kept",
      why: { kind: "changes", count: 1 },
    });
    const kept = merged({
      events: [
        event({ kind: "ended", outcome: { kind: "merged", pr: 9 } }),
        said,
      ],
    });
    expect(words(kept, said)).toBe("Worktree kept · 1 changed file");
    expect(worktreeKeptLine(kept)).toBe("Worktree kept · 1 changed file");
    expect(worktreeWords(kept)).toBe("Worktree kept · 1 changed file");
  });

  it("says why a closed or stopped work kept its folder, with no event", () => {
    for (const [outcome, why] of [
      [
        { kind: "closed", pr: 9 },
        "Worktree kept · the pull request was closed without merging",
      ],
      [{ kind: "stopped", by: "you" }, "Worktree kept · the work was stopped"],
    ] as const) {
      const ended = merged({
        state: { kind: "ended", at: AT, outcome, kept: [] },
      });
      expect(worktreeKeptLine(ended)).toBe(why);
      expect(worktreeWords(ended)).toBe(why);
    }
  });

  it("says nothing for a work in the main folder or still in progress", () => {
    const atRoot = merged({
      worktree: { kind: "at", path: "/srv/code/kestrel" },
    });
    expect(worktreeKeptLine(atRoot)).toBeUndefined();
    expect(worktreeWords(atRoot)).toBeUndefined();
    expect(worktreeWords(work())).toBeUndefined();
  });
});

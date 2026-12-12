import { setImmediate as settle } from "node:timers/promises";
import {
  ABOUT_WORK,
  type BranchKey,
  endWork,
  openWork,
  prEnded,
  recordEvent,
  recordWorktree,
  type Work,
  workIdOf,
} from "kolu-work";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WorkFilesKept, workDirOf } from "./workFiles.ts";
import { workRig } from "./workRig.testlib.ts";

/** When every fixture was opened — the clock the tests start at. */
const started = "2026-11-24T18:00:00.000Z";

/** MOVE THE CLOCK, in seconds from {@link started}: every ending is stamped
 *  with a time this file chose, so "the oldest finished work" is a fact
 *  rather than whichever millisecond the machine happened to run in. */
const clock = (seconds: number): void => {
  vi.setSystemTime(new Date(Date.parse(started) + seconds * 1_000));
};

const open = (branch: string): Work => {
  const key: BranchKey = {
    kind: "branch",
    host: "local",
    repo: "/repo",
    branch,
    repoBy: { kind: "git" },
  };

  return recordWorktree(
    openWork({ key, title: branch, at: started, request: { kind: "none" } }),
    { kind: "at", path: `/repo/.worktrees/${branch}` },
  );
};

const history = (count: number): ReadonlyArray<Work> =>
  Array.from({ length: count }, (_, index) =>
    endWork(open(`done-${index}`), {
      outcome: { kind: "stopped", by: "you" },
      at: new Date(Date.parse(started) + index * 1_000).toISOString(),
    }),
  );

const entries = (works: ReadonlyArray<Work>) =>
  Object.fromEntries(works.map((work) => [workIdOf(work.key), work]));

beforeEach(() => {
  // ONLY `Date` IS FAKED: the store's file operations are drained with real
  // immediates (`settle`), and the endings it stamps are the test's to decide.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(started));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("finished work retention", () => {
  it.each([
    "load",
    "restore",
  ] as const)("%s keeps the newest twenty finished works without dropping open work", async (method) => {
    const r = workRig();
    const done = history(51);
    const active = open("active");
    r.works[method](entries([...done, active]), {}, {});
    await settle();

    const ids = [...done.slice(-20), active].map((work) => workIdOf(work.key));
    expect(r.works.all().map(([id]) => id)).toEqual(ids);
    expect(r.files.ops.at(-1)).toEqual({
      kind: "sweep",
      keep: ids.map(workDirOf),
    });
  });

  it("caps the history before the host finishes listing files", async () => {
    const r = workRig({ list: () => new Promise(() => {}) });
    const active = open("ending");
    const done = history(20);
    r.works.load(entries([...done, active]), {}, {});

    clock(60);
    r.works.stop(workIdOf(active.key), "you");
    expect(r.works.all()).toHaveLength(20);
    expect(r.works.all().map(([, work]) => work.title)).not.toContain("done-0");
    await settle();
    expect(r.files.ops.at(-1)).toMatchObject({ kind: "sweep" });
  });

  // THIS GUARDS THE NEW ORDER OF STEPS, NOT A REGRESSION: the ending caps the
  // history before it lists and copies, so an answer that arrives after its
  // work fell off has nowhere to be written. It is also what the fixed clock
  // is for — the twenty-one endings need an order this test chose.
  it("does not resurrect an evicted work if its file copy completes late", async () => {
    const old = open("first");
    const oldId = workIdOf(old.key);
    const newer = Array.from({ length: 20 }, (_, index) =>
      open(`next-${index}`),
    );
    const pending = Promise.withResolvers<WorkFilesKept>();
    const r = workRig({
      list: async ({ worktree }) => ({
        paths: worktree.endsWith("/first") ? [".waterfall/report.md"] : [],
        more: false,
      }),
      keep: () => pending.promise,
    });

    r.works.load(entries([old, ...newer]), {}, {});
    clock(1);
    r.works.stop(oldId, "you");
    await settle();

    newer.forEach((work, index) => {
      clock(2 + index);
      r.works.stop(workIdOf(work.key), "you");
    });
    await settle();
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);

    const operationsBeforeCopy = r.files.ops.length;
    const publishedBeforeCopy = r.publishedWorks.length;
    pending.resolve({
      kept: [{ path: ".waterfall/report.md", bytes: 1 }],
      tooBig: [],
    });
    await settle();
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);
    // THE ANSWER HAS NOWHERE TO GO: a work that fell off is never published
    // as a work again.
    expect(
      r.publishedWorks
        .slice(publishedBeforeCopy)
        .filter((one) => one.id === oldId && one.work !== null),
    ).toEqual([]);
    expect(r.files.ops.length).toBeGreaterThan(operationsBeforeCopy);
    expect(r.files.ops.at(-1)).toEqual({
      kind: "sweep",
      keep: r.works.all().map(([id]) => workDirOf(id)),
    });
  });

  it("sweeps a dropped work's files when its delayed copy fails", async () => {
    const old = open("first");
    const oldId = workIdOf(old.key);
    const newer = Array.from({ length: 20 }, (_, index) =>
      open(`next-${index}`),
    );
    const pending = Promise.withResolvers<WorkFilesKept>();
    const r = workRig({
      list: async ({ worktree }) => ({
        paths: worktree.endsWith("/first") ? [".waterfall/report.md"] : [],
        more: false,
      }),
      keep: () => pending.promise,
    });

    r.works.load(entries([old, ...newer]), {}, {});
    clock(1);
    r.works.stop(oldId, "you");
    await settle();

    newer.forEach((work, index) => {
      clock(2 + index);
      r.works.stop(workIdOf(work.key), "you");
    });
    await settle();
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);

    const operationsBeforeCopy = r.files.ops.length;
    pending.reject(new Error("the folder could not be read"));
    await settle();
    // A COPY THAT FAILED after its work fell off took nothing with it, and
    // the directory it may have left is swept all the same — one operation
    // more than the cap's own sweep already queued when it dropped the work.
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);
    expect(r.files.ops.length).toBe(operationsBeforeCopy + 1);
    expect(r.files.ops.at(-1)).toEqual({
      kind: "sweep",
      keep: r.works.all().map(([id]) => workDirOf(id)),
    });
  });

  it("does not write a copy's answer over a work reopened while it ran", async () => {
    const work = open("reopened");
    const id = workIdOf(work.key);
    const copy = Promise.withResolvers<WorkFilesKept>();
    const r = workRig({
      list: async () => ({ paths: [".waterfall/plan.md"], more: false }),
      keep: () => copy.promise,
    });

    r.works.load(entries([work]), {}, {});
    clock(1);
    r.works.stop(id, "you");
    // The listing answers and the copy is in flight.
    await settle();
    r.works.reopen(id);

    copy.reject(new Error("the folder could not be read"));
    await settle();
    // THE REOPEN STANDS, AND NOTHING IS SAID ABOUT THE STOPPED ENDING'S
    // FILES: its work is running again, so a "could not be kept" on it would
    // be news about an ending that no longer exists.
    const reopened = r.works.all()[0];
    if (reopened === undefined) throw new Error("the work went");
    expect(reopened[1].state.kind).toBe("open");
    expect(
      reopened[1].events.filter((one) => one.kind === "keep-failed"),
    ).toEqual([]);
  });

  it("does not tidy a merged work while an older ending's copy is still pending", async () => {
    const work = open("reopened");
    const id = workIdOf(work.key);
    const listing = Promise.withResolvers<void>();
    const copy = Promise.withResolvers<WorkFilesKept>();
    let listings = 0;
    const r = workRig({
      list: async () => {
        listings += 1;
        // THE FIRST LISTING HANGS while the work is reopened and ended again,
        // as a host that answers late would.
        if (listings === 1) await listing.promise;
        return { paths: [".waterfall/plan.md"], more: false };
      },
      keep: () => copy.promise,
    });

    r.works.load(entries([work]), {}, {});
    clock(1);
    r.works.stop(id, "you");
    await settle();
    r.works.reopen(id);
    clock(2);
    const merged = prEnded(
      recordEvent(work, {
        at: started,
        by: "kolu",
        kind: "pr-opened",
        about: ABOUT_WORK,
        pr: 7,
        title: "the pull request",
        url: { kind: "unrecorded" },
        draft: "unrecorded",
      }),
      { kind: "merged", head: { kind: "unreported" } },
      new Date(Date.parse(started) + 2_000).toISOString(),
    );
    r.works.save(id, merged);
    await settle();

    // THE FIRST LISTING ANSWERS LAST: its copy took nothing, so it must not
    // hand the machine a merged work's folder whose files the second copy has
    // not written yet.
    listing.resolve();
    await settle();
    expect(r.retire.asked).toEqual([]);

    copy.resolve({
      kept: [{ path: ".waterfall/plan.md", bytes: 1 }],
      tooBig: [],
    });
    await settle();
    expect(r.retire.asked).toHaveLength(1);
  });

  it("caps when every ending's file listing is silent", async () => {
    const r = workRig({ list: () => new Promise(() => {}) });
    const works = Array.from({ length: 25 }, (_, index) =>
      open(`work-${index}`),
    );
    r.works.load(entries(works), {}, {});

    works.forEach((work, index) => {
      clock(1 + index);
      r.works.stop(workIdOf(work.key), "you");
    });

    expect(r.works.all().map(([, work]) => work.title)).toEqual(
      works.slice(5).map((work) => work.title),
    );
    await settle();
    // ONE SWEEP PER DROP, and the last one keeps exactly what is left.
    expect(r.files.ops.map((one) => one.kind)).toEqual(
      Array.from({ length: 5 }, () => "sweep"),
    );
    expect(r.files.ops.at(-1)).toEqual({
      kind: "sweep",
      keep: r.works.all().map(([id]) => workDirOf(id)),
    });
  });
});

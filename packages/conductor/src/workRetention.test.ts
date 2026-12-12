import { setImmediate as settle } from "node:timers/promises";
import {
  type BranchKey,
  endWork,
  openWork,
  recordWorktree,
  type Work,
  workIdOf,
} from "kolu-work";
import { describe, expect, it } from "vitest";
import { type WorkFilesKept, workDirOf } from "./workFiles.ts";
import { workRig } from "./workRig.testlib.ts";

const started = "2026-11-24T18:00:00.000Z";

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

describe("finished work retention", () => {
  it.each(["load", "restore"] as const)(
    "%s keeps the newest twenty finished works without dropping open work",
    async (method) => {
      const r = workRig();
      const done = history(51);
      const active = open("active");
      r.works[method](entries([...done, active]), {}, {});
      await settle();

      const ids = [...done.slice(-20), active].map((work) =>
        workIdOf(work.key),
      );
      expect(r.works.all().map(([id]) => id)).toEqual(ids);
      expect(r.files.ops.at(-1)).toEqual({
        kind: "sweep",
        keep: ids.map(workDirOf),
      });
    },
  );

  it("caps the history before the host finishes listing files", async () => {
    const r = workRig({ list: () => new Promise(() => {}) });
    const active = open("ending");
    const done = history(20);
    r.works.load(entries([...done, active]), {}, {});

    r.works.stop(workIdOf(active.key), "you");
    expect(r.works.all()).toHaveLength(20);
    expect(r.works.all().map(([, work]) => work.title)).not.toContain("done-0");
    await settle();
    expect(r.files.ops.at(-1)).toMatchObject({ kind: "sweep" });
  });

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
    r.works.stop(oldId, "you");
    await settle();

    for (const work of newer) r.works.stop(workIdOf(work.key), "you");
    await settle();
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);

    const operationsBeforeCopy = r.files.ops.length;
    pending.resolve({
      kept: [{ path: ".waterfall/report.md", bytes: 1 }],
      tooBig: [],
    });
    await settle();
    expect(r.works.all().some(([id]) => id === oldId)).toBe(false);
    expect(r.files.ops.length).toBeGreaterThan(operationsBeforeCopy);
    expect(r.files.ops.at(-1)).toEqual({
      kind: "sweep",
      keep: r.works.all().map(([id]) => workDirOf(id)),
    });
  });
});

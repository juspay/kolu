/**
 * THE WORKTREE VERDICT — the record's new last chapter.
 *
 * A merged work's folder is removed by kolu itself, and the record says what
 * happened: `worktree-removed` takes the folder away from the reading with
 * it, `worktree-kept` says why and repeats nothing. `tidyMayRun` is the ONE
 * statement of the attempt's precondition and `verdictWaiting` the one read
 * by the close trigger, and the card's reading is derived from the same
 * events — never a second fact.
 */

import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  ABOUT_WORK,
  type KeptFile,
  endWork,
  keepFailed,
  keepFiles,
  notKeptOf,
  openWork,
  prEnded,
  recordEvent,
  recordWorktree,
  reopenWork,
  tidyMayRun,
  type Work,
  verdictWaiting,
  worktreeKept,
  worktreeKeptWords,
  worktreeRemoved,
  worktreeSaid,
  worktreeVerdictOf,
} from "./index.ts";

const AT = "2026-11-24T19:00:00.000Z";
const LATER = "2026-11-24T20:00:00.000Z";
const ROOT = "/repo";
const FOLDER = "/repo/.worktrees/csv";

/** A merged branch work whose folder is a linked worktree. */
function mergedWork(): Work {
  let work = openWork({
    key: {
      kind: "branch",
      host: "local",
      repo: ROOT,
      branch: "csv",
      repoBy: { kind: "git" },
    },
    title: "csv",
    at: AT,
    request: { kind: "none" },
  });
  work = recordWorktree(work, { kind: "at", path: FOLDER });
  work = recordEvent(work, {
    at: AT,
    by: "kolu",
    about: ABOUT_WORK,
    kind: "pr-opened",
    pr: 7,
    title: "csv",
    url: { kind: "unrecorded" },
    draft: "ready",
  });
  return prEnded(
    work,
    { kind: "merged", head: { kind: "commit", sha: "a1" } },
    LATER,
  );
}

describe("the worktree verdict", () => {
  it("may run for a merged work in a linked folder, and not before it ends", () => {
    const work = mergedWork();
    expect(tidyMayRun(work)).toBe(true);

    // A work still in progress is never tidy-owed, however its worktree reads.
    const open = openWork({
      key: {
        kind: "branch",
        host: "local",
        repo: ROOT,
        branch: "csv",
        repoBy: { kind: "git" },
      },
      title: "csv",
      at: AT,
      request: { kind: "none" },
    });
    expect(tidyMayRun(recordWorktree(open, { kind: "at", path: FOLDER }))).toBe(
      false,
    );
  });

  it("may not run for the repository's own folder, an unread one, or a watch", () => {
    const atRoot = recordWorktree(mergedWork(), { kind: "at", path: ROOT });
    expect(tidyMayRun(atRoot)).toBe(false);
    const unread = recordWorktree(mergedWork(), { kind: "unread" });
    expect(tidyMayRun(unread)).toBe(false);

    let watch = openWork({
      key: { kind: "watch", host: "local", id: "t1" },
      title: "watch t1",
      at: AT,
      request: { kind: "none" },
    });
    watch = recordWorktree(watch, { kind: "at", path: FOLDER });
    watch = endWork(watch, {
      outcome: { kind: "stopped", by: "you" },
      at: LATER,
    });
    expect(tidyMayRun(watch)).toBe(false);
  });

  it("says which closes re-ask: a waiting verdict only, never none or a final one", () => {
    // The ending starts the first attempt; a close only re-asks what the
    // machine already answered "not yet" for.
    expect(verdictWaiting(mergedWork())).toBe(false);
    expect(
      verdictWaiting(
        worktreeKept(mergedWork(), { kind: "processes", count: 1 }, LATER),
      ),
    ).toBe(true);
    expect(
      verdictWaiting(
        worktreeKept(mergedWork(), { kind: "changes", count: 1 }, LATER),
      ),
    ).toBe(false);
    expect(
      verdictWaiting(worktreeRemoved(mergedWork(), "deleted", LATER)),
    ).toBe(false);
  });

  it("may not run for a closed or stopped work, and may again after a reopen and a new merge", () => {
    const closed = prEnded(
      (() => {
        let work = recordWorktree(mergedWork(), { kind: "at", path: FOLDER });
        work = reopenWork(work, LATER);
        return work;
      })(),
      { kind: "closed" },
      LATER,
    );
    expect(tidyMayRun(closed)).toBe(false);

    // A STOPPED work, built from an open one: an ending does not re-end.
    const stopped = endWork(
      recordWorktree(
        openWork({
          key: {
            kind: "branch",
            host: "local",
            repo: ROOT,
            branch: "csv",
            repoBy: { kind: "git" },
          },
          title: "csv",
          at: AT,
          request: { kind: "none" },
        }),
        { kind: "at", path: FOLDER },
      ),
      { outcome: { kind: "stopped", by: "you" }, at: LATER },
    );
    expect(tidyMayRun(stopped)).toBe(false);

    // Reopening the ended work keeps the verdict out of the reading, so a
    // second merge is owed a tidy again.
    const again = prEnded(
      reopenWork(mergedWork(), LATER),
      {
        kind: "merged",
        head: { kind: "commit", sha: "b2" },
      },
      LATER,
    );
    expect(tidyMayRun(again)).toBe(true);
    expect(Option.isNone(worktreeVerdictOf(again))).toBe(true);
  });

  it("keeps a waiting reason open to another attempt and a final one settled", () => {
    const waiting = worktreeKept(
      mergedWork(),
      { kind: "terminals", count: 1 },
      LATER,
    );
    expect(tidyMayRun(waiting)).toBe(true);

    for (const why of [
      { kind: "changes", count: 2 },
      { kind: "unpushed", count: 1 },
      { kind: "files-not-kept" },
      { kind: "git-refused", words: "fatal: locked" },
      { kind: "processes-unknown", words: "cwd unreadable" },
      { kind: "main-checkout" },
    ] as const) {
      expect(tidyMayRun(worktreeKept(mergedWork(), why, LATER)), why.kind).toBe(
        false,
      );
    }
  });

  it("records a kept verdict once, and a different one after it", () => {
    const first = worktreeKept(
      mergedWork(),
      { kind: "processes", count: 1 },
      LATER,
    );
    expect(
      first.events.filter((one) => one.kind === "worktree-kept"),
    ).toHaveLength(1);
    // The same verdict twice in a row says nothing new.
    expect(worktreeKept(first, { kind: "processes", count: 1 }, LATER)).toBe(
      first,
    );
    // ... but a different one is news.
    expect(
      worktreeKept(first, { kind: "processes", count: 2 }, LATER).events.filter(
        (one) => one.kind === "worktree-kept",
      ),
    ).toHaveLength(2);
  });

  it("takes the folder away from the reading in the same write as the removal", () => {
    const removed = worktreeRemoved(mergedWork(), "deleted", LATER);
    expect(removed.worktree).toEqual({ kind: "absent" });
    expect(worktreeVerdictOf(removed)).toEqual(
      Option.some({ kind: "removed", branch: "deleted" }),
    );
    expect(tidyMayRun(removed)).toBe(false);
  });

  it("does not write a verdict on a work that has not ended", () => {
    const open = recordWorktree(mergedWork(), { kind: "at", path: FOLDER });
    const stillOpen = reopenWork(open, LATER);
    expect(worktreeRemoved(stillOpen, "deleted", LATER)).toBe(stillOpen);
    expect(worktreeKept(stillOpen, { kind: "changes", count: 1 }, LATER)).toBe(
      stillOpen,
    );
  });

  it("says on the card what happened, and for a closed work what did not", () => {
    expect(worktreeSaid(mergedWork())).toEqual({ kind: "silent" });
    expect(worktreeSaid(worktreeRemoved(mergedWork(), "kept", LATER))).toEqual({
      kind: "removed",
      branch: "kept",
    });
    expect(
      worktreeSaid(
        worktreeKept(mergedWork(), { kind: "changes", count: 1 }, LATER),
      ),
    ).toEqual({ kind: "kept", why: { kind: "changes", count: 1 } });

    const closed = prEnded(
      (() => {
        const work = mergedWork();
        const reopened = reopenWork(work, LATER);
        return recordWorktree(reopened, { kind: "at", path: FOLDER });
      })(),
      { kind: "closed" },
      LATER,
    );
    expect(worktreeSaid(closed)).toEqual({
      kind: "kept-unasked",
      ending: "closed",
    });
    // A work at the repository's own folder says nothing.
    expect(
      worktreeSaid(recordWorktree(mergedWork(), { kind: "at", path: ROOT })),
    ).toEqual({ kind: "silent" });
  });

  it("phrases every kept reason once, in the card's words", () => {
    expect(worktreeKeptWords({ kind: "changes", count: 1 })).toBe(
      "1 changed file",
    );
    expect(worktreeKeptWords({ kind: "changes", count: 2 })).toBe(
      "2 changed files",
    );
    expect(worktreeKeptWords({ kind: "unpushed", count: 1 })).toBe(
      "1 commit not pushed",
    );
    expect(worktreeKeptWords({ kind: "unpushed", count: 3 })).toBe(
      "3 commits not pushed",
    );
    expect(worktreeKeptWords({ kind: "terminals", count: 1 })).toBe(
      "a terminal is still open in it",
    );
    expect(worktreeKeptWords({ kind: "processes", count: 1 })).toBe(
      "a program is still running in it",
    );
    expect(worktreeKeptWords({ kind: "host", words: "no answer" })).toBe(
      "its machine did not answer",
    );
    expect(worktreeKeptWords({ kind: "files-not-kept" })).toBe(
      "its .waterfall files could not all be saved",
    );
    expect(
      worktreeKeptWords({ kind: "git-refused", words: "fatal: locked" }),
    ).toBe("fatal: locked");
    expect(worktreeKeptWords({ kind: "processes-unknown", words: "x" })).toBe(
      "its machine could not say which programs are in it",
    );
    expect(worktreeKeptWords({ kind: "folder-moved" })).toBe(
      "its branch is checked out in another folder",
    );
  });
});

describe("the files a later copy keeps", () => {
  const plan: KeptFile = { path: ".waterfall/plan.md", bytes: 9 };

  it("adds no row when the copy kept the same files", () => {
    const first = keepFiles(mergedWork(), { files: [plan], at: LATER });
    expect(first.events.filter((one) => one.kind === "kept")).toHaveLength(1);
    // A later attempt copies again and finds the same files: no second row.
    const again = keepFiles(first, { files: [plan], at: LATER });
    expect(again).toBe(first);
    const changed = keepFiles(first, {
      files: [{ path: plan.path, bytes: 99 }],
      at: LATER,
    });
    expect(changed.events.filter((one) => one.kind === "kept")).toHaveLength(2);
    expect(changed.state).toMatchObject({
      kind: "ended",
      kept: [{ path: plan.path, bytes: 99 }],
    });
  });

  it("says a quiet recovery IS news: the same files after a failure add a row", () => {
    const first = keepFiles(mergedWork(), { files: [plan], at: LATER });
    const failed = keepFailed(first, "the host did not answer", LATER);
    // The next copy saves the SAME files. Silence here would leave the failure
    // as the latest outcome, so the work would read as "not kept" for ever.
    const recovered = keepFiles(failed, { files: [plan], at: LATER });
    expect(recovered).not.toBe(failed);
    expect(recovered.events.filter((one) => one.kind === "kept")).toHaveLength(
      2,
    );
    expect(notKeptOf(recovered)).toEqual(Option.none());
  });

  it("reads the LATEST copy's outcome, not any failure since the ending", () => {
    const failed = keepFailed(mergedWork(), "the host did not answer", LATER);
    expect(notKeptOf(failed)).toEqual(Option.some("the host did not answer"));
    // ... a later copy that saved everything clears it, so the card stops
    // saying "Not kept" and the folder is not held for that reason.
    const recovered = keepFiles(failed, { files: [plan], at: LATER });
    expect(notKeptOf(recovered)).toEqual(Option.none());
    // ... and a later partial copy says so again.
    const partial = keepFailed(recovered, "one file was too big", LATER);
    expect(notKeptOf(partial)).toEqual(Option.some("one file was too big"));
  });
});

describe("a verdict that speaks only about THIS ending", () => {
  it("records the same reason again after a reopen and a second merge", () => {
    const waiting = worktreeKept(
      mergedWork(),
      { kind: "terminals", count: 1 },
      LATER,
    );
    // Reopened and merged again — a NEW ending, so the same reason is news;
    // without it the work would have no verdict since its ending and would be
    // asked about for ever.
    const again = worktreeKept(
      prEnded(
        reopenWork(waiting, LATER),
        {
          kind: "merged",
          head: { kind: "commit", sha: "b2" },
        },
        LATER,
      ),
      { kind: "terminals", count: 1 },
      LATER,
    );
    expect(
      again.events.filter((one) => one.kind === "worktree-kept"),
    ).toHaveLength(2);
  });

  it("stops saying kept once the record no longer has the folder", () => {
    const kept = worktreeKept(
      mergedWork(),
      { kind: "terminals", count: 1 },
      LATER,
    );
    expect(worktreeSaid(kept)).toEqual({
      kind: "kept",
      why: { kind: "terminals", count: 1 },
    });
    // The verb answered `absent` — somebody else removed it — which writes no
    // event; the waiting verdict must go quiet rather than lie.
    expect(worktreeSaid(recordWorktree(kept, { kind: "absent" }))).toEqual({
      kind: "silent",
    });
  });
});

/**
 * WHICH TERMINAL A WORK'S FILES BORROW. A picture in a work's worktree is
 * fetched through a terminal's file route, which serves a path under that
 * terminal's CURRENT repository. So the terminal borrowed must stand in the
 * work's worktree: a member that changed directory into another repository
 * would have the work's picture fetched from there.
 */

import type { TerminalMetadata } from "@kolu/padi-client/surface";
import { LOCAL_LOCATION } from "@kolu/padi-client/surface";
import type { Work, WorkId } from "kolu-work";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberLine } from "./workFacts";
import { WORKTREE_UNREAD, workFileSource, workPlaceOf } from "./workFile";

const WORKTREE = "/srv/code/kestrel/.worktrees/export";

const work: Work = {
  key: {
    kind: "branch",
    host: "local",
    repo: "/srv/code/kestrel",
    branch: "feat/export",
    repoBy: { kind: "git" },
  },
  title: "Export the ledger",
  events: [],
  decisions: [],
  startedAt: "2026-01-01T09:00:00.000Z",
  state: { kind: "open" },
  worktree: { kind: "at", path: WORKTREE },
};

/** A member terminal here on the work's host, standing in `repoRoot`. */
const memberIn = (
  id: string,
  repoRoot: string,
  isBare = false,
): MemberLine => ({
  terminal: `local/${id}`,
  member: {
    work: "w",
    role: "implementor",
    joinedAt: "2026-01-01T00:00:00Z",
  } as never,
  split: { host: "local", id },
  // Nothing this fixture asks the status line: the member is standing in its
  // worktree, with no words of its own.
  level: "shell",
  since: null,
  doing: null,
  tasks: null,
  standing: {
    kind: "here",
    meta: {
      state: "active",
      cwd: repoRoot,
      git: {
        kind: "repo",
        info: {
          repoRoot,
          repoName: "kestrel",
          worktreePath: repoRoot,
          branch: "feat/export",
          isWorktree: true,
          mainRepoRoot: "/srv/code/kestrel",
          remoteUrl: null,
          isBare,
        },
      },
      location: LOCAL_LOCATION,
      pr: { kind: "absent" },
      agent: null,
      foreground: null,
      ports: { status: "unknown" },
      lastActivityAt: 0,
      promptedAt: null,
    } as TerminalMetadata,
  },
  // An active arm: there is a screen to watch.
  up: true,
});

const ELSEWHERE = "11111111-1111-4111-8111-111111111111";
const INSIDE = "22222222-2222-4222-8222-222222222222";
const elsewhere = memberIn(ELSEWHERE, "/srv/code/other-repo");
const inside = memberIn(INSIDE, WORKTREE);

describe("the terminal a work's files borrow", () => {
  it("is never a member standing in another repository", () => {
    expect(workPlaceOf(work, [elsewhere])).toEqual({
      host: "local",
      repoPath: WORKTREE,
      terminalId: null,
      lister: "git",
    });
  });

  it("is the member standing in the worktree", () => {
    expect(workPlaceOf(work, [elsewhere, inside])?.terminalId).toBe(INSIDE);
  });
});

describe("who lists a work's worktree", () => {
  it("is git, read by the member standing in it", () => {
    expect(workPlaceOf(work, [inside])?.lister).toBe("git");
  });

  it("is the disk when that member's git reading says git cannot list it", () => {
    const bare = memberIn(INSIDE, WORKTREE, true);
    expect(workPlaceOf(work, [bare])?.lister).toBe("disk");
  });

  it("is git with no member standing in it — never another repository's reading", () => {
    const bareElsewhere = memberIn(ELSEWHERE, "/srv/code/other-repo", true);
    expect(workPlaceOf(work, [bareElsewhere])?.lister).toBe("git");
  });
});

describe("a work in progress whose folder kolu has not read yet", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says so when a file of it is opened — it never asks for a kept copy no work in progress has", async () => {
    // THE LIVE FAILURE, 2026-12-02: an approval form named a plan file, the
    // work's folder was still unread, and the reader answered "404 reading the
    // kept …". Copies are kept when a work ENDS; an open work has none.
    const fetched = vi.fn(() =>
      Promise.resolve(new Response("", { status: 404 })),
    );
    vi.stubGlobal("fetch", fetched);
    const unread: Work = { ...work, worktree: { kind: "unread" } };
    const source = workFileSource("w" as WorkId, unread, [inside]);
    await expect(source.read(".waterfall/plan.md")).rejects.toThrow(
      WORKTREE_UNREAD,
    );
    expect(fetched).not.toHaveBeenCalled();
  });
});

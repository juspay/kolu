/**
 * `git.worktreeRetire`'s COMPOSITION — the one order that can lose nothing.
 *
 * `kolu-git` proves each git answer and `kolu-io` proves the process read;
 * what is left here is the order kolu's own action puts them in, against a
 * real repository: a terminal this host holds keeps the folder (every arm,
 * and a spelling reached through a link), a real program standing in it keeps
 * it, an unreadable program read keeps it, a folder git names somewhere other
 * than the folder kolu saved from keeps it, and a folder with none of those
 * goes.
 *
 * `describeDaemon`-gated: it registers terminals, spawns a real child and
 * runs the baked `osfacts` helper, which the gate routes into its own CI node.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertDaemonSpawnAllowed,
  describeDaemon,
} from "@kolu/daemon-test-gate";
import {
  type AuthoredActiveTerminal,
  AuthoredParkedSchema,
  type AuthoredParkedTerminal,
  AuthoredSleepingSchema,
  type AuthoredSleepingTerminal,
  LOCAL_LOCATION,
} from "@kolu/padi-client/surface";
import type { TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { Effect, Schema } from "effect";
import type { WorktreeRetireInput } from "kolu-git/schemas";
import { afterEach, beforeAll, expect, it } from "vitest";
import { buildPadiSurfaceDeps } from "./servePadi.ts";
import { fakeEndpoint, stubLog, testDiagnostics } from "./servePadi.testlib.ts";
import {
  type ActiveTerminalProcess,
  type ParkedTerminalProcess,
  registerTerminal,
  type SleepingTerminalProcess,
  unregisterTerminal,
} from "./terminal-registry.ts";

const ACTIVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SLEEPING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARKED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ALL = [ACTIVE, SLEEPING, PARKED];

let root: string;
const children: ChildProcess[] = [];

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-padi-retire-")),
  );
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const id of ALL) unregisterTerminal(id);
});

const git = (cwd: string, args: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=kolu-test", "-c", "user.email=test@kolu.dev", ...args],
    {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

/** A repository whose `feature` branch lives in a linked worktree, with that
 *  branch "pushed" — so git's own check calls the folder clean. */
function repoWithWorktree(name: string): { repo: string; worktree: string } {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main", "."]);
  fs.writeFileSync(path.join(repo, "README"), "hello\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "init"]);
  git(repo, ["branch", "feature"]);
  const worktree = path.join(repo, ".worktrees", "feature");
  git(repo, ["worktree", "add", worktree, "feature"]);
  const head = git(worktree, ["rev-parse", "HEAD"]).trim();
  git(repo, ["update-ref", "refs/remotes/origin/feature", head]);
  return { repo, worktree };
}

/** The one input a case asks with: the folder kolu saved from is the worktree
 *  unless a case says otherwise. */
function asked(
  repo: string,
  worktree: string,
  head: string,
  over: Partial<WorktreeRetireInput> = {},
): WorktreeRetireInput {
  return {
    repoPath: repo,
    branch: "feature",
    pushed: { kind: "commit", sha: head },
    savedFrom: worktree,
    ...over,
  };
}

async function retire(input: WorktreeRetireInput): Promise<unknown> {
  const deps = buildPadiSurfaceDeps({
    endpoint: fakeEndpoint,
    log: stubLog,
    diagnostics: testDiagnostics,
    startedAt: 0,
    commit: "",
    lifetime: { kind: "forever" },
    stateRoot: path.join(root, "state-root"),
  });
  const member = deps.procedures?.git?.worktreeRetire as
    | ((a: { input: WorktreeRetireInput }) => Effect.Effect<unknown, unknown>)
    | undefined;
  if (!member) throw new Error("padi deps must serve git.worktreeRetire");
  return Effect.runPromise(member({ input }));
}

const snapshotIn = (cwd: string): TerminalSnapshot => ({
  cwd,
  git: { kind: "none" },
  pr: { kind: "pending" },
  agent: null,
  foreground: null,
  ports: { status: "unknown" },
  program: null,
});

/** A terminal of the given arm, in `cwd` — the three shapes the record has. */
function registerTerminalIn(
  id: string,
  cwd: string,
  arm: "active" | "sleeping" | "parked",
): void {
  if (arm === "active") {
    const meta: AuthoredActiveTerminal = {
      state: "active",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      promptedAt: null,
      themeName: "rose",
      intent: "",
    };
    registerTerminal(id, {
      info: { id, pid: 1 },
      meta,
      snapshot: snapshotIn(cwd),
      handle: {} as ActiveTerminalProcess["handle"],
    });
    return;
  }
  if (arm === "sleeping") {
    const meta: AuthoredSleepingTerminal = Schema.decodeUnknownSync(
      AuthoredSleepingSchema,
    )({
      state: "sleeping",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      sleptAt: 111,
    });
    registerTerminal(id, {
      info: { id, pid: 0 },
      meta,
      snapshot: snapshotIn(cwd),
    } as SleepingTerminalProcess);
    return;
  }
  const meta: AuthoredParkedTerminal = Schema.decodeUnknownSync(
    AuthoredParkedSchema,
  )({
    state: "parked",
    parkedAt: 999,
    location: LOCAL_LOCATION,
    lastActivityAt: 55,
    themeName: "nord",
  });
  registerTerminal(id, {
    info: { id, pid: 0 },
    meta,
    snapshot: snapshotIn(cwd),
  } as ParkedTerminalProcess);
}

describeDaemon("git.worktreeRetire, over a real repository", () => {
  it("keeps the folder for an AWAKE terminal this host holds", async () => {
    const { repo, worktree } = repoWithWorktree("terminal-awake");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    registerTerminalIn(ACTIVE, worktree, "active");

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "kept",
      why: { kind: "terminals", count: 1 },
    });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("keeps the folder for an ASLEEP terminal", async () => {
    const { repo, worktree } = repoWithWorktree("terminal-asleep");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    registerTerminalIn(SLEEPING, worktree, "sleeping");

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "kept",
      why: { kind: "terminals", count: 1 },
    });
  });

  it("keeps the folder for a PARKED terminal", async () => {
    const { repo, worktree } = repoWithWorktree("terminal-parked");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    registerTerminalIn(PARKED, worktree, "parked");

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "kept",
      why: { kind: "terminals", count: 1 },
    });
  });

  it("sees an ASLEEP terminal whose folder is spelled through a link", async () => {
    // The record's cwd is the shell's own spelling; an asleep terminal has no
    // program for the process read to catch, so the record is its only guard.
    const { repo, worktree } = repoWithWorktree("terminal-linked");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    const link = path.join(root, "linked-home");
    fs.symlinkSync(worktree, link);
    registerTerminalIn(SLEEPING, link, "sleeping");

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "kept",
      why: { kind: "terminals", count: 1 },
    });
  });

  it("keeps the folder while a real program stands in it, with no terminal", async () => {
    const { repo, worktree } = repoWithWorktree("process-inside");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    assertDaemonSpawnAllowed("a test process with a folder");
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      cwd: worktree,
      stdio: "ignore",
    });
    children.push(child);

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "kept",
      why: { kind: "processes", count: 1 },
    });
    expect(fs.existsSync(worktree)).toBe(true);
    child.kill("SIGKILL");
    await once(child, "exit");
  });

  it("keeps the folder when the program read cannot see", async () => {
    // A helper that cannot run is UNKNOWN, never "nobody is in the folder":
    // the read's own words reach the card and the folder stays.
    const { repo, worktree } = repoWithWorktree("process-unknown");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();
    const baked = process.env.KOLU_OSFACTS_BIN;
    process.env.KOLU_OSFACTS_BIN = path.join(root, "no-such-osfacts");
    try {
      expect(await retire(asked(repo, worktree, head))).toEqual({
        kind: "kept",
        why: {
          kind: "processes-unknown",
          words: expect.any(String),
        },
      });
    } finally {
      if (baked === undefined) delete process.env.KOLU_OSFACTS_BIN;
      else process.env.KOLU_OSFACTS_BIN = baked;
    }
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("keeps a folder git names somewhere other than the folder kolu saved from", async () => {
    // The record's folder is a GUARD, never the target: after a work ends its
    // record stops moving, and the two can disagree.
    const { repo, worktree } = repoWithWorktree("folder-moved");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();

    expect(
      await retire(
        asked(repo, worktree, head, {
          savedFrom: path.join(root, "the-record-folder"),
        }),
      ),
    ).toEqual({ kind: "kept", why: { kind: "folder-moved" } });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("removes a clean folder with nothing in it, and the branch", async () => {
    const { repo, worktree } = repoWithWorktree("goes");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();

    expect(await retire(asked(repo, worktree, head))).toEqual({
      kind: "removed",
      branch: "deleted",
    });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(() =>
      git(repo, ["rev-parse", "--verify", "refs/heads/feature"]),
    ).toThrow();
  });

  it("answers absent for a branch checked out nowhere", async () => {
    const { repo, worktree } = repoWithWorktree("absent");
    expect(
      await retire({
        repoPath: repo,
        branch: "not-checked-out",
        pushed: { kind: "unreported" },
        savedFrom: worktree,
      }),
    ).toEqual({ kind: "absent" });
  });
});

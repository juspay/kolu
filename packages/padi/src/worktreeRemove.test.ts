/**
 * `git.worktreeRemove` and `git.worktreeTerminals` — the HUMAN removal's
 * host-side guard (#2519).
 *
 * `kolu-git` proves git refuses a folder that is not a worktree's top; what is
 * left here is padi's own refusal, against a real repository: a terminal this
 * host holds anywhere inside the worktree keeps it — in a subfolder, in every
 * arm, inside a repository nested in it, at a spelling reached through a link
 * — one outside does not, and with none the worktree and its branch go. And
 * the read the close dialog asks first lists exactly the terminals inside.
 *
 * Not `describeDaemon`-gated: it registers records with no PTY behind them
 * and runs only `git`, as `kolu-git`'s own suites do.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGone, WorktreeInUse } from "@kolu/padi-client/surface";
import { Effect } from "effect";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildPadiSurfaceDeps } from "./servePadi.ts";
import {
  fakeEndpoint,
  registerTerminalIn,
  stubLog,
  testDiagnostics,
} from "./servePadi.testlib.ts";
import { unregisterTerminal } from "./terminal-registry.ts";

const ACTIVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SLEEPING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARKED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OUTSIDE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ALL = [ACTIVE, SLEEPING, PARKED, OUTSIDE];

let root: string;

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-padi-remove-")),
  );
});

afterEach(() => {
  for (const id of ALL) unregisterTerminal(id);
});

const git = (cwd: string, args: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=kolu-test", "-c", "user.email=test@kolu.dev", ...args],
    { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
  );

/** A repository whose `feature` branch lives in a linked worktree that has a
 *  `src/` subfolder — the layout the issue reproduces with. */
function repoWithWorktree(name: string): {
  repo: string;
  worktree: string;
  src: string;
} {
  const repo = path.join(root, name);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  git(repo, ["init", "-b", "main", "."]);
  fs.writeFileSync(path.join(repo, "src", "app.js"), "hi\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "init"]);
  const worktree = path.join(repo, ".worktrees", "feature");
  git(repo, ["worktree", "add", worktree, "-b", "feature"]);
  return { repo, worktree, src: path.join(worktree, "src") };
}

const branchExists = (repo: string): boolean => {
  try {
    git(repo, ["rev-parse", "--verify", "refs/heads/feature"]);
    return true;
  } catch {
    return false;
  }
};

function gitProcedures() {
  const deps = buildPadiSurfaceDeps({
    endpoint: fakeEndpoint,
    log: stubLog,
    diagnostics: testDiagnostics,
    startedAt: 0,
    commit: "",
    lifetime: { kind: "forever" },
    stateRoot: path.join(root, "state-root"),
  });
  const procedures = deps.procedures?.git;
  if (!procedures?.worktreeRemove || !procedures.worktreeTerminals)
    throw new Error("padi deps must serve git.worktreeRemove and Terminals");
  return procedures;
}

/** Ask for the removal; the declared failure, or `undefined` when it went. */
async function remove(worktreeRoot: string): Promise<unknown> {
  const member = gitProcedures().worktreeRemove as (a: {
    input: { worktreeRoot: string };
  }) => Effect.Effect<void, unknown>;
  return Effect.runPromise(
    member({ input: { worktreeRoot } }).pipe(
      Effect.as(undefined),
      Effect.catch((e) => Effect.succeed(e)),
    ),
  );
}

async function terminalsIn(worktreeRoot: string): Promise<readonly string[]> {
  const member = gitProcedures().worktreeTerminals as (a: {
    input: { worktreeRoot: string };
  }) => Effect.Effect<{ ids: readonly string[] }, unknown>;
  const { ids } = await Effect.runPromise(member({ input: { worktreeRoot } }));
  return ids;
}

/** The refusal, with how many terminals kept the worktree. */
function expectKept(answer: unknown, terminals: number): void {
  if (!(answer instanceof WorktreeInUse))
    throw new Error(`expected WorktreeInUse, got ${String(answer)}`);
  expect(answer.terminals).toBe(terminals);
}

describe("git.worktreeRemove, over a real repository", () => {
  for (const [id, arm] of [
    [ACTIVE, "active"],
    [SLEEPING, "sleeping"],
    [PARKED, "parked"],
  ] as const)
    it(`keeps the worktree for a ${arm.toUpperCase()} terminal in a subfolder`, async () => {
      const { repo, worktree, src } = repoWithWorktree(`sub-${arm}`);
      registerTerminalIn(id, src, arm);

      expectKept(await remove(worktree), 1);
      expect(fs.existsSync(src)).toBe(true);
      expect(branchExists(repo)).toBe(true);
    });

  it("keeps the worktree for a terminal inside a repository nested in it", async () => {
    // The nested repository has its own `repoRoot`, so comparing git facts
    // could never see it; the folder is what is in use.
    const { worktree } = repoWithWorktree("nested");
    const nested = path.join(worktree, "vendor", "lib");
    fs.mkdirSync(nested, { recursive: true });
    git(nested, ["init", "-b", "main", "."]);
    registerTerminalIn(ACTIVE, nested, "active");

    expectKept(await remove(worktree), 1);
    expect(fs.existsSync(nested)).toBe(true);
  });

  it("keeps the worktree for a terminal whose folder is spelled through a link", async () => {
    const { worktree, src } = repoWithWorktree("linked");
    const link = path.join(root, "linked-src");
    fs.symlinkSync(src, link);
    registerTerminalIn(SLEEPING, link, "sleeping");

    expectKept(await remove(worktree), 1);
    expect(fs.existsSync(src)).toBe(true);
  });

  it("keeps the worktree when the removal is asked through a link to it", async () => {
    // The folder checked and the folder removed are one value: the real path.
    const { repo, worktree, src } = repoWithWorktree("asked-via-link");
    const link = path.join(root, "link-to-worktree");
    fs.symlinkSync(worktree, link);
    registerTerminalIn(ACTIVE, src, "active");

    expectKept(await remove(link), 1);
    expect(fs.existsSync(src)).toBe(true);
    expect(branchExists(repo)).toBe(true);
  });

  it("answers FileGone for a folder that is gone, and never asks git", async () => {
    // The worktree's folder vanished but git still lists it: a git that was
    // asked would prune that entry (or fail in its own words). The host says
    // so itself and changes nothing.
    const { repo, worktree } = repoWithWorktree("gone");
    fs.rmSync(worktree, { recursive: true, force: true });

    const answer = await remove(worktree);
    if (!(answer instanceof FileGone))
      throw new Error(`expected FileGone, got ${String(answer)}`);
    expect(answer.path).toBe(worktree);
    expect(git(repo, ["worktree", "list", "--porcelain"])).toContain(
      `worktree ${worktree}`,
    );
    expect(branchExists(repo)).toBe(true);
  });

  it("is not kept by a terminal outside the worktree, and takes the branch", async () => {
    const { repo, worktree } = repoWithWorktree("outside");
    // The main checkout's own `src/` — beside the worktree, not in it.
    registerTerminalIn(OUTSIDE, path.join(repo, "src"), "active");

    expect(await remove(worktree)).toBeUndefined();
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(repo)).toBe(false);
  });

  it("removes the worktree and its branch when no terminal is in it", async () => {
    const { repo, worktree } = repoWithWorktree("empty");

    expect(await remove(worktree)).toBeUndefined();
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(repo)).toBe(false);
  });
});

describe("git.worktreeTerminals, over a real repository", () => {
  it("lists exactly the terminals standing inside the worktree", async () => {
    const { repo, worktree, src } = repoWithWorktree("listing");
    registerTerminalIn(ACTIVE, worktree, "active");
    registerTerminalIn(SLEEPING, src, "sleeping");
    registerTerminalIn(PARKED, src, "parked");
    registerTerminalIn(OUTSIDE, repo, "active");

    expect([...(await terminalsIn(worktree))].sort()).toEqual(
      [ACTIVE, SLEEPING, PARKED].sort(),
    );
  });

  it("answers no terminals for a folder that is gone", async () => {
    registerTerminalIn(ACTIVE, root, "active");
    expect(await terminalsIn(path.join(root, "no-such-worktree"))).toEqual([]);
  });
});

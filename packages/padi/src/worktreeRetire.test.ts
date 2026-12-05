/**
 * `git.worktreeRetire`'s COMPOSITION — the one order that can lose nothing.
 *
 * `kolu-git` proves each git answer and `kolu-io` proves the process read;
 * what is left here is the order kolu's own action puts them in, against a
 * real repository: a terminal this host holds keeps the folder, a real
 * program standing in it keeps it, and a folder with neither goes.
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
  LOCAL_LOCATION,
} from "@kolu/padi-client/surface";
import type { TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import type { WorktreeRetireInput } from "kolu-git/schemas";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildPadiSurfaceDeps } from "./servePadi.ts";
import { fakeEndpoint, stubLog, testDiagnostics } from "./servePadi.testlib.ts";
import {
  type ActiveTerminalProcess,
  registerTerminal,
  unregisterTerminal,
} from "./terminal-registry.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let root: string;
const children: ChildProcess[] = [];

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-padi-retire-")),
  );
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  unregisterTerminal(ID);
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

function retire(input: WorktreeRetireInput) {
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
    | ((a: { input: WorktreeRetireInput }) => Promise<unknown>)
    | undefined;
  if (!member) throw new Error("padi deps must serve git.worktreeRetire");
  return member({ input });
}

function registerTerminalIn(cwd: string): void {
  const meta: AuthoredActiveTerminal = {
    state: "active",
    location: LOCAL_LOCATION,
    lastActivityAt: 1,
    promptedAt: null,
    themeName: "rose",
    intent: "",
  };
  const snapshot: TerminalSnapshot = {
    cwd,
    git: { kind: "none" },
    pr: { kind: "pending" },
    agent: null,
    foreground: null,
    ports: { status: "unknown" },
  };
  registerTerminal(ID, {
    info: { id: ID, pid: 1 },
    meta,
    snapshot,
    handle: {} as ActiveTerminalProcess["handle"],
  });
}

const pushed = (sha: string) => ({ kind: "commit" as const, sha });

describeDaemon("git.worktreeRetire, over a real repository", () => {
  it("keeps the folder while a terminal this host holds stands in it", async () => {
    const { repo, worktree } = repoWithWorktree("terminal-inside");
    registerTerminalIn(worktree);
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();

    expect(
      await retire({ repoPath: repo, branch: "feature", pushed: pushed(head) }),
    ).toEqual({ kind: "kept", why: { kind: "terminals", count: 1 } });
    expect(fs.existsSync(worktree)).toBe(true);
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

    expect(
      await retire({ repoPath: repo, branch: "feature", pushed: pushed(head) }),
    ).toEqual({ kind: "kept", why: { kind: "processes", count: 1 } });
    expect(fs.existsSync(worktree)).toBe(true);
    child.kill("SIGKILL");
    await once(child, "exit");
  });

  it("removes a clean folder with nothing in it, and the branch", async () => {
    const { repo, worktree } = repoWithWorktree("goes");
    const head = git(worktree, ["rev-parse", "HEAD"]).trim();

    expect(
      await retire({ repoPath: repo, branch: "feature", pushed: pushed(head) }),
    ).toEqual({ kind: "removed", branch: "deleted" });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(() =>
      git(repo, ["rev-parse", "--verify", "refs/heads/feature"]),
    ).toThrow();
  });

  it("answers absent for a branch checked out nowhere", async () => {
    const { repo } = repoWithWorktree("absent");
    expect(
      await retire({
        repoPath: repo,
        branch: "not-checked-out",
        pushed: { kind: "unreported" },
      }),
    ).toEqual({ kind: "absent" });
  });
});

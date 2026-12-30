/**
 * What the composed repo-change pulse HEARS from a real repository, for the
 * axes whose absence no mocked count can show: a write to the shared `config`
 * and a remote-tracking ref that moved.
 *
 * `repo-change.test.ts` mocks every upstream, so it pins how many are
 * installed and never whether the right files are among them. This file runs
 * git against a real repo — with a local bare repository as `origin`, so no
 * network — and waits for the pulse.
 *
 * Every write here is one no OTHER axis hears: it leaves HEAD, HEAD's reflog,
 * the index and the working tree alone. That is what makes each case fail
 * without the axis it is about.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DIR_FILENAME_POLL_MS } from "kolu-io";
import type { Logger } from "kolu-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _settledSharedConfigWatchers } from "./config-watcher.ts";
import { SKIP_DARWIN_FSWATCH } from "./fs-watch-delivery.testlib.ts";
import { WATCHER_DEBOUNCE_MS } from "./git-dir.ts";
import {
  _settledRemoteRefsWatchers,
  listRemoteRefsWatcherRows,
  watchGitRemoteRefs,
} from "./remote-refs-watcher.ts";
import { subscribeRemoteChange, subscribeRepoChange } from "./repo-change.ts";
import { getStatus } from "./review.ts";
import { quiesce, sleep, waitFor } from "./working-tree-watcher.testlib.ts";
import { listWorkingTreeWatcherRows } from "./working-tree-watcher.ts";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

/** How long the pulse has to stay still before "nothing further" is a
 *  finding. A write is noticed, at the latest, one stat interval after it —
 *  the dir+filename watchers' level check beneath their event — and then
 *  passes two settle windows: the watcher's, and the composed pulse's. */
const QUIET_WINDOW_MS = DIR_FILENAME_POLL_MS + 2 * WATCHER_DEBOUNCE_MS;

let root: string;
const offs: Array<() => void> = [];

/** A repo with one commit on `main`, and an identity to commit with. */
function initRepo(name: string): string {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "a@b.c");
  git(repo, "config", "user.name", "a");
  fs.writeFileSync(path.join(repo, "kept.md"), "kept\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  return repo;
}

/** The remote side: a bare `origin.git` whose HEAD is `main`, and `upstream`,
 *  the checkout that pushes to it. `origin.git` starts with `main` and
 *  `feat`. */
function initOrigin(): { origin: string; upstream: string } {
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const upstream = initRepo("upstream");
  git(upstream, "remote", "add", "origin", origin);
  git(upstream, "branch", "feat");
  git(upstream, "push", "-q", "origin", "main", "feat");
  return { origin, upstream };
}

/** One more commit on the remote's `main`. */
function commitUpstream(upstream: string, text: string): void {
  fs.writeFileSync(path.join(upstream, "kept.md"), text);
  git(upstream, "commit", "-qam", text.trim());
  git(upstream, "push", "-q", "origin", "main");
}

/** A clone of `origin` — its remote-tracking refs fetched once already. */
function cloneRepo(origin: string, name: string): string {
  const repo = path.join(root, name);
  git(root, "clone", "-q", origin, repo);
  git(repo, "config", "user.email", "a@b.c");
  git(repo, "config", "user.name", "a");
  return repo;
}

/** Subscribe to `checkout`'s repo-change pulse and resolve once every axis is
 *  installed and whatever its install fired has landed, so the next pulse is
 *  caused by what the test does next. `gitDir` is the checkout's COMMON git
 *  dir, where the refs live. */
async function subscribed(
  checkout: string,
  gitDir: string,
  onPulse?: () => void,
): Promise<() => number> {
  let pulses = 0;
  offs.push(
    subscribeRepoChange(checkout, "test", () => {
      pulses += 1;
      onPulse?.();
    }),
  );
  expect(
    await waitFor(() =>
      listWorkingTreeWatcherRows().some(
        (r) => r.repoRoot === checkout && r.state.kind === "watching",
      ),
    ),
  ).toBe(true);
  await _settledSharedConfigWatchers();
  await _settledRemoteRefsWatchers();
  expect(
    await waitFor(() =>
      listRemoteRefsWatcherRows().some(
        (r) =>
          r.refsDir === path.join(gitDir, "refs") &&
          r.state.kind === "watching",
      ),
    ),
  ).toBe(true);
  await quiesce(() => pulses);
  return () => pulses;
}

/** Subscribe to `checkout`'s remote-change pulse and resolve once both its
 *  axes are installed and whatever their install fired has landed. */
async function subscribedRemote(
  checkout: string,
  gitDir: string,
): Promise<() => number> {
  let pulses = 0;
  offs.push(
    subscribeRemoteChange(checkout, "test", () => {
      pulses += 1;
    }),
  );
  await _settledSharedConfigWatchers();
  await _settledRemoteRefsWatchers();
  expect(
    await waitFor(() =>
      listRemoteRefsWatcherRows().some(
        (r) =>
          r.refsDir === path.join(gitDir, "refs") &&
          r.state.kind === "watching",
      ),
    ),
  ).toBe(true);
  await quiesce(() => pulses);
  return () => pulses;
}

/** Run `write` and answer whether the pulse reported it. */
async function pulsesAfter(
  pulses: () => number,
  write: () => void,
): Promise<boolean> {
  const before = pulses();
  write();
  return waitFor(() => pulses() > before);
}

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-repo-change-")),
  );
  const globalConfig = path.join(root, "gitconfig-global");
  fs.writeFileSync(globalConfig, "");
  vi.stubEnv("XDG_CONFIG_HOME", path.join(root, "xdg"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", path.dirname(root));
});

afterEach(() => {
  for (const off of offs.splice(0)) off();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(SKIP_DARWIN_FSWATCH)("repo-change delivery", () => {
  // A status in branch mode answers "no base" for a repo with no `origin` and
  // an error for one whose `origin` was never fetched. `git remote add` moves a
  // repo from the first to the second and writes `config` alone, so a pulse
  // deaf to `config` leaves the Code tab's Branch view on the first answer.
  it("a remote added to the repo is a change the pulse reports", async () => {
    const repo = initRepo("repo");
    const pulses = await subscribed(repo, path.join(repo, ".git"));

    expect(
      await pulsesAfter(pulses, () =>
        git(
          repo,
          "remote",
          "add",
          "origin",
          "https://example.invalid/repo.git",
        ),
      ),
    ).toBe(true);
  }, 30_000);

  // The state the Branch view's "No base branch found" error describes: an
  // `origin` that was never fetched, so there is no `refs/remotes/` at all.
  // The fetch the error asks for creates it, and that must be heard.
  it("a first fetch, which creates refs/remotes, pulses", async () => {
    const { origin } = initOrigin();
    const repo = initRepo("repo");
    git(repo, "remote", "add", "origin", origin);
    expect(fs.existsSync(path.join(repo, ".git", "refs", "remotes"))).toBe(
      false,
    );
    const pulses = await subscribed(repo, path.join(repo, ".git"));

    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
  }, 30_000);

  // The remote's folder was created by the first fetch, AFTER the watch
  // started: a later fetch writes inside a folder the watch must have
  // followed into.
  it("a later fetch, after the remote gained a commit, pulses", async () => {
    const { origin, upstream } = initOrigin();
    const repo = initRepo("repo");
    git(repo, "remote", "add", "origin", origin);
    const pulses = await subscribed(repo, path.join(repo, ".git"));
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
    await quiesce(pulses);

    commitUpstream(upstream, "two\n");
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
  }, 30_000);

  // `refs/remotes/origin/HEAD` is how the default branch is found. The
  // delete first makes `--auto` a real write on every git version: a fetch
  // may or may not have set the head already.
  it("git remote set-head origin --auto pulses", async () => {
    const { origin } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const pulses = await subscribed(repo, path.join(repo, ".git"));
    expect(
      await pulsesAfter(pulses, () =>
        git(repo, "remote", "set-head", "origin", "--delete"),
      ),
    ).toBe(true);
    await quiesce(pulses);

    expect(
      await pulsesAfter(pulses, () =>
        git(repo, "remote", "set-head", "origin", "--auto"),
      ),
    ).toBe(true);
  }, 30_000);

  // Packing moves refs out of `refs/` into the `packed-refs` file. In a
  // clone the remote-tracking branches are packed already, so `pack-refs`
  // here writes `packed-refs` and nothing under `refs/remotes/`: the first
  // pulse is the packed file's alone. The fetch after it writes a loose ref
  // again.
  it("a fetch after git pack-refs --all pulses", async () => {
    const { origin, upstream } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const pulses = await subscribed(repo, path.join(repo, ".git"));
    expect(
      await pulsesAfter(pulses, () => git(repo, "pack-refs", "--all")),
    ).toBe(true);
    await quiesce(pulses);

    commitUpstream(upstream, "two\n");
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
  }, 30_000);

  // A branch deleted on the remote, pruned here: its ref exists only as a
  // line of `packed-refs`. (`git branch -dr` would not show this axis: it
  // rewrites `config` too, which the config axis hears.)
  it("a prune that deletes a packed remote ref pulses", async () => {
    const { origin, upstream } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    git(repo, "pack-refs", "--all");
    expect(
      fs.existsSync(
        path.join(repo, ".git", "refs", "remotes", "origin", "feat"),
      ),
    ).toBe(false);
    const pulses = await subscribed(repo, path.join(repo, ".git"));

    git(upstream, "push", "-q", "origin", "--delete", "feat");
    expect(
      await pulsesAfter(pulses, () => git(repo, "fetch", "-q", "--prune")),
    ).toBe(true);
    expect(
      execFileSync("git", ["for-each-ref", "refs/remotes/origin/feat"], {
        cwd: repo,
        encoding: "utf-8",
      }),
    ).toBe("");
  }, 30_000);

  // The refs are the repository's, not a checkout's: every other git-dir axis
  // watches the worktree's own git dir, which a fetch in the main checkout
  // never writes.
  it("a fetch in the main checkout pulses a subscriber on a linked worktree", async () => {
    const { origin, upstream } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const worktree = path.join(root, "linked");
    git(repo, "worktree", "add", "-q", "-b", "linked", worktree);
    const gitDir = path.join(repo, ".git");
    const mainPulses = await subscribed(repo, gitDir);
    const pulses = await subscribed(worktree, gitDir);
    await quiesce(mainPulses);

    commitUpstream(upstream, "two\n");
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
    // And one subscription serves the two checkouts.
    expect(
      listRemoteRefsWatcherRows().filter(
        (r) => r.refsDir === path.join(gitDir, "refs"),
      ),
    ).toHaveLength(1);
  }, 30_000);

  // The attach tick tells a consumer to read again once the watch is live. It
  // has no burst to settle, and the composed pulse settles it anyway — so it
  // fires in the turn the watch goes live, as the single-file axes' does, and
  // lands in the pulse their ticks have already started. Sent through the
  // watcher's own 150 ms window it arrived as that pulse was due: in a large
  // clone, 1 open in 15 had a third pulse, a round of every Code view read
  // that answered nothing.
  //
  // "The turn the watch goes live" is the turn its `installed` line is
  // logged: the owner is told of the attach right after it.
  it("the loose refs' attach tick fires in the turn the watch goes live", async () => {
    const repo = initRepo("repo");
    let goingLive = false;
    let tickedGoingLive = false;
    const { promise: live, resolve: wentLive } = Promise.withResolvers<void>();
    const log = {
      info: (_fields: unknown, msg: string) => {
        if (msg !== "git: remote-refs watcher installed") return;
        goingLive = true;
        queueMicrotask(() => {
          goingLive = false;
          wentLive();
        });
      },
      error: () => {},
      warn: () => {},
      debug: () => {},
    } as unknown as Logger;
    offs.push(
      watchGitRemoteRefs(
        repo,
        "test",
        () => {
          if (goingLive) tickedGoingLive = true;
        },
        log,
      ),
    );

    await live;
    expect(tickedGoingLive).toBe(true);
  }, 30_000);

  // THE REMOTE-CHANGE PULSE — what a pull request's lookup listens to. A pull
  // request moves when something is pushed or fetched, or the remote settings
  // change; a file save, a stage or a commit cannot move it.
  it("the remote-change pulse hears a fetch that moved a remote-tracking ref", async () => {
    const { origin, upstream } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const pulses = await subscribedRemote(repo, path.join(repo, ".git"));

    commitUpstream(upstream, "two\n");
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
  }, 30_000);

  // A PUSH moves the remote-tracking ref of the branch it pushed, here and
  // nowhere else in this repository. The commit is made first, so the pulse
  // is the push's alone.
  it("the remote-change pulse hears a git push", async () => {
    const { origin } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    fs.writeFileSync(path.join(repo, "kept.md"), "pushed\n");
    git(repo, "commit", "-qam", "pushed");
    const pulses = await subscribedRemote(repo, path.join(repo, ".git"));

    expect(
      await pulsesAfter(pulses, () =>
        git(repo, "push", "-q", "origin", "main"),
      ),
    ).toBe(true);
  }, 30_000);

  it("the remote-change pulse hears a config write", async () => {
    const { origin } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const pulses = await subscribedRemote(repo, path.join(repo, ".git"));

    expect(
      await pulsesAfter(pulses, () =>
        git(repo, "remote", "set-url", "origin", `${origin}/`),
      ),
    ).toBe(true);
  }, 30_000);

  it("the remote-change pulse stays still through a file save, a git add and a commit", async () => {
    const { origin } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    const pulses = await subscribedRemote(repo, path.join(repo, ".git"));
    // The install's own attach pulse has landed; nothing after it may.
    const settled = pulses();

    fs.writeFileSync(path.join(repo, "kept.md"), "saved\n");
    await sleep(QUIET_WINDOW_MS);
    expect(pulses()).toBe(settled);

    git(repo, "add", "kept.md");
    await sleep(QUIET_WINDOW_MS);
    expect(pulses()).toBe(settled);

    git(repo, "commit", "-qm", "saved");
    await sleep(QUIET_WINDOW_MS);
    expect(pulses()).toBe(settled);
  }, 30_000);

  // The pulse drives reads, and a read must not be a write the pulse hears:
  // that would be a loop with no git command running. A fetch pulses, each
  // pulse reads the status in branch mode as the Code tab does, and once
  // every pulse's read has landed the pulse stays still. Nothing happening
  // can only be seen over a window: `QUIET_WINDOW_MS`.
  it("a branch-mode read driven by a pulse causes no further pulse", async () => {
    const { origin, upstream } = initOrigin();
    const repo = cloneRepo(origin, "repo");
    let reads = 0;
    const pulses = await subscribed(repo, path.join(repo, ".git"), () => {
      void getStatus(repo, "branch").then(() => {
        reads += 1;
      });
    });
    expect(await waitFor(() => reads > 0)).toBe(true);
    await quiesce(() => pulses() + reads);
    const readsBefore = reads;

    commitUpstream(upstream, "two\n");
    expect(await pulsesAfter(pulses, () => git(repo, "fetch", "-q"))).toBe(
      true,
    );
    // One read per pulse, so the reads have caught up when there are as many.
    expect(await waitFor(() => reads > readsBefore && reads === pulses())).toBe(
      true,
    );
    const settled = pulses();
    await sleep(QUIET_WINDOW_MS);
    expect(pulses()).toBe(settled);
  }, 30_000);
});

/**
 * What the composed repo-change pulse HEARS from a real repository, for the
 * one axis whose absence no mocked count can show: a write to the shared
 * `config`.
 *
 * `repo-change.test.ts` mocks every upstream, so it pins how many are
 * installed and never whether the right files are among them. This file runs
 * git against a real repo and waits for the pulse.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _settledSharedConfigWatchers } from "./config-watcher.ts";
import { SKIP_DARWIN_FSWATCH } from "./fs-watch-delivery.testlib.ts";
import { subscribeRepoChange } from "./repo-change.ts";
import { quiesce, waitFor } from "./working-tree-watcher.testlib.ts";
import { listWorkingTreeWatcherRows } from "./working-tree-watcher.ts";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

let root: string;
const offs: Array<() => void> = [];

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
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "a@b.c");
    git(repo, "config", "user.name", "a");
    fs.writeFileSync(path.join(repo, "kept.md"), "kept\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");

    let pulses = 0;
    offs.push(
      subscribeRepoChange(repo, "test", () => {
        pulses += 1;
      }),
    );
    // Every upstream is installed, and whatever its install fired has landed,
    // before the write this test is about.
    expect(
      await waitFor(() =>
        listWorkingTreeWatcherRows().some(
          (r) => r.repoRoot === repo && r.state.kind === "watching",
        ),
      ),
    ).toBe(true);
    await _settledSharedConfigWatchers();
    await quiesce(() => pulses);
    const before = pulses;

    git(repo, "remote", "add", "origin", "https://example.invalid/repo.git");

    expect(await waitFor(() => pulses > before)).toBe(true);
  }, 30_000);
});

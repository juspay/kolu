/**
 * THE CAREFUL REMOVAL, against real repositories.
 *
 * A merged work's folder goes only when nothing in it could be lost: not the
 * main checkout, no modified/staged/untracked file (ignored ones, `.waterfall/`
 * among them, are not changes), and nothing unpushed. Every case below is one
 * row of the git behaviour kolu relies on, proven rather than assumed — git
 * does NOT check for unpushed commits, and a squash merge defeats `git branch
 * -d`, which is why the branch is deleted by compare-and-delete at the checked
 * sha instead.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SimpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorktreePushed } from "./schemas.ts";
import { testGit } from "./testGit.ts";
import { worktreeCheck, worktreeRemove, worktreeRetire } from "./worktree.ts";

let tmpDir: string;

beforeAll(() => {
  // realpath: git answers canonical paths, and macOS's /tmp is a symlink.
  tmpDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-git-retire-test-")),
  );
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A repository on `main` with one commit and a `feature` branch. */
interface Repo {
  readonly dir: string;
  readonly git: SimpleGit;
}

async function repo(name: string): Promise<Repo> {
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const git = testGit(dir);
  await git.init();
  await git.checkoutLocalBranch("main");
  fs.writeFileSync(path.join(dir, "README"), "hello\n");
  await git.add("README");
  await git.commit("first");
  await git.branch(["feature"]);
  return { dir, git };
}

/** The `feature` branch checked out in a linked worktree, as a work's folder. */
async function linked(dir: string, name = "feature"): Promise<string> {
  const worktree = path.join(dir, ".worktrees", name);
  await testGit(dir).raw(["worktree", "add", worktree, name]);
  return worktree;
}

const headOf = async (dir: string): Promise<string> =>
  (await testGit(dir).raw(["rev-parse", "HEAD"])).trim();

const branchExists = async (dir: string, branch: string): Promise<boolean> =>
  testGit(dir)
    .raw(["rev-parse", "--verify", `refs/heads/${branch}`])
    .then(
      () => true,
      () => false,
    );

/** The branch "pushed": its tip is the merged pull request's head. */
const pushedAt = (sha: string): WorktreePushed => ({ kind: "commit", sha });

describe("worktreeCheck", () => {
  it("answers clean for a checked-out branch with nothing changed and its head merged", async () => {
    const { dir } = await repo("clean");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    // No remote-tracking refs at all, so only the merged head can make it
    // pushed — the squash-merge case, where rev-list would say otherwise.
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "clean",
      path: worktree,
      head,
    });
  });

  it("answers absent for a branch checked out nowhere", async () => {
    const { dir } = await repo("absent");
    expect(await worktreeCheck(dir, "feature", { kind: "unreported" })).toEqual(
      { kind: "absent" },
    );
  });

  it("answers main-checkout for the repository's own folder", async () => {
    const { dir } = await repo("main");
    expect(await worktreeCheck(dir, "main", { kind: "unreported" })).toEqual({
      kind: "kept",
      why: { kind: "main-checkout" },
    });
  });

  it("keeps a tree whose only leftovers are ignored, `.waterfall/` included", async () => {
    const { dir } = await repo("ignored-only");
    const worktree = await linked(dir);
    fs.writeFileSync(path.join(worktree, ".gitignore"), "build/\n");
    await testGit(worktree).add(".gitignore");
    await testGit(worktree).commit("ignore the build");
    fs.mkdirSync(path.join(worktree, "build"), { recursive: true });
    fs.writeFileSync(path.join(worktree, "build", "out.js"), "x\n");
    fs.mkdirSync(path.join(worktree, ".waterfall"), { recursive: true });
    fs.writeFileSync(
      path.join(worktree, ".waterfall", "plan.md"),
      "the plan\n",
    );
    // The waterfall's own exclusion, as the Conductor's script sets it up:
    // `git rev-parse --git-path info/exclude` names the shared git dir's file,
    // which a linked worktree does not own.
    const exclude = path.resolve(
      worktree,
      (
        await testGit(worktree).raw(["rev-parse", "--git-path", "info/exclude"])
      ).trim(),
    );
    fs.appendFileSync(exclude, ".waterfall/\n");

    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "clean",
      path: worktree,
      head,
    });
  });

  it("counts an untracked file as a change", async () => {
    const { dir } = await repo("untracked");
    const worktree = await linked(dir);
    fs.writeFileSync(path.join(worktree, "left-behind.txt"), "x\n");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
  });

  it("sees an untracked file even when the repo hides untracked files", async () => {
    // The person's own `status.showUntrackedFiles=no` must not decide whether
    // a file is lost: kolu's check is the only gate before git deletes the
    // folder.
    const { dir, git } = await repo("hidden-untracked");
    const worktree = await linked(dir);
    await git.raw(["config", "status.showUntrackedFiles", "no"]);
    fs.writeFileSync(path.join(worktree, "left-behind.txt"), "x\n");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("keeps a folder holding a skip-worktree file, modified or not", async () => {
    // `skip-worktree` hides a path from `status` BY DESIGN, so the status
    // alone would call this folder clean and git would delete the edit.
    const { dir } = await repo("skip-worktree");
    const worktree = await linked(dir);
    await testGit(worktree).raw(["update-index", "--skip-worktree", "README"]);
    fs.writeFileSync(path.join(worktree, "README"), "edited but hidden\n");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("keeps a folder holding an assume-unchanged file, modified or not", async () => {
    const { dir } = await repo("assume-unchanged");
    const worktree = await linked(dir);
    await testGit(worktree).raw([
      "update-index",
      "--assume-unchanged",
      "README",
    ]);
    fs.writeFileSync(path.join(worktree, "README"), "edited but assumed\n");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it("reads a listing larger than execFile's 1 MiB default without failing", async () => {
    // A warehouse checkout's `ls-files -v` and `status` outputs pass 1 MiB.
    // The default buffer rejects there, and the rejection would keep EVERY
    // merged work as "its machine did not answer" — so both reads are
    // unbounded. The index carries the bulk: 26,000 staged paths are over the
    // limit and need no files on disk.
    const FILES = 26_000;
    const { dir } = await repo("large-listing");
    const worktree = await linked(dir);
    const blob = (
      await testGit(worktree).raw(["rev-parse", "HEAD:README"])
    ).trim();
    const rows = Array.from(
      { length: FILES },
      (_, at) =>
        `100644 ${blob} 0\ttiny/${String(at).padStart(5, "0")}-file-with-a-name-long-enough.txt\n`,
    ).join("");
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: worktree,
      input: rows,
      encoding: "utf-8",
    });
    const head = await headOf(worktree);

    const answer = await worktreeCheck(dir, "feature", pushedAt(head));
    expect(answer.kind).toBe("kept");
    if (answer.kind !== "kept" || answer.why.kind !== "changes")
      throw new Error(
        `expected a big change count, got ${JSON.stringify(answer)}`,
      );
    expect(answer.why.count).toBe(FILES);
  });

  it("counts a modified file as a change", async () => {
    const { dir } = await repo("modified");
    const worktree = await linked(dir);
    fs.writeFileSync(path.join(worktree, "README"), "changed\n");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
  });

  it("counts a staged file as a change", async () => {
    const { dir } = await repo("staged");
    const worktree = await linked(dir);
    fs.writeFileSync(path.join(worktree, "staged.txt"), "x\n");
    await testGit(worktree).add("staged.txt");
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "kept",
      why: { kind: "changes", count: 1 },
    });
  });

  it("keeps commits the remotes do not have", async () => {
    const { dir } = await repo("unpushed");
    const worktree = await linked(dir);
    await testGit(worktree).raw(["commit", "--allow-empty", "-m", "only here"]);
    expect(await worktreeCheck(dir, "feature", { kind: "unreported" })).toEqual(
      {
        kind: "kept",
        why: { kind: "unpushed", count: 2 },
      },
    );
  });

  it("takes a tracked remote ref as pushed — the squash merge's answer", async () => {
    const { dir, git } = await repo("squash");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    // A squash merge puts a DIFFERENT commit on main, and the branch itself
    // was pushed before that: its remote ref still holds the real head.
    await git.raw(["update-ref", "refs/remotes/origin/feature", head]);
    await git.checkout("main");
    fs.writeFileSync(path.join(dir, "squashed"), "one commit\n");
    await git.add("squashed");
    await git.commit("squashed the feature");
    const squash = await headOf(dir);
    expect(await worktreeCheck(dir, "feature", pushedAt(squash))).toMatchObject(
      { kind: "clean" },
    );
  });

  it("takes a merged head the branch sits on, even when no remote ref survived", async () => {
    const { dir } = await repo("pruned");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    expect(await worktreeCheck(dir, "feature", pushedAt(head))).toEqual({
      kind: "clean",
      path: worktree,
      head,
    });
  });

  it("takes HEAD as pushed when HEAD is an ancestor of the merged head", async () => {
    const { dir, git } = await repo("ancestor");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    // A commit that carries the work's head beneath it — the merge commit a
    // forge answers with.
    await git.checkout("main");
    await git.raw(["checkout", "-b", "merged-with-extra", head]);
    await git.raw(["commit", "--allow-empty", "-m", "the merge"]);
    const merged = await headOf(dir);
    expect(await worktreeCheck(dir, "feature", pushedAt(merged))).toEqual({
      kind: "clean",
      path: worktree,
      head,
    });
  });

  it("does not conclude anything from a merged head git lacks", async () => {
    const { dir, git } = await repo("missing-head");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    await git.raw(["update-ref", "refs/remotes/origin/feature", head]);
    // The dash of hex a forge may answer with that this clone never fetched:
    // git exits 128, and that proves nothing — the remote ref does.
    expect(
      await worktreeCheck(dir, "feature", pushedAt("f".repeat(40))),
    ).toMatchObject({ kind: "clean" });
  });
});

describe("worktreeRetire", () => {
  it("removes a clean worktree and deletes the branch at the checked sha", async () => {
    const { dir, git } = await repo("retire");
    const worktree = await linked(dir);
    await git.raw(["config", `branch.feature.remote`, "origin"]);
    const check = await worktreeCheck(
      dir,
      "feature",
      pushedAt(await headOf(worktree)),
    );
    if (check.kind !== "clean") throw new Error("expected a clean worktree");

    expect(await worktreeRetire(dir, "feature", check)).toEqual({
      kind: "removed",
      branch: "deleted",
    });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(await branchExists(dir, "feature")).toBe(false);
    // The deleted branch leaves no config section behind.
    expect(
      fs.readFileSync(path.join(dir, ".git", "config"), "utf8"),
    ).not.toContain('[branch "feature"]');
  });

  it("keeps the branch when it no longer points at the checked sha", async () => {
    const { dir, git } = await repo("branch-moved");
    const worktree = await linked(dir);
    // A commit of the branch's own, so its tip is NOT the main checkout's.
    await testGit(worktree).raw(["commit", "--allow-empty", "-m", "the work"]);
    const featureHead = await headOf(worktree);
    await git.raw(["update-ref", "refs/remotes/origin/feature", featureHead]);
    const staleHead = await headOf(dir);
    const check = await worktreeCheck(dir, "feature", {
      kind: "unreported",
    });
    if (check.kind !== "clean") throw new Error("expected a clean worktree");

    // A compare-and-delete: the caller's snapshot is stale, so nothing is
    // deleted — the folder still goes, because THAT part was clean.
    expect(
      await worktreeRetire(dir, "feature", {
        path: check.path,
        head: staleHead,
      }),
    ).toEqual({ kind: "removed", branch: "kept" });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(await branchExists(dir, "feature")).toBe(true);
  });

  it("refuses a locked worktree, with git's own words", async () => {
    const { dir, git } = await repo("locked");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    await git.raw(["worktree", "lock", worktree]);

    const answer = await worktreeRetire(dir, "feature", {
      path: worktree,
      head,
    });
    expect(answer.kind).toBe("kept");
    if (answer.kind !== "kept") throw new Error("unreachable");
    expect(answer.why.kind).toBe("git-refused");
    if (answer.why.kind !== "git-refused") throw new Error("unreachable");
    expect(answer.why.words).toMatch(/locked/);
    expect(await branchExists(dir, "feature")).toBe(true);
  });

  it("answers removed when only the branch's config section could not be dropped", async () => {
    // AFTER THE FOLDER IS GONE the answer is `removed`: a leftover
    // `branch.<name>` section is a nuisance, not a failed removal. A held
    // config lock makes the drop fail for real.
    const { dir, git } = await repo("config-locked");
    const worktree = await linked(dir);
    await git.raw(["config", "branch.feature.remote", "origin"]);
    const head = await headOf(worktree);
    const lock = path.join(dir, ".git", "config.lock");
    fs.writeFileSync(lock, "");

    try {
      expect(
        await worktreeRetire(dir, "feature", { path: worktree, head }),
      ).toEqual({ kind: "removed", branch: "deleted" });
    } finally {
      fs.rmSync(lock, { force: true });
    }
    expect(fs.existsSync(worktree)).toBe(false);
    expect(await branchExists(dir, "feature")).toBe(false);
  });

  it("refuses a worktree with an untracked file, never forcing it", async () => {
    const { dir } = await repo("refused");
    const worktree = await linked(dir);
    const head = await headOf(worktree);
    fs.writeFileSync(path.join(worktree, "untracked.txt"), "x\n");

    const answer = await worktreeRetire(dir, "feature", {
      path: worktree,
      head,
    });
    expect(answer.kind).toBe("kept");
    expect(fs.existsSync(worktree)).toBe(true);
    expect(await branchExists(dir, "feature")).toBe(true);
  });
});

describe("worktreeRemove", () => {
  it("removes the worktree and its branch, given the worktree's top folder", async () => {
    const { dir } = await repo("remove-root");
    const worktree = await linked(dir);
    fs.mkdirSync(path.join(worktree, "src"));
    fs.writeFileSync(path.join(worktree, "src", "notes.txt"), "my work\n");

    expect(await worktreeRemove(worktree)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(await branchExists(dir, "feature")).toBe(false);
  });

  it("fails with git's words given a subfolder, and removes nothing", async () => {
    const { dir } = await repo("remove-sub");
    const worktree = await linked(dir);
    const src = path.join(worktree, "src");
    fs.mkdirSync(src);

    const answer = await worktreeRemove(src);
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error).toEqual({
      code: "GIT_FAILED",
      message: expect.stringContaining("is not a working tree"),
    });
    expect(fs.existsSync(src)).toBe(true);
    expect(await branchExists(dir, "feature")).toBe(true);
  });
});

describe("worktreeRemove — a relative name", () => {
  it("removes nothing, even when it is the unique tail of a worktree's path", async () => {
    // git matches a relative `<worktree>` by the tail of a worktree's path, so
    // `feature` could name `.worktrees/feature` from wherever git runs.
    const { dir } = await repo("remove-relative");
    const worktree = await linked(dir);

    for (const name of ["feature", path.join(".worktrees", "feature")]) {
      const answer = await worktreeRemove(name);
      expect(answer.ok).toBe(false);
      if (answer.ok) return;
      expect(answer.error).toEqual({
        code: "GIT_FAILED",
        message: expect.stringContaining("absolute path"),
      });
    }
    expect(fs.existsSync(worktree)).toBe(true);
    expect(await branchExists(dir, "feature")).toBe(true);
  });
});

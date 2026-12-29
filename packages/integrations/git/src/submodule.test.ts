/**
 * A SUBMODULE IS A REPOSITORY OF ITS OWN, against real repositories.
 *
 * Its git dir lives in the parent project (`super/.git/modules/vendor/lib`),
 * so a root read off that path names a folder inside the parent's `.git` —
 * and git, asked there, answers for the PARENT. These pin that everything
 * kolu does from a submodule happens to the submodule.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { branchCheckout } from "./branch-checkout.ts";
import { resolveGitInfo } from "./resolve.ts";
import { testGit } from "./testGit.ts";
import { worktreeCheck, worktreeCreate, worktreeRemove } from "./worktree.ts";

let tmpDir: string;
/** The parent project's checkout. */
let parent: string;
/** The submodule's checkout, `<parent>/vendor/lib`. */
let submodule: string;

/** A repository on `main` with one file named after it, pushed to a bare
 *  `origin`. Answers its checkout. */
async function repo(name: string): Promise<string> {
  const bare = path.join(tmpDir, `${name}.git`);
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(dir);
  await testGit(tmpDir).raw(["init", "--bare", "-b", "main", bare]);
  const git = testGit(dir);
  await git.raw(["init", "-b", "main"]);
  fs.writeFileSync(path.join(dir, `${name}.txt`), name);
  await git.add(".");
  await git.commit("first");
  await git.raw(["remote", "add", "origin", bare]);
  await git.raw(["push", "origin", "main"]);
  return dir;
}

beforeEach(async () => {
  // realpath: git answers canonical paths, and macOS's /tmp is a symlink.
  tmpDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-git-submodule-test-")),
  );
  await repo("lib");
  parent = await repo("parent");
  submodule = path.join(parent, "vendor", "lib");
  // What `git submodule add` leaves on disk. The command itself refuses a
  // local path unless `protocol.file.allow` is set, which a test must not
  // depend on.
  const gitDir = path.join(parent, ".git", "modules", "vendor", "lib");
  fs.mkdirSync(path.dirname(gitDir), { recursive: true });
  await testGit(tmpDir).raw([
    "clone",
    `--separate-git-dir=${gitDir}`,
    path.join(tmpDir, "lib.git"),
    submodule,
  ]);
  await testGit(submodule).raw([
    "config",
    "core.worktree",
    path.relative(gitDir, submodule),
  ]);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("a terminal in a submodule", () => {
  it("is in the submodule's own checkout, not in a linked worktree", async () => {
    const result = await resolveGitInfo(submodule);
    expect(result).toMatchObject({
      ok: true,
      value: {
        repoRoot: submodule,
        mainRepoRoot: submodule,
        repoName: "lib",
        isWorktree: false,
      },
    });
  });

  it("finds the submodule's branch in its folder, as the main checkout", async () => {
    expect(await branchCheckout(submodule, "main")).toEqual({
      kind: "repository",
      root: submodule,
      checkout: { kind: "at", path: submodule },
    });
    expect(
      await worktreeCheck(submodule, "main", { kind: "unreported" }),
    ).toEqual({ kind: "kept", why: { kind: "main-checkout" } });
  });
});

describe("a worktree created from a submodule", () => {
  it("is a worktree of the submodule, in the submodule's folder", async () => {
    const created = await worktreeCreate(submodule, "feat");
    const worktree = path.join(submodule, ".worktrees", "feat");
    expect(created).toEqual({
      ok: true,
      value: { path: worktree, branch: "feat" },
    });
    expect(fs.existsSync(path.join(worktree, "lib.txt"))).toBe(true);
    expect(fs.existsSync(path.join(worktree, "parent.txt"))).toBe(false);
    // The parent project gained nothing.
    const parentBranches = await testGit(parent).branchLocal();
    expect(parentBranches.all).toEqual(["main"]);

    expect(await resolveGitInfo(worktree)).toMatchObject({
      ok: true,
      value: {
        repoRoot: worktree,
        mainRepoRoot: submodule,
        repoName: "lib",
        isWorktree: true,
      },
    });
  });

  it("still names the submodule when its settings are per worktree", async () => {
    // What `git sparse-checkout` turns on: `core.worktree` moves to the main
    // checkout's own config, which a linked worktree does not read.
    const created = await worktreeCreate(submodule, "feat");
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await testGit(submodule).raw(["sparse-checkout", "init"]);

    expect(await resolveGitInfo(created.value.path)).toMatchObject({
      ok: true,
      value: { mainRepoRoot: submodule, isWorktree: true },
    });
  });

  it("leaves the submodule's git status clean", async () => {
    expect((await worktreeCreate(submodule, "feat")).ok).toBe(true);

    expect(
      await testGit(submodule).raw([
        "status",
        "--porcelain",
        "--untracked-files=normal",
      ]),
    ).toBe("");
  });

  it("is removed without touching the submodule's own checkout", async () => {
    const created = await worktreeCreate(submodule, "feat");
    if (!created.ok) throw new Error(JSON.stringify(created.error));

    expect((await worktreeRemove(created.value.path)).ok).toBe(true);

    expect(fs.existsSync(created.value.path)).toBe(false);
    expect(fs.existsSync(path.join(submodule, "lib.txt"))).toBe(true);
    expect((await testGit(submodule).branchLocal()).all).toEqual(["main"]);
  });
});

it("a checkout with a separate git dir is its own main checkout", async () => {
  const dir = path.join(tmpDir, "separate");
  await testGit(tmpDir).raw([
    "clone",
    `--separate-git-dir=${path.join(tmpDir, "separate-git")}`,
    path.join(tmpDir, "lib.git"),
    dir,
  ]);
  expect(await resolveGitInfo(dir)).toMatchObject({
    ok: true,
    value: {
      repoRoot: dir,
      mainRepoRoot: dir,
      repoName: "separate",
      isWorktree: false,
    },
  });
});

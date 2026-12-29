/**
 * THE REPOSITORY'S ROOT, in every layout git allows, against real
 * repositories.
 *
 * kolu runs git at a repository's root to create, list and remove its
 * worktrees, so a root git does not agree with is another repository's.
 * Each layout is asked from every place a terminal can stand, and every
 * answer is held to the invariant: git, asked at the root, names the same
 * shared git dir as git asked where the terminal is.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backgroundGit } from "./background.ts";
import { branchCheckout } from "./branch-checkout.ts";
import { resolveGitCommonDir } from "./git-dir.ts";
import {
  isRepositoryTop,
  repositoryRootOf,
  resolveGitInfo,
} from "./resolve.ts";
import { testGit } from "./testGit.ts";
import { worktreeCreate, worktreeRemove } from "./worktree.ts";

let tmpDir: string;
/** A repository on `main` with one commit: every layout's `origin`. */
let seed: string;

beforeAll(async () => {
  // realpath: git answers canonical paths, and macOS's /tmp is a symlink.
  tmpDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kolu-git-root-test-")),
  );
  seed = path.join(tmpDir, "seed");
  fs.mkdirSync(seed);
  const git = testGit(seed);
  await git.raw(["init", "-b", "main"]);
  fs.writeFileSync(path.join(seed, "seed.txt"), "seed");
  await git.add(".");
  await git.commit("first");
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A fresh folder of its own for one layout, so no layout sits inside
 *  another's repository. */
function fresh(name: string): string {
  return fs.mkdtempSync(path.join(tmpDir, `${name}-`));
}

async function clone(to: string, ...flags: string[]): Promise<void> {
  await testGit(tmpDir).raw(["clone", ...flags, seed, to]);
}

/** A bare clone that can fetch: `git clone --bare` writes no fetch refspec,
 *  and `worktreeCreate` branches from `origin/<default>`. */
async function bareClone(to: string): Promise<void> {
  await clone(to, "--bare");
  await testGit(to).raw([
    "config",
    "remote.origin.fetch",
    "+refs/heads/*:refs/remotes/origin/*",
  ]);
}

async function addWorktree(
  from: string,
  at: string,
  branch: string,
): Promise<void> {
  await testGit(from).raw(["worktree", "add", "-b", branch, at, "main"]);
}

/** A repository with one commit whose git dir is `gitDir`, not a `.git` in
 *  the checkout (`git init --separate-git-dir`). */
async function separateGitDir(checkout: string, gitDir: string): Promise<void> {
  await testGit(tmpDir).raw([
    "init",
    "-b",
    "main",
    `--separate-git-dir=${gitDir}`,
    checkout,
  ]);
  const git = testGit(checkout);
  fs.writeFileSync(path.join(checkout, "c.txt"), "c");
  await git.add("c.txt");
  await git.commit("first");
}

/** A submodule's checkout at `<parent>/vendor/lib` whose git dir lives in
 *  `gitDirHome/modules/vendor/lib`, as `git submodule add` leaves it. The
 *  command itself refuses a local path unless `protocol.file.allow` is set,
 *  which a test must not depend on. */
async function submoduleIn(
  parent: string,
  gitDirHome: string,
): Promise<{ submodule: string; gitDir: string }> {
  const submodule = path.join(parent, "vendor", "lib");
  const gitDir = path.join(gitDirHome, "modules", "vendor", "lib");
  fs.mkdirSync(path.dirname(gitDir), { recursive: true });
  await clone(submodule, `--separate-git-dir=${gitDir}`);
  await testGit(submodule).raw([
    "config",
    "core.worktree",
    path.relative(gitDir, submodule),
  ]);
  return { submodule, gitDir };
}

/** One place a terminal stands, and what kolu must answer there. */
type Ask = {
  readonly from: string;
  readonly path: string;
  readonly root: string;
  readonly name: string;
  readonly isWorktree: boolean;
  readonly isBare: boolean;
};

function mkdir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The repository's local exclude file as it stands, or null when absent. */
async function excludeFileText(root: string): Promise<string | null> {
  const file = path.resolve(
    root,
    (
      await testGit(root).raw(["rev-parse", "--git-path", "info/exclude"])
    ).trim(),
  );
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;
}

const layouts: ReadonlyArray<{
  readonly layout: string;
  readonly build: () => Promise<readonly Ask[]>;
}> = [
  {
    layout: "a plain checkout r/.git",
    build: async () => {
      const r = path.join(fresh("plain"), "r");
      await clone(r);
      const worktree = path.join(r, ".worktrees", "wt");
      await addWorktree(r, worktree, "wt");
      const at = { root: r, name: "r", isBare: false };
      return [
        { from: "the checkout", path: r, ...at, isWorktree: false },
        {
          from: "a subfolder",
          path: mkdir(path.join(r, "src", "deep")),
          ...at,
          isWorktree: false,
        },
        { from: "a worktree", path: worktree, ...at, isWorktree: true },
      ];
    },
  },
  {
    layout: "a bare p/.git with worktrees in p/.worktrees",
    build: async () => {
      const p = path.join(fresh("bare-dotgit"), "p");
      await bareClone(path.join(p, ".git"));
      const worktree = path.join(p, ".worktrees", "wt");
      await addWorktree(path.join(p, ".git"), worktree, "wt");
      const at = { root: p, name: "p" };
      return [
        { from: "p", path: p, ...at, isWorktree: false, isBare: true },
        {
          from: "p/.worktrees",
          path: path.join(p, ".worktrees"),
          ...at,
          isWorktree: false,
          isBare: true,
        },
        {
          from: "a worktree",
          path: worktree,
          ...at,
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  },
  {
    layout: "a bare p/.bare behind a p/.git pointer file",
    build: async () => {
      const p = path.join(fresh("bare-pointer"), "p");
      await bareClone(path.join(p, ".bare"));
      fs.writeFileSync(path.join(p, ".git"), "gitdir: ./.bare\n");
      const worktree = path.join(p, ".worktrees", "wt");
      await addWorktree(p, worktree, "wt");
      const at = { root: p, name: "p" };
      return [
        { from: "p", path: p, ...at, isWorktree: false, isBare: true },
        {
          from: "a worktree",
          path: worktree,
          ...at,
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  },
  ...["foo.git", "foo"].map((bareName) => ({
    layout: `a bare x/${bareName}`,
    build: async (): Promise<readonly Ask[]> => {
      const x = fresh("bare-alone");
      const foo = path.join(x, bareName);
      await bareClone(foo);
      const worktree = path.join(x, "wt");
      await addWorktree(foo, worktree, "wt");
      const at = { root: foo, name: "foo" };
      return [
        { from: "itself", path: foo, ...at, isWorktree: false, isBare: true },
        {
          from: "a worktree",
          path: worktree,
          ...at,
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  })),
  {
    layout:
      "a bare x/foo.git where x's .git entry leads nowhere (git's no is a no)",
    build: async () => {
      const x = fresh("dangling");
      fs.writeFileSync(
        path.join(x, ".git"),
        `gitdir: ${path.join(x, "missing")}\n`,
      );
      const foo = path.join(x, "foo.git");
      await bareClone(foo);
      const worktree = path.join(x, "wt");
      await addWorktree(foo, worktree, "wt");
      const at = { root: foo, name: "foo" };
      return [
        { from: "itself", path: foo, ...at, isWorktree: false, isBare: true },
        {
          from: "a worktree",
          path: worktree,
          ...at,
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  },
  {
    layout: "a bare outer/foo.git inside an unrelated repository outer",
    build: async () => {
      const outer = path.join(fresh("outer"), "outer");
      await clone(outer);
      const foo = path.join(outer, "foo.git");
      await bareClone(foo);
      const worktree = path.join(outer, "wt");
      await addWorktree(foo, worktree, "wt");
      const at = { root: foo, name: "foo" };
      return [
        { from: "itself", path: foo, ...at, isWorktree: false, isBare: true },
        {
          from: "a worktree, never outer",
          path: worktree,
          ...at,
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  },
  {
    layout: "a submodule",
    build: async () => {
      const parent = path.join(fresh("submodule"), "parent");
      await clone(parent);
      const { submodule } = await submoduleIn(
        parent,
        path.join(parent, ".git"),
      );
      const worktree = path.join(submodule, ".worktrees", "wt");
      await addWorktree(submodule, worktree, "wt");
      const at = { root: submodule, name: "lib", isBare: false };
      return [
        { from: "its checkout", path: submodule, ...at, isWorktree: false },
        {
          from: "a subfolder",
          path: mkdir(path.join(submodule, "src")),
          ...at,
          isWorktree: false,
        },
        { from: "a worktree", path: worktree, ...at, isWorktree: true },
      ];
    },
  },
  {
    layout: "a submodule inside a worktree of the parent",
    build: async () => {
      const parent = path.join(fresh("submodule-in-worktree"), "parent");
      await clone(parent);
      const parentWorktree = path.join(parent, ".worktrees", "pw");
      await addWorktree(parent, parentWorktree, "pw");
      const { submodule } = await submoduleIn(
        parentWorktree,
        path.join(parent, ".git", "worktrees", "pw"),
      );
      return [
        {
          from: "its checkout",
          path: submodule,
          root: submodule,
          name: "lib",
          isWorktree: false,
          isBare: false,
        },
      ];
    },
  },
  {
    layout: "a git dir c/.gitdata inside its own checkout c",
    build: async () => {
      const c = path.join(fresh("inside"), "c");
      await separateGitDir(c, path.join(c, ".gitdata"));
      const worktree = path.join(c, ".worktrees", "wt");
      await addWorktree(c, worktree, "wt");
      const at = { root: c, name: "c", isBare: false };
      return [
        { from: "the checkout", path: c, ...at, isWorktree: false },
        { from: "a worktree", path: worktree, ...at, isWorktree: true },
      ];
    },
  },
  {
    layout:
      "a git dir g kept outside its checkout c (git keeps no pointer back, so a worktree's root is g)",
    build: async () => {
      const home = fresh("outside");
      const c = path.join(home, "c");
      const g = path.join(home, "g");
      await separateGitDir(c, g);
      const worktree = path.join(home, "wt");
      await addWorktree(c, worktree, "wt");
      return [
        {
          from: "the checkout",
          path: c,
          root: c,
          name: "c",
          isWorktree: false,
          isBare: false,
        },
        {
          from: "a worktree",
          path: worktree,
          root: g,
          name: "g",
          isWorktree: true,
          isBare: false,
        },
      ];
    },
  },
];

describe.each(layouts)("in $layout", ({ build }) => {
  it("every place names one root that git agrees with", async () => {
    for (const ask of await build()) {
      const where = `asked from ${ask.from}`;
      expect(await resolveGitInfo(ask.path), where).toMatchObject({
        ok: true,
        value: {
          mainRepoRoot: ask.root,
          repoName: ask.name,
          isWorktree: ask.isWorktree,
          isBare: ask.isBare,
        },
      });
      expect(await branchCheckout(ask.path, "main"), where).toMatchObject({
        kind: "repository",
        root: ask.root,
      });
      const shared = await resolveGitCommonDir(ask.path);
      expect(shared, where).not.toBeNull();
      expect(await resolveGitCommonDir(ask.root), where).toBe(shared);
      // The recent list keeps a row by this stat-only check: it must accept
      // every root git confirms.
      expect(isRepositoryTop(ask.root), where).toBe(true);
    }
  });
});

describe("isRepositoryTop", () => {
  it("is true for a checkout's top, a bare repository and a submodule's checkout", async () => {
    const home = fresh("top");
    const plain = path.join(home, "plain");
    await clone(plain);
    const bare = path.join(home, "bare.git");
    await bareClone(bare);
    const { submodule } = await submoduleIn(plain, path.join(plain, ".git"));

    expect(isRepositoryTop(plain)).toBe(true);
    expect(isRepositoryTop(bare)).toBe(true);
    expect(isRepositoryTop(submodule)).toBe(true);
  });

  it("is false for the folder above a submodule's git dir, a plain folder and a missing one", async () => {
    const home = fresh("not-top");
    const parent = path.join(home, "parent");
    await clone(parent);
    await submoduleIn(parent, path.join(parent, ".git"));

    expect(
      isRepositoryTop(path.join(parent, ".git", "modules", "vendor")),
    ).toBe(false);
    expect(isRepositoryTop(mkdir(path.join(home, "plain-folder")))).toBe(false);
    expect(isRepositoryTop(path.join(home, "missing"))).toBe(false);
  });
});

describe("what kolu does with the root", () => {
  it("keeps a bare foo.git's new worktrees inside it, in foo.git/.worktrees/", async () => {
    // No project folder around the bare repository: the bare folder is the
    // only folder git confirms as its root.
    const x = fresh("bare-placement");
    const foo = path.join(x, "foo.git");
    await bareClone(foo);
    const worktree = path.join(x, "wt");
    await addWorktree(foo, worktree, "wt");
    const exclude = await excludeFileText(foo);

    for (const { from, asked, branch } of [
      { from: "the bare folder", asked: foo, branch: "a" },
      { from: "a worktree", asked: worktree, branch: "b" },
    ]) {
      const made = path.join(foo, ".worktrees", branch);
      expect(await worktreeCreate(asked, branch), from).toEqual({
        ok: true,
        value: { path: made, branch },
      });
      expect(await resolveGitInfo(made), from).toMatchObject({
        ok: true,
        value: { mainRepoRoot: foo, repoName: "foo", isWorktree: true },
      });
      expect((await worktreeRemove(made)).ok, from).toBe(true);
      expect(fs.existsSync(made), from).toBe(false);
    }
    // No working tree at the root, so no `git status` the line could change.
    expect(await excludeFileText(foo)).toBe(exclude);
  });

  it("creates p/.bare's worktrees in p/.worktrees, from p and from a worktree", async () => {
    const p = path.join(fresh("create-pointer"), "p");
    await bareClone(path.join(p, ".bare"));
    fs.writeFileSync(path.join(p, ".git"), "gitdir: ./.bare\n");
    const worktree = path.join(p, ".worktrees", "wt");
    await addWorktree(p, worktree, "wt");
    const exclude = await excludeFileText(p);

    expect(await worktreeCreate(p, "a")).toEqual({
      ok: true,
      value: { path: path.join(p, ".worktrees", "a"), branch: "a" },
    });
    expect(await worktreeCreate(worktree, "b")).toEqual({
      ok: true,
      value: { path: path.join(p, ".worktrees", "b"), branch: "b" },
    });
    // `p` holds a bare repository, not a working tree: the file stays as is.
    expect(await excludeFileText(p)).toBe(exclude);
  });

  it("throws, and takes no root, when git cannot answer the confirm", async () => {
    const p = path.join(fresh("no-answer"), "p");
    await bareClone(path.join(p, ".bare"));
    fs.writeFileSync(path.join(p, ".git"), "gitdir: ./.bare\n");
    const worktree = path.join(p, ".worktrees", "wt");
    await addWorktree(p, worktree, "wt");
    // A git that is killed whenever it runs in `p`, the folder step 1 asks:
    // git never answers there, and that is not a "no".
    const bin = mkdir(path.join(path.dirname(p), "bin"));
    const realGit = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf-8",
    }).trim();
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/bin/sh\nif [ "$(pwd -P)" = "${p}" ]; then kill -9 $$; fi\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
    try {
      await expect(
        repositoryRootOf(backgroundGit(worktree), worktree),
      ).rejects.toThrow(`git could not say which repository ${p} belongs to`);
      expect(await resolveGitInfo(worktree)).toMatchObject({
        ok: false,
        error: { code: "GIT_FAILED" },
      });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  it("leaves outer alone when it creates and removes a worktree of outer/foo.git", async () => {
    const outer = path.join(fresh("outer-create"), "outer");
    await clone(outer);
    const foo = path.join(outer, "foo.git");
    await bareClone(foo);
    const worktree = path.join(outer, "wt");
    await addWorktree(foo, worktree, "wt");

    const created = await worktreeCreate(worktree, "feat");
    expect(created).toEqual({
      ok: true,
      value: { path: path.join(foo, ".worktrees", "feat"), branch: "feat" },
    });
    if (!created.ok) return;
    expect((await worktreeRemove(created.value.path)).ok).toBe(true);

    const outerGit = testGit(outer);
    expect((await outerGit.branchLocal()).all).toEqual(["main"]);
    const listed = await outerGit.raw(["worktree", "list", "--porcelain"]);
    expect(listed.match(/^worktree /gm)).toHaveLength(1);
  });

  it("refuses a submodule whose recorded checkout git does not agree with", async () => {
    const parent = path.join(fresh("stale"), "parent");
    await clone(parent);
    const { submodule, gitDir } = await submoduleIn(
      parent,
      path.join(parent, ".git"),
    );
    const worktree = path.join(submodule, ".worktrees", "wt");
    await addWorktree(submodule, worktree, "wt");
    // A stale record: the git dir now says its checkout is the parent's top.
    await testGit(tmpDir).raw([
      "config",
      "--file",
      path.join(gitDir, "config"),
      "core.worktree",
      parent,
    ]);

    const refused = await repositoryRootOf(
      backgroundGit(worktree),
      worktree,
    ).then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(refused?.split(" ")).toEqual(
      expect.arrayContaining([gitDir, parent]),
    );
    expect(await resolveGitInfo(worktree)).toMatchObject({
      ok: false,
      error: { code: "GIT_FAILED" },
    });
  });
});

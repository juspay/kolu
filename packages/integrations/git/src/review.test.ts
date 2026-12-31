import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type SimpleGit, simpleGit } from "simple-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDiff, getStatus } from "./review.ts";

describe("getDiff path authority", () => {
  let repo: string;
  let outside: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-repo-"));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-outside-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("rejects a repo-local symlink escaping the root before the --no-index fallback reads it", async () => {
    // The local-untracked branch diffs `/dev/null` against the resolved
    // absolute path; a `leak.txt -> /outside/secret.txt` symlink would
    // surface the external file's content verbatim without the realpath guard.
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "TOP SECRET\n");
    fs.symlinkSync(secret, path.join(repo, "leak.txt"));
    await simpleGit(repo).init();

    const result = await getDiff(repo, "leak.txt", "local");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("PATH_ESCAPES_ROOT");
  });

  it("still rejects lexical traversal", async () => {
    const result = await getDiff(repo, "../../etc/passwd", "local");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("PATH_ESCAPES_ROOT");
  });

  it("renders a tracked symlink pointing outside the repo (pathspec, never read off disk)", async () => {
    // A *tracked* symlink to an outside target is diffed via `git diff HEAD --
    // <rel>`, where `rel` is a pathspec git resolves against the tree — it
    // never dereferences the working-tree link. The realpath guard must stay
    // scoped to the untracked `--no-index` fallback so this case keeps
    // rendering regardless of whether the target exists on the host.
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "TOP SECRET\n");

    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    // Commit the symlink, then retarget it in the working tree so the tracked
    // `git diff HEAD -- <rel>` path produces a real (non-empty) diff.
    fs.symlinkSync(secret, path.join(repo, "link"));
    await git.add("link");
    await git.commit("add link");
    fs.rmSync(path.join(repo, "link"));
    fs.symlinkSync(path.join(outside, "other.txt"), path.join(repo, "link"));

    const result = await getDiff(repo, "link", "local");
    // The only requirement is that the symlink-resolving guard does NOT reject
    // this tracked diff based on the host filesystem.
    expect(result.ok).toBe(true);
  });
});

describe("getStatus branch mode — no resolvable base", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-nobase-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("degrades gracefully on a fresh repo with no remote and no commits (issue #1244)", async () => {
    // `git init` with no remote and no commits: there is no `origin`, so
    // branch mode has nothing to diff against. It must NOT error — an error
    // here is logged at ERROR by the surface's onStreamReadError on every
    // repo-change tick (the bug). Expect an empty, base-less status instead.
    await simpleGit(repo).init();

    const result = await getStatus(repo, "branch");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.mode).toBe("branch");
    if (result.value.mode !== "branch") return;
    expect(result.value.files).toEqual([]);
    expect(result.value.base).toBeNull();
  });

  it("degrades gracefully on a remote-less repo that has commits", async () => {
    // Even with local history, a repo with no `origin` remote has no base
    // branch to compare against — branch mode is meaningless, not broken.
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
    await git.add(".");
    await git.commit("init");

    const result = await getStatus(repo, "branch");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.mode).toBe("branch");
    if (result.value.mode !== "branch") return;
    expect(result.value.files).toEqual([]);
    expect(result.value.base).toBeNull();
    // Branch mode compares HEAD vs merge-base, so the working-tree section
    // counts and the HEAD-vs-upstream header don't apply — the `branch` arm of
    // the union simply doesn't carry them (unrepresentable, not nulled).
    expect("branch" in result.value).toBe(false);
    expect("workingTree" in result.value).toBe(false);
  });

  it("still surfaces the actionable error when an origin remote exists but isn't fetched", async () => {
    // A repo *with* an `origin` remote whose default branch hasn't been
    // fetched is a genuinely actionable state — the user can run `git fetch`.
    // Keep the BASE_BRANCH_NOT_FOUND error so explicit Branch mode can prompt.
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
    await git.add(".");
    await git.commit("init");
    await git.addRemote("origin", "https://example.invalid/repo.git");

    const result = await getStatus(repo, "branch");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("BASE_BRANCH_NOT_FOUND");
  });
});

describe("getStatus local mode — branch tracking + working-tree counts (R4.7)", () => {
  let repo: string;
  let remote: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-local-"));
    remote = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-remote-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
  });

  it("reports ahead/behind vs upstream and staged·modified·untracked counts", async () => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "one\n");
    await git.add("tracked.txt");
    await git.commit("init");

    // A bare local remote, pushed with -u so HEAD tracks origin/main.
    await simpleGit().raw(["init", "--bare", remote]);
    await git.addRemote("origin", remote);
    await git.raw(["push", "-u", "origin", "main"]);

    // One commit AHEAD of the upstream, then a working tree with one of each
    // section: a staged-new file, an unstaged edit, and an untracked file.
    fs.writeFileSync(path.join(repo, "committed.txt"), "x\n");
    await git.add("committed.txt");
    await git.commit("ahead by one");
    fs.writeFileSync(path.join(repo, "staged.txt"), "s\n");
    await git.add("staged.txt");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "one\ntwo\n"); // unstaged edit
    fs.writeFileSync(path.join(repo, "untracked.txt"), "u\n");

    const result = await getStatus(repo, "local");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.mode).toBe("local");
    if (result.value.mode !== "local") return;

    // Local mode never resolves a base — the `local` arm doesn't carry the field.
    expect("base" in result.value).toBe(false);
    expect(result.value.branch).toEqual({
      name: "main",
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
    });
    expect(result.value.workingTree).toEqual({
      staged: 1, // staged.txt (index A)
      modified: 1, // tracked.txt (working-tree M, unstaged)
      untracked: 1, // untracked.txt
    });
    // The file list still carries every changed path (drill-in source).
    const paths = result.value.files.map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining(["staged.txt", "tracked.txt", "untracked.txt"]),
    );
  });

  it("reports a null upstream and zero ahead/behind when no branch is tracked", async () => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("work");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    await git.add("a.txt");
    await git.commit("init");
    fs.writeFileSync(path.join(repo, "b.txt"), "untracked\n");

    const result = await getStatus(repo, "local");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.mode).toBe("local");
    if (result.value.mode !== "local") return;
    expect(result.value.branch).toEqual({
      name: "work",
      upstream: null,
      ahead: 0,
      behind: 0,
    });
    expect(result.value.workingTree).toEqual({
      staged: 0,
      modified: 0,
      untracked: 1,
    });
  });
});

describe("getStatus branch mode — unicode paths", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-unicode-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("returns a unicode branch-diff path verbatim — no C-quoting, no spurious folder", async () => {
    // The branch-mode file list comes from `git diff --name-status <base>`.
    // Without `core.quotePath=false`, git emits `"People/Am\303\251lie.md"`
    // (octal-escaped, quote-wrapped); the leading quote then became a spurious
    // `"People` folder and the leaf rendered as `Am\303\251lie.md"`.
    const leaf = "Amélie.md";
    const rel = `People/${leaf}`;

    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, "README.md"), "base\n");
    await git.add(".");
    await git.commit("base");
    // Synthesize the remote-tracking base `getStatus` diffs against, with no
    // real remote: point `origin/main` (and origin/HEAD) at the base commit.
    await git.raw(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await git.raw([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);

    fs.mkdirSync(path.join(repo, "People"));
    fs.writeFileSync(path.join(repo, "People", leaf), "bio\n");
    await git.add(".");
    await git.commit("add unicode file");

    const result = await getStatus(repo, "branch");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const paths = result.value.files.map((f) => f.path);
    expect(paths).toContain(rel);
    expect(result.value.files).toContainEqual({ path: rel, status: "A" });
    for (const p of paths) {
      expect(p).not.toContain('"');
      expect(p).not.toContain("\\3");
    }
  });
});

describe("getDiff — a directory replaced by a file", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-typechange-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  // The Code tab folds a type change to ONE row — the path itself — and drops
  // the paths beneath it from the tree. That is only honest if the row's diff
  // is a real git pathspec: `-- skills/odu` must match the file at that path
  // AND every file under it, in both directions of the change, so no hunk is
  // lost.
  const writeDir = () => {
    fs.mkdirSync(path.join(repo, "skills", "odu"), { recursive: true });
    fs.writeFileSync(path.join(repo, "skills", "odu", "SKILL.md"), "# odu\n");
    fs.writeFileSync(path.join(repo, "skills", "odu", "serve"), "serve\n");
  };
  const writeLink = () => {
    fs.mkdirSync(path.join(repo, "skills"), { recursive: true });
    fs.symlinkSync("../plugin/odu", path.join(repo, "skills", "odu"));
  };
  const directions = [
    {
      name: "directory replaced by a symlink",
      before: writeDir,
      after: writeLink,
      linkSign: "+",
      childSign: "-",
    },
    {
      name: "symlink replaced by a directory",
      before: writeLink,
      after: writeDir,
      linkSign: "-",
      childSign: "+",
    },
  ];
  it.each(
    directions.flatMap((d) =>
      (["branch", "local"] as const).map((mode) => ({ ...d, mode })),
    ),
  )("$mode mode, $name: the path's diff carries every file under it", async ({
    mode,
    before,
    after,
    linkSign,
    childSign,
  }) => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    before();
    await git.add(".");
    await git.commit("base");
    await git.raw(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await git.raw([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);

    fs.rmSync(path.join(repo, "skills", "odu"), { recursive: true });
    after();
    await git.add(["-A", "."]);
    if (mode === "branch") await git.commit("type change");

    const status = await getStatus(repo, mode);
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.value.files.map((f) => f.path).sort()).toEqual([
      "skills/odu",
      "skills/odu/SKILL.md",
      "skills/odu/serve",
    ]);

    const result = await getDiff(repo, "skills/odu", mode);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const raw = result.value.hunks.join("");
    expect(raw).toContain("diff --git a/skills/odu b/skills/odu");
    expect(raw).toContain(`${linkSign}../plugin/odu`);
    expect(raw).toContain("diff --git a/skills/odu/SKILL.md");
    expect(raw).toContain(`${childSign}# odu`);
    expect(raw).toContain("diff --git a/skills/odu/serve");
  });
});

describe("getDiff — the user's diff prefix config", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-prefix-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  // Isolate each setting locally so inherited prefix config cannot mask it.
  it.each([
    ["diff.mnemonicPrefix", "true"],
    ["diff.noprefix", "true"],
    ["diff.srcPrefix", "src/"],
  ])("%s=%s still yields a/ b/ headers, tracked and untracked", async (key, value) => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.addConfig("diff.mnemonicPrefix", "false");
    await git.addConfig("diff.noprefix", "false");
    await git.addConfig("diff.srcPrefix", "a/");
    await git.addConfig("diff.dstPrefix", "b/");
    await git.addConfig(key, value);
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "one\n");
    await git.add(".");
    await git.commit("base");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "two\n");
    fs.writeFileSync(path.join(repo, "new.txt"), "new\n");

    const tracked = await getDiff(repo, "tracked.txt", "local");
    expect(tracked.ok).toBe(true);
    if (!tracked.ok) return;
    const trackedRaw = tracked.value.hunks.join("");
    expect(trackedRaw).toContain("diff --git a/tracked.txt b/tracked.txt");
    expect(trackedRaw).toContain("--- a/tracked.txt");
    expect(trackedRaw).toContain("+++ b/tracked.txt");

    const untracked = await getDiff(repo, "new.txt", "local");
    expect(untracked.ok).toBe(true);
    if (!untracked.ok) return;
    const untrackedRaw = untracked.value.hunks.join("");
    expect(untrackedRaw).toContain("--- /dev/null");
    expect(untrackedRaw).toContain("diff --git a/new.txt b/new.txt\n");
    expect(untrackedRaw).toContain("+++ b/new.txt\n");
  });
});

describe("getDiff — the user's diff output config", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-output-"));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  // `echo` stands in for an external tool: it exits 0 and prints no patch.
  it.each([
    ["diff.external", "echo"],
    ["diff.custom.command", "echo"],
    ["color.ui", "always"],
    ["color.diff", "always"],
    ["diff.custom.textconv", "tr a-z A-Z <"],
  ])("%s=%s still yields a plain patch: edited, renamed, untracked and on the branch", async (key, value) => {
    const git = simpleGit(repo, {
      unsafe: { allowUnsafeDiffExternal: true, allowUnsafeDiffTextConv: true },
    });
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    await git.checkoutLocalBranch("main");
    fs.writeFileSync(path.join(repo, ".gitattributes"), "*.txt diff=custom\n");
    fs.writeFileSync(path.join(repo, "edited.txt"), "one\n");
    fs.writeFileSync(path.join(repo, "before.txt"), "a\nb\nc\nd\n");
    await git.add(".");
    await git.commit("base");
    await git.raw(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await git.raw([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);
    await git.mv("before.txt", "after.txt");
    fs.writeFileSync(path.join(repo, "edited.txt"), "two\n");
    fs.writeFileSync(path.join(repo, "after.txt"), "a\nb\nc\ntwo\n");
    fs.writeFileSync(path.join(repo, "new.txt"), "two\n");
    await git.addConfig(key, value);

    for (const result of [
      await getDiff(repo, "edited.txt", "local"),
      await getDiff(repo, "after.txt", "local", undefined, "before.txt"),
      await getDiff(repo, "new.txt", "local"),
      await getDiff(repo, "edited.txt", "branch"),
    ]) {
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const raw = result.value.hunks.join("");
      expect(raw).toMatch(/^@@ .* @@/m);
      expect(raw).toMatch(/^\+two$/m);
    }
  });

  it("diff.suppressBlankEmpty=true still yields a blank context line as a single space", async () => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    fs.writeFileSync(path.join(repo, "blank.txt"), "a\n\nb\nc\n");
    await git.add(".");
    await git.commit("base");
    fs.writeFileSync(path.join(repo, "blank.txt"), "a\n\nb\nd\n");
    await git.addConfig("diff.suppressBlankEmpty", "true");

    const result = await getDiff(repo, "blank.txt", "local");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hunks.join("")).toMatch(/^ $/m);
  });

  it.each([
    ["log"],
    ["diff"],
  ])("diff.submodule=%s still yields a changed submodule as a Subproject commit patch", async (value) => {
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    const subDir = path.join(repo, "sub");
    fs.mkdirSync(subDir);
    const sub = simpleGit(subDir);
    await sub.init();
    await sub.addConfig("user.email", "test@example.com");
    await sub.addConfig("user.name", "Test");
    fs.writeFileSync(path.join(subDir, "x"), "one\n");
    await sub.add(".");
    await sub.commit("s1");
    await git.raw(["-c", "advice.addEmbeddedRepo=false", "add", "sub"]);
    await git.commit("base");
    fs.writeFileSync(path.join(subDir, "x"), "two\n");
    await sub.add(".");
    await sub.commit("s2");
    await git.addConfig("diff.submodule", value);

    const result = await getDiff(repo, "sub", "local");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const raw = result.value.hunks.join("");
    expect(raw.startsWith("diff --git a/sub b/sub\n")).toBe(true);
    expect(raw).toMatch(/^@@ -1 \+1 @@/m);
    expect(raw).toMatch(/^-Subproject commit [0-9a-f]{40}$/m);
    expect(raw).toMatch(/^\+Subproject commit [0-9a-f]{40}$/m);
  });
});

describe("getDiff — an answer that is not a patch", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-unreadable-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is a GIT_FAILED error naming what git printed, not an empty diff", async () => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "git"),
      "#!/bin/sh\necho 'Submodule sub 1234..5678:'\necho '  > msg'\nexit 0\n",
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);

    const result = await getDiff(dir, "f.txt", "local");
    expect(result).toMatchObject({ ok: false, error: { code: "GIT_FAILED" } });
    if (result.ok || result.error.code !== "GIT_FAILED") return;
    expect(result.error.message).toContain("Submodule sub 1234..5678:");
  });

  it("leaves honest diffs with no hunk a success: an empty untracked file and a mode change", async () => {
    const git = simpleGit(dir);
    await git.init();
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
    fs.writeFileSync(path.join(dir, "script.sh"), "echo hi\n");
    await git.add(".");
    await git.commit("base");
    fs.chmodSync(path.join(dir, "script.sh"), 0o755);
    fs.writeFileSync(path.join(dir, "empty.txt"), "");

    for (const result of [
      await getDiff(dir, "empty.txt", "local"),
      await getDiff(dir, "script.sh", "local"),
    ]) {
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.hunks).toEqual([]);
    }
  });
});

describe("what a diff compares", () => {
  let repo: string;
  let git: SimpleGit;

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), content);
  };

  const init = async (args: string[] = []) => {
    await git.raw(["init", ...args]);
    await git.raw(["symbolic-ref", "HEAD", "refs/heads/main"]);
    await git.addConfig("user.email", "test@example.com");
    await git.addConfig("user.name", "Test");
  };

  /** The changed lines of `file`'s local diff, and which sides it has. */
  const localDiff = async (file: string) => {
    const result = await getDiff(repo, file, "local");
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const { oldFileName, newFileName, hunks } = result.value;
    const lines = hunks.join("").match(/^[+-](?![+-]).*$/gm) ?? [];
    return { oldFileName, newFileName, lines };
  };

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-review-compares-"));
    git = simpleGit(repo);
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it.each([
    ["sha1"],
    ["sha256"],
  ])("shows every file as added before the first commit (%s)", async (format) => {
    await init([`--object-format=${format}`]);
    write("staged.txt", "one\n");
    write("edited.txt", "one\n");
    await git.add(".");
    write("edited.txt", "two\n");
    write("untracked.txt", "three\n");

    for (const [file, line] of [
      ["staged.txt", "+one"],
      ["edited.txt", "+two"],
      ["untracked.txt", "+three"],
    ] as const)
      expect(await localDiff(file)).toEqual({
        oldFileName: null,
        newFileName: file,
        lines: [line],
      });
  });

  it("has no branch base before the first commit, even with a fetched origin", async () => {
    await init();
    write("a.txt", "one\n");
    await git.add(".");
    const tree = (await git.raw(["write-tree"])).trim();
    const commit = (
      await git.raw(["commit-tree", tree, "-m", "theirs"])
    ).trim();
    await git.addRemote("origin", "https://example.invalid/repo.git");
    await git.raw(["update-ref", "refs/remotes/origin/main", commit]);
    await git.raw([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);

    expect(await getStatus(repo, "branch")).toEqual({
      ok: true,
      value: { mode: "branch", files: [], base: null },
    });
    expect(await getDiff(repo, "a.txt", "branch")).toMatchObject({
      ok: true,
      value: { hunks: [] },
    });
  });

  it("has no branch base before the first commit when origin was added and never fetched", async () => {
    await init();
    write("a.txt", "one\n");
    await git.addRemote("origin", "https://example.invalid/repo.git");

    expect(await getStatus(repo, "branch")).toEqual({
      ok: true,
      value: { mode: "branch", files: [], base: null },
    });
  });

  it("does not take a branch git cannot read for a new repository", async () => {
    await init();
    write("a.txt", "one\n");
    fs.writeFileSync(
      path.join(repo, ".git", "refs", "heads", "main"),
      "junk\n",
    );

    expect(await getDiff(repo, "a.txt", "local")).toMatchObject({
      ok: false,
      error: { code: "GIT_FAILED" },
    });
  });

  it.each([
    ["app/[slug]/page.tsx", "app/u/page.tsx"],
    ["src/*.ts", "src/other.ts"],
    [":notes.txt", "notes.txt"],
  ])("reads %s as a name, not a pattern that also matches %s", async (file, other) => {
    await init();
    write(other, "other\n");
    await git.raw(["--literal-pathspecs", "add", "--", other]);
    await git.commit("base");
    write(other, "other changed\n");
    write(file, "mine\n");
    expect((await localDiff(file)).lines).toEqual(["+mine"]);

    await git.raw(["--literal-pathspecs", "add", "--", file]);
    expect((await localDiff(file)).lines).toEqual(["+mine"]);
    await git.commit("mine");
    write(file, "mine changed\n");
    expect((await localDiff(file)).lines).toEqual(["-mine", "+mine changed"]);
  });

  it("shows no change, not a new file, for one staged and then undone", async () => {
    await init();
    write("a.txt", "one\n");
    await git.add(".");
    await git.commit("base");
    write("a.txt", "two\n");
    await git.add(".");
    write("a.txt", "one\n");

    expect(await localDiff("a.txt")).toEqual({
      oldFileName: "a.txt",
      newFileName: "a.txt",
      lines: [],
    });
  });

  it("shows a file removed from the index as untracked while it is on disk, as deleted once it is not", async () => {
    await init();
    write("a.txt", "one\n");
    await git.add(".");
    await git.commit("base");
    await git.raw(["rm", "--cached", "a.txt"]);

    expect(await localDiff("a.txt")).toEqual({
      oldFileName: null,
      newFileName: "a.txt",
      lines: ["+one"],
    });
    fs.rmSync(path.join(repo, "a.txt"));
    expect(await localDiff("a.txt")).toEqual({
      oldFileName: "a.txt",
      newFileName: null,
      lines: ["-one"],
    });
  });

  it("names an untracked file's diff by its path in the repository, not on the machine", async () => {
    await init();
    write("app/[slug]/page.tsx", "mine\n");

    const result = await getDiff(repo, "app/[slug]/page.tsx", "local");
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const patch = result.value.hunks.join("");
    expect(patch.split("\n")[0]).toBe(
      "diff --git a/app/[slug]/page.tsx b/app/[slug]/page.tsx",
    );
    expect(patch).toContain("+++ b/app/[slug]/page.tsx\n");
    expect(patch).not.toContain(path.basename(repo));
  });

  it("reads a file with no lines to draw as added or deleted, from git's own header", async () => {
    await init();
    write("kept.txt", "one\n");
    write("gone.txt", "");
    await git.add(".");
    await git.commit("base");
    write("empty.txt", "");
    fs.writeFileSync(
      path.join(repo, "blob.bin"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
    );
    fs.rmSync(path.join(repo, "gone.txt"));

    expect(await localDiff("empty.txt")).toEqual({
      oldFileName: null,
      newFileName: "empty.txt",
      lines: [],
    });
    expect(await localDiff("blob.bin")).toEqual({
      oldFileName: null,
      newFileName: "blob.bin",
      lines: [],
    });
    expect(await localDiff("gone.txt")).toEqual({
      oldFileName: "gone.txt",
      newFileName: null,
      lines: [],
    });
  });
});

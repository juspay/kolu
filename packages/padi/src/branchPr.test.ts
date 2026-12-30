/**
 * THE BRANCH'S PULL REQUEST, read the way a work reads it — over a REAL git
 * repository and a stand-in `gh`, so the test exercises the whole path the
 * daemon serves: the remote resolved off the checkout, the forge dispatch that
 * routes on it, the `gh pr view` spawn, and the frames the stream hands out.
 *
 * The stand-in is the one the e2e harness uses (`packages/tests/support/
 * fake-gh.ts`) in miniature — it answers `pr view --json` from a file in the
 * repo root and refuses anything else, which is what makes "the sensor started
 * asking a different question" a failure rather than a silent `absent`. It
 * also counts its own runs, in a file beside it, so a test can say how many
 * times `gh` ran.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Effect, Fiber, Stream } from "effect";
import type { Logger } from "pino";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { branchPrStream } from "./branchPr.ts";
import { prLookups } from "./prLookups.ts";
import type { PullRequestAsk } from "@kolu/padi-client/surface";
import type { PrResult } from "@kolu/terminal-vocab/schema";
import { resolveGitInfo } from "kolu-git";
import { githubForgeAdapter } from "kolu-github";

const log = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => log,
} as unknown as Logger;

const HEAD = "4f21a9c0d3e5b7a9c1d3e5f7a9b1c3d5e7f9a1b3";

/** The fake `gh`, as a node script: it prints the repo's fixture file when
 *  there is one and answers gh's own "no pull requests found" when there is
 *  not — the sentence the gh adapter classifies as `absent`. */
const FAKE_GH = `#!${process.execPath}
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(path.dirname(process.argv[1]), "runs"), "run\\n");
const json = argv.indexOf("--json");
if (argv[0] !== "pr" || argv[1] !== "view" || json < 2 || json > 3) {
  process.stderr.write("fake gh: unexpected call: " + argv.join(" ") + "\\n");
  process.exit(2);
}
if (fs.existsSync(path.join(process.cwd(), ".kolu-switch"))) {
  require("node:child_process").execFileSync(
    "git",
    ["checkout", "-q", "-b", "elsewhere"],
    { cwd: process.cwd() },
  );
}
fs.writeFileSync(path.join(process.cwd(), ".kolu-gh-argv"), argv.join(" "));
const fixture = path.join(process.cwd(), ".kolu-pr.json");
if (!fs.existsSync(fixture)) {
  process.stderr.write("no pull requests found for branch \\"x\\"\\n");
  process.exit(1);
}
process.stdout.write(fs.readFileSync(fixture, "utf8"));
`;

let repo: string;
let ghDir: string;
let ghWas: string | undefined;

/** How many times the stand-in `gh` has run since this test began. */
const ghRuns = (): number => {
  const file = path.join(ghDir, "runs");
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length
    : 0;
};

const git = (...args: string[]): void => {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
};

/** State the pull request `gh` answers with, in `where` (this repo by
 *  default — a fixture for a branch checked out elsewhere goes there). */
const statePr = (
  over: {
    number: number;
    state: "OPEN" | "CLOSED" | "MERGED";
    checks?: ReadonlyArray<{ name: string; conclusion: string }>;
    closedAt?: string;
  },
  where = repo,
): void => {
  fs.writeFileSync(
    path.join(where, ".kolu-pr.json"),
    JSON.stringify({
      number: over.number,
      title: "fix the parser",
      url: `https://github.com/kolu/kolu/pull/${over.number}`,
      state: over.state,
      statusCheckRollup: (over.checks ?? []).map((one) => ({
        __typename: "CheckRun",
        name: one.name,
        status: "COMPLETED",
        conclusion: one.conclusion,
      })),
      reviewDecision: "",
      mergeStateStatus: "UNKNOWN",
      headRefOid: HEAD,
      isDraft: false,
      closedAt: over.closedAt ?? null,
    }),
  );
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Wait up to `ms` for `done`, checking every 100 ms. */
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    if (done()) return true;
  }
  return done();
};

/** Longer than the lookups' 5 s floor, so an ask held by it has run. Real
 *  time, not a fake clock: the watchers are the OS's, and "nothing was
 *  asked" can only be seen over a window. */
const PAST_THE_FLOOR_MS = 6_000;

/** The first frame this subscription yields — the snapshot, which is the
 *  pull request as it stands. */
const firstFrame = (ask: PullRequestAsk): Promise<unknown> =>
  Effect.runPromise(
    Stream.runHead(branchPrStream({ repoPath: repo, ask }, log)).pipe(
      Effect.map((head) => (head._tag === "Some" ? head.value : null)),
    ),
  );

/** The stand-in is staged ONCE, outside the repositories: the gh adapter
 *  resolves `KOLU_GH_BIN` lazily and remembers it, so a binary that moved with
 *  each test's temp repo would read as "gh is not installed" from the second
 *  test on. */
beforeAll(() => {
  ghDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-branch-pr-bin-"));
  const bin = path.join(ghDir, "gh");
  fs.writeFileSync(bin, FAKE_GH, { mode: 0o755 });
  ghWas = process.env.KOLU_GH_BIN;
  process.env.KOLU_GH_BIN = bin;
});

afterAll(() => {
  if (ghWas === undefined) delete process.env.KOLU_GH_BIN;
  else process.env.KOLU_GH_BIN = ghWas;
  fs.rmSync(ghDir, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(path.join(ghDir, "runs"), { force: true });
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-branch-pr-"));
  git("init", "--initial-branch=fix-the-parser");
  git("remote", "add", "origin", "https://github.com/kolu/kolu.git");
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe("the pull request of a branch", () => {
  it("answers the forge's reading for the branch it is asked about", async () => {
    statePr({
      number: 181,
      state: "MERGED",
      checks: [{ name: "build", conclusion: "SUCCESS" }],
    });
    expect(
      await firstFrame({ kind: "of-branch", branch: "fix-the-parser" }),
    ).toMatchObject({
      kind: "ok",
      value: {
        number: 181,
        state: "merged",
        checks: "pass",
        headSha: HEAD,
      },
    });
    // ASKED FROM THE BRANCH'S OWN FOLDER WITH NO BRANCH NAMED: gh applies
    // git's push configuration, so the answer is about the remote branch this
    // folder would push to — not about the local name.
    expect(fs.readFileSync(path.join(repo, ".kolu-gh-argv"), "utf8")).toMatch(
      /^pr view --json /,
    );
  });

  it("says ABSENT for a branch the forge has no pull request for", async () => {
    // No fixture: the stand-in answers exactly what gh answers, and the
    // adapter classifies it as "no PR can exist here" rather than as a
    // failure — which is a reading a work's timeline learns nothing from.
    expect(
      await firstFrame({ kind: "of-branch", branch: "fix-the-parser" }),
    ).toEqual({ kind: "absent" });
  });

  it("says when a merged pull request closed", async () => {
    statePr({
      number: 181,
      state: "MERGED",
      closedAt: "2026-09-11T23:15:28Z",
    });
    expect(
      await firstFrame({ kind: "of-branch", branch: "fix-the-parser" }),
    ).toMatchObject({
      kind: "ok",
      value: { number: 181, closedAt: "2026-09-11T23:15:28Z" },
    });
  });

  it("asks nothing about a branch that is checked out nowhere", async () => {
    // THE FAULT, turned over at the lookup: a branch name that an old,
    // long-merged pull request had used is not asked about at all while it is
    // checked out nowhere here. gh is never run, so nothing can answer with
    // that old pull request.
    statePr({
      number: 41,
      state: "MERGED",
      closedAt: "2026-09-11T23:15:28Z",
    });
    expect(
      await firstFrame({ kind: "of-branch", branch: "reused-name" }),
    ).toEqual({ kind: "pending" });
    expect(fs.existsSync(path.join(repo, ".kolu-gh-argv"))).toBe(false);
  });

  it("asks from the folder the branch is checked out in", async () => {
    git(
      "-c",
      "user.name=kolu",
      "-c",
      "user.email=kolu@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    const elsewhere = fs.mkdtempSync(
      path.join(os.tmpdir(), "kolu-branch-pr-wt-"),
    );
    git("worktree", "add", "-b", "topic", elsewhere);
    try {
      statePr({ number: 181, state: "OPEN" }, elsewhere);
      expect(
        await firstFrame({ kind: "of-branch", branch: "topic" }),
      ).toMatchObject({ kind: "ok", value: { number: 181 } });
      // ASKED IN THE FOLDER THE BRANCH IS CHECKED OUT IN — a worktree cut off
      // the repository the work names — because that is where git's push
      // configuration for this branch lives.
      expect(
        fs.readFileSync(path.join(elsewhere, ".kolu-gh-argv"), "utf8"),
      ).toMatch(/^pr view --json /);
      expect(fs.existsSync(path.join(repo, ".kolu-gh-argv"))).toBe(false);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("runs gh once for a terminal and a work on the same branch of a linked worktree", async () => {
    git(
      "-c",
      "user.name=kolu",
      "-c",
      "user.email=kolu@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    const elsewhere = fs.mkdtempSync(
      path.join(os.tmpdir(), "kolu-branch-pr-wt-"),
    );
    git("worktree", "add", "-b", "topic", elsewhere);
    statePr({ number: 181, state: "OPEN" }, elsewhere);
    // THE TERMINAL, the way the PR sensor feeds it: a context built from git's
    // own reading of the folder the terminal sits in.
    const info = await resolveGitInfo(elsewhere);
    if (!info.ok) throw new Error("git could not read the worktree");
    const heard = Promise.withResolvers<PrResult>();
    const terminal = prLookups.subscribe((pr) => {
      if (pr.kind !== "pending") heard.resolve(pr);
    }, log);
    terminal.setGit({
      repoRoot: info.value.repoRoot,
      ask: { kind: "checked-out", branch: info.value.branch },
      remoteUrl: info.value.remoteUrl,
    });
    try {
      // THE WORK, asked by the repository it names and the branch.
      expect(
        await firstFrame({ kind: "of-branch", branch: "topic" }),
      ).toMatchObject({ kind: "ok", value: { number: 181 } });
      expect(await heard.promise).toMatchObject({
        kind: "ok",
        value: { number: 181 },
      });
      expect(ghRuns()).toBe(1);
    } finally {
      terminal.stop();
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("asks gh again when the branch's remote-tracking ref moves, and not after a commit", async () => {
    git(
      "-c",
      "user.name=kolu",
      "-c",
      "user.email=kolu@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    statePr({ number: 181, state: "OPEN" });
    const frames: unknown[] = [];
    const work = Effect.runFork(
      Stream.runForEach(
        branchPrStream(
          {
            repoPath: repo,
            ask: { kind: "of-branch", branch: "fix-the-parser" },
          },
          log,
        ),
        (frame) => Effect.sync(() => frames.push(frame)),
      ),
    );
    try {
      expect(await until(() => frames.length > 0, 10_000)).toBe(true);
      // The work's watches attach and settle; whatever they asked has run.
      await sleep(PAST_THE_FLOOR_MS);
      const settled = ghRuns();

      // A COMMIT moves nothing on the remote side: nothing is asked.
      git(
        "-c",
        "user.name=kolu",
        "-c",
        "user.email=kolu@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "local work",
      );
      await sleep(PAST_THE_FLOOR_MS);
      expect(ghRuns()).toBe(settled);

      // A PUSH moves the branch's remote-tracking ref: gh is asked again.
      git("update-ref", "refs/remotes/origin/fix-the-parser", "HEAD");
      expect(await until(() => ghRuns() > settled, 10_000)).toBe(true);
    } finally {
      await Effect.runPromise(Fiber.interrupt(work));
    }
  }, 40_000);

  it("asks about ONE pull request by number", async () => {
    statePr({ number: 181, state: "OPEN" });
    expect(await firstFrame({ kind: "number", number: 181 })).toMatchObject({
      kind: "ok",
      value: { number: 181 },
    });
    expect(fs.readFileSync(path.join(repo, ".kolu-gh-argv"), "utf8")).toMatch(
      /^pr view 181 --json /,
    );
  });

  it("keeps no answer once the folder has left the branch", async () => {
    statePr({ number: 181, state: "OPEN" });
    fs.writeFileSync(path.join(repo, ".kolu-switch"), "");
    const frame = (await firstFrame({
      kind: "of-branch",
      branch: "fix-the-parser",
    })) as { kind: string };
    // Which of the two depends on whether the lookup's answer or the checkout
    // answer lands first; both say kolu has no pull request to report.
    expect(["pending", "absent"]).toContain(frame.kind);
  });

  it("a detached HEAD has no pull request, and gh is not run", async () => {
    git(
      "-c",
      "user.name=kolu",
      "-c",
      "user.email=kolu@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    git("checkout", "--detach");
    statePr({ number: 181, state: "OPEN" });
    expect(
      await githubForgeAdapter.resolve(
        {
          repoRoot: repo,
          ask: { kind: "checked-out", branch: "fix-the-parser" },
          remoteUrl: null,
        },
        "context",
        undefined,
      ),
    ).toEqual({ kind: "absent" });
    expect(fs.existsSync(path.join(repo, ".kolu-gh-argv"))).toBe(false);
  });

  it("a folder git cannot read is unavailable, not absent", async () => {
    // git failing to answer is a FAILURE, not "this folder is on another
    // branch": a missing git, a timeout or a folder that is no repository must
    // never read as "there is no pull request".
    const notARepository = fs.mkdtempSync(
      path.join(os.tmpdir(), "kolu-branch-pr-plain-"),
    );
    try {
      const result = await githubForgeAdapter.resolve(
        {
          repoRoot: notARepository,
          ask: { kind: "checked-out", branch: "fix-the-parser" },
          remoteUrl: null,
        },
        "context",
        undefined,
      );
      expect(result.kind).toBe("unavailable");
    } finally {
      fs.rmSync(notARepository, { recursive: true, force: true });
    }
  });

  it("says UNSUPPORTED for a remote no adapter serves, without asking gh", async () => {
    // The remote is resolved off the CHECKOUT, and the dispatch routes on it:
    // a non-GitHub remote never reaches `gh` (a repo with one would make the
    // stand-in exit 2 and this read `unavailable` instead).
    git("remote", "set-url", "origin", "https://codeberg.org/kolu/kolu.git");
    statePr({ number: 181, state: "OPEN" });
    expect(
      await firstFrame({ kind: "of-branch", branch: "fix-the-parser" }),
    ).toEqual({
      kind: "unsupported",
    });
  });
});

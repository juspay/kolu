// @vitest-environment happy-dom
import {
  GitFailed,
  type TerminalMetadata,
  WorktreeInUse,
} from "@kolu/padi-client/surface";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** What the host answers `git.worktreeTerminals` with, per test. */
  terminals: null as null | (() => unknown),
  /** What the host answers `git.worktreeRemove` with, per test. */
  remove: null as null | (() => unknown),
  asked: [] as Array<{ worktreeRoot: string }>,
  removed: [] as Array<{ worktreeRoot: string }>,
  toast: {
    loading: vi.fn(() => "toast-id"),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("solid-sonner", () => ({ toast: h.toast }));

vi.mock("../wire", () => ({
  activePadiRpc: {
    git: {
      worktreeTerminals: (input: { worktreeRoot: string }) => {
        h.asked.push(input);
        if (!h.terminals) throw new Error("worktreeTerminals not expected");
        return h.terminals();
      },
      worktreeRemove: (input: { worktreeRoot: string }) => {
        h.removed.push(input);
        if (!h.remove) throw new Error("worktreeRemove not expected");
        return h.remove();
      },
    },
  },
}));

import type { TerminalStore } from "./useTerminalStore";
import { useWorktreeOps, worktreeRemovalOf } from "./useWorktreeOps";

const ROOT = "/repo/.worktrees/feat";
const tile = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as TerminalId;
const split = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" as TerminalId;
const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc" as TerminalId;

/** A terminal record carrying only what the worktree path reads: its arm and
 *  its git fact. The rest of `TerminalMetadata` is not looked at here. */
const metaIn = (git: unknown): TerminalMetadata =>
  ({ state: "active", git }) as unknown as TerminalMetadata;

const inWorktree = metaIn({
  kind: "repo",
  info: {
    repoRoot: ROOT,
    repoName: "repo",
    branch: "feat",
    isWorktree: true,
    mainRepoRoot: "/repo",
    remoteUrl: null,
    isBare: false,
  },
});

function ops() {
  const killed: TerminalId[] = [];
  // Only the two reads `useWorktreeOps` makes: a terminal's arm, and the
  // family a close takes with it.
  const store = {
    getMetadata: () => inWorktree,
    getTilePaneIds: (id: TerminalId) => [id, split],
  } as unknown as TerminalStore;
  const worktree = useWorktreeOps({
    store,
    handleCreate: () => Effect.die("not used"),
    handleKillWithSubs: (id) => Effect.sync(() => void killed.push(id)),
    handleDiscard: () => Effect.die("not used"),
  });
  return { worktree, killed };
}

beforeEach(() => {
  h.terminals = null;
  h.remove = null;
  h.asked.length = 0;
  h.removed.length = 0;
  for (const spy of Object.values(h.toast)) spy.mockClear();
});

describe("worktreeRemovalOf — the host's answer, minus the family being closed", () => {
  it("offers removal of the root when only the closing tile stands in it", () => {
    expect(worktreeRemovalOf(ROOT, [tile], [tile])).toEqual({
      eligible: true,
      root: ROOT,
    });
  });

  it("offers removal when the tile's own splits are the others inside", () => {
    // The splits close with the tile, so they cannot keep the worktree.
    expect(worktreeRemovalOf(ROOT, [split, tile], [tile, split])).toEqual({
      eligible: true,
      root: ROOT,
    });
  });

  it("offers removal when the host counts nobody — the tile stood elsewhere", () => {
    expect(worktreeRemovalOf(ROOT, [], [tile])).toEqual({
      eligible: true,
      root: ROOT,
    });
  });

  it("withholds removal while any terminal outside the family is inside", () => {
    expect(worktreeRemovalOf(ROOT, [tile, other], [tile, split])).toEqual({
      eligible: false,
      reason: "sharedWithOtherTerminals",
    });
    expect(worktreeRemovalOf(ROOT, [other], [tile])).toEqual({
      eligible: false,
      reason: "sharedWithOtherTerminals",
    });
  });
});

describe("worktreeRemovalFor — what the close dialog may offer", () => {
  it("answers undefined, with no call, for a terminal outside a linked worktree", async () => {
    const { worktree } = ops();
    for (const git of [
      { kind: "none" },
      { kind: "unresolved" },
      {
        kind: "repo",
        info: { repoRoot: "/repo", isWorktree: false, mainRepoRoot: "/repo" },
      },
    ])
      expect(
        await Effect.runPromise(worktree.worktreeRemovalFor(tile, metaIn(git))),
      ).toBeUndefined();
    expect(h.asked).toEqual([]);
  });

  it("asks about the snapshot's root and folds the answer minus the family", async () => {
    h.terminals = () => Effect.succeed({ ids: [tile, split, other] });
    const { worktree } = ops();
    expect(
      await Effect.runPromise(worktree.worktreeRemovalFor(tile, inWorktree)),
    ).toEqual({ eligible: false, reason: "sharedWithOtherTerminals" });
    expect(h.asked).toEqual([{ worktreeRoot: ROOT }]);
  });

  it("turns a failed ask into checkFailed, carrying the host's words", async () => {
    h.terminals = () =>
      Effect.fail(new GitFailed({ detail: "EACCES: permission denied" }));
    const { worktree } = ops();
    expect(
      await Effect.runPromise(worktree.worktreeRemovalFor(tile, inWorktree)),
    ).toEqual({
      eligible: false,
      reason: "checkFailed",
      words: "EACCES: permission denied",
    });
  });
});

describe("handleKillWorktree — the removal the dialog confirmed", () => {
  it("closes the family, then sends exactly the root it was handed", async () => {
    h.remove = () => Effect.succeed(undefined);
    const { worktree, killed } = ops();
    await Effect.runPromise(worktree.handleKillWorktree(tile, ROOT));
    expect(killed).toEqual([tile]);
    expect(h.removed).toEqual([{ worktreeRoot: ROOT }]);
    expect(h.toast.success).toHaveBeenCalledWith("Worktree removed", {
      id: "toast-id",
    });
  });

  it("reports a WorktreeInUse answer as kept, not as a failure", async () => {
    h.remove = () => Effect.fail(new WorktreeInUse({ terminals: 1 }));
    const { worktree } = ops();
    await Effect.runPromise(worktree.handleKillWorktree(tile, ROOT));
    expect(h.toast.warning).toHaveBeenCalledWith(
      "Worktree kept — another terminal is still in it",
      {
        id: "toast-id",
        description: "1 terminal is still in this worktree, so it was kept.",
      },
    );
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("reports any other failure as a failure, with the host's words", async () => {
    h.remove = () => Effect.fail(new GitFailed({ detail: "fatal: locked" }));
    const { worktree } = ops();
    await Effect.runPromise(worktree.handleKillWorktree(tile, ROOT));
    expect(h.toast.error).toHaveBeenCalledWith(
      "Failed to remove worktree: fatal: locked",
      { id: "toast-id" },
    );
    expect(h.toast.warning).not.toHaveBeenCalled();
  });
});

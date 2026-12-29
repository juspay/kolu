import type { TerminalId } from "kolu-common/surface";
import { describe, expect, it } from "vitest";
import { worktreeRemovalOf } from "./useWorktreeOps";

const ROOT = "/repo/.worktrees/feat";
const tile = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as TerminalId;
const split = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" as TerminalId;
const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc" as TerminalId;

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

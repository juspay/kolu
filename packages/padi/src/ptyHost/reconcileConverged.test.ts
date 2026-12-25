/**
 * WHY A CONVERGE DID NOT ADOPT — the one reading that decides whether kolu
 * restores the saved session by itself (it replaced a running kaval) or parks
 * it for the restore card (nothing was running). A machine restart must keep
 * the card; a deploy that recycled a skewed kaval must not.
 */

import type { ConvergenceIdentity } from "@kolu/surface-daemon";
import type { ConvergenceOutcome } from "@kolu/surface-daemon-supervisor";
import { describe, expect, it } from "vitest";
import { readConvergence } from "./reconcileConverged.ts";

/** The running daemon a drain or a report names — its fields are not read. */
const RUNNING = {} as ConvergenceIdentity;

describe("readConvergence", () => {
  it("a recycle or a drain that SPAWNED FRESH replaced a running kaval", () => {
    const replaced: ReadonlyArray<ConvergenceOutcome> = [
      { kind: "recycled", bind: { kind: "spawned-fresh" } },
      {
        kind: "drained-replacing",
        axis: "contract",
        running: RUNNING,
        bind: { kind: "spawned-fresh" },
      },
    ];
    for (const outcome of replaced)
      expect(readConvergence(outcome)).toEqual({
        kind: "not-adopted",
        why: "kolu-replaced-it",
      });
  });

  it("finding none running keeps the card", () => {
    const none: ReadonlyArray<ConvergenceOutcome> = [
      { kind: "spawned-fresh" },
      { kind: "not-adopted" },
      { kind: "recycled", bind: { kind: "refused-or-failed" } },
      {
        kind: "mismatch-reported",
        running: RUNNING,
        bind: { kind: "spawned-fresh" },
      },
    ];
    for (const outcome of none)
      expect(readConvergence(outcome)).toEqual({
        kind: "not-adopted",
        why: "none-was-running",
      });
  });

  it("an adoption is an adoption, as the supervisor's own rule says", () => {
    expect(readConvergence({ kind: "adopted" })).toEqual({ kind: "adopted" });
  });
});

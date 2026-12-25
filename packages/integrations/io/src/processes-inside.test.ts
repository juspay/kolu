/** THE FOLD, against hand-written readings — the Mac's shapes on a Linux lane.
 *
 *  The read itself is the helper's to prove (its own CI looks at a real Mac,
 *  and `processes-inside.live.test.ts` looks at this one), so what is left to
 *  pin here is kolu's rule over whatever the helper says: the folder and
 *  everything under it, a sibling that merely shares a name prefix is not
 *  inside, a `U` row is that pid's alone, and a blind cwd source is UNKNOWN
 *  rather than a folder nobody is in. */

import { emptySnapshotReading, type SnapshotReading } from "osfacts-client";
import { describe, expect, it } from "vitest";
import { countProcessesInside, isInsideFolder } from "./processes-inside.ts";

/** A reading with the given cwds, unreadable rows and source errors. */
function reading(over: Partial<SnapshotReading> = {}): SnapshotReading {
  return { ...emptySnapshotReading(), ...over };
}

describe("isInsideFolder", () => {
  it("counts the folder itself and anything below it, and nothing beside it", () => {
    expect(isInsideFolder("/srv/wt", "/srv/wt")).toBe(true);
    expect(isInsideFolder("/srv/wt", "/srv/wt/sub")).toBe(true);
    expect(isInsideFolder("/srv/wt", "/srv/wt-2")).toBe(false);
    expect(isInsideFolder("/srv/wt", "/srv/other")).toBe(false);
    expect(isInsideFolder("/", "/anything")).toBe(true);
  });
});

describe("countProcessesInside", () => {
  it("finds a cwd equal to the folder", () => {
    expect(
      countProcessesInside(
        reading({ cwds: [{ pid: 10, cwd: "/srv/wt" }] }),
        "/srv/wt",
      ),
    ).toEqual({ kind: "read", count: 1 });
  });

  it("finds a cwd under a Mac's private folder", () => {
    // The shape a Mac hands back: the worktree is spelled `/private/var/...`,
    // which is the native real path of `/var/...`. Compared by what the fold
    // was handed, so this lane exercises it.
    const dir = "/private/var/folders/xy/9t8k/T/kolu-work-wt";
    expect(
      countProcessesInside(
        reading({
          cwds: [
            { pid: 11, cwd: dir },
            { pid: 12, cwd: `${dir}/sub/dir` },
          ],
        }),
        dir,
      ),
    ).toEqual({ kind: "read", count: 2 });
  });

  it("does not count a sibling folder that shares a name prefix", () => {
    expect(
      countProcessesInside(
        reading({
          cwds: [
            { pid: 13, cwd: "/srv/wt-of-another-work" },
            { pid: 14, cwd: "/srv/wt2" },
          ],
        }),
        "/srv/wt",
      ),
    ).toEqual({ kind: "read", count: 0 });
  });

  it("skips a `U cwd` row — that pid's alone — and keeps the rest", () => {
    expect(
      countProcessesInside(
        reading({
          cwds: [{ pid: 15, cwd: "/srv/wt" }],
          unreadable: [{ pid: 16, facet: "cwd", errno: "EACCES" }],
        }),
        "/srv/wt",
      ),
    ).toEqual({ kind: "read", count: 1 });
  });

  it("answers UNKNOWN, with the reading's words, when the cwd source went blind", () => {
    expect(
      countProcessesInside(
        reading({
          cwds: [],
          errors: [{ source: "proc_pidinfo", facet: "cwd", code: "EPERM" }],
        }),
        "/srv/wt",
      ),
    ).toEqual({
      kind: "unknown",
      words: "proc_pidinfo[cwd]=EPERM",
    });
  });

  it("answers nobody for an empty reading", () => {
    expect(countProcessesInside(reading(), "/srv/wt")).toEqual({
      kind: "read",
      count: 0,
    });
  });
});

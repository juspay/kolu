// @vitest-environment happy-dom
/** WHAT THE SWITCHER'S ROWS SAY — order, and the name-clash mark.
 *
 *  The rows are grouped by machine in the order the machines are first seen,
 *  and within a machine in the fleet's own order. Two terminals on one
 *  machine with the same repository and branch both carry a `#…` mark in
 *  their name and in their search words; the same name on another machine
 *  does not, because the machine chip separates them. */

import { LOCAL_HOST, type HostKey } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { expect, it, vi } from "vitest";

vi.mock("../wire", () => ({
  padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
  hostKeys: () => [LOCAL_HOST],
  interpretClientError: () => {},
}));

import type { FleetTerminalRow } from "./fleetTerminals";
import { terminalPalette } from "./fleetActions";

const OTHER: HostKey = { kind: "remote", target: "build-box" };

const metaAt = (branch = "main") =>
  ({
    cwd: "/work/kolu",
    git: {
      kind: "repo",
      info: {
        repoRoot: "/work/kolu",
        repoName: "kolu",
        worktreePath: "/work/kolu",
        branch,
        mainRepoRoot: "/work/kolu",
      },
    },
    state: {
      kind: "active",
      foreground: null,
      agent: null,
      pr: { kind: "absent" },
    },
    restoreTarget: null,
    intent: null,
  }) as never;

const row = (
  host: HostKey,
  id: string,
  recencyAt: number,
): FleetTerminalRow => ({
  host,
  id: id as TerminalId,
  recencyAt,
  meta: metaAt(),
});

it("groups by machine as first seen, marks a same-machine clash, and leaves another machine's same name alone", () => {
  // The fleet is ranked by activity, so a machine's rows are not contiguous:
  // the second localrow sits after the other machine's row in this list.
  const fleet = [
    row(LOCAL_HOST, "aaaa1111", 30),
    row(OTHER, "bbbb2222", 20),
    row(LOCAL_HOST, "cccc3333", 10),
  ];
  const palette = terminalPalette(
    () => fleet,
    () => [LOCAL_HOST, OTHER],
    () => LOCAL_HOST,
    () => {},
    () => {},
  );
  const actions = palette.rows();

  expect(actions.map((one) => one.name)).toEqual([
    "main #aaaa",
    "main #cccc",
    "main",
  ]);
  expect(actions.map((one) => one.description)).toEqual([
    "kolu",
    "kolu",
    "kolu",
  ]);
  expect(
    actions.map((one) =>
      one.row?.kind === "terminal" ? one.row.terminalId : null,
    ),
  ).toEqual(["aaaa1111", "cccc3333", "bbbb2222"]);

  // The clash mark is in the search words too, and only on the clashing pair.
  expect(
    actions[0]?.row?.kind === "terminal" && actions[0].row.searchText,
  ).toContain("#aaaa");
  expect(
    actions[1]?.row?.kind === "terminal" && actions[1].row.searchText,
  ).toContain("#cccc");
  const other = actions[2]?.row;
  expect(other?.kind).toBe("terminal");
  if (other?.kind === "terminal") {
    expect(other.searchText).not.toContain("#");
    expect(other.branchLabel).toBe("main");
  }
});

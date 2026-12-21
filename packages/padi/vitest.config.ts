import {
  DaemonShardSequencer,
  PADI_SIDE_BY_SIDE_TESTS,
} from "@kolu/daemon-test-gate/shardSequencer";
import { defineConfig } from "vitest/config";

// The two files only their OWN lanes run, because they need what those lanes
// build: `ci::upgrade-window` (the previous release's kaval and padi) and
// `ci::agent-models` (two real agent-distro packages). Named HERE, not as
// `--exclude` flags on the `test:daemon` script: once a config declares
// `projects`, vitest hands a command-line `--exclude` to none of them, so a
// flag would leave both files in the daemon lane.
const ON_REQUEST_TESTS = [
  "src/upgradeWindow/previousRelease.e2e.test.ts",
  "src/agentDistro/realPackages.e2e.test.ts",
];

export default defineConfig({
  test: {
    // WHICH LANE A PADI TEST FILE BELONGS TO is said here, as three projects
    // that between them hold every `src/**/*.test.ts` file exactly once:
    //
    //  - `serial`: every file the two lists do not name, one at a time. The
    //    padi suite owns real subprocesses, sockets, and PTYs, and serial
    //    files keep their liveness checks measuring the subject, not
    //    contention created by sibling test files.
    //  - `side-by-side`: the dial suite's three kaval-deadline files,
    //    `PADI_SIDE_BY_SIDE_TESTS`. Nearly all of their 258 s is waiting on
    //    product deadlines — three 60 s probes, a 75 s loop with kaval
    //    stopped, a 25 s silence bound — so overlapped they take as long as
    //    the longest, ~123 s. Only those three: each makes its own state roots
    //    under its own runtime root and holds nothing machine-wide. They
    //    overlap each other and nothing else — vitest runs a project with its
    //    own `sequence.groupOrder` as a group of its own, before the serial
    //    files. Two of their assertions can feel load (the margin in "padi
    //    binds within its spawner's budget…" and "every RPC resolves" in
    //    "does NOT recycle a kaval that answers late"): a failure there sends
    //    the three back to serial, it never loosens the assertion.
    //  - `on-request`: `ON_REQUEST_TESTS` above, serial too. The daemon lane
    //    (`test:daemon`: `--project=!on-request`) runs every project but this
    //    one, so a project added later joins the lane instead of running
    //    nowhere; the two owning lanes name their file by path, which finds
    //    it in this project.
    //
    // `serial` excludes exactly what the other two include, from the same two
    // lists, so no file can run twice or not at all.
    // `src/testLanes.watchdog.test.ts` holds that on the value this file
    // exports: a fourth project, or an `exclude` anywhere else, turns it red.
    fileParallelism: false,
    // Scrub the production daemon-locator env in every worker so a test can
    // never reach a live daemon (#1334 adversary path). See @kolu/daemon-test-gate.
    setupFiles: ["@kolu/daemon-test-gate/setup"],
    // Under `--shard` (the sharded `ci::daemon` lane) deal this package's
    // files to the slices by measured time, so its few long files do not all
    // land on one machine. Unsharded runs are untouched.
    sequence: { sequencer: DaemonShardSequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "serial",
          include: ["src/**/*.test.ts"],
          exclude: [...PADI_SIDE_BY_SIDE_TESTS, ...ON_REQUEST_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "side-by-side",
          include: [...PADI_SIDE_BY_SIDE_TESTS],
          fileParallelism: true,
          maxWorkers: 3,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "on-request",
          include: ON_REQUEST_TESTS,
        },
      },
    ],
  },
});

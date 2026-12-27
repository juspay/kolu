# @kolu/daemon-test-gate

The test-infrastructure leaf that makes it **structurally impossible** for a bare
`vitest` run to fork real daemons and OOM the workstation
([#1375](https://github.com/juspay/kolu/issues/1375)), or for a test to reach the
live production daemons through inherited env
([#1334](https://github.com/juspay/kolu/issues/1334)).

A **zero-production-dependency leaf**, consumed as a **devDependency only** by every
package whose tests fork real OS processes (the spawner set spans ten packages above
and below the daemon stack, so no domain-package home is legal without a workspace
cycle — a devDep arrow creates none). It is test infrastructure — a bounded gate,
never a volatility receptacle.

## Install

```jsonc
// package.json — devDependencies only
"@kolu/daemon-test-gate": "workspace:*"
```

Wire the per-worker env scrub once, in the package's `vitest.config.ts`:

```ts
export default defineConfig({ test: { setupFiles: ["@kolu/daemon-test-gate/setup"] } });
```

## Use

```ts
import { describeDaemon, assertDaemonSpawnAllowed } from "@kolu/daemon-test-gate";

// A describe block that only runs under KOLU_DAEMON_TESTS=1 (default OFF).
describeDaemon("real kaval boot", () => {
  it("adopts a live daemon", async () => { /* forks a real daemon */ });
});

// The runtime leash the spawn helpers call at the moment of a real fork —
// throws in a test context when the gate is OFF, so helper indirection can't
// smuggle a fork past the gate.
assertDaemonSpawnAllowed("a kaval daemon");
```

## Three spawn-gate primitives

- **`describeDaemon(name, fn)`** — a `describe` that runs only under `KOLU_DAEMON_TESTS=1`.
- **`assertDaemonSpawnAllowed(what?)`** — the runtime spawn leash (throws when gated OFF in a test context).
- **`./setup`** — the per-worker env scrub (blinds every worker to the production daemon locators + the `KOLU_ROLE` master key).

Run the gated suites with `just test-daemon` (CI/pu-only); a bare `pnpm test:unit`
stays fork-free by default.

## Dealing the daemon lane's files (`./shardSequencer`)

`ci::daemon` is sharded: each machine it gets runs every package's
`test:daemon` with the same vitest `--shard=<i>/<n>`. vitest's own split is
blind to cost and put padi's and kaval's long files in one slice.
`./shardSequencer` is what those two packages wire instead:

- **`DaemonShardSequencer`** — vitest's sequencer with `shard` replaced. Set it
  as the root `test.sequence.sequencer` of a package's `vitest.config.ts`. It
  prints one line per sharded run:
  `daemon-shard: <i>/<n> <package>: <k> files; listed: <names>`.
- **`DAEMON_SHARD_TABLE`** — the slow files and their measured seconds, across
  packages. A row's files always share a slice.
- **`PADI_SIDE_BY_SIDE_TESTS`** — padi's three kaval-deadline dial files, the
  one list of files that run side by side. padi's `vitest.config.ts` uses it
  as the `include` of its `side-by-side` project and in the `exclude` of its
  `serial` one, and the table holds it as one row, so the three overlap on one
  machine. Every other padi file runs one at a time.
- **`dealShards(files, count)`** / **`dealTable(count)`** — the pure deal: the
  whole table longest-first to the lightest slice, then the package's other
  files in path order to the lightest slice at weight 1.
- **`sliceAt(slices, index)`** — the slice at an index, or a throw. Both the
  deal and the sequencer read a slice through it, so an index outside the deal
  fails the run instead of dropping a file or keeping an empty slice.

**The table only affects balance.** Every file of a package lands in exactly
one slice whether or not the table names it, so a stale number costs seconds,
never a test. `shardSequencer.test.ts` holds that over the real padi and kaval
file lists, fails on a table path that no longer exists (so a renamed
side-by-side file goes red instead of quietly running serially), and holds
the side-by-side files to one slice. Unsharded runs never reach the deal. Do
not make a row's seconds a guess: they are the files' own vitest times from a
run of the lane.

## CI reap (`just _reap-ci-run`)

The same package ships the end-of-run janitor `test-daemon` and `just test`
trap on EXIT. It deletes leftover `padi-dial-rt-*` / `padi-dial-sr-*` /
`kolu-scroll-fifo-*` roots (killing FIFO `cat` readers first) and
SIGTERM→SIGKILLs leftover kaval/padi/node-pty helpers whose command names
one of those prefixes. A live `KOLU_DAEMON_BIND_PID` is left untouched
(a peer run). Production `forever` daemons never match those prefixes
and are not touched. Create sites import `PADI_DIAL_RT_PREFIX` /
`PADI_DIAL_SR_PREFIX` so the leftover class stays one string.

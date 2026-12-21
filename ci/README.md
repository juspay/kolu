# kolu CI

kolu's CI is a pipeline driven by [odu](https://github.com/juspay/odu),
gating on `x86_64-linux`. The executable source of truth is
[`mod.just`](mod.just): its `default` recipe defines the DAG, and odu expands
each reachable recipe into a node per platform the run names.

## Run it

Run the pipeline locally on the current platform:

```sh
just ci
```

Run one recipe without posting GitHub statuses:

```sh
just ci::e2e
```

Run the canonical multi-platform pipeline:

```sh
nix run ./ci#odu -- ci run
```

Only odu posts GitHub commit statuses. Add its live NDJSON feed when another
tool is supervising the run:

```sh
nix run ./ci#odu -- ci run --progress json
```

Attach a terminal dashboard to a run already in progress:

```sh
nix run ./ci#odu -- ci attach
# or
just ci::attach
```

## Platforms and hosts

Every reachable recipe is attributed for both `x86_64-linux` and
`aarch64-darwin`, but a run only covers the platforms it names. This repo gates
on **`x86_64-linux`** — that is what `ci/protect` pins and what agents run.
Add `aarch64-darwin` explicitly (`platforms=`, or `--platform aarch64-darwin`
for `just ci::protect`) when you actually want the darwin lane. Darwin's Nix
closure is built on every push by `.github/workflows/nix-cache.yml`, which is
darwin-only for exactly that reason — the linux closure is warmed by this
pipeline itself (below).

Lane hosts come from `$ODU_HOSTS`, then `~/.config/odu/hosts.json`, with
`~/.config/justci/hosts.json` accepted as the legacy location. A localhost lane
runs against the current checkout. A remote lane fetches the pushed commit into
its own workspace.

Linux runs lease an idle warm Incus container from the configured venue pool.
Odu owns the lease for the life of the run and releases it when the run ends.
The coordinator-side maintenance commands are:

```sh
just ci::pool-status
just ci::pool-ensure
```

## Pipeline nodes

The [`default` recipe](./mod.just) is the executable inventory of required
nodes. Do not copy that membership into documentation: odu expands the recipes
reachable from that root, applies the platform attributes in the same file, and
uses the resulting set for protected statuses.

The DAG groups work by responsibility:

- Nix and packaging recipes build the root flake, independent subflakes,
  package hashes, smoke targets, and upgrade windows.
- Code-quality recipes own formatting, linting, unit/daemon coverage, and the
  osfacts checks.
- Browser recipes own end-to-end behavior and its append-only governance
  ledger.
- Living-documentation and example recipes prove Surface examples remain
  buildable and the rendered outputs stay synchronized.

For the exact current membership and dependency edges, inspect
[`ci/mod.just`](./mod.just); local entry points and their dependency-bearing
wrappers live in the root [`justfile`](../justfile).

`nix` builds every runnable-Kolu flake output for the lane's system and runs
that flake's evaluation gate. The independent website, Surface examples, Solid
Browser example, and Odu flakes are separate nodes. `home-manager` builds its
own example flake: Darwin checks activation and launchd configuration, while
Linux builds the NixOS configuration and runs its VM tests. Workspace
typechecking is a flake check, so `nix build .#default` alone is not a type
proof: Vite and `tsx` transpile without checking types.

The `daemon` node is separate from `unit` because it forks real padi and kaval
processes. Keeping it explicit prevents the default-off daemon suites from
silently disappearing from CI.

`agent-models` and `agent-published` are lanes rather than Nix checks because
each needs something the build sandbox withholds. `agent-models` runs padi's
model call against two real agent-distro packages — this tree's floor and
upstream's package from the commit before `--models` existed — and real
launchers want a writable `HOME`, with a listing harness asking its own
catalogue. `agent-published` reads upstream's published index over HTTPS and
pulls that closure from upstream's binary cache, because the package a host
serves is the one kolu delivered, never this tree's floor. It runs
kolu-server's own delivery pull twice, as a host on Nix 2.34 (sent the
content-addressed form) and on Nix 2.35 (sent the signed form), each into an
empty scratch store from that cache alone, with both Nixes from kolu's pin. It
is red while either kind of host cannot take the published package, or kolu's
contract calls something that package cannot answer.

## The cache is warmed by the run

Linux CI builds for kolu's own binary cache. `ci/flake-build --link` leaves
`result-<flake>` out-links in the repo root, and odu pushes each closure to
the substituter `flake.nix`'s `nixConfig` already declares when the node exits
0. A push failure reddens the node, so a green `ci::nix` means "built **and**
warmed".

`nix` also carries `[metadata("odu:pin")]`, so on a run on the **default
branch** odu holds that closure under the pin `juspay/kolu@master/<system>` and
GC never collects master's linux build. It is the same pin name
`.github/workflows/nix-cache.yml` makes for `aarch64-darwin`; a run on any other
branch pushes as usual and pins nothing.

What starts that run is the `linux-pin` job in
`.github/workflows/nix-cache.yml`: on every push to master it asks the pod
(`https://odu-k3s.rooster-blues.ts.net`) to run `ci::nix@x86_64-linux` for the
commit that just landed, in the pod's own clone, which `--branch master` makes
it fetch and move onto that commit first. The job waits for the run and is red
when it fails, so master's linux pin follows master's newest green commit
instead of whoever last started a run by hand. It runs on master pushes only —
a pull request must not move the pod's clone, and the `ODU_TOKEN` the job sends
is a repo secret. On a pull request it only ever skips, so there is nothing to
gate on and `ci/protect` leaves it out of the required set (that script's one
exemption from "every job in the workflow is a gated context").

| Node | Flake | Out-link prefix |
| --- | --- | --- |
| `nix` | `.` | `result-root` |
| `website-nix` | `./website` | `result-website` |
| `odu-nix` | `./ci` | `result-ci` |

One `--link` recipe per flake, so the prefixes are unique — which matters
because those three nodes run concurrently in one workspace and nix names a
multi-output build `<prefix>`, `<prefix>-1`, …

Each `--link` build drops its own prefix's links first, so what is on disk
afterwards is exactly what that invocation built — nix never removes a link a
previous run left, and a stale one is both a closure odu would push and a GC
root pinning it.

Everything else keeps `--no-link`: the two example subflakes build docsites
nobody substitutes, and `home-manager` builds NixOS toplevels and VM tests for
an example configuration.

This push is a warm: it skips what cache.nixos.org signs, so it is not
something a host can fetch from kolu's cache alone. That proof lives in
`.github/workflows/nix-cache.yml`'s `publish-closures` job, which pushes every
exposed agent whole and imports each one from the cache alone into an empty
store, on Linux and macOS.

A lane pushes only when its daemon serves `kolu-r2`: odu sets `ODU_CACHE_ORIGIN`
/ `ODU_CACHE_BUCKET` in a recipe's environment exactly when it is pushing that
lane's outputs. Whether a run pushed at all is `run_read`'s `push.target` and
the `_ci-setup` log.

## Sharding the browser lane

`e2e` is one of the two sharded nodes. It carries
`[metadata("odu:shard=4")]`, so on a
Linux run odu may borrow up to four free slots from the venue pool and give
each one up to a quarter of the Cucumber scenarios — fewer slots means bigger
slices, never uncovered ones. Four is a **ceiling, not a
reservation**: odu takes whatever the pool has free, puts the actual count in
`ODU_SHARD_TOTAL`, and numbers the slices from zero in `ODU_SHARD_INDEX`. The
recipe turns that pair into Cucumber's one-based `CUCUMBER_SHARD=<k>/<N>` and
Cucumber's own sharder splits the scenario list, so the suite stays covered
whole however many slices there are — and a malformed pair fails the node
rather than quietly running everything or nothing.

Three consequences worth knowing:

- **Each borrowed box runs its own copy of `e2e`'s dependency closure** —
  `install` — as an extra node named under the shard
  (`ci::e2e[2-of-4]::ci::install`). A node is only worth sharding when it is
  slower than that burst cost.
- **The GitHub contexts do not change.** Every slice folds into the single
  `ci::e2e@<platform>` status, whose duration is the slowest slice, so
  `just ci::protect` never grows a shard name.
- **Darwin is unaffected.** Its pool is one host, so there is no free slot to
  borrow and the lane resolves to `ODU_SHARD_TOTAL=1` — the whole suite, as
  before. The same is true of a local `just ci::e2e`, which sets neither
  variable.

## Sharding the service lane

`daemon` is the other sharded node (`[metadata("odu:shard=5")]`, the same
ceiling-not-reservation contract). `just test-daemon` turns odu's pair into one
vitest `--shard=<i>/<n>` for every daemon package, so slice `i` of every
package runs on the same machine.

Who decides which file goes to which slice:

| Package | Split |
| --- | --- |
| `@kolu/padi`, `kaval` | `DaemonShardSequencer` from [`@kolu/daemon-test-gate`](../packages/daemon-test-gate/README.md): a table of their slow files' measured seconds, dealt longest-first to the lightest slice |
| every other daemon package | vitest's own: a contiguous run of the files sorted by the SHA-1 of their path |

The lane's wall time is a handful of files that wait on real product
deadlines, and vitest's split put them all in one slice. Each sharded padi or
kaval run prints what it dealt:
`daemon-shard: <i>/<n> <package>: <k> files; listed: <names>`.

## Critical path

The large `nix` build is the shared prerequisite for every later node that
invokes `nix build` for something it builds. Their commands remain
self-contained, but start from a warmed store instead of running several Nix
builds at once:

```text
          ┌─ home-manager (Darwin checks / Linux VM tests)
          ├─ install ─── e2e (builds its own dev-mode client)
setup ────┤
          │          ┌─ website-nix ─ website-pnpm-hash-fresh
          │          ├─ surface-examples-nix
          │          ├─ solid-browser-example-nix
          └─ nix ────├─ odu-nix
                     ├─ e2e-prod
                     ├─ smoke
                     └─ pnpm-hash-fresh
```

This lengthens the critical path but lowers peak CPU, memory, and Nix-store
contention.

Two nodes start beside `nix` instead of after it, because the edge would warm
nothing they need and only delay them:

| Node | Why it does not wait for `nix` |
| --- | --- |
| `home-manager` | It builds the same kolu derivations `nix` does; Nix's per-derivation build lock makes whichever arrives second wait, never rebuild |
| `e2e` | Its two dev-mode servers are `legacyPackages` that `nix` never builds; what they share with `nix` is built once under the same lock |

## Change the pipeline

Edit [`mod.just`](mod.just). Odu respects just's OS attributes, but a
cross-platform product gate such as `home-manager` should remain one node and
select its platform-specific proof inside the recipe.

The `install` node is the single pnpm installation for a lane. Downstream pnpm
consumers must depend on it and invoke pnpm directly; concurrent installs can
corrupt the shared `node_modules`.

After changing the DAG, inspect the required status contexts:

```sh
just ci::protect --dry-run
```

## The merge gate

`just ci::protect` (the [`ci/protect`](./protect) script) sets master's
required status checks. They live in two places, and GitHub requires both:

| Where | What | Written by |
| --- | --- | --- |
| Repository ruleset | odu's DAG contexts for the gated platform | `odu ci protect` |
| Classic branch protection | exactly the `.github/workflows/nix-cache.yml` cache-warm contexts | `ci/protect` itself |

The classic list is replaced on every run, so a re-run changes nothing and a
context the workflow no longer posts leaves the gate instead of blocking every
merge. [`ci/protect`](./protect)'s header says why, and what each flag
prints.

# Kolu CI pipeline — consumed by odu (github.com/juspay/odu — npins-pinned
# by the independent `ci/flake.nix`).
#
# The runner discovers the recipe tagged [metadata("ci")] (exactly one across
# this justfile and its submodules), expands its reachable dependency subgraph,
# and fans every (recipe × platform) pair out as a pipeline node. Lane hosts
# come from hosts.json ($ODU_HOSTS → ~/.config/odu/hosts.json →
# ~/.config/justci/hosts.json); a `localhost` lane runs against the HEAD
# snapshot, remote lanes `git fetch` the pushed SHA into a writable per-SHA
# workspace on the host.
#
# odu respects just's OS attributes. A `[linux]` recipe is retained on the
# Linux lane and pruned from Darwin (and `odu protect` derives the same filtered
# status list). Keep platform-specific work tagged so unsupported nodes never
# appear on the other lane.

# A leaf may also be SHARDED across the platform's venue pool with
# `[metadata("odu:shard=N")]`. N is a CEILING, not a reservation: odu takes
# whatever slots are free (one of them is the run's own primary box), tells
# every slice the total it actually got in `ODU_SHARD_TOTAL`, and numbers the
# slices from ZERO in `ODU_SHARD_INDEX`. The leaf divides its own work from that
# pair, so the work stays whole whatever total comes back. Each borrowed box
# also runs its own copy of the leaf's dependency closure, which is what the
# `<recipe>[k-of-N]` and `<recipe>[k-of-N]::<dep>` nodes are — a leaf earns a
# shard only by being slower than that burst. Every slice folds into the ONE
# `<recipe>@<platform>` GitHub context, whose duration is the slowest slice, so
# ci/protect never grows a shard name. Our darwin pool is a single host, so
# nothing is ever free to borrow there and every darwin lane resolves to TOTAL=1.
#
# Two leaves are sharded today: `e2e` (cucumber owns the split, translated in
# `_e2e-suite`) and `daemon` (vitest
# `--shard`, which is what makes a leaf whose wall time is a handful of
# expensive files — not one long suite — divide at all). `daemon` owns its own
# translation of the zero-based `ODU_SHARD_*` pair; see the recipes below.

# Submodule recipes default to running from the submodule's directory (`ci/`),
# but commands like `nix build … --override-input flake .` and `nix develop -c`
# expect the repo root. Pin the working directory once instead of cd'ing in
# every body.
set working-directory := '..'

# Re-enter nix devShell when the runner ssh's into a remote that doesn't have
# the project's dev tools (jq/gh/pnpm/biome/…) on PATH. Skipped when already
# inside the shell so local invocations stay cheap.
nix_shell := if env('IN_NIX_SHELL', '') != '' { '' } else { 'nix develop --accept-flake-config -c' }

# Pipeline root: every recipe listed here becomes a (recipe × platform) node.
# Body is empty — the runner expands `depends_on` from this DAG and executes
# each leaf via `just --no-deps <recipe>`. `just ci` (without the runner) still
# works for single-platform local runs via the [parallel] expansion.
#
# Dependency edges exist to ORDER work, and every edge is latency: a node
# can't start until all its deps finish. The runner already fans these out
# maximally, so the wall-clock is the *critical path* — the longest dependency
# chain. We keep that path as short as honestly possible:
#
#   * `nix` owns the runnable Kolu flake: packages, checks, and dev shells,
#     plus its whole-flake evaluation/schema gate.
#   * Website, example, and CI-tool Nix outputs live in independent subflakes.
#     Their nodes depend on `nix` so Nix builds do not fight over CPU, memory,
#     and store locks; each remains a separate status and source boundary.
#   * Every other node that invokes `nix build` for something `nix` builds
#     depends on `nix`: e2e-prod's `.#koluBin`, smoke's `.#default`, and the
#     pnpm hash rebuild. Their
#     commands remain self-contained, but start from a warmed store after the
#     root evaluator/build process has exited instead of competing with it for
#     CPU, memory, and Nix locks.
#   * `home-manager` and `e2e` are the two deliberate exceptions — each
#     recipe owns why. For both, the edge guards nothing and only makes the
#     node start later.
#
# The remaining edges intentionally trade critical-path length for lower peak
# contention.
#
# ONE ROOT FOR BOTH PLATFORMS, and every node it names must be enabled on each
# of them: `just` resolves an enabled recipe's dependencies when it parses the
# file, so a root naming a `[linux]`-only recipe on Darwin fails every Darwin
# command with "unknown dependency" before any recipe runs
# (`packages/tests/governance/ciDefaultLists.test.ts` holds that).
[linux]
[macos]
[parallel]
[metadata("ci")]
default: nix agent-flake-nix agent-bake agent-models agent-published website-nix website-pnpm-hash-fresh surface-examples-nix solid-browser-example-nix odu-nix home-manager e2e e2e-prod e2e-governance dev-smoke smoke fmt biome unit daemon upgrade-window surface-example-build surface-app-example-build pnpm-hash-fresh

# Single per-platform `pnpm install`. The runner fans every recipe out into
# its own process and starts them all in parallel as soon as setup completes,
# so any two recipes that each shell out to `pnpm install` against the same
# workspace race and corrupt each other's node_modules (node-pty's native
# postinstall is the visible failure). Funnel every pnpm consumer through
# this node and call pnpm/biome directly downstream — do not invoke top-level
# `just <recipe>` recipes that carry their own `install` dep.
install:
    # The pinned members have no copy in this repo — graft them from their
    # npins pins first, exactly as `just install` does, or `--frozen-lockfile`
    # meets a lockfile naming a member that isn't there.
    {{ nix_shell }} just _materialize-pinned-members
    {{ nix_shell }} pnpm install --frozen-lockfile

# Verify the root pnpmDeps hash matches what fetchPnpmDeps produces from
# ./pnpm-lock.yaml. The website's independent twin is
# `website-pnpm-hash-fresh`.
#
# Two builds are required, not one: `nix build --rebuild` errors with
# "outputs ... are not valid, so checking is not possible" when the store
# path doesn't exist yet. The first `nix build` realizes the path (from
# substituter or fresh fetch); --rebuild then forces re-execution and
# compares, so a stale cached artifact at the declared hash (local store
# or cache.kolu.dev/kolu-r2) can't silently satisfy a hash that no longer
# matches the lockfile.
pnpm-hash-fresh: nix
    nix build .#pnpmDeps --no-link
    nix build --rebuild .#pnpmDeps --no-link

# The single ordinary-Nix gate for each platform:
#
# 1. Build every root-flake package, check, and dev shell for the current
#    system. Names come from the flake, so a new output cannot silently escape
#    CI (see ci/flake-build). This includes the workspace typecheck.
# 2. Run `nix flake check --no-build` as the whole-output evaluation/schema
#    gate. Step 1 already realizes the check derivations; this command exists
#    only to validate the flake structure and evaluation.
#
# `--link` IS THE PUSH: odu globs `result*` in the directory the recipe ran in
# and pushes each closure to the cache this repo already substitutes from, so
# a `--no-link` build warms nothing (`ci/README.md`, "The cache is warmed by
# the run"). Carried by the three invocations the GitHub workflow used to
# `warm`; `surface-examples-nix`, `solid-browser-example-nix` and
# `home-manager` below each own why they do not.
#
# `[metadata("odu:pin")]` HOLDS WHAT THAT PUSH LANDED: on a run on the default
# branch odu re-points the pin `juspay/kolu@master/<system>` at this closure, so
# GC never collects master's linux build. That is the same pin name
# `.github/workflows/nix-cache.yml` makes for aarch64-darwin, so the two systems
# share one naming scheme and linux needs no workflow of its own. A run on any
# other branch — every PR — still pushes, and pins nothing.
[metadata("odu:pin")]
nix:
    bash ci/flake-build --link .
    nix flake check --no-build --accept-flake-config -L

# Evaluate every remote-agent package from the exact minimal source flake baked
# into Kolu's wrappers. The package names come from Kolu's agent manifest,
# and the system comes from Nix itself: no platform or consumer-owned map can
# drift from the source flake. Keep this CI-only so a fresh `nix run` does not
# pay to evaluate remote agents it may never provision.
#
# LOAD-BEARING, not a nicety. `default.nix`'s build-input prove covers only the
# manifest's `prove` list — `padi-agent`, the attr both dial paths actually
# resolve, cannot be proven there (it references the baked source itself; see
# that file's expose/prove note). This recipe is therefore the ONLY gate on the
# exposed attrs. Delete it and a fileset gap that reaches `default` or the TUIs
# surfaces at dial time on a user's box.
#
# AND IT IS THE PURITY GATE. `--option allow-import-from-derivation false` is
# the whole claim of this lane's eval: a binder resolves
# `<baked-source>#packages.<system>.padi-agent.drvPath` with whatever store it
# has — on a fresh host that is the shipped closure and nothing else — so an
# eval that must first REALISE something (a workspace member read out of a
# build; see `pinSource` in nix/workspace.nix) goes off to compile stdenv on
# the user's machine, offline, and provisioning never ships an agent at all.
# Here the same eval fails loudly instead, naming the derivation it wanted.
agent-flake-nix: nix
    #!/usr/bin/env bash
    set -euo pipefail
    # The root flake owns the agent source tree; `just dev` bakes the same
    # derivation the production wrapper does. One attr, one derivation.
    agent_flake_ref="$(nix build .#agent-flake-source --no-link --print-out-paths --accept-flake-config)"
    system="$(nix eval --impure --raw --expr builtins.currentSystem)"
    agent_packages="$({{ nix_shell }} jq -r '.expose[]' nix/agent-packages.json)"
    [[ -n "$agent_packages" ]]
    while IFS= read -r package; do
      drv="$(nix eval --accept-flake-config --option allow-import-from-derivation false --raw "$agent_flake_ref#packages.$system.$package.drvPath")"
      case "$drv" in
        *.drv) ;;
        *) echo "$package resolved to '$drv', not a derivation path" >&2; exit 1 ;;
      esac
      # The gate's only output: a pass and an empty loop must not look alike.
      echo "agent-flake-nix: $package -> $drv"
    done <<< "$agent_packages"

# Build and schema-check the website subflake after the root Kolu build exits.
# Packages and checks are both required; the website intentionally has no
# development shell of its own. `--link` for the same reason `nix` carries it:
# the website's closure shares nothing with the root flake (`./website` pins
# its own nixpkgs), so this lane is its only writer.
website-nix: nix
    bash ci/flake-build --link --kinds packages,checks ./website
    nix flake check ./website --no-build --accept-flake-config -L

# Verify website/pnpm-lock.yaml against the website subflake's declared fixed
# output hash. The first build realizes the path; --rebuild then proves the
# cached path was not masking a stale hash.
website-pnpm-hash-fresh: website-nix
    nix build ./website#pnpm-deps --no-link
    nix build --rebuild ./website#pnpm-deps --no-link

# Build every Nix package shipped by the @kolu/surface examples. These depend
# on Kolu's workspace source and pnpm closure, so run after the root Nix gate.
#
# No `--link`: these build docsites nobody substitutes, so they stay out of
# the cache exactly as they stayed out of the GitHub workflow's warm set.
surface-examples-nix: nix
    bash ci/flake-build --kinds packages ./packages/surface/example
    nix flake check ./packages/surface/example --no-build --accept-flake-config -L

# Build the @kolu/solid-browser docsite from its independent example subflake.
# No `--link`, same reason as `surface-examples-nix`.
solid-browser-example-nix: nix
    bash ci/flake-build --kinds packages ./packages/solid-browser/example
    nix flake check ./packages/solid-browser/example --no-build --accept-flake-config -L

# Build the repository-pinned Odu coordinator from ci/flake.nix. Odu drives the
# pipeline, but its package must not make `nix run` evaluate CI tooling.
# `--link`: `./ci` pins its own nixpkgs too, so nothing else warms it.
odu-nix: nix
    bash ci/flake-build --link --kinds packages ./ci
    nix flake check ./ci --no-build --accept-flake-config -L

# Build the separate home-manager example flake. Deliberately NOT dependent on
# `nix`: `--override-input kolu .` builds the same kolu derivations `ci::nix`
# builds, and Nix's per-derivation build lock makes whichever node arrives
# second WAIT, never rebuild — so an edge guards nothing and only serializes
# this node behind the root gate. Darwin checks the activation package and
# launchd configuration. Linux checks the NixOS configuration and runs the
# service, adoption, and upgrade VM tests.
#
# No `--link`, and never add one: these outputs are NixOS system toplevels and
# VM-test runners for an EXAMPLE configuration. Nobody substitutes them, and a
# machine that did would be pulling a test fixture's system closure out of
# kolu's cache.
home-manager:
    if [ "$(uname)" = Darwin ]; then \
      bash ci/flake-build --kinds checks ./nix/home/example -- --override-input kolu .; \
    else \
      bash ci/flake-build --kinds checks --nixos-toplevels ./nix/home/example -- --override-input kolu .; \
    fi

# Boot the packaged Kolu and verify /api/health — runtime smoke that catches
# packaging regressions where `nix build` passes but the binary crashes at
# boot (e.g. missing workspace dep — see #761). smoke.sh shells out to
# `nix build .#default` itself. The `nix` dependency means that command starts
# from an already-realized path rather than competing with the full-output
# build; the node remains separate because booting the result is a distinct
# runtime proof.
smoke: nix
    {{ nix_shell }} bash dev/skills/ci/smoke.sh

# `smoke`'s dev-mode twin. `smoke` boots the PACKAGED binary; this one boots
# `just dev` and asserts the browser console is clean — the only node that
# exercises Vite's DEV module graph, which is untree-shaken and therefore the
# only place a server-only module reached through a package barrel is visible
# (kolu#2042: `node:fs` in the browser, `nix build` and the whole e2e suite
# green, `just dev` dead on load).
#
# Needs no `nix build`, so it does NOT depend on `nix` — it runs from source
# like `unit` does. `--no-deps`: ci::install already installed the workspace,
# and a second concurrent `pnpm install` corrupts the shared node_modules/.bin
# (see the funnel rule at the top of this file).
dev-smoke: install
    {{ nix_shell }} just --no-deps test-dev

# The working-tree agent bake's regression guard (#2039) — rationale lives with
# the recipe (root justfile `test-agent-bake`). Its own node because `dev-smoke`
# cannot cover it: that one enters at `_dev-parallel`, which is deliberately
# nix-free. Depends on `nix` so the realize is an already-built store lookup
# rather than a build racing ci::nix for the same drv.
agent-bake: nix
    {{ nix_shell }} just --no-deps test-agent-bake

# Padi's model call against the TWO REAL PACKAGES — this tree's floor and
# upstream's package from the commit before `--models` existed — rationale with
# the recipe (root justfile `test-agent-models`). A LANE, not a check inside
# `ci::nix`: real launchers want a writable HOME, and a harness that lists asks
# its own catalogue, neither of which the build sandbox has. Depends on
# `install` (vitest) and `nix` so both `nix build`s are already-realized
# lookups rather than builds racing ci::nix.
agent-models: install nix
    {{ nix_shell }} just --no-deps test-agent-models

# Can every kind of host take the package kolu DELIVERS — upstream's newest
# published, which is what every host actually serves — and does it answer
# every call kolu's contract makes? Rationale with the recipe (root justfile
# `test-agent-published`). A LANE because it reads upstream's HTTPS index and
# pulls that closure from upstream's binary cache; a sandboxed check has no
# network and could only stay silent, which is how the model question shipped
# unanswerable on every delivered host. RED until upstream publishes a package
# that each kind of host takes and that answers, and green then with no change
# in this repo.
agent-published: install nix
    {{ nix_shell }} just --no-deps test-agent-published

# THE E2E LANE: the whole browser suite, run against a server whose client is
# built on Solid's DEVELOPMENT runtime (`.#koluBin-solid-dev`, default.nix
# `koluBinSolidDev`), failing any scenario whose pages print a Solid dev
# diagnostic or warning (packages/tests/support/solidDevBuild.ts). One run
# gives both verdicts: every step's functional assertion, and the diagnostics
# only the running app reaches (unit and component tests already fail on
# theirs). The diagnostic codes do not exist in Solid's production engine at
# all, so this is the only build that can report them. A deploy mid-scenario
# lands on the dev-mode client too (`.#koluBin-solid-dev-next-padi-build`).
# The shipped build is driven by `e2e-prod` below.
#
# IT PASSES ON THE FIRST ATTEMPT. The lane sets no `CUCUMBER_RETRY` budget at
# all, so every scenario either passes first time or fails the lane. It used
# to narrow a shared budget to one flaky scenario (`@flaky-2440`); that flake
# was fixed at its source (juspay/kolu#2440), and a budget narrowed to nobody
# would still be a retry arm waiting to be re-pointed. `KOLU_E2E_SOLID_DEV=1`
# below asserts the server, and a diagnostic raised on any attempt fails the
# scenario for good — the verdict is carried across attempts by
# `SolidVerdictLedger` (packages/tests/support/solidDevBuild.ts), so a retry
# a developer sets locally cannot hide a finding either. A retry is what hid a
# real defect behind a green lane when the full suite also ran on the
# production build with a budget for every scenario.
# `packages/tests/governance/devLaneRetry.test.ts` holds both halves to the
# real suite.
#
# Deliberately NOT dependent on `nix`, like `home-manager`: `ci::nix` never
# builds this lane's two servers. `.#koluBin-solid-dev` and
# `.#koluBin-solid-dev-next-padi-build` are `legacyPackages`, outside the
# packages, checks and dev shells that node realizes, so the edge warmed
# nothing for them. What it cost: the dev-mode build could only START after
# `nix` had ended (measured: 10 s of build on a warm store, 44 s on a cold
# one, all of it spent after `nix`). Now the two builds run beside `ci::nix`.
# What they share with it (padi, kaval, the pnpm deps) is built once: Nix's
# per-derivation build lock makes whichever node arrives second WAIT, never
# rebuild.
#
# The sharded browser leaf (the shard contract is at the top of this file):
# the browser suite is the longest pole on the Linux lane and dwarfs the burst
# `install` copy a borrowed box pays, so it is worth up to four slots.
# Cucumber owns the actual split (`CUCUMBER_SHARD`, packages/tests/cucumber.js);
# `_e2e-suite` only translates odu's zero-based index into Cucumber's one-based
# one, and refuses a pair that does not parse. With neither variable set — a
# local `just ci::e2e`, and every darwin lane — the whole suite runs in one
# process.
[metadata("odu:shard=4")]
e2e: install
    #!/usr/bin/env bash
    set -euo pipefail
    dev_build_start="$(date +%s)"
    export KOLU_SERVER="$(nix build .#koluBin-solid-dev --no-link --print-out-paths)/bin/kolu"
    export KOLU_SERVER_NEXT_BUILD="$(nix build .#koluBin-solid-dev-next-padi-build --no-link --print-out-paths)/bin/kolu"
    # What the lane's two dev-mode builds cost this slice, in its own log.
    echo "e2e: dev-build=$(( $(date +%s) - dev_build_start ))s"
    # The harness turns the console check on from what the server SERVES
    # (`/solid-dev.json`, shipped by the dev-mode dist). This flag is this
    # lane's assertion that it must be there: a run handed a production server
    # fails in BeforeAll instead of passing with the check off.
    export KOLU_E2E_SOLID_DEV=1
    just --no-deps ci::_e2e-suite

# THE SHIPPED BUILD, IN A BROWSER: a short set of scenarios against the
# production server (`.#koluBin`, which `just test` builds when no
# `KOLU_SERVER` is given) and its deploy build (`.#koluBin-next-padi-build`).
# The production engine is a different file from the development one — it
# lacks the dev engine's checks and its attribution memory — and nothing else
# on the gate loads the shipped client in a browser (`smoke` boots the binary
# and reads `/api/health`). The set is the scenarios tagged `@shipped-build`:
# the fewest that prove the shipped build boots, connects, opens a terminal
# that takes input, and survives an upgrade (a deploy under the open page,
# then Reload onto the new build). What the full suite asserts on the
# development build is NOT re-asserted on the production one; that is the
# trade this lane makes.
#
# FIRST ATTEMPT ONLY: no `CUCUMBER_RETRY`, so a failure is a failure.
# `CUCUMBER_TAGS` replaces cucumber.js's default filter, so `@skip` is
# excluded here explicitly. `packages/tests/governance/devLaneRetry.test.ts`
# holds the tag, the set and the missing retry budget to this recipe.
#
# IT TAKES THE SUITE LOCK, although it is two scenarios on two workers: it
# runs in the SAME CHECKOUT as its run's suite (`e2e`, or that lane's slice on
# this box), and the harness is written for one invocation of `just test` per
# checkout at a time:
#
#   * `governance/runE2e.ts` deletes `reports/messages.ndjson` and
#     `reports/e2e-timing.json` when it starts and reduces the message file
#     when it ends, and cucumber writes that file and `reports/report.html`
#     at fixed paths. That stream is a run's only record of its attempts and
#     retries; side by side, one run ends by reducing the other's.
#   * `support/hooks.ts` appends each worker's server output to
#     `reports/server-w<worker>.log` and decides a deploy has landed by
#     finding a line in that file. Both runs have a worker 0 and a worker 1,
#     so a line from the other run's server could satisfy the wait — a deploy
#     scenario could pass that should fail.
#   * `just test` sizes its workers for one invocation; two at once run more
#     browser worlds than that sizing allows.
#
# So the two lanes take turns, whichever reaches the lock first. When the
# suite does, this node's seconds include waiting for the whole suite
# (`e2e-lock: waited` in its log says how long).
e2e-prod: install nix
    CUCUMBER_TAGS='@shipped-build and not @skip' {{ nix_shell }} just --no-deps test

# The browser suite the e2e lane runs: odu's shard pair translated for
# Cucumber, then the root `test` recipe, which takes `KOLU_SERVER` /
# `KOLU_SERVER_NEXT_BUILD` from the caller.
[private]
_e2e-suite:
    #!/usr/bin/env bash
    set -euo pipefail
    # Fail loud on a half-set or out-of-range pair rather than silently running
    # the whole suite N times (or no scenarios at all): a shard variable that
    # does not parse is a runner bug, and a green lane would hide it.
    if [[ -n "${ODU_SHARD_INDEX:-}" || -n "${ODU_SHARD_TOTAL:-}" ]]; then
      if [[ ! "${ODU_SHARD_INDEX:-}" =~ ^(0|[1-9][0-9]*)$ ]] \
        || [[ ! "${ODU_SHARD_TOTAL:-}" =~ ^[1-9][0-9]*$ ]] \
        || ((ODU_SHARD_INDEX >= ODU_SHARD_TOTAL)); then
        echo "ci::_e2e-suite: invalid shard pair ODU_SHARD_INDEX='${ODU_SHARD_INDEX:-}' ODU_SHARD_TOTAL='${ODU_SHARD_TOTAL:-}'" >&2
        exit 2
      fi
      export CUCUMBER_SHARD="$((ODU_SHARD_INDEX + 1))/$ODU_SHARD_TOTAL"
      echo "e2e: shard=$CUCUMBER_SHARD (odu index=$ODU_SHARD_INDEX of $ODU_SHARD_TOTAL)"
    fi
    # No CUCUMBER_RETRY: every scenario passes on its first attempt or the
    # lane fails. Retries are what hid a real defect behind a green lane before,
    # and the one scenario that had a budget (`@flaky-2440`) was fixed at its
    # source. See the `e2e` comment above.
    # `--no-deps`: ci::install already installed the workspace; without it the
    # `test: install` dep re-runs `pnpm install` concurrently with the unit lane
    # and the two races corrupt the shared node_modules/.bin (vitest exit 126).
    # See the funnel rule at the top of this file and the `test` recipe comment.
    {{ nix_shell }} just --no-deps test

# Wave 0's non-browser guard: parse the real Gherkin suite, compare its
# immutable inventory with every committed inventory reachable from HEAD, and
# require a landed coverage-ledger row for every scenario revision that
# disappeared. Attributed for both platforms so the platform-specific default
# counts stay executable facts on whichever lane a run names.
e2e-governance: install
    {{ nix_shell }} just --no-deps test-e2e-governance

# Run the canonical fork-free unit recipe after this CI process's install. The
# root recipe owns package concurrency; `--no-deps` preserves CI's single-install
# funnel rather than replaying the root recipe's install dependency.
unit: install
    {{ nix_shell }} just --no-deps test-unit

# The daemon-forking packages' suites as their OWN required node (juspay/kolu#1375 A7).
# Default-OFF gating means `unit` alone would silently skip every daemon suite
# forever with CI still green; making `daemon` a distinct DAG node (asserted present
# by daemon-node.test.ts) is what keeps that coverage from evaporating in a recipe
# refactor. Sets the gate + the run-bind leash (a spawned daemon dies with the run);
# CI boxes are leased/contained, so the fork storm cannot reach production.
#
# `unit` and `daemon` PARTITION the workspace rather than both traversing it: a
# package declares `test:unit` or `test:daemon`, and `pnpm -r` skips whichever it
# does not declare (`no-ungated-forks.test.ts` fails if a manifest and its gate
# call sites disagree). Before that split every fork-free test in the tree ran
# twice per run — the whole `unit` node, ~5m, on the critical path for nothing.
#
# `daemon` deliberately does NOT depend on `unit`. Its lone incident — the macOS
# `petit` SIGKILL pair (docs/ci-flakes.md) — had two causes, unbounded package
# concurrency and `unit`/`daemon` traversing the same workspace, and the root
# recipes' `--workspace-concurrency=1` bound and the partition above each fixed
# one. So it was a third fix for a cause the other two had already removed — a
# darwin remedy, levied on the Linux lane.
#
# What it cost was structural: `unit` on `daemon`'s critical path, and that
# closure replayed on every borrowed shard box before its own slice.
#
# SHARDED (the shard contract is at the top of this file): one of the Linux
# lane's two long poles. Its wall time is a handful of expensive FILES, not one
# long suite: of ~760 s of vitest time unsharded, `@kolu/padi` is ~420 and
# `kaval` ~115, and nine of their files — wall-clock product deadlines the
# tests wait out, the same on every machine — are ~430 of that. So no
# package-level fan-out helps and a borrowed box is already worth it.
#
# WHO SPLITS WHAT. `test-daemon` hands every package the same vitest
# `--shard=<i>/<n>`. padi and kaval deal their files by MEASURED TIME
# (`DaemonShardSequencer`, packages/daemon-test-gate/src/shardSequencer.ts: a
# table of those nine files' seconds, longest first to the lightest slice, the
# rest dealt evenly around them), because vitest's own split — a contiguous
# run of the list sorted by the SHA-1 of each path — put all the long files in
# slice 1: 608–713 s against ~175 s for slice 2, over 18 two-machine runs.
# Every other daemon package keeps vitest's split. The table only moves
# balance: every file is in exactly one slice either way.
#
# INSIDE padi, files run one at a time — except the dial suite's three
# kaval-deadline files (`PADI_SIDE_BY_SIDE_TESTS`, the same module), which run
# SIDE BY SIDE as their own vitest project: 258 s of waiting on product
# deadlines becomes the longest of the three, ~123 s. They are one row of the
# table, so they always share a slice and the overlap happens on one machine.
# Every other padi file, and every kaval file, still runs one at a time.
# padi's config also names the two files only their own lanes run
# (`upgrade-window` below and `agent-models`) as an `on-request` project, and
# its `test:daemon` runs every project but that one: a command-line
# `--exclude` reaches no vitest project, so the config is where a file's lane
# is said.
#
# N is MEASURED, not guessed. One run at a time with the whole pool free
# (`selectors: ["ci::daemon"]`, x86_64-linux), the folded `ci::daemon` duration
# and the slowest slice against the ceiling — measured while the node still
# carried the `unit` edge, so each borrowed box's closure included it, and
# while padi's dial suite was one file that vitest's split placed:
#
#     N   folded daemon   slowest slice
#     2        352 s           352 s
#     3        284 s           284 s
#     4        245 s           229 s
#     5        146 s           146 s
#     6        144 s           144 s
#
# The slowest slice stops moving between 5 and 6 (146 s → 144 s, inside host
# noise), so 5 is the ceiling: past it a shard only costs a saturated pool and
# an extra `install` closure without shortening the lane. What no shard can
# borrow away is the longest single file (`dial.kavalComatose.test.ts`, ~123 s
# of probe deadlines) and the primary box's own `install` closure.
# These six runs had the pool to themselves; `e2e` shares the SAME
# optional-worker pool (each root takes a prefix up to its own ceiling, so the
# two compete only when both are live), which is why the ceiling is not raised
# further: a count the pool cannot feed is a wait, not a speedup.
[metadata("odu:shard=5")]
daemon: install
    {{ nix_shell }} just --no-deps test-daemon

# Mixed-version daemon upgrade-window — the REAL previous-release e2e (boot the
# previous tag's kaval, current padi against it, Restart kaval). Slow by design:
# fetches tags, nix-builds previous-tag #kaval AND current #kaval, refuses if
# their store paths are identical (that would collapse the window to a
# same-version recycle — the failure mode that green-washed a first landing),
# then runs one vitest file under the daemon gate — named by path, which finds
# it in padi's `on-request` vitest project, the one the `daemon` lane does not
# run. Both platforms.
# KOLU_UPGRADE_WINDOW_REQUIRE=1 makes a missing/non-tag/identical previous a
# hard fail (so CI never silently skips or same-versions). Depends on `nix`
# so the current flake is already warm; the previous-ref build is additional.
upgrade-window: install nix
    #!/usr/bin/env bash
    set -euo pipefail
    # CI checkouts are SHA-only and often have NO local tags AND no usable
    # `origin` remote (odu fetches a single SHA into a worktree). A bare
    # `git tag` list is empty → the old "last kaval-touching rev" fallback
    # built a kaval IDENTICAL to current and the e2e green-washed a
    # same-version recycle. Discover the latest vX.Y.Z from every candidate
    # remote URL, fetch THAT tag into the local object store, then nix-build.
    latest_version_tag() {
      local url="$1"
      git ls-remote --tags --refs "$url" 2>/dev/null \
        | awk '{print $2}' \
        | sed 's|refs/tags/||' \
        | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
        | sort -V \
        | tail -1 \
      || true
    }
    # Candidate remotes: configured remotes first, then the known GitHub URL
    # odu itself fetches from (see _ci-setup: "fetching … from https://github.com/juspay/kolu").
    candidates=()
    while IFS= read -r r; do
      [ -n "$r" ] || continue
      u="$(git remote get-url "$r" 2>/dev/null || true)"
      [ -n "$u" ] && candidates+=("$u")
    done < <(git remote 2>/dev/null || true)
    candidates+=("https://github.com/juspay/kolu" "https://github.com/juspay/kolu.git")
    ref=""
    source_url=""
    for url in "${candidates[@]}"; do
      echo "upgrade-window: probing tags at ${url}"
      t="$(latest_version_tag "$url")"
      if [[ "${t}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        ref="$t"
        source_url="$url"
        break
      fi
    done
    if ! [[ "${ref}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      # Last resort: local tags after an opportunistic fetch.
      git fetch --tags --force 2>/dev/null || true
      ref="$(git tag --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)"
    fi
    if ! [[ "${ref}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo "upgrade-window: REFUSING — no version tag (vX.Y.Z) via ls-remote/fetch; refusing the last-kaval-commit fallback that collapses the window" >&2
      exit 1
    fi
    # Materialise the tag object locally so git+file?ref= can resolve it.
    fetch_url="${source_url:-https://github.com/juspay/kolu}"
    git fetch --force "$fetch_url" "refs/tags/${ref}:refs/tags/${ref}" \
      || { echo "upgrade-window: REFUSING — could not fetch tag ${ref} from ${fetch_url}" >&2; exit 1; }
    git rev-parse --verify "refs/tags/${ref}" >/dev/null \
      || { echo "upgrade-window: REFUSING — tag ${ref} not in local object store after fetch" >&2; exit 1; }
    echo "upgrade-window: previous ref=${ref} (version tag required)"
    prev_out="$(nix build --no-link --print-out-paths "git+file://${PWD}?ref=${ref}#kaval")"
    prev_padi_out="$(nix build --no-link --print-out-paths "git+file://${PWD}?ref=${ref}#padi")"
    curr_out="$(nix build --no-link --print-out-paths ".#kaval")"
    echo "upgrade-window: previous kaval store=${prev_out}"
    echo "upgrade-window: current  kaval store=${curr_out}"
    if [ "${prev_out}" = "${curr_out}" ]; then
      echo "upgrade-window: REFUSING — previous kaval store path equals current (${prev_out}); mixed-version window collapsed to same-version" >&2
      exit 1
    fi
    echo "upgrade-window: store paths differ — window is real"
    export KOLU_PREVIOUS_KAVAL_BIN="${prev_out}/bin/kaval"
    export KOLU_PREVIOUS_PADI_BIN="${prev_padi_out}/bin/padi"
    export KOLU_PREVIOUS_KAVAL_REF="${ref}"
    export KOLU_PREVIOUS_KAVAL_STORE="${prev_out}"
    export KOLU_CURRENT_KAVAL_STORE="${curr_out}"
    test -x "$KOLU_PREVIOUS_KAVAL_BIN"
    test -x "$KOLU_PREVIOUS_PADI_BIN"
    KOLU_DAEMON_TESTS=1 KOLU_DAEMON_BIND_PID=$$ KOLU_UPGRADE_WINDOW_REQUIRE=1 \
      KOLU_PREVIOUS_KAVAL_BIN="$KOLU_PREVIOUS_KAVAL_BIN" \
      KOLU_PREVIOUS_PADI_BIN="$KOLU_PREVIOUS_PADI_BIN" \
      KOLU_PREVIOUS_KAVAL_REF="$KOLU_PREVIOUS_KAVAL_REF" \
      KOLU_PREVIOUS_KAVAL_STORE="$KOLU_PREVIOUS_KAVAL_STORE" \
      KOLU_CURRENT_KAVAL_STORE="$KOLU_CURRENT_KAVAL_STORE" \
      {{ nix_shell }} pnpm --filter @kolu/padi exec vitest run src/upgradeWindow/previousRelease.e2e.test.ts

# Build EVERY @kolu/surface example client (the base example, remote-process-monitor,
# and the fleet-top tutorial parts) — the `@kolu/surface-example*` filter runs
# `build:client` in each package that defines it and skips those that don't (the
# stdio-only mini-ci, the daemon-only fleet-top part 2). Catches example-only
# regressions the workspace-wide typecheck doesn't see — broken Tailwind imports,
# JSX errors, missing imports in the production bundle. These are LIVING DOCS: the
# tutorial pages embed this code, so its clients must BUILD, not just typecheck.
# (The fleet-top-agent binary is a subflake package output, built by
# `surface-examples-nix`.)
# Cheap (~1s).
surface-example-build: install
    {{ nix_shell }} pnpm --filter "@kolu/surface-example*" build:client

# Build the @kolu/surface-app library's example app (vite client). Same purpose
# as surface-example-build but for surface-app: catches example-only regressions
# the workspace-wide typecheck misses — broken composition (installSurfaceApp,
# composeSurfaces, implementSurfaceApp), Tailwind/JSX errors, missing bundle
# imports. Cheap (~1s).
surface-app-example-build: install
    {{ nix_shell }} pnpm --filter @kolu/surface-app-example build:client

fmt: install
    {{ nix_shell }} just _fmt-check

# Biome lint — recommended preset with each deliberately-advisory rule
# explicitly off (with a reason) in biome.jsonc. `--error-on-warnings` makes
# the gate fail on *any* warning, not just errors, so warning-severity lint
# debt can no longer accrue invisibly on master (#1362).
biome: install
    {{ nix_shell }} biome lint --error-on-warnings .

# ── odu convenience (coordinator-side; NOT part of the [metadata("ci")] DAG) ──
# Thin wrappers over `nix run ./ci#odu` so the live dashboard is one just away.
# Unreachable from `default`, so the runner never schedules them.

# Attach a live dashboard to a run in progress (paints over `.ci/odu.sock`).
attach:
    nix run ./ci#odu -- ci attach

# The final green-gate: the COMPLETE required-status-check set, which is two
# lists — odu's canonical `<recipe>@<platform>` contexts for the gated CI
# platform (`x86_64-linux`, pinned by the script so the required list can never
# drift with a machine-local host file; pass `--platform aarch64-darwin` to add
# a darwin lane deliberately), PLUS the GitHub Actions contexts that
# `.github/workflows/nix-cache.yml` posts for the binary-cache warm — those stay
# two-platform, and the macOS one stays required, because a cold darwin cache is
# what #2101 was about. This is the source of truth for "is CI done"; verify
# each is green with `gh pr checks`.
# Extra args pass straight through to odu, so `just ci::protect --dry-run`
# prints the whole set without touching the branch.
#
# The two lists live in two places GitHub enforces together; which goes where,
# and why the classic list is replaced rather than appended to, is odu's
# behaviour and lives in `ci/protect`'s header, the one place to update when it
# moves. The cache warm has to be gated, not merely green: when it was
# green-but-not-required, a deploy off that commit found no agent closure in
# the cache and compiled the daemon on the remote host over ssh
# (juspay/kolu#2101, G7).
protect *args:
    bash ci/protect {{ args }}

# ── linux CI host pool (coordinator-side; NOT part of the [metadata("ci")] DAG) ──
# These run on the machine driving CI (not on a pool box), so they're
# unreachable from `default` and the runner never schedules them. They manage
# the fixed pool of warm boxes (kolu-ci-1 .. kolu-ci-N) that odu leases from
# natively per run (odu picks a free box from the `hosts.json` pool, holds it
# for the run, and releases on finish), replacing the old fork-a-golden-per-run
# model. See dev/skills/ci/SKILL.md and docs/pu-box-ci-ralph-report.md.

# Bring the pool up to strength: (re)create any missing/unhealthy slot, leave
# healthy (warm) slots untouched. Size with KOLU_CI_POOL (default 8).
pool-ensure:
    bash dev/skills/ci/pu/pool.sh

# Report pool health without changing anything.
pool-status:
    bash dev/skills/ci/pu/pool.sh status

# @kolu/padi

The per-host **terminal-workspace daemon** package. One `padi` (படி, the stepped
stand a koḷu is arranged on) owns everything about one host's terminals —
registry, fold, lifecycle, fs/git, bytes, persistence, kaval supervision — and
serves it as **one complete surface**, `padiSurface`.

**The package was born in W1 and became a process at W2.2** (the padi plan of record,
[`docs/atlas/.../padi.mdx`](../../docs/atlas/src/content/atlas/padi.mdx), PR
#1649). Location is structure: daemon code lives here rather than camping in
`packages/server`; W1 moved the domain once, and W2.2 made that package the
durable authority without a second relocation.

## W1 is ONE PR, in three commit stages (C → M → R)

- **W1.C — the contract** (then `./surface` here; the spec lives in
  [`@kolu/padi-client`](../padi-client) now). `padiSurface` 1.0: the
  composed `terminals` collection (`authored ⋈ snapshot`, one writer), a
  recency-free `urgency` fold, `activity`, the repo/file `{seq}` pulses, fs/git +
  worktree + byte (`scratch.write` / range-capable `preview.read`) procedures,
  `transcript.exportHtml`, lifecycle + chrome procedures, `session.restore` /
  `import`, the `terminalExit` event, and the `terminalAttach` byte stream —
  **every member annotated with a forwarding policy** (`value` = hold-open vs
  `delta` = fail-through, only `activity`/`terminalAttach`) — plus the frozen
  **control core** (hello · version · drain · clock.now). Nothing served; zero
  runtime change.
- **W1.M — the motion**. The terminal domain relocates OUT of `packages/server`
  INTO this package, verbatim (registry · lifecycle · fold + metadata · endpoint
  bindings · scratch/transcript/worktree · session persistence · MRU trackers).
  This adds a **node-only side** beside the contract. Pure relocation — no logic,
  wire, or UX change; git detects the moves as renames.
- **W1.R — the rewiring**. The package serves `padiSurface` COMPLETE, natively
  (`implementSurface` is fail-fast — no member may stub, because every backing
  now lives here), and the client migrates onto it one member per commit, deleting
  the root `terminal.*` namespace as it goes. Sealed by a package-boundary test.

## W2.2 — the binary and its identity (stage 1)

The package graduated to a **process**: `package = process = restart-hash`.

- **The entry.** `./src/bin.ts` (the `padi` executable) → `runPadiDaemon`
  (`./daemonMain`): resolve the state-root → serve `padiSurface` + the frozen
  control core over a unix socket → adopt-or-spawn padi's OWN kaval → reconcile
  the saved session → stay up until drained. The Nix wrapper runs it as
  `node --import <tsx loader> bin.ts` with the joint `PADI_BUILD_ID` staleKey
  (a content hash of padi's daemon source closure, DERIVED from the package.json
  `dependencies` graph in `default.nix` — the edges it rests on are guarded by
  `buildId.closure.test.ts`) and `PADI_COMMIT_HASH` navigable source identity.
  The pair is both-or-neither: both values are non-empty or both variables are
  absent; a half-baked or explicitly empty baked identity crashes at boot.
- **The toolchain it hands its terminals** (kolu-pty's `readAgentToolsBake`,
  materialized into links by `./src/agentToolsBake.ts`).
  Every terminal padi spawns gets kolu's own CLIs (`kaval-tui`, `padi-tui`,
  `kolu`) on `PATH` plus `KOLU_TERMINAL_TOOLS_PATH`, so an agent inside can drive
  its siblings and reach the MCP face. The dirs are a fact padi is **told**
  (`KOLU_AGENT_TOOLS_PATH`, baked by the agent closure's own wrapper on a remote
  host, forwarded by kolu-server locally), never one it derives — deriving from
  `execPath`/`argv` would resolve to the tsx loader or to whatever build happens
  to be installed, reintroducing exactly the daemon/tool skew the staleKey above
  exists to prevent. Unbaked (from-source dev/e2e) → no toolchain, injected
  nothing, stated rather than guessed. The **bake** name (what a wrapper tells a
  daemon) and the **stamp** name (what a daemon tells a terminal) are deliberately
  two variables: nothing writes the bake into a terminal, so a kolu launched
  inside one cannot inherit a foreign build's tools. What a terminal is stamped
  with is not a bake store path but a **link padi owns**
  (`<runtime>/tools/<i>`, one symlink per bake entry, materialized and flipped at
  every boot): store paths are immutable, so a terminal stamped with them would
  run the `kolu` padi was born under forever and answer a newer daemon with
  `padiSurface contract skew` (#2305); a link padi re-points makes the next
  `kolu` exec in ANY terminal the build the current daemon serves. Because the
  bake is frozen at daemon spawn while padi outlives kolu upgrades — and the
  tools bundle is invisible to the `PADI_BUILD_ID` derivation above — padi
  **records** its bake
  at boot (`agent-tools-bake`, beside the `state-root` manifest) and every
  same-machine supervisor (kolu-server's binder, the `padi --stdio` front)
  drains a resident whose record names a different toolchain than its own
  build's, so a kolu-CLI-only upgrade still reaches terminals — the new ones, and
  through the flipped links the ones already open; a terminal a pre-link build
  opened keeps its frozen store path and must be reopened once
  (`./src/agentToolsBake.ts`, juspay/kolu#2146, #2305). The toolchain path
  starts with the wrapper that also bakes agent-distro, so on the machine
  running kolu (the floor rides that wrapper) an upgrade that moves only the
  agent-distro pin moves the record too and restarts padi, whose rebind makes
  kolu-server deliver the newer agents (below); a remote host's `padi-agent` carries no pin, so a pin-only bump
  leaves it untouched — a coupling `default.nix`'s wrapper proofs assert.
- **Identity IS the state-root** (`./stateRoot`). Binding requires an explicit
  root (`--state-root` or `KOLU_PADI_STATE_DIR`) — there is no silent default
  (#1334). Production nix wrappers supply `$HOME/.local/state/padi` (not
  `$XDG_STATE_HOME`); dev/test pass a private dir. That folder holds padi's
  `session` / `activityFeed` / `lastPairedDaemon` in its OWN `Conf` (`./stateStore`,
  a twin of kolu-server's — `preferences` stays kolu-server's), snapshotted into a
  rotated `backups/` ring at every open and daily (#1658, `kolu-shared`'s
  `stateBackup`; browsed/restored via the `backups.list` / `backups.restore`
  surface members, 5.2). The socket + gate
  live in the **boot-wiped runtime dir** keyed by a **digest** of the state-root
  (`$XDG_RUNTIME_DIR/padi-<digest>/`, `kaval-<digest>/`), so a stale gate can never
  outlive a reboot and two padis at distinct state-roots never touch each other's
  kaval (the #1313 property). A `state-root` manifest maps the digest back, so a
  flag-less `kaval-tui` keeps labelling what it discovers — and so a flag-less
  client can pick the **primary** padi out of several live ones: the one whose
  manifest names the state root the client's own environment resolves to
  (`$KOLU_PADI_STATE_DIR`, else the production formula). Extras are keyed to
  explicit roots, so that is a read-back of recorded identity, not a guess
  between equals (`primaryPadiAmong`, #2154). The state-root is also
  padi's **anchor** (#2010): delete it — `git worktree remove` on a dev
  workspace — and the daemon reaps itself (the spine's `anchor-gone` self-exit,
  kaval alike via its manifest) instead of leaking forever, and the kolu-server
  binder treats the gone root as terminal rather than respawning into it.
- **The frozen control core** (`@kolu/surface-daemon`'s identity/drain fragment,
  extended by `@kolu/padi-client/surface`'s padi-only version + clock members) — hello · version
  · drain · clock.now — is served BESIDE
  `padiSurface` (sibling key `control`), so a binder reaches it even when
  `padiSurface` is version-skewed. It never versions.

The **stage-1 acceptance gate** is the dial suite, four files over one shared
`./dial.testlib.ts`. `./dial.test.ts`: a real spawned padi at a
private state-root, dialed over its socket, handshakes the control core and
round-trips a terminal through its own kaval — and two padis at distinct
state-roots stay isolated. `./dial.kavalComatose.test.ts`,
`./dial.kavalAnswersLate.test.ts` and `./dial.kavalSilent.test.ts` hold the
same suite's four cases that wait out a real kaval deadline.
*(kolu-server binds this process in stage 2 — the cutover.)*

Padi also reads its kaval's build identity through that same frozen control
fragment, before touching the versioned pty-host surface. A surviving kaval
from before the fragment has a served socket but no identity route: padi treats
that structured route absence as an older build and reports the existing
update nudge. Only an honest missing listener becomes a null probe; other probe
failures stay loud.

A survivor from before the **Effect-4 protocol epoch** can't be asked anything at
all — version negotiation lives inside the protocol that was replaced, so the
peer either speaks first in a framing nothing here can decode or waits forever
for a hello nobody sends any more. The supervisor names that third fact
(`unspeakable-protocol`) at the transport instead of guessing a version, and acts
on it only after corroborating that it owns the gate at this rendezvous and has
verified the pid the gate names. Silence for the whole bound is treated the same
whichever daemon it comes from: a daemon of this epoch whose event loop has
stalled is silent too, so the bound bounds the wait rather than proving an age.
The dispositions differ by daemon: a pre-epoch
**kaval** is recycled (it cannot drain), a pre-epoch **padi** is **taken over** —
stopped by signal, the in-process shutdown a drain verb would have asked for, and
replaced by a daemon of this epoch that seeds from the same state-root on disk. A
socket squatter that is not provably ours still takes the untouched
foreign/probe-failed path, so nothing here puts a signal near a process padi
hasn't proven is its own. A squatter on kaval's socket that accepts and then
says nothing at all is refused after three recovery passes, each ending at
the 30 s control-core hello deadline: about 90 s. (Before kolu#2352 the link's
5–10 s keep-alive ended each pass first, about 30 s in all. The keep-alive is
now a 60 s backstop, so the hello deadline decides.)

## W3.1 — the remote binding: padiSurface over ssh

kolu-server can bind a padi **one ssh hop away** — the whole canvas becomes a
remote host — reusing the local arm's seam, not a parallel one:

- **`padi --stdio`** (`./stdioBridge`) — the durable-daemon FRONT. It resolves
  padi's digest-keyed socket exactly as `runPadiDaemon` does, then relays this
  process's stdio onto it via the shared `frontDaemonOverStdio` primitive
  (adopt-or-spawn; the spawn re-execs `padi` minus `--stdio`, so the daemon that
  comes up runs `runPadiDaemon` and owns its kaval). The twin of
  `kaval/src/stdioBridge.ts`: `ssh <host> padi --stdio` fronts the durable padi, so
  its kaval + PTYs outlive the ssh link (detach → reattach). `./dial.test.ts` gains
  a stdio-front block proving the control-core handshake + terminal round-trip over
  the byte relay, minus ssh.
- **Forwarded ssh-agent** (juspay/kolu#2313). The front repoints
  `<padi runtime home>/ssh-auth.sock` at its link's live agent socket before
  converging, and the spawn path stamps that LINK into every terminal, so a
  reconnect heals open shells too; the daemon is re-exec'd with `SSH_AUTH_SOCK`
  **scrubbed** (`./daemonBoot/detachedDaemon.ts`, the one path both re-exec sites
  take). See `./stdioBridge.ts`'s module header for the rationale.
- **The binding** (`packages/server/src/padi/remotePadiBinding.ts`). The knob
  **`KOLU_PADI_HOST=<ssh host>`** — OFF by default, no UI (the picker is W3.2) —
  branches kolu-server onto a Surface Remote `makeSession` +
  `sshConnector({ binary: "padi", extraArgs: ["--stdio"] })` composition (the
  exact stack `kaval-tui --host` rides). It re-runs `@kolu/padi/remote-dial`'s
  control-core `hello` + skew refusal over the ssh-bridged link, scopes to
  `.surface.padi`, and re-serves through the SAME `RemoteMirrorSession` seam the
  local `PadiBindingSession` plugs into. Unset → today's local binding,
  byte-identical.
- **One drv provisions both daemons.** kolu-server's Nix wrapper bakes the
  exact source flake as **`SURFACE_AGENT_FLAKE_REF`**. On the first remote dial,
  `@kolu/surface-remote` probes the host's Nix system and evaluates only that
  source's matching padi `.drv`. Because padi's wrapper bakes `KOLU_KAVAL_BIN`
  (kaval rides INSIDE padi's closure), provisioning that ONE drv ships both —
  `provisionAgent` lands and roots it through Nix, and `ssh <host> padi --stdio`
  runs it. A kolu built from a published master revision is found in kolu's
  **closure index** (`ca-index` branch, written by `nix-cache.yml`'s
  `publish-closures` job): the host pulls the content-addressed padi from the
  cache itself, so a Linux host on Nix 2.17–2.34 needs no `trusted-users` and no
  cache key. Any other build (a dev checkout, an unpublished rev) takes the
  sender's own route: rewrite (only when the sender's Nix and the host's are on
  the same side of Nix 2.35), ship, or build on the host. A deploy of the home-manager module carries
  and GC-roots that closure in the generation itself
  (**`services.kolu.agentPackages`**, required with no default — the set is read
  from `nix/agent-packages.json`, never hand-listed), so the first remote dial
  ships bytes it already holds rather than consulting a binary cache or compiling
  a daemon over ssh. A host that already has the output short-circuits to a warm
  GC-root refresh.
- **Convergence needs nothing new.** adopt-or-spawn + re-adopt fall out of the
  reconnecting Surface Remote session + `frontDaemonOverStdio` (kill the remote
  padi → the reconnect respawns it; restart kolu-server → it re-adopts the
  still-running daemon, PTYs intact). The remote **nix-built padi wrapper**
  supplies `KOLU_PADI_STATE_DIR` on the host (no silent code default — #1334);
  the binder passes nothing unless it isolates via
  `KOLU_REMOTE_PADI_STATE_DIR` / `--state-root`. A fresh host's legacy import
  correctly no-ops.
- **The ssh-user 0700 caveat.** The remote padi runs AS THE SSH USER, and (like
  kaval) serves its socket in a `0700` owner-only runtime dir — so the SSH identity
  **is** the daemon owner. Two ssh users get two isolated padis by construction; a
  user who cannot reach the owner's `0700` dir cannot reach the daemon. Enforced on
  the remote (padi/kaval refuse a non-private dir), not from the binder. Pick your
  ssh user deliberately — it decides who owns the host's terminals.

## Logs — debugging a detached daemon (P0)

A padi (and its kaval) is a **detached daemon**: it outlives the parent that spawned it —
an ssh `--stdio` front that closed, or a kolu-server that exited. Historically its whole
log stream went to `/dev/null` (`stdio: "ignore"`), so a live production freeze was
undiagnosable from the logs the code correctly writes. Now **every** daemon spawn path
(the remote detached front, the local kolu-server→padi spawn, the padi→kaval spawn) ends
with the daemon logging to a **deterministic file under its own identity**, in two layers:

| file | what | bound |
| --- | --- | --- |
| `<state-root>/padi.log.N` | padi's **pino** stream (the primary structured log — the WAL-watcher lines, domain events) via `pino-roll`; the daemon logs it **AND** stderr together (a multistream), so a foreground dev run stays visible and journald / a crash file still work. `pino-roll` appends a generation index, so the live file is `padi.log.1` (then `.2`, `.3`) | size-capped: **10 MB × 3** kept generations |
| `<state-root>/padi.stderr.log` | padi's **raw stderr** crash-catcher — what pino can't see: native errors, an uncaught-exception / unhandled-rejection stack. Wired **only when the spawn is DETACHING** (nobody holds the child's stderr); an attached/systemd spawn keeps its stderr in journald instead | **truncate-on-boot**: each boot rotates the previous to `.stderr.log.old` (one generation) |
| `<kaval digest home>/kaval.log` | kaval has no pino — its stderr (the surface-daemon `stderrLogger`) **is** its log | truncate-on-boot (`.log.old`) |

`<state-root>` is padi's persistent state root (`$KOLU_PADI_STATE_DIR` or
`--state-root` — required; the nix wrappers supply `~/.local/state/padi` for
production); the kaval home is its digest-keyed runtime dir (beside its socket).
**No env knob** — the two modes are structural: the **daemon entrypoint** (`runPadiDaemon`,
which every spawn path runs) unconditionally logs to the multistream (and crashes loudly if
the state root is unwritable), while the `--stdio` front, kolu-server's transitive import of
padi domain modules, and any test that doesn't boot the daemon never run it and keep stdout.
To debug a remote box: `ssh <host> tail -f ~/.local/state/padi/padi.log.*` (the pino-roll
generations) or `ssh <host> cat ~/.local/state/padi/padi.stderr.log` for a detached crash.

## Idle cost — what padi stopped doing while you work

padi is a daemon on a machine somebody else is using, so the standing cost of a
workspace nobody is touching is a product property. A 90 s CPU profile of a live
16-terminal padi ([#2286](https://github.com/juspay/kolu/issues/2286)) found a
handful of habits that paid for nothing; each is now a rule rather than a tuning:

- **Discovery scans the runtime regime IN FORCE, never both.** `discoverPadiDaemons`
  (and kaval's own) used to union the env-derived drawer with the forced `/tmp`
  fallback on every pass — a `readdirSync("/tmp")` (209 K entries on the reporting
  host) twice per 10 s `hostInventory` tick, for a drawer this host's padis never
  bind in. `runtimeRegimeInForce()` (`@kolu/surface-daemon`) is the one answer, and
  the poll reads only that drawer. The **dial** paths are the deliberate exception —
  `residentPadiSocket` (the binder's adopt read-back) and `resolveRunningPadiSocket`
  (the flag-less CLI/MCP resolution) both pass `DIAL_REGIMES` and still probe every
  drawer, because each runs once per binding or per command and what that buys is
  #1713's 30 s hang, and a `kolu` that can find the padi it wants.
- **Boot sweeps the corpses.** Nothing wipes `/tmp`, so every padi or kaval that
  ever crashed left its runtime home there forever (5.4 K of them on that host).
  `reapStaleDaemonHomes` runs once in `padiDaemonProgram`, after this padi has
  claimed its own gate, and removes only a home whose own gate file proves its
  owner is gone — a live holder, a gateless home (a daemon mid-boot looks
  identical), a home that is not owner-only and an unreadable gate all survive.
- **The port sampler has ONE cadence.** `ports/sampler.ts` ticks at
  `PORT_SCAN_INTERVAL_MS` (5 s). It used to also fire on terminal output behind a
  1 s floor, which forked an `osfacts` child per second for as long as any TUI was
  live — the single largest JS frame in the daemon (19.9% of busy time under load,
  30.7% under light). The floor bounded the cost of a PASS and said nothing about
  the fork before it.
- **One `/proc` read per foreground sample, and no re-parse of an unmoved file.**
  `AgentTerminalState.readProcessSnapshot()` is the host's single read, memoised
  against the sample's identity in `AgentEngineState` and shared by all eight
  adapters; claude-code's session file and omp's breadcrumb ride `kolu-io`'s
  `stampedCache`, keyed on `(mtimeMs, size)`.
- **Focus is not a dirty source.** `setActiveTerminalId` pulses no
  `terminals:dirty`; the marker rides the autosave gate's own 5 s trailing debounce
  onto `saveActiveTerminalId`, which patches one field of the blob already on disk.
  Clicking between tiles used to rewrite every terminal's record — 253 KB/s of disk
  on a 16-terminal workspace. Shutdown still reads the LIVE marker, so nothing is
  lost at the edge that matters.
- **Nothing dials odu while nobody is looking.** The odu sibling's re-serve pins
  its session on the FIRST subscriber and lets the link go 30 s after the last one
  leaves, so a machine that has never run odu pays one failed `connect` a minute
  at most — a syscall, never a process, re-probed at the reconnect ladder's
  ceiling because nobody's daemon gets started by polling for it — and an
  Inspector nobody is looking at pays nothing at all. It holds END TO END because
  nothing re-serves the sibling a second time: kolu-server forwards odu's tags
  straight down the padi link it already holds, so a browser's demand IS padi's.
  What that costs is stated rather than hidden: a forward has nothing to hold a
  subscription open WITH, so a padi link death ENDS a sibling subscription where
  a mirror would have ridden it out — as the one retryable end, so the browser
  re-asks and the next frame it paints is a fresh reading rather than a replay.
- **A repo's change watcher outlives a browser's focus switch.** kolu-git retires
  a repo-change entry 30 s after its last subscriber leaves rather than on the
  drop, and a subscription taken inside that window reuses the live upstreams —
  so the Code tab's focus-driven re-key is an attach where it used to tear down
  and rebuild four inotify watchers, 120 of each per 5 minutes.
- **One `gh` per branch, spread out.** Every terminal's PR sensor and every
  `pullRequest` stream subscribes through ONE set of shared lookups
  (`src/prLookups.ts`, anyforge's `createPrLookups`), so askers of the same
  folder, remote and branch (or number) share one line: one lookup at a time,
  at most one more for a late ask and never within 5 s of the last, and one
  30 s recheck. Rechecks of lines that come due together are spread across the
  30 s rather than run at once. A work asks again only when its repository's
  remote side moves (`subscribeRemoteChange`: a push, a fetch, a remote edit),
  never on a file save or a commit.

## A branch, asked of git — `branchPr.ts` and `branchCheckout.ts`

Two stream members answer about a branch with no terminal in the picture,
because a piece of work is a branch and must be read after its terminals
close. `pullRequest` (`src/branchPr.ts`) rides the per-terminal PR sensor's
shared lookups (`src/prLookups.ts`), so a work and a terminal on one branch
share one `gh` run; its input is `{ repoPath, ask }`, where `ask` is a branch —
asked from the folder git says it is checked out in, so the forge's own tool
maps the local branch to its remote counterpart — or one pull request by
number, for a subscriber that already holds one. A branch checked out nowhere
answers `pending`: there is no folder to ask from. A resolved reading says
when the pull request closed (`closedAt`), which is what a work reads to know
whether it was open during that work. `branchCheckout` (`src/branchCheckout.ts`)
is kolu-git's `subscribeBranchCheckout`: the repository's root and where the
branch is checked out, re-read when HEAD moves in any checkout, a worktree is
cut or removed, or the path becomes a repository. An answer git could not give
leaves every watcher in place, and git is asked again every few seconds
until it answers. Neither keeps state of its own.

## A merged work's worktree, retired carefully — `git.worktreeRetire`

`git.worktreeRetire` (`{ repoPath, branch, pushed, savedFrom }` →
`removed | kept | absent`) is the one action a work's machine learns for a
folder that is about to go. It is **kolu's own step**, never an agent's: the
MCP face denies it (`packages/kolu-mcp/src/expose.ts`). It composes, in this
order:

1. `kolu-git`'s `worktreeCheck` — git says where the branch is checked out
   now, and whether that folder is the main checkout, has changes, or has
   commits the remotes do not. Every git child has exited when it answers.
2. The folder kolu saved the work's files from (`savedFrom`) is a GUARD: when
   git's answer is any other folder, the answer is `kept: folder-moved` and
   nothing is removed.
3. The terminal records THIS host holds whose `cwd` — by real path — is the
   folder or below it
   — all three arms (`active`, `sleeping`, `parked`), so an asleep terminal
   keeps the folder it will come back to.
4. `kolu-io`'s `readProcessesInside` — one host-wide `osfacts` cwd read,
   identical on Linux and Mac. Unknown is `kept: processes-unknown` with the
   read's words; a program inside is `kept: processes`.
5. `worktreeRetire` — plain `git worktree remove` (never forced) and then the
   branch by compare-and-delete at the checked sha.

Every answer is a value on the procedure's output; the only failures are
defects (git unable to answer at all), which kolu-server records as "the
machine did not answer" and asks about again later.

## A person's removal from the close dialog — `git.worktreeRemove`

`git.worktreeRemove` (`{ worktreeRoot }`) is the human verb: a person chose
**Close terminal and remove worktree**, so it is forced. Beside the careful
order above it is short, and the terminal step is the same one:

1. The real path of `worktreeRoot`, resolved once (`worktreeFolderOf`, the
   step both members share). Unreadable is `GitFailed` with the OS's words; a
   gone folder is `FileGone`, and git is never asked.
2. The terminal records THIS host holds whose `cwd` is that real path or below
   it, every arm, by the same rule as step 3 above (one function,
   `terminalsStandingIn`). Any at all is `WorktreeInUse { terminals }`, and
   nothing is removed.
3. `kolu-git`'s `worktreeRemove` on that same real path — never the caller's
   spelling — `git worktree remove --force`, then `git branch -D`. git
   refuses an absolute path that is not a linked worktree's top.

`git.worktreeTerminals` (`{ worktreeRoot }` → `{ ids }`) is step 2 as a read:
the close dialog asks it before it offers removal, and subtracts the family it
is closing. A gone folder answers no ids. The MCP face denies both.

## Diagnostics — `diagnostics.read`, padi says why it is slow

One read-only, input-less procedure, `diagnostics.read` (#2387), answers what
padi has been doing for the last minute. It is reachable as `kolu surface
diagnostics_read`, as the `diagnostics_read` MCP tool on `kolu mcp`, and in the
browser's **Debug → Diagnostic info** dialog. A procedure rather than a cell:
it costs nothing until somebody asks. The instruments are always on, with no
flag and no environment switch.

| Section | Measured by | Lives in |
| --- | --- | --- |
| `children` | the child meter, wrapped around Node's `ChildProcess.prototype.spawn` (every async child, whether `child_process`, `simple-git` or `osfacts-client` started it) plus `meterSyncChild` at the three `execFileSync` sites | `kolu-io` `child-meter.ts`, installed once in `runPadiDaemon` |
| `stalls` | one `monitorEventLoopDelay` histogram, reset every minute; the last full minute and the minute in progress, net of the sampling resolution | `src/diagnostics/stalls.ts` |
| `watchers` | the dir+filename registry (`kolu-io`) and the working-tree registry (`kolu-git`), each row naming who asked — labels spelled once, in `src/diagnostics/askers.ts` | `src/diagnostics/index.ts` |
| `kernelWatches` | `/proc/self/fdinfo` inotify lines, counted as a stream when asked (Linux only; unmeasured elsewhere) | `src/diagnostics/kernelWatches.ts` |
| `memory` | `process.memoryUsage()` | `src/diagnostics/index.ts` |
| `calls` | one wrapper over the whole procedure table, each call in a child-meter scope with its own tally | `src/diagnostics/calls.ts` |

- **Always-on cost.** One spawn-seam record per child, dropped after 60 s; one
  event-loop histogram; one sample per procedure call, dropped after 60 s. The
  kernel count and the row assembly run only on a read.
- **A slow call logs once.** A call slower than 500 ms writes one `warn` line,
  `padi: slow call`, with the procedure, its total, its time in children and
  its child count (the last two absent when its children are not attributed).
  Faster calls are only in the table, so the 30 MB log is not flooded during
  an incident.
- **`handle()` captures the call scope.** Its body runs later, on the fiber, so
  it goes through `callScoped` (`src/diagnostics/calls.ts`), which snapshots
  the async context when the handler is built, runs the body in it, and marks
  the Effect attributable — one act, so a mark without the capture cannot be
  written. A body that is an Effect program (`lifecycle.recycleKaval`,
  `agentDistro.models`, through `handleEffect`; `preview.read`) is timed, and
  its child time is reported unmeasured with the reason, never zero.
- **`gh` says why it ran.** anyforge's shared lookups name each lookup
  `context` (a line opened), `poll` or `refresh`, and `dispatchingForgeAdapter`
  runs it in a scope carrying that cause, so the `gh pr view` row counts its
  causes. A watcher joining a line that is already open runs nothing.
- **Nothing is zero for unknown.** Every number that cannot be measured is a
  `{kind: "unmeasured", reason}`; the directory count of a working-tree row
  and of a remote-refs row is one, because parcel reports none and counting
  would walk the tree again.
- **`buildPadiSurfaceDeps` requires the handle.** `daemonMain` starts it with the
  surfaces and disposes it with them; there is no optional stand-in.

## The export map

- **The CONTRACT is [`@kolu/padi-client`](../padi-client)** — `padiSurface`
  itself, the vocabulary it speaks, the local `connectPadi` dial, the rendezvous
  path algebra, and the terminal watch kit all live in a sibling package now, so
  a consumer can hydrate the contract WITHOUT the daemon: hydration is
  per-package, and this manifest names kaval, which names `node-pty`. padi
  depends on it and serves it; the arrow never points back, and there is exactly
  one spec. What a client reaches for is documented there — this file is the
  daemon.

- **Node-only entries** — the daemon main, binding, state-root discovery,
  endpoint, log and transcript modules compose and serve that contract.
  Padi is the native authority; kolu-server binds or mirrors it rather than
  supplying a backing shim.

- **The `@kolu/padi-client/watch` wait kit** — `awaitTerminalCondition` is the ONE
  block-on-a-terminal-condition engine every face rides. It takes the condition
  as data (`idle` · `match` · `agent`) plus two orthogonal modifiers: a
  `settledMs` **conjunct** (met only once output has also been quiet that long,
  with a condition that stops holding re-entering the wait) and a `screenTail`
  **stamp** (the met carries the last N lines of the terminal's screen, read
  with `screen.text { tail }` while the
  wait's own subscriptions are live and discarded-and-retaken if the met
  CANDIDATE moved under the read — narrower than "a byte arrived", which has no
  fixed point). They live here rather than in a driving
  loop because the races they close are between a caller's separate
  *invocations* — `kolu wait --settled/--snapshot` and `kolu debrief` are that
  engine's argv face
  ([kolu#2139](https://github.com/juspay/kolu/issues/2139)). Two named waits
  remain — `awaitAgentState` (padi-tui's `cmdWait`, the MCP face's
  `wait_agentState`) and `awaitOutputSettled` (`wait_outputSettled`) — because
  their met payloads ARE those tools' wire frames; they are spellings of the
  engine, each carrying its own `closed` retry advice. The MCP face's
  `settledMs`/`screenTail` options are forwarded *through* those two rather than
  around them, so each wire frame keeps exactly one owner
  ([kolu#2152](https://github.com/juspay/kolu/issues/2152)) —
  `awaitOutputSettled` deliberately takes only the stamp, since a second
  quiescence window over an `idle` condition just means quiet-for-max. The
  `match:` form has no wrapper: `kolu wait` is its only consumer and calls the
  engine directly.

  The three condition FORMS are not braided through the engine body: each has
  its own runner (`conditionForm`), so the branch on which form this is happens
  once and the shared spine — the attach feed, the conjunct's window, the
  met-candidate cell — is lent to it rather than re-decided per wiring point.

- **`@kolu/padi/render`** and **`@kolu/padi/read`** — the CLI faces' shared
  view + data layers. `render` is pure formatting (the roster table's
  `ID · STATE · REPO·BRANCH · PR · AGENT · FOREGROUND` columns, the PR/checks
  and agent-status folds, plus `shortId`, the short form the roster prints) with
  no I/O. The id-prefix RESOLUTION every `<id>` argument accepts is no longer
  here: it is `@kolu/padi-client/terminalId`, a zero-import leaf, because the
  rule is a property of padi's addressing rather than of any face that renders
  it — and a client that only wants to turn a user's `7f3e` into an id should
  not install a PTY host to do it. `render` does NOT re-export it: every face
  imports it from where it lives, so this module is the door for exactly what it
  still holds. It also owns
  `parsePlacementFlags`, the `--toplevel` / `--parent` decision BOTH CLI faces
  run: same reason as the roster table, one rule up from formatting — two faces
  that must answer a create identically may not each hand-roll the answer. `read`
  is
  the one-shot reads off the `terminals` collection — `readTerminalKeys` (the
  live id list `resolveTerminalId` folds) and `settledSnapshot` — as Effects,
  so a Ctrl+C tears their subscriptions down.
  Both **graduated out of `padi-tui`** when `kolu`'s terminal verbs became
  their second consumer, the same move and the same reason as the LIVE side
  (`watchTerminals`/`awaitAgentState`) graduating into the `dial` entry when
  kolu's MCP face became *its* verbatim second consumer: one padi-shaped
  vocabulary with two faces reading it, not two copies held in lockstep by
  JSDoc cross-reference. They stay here rather than in `@kolu/surface` because
  they speak **padi's** records — the generic wait scaffold went the other way.
  Both live under `src/cliClient/` — `render.ts` and `read.ts`, and nothing
  else: the wait kit a reader of this paragraph used to be sent here for is
  `@kolu/padi-client/watch`, one package down, and this package has no `./dial`
  entry to re-export it through (the dial is `@kolu/padi-client/dial`). The
  tail-mode screen slice
  went the whole way it was always headed and is now
  `@kolu/padi-client/screenTail`, a genuinely zero-import leaf: it folds padi's
  `screen.text` REPLY, so it belongs beside that reply's schema and not behind a
  manifest naming `columnify` — the same
  one-cluster-one-directory shape as `terminalEndpoint/` and
  `terminalWorkspace/`. The pure `terminalVocab.ts` they all fold over sits one
  level UP, at the package root: the SERVER speaks it too (supervision-edge
  delivery narrows a supervisor with `activeAgent` before writing into its
  mailbox), and a daemon module reaching into a `cliClient/` directory would
  point the arrow backwards. The **subpaths above are unchanged**: the directory
  is padi's internal layout, not its public one.
- **`@kolu/padi/containingTerminal`** and
  **`@kolu/padi-client/watchScope`** — the two PURE concept modules a static
  consumer imports when the dial entry is too heavy: the self-stamp sum
  (`containingTerminalId` + `confirmInFleet` + `CONTAINING_TERMINAL_ENV`) and
  the watch-scope constructor (`watchScopeOf` + `scopeAdmits` + the never-match
  refusal types). Both import nothing beyond `kolu-pty`'s env-name constant and
  `@kolu/terminal-vocab` schemas, so a command tree can hold a face's verb table
  statically without a socket ever reaching its parse path — `kolu-mcp`'s tool
  modules are the first-party consumer. They are two packages because the scope
  vocabulary is CONTRACT (a client states a scope; the daemon's registry reads
  it) while "am I inside a kolu terminal" is a question only something inside one
  asks.

## `screen.text { tail }` — the last N lines, cut daemon-side

`screen.text` answers the rendered buffer as plain text: whole, an absolute
`startLine`/`endLine` window, or `tail: N` — never a tail beside a line bound,
which the decode refuses rather than picking one. `tail` is defined as
`tailLines(whole, N)` (`@kolu/padi-client/screenTail`): the trailing run of
blank rows (the empty viewport below the cursor) dropped first, then the last N.
Every tail reader — `kolu snapshot --tail`, the MCP `screen_text { tail }`, and
the wait kit's `screenTail` stamp — asks for it this way, so a long scrollback
is no longer shipped to a face only to be thrown away.

The cut has to be padi's, not kaval's: kaval's own `tail` extent counts buffer
rows, blank viewport included, so forwarding N would hand a fresh shell's caller
N blank lines. `src/screenTextTail.ts` reads a window wider than N rather than
the scrollback; its header has the arithmetic.

## The active-terminal gate — "no such terminal" vs "it is asleep"

Every per-terminal read and write narrows to the LIVE arm of the registry
through one function, `requireActiveTerminal`
(`src/terminal-registry.ts`) — `screen.state`/`text`/`history`/`image`,
`scratch.write`, `transcript.exportHtml`, and a `child-of` create's parent. It
refuses with **two** declared errors, and the difference is the whole point:

- `TerminalNotFound { id }` — nothing by that name. It exited, or this padi
  never had it. A caller drops the id.
- `TerminalNotActive { id, state }` — the terminal EXISTS and is in the roster;
  it just has no live PTY, because it is `sleeping` (deliberately slept) or
  `parked` (a reboot placeholder the restore card offers). A caller wakes it,
  or skips it and says it is asleep. The `state` rides as data, read off the
  same registry entry the gate just looked up, so no face has to parse prose.

Until `padiSurface` 7.2 both answered `TerminalNotFound`, so a screen read of a
terminal the user can see in their dock came back "Terminal <id> not found" —
and every face repeated it: the MCP tools, `kolu snapshot`, the wait engine. An
agent told a terminal does not exist drops it; one told it is asleep wakes it.

The two STREAM members are the stated exception. `terminalAttach` /
`terminalExit` have no error channel to declare either error on, and the
client's attach loop ENDS on `TerminalNotFound` as its teardown verdict (any
other failure is retried), so `requireAttachableTerminal` keeps answering
not-found for a dormant id — a consumer with no error channel gets the verdict
it can act on. `requireMutableTerminal` (the chrome setters) also keeps
`TerminalNotFound` for a PARKED record: its refusal is "this record is an
immutable restore placeholder", not "it is dormant" — a SLEEPING record passes
it.

## `terminalAttach` — one feed, and the re-sync that rides it

padi relays kaval's attach stream to whoever is watching, and owns the one
translation on it: kaval's `overflow` control frame becomes `TERMINAL_RESET` +
a fresh snapshot on the SAME stream (`terminalEndpoint/reattachingDeltas.ts`),
so a consumer never has to re-dial to get current. That lane used to fire only
when a viewer was wedged. Since [kolu#2362](https://github.com/juspay/kolu/issues/2362)
it is the **ordinary** path for two more things, both decided in kaval:

- a viewer with more queued for it than a fresh snapshot would cost — the bound
  is bytes, derived from the snapshot, so catching up never costs more than
  starting over;
- a **real resize** whose repaint turns out to cost more than a snapshot —
  kaval withholds the redraw a size change provokes and then decides, so a
  shell's hundred-byte repaint is simply delivered and an agent's
  multi-megabyte reprint becomes one re-sync instead.

Those two lanes changed no wire shape: no new frame kind, no contract bump, and
an older peer on either side behaves exactly as it did. What changed is how
often this lane fires and why — which matters here because padi is where the
reset and the snapshot are spliced onto one stream, and a consumer that
mishandled a mid-stream snapshot would now meet one far more often.

A third frame rides the same feed, and padi's whole job with it is **order**.
kaval publishes `resized` at the point in the byte stream where its mirror
changed size (kaval contract 9.0), and a viewer resizes its own terminal AT that
frame — so a frame that overtakes the bytes around it, or arrives late, lays the
wrong output out at the wrong size, which is the defect the frame exists to
remove. padi therefore relays it in order on EVERY path a delta can take: the
plain relay, and the overflow re-attach, where it follows the reset and its
fresh snapshot rather than racing them. `padiSurface` carries it from 7.5 —
additive, a MINOR, because padi drains rather than killing its PTYs, so a
widened emitted union costs a surviving daemon nothing but a drain. A snapshot's
`grid` is required there too, so a consumer adopts the size a screen was laid
out at before it paints it.

## `screen.image` — padi is where the picture gets made

Beside `screen.text` (characters) padi serves `screen.image`: the terminal
rendered to a themed PNG, the read a face that can SHOW an image makes — the
`screen_image` MCP tool and `kolu screenshot`. `lines` bounds it to the last N
rendered rows, capped at `SCREEN_IMAGE_MAX_ROWS` (200) and **refused** above
that rather than clamped; omitted, it is the viewport, which only the daemon
can resolve because only the daemon knows how tall the PTY currently is.

The rendering lives on THIS side of the wire on purpose. kaval hands over
attributed CELLS (`terminal.getScreenCells`, contract 7.1) — characters plus
"palette 4", "rgb 0x78c8ff", "default" — and stops there, because turning
`palette 4` into a colour needs a theme, and the theme is a **per-terminal user
choice padi holds**. So padi is the only process that can answer, and the PTY
host stays free of a wasm rasteriser and several megabytes of font
(`./src/screenImage.ts`).

Layout is not decided here either: `terminal-snapshot` turns grid + theme into
flat drawing instructions, and padi merely rasterises them
(`terminal-snapshot/png`). The browser's copy-screenshot-to-clipboard paints
the same instructions onto a canvas — so the agent's PNG and the user's PNG are
the same picture by construction. The fonts come from the Nix closure
(`KOLU_SNAPSHOT_FONTS_DIR`) and are **required**: a missing font dir fails the
call, because a screenshot in a substitute font would look plausible and be
wrong. CJK and emoji are outside that font set and render as tofu.

## Agent presence — an agent is here before it has a session

padi owns the fact that an agent is IN a terminal, and it is a process fact: a
foreground program the agent registry's own `cli` match recognises gives the
record an `agent` from that moment, for every kind (`terminalWorkspace/sensors.ts`,
`publishPresence`). Until that agent's transcript can be read — most agents write
none before their first prompt, omp none until its first reply is done — the
value is a PRESENCE (`kolu-agents/vocab`'s `AgentPresenceSchema`), in one of
three states, each something padi itself SAW of the current foreground process:
`starting` while its screen is drawn, `fresh` once it has settled, `prompted`
once a write padi forwarded to it SUBMITTED (one of the registry's submit keys —
`kolu-agents`' `AGENT_SUBMIT_KEYS`, the last key of each agent's own say recipe —
typed outside a paste, read by `@kolu/terminal-protocol`'s `createSubmitScanner`
on every write the terminal's `PtyHostTerminalProxy` delivers). `prompted`
buckets as `working`.
Neither the settle nor the submit is a sensor of its own: the effective-finish
quiet window (`activity/finishQuiet.ts`) keeps a second kind of episode for a
`starting` or `prompted` agent on the same kaval output edges, and its
quiet-crossing is routed back into that terminal's detector
(`TerminalEndpoint.noteScreenSettled`), which publishes `fresh` — so a submit
that started no turn (a slash command) settles back to `fresh`. The session's
watcher refines the presence with its first real value; an agent that names its
session before writing it (`AgentAdapter.presenceSessionId` — omp's breadcrumb,
Claude's session file) carries that id meanwhile. A presence never replaces the
same agent's own session-backed value (W12's keep-last), its restore target is
`none` (nothing to resume), and the folds keep `starting`/`fresh` out of every
attention list.

## Program notifications — a bell from a terminal with no agent

`activity/programNotifications.ts` holds a daemon-lifetime subscription to
kaval's `programNotification` stream and keeps, per terminal, the latest bell or
OSC 9 / 99 / 777 message in the `programNotifications` cell (`{ id, at,
notification }[]`). Two decisions are made AT ARRIVAL and never again: a
terminal whose record carries an agent is skipped (its agent's state already
rings), and the kept record is stamped `at` with padi's clock, strictly
increasing per terminal. Never derive "has no agent" over the kept records: an
agent that exits later would surface an old record as new. A record is deleted
the moment its terminal leaves the registry's active arm (closed, exited,
killed, slept, parked, or given another PTY), which the registry's own doors
announce (`onActiveTerminalLeft`), so a woken terminal starts empty. The client
rings for an `at` it has not seen.
The fleet gate below does not apply: the cell starts empty and only ever holds
what arrived after padi started, so its serve-time frame says nothing false.

## The fleet gate — attention only from what padi has looked at

Every attention consumer (the `urgency` cell, `finishQuiet`, the settle events
and the state watch below) is fed through one gate, `attention/fleetGate.ts`.
The attention feed opens when **the boot has said adoption is finished and
every survivor it announced has been read once**. A frame never opens it.

- **The boot says adoption is finished.** `markRosterEstablished` runs once
  the endpoint boot has adopted kaval's survivors and reconciled the saved
  session (`daemonBoot/daemonMain.ts`), and again at the end of a kaval
  recycle's restore (`ptyHost/restartLocal.ts`). Before that, and through a
  recycle's drain, the registry is empty or half-built for padi's own reasons.
- **Every announced survivor has been read once.** A redeploy adopts kaval's
  terminals with no agent on them, and the sensors read each agent a moment
  later. The adopt path names each survivor to the gate before registering
  it; the terminal's sensor set reports when every agent detector has made
  its first pass over a real foreground sample (an agent, a shell, or "cannot
  tell" — a dead foreground tap counts as that). An agent whose question lives
  only on its screen (a permission prompt over a `tool_use` transcript) is not
  read until its first screen read has resolved, so it is asking from padi's
  first settled frame. A survivor that goes away while awaited stops being
  awaited.

While the feed waits, the `urgency` cell carries `settled: false`. The
roster's census ("who is here") waits for neither: it opens on the first
non-empty frame, because the Conductor's watch reads "not listed" as "gone".

Why no frame may open the feed: the boot registers the saved session in its
saved order, and only a survivor is announced before it is registered. When
the first saved terminal is asleep, its registration is a non-empty frame with
nothing announced yet. Had that frame opened the feed, every survivor after it
would count as a mid-session adoption and go unread — and `finishQuiet`'s
"already idle when padi first looked is not news" would be spent on a frame
with no agent in it, so every idle agent would arrive as a brand-new finish,
ringing and marking unread on every page.

## Settle events — the standing subscriptions

padi already computed WHO needs attention: the `urgency` cell's `awaitingIds` (an
agent blocked on a person) and `finishedIds` (a turn that ended *and* whose output
then went quiet — the [effective-finish](../../docs/atlas/src/content/atlas/effective-finish.mdx)
conjunction, which is what keeps a background sub-agent's churn from reading as
"done"). What `src/attention/` adds is the derivative: the cell is a LEVEL, and a
subscriber needs an EDGE.

That edge is shared, not re-derived — `@kolu/terminal-vocab/attentionTransitions`
is the same decision kolu's browser fires its sound and OS popup on, so a person
at the canvas and a subscribing agent are told about the same events by one
definition.

It feeds **standing subscriptions** (`watch.open` / `drain` / `close` + the
`watchPulse` doorbell). The `wait_*` tools are edge-triggered on a live call, so
anything between two waits is unobservable — which is how a worker's report
reached nobody when its watcher had returned and had not been re-armed. These are
level-triggered with memory: events accumulate whether or not anyone is asking, so
the gap between drains is not a hole.

Events buffer in padi, which outlives both a `kolu mcp` process and kaval, and a
subscription is keyed by a caller-chosen NAME so those restarts reattach rather
than start empty. (padi's OWN restart clears them — they are process memory. A
drain against a name it no longer holds raises the declared
`WatchSubscriptionNotFound` rather than answering an empty batch, because "not
subscribed" and "nothing happened" are the two states a supervisor must never
confuse — and `close` raises the same error rather than answering `false`, for the
same reason.) A drain is **acknowledged** (send its `ackAfter` back as the next
`after`), not destructive, so a reply lost in flight costs a repeat rather than a
report; overflow is *reported* (a `dropped` count), never silently truncated — and
a drop that lands *after* a reported batch is not covered by that batch's
acknowledgement, so it rides the next report rather than being erased.

A terminal LEAVING is an event too (`kind: "gone"`): a supervisor waiting on a
worker that no longer exists must be told, not left waiting. A kaval recycle
retires every active terminal id, so this is the signal that a lane's id is stale
rather than merely quiet.

## Restore — rendered from facts, never from PTY bytes

**PTY output is a sensor. Nothing that executes may read a value whose
provenance is PTY bytes.**

That sentence is the load-bearing rule of the whole restore path. A shell's
`OSC 633;E` command mark is attacker-controlled: anyone whose text the user
displays (`cat` a file, curl, an ssh banner) can print it while the shell is
idle. It used to be persisted as the terminal's launch line and typed into a
fresh shell on wake, so `LD_PRELOAD=/x claude --settings '{…}'` in a log file
became a command kolu executed. It never does now — the mark only re-samples the
foreground and names a shim for the adapters.

A program's **Program Status** report (OSC 7501) is PTY output too. kaval keeps
each terminal's records and padi carries them on the `programStatus` sensor
channel. Two readers, both pure and neither able to make kolu run anything:

- the agent detectors — an adapter's `programStatus.apply` changes the state a
  tile shows (the agent shown is `apply(latest watcher info, latest records)`,
  re-derived when either changes — no clock). Six agents declare `anyagent`'s
  shared `programStatusReading`; Antigravity keeps its own narrower rule;
- the program sensor (`terminalWorkspace/programSensor.ts`) — the main record
  of a program that is not an agent (its `app` is none of the names the agents
  declare, `AGENT_STATUS_APPS`) becomes the record's `program`. The fold shows
  it only while no agent is detected. Each entry into needs-you or finished
  spends a token from the terminal's own bucket, on the notification limit's
  rule (three back to back, one per ten seconds); over the limit the record
  keeps the program as last admitted and the newest report goes through when
  a token is earned. The
  `recomputeUrgency` pass folds it into the lists and names those ids in the
  urgency cell's `programs` (ids and states, never the words).

What wake replays is the fold-derived **`restoreTarget`**, a structured value:

```ts
{ kind: "exact", agent: { kind, sessionId, resumeRef }, argv: string[] }
  | { kind: "none" }
```

- `agent` is the OS-derived session identity the detection adapter matched
  (session file + process, or the agent's per-tty breadcrumb).
- `argv` is the live agent process's own arguments, read from the OS
  (`readProcessSnapshot` — `/proc` on Linux, the baked `osfacts` binary's
  `--argv` on macOS, which keeps tokens exact) and filtered through the agent
  package's `stableFlags` allowlist. A path, a prompt, a loader, or a resume
  marker is dropped; a `--model sonnet` survives. The filter runs again at
  RENDER (`resumeFormFor` / `agentLaunchLine`), so a target written by an older
  build with a wider allowlist cannot bypass today's. An UNREAD process (a
  transient `/proc` error, a blind osfacts spawn) is not "no flags": the producer
  carries the last observed flags forward for the same identity, so a read blip
  cannot overwrite a good target with `argv: []`.
- `none` is a bare shell: no live agent at sleep, or a terminal that quit one.

`restoreTargetFor` builds that target from ONE agent observation (info + argv),
the fold stores it on `TerminalState`, and `resumeFormFor` renders the line from
it plus the agent's own registry entry (binary name and how it spells resume),
gating the session ref against the agent's `idPattern`. The SAME renderer feeds the wake path, the session
restore path, the restore card, and the recent-agents palette — so a displayed
line and a typed line cannot drift, and neither can read captured text.

Two consequences the docs state rather than hide: a shell-typed env prefix
(`FOO=1 claude`) is no longer replayed (it is not in the process's arguments;
kolu-authored `AI_PROFILE` still is), and a target saved before 1.3.0 resumes
its conversation without its old flags once.

An IMPORTED blob (`session.import`, a restored padi state backup) is foreign
input: `stripImportedTargetArgv` keeps each target's identity and drops its
argv. Those flags were never observed here, and a flag list is enough to inject
behaviour even through the allowlist.

padi restores BY ITSELF when it replaced the kaval the terminals were in:
`restoreAfterOwnRestart` parks the saved actives and restores them, the
restore a person would press on the card — in the same tick when what a new
terminal gets here is already known (`newTerminalLayerSettled`: always on a
padi built without the agent package, whose new terminals get no agents
whatever the setting says; otherwise once kolu-server has pushed the Agents
setting into this process and the host reads `off` or `ready` for it).
Otherwise the restore is OWED and runs once, the moment that holds
(`whenNewTerminalLayerSettles`): a boot runs before any push, and a terminal
spawned then would get no agents while its agent's resume command is typed
into it. A delivery that fails leaves the rows parked for the card, and so
does a padi with the agent package that no kolu-server ever connects to: its
terminals stay parked until someone restores them. A restore, import or
forfeit drops the owed one. Three paths run it —
every mid-session restart (`restartLocalDaemon`: the **Restart kaval** button
and the supervision repair; a restart REFUSED because the running kaval could
not be proven the process to stop fails with `KavalNotReplaced` — before the
capture, with every terminal untouched, or, when the daemon changed after the
drain, with the terminals coming back on that same kaval, and `terminals` says
which) and a boot whose converge replaced a running kaval
(a skew it could not adopt, or the fail-closed recycle; `reconcileConverged`'s
`NotAdoptedWhy`). A boot that found none running (a machine restart) parks for
the restore card instead, and so does a link heal that ends on a fresh daemon —
even one whose converge replaced the kaval: the heal has its own hooks
(`healConvergeHooks`), whose not-adopted arm only parks, because its notice
offers the restore card. After a restore the terminals stand in saved order,
each split beside its parent.
It never throws into its caller: a spawn that fails stays parked under its id,
is logged at `error`, and the browser's notice offers **Restore** for it. There
is no setting and no automatic retry.

A restore flips each PARKED row to active IN PLACE: the fresh spawn overwrites
the parked entry on its own registry slot, and a failed spawn puts the parked
entry back the same way a failed wake puts back a sleeping one. So a restored
terminal's id is on every roster padi publishes, and the `terminals` collection
never hears it removed — a reader of the roster never sees it go.

The import is also a WHOLESALE REPLACEMENT of the saved session, so it discards
every parked restore row the blob does not name — the same order
`forfeitSession` uses. A parked row whose blob is gone can never be restored,
and a lingering one pins the autosave at `suppressed-parked`; the gate states
that contradiction as a `log.error` naming the orphan ids rather than
suppressing quietly. A parked row the blob DOES name keeps its slot: active in
the blob, it flips in place; sleeping in the blob, the dormant seed replaces it
in place (the one entry `seedSleepingTerminal` overwrites).

The recent-agents MRU rides the same facts: a row is `{ kind, argv }`, recorded
when an agent is **detected live**, and the palette renders it through the
registry. Detect-only binaries (no session adapter, no resume policy) are not
candidates. `trackRecentAgent` has exactly one production caller — the
endpoint's live-agent arm — and `terminal-vocab`'s `restoreFence.test.ts` is the
grep law that keeps it that way.

The state migration (`1.3.0`) is the one place an old restore target is met: an on-disk
`exact { command, agent }` becomes `exact { agent, argv: [] }`, `legacyMostRecent`
becomes `none`, and the remembered `lastAgentCommand` plus the old MRU rows are
dropped. The old `command` is **deleted, never parsed** — re-parsing it is the
hole this closes.

A saved terminal's last-known pull request meets its old shape at `1.6.0`: a
resolved PR saved before the forge said whether it is a draft (`isDraft`)
becomes `pending`, never a guessed `false`, and the PR sensor reads it again
once the terminal runs. The same `backfillSavedSession` runs on every way a
saved session comes in — the ladder, `session.import`, a backup restore, the
legacy import and the browser's **Import session**.

A saved terminal's `git` fact loses `worktreePath` at `1.7.0`: it was the
folder the terminal stood in, under a name that read as the worktree's root.
`backfillWorktreePath` drops the key; the terminal's `cwd` and the fact's
`repoRoot` say both things it could have meant.

## The agent-state watch — the other source

`src/attention/` holds **two** event sources, and a subscriber picks one. The
settle detector above answers a question padi decides for you: *who just started
needing someone*, with the effective-finish quiet conjunct baked in. The agent-
state watch (`stateWatch.ts`) answers the question the SUBSCRIBER asks: *which
agent buckets do I care about* (`states`), *how long must one hold before I hear
about it* (`heldForMs`), and *how often should I be told again while it keeps
holding* (`nagMs`). Those three knobs are the whole of `kolu watch --states /
--held-for / --nag` and of the same-named `watch.open` params — one engine, two
faces — and the CAP rides inside the interval, never as a fourth knob:
`--nag 30m/3` (or `nagMs: "60000/3"`) is three reminders past the first report,
then quiet about that terminal until the state changes. (The wire carries the
pair as `nagMs` + `nagCount`, and padi's decode refuses the count without the
interval — the pairing is unspellable at the faces, refused at the one
entrance that could still spell it.) `--ignore` / `ignoreIds` (and
`--ignore-self` / `ignoreSelf`, resolved at the face from `$KAVAL_TERMINAL_ID`)
mute known terminals fail-open: a stale id
costs nothing, and a new terminal is always watched. Contrast `ids`, which fails
closed.

It reads the ADAPTER, never the bytes: the level is `agentBucket(agent.state)`,
what the agent's own adapter published, so a quiet screen is not taken for an
idle agent (an idle grok repaints about once a second, which starved a byte-quiet
gate forever). `heldForMs` debounces the STATE.

Its events are `snapshot` (already matching when you subscribed — the standing
set, handed over before anything that changed since), `transition` (entered a
state and held it), and `nag` (still holding, one interval later, and capped
when the interval carried a count — each stamped `nag.index` and `nag.left`,
so a script can tell the last one). The nag is the
level trigger, and the difference between a doorbell you can miss and one that
keeps ringing.

**A subscription is fed by exactly one source**, chosen by whether it named any
of the knobs — never merged, because the two answer different questions in
different vocabularies. It follows that the state feed carries no `gone`: a
level-triggered subscriber is not blocked on anything, so a terminal that leaves
simply stops being reported. It follows too that re-opening a name with a
DIFFERENT filter empties its queue — those buffered answers belong to a question
the caller has stopped asking, and the new attachment's snapshot is the standing
truth that replaces them. The question's CAP survives either kind of re-open:
the attachment hands its per-episode nag counts to its successor, because the
budget is the episode's — only a state change re-arms it.

Both sources stamp from ONE daemon sequence (`eventSeq.ts`), because a
subscription's acknowledgement watermark is a single number and has to mean the
same thing whichever source filled its buffer.

The live face is the `watchStates` stream member — the same engine with no queue
in front of it, for a consumer (`kolu watch`) that holds a socket rather than
coming back for a drain. Its first frame is the snapshot, which is what makes the
framework's transparent re-subscribe re-lead with fresh truth.

## agent-distro — the agents a new terminal gets

padi puts [agent-distro](https://github.com/juspay/agent-distro)'s coding
agents — its one package — on the PATH of every NEW terminal it spawns, and the
Agents setting's profiles, built, in its `AI_PROFILE`
([Agents](https://kolu.dev/agents)). It never DECIDES or fetches anything: the
binding kolu-server reads the host's build of the package off agent-distro's
published index (content-addressed for Linux, signed for a Mac) and has this
host pull it from agent-distro's cache over ssh (`@kolu/surface-remote`'s
`pullClosure`), locks each profile and has it BUILT for this host's system
(agent-distro's `lib.mkProfile`, at the package's revision) — on the machine
running kolu when that is a machine of this system, and by THIS host when it is
another, since the commands a profile puts on PATH are built where they run —
then roots it here (`deliverClosure`, which only pins a profile this host built
itself) — `packages/server/src/agentDelivery/` — and tells padi each step; padi
records the set that landed. For its agents a host needs only the ssh login,
`nix` on that login's PATH and outbound HTTPS to the cache — no flakes and no
GitHub egress, for the agents or the profiles. A host that BUILDS its own
profile also realises its derivations — a plugin reader and its Node, two npm
sources, and each listed command's `bin/` — from its own Nix's substituters,
building what none of them serves. A Linux host on Nix 2.17–2.34 needs no Nix
settings (its paths are content-addressed); a Mac, or a Linux host on Nix 2.35+,
must trust the login or the cache's key (`closureRoute`, for the package). A profile built on the machine running kolu
is staged by the host's system and the Nix versions involved
(`deliverClosure`): content-addressed to a Linux host when kolu-server's `nix`,
its store's Nix and the host's all handle the same form (the same side of Nix
2.35), else as built here — signed by no one, so the host takes it only when
its Nix trusts the login; to a Mac always as built. Two cells, two procedures
(`padiSurface` 7.0, `models` since 7.6) and one spawn layer carry it; the module
is `src/agentDistro/`.

- **`agentDistro` (memory-only, `get`/`set`)** — the Agents setting
  (`{ enabled, profiles }`: the harnesses on or off, and the stack of profile
  references over them), PUSHED by the binding kolu-server on every connect
  edge and every preferences write, exactly like `newTerminalPolicy` (the push
  mechanism is `packages/server/src/padi/padiCellPusher.ts`, shared by both).
  padi never reads a reference: it only compares the setting's stack with the
  stack of the set that landed. Not on the MCP face.
- **`agentDistroStatus` (read-only)** — whether the setting's set is on THIS
  host. A set serves only while its profiles are the setting's stack, in order:
  `ready` (the set new terminals get — the package and the built profiles,
  whose references are the stack — and
  `delivering` — true while kolu-server delivers a newer set for the same stack
  and this one keeps serving), `downloading` (nothing serves this stack yet;
  kolu-server has reported it is delivering it), `undelivered` (nothing serves
  and kolu-server has not said it is delivering — never read as a delivery
  under way), `error` (the delivery failed and nothing serves: its cause in
  kolu-server's words on the first line, Nix's own output on the lines after
  it — `@kolu/agent-distro/failure`; or a landed record this host cannot hold,
  in padi's), `off`, or `unavailable` (an unbaked, from-source padi).
  Every other arm about a stack names it (`profiles`), so a reader drops one
  padi has not caught up from. A changed list therefore waits for its own set: no
  terminal starts without a profile the setting names.
- **`agentDistroReceipt` (read-only)** — what this host keeps of its
  deliveries, read off the files on the host (which padi writes as each
  delivery lands): the set that serves, with its package's versions
  (`share/agent-distro/versions`), the last
  run (`updated` · `unchanged` · `skipped` · `failed`, with its words and who
  wrote them), and the last five history events (`history.log`, read with
  upstream's own parser). Published at boot, at every delivery report, and when
  the setting changes; readable with agents off. A later delivery that fails
  shows here and in the logs, never as an `error` status while a set serves.
  A failure's words (the last run's, or `error`'s when the files would not
  read) are one string, stored and republished verbatim: its first line the
  cause, any lines after it the evidence (`@kolu/agent-distro/failure`).
- **`agentDistro.report` (procedure)** — the binding kolu-server's word on a
  delivery to THIS host (`AgentDistroDeliveryReport`, each naming the stack):
  `delivering`, `landed` (the package and the built profiles), or `failed`
  (message). A landing writes kolu's record of the set (`landed.json`, beside
  kolu's GC roots) with one atomic rename, points upstream's `current` at the
  package, stamps upstream's `last-success`, and — when anything changed —
  appends an `updated:` line to upstream's `history.log` in upstream's own
  format (`@juspay/agent-distro/update/history`'s `historyLine`, words from
  `@kolu/agent-distro/landing`'s `deliveryChanges`: upstream's `changes()` for
  the package, `juspay a1b2c3d → d4e5f6a` for a profile) through upstream's
  one writer (`…/update/history-log`'s `appendHistory`, which keeps the log's
  newest `HISTORY_LINES` under the lock upstream's updater takes too), so a
  host that also runs agent-distro's Home Manager module keeps ONE bounded
  log. The `current` link and `last-success` stamp are named by upstream too
  (`…/update/state`). A landing naming a
  path not on this host is padi's own failure, recorded and thrown back. padi
  never retries and never runs Nix for agents — kolu-server delivers again on
  upstream's schedule, on every bind, and on the user's check. Binder-only; not
  on the MCP face.
- **`agentDistro.models` (procedure, `padiSurface` 7.6)** — which models a
  harness offers on THIS host, for kolu's setup form and its answer check
  (`src/agentDistro/models.ts`). padi runs the serving package's
  `bin/agent-distro --models <harness>` (`@kolu/agent-distro/models`) in the
  `cwd` it is given — the work's repository, whose own `plugin.json` composes
  over the profiles — in THE ENVIRONMENT A NEW TERMINAL THERE ENDS UP WITH:
  that terminal's own spawn (`composeSpawnInput`: the plugin dir,
  `AI_PROFILE`, the toolchain), run once as `<shell> -i -c` so the person's
  dotfiles are read the way a terminal reads them
  (`src/ptyHost/shellEnv.ts`, its wrapper files written by kaval's
  `writeInitFiles`). A key only `~/.bashrc` exports reaches the list, as it
  reaches a launch.

  THE CAPTURE'S OWN RULES, since asking a shell is not spawning one. Only a
  shell kolu wraps can be asked (`kolu-pty`'s `isShellKoluWraps`, read off the
  planner's own selector) — any other is named as such before anything is
  spawned. It runs in its own session, so an rc file's `/dev/tty` prompt
  cannot hang it and what
  it started dies with it: a capture that does not answer in time, or whose
  caller withdrew the question, ends by SIGTERM→SIGKILL on the whole group
  and settles either way. What is printed on fd 3 is DECODED, never cast, and
  neither it nor the shell's stderr is kept past its cap. The answer is what
  the person's shell contributed: this spawn's own plumbing (`ZDOTDIR` naming
  a wrapper directory already removed, `KAVAL_TERMINAL_ID`) is dropped, so
  nothing started from it is told it lives in a terminal that never existed.
  Calls in flight for the same directory and layer share ONE capture (an
  Effect `Cache` that keeps nothing once it answers), so a two-role form
  replays the dotfiles once rather than per question.

  THE LIST RUN'S OWN LIFETIME. The run's `bin/agent-distro --models` is in
  its own session too, and a caller that withdraws the question — the setup
  form moved to another harness, or closed — ends it and what it started
  (the harness's own list command) by the same SIGTERM→SIGKILL ladder on the
  whole group (`src/processGroup.ts`). A withdrawn run is not a failure:
  nothing is logged and no `AgentModelsUnavailable` is built.

  THE LIST IS REMEMBERED, AND A STREAM CHECKS IT. The last list a question
  READ is kept in padi's memory, keyed by harness, folder and the agent layer
  padi serves there (`src/agentDistro/modelList.ts`). The form's
  `agentDistroModelList` stream (7.18) opens on it, marked as being checked,
  and starts a check that every asker of that key joins — one read in flight
  per question, ended when the last asker leaves. A failed check keeps the
  last good list for the next open; a successful one remembers what it read.
  The procedure above still reads NOW and never answers the remembered list;
  what it reads is what the form is shown next time. A new padi starts with
  nothing, and the memory is bounded (sixteen questions, the shell capture's
  own capacity).

  It answers upstream's word unchanged: the ids the harness
  listed or `unlisted`. A host whose agents are not ready, a serving package
  OLDER than kolu's calls (read off its own `share/agent-distro/answers`, so
  its picker is never run for it) or one whose answers file is there and
  names nothing (BROKEN, not old: `AgentPackageUnreadable`, which also turns
  the host's status to `error`), a shell that cannot be asked (named, never
  a quiet fall back to padi's own environment), a list command that fails, or
  output kolu cannot read is the declared `AgentModelsUnavailable` with the
  words (`@kolu/agent-distro/status`'s `agentsNotReadyWords` /
  `agentsTooOldWords`, the failure's own stderr, capped) — never an empty
  list. The
  `agentDistroStatus` `ready` arm carries the serving package's `answers`, so
  kolu-server refuses a harness question for such a host before any form
  exists. Read-only; denied on the MCP face, because the harness and model
  are kolu's to offer.
- **`agentDistro.launch` (procedure, `padiSurface` 7.7)** — how a harness's
  launch takes a model on THIS host: the serving package's `agent-distro
  --launch <harness>`, which reads the harness's adapter and runs nothing, so
  it answers whether or not the list works today. It is what the fleet face
  starts a planner or implementor with. A host whose agents are not ready, or
  a package older than `--launch`, is the declared `AgentLaunchUnavailable`.
  Read-only; denied on the MCP face.
- **Keeping it current** — kolu-server's job, not padi's: it delivers on
  upstream's schedule (02/08/14/20 UTC, retries on a failed run), whenever this
  padi binds or takes a changed setting, and when the user asks — re-reading the
  index, re-locking and rebuilding every profile. On the machine running kolu,
  a landed set wins over the floor once it exists. Only the newest delivered
  package and the newest build of each profile in the stack have a GC root
  (kolu-server writes them under `~/.local/state/kolu/agent-distro/gcroots/`
  on the host — `@kolu/agent-distro/gcRoots` — and padi removes every other
  root there: as a stack lands, all but its own, and at boot all but the set
  it serves — so a host whose agents are off still drops an older kolu's
  per-bundle roots; the directory is part of padi's bake, `gcRootsDir`): after
  an update the
  previous one can be garbage-collected under a terminal still using it, a
  limit the docs state rather than a root padi holds.
- **The spawn layer** — at each spawn (fresh, wake or restart) padi asks the SAME
  question the status answers (`newTerminalLayer`, over `assessAgentDistro`):
  only a host reading `ready` gives a layer, so a host `downloading` or in
  `error` spawns terminals with no agents — and so does any host before
  kolu-server's first push, since the setting starts OFF in each process. The
  one spawn that waits instead is the restore padi starts by itself
  (`restoreAfterOwnRestart`, above): on a padi with the agent package it holds
  until the setting is pushed and the host reads `off` or `ready`. The ready set is the one kolu-server
  last landed here, else the FLOOR's package with no profile (local machine
  only). Its exact paths are stamped on the terminal record (its one `agents`
  struct — the tile pill): the package's `bin/` joins the terminal's toolchain
  AFTER kolu's own tools, riding the same `KOLU_TERMINAL_TOOLS_PATH` stamp the
  rcfile re-asserts — and it is a **pinned store path**, deliberately NOT a
  `tools/<i>` link: agent-distro's currency is the delivery above, not the
  tool link `agentToolsBake.ts` owns (the link exists only for kolu's own CLIs,
  whose skew against the daemon is a contract break); `AGENT_DISTRO_PLUGINS`
  names the `kolu-agent-plugin` copy of kolu's agent plugin;
  the built profiles' store paths are exported as `AI_PROFILE`,
  whitespace-joined in stack order — and with no profile it is not set at all.
  A running terminal never changes set, except through `lifecycle.restart`: a
  fresh PTY on the same id (same cwd, layout, parent, theme), flipped through
  sleep and wake, so it re-resolves the layer — what that means for the user
  (the conversation, a plain shell) is
  [kolu.dev/agents](https://kolu.dev/agents#restarting-a-terminal-onto-the-current-agents).
  The call answers once the new PTY is up, with the `agents` it got and whether
  it `resumed` the conversation; a kill that fails with the PTY still alive puts
  the record back on it and fails. An attach that lands in the restart's
  dormant middle waits for the new PTY rather than answering `TerminalNotFound`
  (which a client's attach loop reads as "gone" and stops on). A saved record's
  `agents` from before the one-package release is dropped by the state
  migration (`1.2.0`): the spawn that brings it back stamps it afresh.
- **The family walk** — `lifecycle.sleep`, `wake`, `restart` and
  `discardSleeping` act on a terminal AND every split under it (the registry's
  `parentId` tree, `familyOf`). Sleep flips the family leaves-first and persists
  the whole tree ONCE before releasing any PTY; restart is the sleep walk then the
  wake walk, with `restartsInFlight` set for every member so an attach during the
  dormant middle waits. A member's own arm is its claim — `beginSleep` returns
  false on an already-sleeping record — so the verbs are idempotent per member.
  The failure paths are family-shaped too. Wake climbs to the topmost DORMANT
  ancestor, then spawns that subtree roots-first AWAITING each wire: a member
  whose spawn failed (its sleeping record restored) has its whole subtree skipped,
  so a live split is never left under a tile with no PTY. Restart kills and
  respawns roots-first; if a member's restart throws, every member the walk had
  flipped but not yet replanted has its still-running PTY released before the
  error propagates (otherwise a later Wake would double-spawn on that id).
  Discard removes the dormant subtree children-first, and REFUSES a mixed family
  (a dormant parent with a live descendant) rather than orphaning a running
  terminal under a removed `parentId` — the RPC answers not-found for that
  refusal, and the client's close paths route per arm instead (live members
  killed, dormant ones discarded). `lifecycle.create` still refuses a dormant
  parent: the family moves together, so a split is created only under a live
  tile.
- **The profile in effect** — once a terminal with agents is spawned and wired,
  padi runs its package's `bin/agent-distro --list --json` ONCE, in the
  terminal's resolved cwd and with its spawn env (`inEffect.ts`), and writes
  upstream's `profile` field onto the record as `agents.effective` (`{ name,
  description, source }`, named with upstream's own `nameText` / `sourceText`:
  `juspay + my-repo`; the parse is `@kolu/agent-distro/inEffect`). Upstream
  composes it — a repository's `plugin.json` over the `AI_PROFILE` stack — and
  reads the built profiles without fetching; padi never re-derives it. It
  never blocks or fails the spawn: a failure or a timeout is logged and leaves
  `effective` absent (as does a launch with no profile at all), and an answer
  for an entry that was since killed, slept or re-spawned is dropped.
- **Where it lives** — `src/agentDistro/`, one module per thing that changes
  on its own clock: `bake.ts` (what the build baked), `onHost.ts` (the set this
  host serves), `layer.ts` (what a terminal spawned now gets, and its record
  stamp), `inEffect.ts` (asking agent-distro for the profile in effect),
  `deliveries.ts` (what kolu-server has reported about deliveries here, and
  landing one), `receipt.ts` (what the files on the host say), and
  `agentDistro.ts` (kolu's policy: the status, the receipt, the report).
  kolu's contract with upstream agent-distro — the state layout, the landed
  set, the history wording — is [`@kolu/agent-distro`](../agent-distro), which
  padi imports, beside upstream's own vocabulary (`@juspay/agent-distro`).
- **The bake** (`src/agentDistro/bake.ts`) — `KOLU_AGENT_DISTRO_STATE` (where
  this host keeps the package's `current`, the history log and the landed
  record, both arms), `KOLU_AGENT_DISTRO_BUNDLE` (the local floor, `default`
  wrapper only) and `KOLU_AGENT_PLUGIN_DIR` (both arms), baked by
  `@kolu/agent-distro`'s Nix half (`packages/agent-distro/default.nix`).
  (`KOLU_AGENT_DISTRO_DELIVERY` — the flake, index, cache and schedule — is
  kolu-server's alone.) The floor is read through its manifest
  (`share/kolu/agent-distro.json`), never a directory layout. Unbaked reads as
  none; a half bake, or a floor without its manifest, throws at boot.
  Every one is `KOLU_*`, so no terminal inherits them. A change to any of them
  changes the wrapper's own store path, so the agent-tools bake record
  (`agentToolsBake.ts`) already drains a same-build resident that predates it.

## The odu sibling — another daemon's surface, re-served

odu's web daemon is a per-user singleton, absent on most machines, that publishes
a board of every run it has recorded. padi does not fold that board: it RE-SERVES
odu's own surface. Two of odu's members ride padi's socket at `surface/odu/*` —
`cells.service` (who is serving, and on what origin, so a link out dials where the
daemon actually is) and `streams.checkout({ repoRoot })` (one checkout, whole:
the run it stands for, that run's work, and what ran before it). A reader
subscribes to odu's `checkout` stream exactly as odu's own board page does: same
schemas, same frames, one contract with one owner. The subscription is keyed by
the REPO ROOT it asks about, so a terminal that `cd`s re-keys onto the checkout it
moved to rather than waiting for something to re-derive a frame.

What padi supplies is a link and nothing else (`./odu.ts`) — three facts only this
file knows, and all three are odu's own values, imported rather than restated:

- **Where odu's socket is** — `serviceSocketPath()`, re-read on every dial because
  it is derived from the daemon's own environment, never remembered.
- **Whether this build may speak to it** — `admitService`, odu's comparison beside
  the version it is about, so padi never compares contract versions itself and
  cannot get the direction of that comparison backwards. A refusal is loud: logged
  at error, and carried to every reader as a FAILED subscription
  (`SurfaceUpstreamRefused`, with odu's own sentence on it) rather than as a hold
  or an absent frame. An odu this build cannot read is a different fact from no
  odu at all, so the Inspector draws a stated reason where an absent daemon draws
  nothing.
- **What "nothing to say about this checkout" is** — odu's `CHECKOUT_NONE`, handed
  to the re-serve as the member's absent frame, so a daemon that was stopped CLEARS
  a reader instead of leaving it painting the last board forever. It is deliberately
  the same frame for "odu is not running here" and "this checkout has no runs": a
  reader that cannot act on the difference should not be handed it.

Everything else belongs to the framework, which is why this module is three dozen
lines rather than a daemon-sized one. `unixSocketConnector` owns the dial, and is
the one thing that can tell `ENOENT`/`ECONNREFUSED` ("nothing is serving") from
"it broke"; `makeSession` owns the reconnect loop, the give-up budget and the
quiet `absent` steady state — probed at the ceiling, logged at debug, never ageing
into a terminal failure; `reServeSurface` owns the demand gate and the hold-open
relays. See [`@kolu/surface-remote`](../surface-remote)'s README for all three.
Nothing here ever STARTS odu: bootstrapping is `odu web`'s job.

The served contract does not vary by machine. `padiServedSurfaces` carries odu's
tags whether or not an odu daemon is installed, so a caller meets the same wire
everywhere and absence arrives as a FRAME rather than as a missing tag — a tag set
that changed with a neighbouring daemon's installation would make every client's
contract a function of the host it happened to reach. The schemas are odu's own
(`@odu/service-client`, grafted from the npins `odu` pin — see
[`@kolu/padi-client`](../padi-client)'s README for the graft).

## Tests — which lane a file runs in

`vitest.config.ts` sorts every `src/**/*.test.ts` file into exactly one of
three vitest projects:

| Project | Which files | How they run |
| --- | --- | --- |
| `serial` | every file neither list below names | one at a time, in the service lane (`ci::daemon`) |
| `side-by-side` | `PADI_SIDE_BY_SIDE_TESTS`, in [`@kolu/daemon-test-gate`](../daemon-test-gate)'s `src/shardSequencer.ts` — the dial suite's three kaval-deadline files | at the same time as each other and nothing else, in the service lane |
| `on-request` | `ON_REQUEST_TESTS`, in `vitest.config.ts` | only when a recipe names the file by path: `ci::upgrade-window` and `ci::agent-models` |

**A new test file needs nothing:** it lands in `serial` and runs one at a time
in the service lane. Name a file in one of the two lists only to take it out
of that.

What a maintainer must not break:

- **One file, one project.** A file in two projects runs twice; a file in none
  runs nowhere and CI stays green. `serial` excludes exactly what the other
  two include, from the same two lists.
- **The lane is said in the config, not on a command line.** The service lane
  is `test:daemon`, `vitest run --project=!on-request`. A `--exclude` flag
  reaches no project once a config declares any, so it would leave the file
  in the lane.
- **`side-by-side` is for files that hold nothing machine-wide** and mostly
  wait. Its files overlap on one machine, under whatever else that machine is
  running.

`src/testLanes.watchdog.test.ts` holds all of this on the value the config
exports: the three project names, both lists, and `serial`'s exclusion of
exactly those. A fourth project or an extra `exclude` turns it red.

## What padi knows nothing about

Location is structure, so the boundary is defined as much by what padi refuses to
reach for as by what it owns:

- **`packages/server`.** padi NEVER imports kolu-server — the dependency arrow
  points strictly OUT. The few facts the server knows about itself are INJECTED at
  boot (`setKoluServerProcessId` · `setSpawnServerVersion`), never imported, so no
  edge ever points back in.
- **The conductor.** The ACP conversation kolu drives its terminals from is
  kolu-server's, not padi's: ONE conversation for the whole fleet, whose hands
  are the kolu MCP tool list lifted over kolu-server's host map, reaching each
  host through the padi client it already holds. padi therefore spawns no child
  but its kaval, bakes no adapter or MCP binary into its wrapper, and carries
  no transcript — the record lives in kolu-server's state store. A padi that
  kept writing one would be a second, divergent copy of a conversation it does
  not host. What padi owes the fleet face is exactly `padiSurface`, which it
  already serves to every other client.
- **The app logger.** padi has its OWN identity-free pino logger (`./log.ts`): it
  mirrors kolu-server's level/format but does not import the server's
  `hostname.ts` identity base, so the arrow is `@kolu/padi → pino`, never back into
  `packages/server`.
- **The conf store.** Preferences — plus the still-`koluSurface`-hosted `session`
  / MRU / `terminalList` primitives — stay kolu-server's single source of truth
  until W2.2 gives padi its own state-root. padi reads/writes `session` only
  THROUGH the framework-owned surface cell (backed by `confStore(store,
  "session")`), never the raw conf store, so it carries no dependency on the
  server's `state.ts`.

## Status

- **W1.C / W1.M / W1.R — shipped:** the contract, terminal-domain move, native
  serving, and client migration sealed the package boundary.
- **W2.2 — shipped:** the package became the durable process —
  `package = process = staleKey` — and owns its kaval.
- **W3.1 — shipped:** local and remote binders consume the same complete surface;
  the PWA, kolu-server, kolu CLI/MCP, and padi-tui are live consumers.
- **Current contract:** the version is `PADI_SURFACE_VERSION` in `src/surface.ts`
  (whose comment carries the per-bump history); exact member/policy coverage and
  version pins live in `src/surface.test.ts`. Deliberately not restated here — a
  hardcoded number drifted twice before it was noticed.

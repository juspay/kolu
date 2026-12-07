# @kolu/padi-client

Everything you need to **talk to** a padi, and nothing padi needs to **be** one.

[`@kolu/padi`](../padi) is the per-host workspace daemon: PTYs, sessions, the
attention engine, kaval. This package is the half of it a *client* holds — the
`padiSurface` contract, the vocabulary that contract speaks, the dial that
reaches a running padi over its unix socket, and the terminal watch kit — carved
out so a consumer can hydrate it **without installing the daemon**.

```ts
import { connectPadi } from "@kolu/padi-client/dial";
import { Effect, Stream } from "effect";

// The socket is GIVEN, not guessed — see "Finding the socket" below.
const connection = await Effect.runPromise(connectPadi(process.env.PADI_SOCKET!));
const ids = await Effect.runPromise(
  Stream.runHead(connection.client.padi.surface.terminals.keys(undefined)),
);
```

Part of the kolu monorepo — `"@kolu/padi-client": "workspace:*"`.

## Why it is its own package

Hydration is **per-package**. A repo that consumes kolu from a content-addressed
pin copies a package *directory* and installs that directory's declared
dependencies from its own manifest — so what a consumer pays is the transitive
closure of the **manifests**, not the set of modules its own code happens to
reach.

That is what made `@kolu/padi` unusable for a server that only wanted to speak
the surface. padi's manifest names `kaval`, which names `node-pty` (a native
binding) and `@xterm/headless`; so "give me a spec object and a dial function"
arrived as a PTY host with a compile step.

|  | `@kolu/padi` | `@kolu/padi-client` |
| --- | --- | --- |
| workspace packages | 34 | 21 |
| npm packages | 38 | 12 |
| native modules | `node-pty`, `@parcel/watcher` | `@parcel/watcher` |

The thirteen workspace packages it drops are the daemon and TUI tier: `kaval`,
`terminal-snapshot`, `terminal-themes`, `@kolu/xterm-kit`, `@kolu/serve-dir`,
`@kolu/surface-remote`, `@kolu/surface-map` and the rest — and with them
`node-pty`, the whole `@xterm/*` suite, `@resvg/resvg-wasm`, `pino`, `conf`,
`marked`. The exact set is **pinned by a test**, not asserted here:
[`src/hydrate.closure.test.ts`](src/hydrate.closure.test.ts) walks the runtime
import closure *and* the declared manifest closure, and fails if either grows.
That test also records the one residual — `@parcel/watcher` and the Claude Agent
SDK ride in through two integration packages whose `/schemas` entry is a pure
leaf but shares a manifest with its machinery — and what fixing it would take.

`@kolu/padi` **depends on this package**; the arrow never points back. There is
one spec, in one place, and the daemon serves the same object its clients dial.

## Finding the socket

**Be told it; don't derive it.** `$PADI_SOCKET` is stamped into every PTY a padi
spawns, so a program running in a kolu terminal already has the answer, and an
explicit path is always accepted.

`@kolu/padi-client/rendezvous` also ships the path *formula* —
`padiSocketPath(stateRoot)` → `$XDG_RUNTIME_DIR/padi-<digest>/padi.sock` — and it
is the right answer on the **construction** side, where the daemon decides where
to bind. From a client it is a guess about someone else's environment, and padi's
own discovery is explicit that the guess loses: `residentPadiSocket` takes the
resident's `state-root` manifest over "any caller's own-env guess (never a bare
digest-path recompute, which is exactly what reproduced the bug)". The bug was
[#1713](https://github.com/juspay/kolu/issues/1713) — a `nix run` outside a login
session computed a different runtime drawer than the live daemon and hung for
thirty seconds against a padi that was up the whole time.

The read-back that corrects a guess — manifest discovery, gated on a live pid
holder — needs kaval's owner-only-dir and socket-inode checks, so it lives in
`@kolu/padi/stateRoot` and is out of reach here. Recompute only when the client
and the daemon share a launch context.

## The second pin — `osfacts-client` — is no longer yours to graft

**It used to be.** `@kolu/surface-daemon-supervisor` states its
`ReadSocketHolders` seam in the vocabulary of
[`juspay/osfacts`](https://github.com/juspay/osfacts)'s TypeScript client — that
is deliberate and argued at the seam (the success half and the three failure
tags have one provenance, so a local copy would be *"a second name for facts it
does not produce"*). `osfacts-client` is grafted into this tree from an npins pin
and gitignored, so it is **absent from the archive you vendor**; and `./dial`
reached the supervisor's BARREL, which compiles `endpoint.ts`, which names that
vocabulary. Every consumer of `connectPadi` therefore had to graft a second pin,
guard its revision, and carry shims for a daemon runtime none of its own source
called.

**The leaf entries closed it.** Each daemon package now publishes the narrow door
the follow-up note here used to describe:

| leaf | what it carries | what it no longer compiles |
| --- | --- | --- |
| `@kolu/surface-daemon-supervisor/dial` | `dialSocket`, `DaemonContractSkewError`, `isContractSkewError`, `DaemonConnection` | `endpoint.ts` — the drivers, the convergence probe, and `osfacts-client` |
| `@kolu/surface-daemon/home` | `resolveDaemonHome` + the home path algebra | `daemonMain`, `daemonProcessMain`, the process-signal tier |
| `@kolu/surface-daemon/lifetime` | `DaemonLifetime`, `DaemonLifetimeInfo`, `lifetimeInfo` | the same |

`connectPadi` reaches all three, and `hydrate.closure.test.ts` now asserts that
**no bare daemon barrel** is in this package's import closure — the list that
used to record those two barrels as a KNOWN cost is empty, and empty is the
assertion. `osfacts-client` left `IMPORTED_ALLOWED` with them.

It remains in `DECLARED_ALLOWED`: hydration is per-MANIFEST, so a consumer that
copies `@kolu/surface-daemon-supervisor`'s directory still copies a manifest that
names it. What changed is the part that cost real work — nothing a consumer's
`tsc` compiles resolves it any more, so there is no revision to keep in step
with a binary and no `TS2307` to chase.

Be precise about what that does NOT mean, because the two questions are easy to
run together: you still **copy** the directory. `@kolu/surface-daemon-supervisor`'s
manifest still names `osfacts-client`, so the declared closure still contains
it, and `nix/consumer.nix` still asks you for a source (`pinnedSources`) rather
than inventing one. The graft that is gone is the one your COMPILER needed; the
one your copier needs is still yours.

## The odu graft — `@odu/service-client` and its closure

`./surface` imports `@odu/service-client/surface` to assemble
**`oduCarriedSurface`** — the odu members padi carries on its own socket, at
`surface/odu/*`. Not a second contract: both members are reached through
`oduServiceSurface.spec` rather than restated, so a change odu makes to the shape
of a checkout frame is a change here by construction. What kolu chooses is only
WHICH members cross its wire, and it carries the two a reader needs —
`cells.service` (who is serving, and on what origin) and `streams.checkout` (one
checkout, whole). The rest is deliberately left behind: mirroring odu's board
would have every kolu host holding every run of every checkout, and re-serving its
procedures would put `run.start` behind kolu's same-origin gate.

`ODU_FORWARDING_POLICY` is that sibling's own policy, beside rather than inside
`PADI_FORWARDING_POLICY`: a policy answers "how does THIS surface's member survive
a hop", and the two surfaces are two contracts on two clocks. One flat map over
both would leave the set-equality gate — which proves a policy names every member
of its surface and no others — unable to prove either; `oduMemberKeys()` is the
twin of `padiMemberKeys()` that gate reads.

Those sources are a GRAFT rather than a dependency (`nix/workspace.nix` says
why): that file copies the trio `@odu/service-client`, `@odu/run-client` and
`@odu/run-history` out of the npins `odu` pin into `odu/` (gitignored, never
committed), exactly as `osfacts-client` is grafted from `osfacts`. Three
directories rather than one because that is the closure of the first:
`service-client` re-publishes the durable record shapes from `run-history`, which
reaches `run-client`'s node-status vocabulary.

Their manifests declare `effect` alone — in odu the `@kolu/*` sources are
hydrated from a pin, so naming one would send its package manager to a registry
for a package that is not published. In kolu that edge is declared in
`pnpm-workspace.yaml`'s `packageExtensions` (pnpm's own way to say it), and both
walks here know the difference: `IMPORTED_ALLOWED`/`DECLARED_ALLOWED` list the
trio, and the import walker holds a grafted member's bare imports to
resolvability rather than to a manifest declaration it does not own.

## The export map

| entry | what it is | browser-safe |
| --- | --- | --- |
| `./surface` | `padiSurface` — the Effect Schema contract, the per-member forwarding policy (`value` = hold-open vs `delta` = fail-through), the frozen control-core sibling, and the whole terminal vocabulary it speaks (records, errors, chrome, policy and transcript-export schemas, and `diagnostics.read`'s answer from `diagnostics.ts`), re-exported from this one entry. It also declares the **odu sibling** padi re-serves at `surface/odu/*` — `oduCarriedSurface` (odu's own two member declarations, never a narrowed copy), its own `ODU_FORWARDING_POLICY`, and the composed `padiServedSurfaces` — see the graft note above | ✅ |
| `./attention` | the ATTENTION FOLD over two of that contract's members — the `urgency` cell's class lists and the `activity` stream's live set, folded into `TerminalAttention { klass, live }` and its per-host / per-scope siblings (`urgencyListOf` — the ONE wire→class rename, one list at a time, for a reactive mirror that copies with `mapArray` rather than subscribing to every id; `frameByClass`, its copying whole-map reading; `programStatesOf`, the cell's `programs` as a map of which listed terminals a program put there; `frameClassOf`, `hostActiveIds`, `scopeAttention`). Pure: what padi's partition MEANS, shipped with the feeds so a consumer reads them rather than reinventing the reading | ✅ |
| `./attach` | the `terminalAttach` CONSUMER CONTRACT — `frameGrid` (the ONE reading of a frame's size: a `snapshot` is bytes laid out at its own `grid`, a `resized` is the pty's mirror moving at that point between two bytes, a `delta` states nothing), plus `isSnapshotFrame` / `isResizedFrame` and the rules the schemas do not state: that the STREAM owns the consumer's terminal size and those two frames are the only things that may change it; that a `resized` frame's whole content is its POSITION, so a consumer that buffers bytes must buffer the resize in line with them; that you still ASK with `resizeTo` and may not get it (last-attach-wins on a shared pty), which is a size disagreement to re-assert on the RECORD rather than a frame to refuse; that a clean end is not an exit; and that silence needs a deadline. The frames themselves are `TerminalAttachFrame`, on `./surface` | ✅ |
| `./dial` | `connectPadi` — dial a socket, handshake the frozen control core, gate the surface version (`assertPadiSurfaceCompatible`), and hand back both typed faces over one dispatch (`padiClientOver`, `scopePadiSurface`). `dialPadiHello` is the ungated half, for a caller that wants to read `hello` and judge for itself | ❌ `node:net` |
| `./rendezvous` | the path *formula* — state-root → digest → `$XDG_RUNTIME_DIR/padi-<digest>/padi.sock`, plus `productionPadiStateRoot` / `resolvePadiStateRoot` / `padiDigest` / `padiGatePath`. Pure: no probing, no kaval. Construction-side; see **Finding the socket** before dialing with it | ❌ `node:` paths |
| `./watch` | the terminal watch kit — `watchTerminals`, the one `awaitTerminalCondition` engine and its two named waits (`awaitAgentState`, `awaitOutputSettled`), and `awaitWatchEvents` | ❌ mirror |
| `./watchScope` | which terminals a subscription reports: `watchScopeOf` (the only constructor, where every never-match refusal lives), `scopeAdmits` (the only reader) | ✅ |
| `./watchDuration` | how a watch face spells an interval and its cap as ONE argument — `parseDuration`, `parseNag` (the `--nag 30m/3` slash), one refusal grammar read by both faces | ✅ |
| `./terminalVocab` | the pure folds over a terminal record — `activeAgent`, `isWaitState`, `WAIT_STATES` | ✅ |
| `./terminalId` | how a user NAMES a terminal — `resolveTerminalId` (any unique prefix, case-folded, exact-wins, an empty query refused) and its `ResolveResult`. Generic over the caller's own id type, and the file imports NOTHING — not even `import type` — because the consumer that asked for it resolves prefixes inside the package its browser bundles | ✅ |
| `./screenTail` | `tailLines` — the DEFINITION of what `screen.text { tail: N }` answers: the last N lines of the rendered screen, trailing blank viewport dropped first. padi applies it before replying, so kolu's faces receive the tail instead of slicing a scrollback; it stays a published entry because it is that reply's contract and is read outside this repo (olai imports it). Also import-free | ✅ |
| `./upload` | what may be dropped onto a terminal and how big it may be — `MAX_UPLOAD_BYTES`, the extension allowlist, `rejectionFor`. The gate a sender applies before encoding is the gate padi applies before writing, so the two cannot drift | ✅ |

**The conductor's wire vocabulary is no longer here.** It used to be an entry of
its own, back when padi hosted the ACP conversation. kolu-server hosts it now —
ONE conversation covering every host, rather than one per daemon — so the
schemas moved with it, into `@kolu/common` beside `koluSurface`, and
`padiSurface` lost the conversation's cell, its transcript stream and its
procedures. The contract olai and drishti vendor is smaller for it: a padi
contract declaring members about an agent padi does not run would be teaching
its consumers something false about the daemon they dialled.

## What stayed in `@kolu/padi`

**The line is HYDRATION COST, not client-vs-daemon.** Plenty of client-side code
stayed behind, and saying "it wasn't contract-shaped" would not classify it: a
module stays with `@kolu/padi` when moving it would put a new npm package in
every consumer's manifest, or when it genuinely needs the daemon tier. That is
the criterion the closure test above enforces, so it is the one to apply to the
next module that wants to move.

Needs the daemon tier:

- **`@kolu/padi/remote-dial`** — reaching a padi on another host over ssh.
  `PADI_REMOTE_DIAL` names a nix package and a binary, and `dialAgentOnce` ships
  that closure to the host: this is the daemon, not the contract.
- **`@kolu/padi/stateRoot`** — discovery of the padis actually running on this
  box, and the kaval placement beside each. Reads the filesystem, asks kaval.
- **`@kolu/padi/endpoint`** — needs `terminal-snapshot`.

Would cost every consumer a new npm package, for code no consumer has asked for
yet:

- **`@kolu/padi/read`** and **`@kolu/padi/render`** — the CLI's client-side read
  and text formatting. Pure client code by every other measure (they import this
  package and nothing daemon-tier), but `render` pulls `columnify`, and a
  formatter is not what the out-of-repo consumer came for.

  One asked, so two of `render`'s folds came across: the id-prefix resolution and
  the screen tail, now `./terminalId` and `./screenTail` above. Neither is
  formatting — one is padi's ADDRESSING and the other defines its `screen.text`
  tail — and both were being written out again downstream, with the downstream
  header naming this manifest as the reason. What stayed behind is the part that
  genuinely is a formatter: the roster table, the columns, `columnify` — and it
  is true rather than aspirational, because `render` does not re-export the two
  that left. Faces import `./terminalId` from here; inside this repo
  `./screenTail`'s caller is now the daemon, which cuts the tail before it
  crosses the wire — olai still imports it to cut its own. The
  rest of `render` moves the day someone asks, on the same terms.
- **`@kolu/padi/containingTerminal`** — "am I running inside a kolu terminal",
  which is a question only something inside one asks. Free to move (it reads one
  env name from `kolu-pty`, already in the closure); it has simply never been
  wanted from outside, and an entry nobody asked for is an entry to un-publish
  later.
- **`@kolu/padi/watchSpec`** — the argv grammar for `kolu watch`'s knobs: a CLI
  concern, not a wire one.

## When an `urgency` frame is evidence

The `urgency` cell carries four id lists (asking · working · linger ·
finished) and one flag, `settled`. While `settled` is `false`, padi has not
finished looking: it has not adopted kaval's terminals yet, it is still reading
an adopted terminal's agent for the first time, or a kaval recycle is
draining. The lists of such a frame are empty for want of looking.

A reader must keep what it last knew across an unsettled frame, never treat its
empty lists as "nobody needs you". `urgencyEqual` compares `settled`, so a quiet
host still publishes the moment it has looked. A frame without the key (a 7.11
padi) decodes as settled.

Beside the lists, `programs` (since 7.21) names which of their ids a program
that is not an agent put there, with the state it reported — ids and states
only, never the program's words. An alert for a host that is not on screen
reads it to say what the program did. A 7.20 padi's frame decodes to `[]`: its
lists hold agents only. The active terminal record carries the same program
in full, as `program`.

## A program's notifications — `programNotifications` (since 7.17)

The `programNotifications` cell is the latest bell or OSC 9 / 99 / 777
message of each terminal that ran no agent when it arrived:
`{ id, at, notification }[]`, the whole list per frame. `notification` is a
`bell`, or a `message` whose `title` and `body` are the PROGRAM's words, already
cleaned and cut short by kaval; never present them as kolu's. `at` is padi's
wall clock when it arrived, strictly increasing per terminal, and it stands for
the notification: `programNotificationsEqual` compares ids and `at`s.

The reader's rule: the cell's FIRST frame is the baseline, remembered and never
rung (a notification sent while nobody was listening is gone). After that, an
entry whose `at` differs from the one remembered for its terminal is new and
rings once; the same list sent again (a reconnect's replay) rings nothing; an
entry that left the list is forgotten, because its terminal's PTY ended.

## A branch's two streams — `pullRequest` and `branchCheckout`

Two stream members are about a BRANCH, not a terminal: they need no terminal
to exist, which is how kolu's Conductor reads a piece of work's facts from
the work's own key.

- `pullRequest` — the pull request of `ask`: a branch
  (`{ kind: "of-branch", branch }`), asked from the folder that branch is
  checked out in so the forge's own tool maps it to its remote counterpart,
  or one pull request by number (`{ kind: "number", number }`). Snapshot then
  changes. A branch checked out nowhere answers `pending`, and a resolved
  reading says when the pull request closed (`closedAt`).
- `branchCheckout` (since 7.13) — `{ repoPath, branch }`, what git on the
  host says about the branch: `repository` with the repository's `root` and
  where the branch is checked out (`at` a folder, or `none`),
  `not-a-repository`, or `unavailable` with git's reason. The last two
  conclude nothing about the branch. A worktree cut or removed, or a branch
  switched in one, is a new frame.

## Docs

- The daemon, whole — [`packages/padi/README.md`](../padi/README.md)
- Plan of record — [Atlas: padi](https://kolu.dev/atlas/padi)

## Reactive list identity

The surface declares daemon-inventory rows keyed by `socket` and saved-session
terminals keyed by `id`. Solid consumers retain those records across reordered
snapshots. The activity feed contains two different identities (`repoRoot` and
`command`), so it does not declare one shared array key. Host listeners have a
compound address identity; urgency lists contain primitive terminal IDs.

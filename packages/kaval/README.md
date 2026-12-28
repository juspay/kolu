# kaval

<img src="./logo.svg" width="128" align="right" alt="Kaval terminal daemon logo: a guarded prompt with three PTY session dots" />

**kaval** (Tamil காவல், _kāval_ — "watch, guard"; pronounced **_KAH_-val**, the
first _a_ long, as in _father_) is the **multi-client PTY-owner primitive** (and
the standalone `kaval` daemon built on it). One `PtyHost` owns any number of
PTYs; each PTY is a `node-pty` child paired with an `@xterm/headless` screen
mirror and a set of VT-derived event taps, fanned out to any number of
consumers through a bounded broadcast `Channel`.

It owns **only** the PTY. It knows nothing about git, pull requests, agent
detection, the file tree, or any wire protocol — those live above it. It also
knows nothing about shell-environment preparation: callers hand it a ready
`shell` / `args` / `env` (kolu builds those in [`kolu-pty`](../integrations/pty)).

```
                       ┌──────────────────────── PtyHost ───────────────────────┐
   spawn(shell,env) ──►│  node-pty child ──► @xterm/headless mirror              │
                       │        │                     │                          │
                       │     onData        OSC 7 / 0,2 / 633 / 7501             │
                       │        ▼                     ▼                          │
                       │   data Channel    cwd / title / commandRun /           │
                       │                   programStatus Channels               │
                       └──────────┬───────────────────┬─────────────────────────┘
                        attach()  │      subscribe*()  │      exit / foregroundPid
                                  ▼                    ▼
                          late-join clients     metadata consumers
```

## What it taps

| Tap            | Source                          | API                       |
| -------------- | ------------------------------- | ------------------------- |
| screen output  | `node-pty` `onData`             | `attach` (bounded snapshot+deltas) · `getHistory` (older chunks) · `getScreenText` / `getScreenCells` (one-shot reads of the same slice — as text, or as attributed cells, the latter bounded to a viewport or a capped tail) |
| meaningful output (activity edge) | `onData`, **resize-repaint excluded** | host-global `activity` stream (`{ id }` edges) |
| program notification | the bell (`onBell`) and OSC 9 / 99 / 777, decoded and cleaned by `@kolu/terminal-protocol` `programNotification`, capped per PTY by its limiter; RIS drops OSC 99 chunks still arriving. Nothing is written back, not even to an OSC 99 query; the words are logged at `debug` only. | host-global `programNotification` stream (`{ id, notification }`, live only — contract 9.2) |
| cwd            | OSC 7 `file://` reports         | `subscribeCwd` / `getCwd` |
| title          | OSC 0/2 title changes           | `subscribeTitle` / `getTitle` |
| command-run    | OSC 633 ; E ; `<cmd>` preexec — a SENSOR; never replayed | `subscribeCommandRun` (retained replay + live marks) |
| program status | OSC 7501 reports ([Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)), kept per terminal by `@kolu/terminal-protocol` `programStatus` — a report replaces its record, OSC 133 `A` drops `working`/`blocked`/`error`, RIS empties the set. A support check (`OSC 7501 ; ?`) is answered at once with fixed bytes, like XTVERSION. A record carries the program's `msg` only as the parser cleaned and cut it, and its `progress`; `title` never leaves the parser, and nothing is written back. | `subscribeProgramStatus` · `programStatus` stream (current set first, the whole set per change; a reader that lags gets the newest set, never an overflow) |
| exit           | child exit code                 | `exit` (fails `PtyNotFound`) |
| foreground pid | `tcgetpgrp(3)` at the tty       | `getForegroundPid`        |
| foreground process | node-pty `argv[0]` basename; a dynamic-loader `argv[0]` (`ld-linux…` / `ld-musl-…` / `ld.so`) is resolved to the program it loads, read from `/proc/<fgpid>/cmdline` | `getProcess` · `foreground` stream |

## Five load-bearing properties

**The snapshot is serialized at the consumer's grid — and `attach()` is a
write.** A serialized screen is bytes laid out *for a specific cols×rows* —
cursor moves and wraps only mean anything at the width they were written for. So
`attach()` takes `resizeTo`, the grid the consumer will render into, **resizes
the PTY to it**, and serializes as **one act**. The name is deliberate: this is
the same `resize()` every other caller uses, so a genuine change `SIGWINCH`es the
child, reflows the shared mirror, invalidates the snapshot memo, and (on a width
change) bumps the reflow epoch that stales every *other* attached client's
backfill cursor. Attaching mutates state the whole PTY can see; the policy is
last-attach-wins. Because a re-attach is now a resize, two differently-sized
viewers move the PTY on any stream *re-subscribe*, not only when a human resizes.

What the fusion buys is that the size travels *with* the request instead of
racing it through a separate `resize()` — so "a snapshot for a size the consumer
isn't" can no longer be produced by two calls landing out of order. It used to be
a discipline each caller had to remember (resize first, then attach), and a
caller that got it wrong had no way back: a same-dimensions `resize()` is
correctly a no-op, so no `SIGWINCH` reaches the process and nothing ever
repaints. The bad state is still *expressible* by omitting `resizeTo` — which
only a caller with no grid of its own (a CLI dumping the screen) may do, and
which reads the PTY at its current size.

**Race-free attach.** `attach()` subscribes and serializes in ONE *synchronous*
step (`subscribeWith` — the two halves are not separately spellable). Because the
PTY publishes data only from the headless write *callback* (a later task, after
the byte is parsed into the mirror), nothing can interleave between them — every
byte lands in exactly one of `snapshot` / `deltas`, with no gap and no overlap.
This is what lets a late-joining client reconstruct the screen and then stream
live output without losing or double-painting a single chunk.

The attach snapshot is **bounded** — the recent screenful (`SNAPSHOT_SCROLLBACK`),
not the whole `DEFAULT_MIRROR_SCROLLBACK`-deep mirror — so a cold or cross-host
attach paints instantly instead of replaying 10k lines. It carries a `topLine`
seed (the absolute mirror-line index of its top row); older history streams in on
demand through **`getHistory(before, max)`**, which serves the chunk of rows just
*above* an absolute cursor. Absolute addressing is what makes the seam where
backfilled history meets existing content race-free: new output always appends at
the mirror bottom, never shifting a line the client already holds, so a served
chunk can neither duplicate nor skip a row regardless of in-flight output. The
eviction origin the cursor rides on is tracked off the mirror's `onTrim`.

**Hyperlinks ride every snapshot; a history chunk only on request.** The mirror
is serialized by `@xterm/addon-serialize` built from a patched source that
writes OSC 8 hyperlinks: the npins `xterm-addon-serialize` pin (a commit of a
fork of xterm.js) built by `nix/packages/xterm-addon-serialize.nix` and grafted
in as a workspace member, until upstream takes the patch. The mirror's
serializer is typed so that every call states its link limit (`MirrorSerializer`):
the attach snapshot and the full state always use `SNAPSHOT_HYPERLINK_LIMIT`
(4,096 characters of link sequences per buffer row, past which the rest of that
row is plain text), because the terminal that shows them parses them in place.
A `getHistory` chunk carries links only when the caller sends `hyperlinks: true`
(limit 0 otherwise). A reader that parses a chunk and moves its rows into
another terminal must translate their link numbers, as
`@kolu/xterm-kit/backfill` does; a reader of the bytes (a pager, an MCP caller)
may ask as it is. The key rides the contract with no bump; see the note in
`ptyHostSurface.ts`.

**Cheap under a reconnect storm.** A client that drops and reconnects
re-`attach()`es every terminal at once, interrupting the in-flight attaches and
re-issuing them. Two defenses keep that burst from serializing the mirror N times
over: an attach on an ALREADY-interrupted fiber never runs at all — no
`serialize()`, and no `resizeTo` write to the shared PTY, for a subscriber that
has gone (under the retired `AbortSignal` face this needed an explicit
already-aborted fast path; under interruption it is structural) — and the
serialized snapshot is **memoized per publish-epoch**, so a burst of attaches to
one PTY between two output bytes shares a single `serialize()`, the memo cleared
the instant new data parses into the mirror.

The publish-epoch is the *only* grain that coalesces the storm: its attaches
arrive across many event-loop turns (one per re-issued wire message), so a
shorter release (a microtask/turn/timer) would fire mid-storm and undo the
sharing — whereas an idle terminal emits no data, so its epoch spans the whole
burst. The cost of that grain is that the memo pins one serialized snapshot per
terminal until its next mutation (an idle terminal's lingers; `getScreenState`
populates the same slot). It's bounded — strictly smaller than the live mirror
it shadows, freed on the next data/resize or on teardown — so it adds a fraction
to the mirror's existing per-terminal footprint, not a new unbounded retention.

**Drop-slow-subscriber, and skip-ahead.** Each subscriber buffers
independently. The `data` feed's bound is **bytes**: once more is queued for a
viewer than a fresh bounded snapshot would cost, a snapshot *is* the cheaper way
to make that viewer current — and a better one, because it is the screen the
viewer wants rather than the history of how the screen got there. The bound is
derived from the last bounded snapshot kaval serialized for that PTY, with a
baked floor, so it tracks the terminal instead of a constant. Every other tap
(cwd, title, command-run, program status, foreground, inventory, activity,
program notification) keeps the plain
`maxQueue` item bound (default 10,000) — their items are a path, a title, a
command line.

A **real resize** opens a **window**, and the window asks the same question the
budget does. While it is open, parsed output is **withheld** rather than
published — the mirror still parses it — because a resize is the one moment
kaval knows the bytes about to arrive are a redraw of a screen it already holds
(an agent reprints its entire transcript on `SIGWINCH`). At close it decides:
what **fits** the budget is simply delivered, so a plain shell's hundred-byte
repaint costs its viewers nothing — no reset, no lost scrollback, no lost
selection or scroll position — and anything **larger** is discarded in favour of
dropping the subscribers, who each get one snapshot of the settled screen.

The window is a **flat 600 ms from the latest resize**. It does not close early
on silence: an agent writes a few KB within ~4 ms of a `SIGWINCH`, goes quiet
for 318–375 ms, and only *then* emits its reprint, so quiet is the pause before
the repaint, not the end of it. It does not stay open late either — an earlier
spelling extended it while output kept arriving, but a gap between writes cannot
tell a reprint still landing from a working agent's spinner, which would have
frozen a resized tile's output for seconds. A reprint that starts after the span
is published as it arrives, and the per-subscriber byte budget is what spares a
viewer the rest of it.

A second resize inside a window discards what was kept and restarts the clock.
An attach whose own `resizeTo` opens a **fresh** window is not delayed at all;
one arriving into a window already open waits for it, because the bytes that
window is holding are already in the mirror and would otherwise be delivered
twice. That last invariant does not rest on the timing: the subscriber's own
`read()` — the one instant where registering and serializing are the same step —
discards anything the window still holds and marks it for re-sync, so "no byte
delivered twice" is true by construction.

That window is also the single answer to "is this output the resize's repaint?":
the meaningful-output edge reads the same window, so the activity signal and the
publish path cannot disagree.

A drop — from either rule — arrives at a consumer the same way: in process the
`deltas` stream **fails** with `SubscriberOverflow` on its error channel — a drop
is told apart from a graceful end by the channel it arrives on, not by a flag —
and the served wire carries that as the typed `overflow` control frame, distinct
from a PTY exit, so the client re-attaches for a fresh snapshot instead of
mistaking the drop for a dead terminal and freezing its scrollback. No new frame
kind and no contract bump: the error carries a `reason` (`items` / `bytes` /
`invalidated`) for the log, and the wire sees what it has seen since contract 5.0.

**A resize is a point in the byte stream.** `resize()` publishes a typed
`resized` frame carrying the new grid to every data subscriber, through the same
ordered channel the bytes travel: everything parsed before the size change, then
the frame, then everything parsed after. A consumer resizes its own terminal AT
the frame instead of when its own box moves, so its screen takes exactly the
events this mirror took, in the same order. Without it the two resize at two
different points in one stream of bytes, everything written in the gap is laid
out for one grid and parsed at the other, and a full-screen program's relative
repaint ("up N, erase below, redraw") erases the wrong rows on the consumer's
side only. It is a CONTROL frame like `overflow`: it carries no bytes, the
resize window never withholds it (a viewer must learn the new size even while
the repaint is held), and it costs nothing against the per-subscriber byte
budget. A same-size `resize()` stays a no-op and emits nothing. It is typed
rather than an escape sequence inside a `delta`, because PTY output is untrusted
and an in-band marker would be forgeable by the program on the other end.

## The node-pty fork

`node-pty` comes from juspay's fork (`github:juspay/node-pty#feat/foreground-pid-dist`),
which adds the `foregroundPid` accessor this package reads. pnpm installs it as a
git-hosted tarball, and from pnpm 10.34.2 a package NAME no longer approves the
build script of such an artifact: the root `package.json`'s
`pnpm.onlyBuiltDependencies` names it by its lockfile path, commit included. Move
that entry in the same change that moves the fork's commit, or a fresh install
skips the native build and `pty.node` is missing.

## Usage

```ts
import { Effect, Stream } from "effect";
import { createPtyHost } from "kaval";

const host = createPtyHost({ log });

const { id, pid } = host.spawn({
  shell: "/bin/bash",
  args: ["--rcfile", wrapperRcPath],
  env, // fully prepared by the caller
  cwd: "/home/me/project",
  scrollback: 10_000,
  onDispose: () => cleanupRcFiles(),
});

// Late-join client: snapshot first, then live deltas. `resizeTo` RESIZES the
// shared PTY (SIGWINCH + mirror reflow) and the snapshot comes back laid out
// for it — omit it if you have no grid of your own. `attach` is a SCOPED
// effect: the delta subscription is released when the scope closes, so there is
// no `AbortSignal` to thread and none to forget.
Effect.scoped(
  Effect.gen(function* () {
    const { snapshot, deltas } = yield* host.attach(id, {
      resizeTo: { cols: 120, rows: 40 },
    });
    if (snapshot) send(snapshot);
    yield* Stream.runForEach(deltas, (chunk) => Effect.sync(() => send(chunk)));
  }),
);

// Metadata taps are Streams.
Stream.runForEach(host.subscribeCwd(id), (cwd) => Effect.sync(() => onCwd(cwd)));

host.write(id, "ls\n");
host.resize(id, 120, 40);
host.kill(id); // host.exit(id) still succeeds with the real code
```

## Scope

This package began as a pure primitive extracted from kolu's in-process PTY
code (`#951` R-4, slice R4a), consumed **in-process** by `kolu-server`. It now
also ships the standalone `kaval` daemon: the same `PtyHost` served over a unix
socket via `@kolu/surface-daemon`'s `gate → serve → teardown` skeleton, reached
by the `kaval-tui` CLI. That skeleton also keeps kaval's gate record while it
serves: a removed `kaval.pid` is linked back. The primitive itself stays pure — it knows nothing about
the socket, the gate, or the wire; those compose on top. The daemon adds the
frozen `control.core.hello` identity channel beside the historic flat pty-host
surface; `system.version` remains byte-for-byte available to existing clients.
Kaval cannot drain without destroying live PTYs, so its frozen `drain(): void`
verb refuses by throwing. The frozen fragment declares no error schema, so that
refusal crosses as a defect rather than as something a supervisor could narrow on
and "handle"; its not-drainable supervisor policy makes normal invocation
structurally impossible anyway.

The pty-host wire is now contract **7.0** — the Effect-4 protocol epoch. No
payload shape moved (every member encodes byte-for-byte as it did under zod,
pinned by literal-JSON fixtures in `ptyHostSurface.test.ts`); the FRAMING did,
from oRPC's base64+newline peer protocol to Effect RPC ndjson. That is a declared
flag day: a 6.x peer cannot be asked its version at all, because version
negotiation happens *inside* the protocol that was replaced, so cross-epoch peers
are observed as an *unspeakable protocol* at the transport rather than as a
version skew. A kaval survivor from the previous epoch is therefore **recycled**
— the same disposition an in-epoch contract skew already gets, because kaval is
not drainable — once the supervisor has corroborated it owns the gate and
verified the pid it names. The constant still bumps because it remains the
**in-epoch** skew mechanism — see its note in `ptyHostSurface.ts`. It has since
moved to **8.0** (major): `commandRun` lost the REQUIRED `replayed` field, which a
7.x consumer cannot decode, and a minor (7.2) would have read as compatible in
the old-consumer direction. `terminal.getScreenCells` came in at 7.1. It is now
**9.0** (major) for the `resized` frame above and for the attach `snapshot`'s
`grid`, which became REQUIRED: a new emitted variant an 8.x consumer cannot
discriminate, plus a field an 8.x daemon omits and a 9.0 consumer's decode
rejects, so only a major refuses both directions. The price is the one this
package otherwise refuses — every surviving kaval is recycled on deploy, so a
host's terminals park and restore — and it is paid because the alternative is a
pane silently painting a screen the program never drew. No optional field can
buy it back: absence would mean "resize whenever you like", which is the defect.
**9.1** (minor) added the `programStatus` stream: a new member a 9.0 survivor
lacks, so it reports the lower minor and is recycled before anything subscribes.
**9.2** (minor) added the host-global `programNotification` stream (a program's
bell or OSC 9 / 99 / 777 message, cleaned and capped per PTY, live only), by the
same rule: a 9.1 survivor is recycled before anything subscribes to it.
**9.3** (minor) gave each `programStatus` record two required fields, `msg` and
`progress`. A 9.2 consumer decodes the new frames and ignores the keys; a 9.2
survivor's frames would fail a 9.3 consumer's decode, so it reports the lower
minor and is recycled. The contract corpus drives both directions.

`terminal.getScreenCells` is the one place a reader might expect kaval to have
grown a feature it deliberately did not. It returns the screen as **attributed
cells** — characters plus "palette 4", "rgb 0x78c8ff", "default" — and nothing
more. Turning `palette 4` into a colour needs a theme, and a picture needs a
font and a rasteriser; kaval owns the PTYs and the screen mirror and should own
none of those, so the render happens in padi (`screen.image`, behind `kolu
screenshot` and the `screen_image` MCP tool) where the per-terminal theme
already lives.
This host stays free of a wasm rasteriser and several megabytes of font. Its
extent is deliberately NARROWER than `getScreenText`'s — a viewport or a tail
of at most `SCREEN_CELLS_MAX_ROWS` rows, never the whole scrollback, because a
cell costs ~30x its character and 50,000 attributed rows is a frame past the
wire's own limit. The
bump is a MINOR one because a new procedure is a new emitted member: a 7.0
survivor does not serve it at all, so the skew becomes a managed recycle rather
than an unspeakable-member error at the wire.

### Compose the daemon wire

`serveKavalDaemonSurface` is the supported composition boundary for embedding the
complete daemon wire. It takes an already-created pty-host runtime plus the
daemon home, and returns `{ group, handlers }` with the shared `{ done, close }`
lifetime. Composition is a disjoint union of two flat tag maps — the pty-host
surface at its historic `surface/…` tags, the frozen control fragment as a
`control` sibling at `surface/control/core/…` — asserted for collisions, never
spliced. Clients type the pty half from `ptyHostSurface` and the control half
from `kavalControlSurface`; a client that needs both dials one link over
`kavalDaemonGroup`. The pty-host captures one boot record; both the historic
version route and the frozen identity channel project from it.

```ts
import {
  createInProcessPtyHost,
  kavalDaemonGroup,
  serveKavalDaemonSurface,
} from "kaval";

const ptyHost = createInProcessPtyHost({ log, rcDir, lifetime });
const daemon = serveKavalDaemonSurface({
  ptyHost,
  stateRoot: daemonHome.dir,
});

serveOverUnixSocket({
  socketPath,
  group: daemon.group,
  handlers: daemon.handlers,
});
// Observe daemon.done; await daemon.close() during teardown.
```

### Talk to a pty-host

`ptyHostClientOver(dispatch)` builds the one typed face — over a wire link's
dispatch (`unixSocketLink`, `stdioLink`) or the in-process `directDispatch`.
`createInProcessPtyHost(...).client` is that same face over the no-wire leg.

```ts
import { unixSocketLink } from "@kolu/surface/links/unix-socket";
import { ptyHostClientOver, ptyHostSurface } from "kaval";

const link = await unixSocketLink({ group: ptyHostSurface.group, socketPath });
const client = ptyHostClientOver(link.dispatch);

client.surface.terminal.list({}); // Effect<{ entries }> — lazy
client.surface.terminalAttach.get({ id }); // Stream<PtyHostDataMsg> — lazy
await link.dispose(); // releases the link's protocol fibers
```

Both leaf shapes are lazy: a procedure returns an `Effect` carrying its declared
error union, a streaming member returns a `Stream`. Neither dispatches until it
runs, and cancellation is fiber interruption — there is no `AbortSignal` to
thread. A pull-shaped consumer runs a stream with `Stream.toAsyncIterable` and
unsubscribes with `iterator.return()`.

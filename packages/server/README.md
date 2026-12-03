# kolu-server

The **web shell**. It serves the PWA, holds the browser's one websocket, binds
one [`@kolu/padi`](../padi) per host — local and remote — and hosts the
**conductor**: the single ACP conversation that drives terminals on every one
of those hosts.

Everything about a terminal is padi's. kolu-server owns only what is true of the
*fleet*: which hosts there are, how each is reached, and the one agent
conversation whose subject is all of them.

## The host map

A host is a `@kolu/surface-remote` session dialled over ssh, re-serving that
host's `padiSurface` as an entry of one keyed map. The browser reads the map;
so does the conductor. Membership is persisted here — a small list of ssh
targets in kolu-server's own config store, distinct from the per-terminal state
each daemon keeps — so the fleet you added survives a restart of this process.

## The conductor — kolu-server's one child that is not a daemon

`src/conductor/` spawns the ACP adapter, holds its session, keeps its
transcript, records every piece of work it opens, and serves the whole of it
as `koluSurface` members: the `conductor` cell, the `works` collection (keyed
by work id) beside the `memberReadings` collection (keyed by terminal ref — how
each member terminal stands), so what goes on the wire is the one work or the
one reading that moved, the `workPrs` collection (keyed by work id — the
forge's last answer for the work's own branch, runtime only), the
`workCodeViews` collection (keyed by work id — where each work's Code view
was left), the `conductorMemory` cell (what the
human approved, and the proposals waiting on them), the `conductorTranscript`
stream
and the `conductor` procedure namespace. The conversation is
[`@kolu/acp-harness`](../acp-harness)'s and the protocol under it
[`@kolu/acp-client`](../acp-client)'s; nothing here spells `session/prompt`.

**It is hosted here rather than in padi because its subject is the whole
fleet.** padi knows one host, and a conversation held by one padi can only ever
reach that host's terminals — so a fleet of five machines meant five
conversations, each blind to the other four, each needing to be asked
separately. There is one now, and it runs where kolu-server runs. The price is
stated plainly in the docs and worth repeating: a remote host has **no**
conductor while this process is down. The supervisor lives where you look.

**Its hands are kolu's own MCP face, lifted over the host map.** The tool list
is [`@kolu/kolu-mcp`](../kolu-mcp)'s — the same list `kolu mcp` serves an agent
inside a terminal, declared once and projected twice. The fleet projection names
a terminal `<host>/<id>`, adds the host to the repo-scoped tools, and answers a
live `hosts` resource; `serveKoluFleetMcp` takes a `FleetHosts` port this
package implements over the map above. A call naming a host that is not
connected is refused by name, never answered with an empty list.

**The adapter reaches it over a dedicated loopback listener.** `127.0.0.1`, an
ephemeral port, no TLS, serving exactly one MCP endpoint over
`StreamableHTTPServerTransport` — stateful, because the resource `updated`
notifications ride the standalone GET SSE stream. It is deliberately *not* a
route on the app listener: that one is TLS-able, bound wherever the user asked,
and origin-gated for browsers, and entangling the two would make the browser's
origin gate the thing standing between two local processes.

**One transport and one face per session**, which is what being stateful costs.
A stateful transport answers exactly one `initialize` and refuses every later
one, so a door holding a single transport would serve the first MCP client it
ever saw and nobody else — an adapter that crashes and respawns would get a
conversation with no hands for the life of the server. The door routes on
`Mcp-Session-Id`, mints a transport and a face for each `initialize`, and drops
both when the session closes. Each face gets its own watch registry, which is
what two clients should have: two fleets.

**The gate is a bearer token**, minted per process and compared with
`timingSafeEqual`; the adapter is handed it in its session's MCP server entry.
Loopback alone is not a gate — every other process on the box can reach it. And
the endpoint is **proved before it is named**: the conductor sends the same
`initialize` the adapter's client will send and demands a session back, then
terminates that session behind itself. An endpoint that is not listening, that
rejects the token, or that is listening and will not serve this caller refuses
the conversation with a sentence naming the URL, rather than handing the agent
a server it will mark failed for the life of the session.

**Hosts come and go without a seam.** ACP fixes the MCP server list at
`session/new`, so the conversation is opened against one URL and keeps it
forever. A host arriving is a `hosts` update, and the conductor's own watch
re-scopes onto it (`src/conductor/watcher.ts`): the terminals on it that the
Conductor is watching get a leg. A host leaving drops that leg and says
nothing more about its terminals — disconnected is not gone. Nothing reopens
the session.

### Lifetime

`src/conductor/live.ts` holds the one live host for this process:
`setFleetMcpEndpoint` is called once by the boot that owns the listener,
`liveServerConductor()` builds the conversation lazily on its first reader —
a kolu nobody has opened the conductor in runs no agent — and
`disposeServerConductor()` runs **first** in the teardown. That ordering is
load-bearing: the adapter is spawned detached, so nothing else in the teardown
reaches it, and without the explicit stop every restart would leave an adapter
and its `claude` behind and spawn a second set beside them.

### The watch — kolu-server starts turns of its own

`src/conductor/watcher.ts` is why the conversation never has to sit in a wait,
and it is WIRING only. For each host holding a MEMBER of a work in progress,
it subscribes that host's padi `urgency` fold, its `terminals` keys and each
member terminal's own record — and hands the frames to `kolu-conductor`'s
`readings.ts`, which says what they mean. The readings go to the conversation
(`observe`), which decides what is news, holds it while a turn runs, and sends
everything waiting as ONE wake when the turn ends. Beside those, each branch
work in progress gets two legs keyed by the work's own key, never a member:
padi's `pullRequest` — asked by number once the work holds one, about its
branch until then (the card's live PR, and the timeline's PR facts) — and
`branchCheckout` (where git says the branch is checked out, the one writer of
the work's folder).

Following the hosts themselves is not written here either: `kolu-mcp`'s
`overConnectedHosts` is the one implementation of "a leg per connected host,
re-opened as the map moves", shared with the fleet face's own folds. A leg
whose stream ends on its own is re-opened after a few seconds, alone — its
siblings never notice.

**The watch itself cannot end while kolu-server runs.** Its only exit is
`dispose()`. Any other ending — a failure, a defect, or an interrupt a stream
hands up (a held-open read over a link kolu cycled, before `@kolu/surface`
failed those) — is logged at `error` with its cause, and the whole watch
re-opens after the same few seconds, re-reading the scope and every leg. The
re-open leads with snapshots and a member rings on how it stands, so an agent
that stopped while the watch was down still wakes the Conductor.

**What a reading carries** is how the terminal stands — working, asking,
stopped, a shell, asleep, gone — plus the agent in it and whether padi's
foreground is the terminal's own shell. A member's git and PR facts say where
THAT TERMINAL stands and nothing about its work. It no longer walks ANCESTORS: a piece of work
used to be guessed from which watched terminals shared a top-level parent, and
membership is stated now — the Conductor names the work and the role in the
same call that creates or adopts the terminal — so there is nothing above a
member worth a subscription. The watch reports; it never concludes. Whether a
stop is a `ready` (an agent that has come up and has not been spoken to),
whether a shell is an `ended` (a terminal kolu opened with a command, whose
command ran and gave the prompt back with no agent ever in it), and whether
anything rings at all is `kolu-conductor`'s. A slept or boot-parked terminal
reads as `asleep` rather than as a shell: its agent was released with it,
which is news exactly once, and the terminal stays a member because waking it
brings it back.

It is started **after** `implementKoluSurface` — reading the membership reads
the remembered record, which publishes, and a publish before the cell writers
exist is the boot-order crash `live.ts` states — and disposed **before** the
conversation, so nothing can start a turn into a host that is shutting down. A
host that is not answering is parked, never mourned: disconnected is not gone.
A reading may WAKE the conversation; reading the membership never starts the
agent.

**A wake that cannot be delivered** — the agent refused it, or would not come
up — writes one `notice` row naming the terminals still waiting and why, puts
the news back, and is retried on the next edge that could carry it: the
conversation going idle, the agent coming up, or the next reading from this
watcher. One notice per failure episode, and no timer anywhere.

### The record

THREE places, each where its volatility says it belongs.

- The session id, the directory, the model a person chose and the fleet it
  touched are the `conductor` key of kolu-server's state store
  (`src/state.ts`, its shape in `src/stateShape.ts`), under its own migration
  rung (`src/stateLadder.ts`).
- Every piece of work — what the Conductor stated, what the human decided,
  what kolu observed, and each member's per-terminal wake bookkeeping — is the
  `works` key of the same store, on the same ladder, and where each work's
  Code view was left is the `workCodeViews` key beside it. A work outlives the
  conversation that opened it: "new session" clears the chat and nothing else.
  A decision the Conductor made for the human carries whether they have read
  it back, so every browser reads the one mark off the work.
- The transcript's rows are their own file,
  `<state dir>/conductor/transcript.json`, written atomically at 0600 with the
  ladder's version stamped in it (`src/conductor/transcriptFile.ts`). They were
  most of `config.json`'s bytes and `conf` rewrites the whole file on every
  `set`. The file rides THE SAME ladder: a change to the row shape is a rung in
  `stateLadder.ts` that rewrites it, and a file stamped with anything else is
  refused by name. It is not in the state-backup ring, which snapshots
  `config.json` alone.

Attachments are files under `<state dir>/conductor/attachments/<id>`, and the
bytes never ride a prompt frame. The files a work keeps when it ends — every
file under its `.waterfall/`, folders included, up to 50 MiB a work — are
copied under `<state dir>/works/<id>/`, read off whichever host the work ran
on through that daemon's own file read (`src/conductor/workFiles.ts`), served
back to the browser at `/api/works/<id>/files/<path>` (`src/workFilesRoute.ts`),
and deleted with the work when it falls off the 20-work history.

The state-backup ring snapshots `config.json`, so `preferences`, `hosts`,
`works` and `workCodeViews` ride it and every one of them has a restore path
(`src/stateBackups.ts`); `works` and `workCodeViews` go together through the
live host's `restoreWorks`, which is the one writer of those keys while this
process runs — it drops the open asks nobody can answer and the views whose
work is not in the snapshot, republishes, writes the keys now and re-scopes the
watch, so a restore is a thing a person can see rather than one the next
throttled save undoes. `conductor` is the one deliberate exclusion: the
conversation's other half lives in the agent's own session store, which kolu
does not back up. The kept files under `<state dir>/works/<id>/` are not in the
ring either — they are copies on disk, and a restored finished work whose
kept files were swept since reads them as gone.

A restart resumes the session by its id and re-applies the model. What is not
restored is anything that was a fact about a subprocess that no longer exists —
a turn in flight, a half-finished sign-in — because a restored one would be a
lie with a timestamp on it.

## What kolu-server knows nothing about

- **padi's internals.** The arrow points one way: this package consumes
  `padiSurface` through its client, exactly as every other consumer does. The
  few facts padi needs about the server are injected at padi's boot, never
  imported.
- **Terminal bytes.** An attach stream is proxied, not parsed. The headless
  mirror is kaval's.
- **The tool table.** It is declared in `@kolu/kolu-mcp` and served from here;
  widening it is a change in that package, reviewed there, so the two faces of
  it cannot drift apart.

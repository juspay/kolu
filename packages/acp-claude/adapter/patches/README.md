# The patches this adapter carries

Four patches apply to the pinned `@agentclientprotocol/claude-agent-acp`
0.81.2 — to its **compiled** `dist/acp-agent.js`, because npm is the only
channel the adapter ships through (`../shim/` is the npm shim,
`../default.nix` the facts kolu's `nix/packages/acp-adapter.nix` builds the
derivation from). They are applied with `patch -p1 -F0`, sorted by name, so
every padi kolu builds or copies to a host runs the same agent.

`-F0` is the load-bearing part. What `patch` reads here is a BUNDLE, not the
TypeScript it was built from, so a pin bump must **fail the build** rather than
land a hunk two lines from where its context said it belongs and silently
change what the behaviour means. A red build at the next bump is the point.

## Provenance

The first two patches and the shim beside them are **vendored from
[olai](https://github.com/juspay/olai)** (`packages/plugins/claude/acp/`) at
this same 0.81.2 pin, where they were written, reviewed and measured against
real adapter runs. The shim's package name differs (`kolu-acp-claude`), and so
does one forced line — kolu's shim carries zod's 4.6.7 over the adapter's own
4.6.5 pin (see the `//overrides` note in `../shim/package.json`) — which is why
`npmDepsHash` is kolu's own value for a dependency set that is no longer
olai's. The added lines still say `olai patch (…)` in their comments:
that is whose patch it is, and rewriting the attribution would make the two
copies diverge for nothing. The other two,
`turn-settles-on-its-folded-prompt` and `terminal-auth-carries-its-cli`, are
kolu's own: they were written here, against defects measured here, and their
comments say `kolu patch (…)`. olai pins the same adapter, so it very likely
has the first of them; offering the patches to olai and upstream is a separate
decision, not made in this directory.

**The first two travel together, and the second one is olai's reader's.** The rule
this directory keeps is that a patch is a cost paid at every pin bump, so it
must have a reader — and `session-list-info` does, though not in kolu: it is
what `@kolu/acp-claude`'s `listedIn` reads, and olai's conversation picker is
what draws it. The package is shared, the reader is another product's, and a
patch whose reader lives one repository over still has to ship beside the leg
that reads it. (kolu's own conductor never lists a stored conversation, so
nothing in this repository draws those two stamps.)

## `background-tasks-visible.patch` — a background task lives past its launch

A background task the agent arms — a `Monitor`, a `Bash(run_in_background)`,
an async `Agent` — reports its launch and then lives on. Unpatched, its tool
call reaches **`completed` at launch**: the acknowledgement is read as the
call's result. An armed watch is then indistinguishable from a finished one,
nothing ticks, and its DEATH never appears on the wire at all
([claude-agent-acp#865](https://github.com/agentclientprotocol/claude-agent-acp/issues/865)).

**This is the patch kolu's conductor depends on most directly.** The
conductor watches a host's terminals by arming `kolu watch` as a background
task; without this, the call that armed the watch would settle the instant the
watch started, and the row the user reads would say "done" about a watch that
is still running — or has died, which is exactly the fact a supervisor must
not miss.

What it does, in the shape of upstream's closed
[PR #941](https://github.com/agentclientprotocol/claude-agent-acp/pull/941):
a launch acknowledgement no longer settles the call; the call stays
`in_progress` until the harness reports a real terminal state, with the
launch's own output still riding the card. `completed` → `completed`;
`failed` / `killed` / `stopped` → ACP's `failed`, with the harness's own word
kept in `_meta.claudeCode.taskStatus`. Beyond #941 it covers each
background-launching tool through a TABLE (`BACKGROUND_LAUNCHES`) rather than a
branch — a tool the table does not name keeps the lifecycle it always had and
completes at launch, which is the unpatched behaviour and the safe direction to
fail in — stamps `_meta.claudeCode.backgroundTask` (`{ taskId, taskType,
description }` when armed, `{ status, summary }` when it settles, where a
background shell's *…failed with exit code 3* sentence lives), files an async
agent's injected report onto the spawning call instead of forwarding it as
human speech, and reopens the spawning call when a subagent is sent more work
and the harness starts the same task again.

Upstream has been asked and has not answered:
[#1038](https://github.com/agentclientprotocol/claude-agent-acp/issues/1038)
describes the extension and links the patch. #1017's native async-task channel
does not replace it — that lifecycle is published only to a client that
advertises the AIR capability, which kolu's leg does not.

## `session-list-info.patch` — what a stored conversation holds, and which one a `/clear` moved you to

Two questions about an agent's stored conversations that `session/list` cannot
answer on its own: **how big is this conversation** (two sessions can share a
title and an hour; three versus three hundred messages is usually what the
person reading the picker means), and **which conversation did `/clear` move me
into** (the CLI starts a fresh session for the same directory and leaves no
pointer connecting the two, so a picker shows the pair as twins).

The patch answers both by stamping each listed session's `_meta.claudeCode` as
`session/list` replies: `messageCount`, read from the transcript, and
`supersededBy: <sessionId>` on the OLDER of a `/clear` pair. The asking that
follows is written up in
[claude-agent-acp#1052](https://github.com/agentclientprotocol/claude-agent-acp/issues/1052),
which also asks whether the CLI could make the link a fact rather than an
inference.

The pairing and scanning rules are vendored OUT of the patch and into
[`../session-list-info/`](../session-list-info/README.md): the patch is
GENERATED from that source (`bash packages/acp-claude/adapter/session-list-info/regenerate.sh`,
with the hunks computed by `diff -u` against the pristine npm extract — one
generation of hand-numbered hunks failed at `-F0` on the pristine corpus and
taught where the arithmetic belongs). The reader of both stamps is
`@kolu/acp-claude`'s `listedIn`, and the panel that draws them is olai's.

## `terminal-auth-carries-its-cli.patch` — the sign-in the adapter advertises can run where it lands

`initialize` offers its two paste-a-code logins as `_meta["terminal-auth"]` =
`{ command: process.execPath, args, label }` — bare `node`, and no `env`. A
client runs that command as a child of **its own** process, not of the adapter,
so the wrapper that started the adapter never runs for the sign-in and every
variable it set is missing. kolu's `driving` pairs this adapter with a `claude`
outside the SDK's bundled optional deps, so `--cli` found no native binary and
the conductor's signed-out panel died on both buttons with "Reinstall
@anthropic-ai/claude-agent-sdk ... or set CLAUDE_CODE_EXECUTABLE" ([#2475](https://github.com/juspay/kolu/issues/2475)).
Ordinary chat was fine: the adapter *process* has the variable, the child does
not.

The patch spreads `env: { CLAUDE_CODE_EXECUTABLE }` into each `terminal-auth`
corner when — and only when — the adapter process has one. The reader already
exists: `@kolu/acp-client`'s `terminalAuthIn` merges `_meta["terminal-auth"].env`
over the method's own `env`, and `childEnvOf` puts the result over the spawn's
environment, so the fix needed no client change and reaches any ACP client that
runs the corner rather than only kolu.

Measured by `packages/server/src/conductor/signedOutSpawn.test.ts`: the packaged
adapter, started with a recording stand-in as `CLAUDE_CODE_EXECUTABLE`, offers
both methods and each press reaches the stand-in as `auth login --claudeai` /
`auth login --console`. No fixture can see this class of defect — a fixture
writes the command line it advertises, so it writes an environment that works
for itself.

## Steering, and the hang this pin still has

The leg's steering bits — `STEER_METHOD` (`_session/steering`),
`STEER_WHEN_IDLE` (`_meta.steering.idleBehavior: "promptRequired"`),
`STEER_TIMEOUT`, `steerTaken`, `STEERING_ADVERTISED` and `QUEUES_WHEN_BUSY` —
are **vendored from olai** (whose `packages/plugins/claude/src/leg.ts` this
file began as) at this same
0.81.2 pin, where they were written and measured. They are not a patch: the
adapter ships the extension, and what is vendored is the READING of it.

**The known limit, and why kolu carries a latch for it.** olai measured, on the
wire and with no client of its own in the loop, that this adapter leaves a
turn's `session/prompt` unanswered **forever** once a `_session/steering` is
injected into any turn of a session that has ever held a QUEUED prompt: the
steered words run and stream, and only a cancel ends the turn. Fresh sessions
steer cleanly, one sequential turn steers cleanly, two steer cleanly — one
queued turn earlier in the session poisons every steer after it. (It is not the
whole defect: a session whose turn armed a background task hangs the same way
with nothing ever queued. olai left that one open and so does kolu, because
widening the guard is a change to what the composer OFFERS rather than a fact
about the adapter.)

So `@kolu/acp-harness` carries olai's `queuedHere` latch: once this conversation
has sent a message while a turn was running, `state.steers` is false for the
rest of that session, and a new session gets it back. It costs a person their
interruption after one message typed into a working turn, and that is the price
of never offering a control that hangs the conversation. It goes when the
adapter is fixed, which is not the same as when the pin moves — re-measure it
at each bump and record the result here, as olai's copy does.

## `turn-settles-on-its-folded-prompt.patch` — a prompt taken into the agent's own turn is answered

When a background task the agent armed finishes, the CLI starts a turn of its
own about it. Nobody prompted that turn. A prompt sent while it runs a tool is
queued, and at the tool's result the CLI takes it INTO the running turn ("The
user sent a new message while you were working") and echoes it, which makes it
the adapter's active turn. That turn's `result` names the prompt in
`user_message_uuids` — the SDK's own list of every send a turn consumed — but
carries `origin: task-notification`, and the adapter files a result as
autonomous by its origin alone. So the prompt's `session/prompt` was never
answered: not when the turn ended, only at the next prompt's echo or when a
cancel's force-cancel grace ran out.

The patch adds one rule where the result is classified: a result that consumed
a live turn's prompt answers that turn, whatever origin it carries. A cycle that
consumed none of ours stays autonomous exactly as before. It is generated by
[`../turn-settles/regenerate.sh`](../turn-settles/regenerate.sh) against the
pristine bundle with the two patches above applied, which is the bundle it
meets at build time (patches apply in name order).

### Measured

At this pin (adapter 0.81.2 over agent-distro's `claude` 2.1.325) by
`packages/server/src/conductor/ownTurn.live.test.ts`: a scratch home, a fake
Messages API on loopback that holds the reply to the agent's own turn, and
every raw CLI message recorded with its time. `cmd=`, `uuid=` and `consumed=`
are the first eight characters of a send's uuid.

Without the patch — the prompt is taken in, the turn that consumed it ends,
and nothing answers it until a cancel's grace runs out, thirty seconds later:

```
  3127ms raw   system session_state_changed running          ← the agent's own turn
  3152ms test  sent WAKE-CANARY as user:4
  3157ms raw   command_lifecycle queued cmd=763d685c
  7169ms raw   user origin=human uuid=763d685c                ← taken into the turn
  7169ms raw   command_lifecycle started cmd=763d685c
 15224ms raw   command_lifecycle completed cmd=763d685c
 15225ms raw   result success origin=task-notification stop=end_turn consumed=[763d685c]
 15226ms raw   system session_state_changed idle               ← and never answered
 23220ms test  sent session/cancel
 53253ms turn  user:4 cancelled                                ← the grace, 30.04 s
```

With it — the same result answers the prompt it consumed:

```
  3305ms raw   system session_state_changed running
  3338ms test  sent WAKE-CANARY as user:4
  3344ms raw   command_lifecycle queued cmd=5f264ce0
  7346ms raw   user origin=human uuid=5f264ce0
 15409ms raw   command_lifecycle completed cmd=5f264ce0
 15410ms raw   result success origin=task-notification stop=end_turn consumed=[5f264ce0]
 15411ms turn  user:4 ended
 15412ms raw   system session_state_changed idle
```

Three more facts the same file measures, which `@kolu/acp-harness` rests on:

1. **`session_state_changed` brackets every turn, the agent's own included.**
   `running` when one starts, `idle` when nothing is left. A background task
   that is only ARMED reads `idle`: between the turn that launched a
   background shell command and the command's notice, the CLI said `idle` and
   nothing else.
2. **A cancel of the agent's own turn mid-run ends it, and `idle` follows.**
   `7045ms sent session/cancel` → `7073ms result error_during_execution
   origin=task-notification` → `7074ms session_state_changed idle`.
3. **A turn the adapter holds open for a background subagent stays `running`
   with no `idle`** for the whole hold, and a cancel ends it `cancelled`, with
   `idle` 14 ms later.

So `@kolu/acp-claude`'s leg asks for `session_state_changed` too
(`OPEN_SESSION_META`), and `@kolu/acp-harness` counts `running` as a turn —
its own or the agent's — for `phase` and `busySince`. Its guard for the next
pin: a prompt the agent says it is `idle` over for a minute is said, and one
kolu itself started is cancelled. (1) and (3) are what make that safe: the
guard needs `idle`, and a held-open turn never reads it.

To see the defect again, point `KOLU_ACP_UNPATCHED_AGENT` at an adapter built
with only the first two patches; the live file's last case runs then.

## Bumping the pin

Move the version in `../shim/package.json`, regenerate the lockfile
(`npm install --package-lock-only --ignore-scripts`), set `npmDepsHash` to
`lib.fakeHash` and build once to get the new one. Then the real work: the build
will fail loudly if the hunk no longer applies, and the answer is never fuzz.
Ask whether each patch is still NEEDED (upstream may have landed it), re-anchor
it against the new `dist/` by `diff -u` against a pristine npm extract, and
look at the layer no dist diff can see — the Claude Agent SDK moves with the
adapter, and the vocabulary `background-tasks-visible` reads is the SDK's
(`SDKTaskStarted/Updated/Notification`, `SDKBackgroundTasksChanged`), not the
adapter's.

TWO things about `session-list-info` are NOT a hunk context, and both must
survive a bump on their own:

1. `message.timestamp` — an UNDOCUMENTED passthrough of the SDK's
   `SessionMessage`. The day it stops arriving, `patch` still applies cleanly
   and every supersession link simply disappears. `facts.js` guards it
   (`timestampLoss`/`sayTimestampLossOnce`), which is why that guard stays.
2. The pairing rules themselves: they live in `facts.js`, not in the diff, and
   `regenerate.sh` re-derives the patch from them.

olai's copy of this README keeps the bump-by-bump record of what each move
found, at `packages/plugins/claude/acp/patches/README.md`; it is the place to
read before doing the next one.

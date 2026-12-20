# The patches this adapter carries

Four patches apply to the pinned `@agentclientprotocol/claude-agent-acp`
0.117.1 — to its **compiled** `dist/`, because npm is the only channel the
adapter ships through (`../shim/` is the npm shim, `../default.nix` the facts
kolu's `nix/packages/acp-adapter.nix` builds the derivation from). They are
applied with `patch -p1 -F0`, sorted by name, so every padi kolu builds or
copies to a host runs the same agent.

| patch | files | made by |
|---|---|---|
| `background-tasks-visible.patch` | `dist/v1/acp-agent.js`, new `dist/tool-calls/background-tool-calls.js` | [`../background-tasks/`](../background-tasks/README.md) |
| `custom-answer-says-its-question.patch` | `dist/elicitation.js` | by hand, one hunk, `diff -u` against the pristine file |
| `session-list-info.patch` | `dist/v1/acp-agent.js` | [`../session-list-info/`](../session-list-info/README.md) |
| `terminal-auth-carries-its-cli.patch` | `dist/auth-methods.js` | by hand, one hunk, `diff -u` against the pristine file |

`-F0` is the load-bearing part. What `patch` reads here is a BUNDLE, not the
TypeScript it was built from, so a pin bump must **fail the build** rather than
land a hunk two lines from where its context said it belongs and silently
change what the behaviour means. A red build at the next bump is the point.

The adapter serves two protocol versions. kolu speaks ACP v1 as a plain client
(not JetBrains' AIR), so it only ever reaches `dist/v1/`; nothing here touches
`dist/v2/`.

## Provenance

The added lines say `kolu patch (<name>)`. Two of the patches began in
[olai](https://github.com/juspay/olai) and moved here; olai now builds its
adapter from kolu's `nix/packages/acp-adapter.nix` at its kolu pin and keeps no
copy of the patches, so this file is the only record of each bump.

A patch is a cost paid at every pin bump, so each must have a reader.
`session-list-info`'s reader is not in kolu: it is what `@kolu/acp-claude`'s
`listedIn` reads, and olai's conversation picker draws it. The package is
shared, so the patch ships beside the leg that reads it.

## `background-tasks-visible.patch` — a background task lives past its launch

A background task the agent arms — a `Monitor`, a `Bash(run_in_background)`,
an async `Agent` — reports its launch and then lives on. Unpatched, its tool
call reaches **`completed` at launch**: an armed watch is indistinguishable
from a finished one, and its end never reaches the wire. kolu's Conductor
watches a host's terminals by arming `kolu watch` as a background task, so
without this the row a person reads says "done" about a watch that is still
running, or has died.

With it, for a client without the AIR `asyncTasks` capability:

- the launch reports `in_progress`, with the launch's own output and
  `_meta.claudeCode.backgroundTask = { taskId, taskType, description }`;
- the task's end settles the same call: `completed`, or `failed` with Claude
  Code's own word (`failed`, `killed`, `stopped`) in
  `_meta.claudeCode.taskStatus`, and `backgroundTask = { taskId, status, summary }`
  (a background shell's *…failed with exit code 3* sentence is the summary);
- the summary is the `task_notification`'s sentence, whichever of it and the
  terminal `task_updated` comes first, and a settled call waits for it past
  the next `background_tasks_changed`;
- an async agent's report is filed on the spawning call as
  `backgroundTask.report`;
- an agent run again reopens its spawning call, whether its second
  `task_started` or the adapter's resume comes first.

Which tools launch background work is a table (`BACKGROUND_LAUNCHES`, plus a
backgrounded `Bash`, which upstream's own finder reads); a tool neither names
keeps upstream's lifecycle. Only structured data arms a call.

It is written in upstream's TypeScript, with upstream-style tests, on
upstream's own bookkeeping (`liveBackgroundTasks`, the `task_*` handlers,
`backgroundBashTaskFromToolResult`); which call spawned an agent, and whether a
launch was announced, are the patch's own:
[`../background-tasks/`](../background-tasks/README.md). Upstream has been
asked and has not answered:
[#1038](https://github.com/agentclientprotocol/claude-agent-acp/issues/1038).
Upstream's own async-task lifecycle does not replace it: it is published only
to a client that declares the AIR `asyncTasks` capability, which changes how
every tool call is reported, and a `Monitor` task is not one of its async tasks.

### Measured

At 0.117.1 over agent-distro's `claude` 2.1.335, by
`packages/server/src/conductor/background.live.test.ts` (scratch home, fake
Messages API). A background command that exits 3:

```
   907ms row   tool:toolu_6 pending
   943ms raw   system task_started
   958ms row   tool:toolu_6 in_progress          ← the launch, not its end
   971ms api   #7 tool result · "Command running in background with ID: …"
   984ms turn  user:1 ended                       ← the turn ends normally
  1951ms raw   system task_updated
  1952ms row   tool:toolu_6 failed                ← the command's end
  1953ms raw   system task_notification failed    ← "…failed with exit code 3"
```

One that exits 3 while its own turn still runs a foreground command: its end
and its notice come together, mid-turn, and the sentence lands:

```
   860ms row   tool:toolu_10_0 in_progress        ← the background launch
   871ms row   tool:toolu_11_0 pending            ← the foreground command
  1856ms raw   system task_updated patch=failed task=bp89s728o
  1857ms row   tool:toolu_10_0 failed
  1857ms raw   system task_notification failed task=bp89s728o call=toolu_10_0
  4894ms raw   user results=[toolu_11_0]          ← the foreground result, later
```

An async agent's report: Claude Code 2.1.335 does not put the
`<task-notification>` it gives the model on the stream at all. The
`task_notification` frame carries the agent's report as its `summary`, marked
`summary_is_report: true`, and that is what the patch files as the report.

An agent `SendMessage` wakes again: Claude Code sends a second `task_started`
for the same task, naming the `SendMessage` call, before that call's result.
The spawning call reopens there:

```
   930ms row   tool:toolu_28_0 in_progress        ← the agent's launch
   970ms row   tool:toolu_28_0 completed          ← its first run ends
  1031ms row   tool:toolu_32_0 pending            ← SendMessage
  1046ms raw   system task_started task=ac3a8e7d427a00164 call=toolu_32_0
  1047ms row   tool:toolu_28_0 in_progress        ← the spawning call reopens
  1059ms raw   user results=[toolu_32_0]
  1060ms row   tool:toolu_32_0 completed
  1069ms row   tool:toolu_28_0 completed          ← the second run ends
```

A `Monitor` and a foreground command in one reply: each result comes in a
message of its own, so the launch is read the same way.

## `custom-answer-says-its-question.patch` — an "Other" box says which question it belongs to

The adapter turns each `AskUserQuestion` question into a select field
(`question_<n>`) and puts a free-text "Other" box beside it
(`question_<n>_custom`), where a person types their own answer or a note on
the option they picked. Unpatched, only a client that declares JetBrains'
`_meta.jetbrains.air` capability is told which question a box belongs to. Any
other client gets a bare text field, so it draws the box as one more question
with no tie to the select above it. 0.81.2 marked the box for every client.

The patch gives every other client the root marker JetBrains' released client
reads: `_meta._askUserQuestionCustomAnswer = { questionId: "question_<n>",
isCustomAnswer: true }`. It is one arm of one spread in
`askUserQuestionsToCreateRequest` (`dist/elicitation.js`). The JetBrains arm
and the request-level `customAnswerFields` list are untouched.

The reader is `@kolu/acp`'s `attachedTo`. kolu's Conductor and olai's chat
draw an attached box inside its question. Proven by
`packages/integrations/agents/src/adapterAskForm.test.ts`: it builds a
single-select and a multi-select form with the packaged adapter's own function,
and each box reads back as attached to its question. Upstream has not been
asked.

## `session-list-info.patch` — what a stored conversation holds, and which one a `/clear` moved you to

Two questions `session/list` cannot answer on its own: **how big is this
conversation**, and **which conversation did `/clear` move me into** (the CLI
starts a fresh session and leaves no pointer between the two). The patch
stamps each listed session's `_meta.claudeCode` with `messageCount`, and
`supersededBy: <sessionId>` on the older of a `/clear` pair. Upstream has been
asked: [#1052](https://github.com/agentclientprotocol/claude-agent-acp/issues/1052).
Upstream's own session index carries neither fact and is AIR-only.

The adapter lists sessions in pages of 1000; the patch stamps the page it
answers. The rules live in [`../session-list-info/`](../session-list-info/README.md)
and the patch is that script's print-out.
`packages/integrations/agents/src/adapterSessionList.test.ts` reads both stamps
off the packaged adapter, which is the proof of the two things no hunk context
holds (see "Bumping the pin").

0.117.1 refuses a typed `/clear` over ACP, so new `/clear` pairs come only from
Claude Code's own terminal UI.

## `terminal-auth-carries-its-cli.patch` — the sign-in the adapter advertises can run where it lands

`initialize` offers its two paste-a-code logins as `_meta["terminal-auth"]` =
`{ command: process.execPath, args, label }` — bare `node`, and no `env`. A
client runs that command as a child of **its own** process, so the wrapper that
started the adapter never runs for the sign-in and every variable it set is
missing. kolu pairs the adapter with a `claude` outside the SDK's bundled
optional deps, so the login found no native binary and both buttons on the
Conductor's signed-out panel died
([#2475](https://github.com/juspay/kolu/issues/2475)).

The patch adds `env: { CLAUDE_CODE_EXECUTABLE }` to each `terminal-auth`
corner when, and only when, the adapter process has it — one spread in
`withMeta` (`dist/auth-methods.js`). `@kolu/acp-client`'s `terminalAuthIn`
already reads that `env`. Measured by
`packages/integrations/agents/src/adapterSignIn.test.ts`: the packaged adapter,
started with a recording stand-in as `CLAUDE_CODE_EXECUTABLE`, offers both
methods and each press reaches the stand-in as `auth login --claudeai` /
`auth login --console`.

## A prompt taken into the agent's own turn — upstream's rule now

kolu carried another patch, `turn-settles-on-its-folded-prompt`, until the pin
reached 0.117.1: a result that consumed a live turn's prompt answers that turn,
whatever origin it carries. Upstream took the same rule in
([PR 1233](https://github.com/agentclientprotocol/claude-agent-acp/pull/1233),
0.87.0), so the patch and its generator are gone. The first case of
`packages/server/src/conductor/ownTurn.live.test.ts` guards it; at 0.117.1:

```
  2891ms raw   system session_state_changed running          ← the agent's own turn
  2928ms test  sent WAKE-CANARY as user:3
  2934ms raw   command_lifecycle queued cmd=9fb39fe4
  6933ms raw   user origin=human uuid=9fb39fe4                ← taken into the turn
 14957ms raw   command_lifecycle completed cmd=9fb39fe4
 14958ms raw   result success origin=task-notification stop=end_turn consumed=[9fb39fe4]
 14958ms turn  user:3 ended                                   ← answered as the turn ends
 14959ms raw   system session_state_changed idle
```

The same file measures three facts `@kolu/acp-harness` rests on, all holding at
0.117.1:

1. **`session_state_changed` brackets every turn, the agent's own included**,
   and a background task that is only armed reads `idle`.
2. **A cancel of the agent's own turn mid-run ends it, and `idle` follows**
   (`result error_during_execution origin=task-notification`, then `idle` 1 ms
   later).
3. **A turn the adapter holds open for a background subagent stays `running`
   with no `idle`**, and a cancel ends it `cancelled`, with `idle` 21 ms later.

The harness's unanswered-prompt guard needs `idle`, and a held-open turn never
reads it, which is what makes the guard safe.

## Steering history measurements

The leg's steering reading (`STEER_METHOD`, `STEER_WHEN_IDLE`, `STEER_TIMEOUT`,
`steerTaken`, `STEERING_ADVERTISED`, `QUEUES_WHEN_BUSY`) is not a patch: the
adapter ships the `_session/steering` extension, and the leg reads it.

### The defect, and the latch kolu carried for it

On older adapters a steer into a turn of a session that had once held a
**queued** prompt left that turn's `session/prompt` unanswered for good
([claude-agent-acp#1039](https://github.com/agentclientprotocol/claude-agent-acp/issues/1039)):
the steered words ran and were answered, Claude Code said `idle`, and only a
cancel released the turn, thirty seconds later. `@kolu/acp-harness` carried a
latch (`queuedHere`) that withdrew the steer for the rest of a session once a
message had been sent behind a running turn. **It was removed at 0.117.1**,
because the measurement below is clean there and on every adapter from 0.77.0,
a steer sent while a prompt is still queued included.

### The measurement

`packages/server/src/conductor/steerAfterQueue.live.test.ts` drives
`@kolu/acp-client` directly, one layer below the harness, with the Conductor's
own seat and leg, so a steer goes out after a queued history whatever the
harness offers. The real adapter and the real `claude`, a fake Messages API,
a scratch home, no account. Each try is a fresh adapter process. A try is
**hung** when a prompt it steers past (C's, or A's and B's) has no answer 90 s
after the steer.

| case | what happens before the steer |
|---|---|
| `after-queue/mid-stream` | A streams; B is sent while A runs and is queued; both end; C streams and is steered 3 s in (#1039's sequence) |
| `after-queue/before-output` | the same, but C's reply is held with no bytes and the steer lands 0.5 s in |
| `fresh` | C steered in a session that never queued (the control) |
| `after-background-task` | A arms a 2 s background command; the agent's own turn on its notice ends; then C is steered |
| `background-task-still-armed` | A arms a 60 s background command; C is steered while it runs |
| `after-queue/at-tool-boundary`, `fresh/at-tool-boundary` | C runs a 4 s foreground command, steered while it runs: the command must return its own output, and the request carrying its result must carry the steered words |
| `queued-now/mid-stream`, `queued-now/at-tool-boundary` | A streams (or runs its 4 s command); B is sent and queued; the steer is sent while B still waits. A and B must each be answered once, and the steered words must reach the model once |

The two background-task cases are a reconstruction: the old note said a
session whose turn armed a background task "hangs the same way", but no
sequence for it was ever recorded. The tool-boundary cases measure the path a
steer takes from 0.117.0 (below); on an older adapter a steer aborts, so they
mean something else there and are in the `all` set only.

At 0.117.1 the tries ran on three builds: the one this pin ships (with the
three patches it carried then), the same with the first rewrite of the
background patch, and before the background patch existed. The latch's removal
stands on the shipped build's run and the two full runs of the first rewrite.

| case at 0.117.1 | shipped | first background rewrite | no background patch |
|---|---|---|---|
| after-queue/mid-stream | **0 / 5** | 0 / 10 | 0 / 5 |
| after-queue/before-output | **0 / 3** | 0 / 6 | 0 / 3 |
| after-queue/at-tool-boundary | **0 / 3** | 0 / 6 | — |
| queued-now/mid-stream | **0 / 6** | — | — |
| queued-now/at-tool-boundary | **0 / 6** | — | — |
| fresh (control) | 0 / 4 | 0 / 4 | 0 / 2 |
| fresh/at-tool-boundary | 0 / 3 | 0 / 2 | — |
| after-background-task (reconstruction) | 0 / 3 | 0 / 6 | 0 / 3 |
| background-task-still-armed (reconstruction) | 0 / 3 | 0 / 6 | 0 / 3 |

Older adapters:

| adapter | case | hung / tries |
|---|---|---|
| 0.81.2 + kolu patches | after-queue/mid-stream | 0 / 13 |
| 0.81.2 + kolu patches | after-queue/before-output | 0 / 8 |
| 0.81.2 + kolu patches | fresh (control) | 0 / 5 |
| 0.81.2 + kolu patches | after-background-task (reconstruction) | 0 / 6 |
| 0.81.2 + kolu patches | background-task-still-armed (reconstruction) | 0 / 6 |
| 0.81.0 pristine | after-queue/mid-stream | 0 / 3 |
| 0.81.0 pristine | after-queue/before-output | 0 / 2 |
| 0.81.0 pristine | fresh | 0 / 1 |
| 0.77.0 pristine | after-queue/mid-stream | 0 / 2 |
| 0.76.0 pristine | after-queue/mid-stream | **2 / 2** |
| 0.72.0 pristine | after-queue/mid-stream | **2 / 2** |
| 0.71.0 pristine | after-queue/mid-stream | **2 / 2** |
| 0.66.0 pristine (#1039's version) | after-queue/mid-stream | **3 / 3** |
| 0.66.0 pristine | after-queue/before-output | **2 / 2** |
| 0.66.0 pristine | fresh (control) | 0 / 1 |

Every version ran with Claude Code 2.1.335. The fix arrived between 0.76.0 and
0.77.0, the first release carrying upstream PR 1123 (an SDK that names every
prompt a result answered); it was not bisected to a single commit.
PR 1065 (0.72.0) was not enough on its own.

A hang, on 0.66.0 (from C on):

```
  4801ms test  -> session/prompt C
  4820ms api   #3 the turn to steer (stream)
  7852ms test  -> _session/steering
  7854ms test  <- steer taken
  7858ms raw   result success origin=human stop=null consumed=[70a01d52]
  7859ms raw   command_lifecycle cancelled cmd=70a01d52       ← C's cycle cut off
  7872ms api   #4 the STEERED words
  7873ms event agent_message_chunk carrying PINEAPPLE
  7876ms raw   result success origin=human stop=end_turn consumed=[4f834d25]
  7877ms raw   system session_state_changed idle
 97904ms test  C still open 90s after the steer -> session/cancel
127944ms turn  <- C stopReason=cancelled                     ← the 30 s grace
```

Settled, on 0.117.1 — the steer is taken in after C's own reply, not by
cutting it off:

```
  5482ms test  -> session/prompt C
  5508ms api   #5 the turn to steer (stream)
  8534ms test  -> _session/steering
  8536ms test  <- steer taken
  8537ms raw   command_lifecycle queued cmd=ff02d29b
 20532ms raw   result success origin=human stop=end_turn consumed=[1cf83597]   ← C's reply ran to its end
 20534ms raw   command_lifecycle started cmd=ff02d29b
 20547ms api   #7 the STEERED words
 20549ms event agent_message_chunk carrying PINEAPPLE
 20554ms turn  <- C stopReason=end_turn
 20554ms raw   system session_state_changed idle
```

### What a steer does from 0.117.0

A steer is delivered at the SDK's `next` priority: the turn takes the words in
at its next tool boundary, or right after its current reply when no tool call
follows. So C answers 12–15 s after the steer in the streaming cases (its own
60-chunk reply runs to the end first) and about 1 s after it at a tool
boundary (the 4 s command finishes, and its result and the steered words go to
the model in one request). That is a different timeline, not a hang.

A steer sent while a prompt is still queued does not overtake it. Claude Code
queues the steer behind the waiting prompt, and both reach the model in one
request after the running turn is answered: at the end of its reply, or with
its tool result at a tool boundary (the waiting prompt's answer then closes
that turn). Each prompt is answered once:

```
  3940ms test  -> session/prompt B
  3948ms raw   command_lifecycle queued cmd=41850b18          ← B waits
  3991ms test  -> _session/steering (B still queued)
  3993ms raw   command_lifecycle queued cmd=e716c3f1          ← so does the steer
  4915ms turn  <- A stopReason=end_turn
  4922ms api   #16 the STEERED words WITH THE TOOL RESULT FG-DONE · brings QUEUED-CANARY+PINEAPPLE-CANARY+FG-DONE
  4930ms raw   result success origin=human stop=end_turn consumed=[5e982959,41850b18,e716c3f1]
  4932ms turn  <- B stopReason=end_turn
```

### Running it

```console
$ KOLU_ACP_LIVE=1 nix develop -c pnpm --filter kolu-server exec \
    vitest run src/conductor/steerAfterQueue.live.test.ts --silent=false
```

`STEER_TRIES=all` (the default, 28 tries), `queued` (6 tries: the two
after-queue cases and the fresh control, for comparing adapters) or
`queued-now` (8 tries: the two queued-now cases and a fresh control of each
shape). The run ends
with a `══ VERDICTS` block, one line per try.

Against another adapter version, install it pristine from npm into a scratch
directory and point `KOLU_ACP_AGENT` at a wrapper that drives the same CLI:

```sh
V=0.76.0; D=$(mktemp -d)
(cd "$D" && nix develop <kolu-checkout> -c npm install --no-audit --no-fund --ignore-scripts \
   @agentclientprotocol/claude-agent-acp@$V)
CLI=$(sed -n 's/^export CLAUDE_CODE_EXECUTABLE=.\(.*\).$/\1/p' \
   "$(nix develop <kolu-checkout> -c printenv KOLU_ACP_AGENT)")
printf '#!/usr/bin/env bash\nexport CLAUDE_CODE_EXECUTABLE=%s\nexec node %s/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js "$@"\n' \
   "$CLI" "$D" > "$D/run.sh"; chmod +x "$D/run.sh"
KOLU_ACP_LIVE=1 STEER_TRIES=queued KOLU_ACP_AGENT="$D/run.sh" nix develop -c \
  pnpm --filter kolu-server exec vitest run src/conductor/steerAfterQueue.live.test.ts --silent=false
```

## What the move from 0.81.2 to 0.117.1 found

Measured on the fake Messages API with a scratch home, against 0.81.2 (with
kolu's four patches) and 0.117.1, over agent-distro's `claude` 2.1.335.

| # | what changed | at 0.117.1 | kolu's side |
|---|---|---|---|
| 1 | `_meta.claudeCode.subagent` gone for non-AIR clients | confirmed | `spawnedIn` reads the adapter's `toolName` (`Agent`/`Task`) |
| 2 | session settings go to Claude Code over stdin | confirmed: every session with settings failed to start ("--initialize-fields=settings cannot be used with --settings") | `compactingAt` asks for `settingsDelivery: "argv"` |
| 3 | MCP servers go to Claude Code over stdin | confirmed working | `mcpServers.live.test.ts` |
| 4 | a steer no longer interrupts | confirmed: a running command finishes, and its result carries the steered words | comments; the latch is removed (see "Steering history measurements") |
| 5 | `session/cancel` drops a prompt queued at the agent | confirmed: at 0.81.2 the queued prompt still ran after the cancel; at 0.117.1 it is cancelled and never reaches the model | docs (Stop) |
| 6 | default mode is `auto` | confirmed (`session/new` answers `auto`; kolu then asks for `bypassPermissions`) | none |
| 7 | usage limits are `-32003` | not observable on the fake API; read: `data.errorKind: "rate_limit"` kept | `accountRefusalIn` reads `data`, not the code |
| 8 | a typed `/clear` is refused `-32600` | confirmed; the row is refused with the adapter's sentence | docs |
| 9 | `tool_call_update` omits unchanged fields | confirmed | none: the transcript reads an absent field as unchanged |
| 10 | the CLI's stream is read after session setup | refuted on the wire: `system init` still arrives with the first prompt | none |
| 11 | `session/list` is paged at 1000 | read | the patch stamps per page |
| 12 | idle compaction | not observable (54 minutes) | left at upstream's default |
| 13 | `incomplete_tool_call` | confirmed it does not fire on a call held `in_progress` | none |

Also found:

- a `session/load` of an unknown id is `-32002 Resource not found` with the id
  in `data.sessionId`, no longer in the sentence (fixtures follow);
- an MCP call's title is `server: tool`; kolu names a call from `toolName`;
- `initialize` adds `auth/status_update` beside `_auth/status_update` (kolu
  reads the second), drops `sessionCapabilities.subagents`, and adds
  `systemPrompt`, `quota`, `status`, `title` and `options`;
- the settings list gains a boolean **ultracode**, `fast` moves to category
  `speed`, and **mode** comes last;
- `task_started`'s description of a background shell is the `Bash` call's own
  `description`, not its command;
- a `/clear` typed as the very first message is not refused: kolu sends its
  standing prompt above the first message, so Claude Code reads the whole as
  plain words, clears nothing, and the conversation stays the one kolu follows;
- Claude Code blocks a long bare `sleep` as a foreground command (*Blocked:
  sleep 60 followed by…*), so a live case that holds a turn runs something
  else.

## Bumping the pin

1. Move the version in `../shim/package.json`, run
   `npm install --package-lock-only --ignore-scripts` there and
   `pnpm install --no-frozen-lockfile` at the root (the shim is a workspace
   member), set `npmDepsHash` to `lib.fakeHash`, build
   (`nix build -f default.nix acp-adapter --argstr commitHash "$(git rev-parse HEAD)"`)
   and paste the hash. Re-check GHSA-6qxp-vccf-f47h: the lockfile must resolve
   `@modelcontextprotocol/sdk` to 1.31.0 or later.
2. Move the workspace's pnpm dependency hash with the changed `pnpm-lock.yaml`:
   `nix build --rebuild .#pnpmDeps --no-link` (after one plain
   `nix build .#pnpmDeps --no-link`, so the path exists) reports the hash it
   got; put it in `nix/workspace.nix`'s `pnpmDeps`, then build the workspace
   once (`nix build .#default --no-link`).
3. For each patch, ask whether it is still needed: upstream may have landed it.
4. Regenerate each one that stays, never by hand and never with fuzz:
   `nix develop -c bash packages/acp-claude/adapter/background-tasks/regenerate.sh`
   (it first checks the tag builds byte-identical to the npm bundle; when it
   does not, write the change against the pristine `dist/` instead, with an
   anchored script like `session-list-info`'s), then
   `bash packages/acp-claude/adapter/session-list-info/regenerate.sh`, and
   `diff -u` against `../pristine-bundle.sh`'s extract for
   `custom-answer-says-its-question` and `terminal-auth-carries-its-cli`. The
   session-list script stops when the pin's `listSessions` is not the one its
   body was fitted to.
5. Run, with `KOLU_ACP_LIVE=1`, every live file in
   `packages/server/src/conductor/` that starts nothing outside the machine
   (`ownTurn`, `compaction`, `background`, `mcpServers`, `stopAndClear`,
   `steerAfterQueue` with its `all` set, and
   `signedOut -t "without refusing the open|opens a fresh"`),
   and `adapterSignIn.test.ts`, `adapterSessionList.test.ts` and
   `adapterAskForm.test.ts` in `kolu-agents`. A hang in `steerAfterQueue` means
   the bump does not ship without a guard.
6. Record what the move found here, and re-measure each `MEASURED` comment a
   live test covers.

Two things about `session-list-info` are not hunk context, and both must
survive a bump on their own: the SDK's `getSessionMessages` must pass
`message.timestamp` through (undocumented; `facts.js` guards its loss with
`sayTimestampLossOnce`), and `listSessions({ includeProgrammatic: false })`
must exist. `adapterSessionList.test.ts` proves both.

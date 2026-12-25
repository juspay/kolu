# background-tasks — the change behind `background-tasks-visible.patch`

The patch `../patches/background-tasks-visible.patch` keeps the tool call that started a background task running until the task ends. This directory is where it comes from.

| file | what it is |
|---|---|
| `source.diff` | the change, against the adapter's own TypeScript at the pinned tag, with its tests |
| `regenerate.sh` | rebuilds the patch from `source.diff` |

## How the patch is made

`regenerate.sh` clones `agentclientprotocol/claude-agent-acp` at the tag of the pinned version, builds it, and checks that every file the change modifies equals the published npm bundle byte for byte. Then it applies `source.diff`, builds again, and writes `diff -u` of the pristine `dist/` against that build, over the runtime files the change touches. A build that differs from the published bundle stops the script.

```console
$ nix develop -c bash packages/acp-claude/adapter/background-tasks/regenerate.sh
```

Edit the change in a clone of upstream at the tag, run upstream's tests there, then write it back:

```console
$ git -C <clone> add -A && git -C <clone> diff --cached > packages/acp-claude/adapter/background-tasks/source.diff
```

## What the change does

For a client that does not declare the AIR `asyncTasks` capability:

- a `Monitor`, a `Bash` whose command runs in the background, and an asynchronous `Agent` call report `in_progress` at their launch, with `_meta.claudeCode.backgroundTask = { taskId, taskType, description }`;
- the task's end settles the same call: `completed`, or `failed` with Claude Code's own word in `_meta.claudeCode.taskStatus`, and `backgroundTask = { taskId, status, summary }`;
- the summary is the sentence of the task's `task_notification` (where a shell's exit code is). It wins over the `task_updated` error whichever comes first, and a settled call waits for it past the next `background_tasks_changed`;
- an asynchronous agent's report is filed on the spawning call as `backgroundTask.report`. Claude Code 2.1.335 sends it as the `task_notification` summary, marked `summary_is_report`; the `<task-notification>` it gives the model never reaches the stream;
- an agent run again reopens its spawning call, until it settles again. Claude Code 2.1.335 sends a second `task_started` that names the `SendMessage` call that woke it, before that call's result (measured); the adapter's own resume is the other way in, and either order reopens the spawning call;
- a call still waiting for its launch when its turn's `result` comes is forgotten: a cancelled command or synchronous agent gets its result the interrupted way, which this does not see.

Each call is in one of three phases: awaiting its launch, running, or settled and waiting for its notice. Settled calls and the spawning calls of agents are each kept to 256, oldest first.

It builds on upstream's own bookkeeping: `liveBackgroundTasks`, the `task_*` handlers and `backgroundBashTaskFromToolResult`, which is the one reader of a backgrounded `Bash`. Whether a launch announced a task, and which call spawned an agent, are the patch's own. A client with `asyncTasks` gets upstream's behaviour unchanged.

Upstream's tests for it are `src/tests/v1/background-tool-calls.test.ts` in the diff. The diff also records the change as an allowed difference in `src/tests/acp-scenarios/compare.ts`, and updates one test in `src/tests/v1/acp-agent.test.ts` that pinned the old `completed`.

## What not to break

- The wire is the contract `@kolu/acp-claude`'s `backgroundTaskIn` and `taskNotificationIn` read. `packages/acp-claude/src/leg.test.ts` pins it.
- The patch is the script's output. Never edit it by hand.

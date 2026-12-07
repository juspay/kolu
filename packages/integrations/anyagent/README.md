# anyagent

The agent kernel: the contracts every `kolu-<agent>` integration implements, and the algorithms that consume them. It names no agent. The per-agent data lives in each agent package, and the listing lives in `kolu-agents`.

## Entries

| Entry | Holds |
| --- | --- |
| `.` | The whole contract set: `AgentAdapter`, `AgentPlugin`, `AgentVocab`, `matchesAgent`, `agentInfoEqual`, the CLI registry and its renderers, `classifyByAwaiting`, `programStatusReading`, plus the schema re-exports. |
| `./schemas` | The browser-safe half: `TaskProgressSchema`, `AgentPresenceStateSchema`, `RestoreTarget` and the vocabulary types. No `node:` imports. |

## What it owns

- **`AgentAdapter`** (`agent-adapter.ts`) — session resolution, session keys, per-session watching, the optional `externalChanges` install, and the optional `programStatus` reading padi applies: the `app` name its reports carry, and a pure `apply(info, records)` over the terminal's OSC 7501 records, from `@kolu/terminal-protocol`, with no clock. Info equality is a free function, `agentInfoEqual`, not a method.
- **The shared Program Status reading** (`program-status.ts`) — `programStatusReading(app)`, the `programStatus` every reporting agent but Antigravity declares: the root record, under the agent's own `app` only; `blocked` → `awaiting_user`; `idle`/`done`/`error` lower `thinking`/`tool_use`/`awaiting_user` to `waiting`; anything else returns the same `info`. It type-checks only for an `Info` whose state holds both `waiting` and `awaiting_user`. `programStatusApps(adapters)` collects every declared `app` — the names a record must not carry to count as a program that is not an agent — and throws for a reading whose name no report can carry.
- **`AgentVocab` and `AgentPlugin`** (`vocab.ts`, `plugin.ts`) — what an agent declares about itself: kind, display name, mark, CLI grammar, resume policy, info schema, and on the node side its adapter, transcript fetcher and env keys.
- **CLI rendering** (`agent-cli.ts`) — `buildCliRegistry`, `stableFlagTokens`, `resumeFormFor`, `resumableCommand`, `agentLaunchLine`, `willResume`.
- **Presence and progress schemas** (`schemas.ts`) — the states an agent is in before it has a readable session, and the shared task-progress shape.

## Do not break

- **Nothing executable may come from PTY bytes.** A command kolu types is rendered from the vocab, the OS-derived identity, and the live process argv. The `OSC 633;E` mark survives only as `agentNameHint`, a basename compared against known agent names.
- **`./schemas` stays browser-safe.** The client bundle imports it; adding a `node:` import breaks that.
- **A flag's arity is declared with its membership** in `stableFlags`, so a trailing prompt positional never leaks into a resumed command line.
- **`buildCliRegistry` throws on a duplicate kind.** That load-time crash is the fence.
- **The registry is passed in, never imported.** anyagent must not depend on `kolu-agents`, and `AgentPlugin`'s `Fetch` is a type parameter so it need not depend on `kolu-transcript-core` either.

## Dependencies

Depends on `@kolu/log`, `@kolu/shell-quote`, `@kolu/terminal-protocol` (the record type only), `kolu-io` (the `ProcessSnapshot` type only), `nonempty`, `effect` and `string-argv`.

Depended on by every agent integration (`claude-code`, `codex`, `opencode`, `grok`, `omp`, `pi`, `xyne`, `antigravity`), by `kolu-agents`, and by `kolu-common`, `kolu-server`, `padi`, `padi-client` and `terminal-vocab`.

Tests: `src/agent-adapter.test.ts`, `src/program-status.test.ts`, `src/schemas.test.ts`.

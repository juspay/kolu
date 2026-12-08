# kolu-devin

Devin CLI terminal integration: process detection, session resolution, live state, transcript export, exact-session resume, and the `agent_say` vocabulary.

## Store contract

The integration supports Devin's default SQLite session store, measured against Devin CLI `3000.16.16`:

- `~/.local/share/devin/cli/sessions.db` (or `$XDG_DATA_HOME/devin/cli/sessions.db`)
- `DEVIN_SESSIONS_DIR` (a data root whose `cli/` child holds the store) when the foreground process sets it
- `KOLU_DEVIN_CLI_DIR` as kolu's fixture/development override

`session_locks/<session>.lock` contains the owning live Devin process id and is the primary session witness. `sessions.main_chain_id` names the head of the current branch in the `message_nodes` forest; readers must walk `parent_node_id` backward and reverse, never linearize the whole table. `sessions` timestamps are Unix seconds.

The store is closed-source upstream state, so schema mismatches are logged as failures rather than treated as empty sessions. Devin's experimental file session store, cloud sessions, ACP/daemon processes, print mode, and management subcommands are intentionally outside this terminal integration.

## State and transcript

- user input or a tool result at the chain head → `thinking`
- an unanswered tool call → `tool_use`
- an unanswered `ask_user_question` call → `awaiting_user`
- an assistant `finish_reason: "stop"` → `waiting`
- OSC 7501 records with `app=devin` refine blocked/idle state through the shared program-status reader

The context count is the newest assistant `metrics.context_input_tokens`. Transcript export reads the same current chain and maps common Devin tools (`exec`, `read`, `edit`, `write`, grep/glob, web, skill, todo, and question tools) into `kolu-transcript-core`'s typed IR; unmodelled tools stay honestly unknown.

## Consumers

Only `kolu-agents` and `packages/tests` may depend on this package. `kolu-agents` folds `devinPlugin` into padi detection, tile/dock rendering, exact resume, transcript export, and `agent_say`. Do not add a write path to Devin's database or config here.

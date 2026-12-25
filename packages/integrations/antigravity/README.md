# kolu-antigravity

**What it is**: kolu's integration with Google's [Antigravity CLI](https://antigravity.google/docs/cli/reference) (binary `agy`). It is a pure-observer agent adapter. It finds the conversation a terminal's `agy` is running and folds that conversation's transcript into an `AgentInfo` for kolu's tiles and dock. It also exports the transcript and tells `agent_say` how to talk to `agy`.

The evidence behind it is captures of `agy` **1.5.19** on Linux. Google publishes no source for `agy`, so this package states only what those captures showed.

## What it owns

- **Which conversation** (`core.ts`). A running `agy` keeps the lock file of the conversation it has, `presence/<id>.lock`, open for as long as it has it. On Linux the adapter reads the names of the foreground `agy` process's open files (`kolu-io`'s `readOpenFileNames`). The lock among them is the answer. Seen: none for a fresh `agy`; the new one at once after `/clear`; and of two `agy` in one folder, the one with a conversation holds its lock while the fresh one holds none. Expected but not seen with open files: the new one after `/fork`, which creates a lock as `/clear` does. The launch arguments are never trusted for this. Where open files cannot be read (macOS, a hidden `/proc`), the directory cache `cache/last_conversations.json` names the candidate instead. That fallback has known limits, listed under "Honest absences".
- **The state fold** (`deriveAntigravityState`). It reads the transcript's last line:

  | Last line | State |
  | --- | --- |
  | `USER_INPUT` | `thinking` |
  | `SYSTEM_MESSAGE` | `thinking` |
  | `GENERIC` (a tool's result), any status | `thinking` |
  | `PLANNER_RESPONSE` with `tool_calls` | `tool_use` |
  | `PLANNER_RESPONSE` without | `waiting` |

  A line of a kind not in this table publishes nothing. The model and the context size (`input_tokens + cache_read_tokens`) come from the newest model answer. The start time is the first line's `created_at`.
- **Waiting for the human, and back at the prompt** (`status.ts`). The transcript cannot see a wait: a tool-calling answer is its last line through a whole permission menu, and `Esc` writes nothing. `agy` reports its own state into the terminal instead — the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) (OSC 7501) — once the terminal answers its support check, which kolu's does. kaval keeps the reports per terminal; this package reads only the root record, and only when it names `agy` (`app=antigravity`). Over a `thinking` or `tool_use` transcript, `blocked` (a permission menu, a question `agy` asks) lifts the tile to `awaiting_user`, and `idle` (back at the prompt, as after `Esc`) settles it to `waiting`. Anything else changes nothing, and `waiting` is never changed.
- **The title** (`readTitle`). It comes from the conversation's own `annotations/<id>.pbtxt`, one line `title:"…"`. It is `null` when that file is absent or holds anything else.
- **Watches**. A per-conversation watcher (`session-watcher.ts`) follows the transcript and the title file through `kolu-io`'s append-robust subscription. The process-wide wake (`subscribeAntigravityDirs`) watches three directories, coalesced through `kolu-io`'s shared schedule because each wake re-resolves every terminal:
  - `presence/`, where a lock file appears whenever a conversation is created (first prompt, `/clear`, `/fork`);
  - `cache/`, the directory cache the macOS fallback reads;
  - `agy`'s top directory. Opening a conversation that already exists (`agy --conversation=<id>`, which wake runs, or the `/resume` picker) creates nothing in `presence/`. `agy` then replaces a summaries file here, about a second after it holds the lock, and rewrites `history.jsonl` at every submit. So the tile follows a resumed or switched-to conversation within about a second, at the next prompt at the latest.

  A directory watch only says that something changed; no file in these directories is opened for it. The wake is installed only once `agy` is in a foreground or its directory exists.
- **Resume**: `agy --conversation=<id>`, the form `agy` prints on exit. The replayed flags are `--mode`, `--model`, `--effort`, `--agent`, `--add-dir`, `--project`, `--sandbox`, `--dangerously-skip-permissions` and `--remote-agent`. `agy` does not remember its flags across a resume, so kolu passes them again.
- **`agent_say`**: idle, one `Enter`. Working, one `Enter` queues the message as its own turn, sent when the running turn ends.
- **Transcript export** (`transcript.ts`): user words from the `USER_REQUEST` block, model answers, one tool call per `tool_calls` entry, and tool results. System lines are left out.

## What it reads, and what it never reads

It reads the transcript, the conversation's own annotations file, `cache/last_conversations.json`, names under `presence/`, the link names in `/proc/<pid>/fd`, and the terminal's Program Status records (it reads state, kind and app; a record's message and progress are never read here).

It never reads the credential file in the same directory, the conversation databases, `history.jsonl`, the logs, or any process's environment. It never writes under `agy`'s directory.

## Honest absences

- **Inside tmux**, or under any terminal that does not answer `agy`'s check, `agy` sends no reports. A permission menu then shows as "tool use", and after `Esc` the tile keeps "thinking" or "tool use" until the next prompt.
- **A refused permission** writes nothing to the transcript, or, for a refused file write, a tool result with status `ERROR`, which the fold reads as `thinking` (an `ERROR` result does not by itself end a turn: its text is for the model, to carry on). What the tile shows next follows `agy`'s next report.
- **A login asked before the first prompt** is not shown as waiting: before the first prompt there is no conversation to lift.
- **The trust question at start-up** is not shown as waiting either: `agy` reports nothing while it is up, and there is no conversation yet.
- **Why `agy` rewrites its summaries file after opening a conversation** is not known. It did at every open seen (three of three). If it ever did not, the tile would find a resumed conversation at the next prompt, when `history.jsonl` is rewritten.
- **macOS and hidden `/proc`**: the directory cache stands in, with its limits. It holds one conversation per directory, so a second `agy` there shows only that it is running. A fresh `agy` shows the folder's last conversation until its first prompt, and keeps naming the old conversation after `/clear` until the next prompt. Its entries outlive the process. Nothing was captured on macOS.
- **A background command** is not shown. The turn has ended and the prompt takes input, so the tile reads `waiting`.
- **Task progress** is always `null`, because `agy` writes no checklist kolu can read.

## Testing

`KOLU_ANTIGRAVITY_DIR` points the whole tree at a fixture root. Fixtures are invented, in the shapes `agy` writes. Tests run in the unit lane (`test:unit`).

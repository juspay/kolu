# kolu-pi

**What it is** — the [pi](https://github.com/earendil-works/pi-mono) coding-agent integration: a pure-observer agent adapter that detects a running `pi` TUI and folds its on-disk session transcript into an `AgentInfo` for Kolu's terminal tiles. The fifth agent alongside `kolu-claude-code`, `kolu-codex`, `kolu-opencode`, and `kolu-grok`.

## What it owns

- **Detection & resolution** (`core.ts`) — pi is **directory-keyed** (no pid anchor): a terminal whose foreground is `pi` matches candidates under `sessions/--<cwd with "/"→"-">--/`, newest `.jsonl` first; the orchestrator's ownership arbiter hands each terminal a session no other terminal holds (#2057). The file's `<timestamp>_<uuid>.jsonl` name is itself the id + creation time, verified against a live pi 0.84 tree (leading `/` dropped, then `/` → `-`; docs phrase it loosely).
- **The `AgentAdapter`** (`agent-adapter.ts`) — the `kind: "pi"` contract the padi sensors consume: `resolveSessions`, `createWatcher`, the `externalChanges` install over `subscribeSessionsTree`, and the `programStatus` reading.
- **Awaiting-user** — pi's permission gates and questions are TUI dialogs that never land in the session JSONL, so the fold never yields `awaiting_user`. pi reports them itself (OSC 7501, `app=pi`, since 1.1.0, once the terminal answers its check), and the adapter declares `anyagent`'s `programStatusReading`, which lifts the transcript's state to `awaiting_user` while the report stands.
- **Watchers** — a two-level `fs.watch` over the sessions tree (root + per-cwd dirs; pi writes its file at launch — before any title event can name it — so a filesystem wake is the only signal a session appeared), and a per-session transcript watcher (`session-watcher.ts`) built on `kolu-io`'s append-robust `subscribeFileAppends` + coalesce schedule.
- **The state fold** (`derivePiState` in `core.ts`) — one backward walk over the transcript tail: `assistant stopReason toolUse` → `tool_use`; `stop` / `length` / `error` / `aborted` → `waiting`; a trailing `user`/`toolResult` → `thinking` (pi persists assistant messages only on completion, so a mid-turn tail is honest work-in-flight). A tail of only `model_change` entries (a fresh or model-cycled pi at an idle prompt) publishes NOTHING — never a fabricated `thinking`. `model` comes from whichever carries the newest timestamp among `model_change` entries and assistant entries' own `model` fields — strict newest-first, so an old startup switch never masks what the latest turn actually ran (idle `/model` switches included: state and model are independent signals, so a thinking tail still shows the badge). `contextTokens` from the newest usage OBJECT's disjoint `input + cacheRead + cacheWrite` (an all-zero usage means 0, not an older turn's number), `summary` from the newest `session_info` in-window: a name publishes it, a nameLESS entry is pi's explicit clear (published as none, cache dropped), and no entry in the window is "unknown", over which the watcher merges its last-known name.
- **Transcript export** (`transcript.ts`) — renders the ACTIVE branch of pi's entry tree: the parentId chain from the file's last entry, in file order (pi's own `buildContextEntries()` precedent). Abandoned `/tree` branches are dropped.
- **Schemas** (`schemas.ts`) — `PiInfoSchema`, browser-safe, re-exported into the `terminal-vocab` `AgentInfoSchema` union.
- **Store resolution** (`session-root.ts`) — pi's session store moves per invocation, and those overrides live in the pi process, not in padi: the adapter resolves the foreground pi's real store root each reconcile by reading `/proc/<pid>` (or `ps` on macOS) for `--session-dir` / `PI_CODING_AGENT_SESSION_DIR` / `PI_CODING_AGENT_DIR` (which moves sessions too — it is NOT config-only, verified against pi 0.84.2 and a live redirected session), plus `settings.json`'s `sessionDir`, following pi's own precedence. An unreadable process resolves to the default root — never an error answer. The tree watcher covers every root ever resolved, and the transcript exporter searches them.
- **Paths** (`config.ts`) — the default `~/.pi/agent` layout only; `KOLU_PI_DIR` overrides the default scan root for tests/e2e fixtures (deliberately not consulted as a stand-in for a pi process's own `PI_*` overrides).

## What it knows nothing about

- **The RPC wire / the server** — it hands back plain `PiInfo` values; padi bridges them.
- **The client / UI** — the π icon and "Pi" label live in `packages/client` (+ the pip glyph in `@kolu/solid-statepip`); this package renders nothing.
- **Mutating `~/.pi`** — a **pure observer**: it never `mkdir`s pi's tree; watchers wait for pi to create paths and re-arm on appearance.
- **SQLite / a pid map** — pi stores plain per-cwd JSONL, so there is no DB subscription and no `active_sessions`-style map to defend against (grok's failure mode simply doesn't exist here).

## Honest absences

- **`taskProgress` stays permanently `null`** — pi has no todo-list primitive.
- **`summary` is null for unnamed sessions** — pi falls back to the first message in its own picker; deriving that here would fabricate a title pi itself does not record.

## Transcript HTML export

`loadPiTranscript` reads the same session JSONL into the shared IR (user / assistant / reasoning / tool_call / tool_result; compaction, branching, and interactive `bashExecution` artifacts are skipped); padi's export arm dispatches on `kind: "pi"` the same way it does for the other four.

## Logger injection

Functions accept `log?: Logger` (from `kolu-shared`). Expected absence (`ENOENT` before first run) is silent by design; real I/O or malformed-data faults surface at error — an unreadable store answers `null` from `findSessionsByDirectory`, never `[]` (the arbiter releases sessions on `[]`).

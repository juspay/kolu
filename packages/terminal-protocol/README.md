# @kolu/terminal-protocol

The one home for Kolu's **VT/device-query protocol policy** — everything that must stay in lockstep when "how Kolu's terminals speak the wire protocol" changes, pulled out of the packages that merely *apply* it. A zero-runtime-dependency leaf importable from the browser bundle, the pty-host, and the CLI alike.

It exists because that policy was one concept fragmented across four packages — the suppression grammars in `kolu-common`, the forward/drop rule inline in `pty-host`, the reset list and paste bytes in `pty-tui`, all held in lockstep by prose comments. The fragmentation became visible exactly when the second terminal client (kolu-tui `attach`) landed: the browser may not depend on `@kolu/pty-host` (native closure, layering), yet both clients and the server must agree on every table. A leaf package both sides can import is the receptacle that dissolves the cross-references.

## The protocol, in one picture

```
              PTY child writes a device query (DA1, DSR, XTVERSION, OSC 11 …)
                                      │
                     headless xterm mirror (in kolu-server)
                          answers it?  ──────────────┐
                              │ yes                   │ no (colour, window size)
                  shouldForwardHeadlessReply          │
                   CSI/DCS → forward to child         │  NOBODY answers through
                   OSC     → drop                     │  kolu — uniform silence,
                              │                       │  programs use timeouts
        meanwhile, BOTH mirroring clients ALSO answer the query locally:
        browser xterm (theme, window) · the user's real terminal (attach)
                              │
                isTerminalQueryResponse / createTerminalResponseStripper
                   suppress the duplicate before it reaches the PTY
```

Every suppressed query class sits in exactly one arm — **answered** (one answerer: the headless, or the pty-host itself for XTVERSION and the program-status check) or **uniformly silent** (zero answerers) — never in a state where a blocking TUI waits forever. That matrix is **data** here and is executed against a real headless (and, for the host-answered rows, a real program) by `kaval`'s device-query contract tests, so policy and implementation cannot drift.

## Modules (one per concern)

| Module | Owns | Consumers |
| --- | --- | --- |
| `responseFilter` | The query-reply grammars (CSI / OSC-colour / OSC 7501 check reply / DCS) + two suppression entry points: `isTerminalQueryResponse` (whole-payload, for xterm `onData` — one discrete event per call) and `createTerminalResponseStripper` (streaming, boundary-aware, for raw tty reads where replies split/coalesce). | browser `Terminal.tsx` · kaval-tui `attach` |
| `headlessReplies` | `shouldForwardHeadlessReply` — the server-side forward/drop policy for replies the headless mirror generates. | `kaval` |
| `deviceQueries` | `ANSWERED_DEVICE_QUERIES` / `SILENT_DEVICE_QUERIES` / `HOST_ANSWERED_DEVICE_QUERIES` (queries the pty-host answers itself with bytes fixed here, each with its exact `reply`; XTVERSION is answered by the pty-host too but its reply carries kaval's own name, so kaval pins it) — the matrix as data. | `kaval` contract tests |
| `programStatus` | The [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) (OSC 7501, revision 0.4): `PROGRAM_STATUS_STATES` / `PROGRAM_STATUS_KINDS` (the one list of each — the parse accepts them and the check's reply names them; kaval's wire writes its own, on its own version), `PROGRAM_STATUS_CHECK_REPLY` (the fixed answer to a program's `?` check), `parseProgramStatus` (one sequence → a check, a `set` or a `clear`, or nothing, per the protocol's pair, id, value and limit rules), and the records a terminal holds — `applyProgramStatusReport` (replace by id, `clear` with descendants, least-recently-updated out past 64), `onShellPrompt` (OSC 133 `A` drops `working`/`blocked`/`error`), `NO_PROGRAM_STATUS` (a full reset), `programStatusView` (`app` inherited from the nearest ancestor, as readers see it). A record holds `id`, `state`, `kind`, `app`, `progress` (0–100, beside `working`/`blocked` only) and `msg` (the program's one line, through `cleanProgramText`, cut at `PROGRAM_STATUS_MSG_MAX` = 240); `title` is checked, then dropped. Also its own subpath, `@kolu/terminal-protocol/programStatus`, for a reader compiled without Node types (`anyagent`). | `kaval` (per-terminal records) · padi · `anyagent` (the record type) |
| `programNotification` | "A program wants to notify" as ONE type, `ProgramNotification` (a bell, or a message with a cleaned title and optional body), read from the bell and three OSCs: `decodeOsc9` (ConEmu sub-commands `1;`–`12;`, e.g. `9;4` progress, say nothing), `decodeOsc777` (`notify;title;body…` only, `;` kept in the body), `reduceOsc99` (kitty's protocol as a reducer over bounded pending chunks: `i`/`d`/`e`/`p`, sanitized ids, base64 UTF-8, at most 8 ids × 4096 per field). `cleanProgramText` (no C0/DEL/C1, bidi or invisible format characters, whitespace collapsed, 80/240 code points). `admitProgramNotification`, the per-terminal limiter (burst 3, +1 per 10 s, a bell within 1 s of an admitted notification dropped). Pure: no clock, no terminal, nothing ever written back. | `kaval` |
| `bracketedPaste` | The `?2004` paste delimiters (`ESC [200~` / `ESC [201~`), and `createPasteTracker` — the one incremental matcher that follows them through a stream fed a unit at a time, markers split across reads included. | kaval-tui escape scanner · kolu-server paste injection · `submitInput` |
| `keyInput` | The named-key → bytes table (`NAMED_KEY_BYTES`), the Ctrl/Meta folds (`controlByte` / `metaByte`), and the one name/chord grammar over them (`encodeKey`, with its drift-guarded `ACCEPTED_KEY_NAMES` help vocabulary). | browser sticky modifiers · mobile key bar · kaval-tui `send --key` · kolu-mcp `lifecycle_sendInput` |
| `submitInput` | `createSubmitScanner(keys)` — whether a write to a terminal SUBMITS: one of the given keys (by name — the CALLER owns which keys submit; padi passes the agent registry's) typed unmodified outside a paste, never a pasted line or an Alt chord. Stateful across writes for the paste, per write for the Alt prefix; refuses a key that is not one code unit. | padi's input seam (an agent goes `prompted` the moment a prompt is submitted to it) |
| `snapshotReset` | `SNAPSHOT_TTY_RESET` — the reciprocal reset for every mode but origin mode that a replayed `@xterm/addon-serialize` snapshot can switch on, with a scroll region and an open hyperlink (OSC 8) included. Origin mode is left on: the next program that sets a scroll region and addresses rows absolutely draws in the wrong rows until `reset`. **Audit on every xterm/serialize bump.** | kaval-tui `attach` restore |

What deliberately does *not* live here: the ssh-style `~.` escape state machine (an attach-control concern, `kaval-tui/src/escape.ts` — it imports only the paste tracker), the OSC 7/2/633 *emission* hooks (`packages/integrations/pty` — coupled to shell-rc mechanics), and the key-input synthesis in the browser (UI-coupled).

## Invariants the package carries

- **One answerer or none.** A new suppressed class in `responseFilter` MUST land in one arm of `deviceQueries` (and thereby in the pty-host contract tests) before it ships — the failure mode is a TUI blocking forever on a query nobody answers.
- **OSC 52 (clipboard) is NOT suppressed**: only the browser can answer it; its reply must reach the PTY.
- **The program-status reply carries nothing from any report** — fixed bytes, always ended with `ESC \`. A report's `msg` leaves `parseProgramStatus` only cleaned, and is never written back to the program; its `title` never leaves at all.
- **staleKey participation.** This package is hashed into `kaval`'s build id (derived from kaval's `dependencies` closure in `default.nix`; the manifest edges are guarded by kaval's `buildId.closure.test.ts`): a protocol change here is observable daemon behaviour, so it must flip the daemon-staleness key.
- **Browser-safe by tree-shaking.** Tables and predicates are plain strings; the one byte-level member (the streaming stripper, `Buffer` in) is Node-side only and `sideEffects: false` keeps it out of the browser bundle.

Design history: the Phase 2 review trail on [juspay/kolu#1255](https://github.com/juspay/kolu/pull/1255) and the kolu-tui design note [`pty-daemon-tui`](../../docs/atlas/src/content/atlas/pty-daemon-tui.mdx).

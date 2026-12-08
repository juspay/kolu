/** Fixture builder for the Oh My Pi mock e2e tests.
 *
 *  Real `omp` records, for each terminal, WHICH session file it is writing —
 *  `<agent dir>/terminal-sessions/<tty id>` — and kolu finds the session by
 *  reading exactly that. So the mock has two halves, and both are pinned here to
 *  the real on-disk wire format (never imported from the producer: a wrong
 *  rename would then pass on both sides silently):
 *
 *   1. The **session transcript** — an append-only JSONL whose line 1 is omp's
 *      fixed 256-byte title slot and whose line 2 is the `session` header. It is
 *      written by the fake `omp` PROCESS, and only when that process is
 *      PROMPTED: real omp keeps a brand-new session in memory and materializes
 *      its JSONL at the first prompt, so a stand-in that wrote one at launch
 *      would be a terminal that can never be observed as an agent-with-no-
 *      transcript — the state presence exists to name. The bytes are STAGED by
 *      the scenario ({@link stageOmpPrompt}) and appended by the process when it
 *      reads a prompt line; transitions after that APPEND too (never rewrite —
 *      the append-robust watcher is the channel under test).
 *   2. The **breadcrumb** — written by the fake `omp` process ITSELF (see
 *      `ompMockPayload`), exactly as real omp writes it: omp derives the tty id
 *      from its own stdin, so the fixture must not guess it from the test
 *      process.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentLifecycleState } from "./agent-lifecycle.ts";
import { statusReports } from "./programStatus.ts";

const SESSION_ID = "01a0a0e3-1843-701b-bfde-c9c816e3e92f";

/** A SESSION ID OF ITS OWN FOR EACH FIXTURE. One scenario can hold several
 *  omp sessions at once — two roles in one worktree, and a work per column —
 *  and kolu binds a session to one terminal. A constant id made every later
 *  fixture look like the first one's session, so only the first terminal was
 *  ever read as an agent. The last group is a counter, so ids are unique
 *  within a process and the same from one run to the next. */
let sessionNumber = 0;
function nextSessionId(): string {
  sessionNumber += 1;
  const groups = SESSION_ID.split("-");
  groups[groups.length - 1] = sessionNumber
    .toString(16)
    .padStart(12, "0")
    .slice(-12);
  return groups.join("-");
}
const TITLE_SLOT_BYTES = 256;

export interface OmpFixture {
  transcriptPath: string;
  sessionId: string;
}

/** Encode a cwd to omp's session-directory key (`computeDefaultSessionDir` /
 *  `getDefaultSessionDirName`): home-relative under `$HOME` (`-code-proj`),
 *  `-tmp-` + relative under the temp root, else the legacy absolute form.
 *  Canonicalized (symlinks resolved) the way omp does it — which is why the
 *  `-tmp-` arm is the one a fixture under `mkdtemp` lands in.
 *
 *  This is the fixture's own approximation of a key omp computes inside its
 *  OWN process (from that process's `$HOME`/`$TMPDIR`, which the test process
 *  cannot read); here it is derived from the test process's roots. Nothing
 *  asserts on it: kolu never computes this key — the breadcrumb carries the
 *  session's ABSOLUTE path, which is the whole point of omp's anchor — so the
 *  fixture's only requirement is that the file land somewhere a real omp could
 *  have put it. */
export function ompSessionDirName(cwd: string): string {
  const canonical = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const canonicalCwd = canonical(cwd);
  const encode = (prefix: string, relative: string): string => {
    const encoded = relative.replace(/[/\\:]/g, "-");
    if (!encoded) return prefix;
    return prefix.endsWith("-")
      ? `${prefix}${encoded}`
      : `${prefix}-${encoded}`;
  };
  for (const [root, prefix] of [
    [canonical(os.homedir()), "-"],
    [canonical(os.tmpdir()), "-tmp"],
  ] as const) {
    const relative = path.relative(root, canonicalCwd);
    if (
      relative === "" ||
      (!relative.startsWith("..") && !path.isAbsolute(relative))
    ) {
      return encode(prefix, relative);
    }
  }
  return `--${canonicalCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** MINT A SESSION a real `omp` launched in `cwd` would write: a fresh id and
 *  transcript path on each call (a scenario can hold several sessions at
 *  once), plus the session id the filename carries. Nothing is created —
 *  the fake process writes the file when it is prompted. */
export function mintOmpTranscriptPath(opts: {
  ompDir: string;
  cwd: string;
}): OmpFixture {
  const dir = path.join(opts.ompDir, "sessions", ompSessionDirName(opts.cwd));
  const sessionId = nextSessionId();
  return {
    transcriptPath: path.join(
      dir,
      `2026-09-14T17-07-12-579Z_${sessionId}.jsonl`,
    ),
    sessionId,
  };
}

/** omp's line-1 title slot: one JSON object whose `pad` fills the fixed-width
 *  slot, exactly what omp writes (and rewrites in place) at the head of every
 *  session file. */
function titleSlot(title: string): string {
  const base = {
    type: "title",
    v: 1,
    title,
    source: "auto",
    updatedAt: "2026-09-14T17-07-12-579Z",
  };
  let pad = "";
  for (;;) {
    const rendered = JSON.stringify({ ...base, pad });
    const room = TITLE_SLOT_BYTES - 1 - Buffer.byteLength(rendered);
    if (room <= 0) return `${rendered}\n`;
    pad += " ".repeat(room);
  }
}

/** omp's `model_change` entry — note the field is `model` (pi's fork spells it
 *  `modelId`). */
function modelChange(): object {
  return {
    type: "model_change",
    id: "m1",
    parentId: null,
    timestamp: "2026-09-14T17:07:13.000Z",
    model: "deepseek-v4.1-flash",
  };
}

function userEntry(id: string): object {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-09-14T17:07:14.000Z",
    message: { role: "user", content: [{ type: "text", text: "mock prompt" }] },
  };
}

function assistantEntry(id: string, stopReason: string): object {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-09-14T17:07:15.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "mock reply" }],
      model: "deepseek-v4.1-flash",
      stopReason,
      usage: {
        input: 1200,
        output: 42,
        cacheRead: 3400,
        cacheWrite: 3,
        totalTokens: 4645,
        cost: { input: 0, output: 0, total: 0 },
      },
    },
  };
}

function toolResultEntry(id: string): object {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-09-14T17:07:16.000Z",
    message: {
      role: "toolResult",
      toolCallId: `bash:${id}`,
      content: [{ type: "text", text: "ok" }],
      isError: false,
    },
  };
}

/** The entry sequence that STARTS a transcript already in `state`. */
function initialLines(state: AgentLifecycleState): object[] {
  const header = {
    type: "session",
    version: 3,
    id: SESSION_ID,
    timestamp: "2026-09-14T17:07:12.579Z",
    cwd: "/irrelevant",
    title: "Run echo hello bash command",
    titleSource: "auto",
  };
  switch (state) {
    case "thinking":
      return [header, modelChange(), userEntry("u1")];
    case "tool_use":
      return [
        header,
        modelChange(),
        userEntry("u1"),
        assistantEntry("a1", "toolUse"),
      ];
    case "waiting":
      return [
        header,
        modelChange(),
        userEntry("u1"),
        assistantEntry("a1", "toolUse"),
        toolResultEntry("r1"),
        assistantEntry("a2", "stop"),
      ];
    case "awaiting_user":
      // The dialog is not in the transcript: while an approval gate or an
      // `ask` question is up, omp's tail still reads the in-flight tool call,
      // and omp reports the dialog itself. The file stays here.
      return [
        header,
        modelChange(),
        userEntry("u1"),
        assistantEntry("a1", "toolUse"),
      ];
  }
}

/** The appended entries moving a LIVE transcript INTO `state`. */
function transitionLines(state: AgentLifecycleState, n: number): object[] {
  switch (state) {
    case "thinking":
      return [userEntry(`u${n}`)];
    case "tool_use":
      return [userEntry(`u${n}`), assistantEntry(`a${n}`, "toolUse")];
    case "waiting":
      return [toolResultEntry(`r${n}`), assistantEntry(`a${n}b`, "stop")];
    case "awaiting_user":
      return [userEntry(`u${n}`), assistantEntry(`a${n}`, "toolUse")];
  }
}

/** STAGE the session file the fake `omp` will write when it is next prompted:
 *  the exact bytes a real omp materializes for a session already in `state`
 *  (title slot + the entry sequence), parked at `stagePath` for the process to
 *  append.
 *
 *  The scenario composes the JSON and the PROCESS performs the write, which is
 *  the division the real agent makes: a transcript appears because somebody
 *  prompted the agent, never because a test wanted one on disk. */
export function stageOmpPrompt(
  stagePath: string,
  state: AgentLifecycleState,
): void {
  fs.mkdirSync(path.dirname(stagePath), { recursive: true });
  fs.writeFileSync(
    stagePath,
    `${titleSlot("Run echo hello bash command")}${initialLines(state)
      .map((l) => JSON.stringify(l))
      .join("\n")}\n`,
  );
}

let transitionCounter = 0;

/** Move the live transcript into a new state by APPENDING entries — the honest
 *  production channel: no rewrite, no mtime-only nudge. */
export function updateOmpFixture(
  fixture: OmpFixture,
  state: AgentLifecycleState,
): void {
  transitionCounter += 1;
  const lines = transitionLines(state, transitionCounter);
  fs.appendFileSync(
    fixture.transcriptPath,
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
}

let todoCounter = 0;

/** Append a `todo` call and its result, as omp writes them: the result's
 *  `details.phases` carries the WHOLE list (one phase here, `done` tasks
 *  completed, the next one in progress), which is what kolu counts. */
export function appendOmpTodoList(
  fixture: OmpFixture,
  total: number,
  done: number,
): void {
  todoCounter += 1;
  const callId = `todo:${todoCounter}`;
  const tasks = Array.from({ length: total }, (_, i) => ({
    content: `Mock task ${i + 1}`,
    status: i < done ? "completed" : i === done ? "in_progress" : "pending",
  }));
  const call = {
    type: "message",
    id: `todo-call-${todoCounter}`,
    parentId: null,
    timestamp: "2026-09-14T17:07:17.000Z",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: callId,
          name: "todo",
          arguments: { op: "done", task: `Mock task ${done}` },
        },
      ],
      model: "deepseek-v4.1-flash",
      stopReason: "toolUse",
    },
  };
  const result = {
    type: "message",
    id: `todo-result-${todoCounter}`,
    parentId: null,
    timestamp: "2026-09-14T17:07:18.000Z",
    message: {
      role: "toolResult",
      toolCallId: callId,
      toolName: "todo",
      content: [
        {
          type: "text",
          text: `Overall: ${done}/${total} done, ${total - done} open.`,
        },
      ],
      details: {
        op: "done",
        phases: [{ name: "Tasks", tasks }],
        storage: "session",
      },
      isError: false,
    },
  };
  fs.appendFileSync(
    fixture.transcriptPath,
    `${JSON.stringify(call)}\n${JSON.stringify(result)}\n`,
  );
}

// The fake `omp` process's own output markers.
//
// None of them is ever typed or echoed: every caller writes the program to a
// file and runs only `<bin> <file>` — typed by omp_steps.ts, left in the
// fixture's relay by the conductor scenarios. So only the process's own
// `printf` can satisfy a wait on a marker. A marker that the shell's echo could
// satisfy is a start-guard that passes against a binary that never ran
// (dev/skills/e2e-testing).
/** Printed ONCE, after the crumb is on disk: the fake is up and resident. */
export const OMP_UP_MARKER = "omp-stand-in-is-up";
/** Printed with the words every time the fake is prompted — the proof a line
 *  typed by a person (or by `agent_say`) reached the agent's own stdin. */
export const OMP_HEARD_MARKER = "omp-stand-in-heard";
/** Printed as the loop breaks on `quit`, immediately before the process exits:
 *  the agent is leaving the foreground. A scenario that waits for it is waiting
 *  on the departure itself, not on a sleep. */
export const OMP_GONE_MARKER = "omp-stand-in-is-gone";

/** The status reports the fake can send, by the name a scenario types
 *  (`report <name>`). Bodies in the shape omp's own `run-status.ts` writes
 *  (`state=…:kind=…:app=omp:msg=…`); the message is invented. omp sends them
 *  without asking the terminal first. */
export const OMP_REPORTS = statusReports({
  "blocked-permission":
    "state=blocked:kind=permission:app=omp:msg=QXBwcm92ZSB0aGUgY29tbWFuZD8=",
  working: "state=working:app=omp",
});

/** The fake `omp` process's program, which callers write to a file and run as
 *  `<bin> <file>`: write the breadcrumb the way omp writes it (from its OWN
 *  tty), then stay resident — sending a status report, or MATERIALIZING ITS
 *  SESSION FILE when it is prompted.
 *
 *  Three things make this faithful rather than convenient:
 *
 *   - The crumb's NAME comes from `tty` inside the process — the same source
 *     `omp`'s `getTerminalId()` reads — so kolu's `/proc/<pid>/fd/0` derivation
 *     is tested against the real thunk, not against a guess made in the test
 *     process. (The path arithmetic is bash parameter expansion rather than a
 *     `sed` pipe: this payload runs under the fake binary, a bash copy.)
 *   - The crumb is written `fresh`, as omp writes a brand-new session's crumb
 *     before its JSONL materializes — and the JSONL stays ABSENT until this
 *     process reads a prompt line, which is when real omp writes it. Between
 *     the two, the terminal is an agent with no transcript: the `starting` /
 *     `fresh` presence padi publishes off the foreground alone.
 *   - The transcript the prompt lands is the bytes the scenario STAGED
 *     ({@link stageOmpPrompt}), appended by this process. Nothing in the test
 *     process writes that file.
 *
 *  The resident `read` loop is what lets a scenario have omp report a dialog
 *  mid-scenario (omp's own dialogs appear while the process holds the
 *  terminal), or print `fill-scrollback`'s 300 lines for a reader to scroll
 *  back through. Bash runs the program file itself, so `/proc/<pid>/comm`
 *  stays `omp`.
 *
 *  `bootPaint` gives the screen-still-being-drawn half of presence a WITNESS: a
 *  background painter writes a line a second until the scenario says `settle`,
 *  which holds padi's quiet window (EF2, ~5s) open — so `starting` is a state
 *  the scenario ENDS rather than one it races. The painter is a plain `&` job
 *  of this same non-interactive bash, so it shares the pty's foreground process
 *  group and `/proc/<pid>/comm` still reads `omp`. */
export function ompMockPayload(opts: {
  breadcrumbDir: string;
  transcriptPath: string;
  /** Where {@link stageOmpPrompt} parks the session file's bytes. */
  stagePath: string;
  /** Paint until this flag file appears (the `settle` verb touches it). */
  bootPaintUntil?: string;
}): string {
  const writeCrumb = String.raw`printf "%s\n%s\nfresh\n" "$PWD" "${opts.transcriptPath}" > "${opts.breadcrumbDir}/$t"`;
  // omp's `getTerminalId()`: the tty path with `/dev/` stripped and `/` → `-`.
  // Built by concatenation because the linter reads a literal `${` inside a
  // template string as a mistaken placeholder.
  const stripDevPrefix = "t=$" + "{t#/dev/}";
  const slashesToDashes = "t=$" + String.raw`{t//\//-}`;
  // THE FIRST PROMPT WRITES THE SESSION FILE, as omp's does — then the words
  // are echoed with the heard marker, so a scenario that waits on the echo is
  // waiting on a transcript that is already on disk.
  const onPrompt = [
    `if [ -f "${opts.stagePath}" ]`,
    `then cat "${opts.stagePath}" >> "${opts.transcriptPath}"`,
    `rm -f "${opts.stagePath}"`,
    "fi",
    String.raw`printf "%s %s\n" "${OMP_HEARD_MARKER}" "$ompcmd"`,
  ].join("; ");
  const boot = opts.bootPaintUntil;
  const cases = [
    ...OMP_REPORTS.verbs,
    `fill-scrollback) for i in {1..300}; do printf "omp-line %s\\n" "$i"; done ;;`,
    ...(boot === undefined ? [] : [`settle) touch "${boot}" ;;`]),
    "quit) break ;;",
    `*) ${onPrompt} ;;`,
  ].join(" ");
  return [
    `mkdir -p "${opts.breadcrumbDir}"`,
    `mkdir -p "${path.dirname(opts.transcriptPath)}"`,
    "t=$(tty)",
    stripDevPrefix,
    slashesToDashes,
    writeCrumb,
    String.raw`printf "\033]0;omp\007"`,
    String.raw`printf "%s\n" "${OMP_UP_MARKER}"`,
    // read loop rides on the same element rather than after a `;` bash would
    // refuse.
    `${
      boot === undefined
        ? ""
        : `( b=1; while [ ! -f "${boot}" ]; do printf "%s%s\\n" "omp-boot " "$b"; b=$((b+1)); sleep 1; done ) & `
    }while IFS= read -r ompcmd; do case "$ompcmd" in ${cases} esac; done`,
    ":",
    String.raw`printf "%s\n" "${OMP_GONE_MARKER}"`,
  ].join(" ; ");
}

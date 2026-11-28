/** Fixture builder for Antigravity CLI mock e2e tests.
 *
 *  Real `agy` keeps, under its app data directory:
 *    presence/<id>.lock — held OPEN by the `agy` process that has the
 *      conversation (the identity kolu reads from `/proc/<pid>/fd` on Linux)
 *    cache/last_conversations.json — folder → its last conversation, written
 *      when a conversation starts or is opened (what kolu reads where open
 *      files cannot be)
 *    brain/<id>/.system_generated/logs/transcript.jsonl — appended, one JSON
 *      object a line, the last line naming the state
 *  These helpers synthesize the transcript, and for a conversation that
 *  already exists its (empty) lock file; the fake `agy` process itself holds
 *  the lock, writes the cache and replaces a file in the top directory, as the
 *  real one does. Transitions are honest APPENDS — the append-robust watcher
 *  is the channel under test. Content is invented, in the shapes `agy` 1.5.19
 *  writes.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { shellQuoteArg as q } from "@kolu/shell-quote";
import type { AgentLifecycleState } from "./agent-lifecycle.ts";

/** Two invented conversations: the one a scenario runs, and the one a switch
 *  moves to. */
const CONVERSATION_IDS = {
  first: "00000000-0000-4000-8000-0000000000a9",
  second: "00000000-0000-4000-8000-0000000000b9",
} as const;

export type ConversationSlot = keyof typeof CONVERSATION_IDS;

export interface AntigravityFixture {
  conversationId: string;
  lockPath: string;
  cachePath: string;
  transcriptPath: string;
}

/** The on-disk layout, DUPLICATED from kolu-antigravity's `config.ts` on
 *  purpose: the fixture pins the real wire format — importing the producer
 *  would let a wrong path pass on both sides silently. */
export function antigravityFixturePaths(
  dir: string,
  slot: ConversationSlot = "first",
): AntigravityFixture {
  const id = CONVERSATION_IDS[slot];
  return {
    conversationId: id,
    lockPath: path.join(dir, "presence", `${id}.lock`),
    cachePath: path.join(dir, "cache", "last_conversations.json"),
    transcriptPath: path.join(
      dir,
      "brain",
      id,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    ),
  };
}

let step = 0;

function line(fields: object): object {
  step += 1;
  return {
    step_index: step,
    status: "DONE",
    created_at: "2026-01-01T09:00:00Z",
    ...fields,
  };
}

const user = (): object =>
  line({
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    content: "<USER_REQUEST>\nmock prompt\n</USER_REQUEST>",
  });

const answer = (toolCall: boolean): object =>
  line({
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    model: "mock-model",
    input_tokens: 1200,
    cache_read_tokens: 3400,
    output_tokens: 42,
    ...(toolCall
      ? {
          tool_calls: [
            { name: "run_command", args: { CommandLine: '"echo mock"' } },
          ],
        }
      : { content: "mock reply" }),
  });

const toolResult = (): object =>
  line({ source: "MODEL", type: "GENERIC", content: "mock" });

/** The lines moving a transcript INTO `state`. */
function linesInto(state: AgentLifecycleState): object[] {
  switch (state) {
    case "thinking":
      return [user()];
    case "tool_use":
      return [answer(true)];
    case "waiting":
      return [toolResult(), answer(false)];
    case "awaiting_user":
      // Never in the transcript — `agy` says so in its own status report
      // (OSC 7501) while the tool-calling answer is the last line.
      throw new Error(
        "antigravity has no awaiting_user line — only its status report says it",
      );
  }
}

function append(file: string, lines: object[]): void {
  fs.appendFileSync(
    file,
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
}

/** Write a fresh transcript already in `state`. The lock is the fake process's
 *  to create, or `existingLock` creates it now, empty, as a conversation that
 *  already exists has one. */
export function writeAntigravityTranscript(
  dir: string,
  state: AgentLifecycleState,
  opts: { slot?: ConversationSlot; existingLock?: boolean } = {},
): AntigravityFixture {
  const fixture = antigravityFixturePaths(dir, opts.slot);
  fs.mkdirSync(path.dirname(fixture.transcriptPath), { recursive: true });
  fs.mkdirSync(path.dirname(fixture.lockPath), { recursive: true });
  fs.writeFileSync(fixture.transcriptPath, "");
  if (opts.existingLock) fs.writeFileSync(fixture.lockPath, "");
  step = 0;
  const lines =
    state === "thinking"
      ? linesInto("thinking")
      : state === "tool_use"
        ? [user(), ...linesInto("tool_use")]
        : [user(), answer(true), ...linesInto(state)];
  append(fixture.transcriptPath, lines);
  return fixture;
}

/** Move the live transcript into a new state by APPENDING lines. */
export function updateAntigravityTranscript(
  fixture: AntigravityFixture,
  state: AgentLifecycleState,
): void {
  append(fixture.transcriptPath, linesInto(state));
}

/** A file the fake replaces in `agy`'s top directory. Invented name. */
function topFilePath(dir: string): string {
  return path.join(dir, "fake-summaries.bin");
}

/** Shell lines for the fake `agy` program, each doing one thing real `agy`
 *  was seen to do, against the fixture tree under `dir`. */
export const fakeAgy = {
  /** Wait until the scenario writes `file`. */
  waitFor: (file: string): string =>
    `while [ ! -e ${q(file)} ]; do sleep 0.1; done`,
  /** Create the lock and hold it open on fd 3 — a NEW conversation. */
  createAndHold: (lockPath: string): string => `exec 3>>${q(lockPath)}`,
  /** Hold an EXISTING lock on fd 3, creating and touching nothing. */
  openExisting: (lockPath: string): string => `exec 3<${q(lockPath)}`,
  /** Let go of whatever fd 3 holds. */
  release: "exec 3<&-",
  /** Name this folder's conversation in the directory cache: temp file, then
   *  rename, keyed by the physical working directory. */
  replaceCache: (cachePath: string, id: string): string[] => [
    `printf '{"%s":"%s"}\\n' "$(pwd -P)" ${q(id)} > ${q(`${cachePath}.tmp`)}`,
    `mv ${q(`${cachePath}.tmp`)} ${q(cachePath)}`,
  ],
  /** Replace a file in the top directory: temp file, then rename. */
  replaceTopFile: (dir: string): string[] => [
    `printf x > ${q(`${topFilePath(dir)}.tmp`)}`,
    `mv ${q(`${topFilePath(dir)}.tmp`)} ${q(topFilePath(dir))}`,
  ],
  /** Ask the terminal whether it takes Program Status reports (OSC 7501 ;
   *  ?), as `agy` does at start, and read the answer with the tty raw. Prints
   *  `ok` when the answer is the protocol's `?` reply; prints `failed` and
   *  exits when none comes within five seconds. */
  checkStatus: (ok: string, failed: string): string[] => [
    "stty raw -echo",
    "printf '\\033]7501;?\\007'",
    "reply=''",
    "IFS= read -r -s -t 5 -d '\\' reply",
    "stty sane",
    `case "$reply" in $'\\e]7501;?'*) echo ${q(ok)} ;; *) echo ${q(failed)} ; exit 1 ;; esac`,
  ],
  /** One status report, BEL-ended as `agy` sends them. */
  report: (pairs: string): string => `printf '\\033]7501;%s\\007' ${q(pairs)}`,
};

/** Remove every file a scenario made under `dir` but keep the directories:
 *  kolu watches `presence/`, `cache/` and the top directory once per process,
 *  and a deleted directory's watch stays dead. */
export function clearAntigravityFixture(dir: string): void {
  for (const slot of ["first", "second"] as const) {
    fs.rmSync(antigravityFixturePaths(dir, slot).lockPath, { force: true });
  }
  fs.rmSync(antigravityFixturePaths(dir).cachePath, { force: true });
  fs.rmSync(topFilePath(dir), { force: true });
  fs.rmSync(path.join(dir, "brain"), { recursive: true, force: true });
}

/**
 * The Program Status Protocol (OSC 7501, revision 0.4,
 * <https://www.superlogical.com/rex/docs/build/program-status>): a program
 * tells its terminal whether it is idle, working, done, blocked on the user,
 * or failed. Three pure pieces, kept apart:
 *
 *  - the REPLY kolu's terminal gives a program's support check — fixed bytes
 *    with nothing from any report in them (the device-query table lists it);
 *  - the PARSE of one sequence's text into a check, a report, or nothing;
 *  - the RECORDS a terminal holds, and the three events that change them (a
 *    report, a new shell prompt, a full reset).
 *
 * Nothing here knows a terminal, a clock, a file or an agent. kaval applies
 * it per terminal; an agent package decides what a record means for its own
 * state, and padi what it means for a program that is not an agent.
 *
 * Everything in a report is untrusted terminal output. Every value is checked
 * as the protocol demands, and a report that breaks a rule is discarded whole.
 * A record then keeps `id`, `state`, `kind`, `app`, `progress` and `msg`:
 *
 *  - `msg` is kept CLEANED — through {@link cleanProgramText}, the one cleaner
 *    a program's words pass before anyone shows them, cut to
 *    {@link PROGRAM_STATUS_MSG_MAX} code points. It is the program's one line,
 *    shown as plain text by whoever names whose it is; nothing reads meaning
 *    into it, and it is never written back to the program.
 *  - `progress` is kept only beside `working` or `blocked`, as the protocol
 *    says; any value that is not an integer from 0 to 100 is absent.
 *  - `title` is checked and DROPPED: no reader shows a record's label.
 */

import { cleanProgramText } from "./programNotification.ts";

/** The states a report may set (`clear` is an action, not a state) — the one
 *  list the parse accepts and the check's reply names. */
export const PROGRAM_STATUS_STATES = [
  "idle",
  "working",
  "done",
  "blocked",
  "error",
] as const;
export type ProgramStatusState = (typeof PROGRAM_STATUS_STATES)[number];

/** What a `blocked` record may be waiting for — the same one list. */
export const PROGRAM_STATUS_KINDS = ["permission", "question", "auth"] as const;
export type ProgramStatusKind = (typeof PROGRAM_STATUS_KINDS)[number];

/** One record, as a terminal holds it. `id` is `null` for the root record;
 *  `kind` only ever accompanies `blocked`; `app` is what the report said,
 *  before inheritance (see {@link programStatusView}); `progress` (0 to 100)
 *  only ever accompanies `working` or `blocked`; `msg` is the program's one
 *  line, already cleaned, never empty. */
export interface ProgramStatusRecord {
  readonly id: string | null;
  readonly state: ProgramStatusState;
  readonly kind: ProgramStatusKind | null;
  readonly app: string | null;
  readonly msg: string | null;
  readonly progress: number | null;
}

/** One parsed report: set a record (replacing the one with its id), or clear
 *  a record and every record beneath it (all records when `id` is `null`). */
export type ProgramStatusReport =
  | { readonly type: "set"; readonly record: ProgramStatusRecord }
  | { readonly type: "clear"; readonly id: string | null };

/** What one OSC 7501 sequence says: a support check, or a report. */
export type ProgramStatusMessage =
  | { readonly type: "check" }
  | ProgramStatusReport;

/** The OSC number. */
export const PROGRAM_STATUS_OSC = 7501;

/** kolu's reply to a program's support check: "A supporting terminal MUST
 *  reply with `?`. It MAY add `states` … and `kinds`". The bytes libghostty
 *  sends, always ended with `ESC \` (the terminal library kolu uses does not
 *  tell a handler how the check ended). Nothing from any report is in it, and
 *  it names exactly what the parse accepts. */
export const PROGRAM_STATUS_CHECK_REPLY = `\x1b]7501;?:states=${PROGRAM_STATUS_STATES.join(",")}:kinds=${PROGRAM_STATUS_KINDS.join(",")}\x1b\\`;

/** A terminal holds at most this many records; past it, the one updated least
 *  recently goes. The protocol requires at least 64. */
export const PROGRAM_STATUS_MAX_RECORDS = 64;

/** The longest `msg` a record keeps, in code points (a longer one is cut,
 *  ending with `…`). The protocol lets a terminal shorten it; this is one row's
 *  line, the same length a program's notification body keeps. */
export const PROGRAM_STATUS_MSG_MAX = 240;

const STATES: ReadonlySet<string> = new Set(PROGRAM_STATUS_STATES);
const KINDS: ReadonlySet<string> = new Set(PROGRAM_STATUS_KINDS);

const KEY = /^[a-z]+$/;
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/;
const SEGMENT = /^[A-Za-z0-9_.+-]{1,32}$/;
const APP = SEGMENT;
/** `progress`: an integer from 0 to 100, written plainly — no sign, no
 *  leading zero, no fraction. Anything else is treated as absent. */
const PROGRESS = /^(?:100|[1-9]?[0-9])$/;

/** Is `name` an `app` a report can carry (`[A-Za-z0-9_.+-]{1,32}`)? A name
 *  outside it can never match a record, so an agent that declared one would
 *  read nothing and claim nothing. */
export function isProgramStatusApp(name: string): boolean {
  return APP.test(name);
}

/** `OSC 7501 ;` and the longest terminator, around the text a handler sees. */
const SEQUENCE_OVERHEAD = "\x1b]7501;".length + "\x1b\\".length;
const MAX_SEQUENCE_BYTES = 4096;
const MAX_KEY_BYTES = 16;
const MAX_ID_BYTES = 128;
const MAX_ID_SEGMENTS = 8;
/** `[encoded, decoded]` byte limits for the free-text values. */
const TEXT_LIMITS: Readonly<Record<string, readonly [number, number]>> = {
  msg: [2732, 2048],
  title: [256, 192],
};

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });
const byteLength = (s: string): number => encoder.encode(s).length;

/** C0, DEL and C1 — never allowed in decoded `msg` or `title`. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The decoded text of a base64 free-text value, or `null` when it breaks a
 *  rule — over its limits, not base64, not UTF-8, or holding a control
 *  character — and the whole report must be discarded. */
function decodeText(
  value: string,
  [encoded, decoded]: readonly [number, number],
): string | null {
  if (value.length > encoded) return null;
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  if (binary.length > decoded) return null;
  let text: string;
  try {
    text = utf8.decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  return CONTROL.test(text) ? null : text;
}

/** An `id` value, or `undefined` when it does not fit the grammar (a report
 *  with such an id is ignored rather than falling back to the root record). */
function parseId(value: string): string | undefined {
  if (byteLength(value) > MAX_ID_BYTES) return undefined;
  const segments = value.split("/");
  if (segments.length > MAX_ID_SEGMENTS) return undefined;
  return segments.every((s) => SEGMENT.test(s)) ? value : undefined;
}

/** Parse the text of one OSC 7501 sequence (what follows `7501;`). Returns a
 *  check, a report, or `null` when the protocol says to ignore it or discard it
 *  whole. Every pair is checked before anything is returned. */
export function parseProgramStatus(text: string): ProgramStatusMessage | null {
  if (byteLength(text) + SEQUENCE_OVERHEAD > MAX_SEQUENCE_BYTES) return null;
  if (text.trim() === "?") return { type: "check" };
  const pairs = new Map<string, string>();
  for (const raw of text.split(":")) {
    const eq = raw.indexOf("=");
    if (eq === -1) continue; // malformed pair: skipped
    const key = raw.slice(0, eq).trim();
    const value = raw.slice(eq + 1).trim();
    if (byteLength(key) > MAX_KEY_BYTES) return null; // a limit: discarded whole
    if (!KEY.test(key) || !VALUE.test(value)) continue; // malformed pair
    pairs.set(key, value); // a repeated key: the last wins
  }
  const texts = new Map<string, string>();
  for (const [key, limits] of Object.entries(TEXT_LIMITS)) {
    const value = pairs.get(key);
    if (value === undefined) continue;
    const text = decodeText(value, limits);
    if (text === null) return null;
    texts.set(key, text);
  }
  const state = pairs.get("state");
  if (state === undefined || (state !== "clear" && !STATES.has(state)))
    return null;
  let id: string | null = null;
  const rawId = pairs.get("id");
  if (rawId !== undefined) {
    const parsed = parseId(rawId);
    if (parsed === undefined) return null;
    id = parsed;
  }
  if (state === "clear") return { type: "clear", id };
  const rawKind = pairs.get("kind");
  const kind =
    state === "blocked" && rawKind !== undefined && KINDS.has(rawKind)
      ? (rawKind as ProgramStatusKind)
      : null;
  const rawApp = pairs.get("app");
  const app = rawApp !== undefined && APP.test(rawApp) ? rawApp : null;
  const rawProgress = pairs.get("progress");
  const progress =
    (state === "working" || state === "blocked") &&
    rawProgress !== undefined &&
    PROGRESS.test(rawProgress)
      ? Number(rawProgress)
      : null;
  const rawMsg = texts.get("msg");
  const msg =
    rawMsg === undefined
      ? null
      : cleanProgramText(rawMsg, PROGRAM_STATUS_MSG_MAX) || null;
  return {
    type: "set",
    record: {
      id,
      state: state as ProgramStatusState,
      kind,
      app,
      msg,
      progress,
    },
  };
}

/** No records — a new terminal, and what a full reset (RIS) leaves. */
export const NO_PROGRAM_STATUS: readonly ProgramStatusRecord[] = [];

/** True when `id` is `ancestor` or beneath it. The root (`null`) is above
 *  every record. */
function isAtOrBelow(id: string | null, ancestor: string | null): boolean {
  if (ancestor === null) return true;
  return id !== null && (id === ancestor || id.startsWith(`${ancestor}/`));
}

/** Apply one report. Records are kept least recently updated first: a report
 *  replaces its record whole and moves it to the end; a new record past the cap
 *  pushes out the first. `clear` removes its record and every record beneath
 *  it, or every record when it has no `id`. */
export function applyProgramStatusReport(
  records: readonly ProgramStatusRecord[],
  report: ProgramStatusReport,
): readonly ProgramStatusRecord[] {
  if (report.type === "clear")
    return records.filter((r) => !isAtOrBelow(r.id, report.id));
  const { record } = report;
  const others = records.filter((r) => r.id !== record.id);
  const kept =
    others.length >= PROGRAM_STATUS_MAX_RECORDS
      ? others.slice(others.length - PROGRAM_STATUS_MAX_RECORDS + 1)
      : others;
  return [...kept, record];
}

/** A new shell prompt (OSC 133 `A`): the shell is back, so `working`,
 *  `blocked` and `error` records go — the protocol requires the first two;
 *  `error` goes too: a failed report reads as needing the person, and once
 *  the shell is back the program that failed is no longer running, so there is
 *  nothing left in the terminal for the person to act on. `idle` and `done`
 *  stay: they ask nothing of anyone. */
export function onShellPrompt(
  records: readonly ProgramStatusRecord[],
): readonly ProgramStatusRecord[] {
  return records.filter((r) => r.state === "idle" || r.state === "done");
}

/** The records as a reader sees them: a record with no `app` takes its nearest
 *  ancestor's ("A record without `app` takes it from its nearest ancestor that
 *  has one"). Order is kept. */
export function programStatusView(
  records: readonly ProgramStatusRecord[],
): readonly ProgramStatusRecord[] {
  const appOf = new Map(records.map((r) => [r.id, r.app]));
  const inherited = (id: string | null): string | null => {
    let at = id;
    while (at !== null) {
      const slash = at.lastIndexOf("/");
      at = slash === -1 ? null : at.slice(0, slash);
      const app = appOf.get(at);
      if (app) return app;
    }
    return null;
  };
  return records.map((r) =>
    r.app !== null || r.id === null ? r : { ...r, app: inherited(r.id) },
  );
}

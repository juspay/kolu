/**
 * "A program wants to notify" — the four ways a program in a terminal asks for
 * the person's attention, read into ONE meaning.
 *
 *  - The bell (`BEL`, `\a`) outside any sequence.
 *  - OSC 9 (iTerm2, ConEmu): `OSC 9 ; <message> ST`. A payload that starts with
 *    a ConEmu sub-command number (`1;` to `12;`, or the bare number) is not a
 *    message — `9;4` is a progress report — and says nothing here.
 *  - OSC 777 (rxvt-unicode): `OSC 777 ; notify ; <title> ; <body> ST`. Only
 *    the `notify` verb; the body is everything after the title, `;` and all.
 *  - OSC 99 (kitty): `OSC 99 ; <metadata> ; <payload> ST`, where a notification
 *    may arrive in chunks under an identifier. Decoded by a reducer over a
 *    small, bounded pending state.
 *
 * Every word a program sends is cleaned before it is kept: no control,
 * direction-flipping or invisible characters, whitespace collapsed, cut to a
 * short length. The words stay the program's — whoever shows them says whose
 * they are — and none of them is ever written back to the program.
 *
 * The per-terminal limiter ({@link admitProgramNotification}) caps how many
 * get through. Pure: no clock (the caller passes `now`), no terminal.
 */

/** One request for attention: a bare bell, or a message with a title (never
 *  empty after cleaning) and an optional body. */
export type ProgramNotification =
  | { readonly type: "bell" }
  | {
      readonly type: "message";
      readonly title: string;
      readonly body: string | null;
    };

/** The bell. */
export const PROGRAM_BELL: ProgramNotification = { type: "bell" };

/** The OSC numbers that carry a notification. */
export const PROGRAM_NOTIFICATION_OSC = {
  /** iTerm2 / ConEmu. */
  iterm: 9,
  /** kitty. */
  kitty: 99,
  /** rxvt-unicode. */
  rxvt: 777,
} as const;

/** Longest title kept, in code points (the cut one ends with `…`). */
export const PROGRAM_NOTIFICATION_TITLE_MAX = 80;
/** Longest body kept, in code points. */
export const PROGRAM_NOTIFICATION_BODY_MAX = 240;
/** A sequence longer than this (in UTF-16 code units, what a handler sees) is
 *  ignored whole, before any parsing. */
export const PROGRAM_NOTIFICATION_MAX_SEQUENCE = 8192;

/** C0, DEL, C1, and the bidirectional and invisible format characters that
 *  could make the shown text read differently from what it is: ALM (U+061C),
 *  zero-width space through RLM (U+200B–200F), the embeddings and overrides
 *  (U+202A–202E), word joiner (U+2060), the isolates (U+2066–2069) and the
 *  byte-order mark (U+FEFF). */
const DROPPED =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;
/** The C0 whitespace that separates words — read as a space, not dropped, so
 *  `one\ntwo` stays two words. */
const C0_SPACE = /[\t\n\v\f\r]/g;

/** Clean a program's words for display: separators become spaces, the
 *  characters in {@link DROPPED} go, whitespace runs collapse to one space,
 *  the ends are trimmed, and text past `max` code points is cut to `max`
 *  with a trailing `…`. */
export function cleanProgramText(text: string, max: number): string {
  const clean = text
    .replace(C0_SPACE, " ")
    .replace(DROPPED, "")
    .replace(/\s+/gu, " ")
    .trim();
  const points = Array.from(clean);
  if (points.length <= max) return clean;
  return `${points
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** A message from raw words, or `null` when nothing is left to say. With no
 *  title, the body is the title. */
function message(
  rawTitle: string,
  rawBody: string | null,
): ProgramNotification | null {
  const title = cleanProgramText(rawTitle, PROGRAM_NOTIFICATION_TITLE_MAX);
  const body =
    rawBody === null
      ? ""
      : cleanProgramText(rawBody, PROGRAM_NOTIFICATION_BODY_MAX);
  if (title !== "")
    return { type: "message", title, body: body === "" ? null : body };
  if (body === "" || rawBody === null) return null;
  return {
    type: "message",
    title: cleanProgramText(rawBody, PROGRAM_NOTIFICATION_TITLE_MAX),
    body: null,
  };
}

const tooLong = (data: string): boolean =>
  data.length > PROGRAM_NOTIFICATION_MAX_SEQUENCE;

/** A ConEmu sub-command (`9;1` … `9;12`, bare or followed by `;`). */
const CONEMU_SUBCOMMAND = /^(?:[1-9]|1[0-2])(?:;|$)/;

/** OSC 9: the whole payload is the title. */
export function decodeOsc9(data: string): ProgramNotification | null {
  if (tooLong(data) || CONEMU_SUBCOMMAND.test(data)) return null;
  return message(data, null);
}

const RXVT_NOTIFY = "notify;";

/** OSC 777: `notify;<title>;<body…>`. Any other verb says nothing. */
export function decodeOsc777(data: string): ProgramNotification | null {
  if (tooLong(data) || !data.startsWith(RXVT_NOTIFY)) return null;
  const rest = data.slice(RXVT_NOTIFY.length);
  const split = rest.indexOf(";");
  return split < 0
    ? message(rest, null)
    : message(rest.slice(0, split), rest.slice(split + 1));
}

// ─── OSC 99 (kitty) ──────────────────────────────────────────────────────────

/** One notification still arriving in chunks (`d=0`), by identifier. `""` is
 *  the identifier of a notification sent without one. */
interface Osc99Chunks {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

/** The OSC 99 notifications still arriving in chunks, least recently
 *  updated first. Bounded: {@link OSC99_MAX_PENDING} identifiers, each field
 *  {@link OSC99_MAX_FIELD} long. */
export type Osc99Pending = readonly Osc99Chunks[];

/** Nothing arriving — a new terminal, and what a full reset (RIS) leaves. */
export const NO_OSC99_PENDING: Osc99Pending = [];

/** At most this many identifiers wait for their last chunk; past it, the one
 *  updated least recently is dropped. */
export const OSC99_MAX_PENDING = 8;
/** A pending title or body keeps at most this many UTF-16 code units. */
export const OSC99_MAX_FIELD = 4096;

/** The identifier alphabet kitty's spec gives, and a length bound. A sequence
 *  whose identifier does not fit is ignored. */
const OSC99_ID = /^[A-Za-z0-9_+.-]{1,64}$/;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Base64 → UTF-8 text, or `null` when either step fails. */
function decodeBase64Utf8(payload: string): string | null {
  try {
    const binary = atob(payload);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** The result of feeding one OSC 99 sequence: the next pending state, and the
 *  notification it completed, if any. */
export interface Osc99Step {
  readonly pending: Osc99Pending;
  readonly notification: ProgramNotification | null;
}

/** Feed one OSC 99 sequence (what follows `99;`). Metadata is `k=v` pairs
 *  split on `:`; the keys read are `i` (identifier), `d` (`0` holds the
 *  notification open; anything else completes it), `e` (`1`: the payload is
 *  base64 UTF-8) and `p` (which field the payload adds to: `title`, the
 *  default, or `body`). A payload that fails to decode drops its whole
 *  notification. */
export function reduceOsc99(pending: Osc99Pending, data: string): Osc99Step {
  const unchanged: Osc99Step = { pending, notification: null };
  if (tooLong(data)) return unchanged;
  const split = data.indexOf(";");
  const metadata = split < 0 ? data : data.slice(0, split);
  const payload = split < 0 ? "" : data.slice(split + 1);

  let id = "";
  let done = true;
  let base64 = false;
  let field = "title";
  for (const pair of metadata === "" ? [] : metadata.split(":")) {
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const value = eq < 0 ? "" : pair.slice(eq + 1);
    if (key === "i") {
      if (!OSC99_ID.test(value)) return unchanged;
      id = value;
    } else if (key === "d") done = value !== "0";
    else if (key === "e") base64 = value === "1";
    else if (key === "p") field = value;
  }

  const others = pending.filter((c) => c.id !== id);
  const current = pending.find((c) => c.id === id) ?? {
    id,
    title: "",
    body: "",
  };

  let next = current;
  // Only `title` and `body` add text. Every other `p` (an icon, buttons, a
  // close or liveness request, a capability query `?`) adds none and gets no
  // reply, ever — but its `d` still completes the identifier.
  if ((field === "title" || field === "body") && payload !== "") {
    const text = base64 ? decodeBase64Utf8(payload) : payload;
    if (text === null) return { pending: others, notification: null };
    next =
      field === "title"
        ? {
            ...current,
            title: (current.title + text).slice(0, OSC99_MAX_FIELD),
          }
        : { ...current, body: (current.body + text).slice(0, OSC99_MAX_FIELD) };
  }

  if (done)
    return {
      pending: others,
      notification: message(next.title, next.body === "" ? null : next.body),
    };
  const kept = [...others, next];
  return {
    pending: kept.slice(Math.max(0, kept.length - OSC99_MAX_PENDING)),
    notification: null,
  };
}

// ─── The per-terminal limiter ────────────────────────────────────────────────

/** How many notifications may pass back to back. */
export const PROGRAM_NOTIFICATION_BURST = 3;
/** One more may pass per this many milliseconds, up to the burst. */
export const PROGRAM_NOTIFICATION_REFILL_MS = 10_000;
/** A bell this soon after any admitted notification is dropped: a program
 *  that sends a message and then `\a` would otherwise replace its message's
 *  popup with a blank one. */
export const PROGRAM_BELL_QUIET_MS = 1_000;

/** One terminal's limiter state: a token bucket, and when the last
 *  notification was let through. */
export interface ProgramNotificationBudget {
  readonly tokens: number;
  /** When the bucket last earned a token (or was last full). */
  readonly refilledAt: number;
  readonly lastAdmittedAt: number | null;
}

/** A full bucket — a new terminal. */
export const FULL_PROGRAM_NOTIFICATION_BUDGET: ProgramNotificationBudget = {
  tokens: PROGRAM_NOTIFICATION_BURST,
  refilledAt: 0,
  lastAdmittedAt: null,
};

function refill(
  budget: ProgramNotificationBudget,
  now: number,
): ProgramNotificationBudget {
  if (budget.tokens >= PROGRAM_NOTIFICATION_BURST)
    return { ...budget, refilledAt: now };
  const earned = Math.floor(
    (now - budget.refilledAt) / PROGRAM_NOTIFICATION_REFILL_MS,
  );
  if (earned <= 0) return budget;
  const tokens = Math.min(PROGRAM_NOTIFICATION_BURST, budget.tokens + earned);
  return {
    ...budget,
    tokens,
    refilledAt:
      tokens >= PROGRAM_NOTIFICATION_BURST
        ? now
        : budget.refilledAt + earned * PROGRAM_NOTIFICATION_REFILL_MS,
  };
}

/** Decide whether `notification`, arriving at `now`, gets through. A dropped
 *  notification is gone: nothing is queued. */
export function admitProgramNotification(
  budget: ProgramNotificationBudget,
  now: number,
  notification: ProgramNotification,
): { budget: ProgramNotificationBudget; admitted: boolean } {
  const filled = refill(budget, now);
  const quietBell =
    notification.type === "bell" &&
    filled.lastAdmittedAt !== null &&
    now - filled.lastAdmittedAt < PROGRAM_BELL_QUIET_MS;
  if (quietBell || filled.tokens < 1)
    return { budget: filled, admitted: false };
  return {
    budget: { ...filled, tokens: filled.tokens - 1, lastAdmittedAt: now },
    admitted: true,
  };
}

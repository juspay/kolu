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

/** Every character that shows nothing or changes how the rest reads, by
 *  Unicode's own sets rather than a hand-kept list: controls (`Cc`: C0, DEL,
 *  C1), format characters (`Cf`: the bidi embeddings, overrides, isolates and
 *  marks, zero-width characters, the soft hyphen, tag characters, interlinear
 *  annotation marks, the byte-order mark), and every default-ignorable code
 *  point (variation selectors, the Hangul fillers, and the rest). */
const DROPPED = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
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

/** One chunk of a field, as it arrived: the payload still encoded when `e=1`
 *  said so. Decoding waits for the notification to complete, because kitty's
 *  protocol lets a program split a field after encoding it — across a base64
 *  quad, or between the bytes of one character. */
interface Osc99Segment {
  readonly base64: boolean;
  readonly text: string;
}

/** A field's chunks so far, and whether it is FULL: a chunk reached the limit,
 *  so the field kept what fit of it and takes nothing more. */
interface Osc99Field {
  readonly segments: readonly Osc99Segment[];
  readonly full: boolean;
}

const EMPTY_FIELD: Osc99Field = { segments: [], full: false };

/** One notification still arriving in chunks (`d=0`), by identifier. `""` is
 *  the identifier of a notification sent without one. */
interface Osc99Chunks {
  readonly id: string;
  readonly title: Osc99Field;
  readonly body: Osc99Field;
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
/** A pending title or body holds at most this many UTF-16 code units of the
 *  payload as it ARRIVED (base64 still encoded). A field that reaches it keeps
 *  its beginning, the chunk that reached it cut to fit, and takes nothing
 *  more; it is then decoded up to its last whole base64 group and its last
 *  whole character. A limit cuts: it never drops the notification, and never
 *  joins words the program did not send together. */
export const OSC99_MAX_FIELD = 4096;

/** The identifier alphabet kitty's spec gives, and a length bound. A sequence
 *  whose identifier does not fit is ignored. */
const OSC99_ID = /^[A-Za-z0-9_+.-]{1,64}$/;

/** The three kinds of `p` value. TEXT adds to a field. A PART of a
 *  notification that is not text (`icon`, `buttons`, and any value kolu does
 *  not know, which the spec says to ignore) adds nothing, but its `d` still
 *  counts. A REQUEST is not a part at all: `close` drops what is held for its
 *  identifier (and does nothing without an `i`, as the spec says), `alive`
 *  and `?` change nothing. No request yields a notification, and none is
 *  ever answered. */
type Osc99Kind = "text" | "part" | "close" | "inert";

function osc99Kind(p: string): Osc99Kind {
  if (p === "title" || p === "body") return "text";
  if (p === "close") return "close";
  if (p === "alive" || p === "?") return "inert";
  return "part";
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

/** Byte arrays end to end. */
function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Base64 that may span chunk seams, with or without padding — each chunk
 *  padded on its own, too — into bytes. Throws on anything that is not
 *  base64. */
function base64Bytes(text: string): Uint8Array {
  // A padded run ends one complete unit; what follows starts the next. The
  // last run may be unpadded, which `atob` accepts.
  const units = text.match(/[^=]+=*/g) ?? [];
  return concatBytes(
    units.map((unit) => Uint8Array.from(atob(unit), (c) => c.charCodeAt(0))),
  );
}

/** The base64 a limit cut, up to its last whole group. The cut may fall
 *  inside a group, or between the two `=` of its padding: a padding left
 *  dangling is part of the cut too, so it goes with the partial group it
 *  belonged to. A group whose padding is whole stays. */
function wholeGroups(text: string): string {
  // The trailing `=` run, counted by a scan from the end: a regex anchored at
  // `$` would backtrack over every `=` run in a program-supplied string.
  let end = text.length;
  while (end > 0 && text[end - 1] === "=") end--;
  const unpadded = text.slice(0, end);
  const padding = text.length - end;
  const last = unpadded.length - (unpadded.lastIndexOf("=") + 1);
  if (padding > 0 && (last + padding) % 4 === 0) return text;
  return unpadded.slice(0, unpadded.length - (last % 4));
}

/** `bytes` without a last character cut short: a lead byte whose
 *  continuation bytes did not all arrive. Anything else is left for the
 *  decoder to judge. */
function withoutCutCharacter(bytes: Uint8Array): Uint8Array {
  let lead = bytes.length - 1;
  while (
    lead >= 0 &&
    lead > bytes.length - 4 &&
    ((bytes[lead] ?? 0) & 0xc0) === 0x80
  )
    lead--;
  if (lead < 0) return bytes;
  const b = bytes[lead] ?? 0;
  const length = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
  return bytes.length - lead < length ? bytes.subarray(0, lead) : bytes;
}

/** A completed field as text: consecutive chunks of one encoding joined
 *  first (so base64 decodes across its seams), then the whole field decoded
 *  as UTF-8 at once. A FULL field ends where the limit cut it, so its last
 *  base64 group and its last character may be partial: those are dropped.
 *  `null` when the base64 or the UTF-8 is bad. */
function decodeField({ segments, full }: Osc99Field): string | null {
  try {
    const runs: Uint8Array[] = [];
    let i = 0;
    while (i < segments.length) {
      const base64 = segments[i]?.base64 ?? false;
      let text = "";
      while (i < segments.length && segments[i]?.base64 === base64) {
        text += segments[i]?.text ?? "";
        i++;
      }
      // Only the last run of a full field can have been cut.
      if (base64 && full && i === segments.length) text = wholeGroups(text);
      runs.push(base64 ? base64Bytes(text) : encoder.encode(text));
    }
    const bytes = concatBytes(runs);
    return utf8.decode(full ? withoutCutCharacter(bytes) : bytes);
  } catch {
    return null;
  }
}

/** `field` with `payload` added — or, when it does not fit, the part that
 *  does, and the field full. A full field takes nothing more. */
function grow(field: Osc99Field, base64: boolean, payload: string): Osc99Field {
  if (field.full) return field;
  const room =
    OSC99_MAX_FIELD - field.segments.reduce((n, s) => n + s.text.length, 0);
  if (payload.length <= room)
    return {
      segments: [...field.segments, { base64, text: payload }],
      full: false,
    };
  let kept = payload.slice(0, room);
  // Never keep half of a surrogate pair.
  if (/[\ud800-\udbff]$/.test(kept)) kept = kept.slice(0, -1);
  return {
    segments:
      kept === ""
        ? field.segments
        : [...field.segments, { base64, text: kept }],
    full: true,
  };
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
 *  base64) and `p` (see {@link Osc99Kind}; `title` when absent). Fields are
 *  decoded when the notification completes; a bad one drops it whole. */
export function reduceOsc99(pending: Osc99Pending, data: string): Osc99Step {
  const unchanged: Osc99Step = { pending, notification: null };
  if (tooLong(data)) return unchanged;
  const split = data.indexOf(";");
  const metadata = split < 0 ? data : data.slice(0, split);
  const payload = split < 0 ? "" : data.slice(split + 1);

  let id = "";
  let named = false;
  let done = true;
  let base64 = false;
  let p = "title";
  for (const pair of metadata === "" ? [] : metadata.split(":")) {
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const value = eq < 0 ? "" : pair.slice(eq + 1);
    if (key === "i") {
      if (!OSC99_ID.test(value)) return unchanged;
      id = value;
      named = true;
    } else if (key === "d") done = value !== "0";
    else if (key === "e") base64 = value === "1";
    else if (key === "p") p = value;
  }

  const kind = osc99Kind(p);
  if (kind === "inert") return unchanged;
  // `close` names what it closes; without an `i` it is a no-op.
  if (kind === "close" && !named) return unchanged;
  const others = pending.filter((c) => c.id !== id);
  if (kind === "close") return { pending: others, notification: null };

  const current = pending.find((c) => c.id === id) ?? {
    id,
    title: EMPTY_FIELD,
    body: EMPTY_FIELD,
  };
  let next = current;
  if (kind === "text" && payload !== "") {
    next =
      p === "title"
        ? { ...current, title: grow(current.title, base64, payload) }
        : { ...current, body: grow(current.body, base64, payload) };
  }

  if (done) {
    const title = decodeField(next.title);
    const body = decodeField(next.body);
    return {
      pending: others,
      notification:
        title === null || body === null
          ? null
          : message(title, body === "" ? null : body),
    };
  }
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

/** One take from a terminal's bucket at `now`: through, with the bucket after
 *  the take, or held, with the bucket refilled to `now` and the instant the
 *  next token is earned. The ONE bucket rule: the notification limiter below
 *  spends it, and so does padi's gate on a program's state entering "needs
 *  you" or "finished" (each such entry rings, as a notification does). */
export type ProgramTokenTake =
  | { readonly admitted: true; readonly budget: ProgramNotificationBudget }
  | {
      readonly admitted: false;
      readonly budget: ProgramNotificationBudget;
      readonly nextAt: number;
    };

/** Take one token at `now` — see {@link ProgramTokenTake}. */
export function takeProgramToken(
  budget: ProgramNotificationBudget,
  now: number,
): ProgramTokenTake {
  const filled = refill(budget, now);
  if (filled.tokens < 1)
    return {
      admitted: false,
      budget: filled,
      nextAt: filled.refilledAt + PROGRAM_NOTIFICATION_REFILL_MS,
    };
  return {
    admitted: true,
    budget: { ...filled, tokens: filled.tokens - 1, lastAdmittedAt: now },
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
  if (quietBell) return { budget: filled, admitted: false };
  const take = takeProgramToken(filled, now);
  return { budget: take.budget, admitted: take.admitted };
}

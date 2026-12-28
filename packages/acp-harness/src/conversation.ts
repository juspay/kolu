/**
 * THE CONVERSATION: one session at a time, its turns, its rows and its state.
 *
 * The protocol is `@kolu/acp-client`'s: it owns the process, the handshake,
 * which session is open, the questions on the wire, the sign-in attempt and
 * the reading of every frame, and it says what the agent said through one
 * closed union of events. What is HERE is everything a conversation is made of
 * on top of that — which session is opened or resumed and what the transcript
 * does about it, the turns in flight, steering, the rows a person
 * reads, and the state a panel is a view of. A caller gets something it can
 * prompt, cancel, answer, sign in and stop, plus the rows and the state
 * through the one callback it gave at construction.
 *
 * NO PRODUCT IS NAMED HERE, and that is the whole shape of this door. Two
 * products run this file — kolu's Conductor and olai's chat panel — and every
 * fact that is one of theirs rather than the protocol's arrives as an option
 * or as the row content a verb is handed: what a tool call is READ as, what a
 * person's message carries, what a turn this end starts is drawn as, and the
 * three rules below. A product's word in this file is the defect.
 *
 * The three rules that are the PRODUCT'S rather than the protocol's, each a
 * named policy with both arms implemented here:
 *
 *   - **what a new session does to the transcript** ({@link
 *     HarnessOptions.whenNewSession}): a break drawn across one transcript, or
 *     the rows wiped.
 *   - **what a conversation the agent cannot come back to does** ({@link
 *     HarnessOptions.whenLoadRefused}): open a fresh one and say so, or report
 *     the refusal and open nothing. The client refuses the load either way;
 *     what it COSTS is a transcript the product owns, so the product decides.
 *   - **what a replay's frames do** ({@link HarnessOptions.whenReplayed}):
 *     `session/load` re-emits every message of the conversation before it
 *     answers, and a product that already holds those rows in a richer form
 *     drops them. A product that holds nothing keeps them. What the same
 *     stream says about the session AS IT STANDS is kept either way, because
 *     nobody else knows it.
 *
 * ... and **an attachment is a content block, with the caps**, which is not a
 * policy because both products agree: what a file becomes on the wire, what
 * the agent said it can take, and the two sentences that refuse one that is
 * too big are decisions about a person's message and are made here.
 *
 * TWO QUEUES, AND ONLY ONE OF THEM IS OURS. A message sent while a turn of the
 * SAME opener is running is a plain prompt, busy or idle, and the agent holds
 * it behind the turn it is working on — that queue is the AGENT'S, and nothing
 * is held on this side. A turn of the OTHER opener waits HERE instead,
 * unsent, until every turn ahead of it has ended and that ending has been
 * reported to the end that started it ({@link ./turns.ts}): an agent that takes
 * it up the moment it is free is one working for that end before the end has
 * heard anything. The row's own *queued* mark says either thing, because
 * either is "next in line, and not being worked on yet". It comes off only on
 * evidence that the agent took the message up, so a cancel that ends the
 * message while it still says so marks it `cancelled`: nothing ran it.
 */

import { readFile } from "node:fs/promises";
import {
  type Agent,
  type AgentEvent,
  AgentGone,
  AnswerRefused,
  type ContentBlock,
  type Handed,
  make,
  type Memory,
  type Models,
  type Probe,
  type SignedIn,
  type StopReason,
  type Stored,
} from "@kolu/acp-client";
import type { Activity, Adapter, Leg } from "@kolu/acp/engine";
import type {
  AskAnswer,
  AuthMethod,
  AuthStatus,
  Command,
  Model,
  Phase,
  PlanStep,
  Server,
  Setting,
  SignIn,
  SignInReason,
  SigningIn,
  TerminalView,
  Usage,
  Watching,
} from "@kolu/acp/wire";
import { Effect, Logger, References } from "effect";
import {
  type AnyRow,
  type Change,
  plus,
  type RowContent,
  type RowPatch,
  says,
  Transcript,
  type TranscriptOptions,
  toolKey,
} from "./transcript.ts";
import { type Opener, type Turn, Turns } from "./turns.ts";

/** WHAT A TURN PUTS ON THE WIRE: the body — the caller's words with whatever
 *  this end composes above them — and the blocks.
 *
 *  It rides the TURN ({@link Turn.payload}), because a turn that waits here is
 *  one the agent has not been given: its words have to wait somewhere, and the
 *  ticket is the one thing that outlives the call that started it. A cancel
 *  reaches a turn through the agent rather than through a handle here, so this
 *  is the whole of what the payload holds. */
interface Sending {
  readonly body: string;
  readonly blocks: ReadonlyArray<ContentBlock>;
}

// ── what a caller hands over, and what it gets back ────────────────────

/**
 * NOTHING WAS ASKED OF ANYTHING, or nothing came back. `why` is a whole
 * sentence and nothing composes around it.
 *
 * The product's half of the client's own three-way reading
 * (`@kolu/acp-client`'s `Gone`): an `unreachable` and an `unanswered` are both
 * this, because what a caller does about either is the same — nothing was
 * delivered that this end can see, and the row says so.
 */
export class HarnessUnavailable extends Error {
  readonly why: string;
  constructor(why: string) {
    super(why);
    this.name = "HarnessUnavailable";
    this.why = why;
  }
}

/** A REFUSAL, with the agent demonstrably there — or this end's own no, on the
 *  one path where an answer never reaches the wire. `signIn` is whether a
 *  signature could fix it, which the client reads off the protocol's own code
 *  and the agent's own data, never off its prose. */
export class HarnessRefused extends Error {
  readonly why: string;
  readonly signIn: SignInReason | "no";
  /** ... and whether what was asked for is SIMPLY NOT THERE — ACP's `-32002`
   *  answered to a `session/load` of an id this engine's store has no record
   *  of, read off the code by the client. A closed value rather than prose,
   *  because the sentence around it is the adapter's to write and a panel must
   *  not pattern-match an agent's English. It is the one refusal whose way out
   *  is a different gesture: retrying a conversation the store does not have
   *  is refused for ever, and starting a new one is what moves. */
  readonly missing: boolean;
  constructor(why: string, signIn: SignInReason | "no", missing: boolean) {
    super(why);
    this.name = "HarnessRefused";
    this.why = why;
    this.signIn = signIn;
    this.missing = missing;
  }
}

/** One MCP server to hand this conversation as a PROGRAM on this host —
 *  somebody else's binary, spoken to over its stdin/stdout. The client's own
 *  shape, named here because it is what a caller fills in. */
export type StdioServer = Extract<Handed, { readonly kind: "stdio" }>;

/** One MCP server to hand this conversation as an HTTP ENDPOINT — a server
 *  somebody is already running, reached over streamable HTTP rather than
 *  spawned.
 *
 *  It is how a product hands over a face that is IN ITS OWN PROCESS and covers
 *  more than one machine: a stdio server could only ever be a program on ONE
 *  of them. `headers` is where its bearer token rides — such an endpoint is on
 *  loopback, and loopback is not a gate. */
export type HttpServer = Extract<Handed, { readonly kind: "http" }>;

/** ONE FILE RIDING A PERSON'S MESSAGE, as little of it as this package reads:
 *  what it is called, what it is, how big it is, and where the bytes are. The
 *  product owns the rest of whatever it records on the row — an id, a
 *  thumbnail, a ring — and hands a value that answers these four. */
export interface PromptFile {
  readonly name: string;
  readonly mimeType: string;
  /** Size on disk, as the product measured it. The caps below refuse on it. */
  readonly bytes: number;
  /** Absolute, on the machine the agent is running on. */
  readonly path: string;
}

/**
 * WHAT A PERSON SAID, as this conversation is handed it.
 *
 * FOUR FIELDS BECAUSE THE ROW AND THE WIRE ARE NOT THE SAME THING. `text` is
 * what the transcript records — their words, unadorned, which is what a person
 * reads back and what *send again* sends. `body` is what goes to the AGENT
 * under them, which is the product's to compose: kolu writes the block naming
 * the terminals a message was about, and an agent that was told nothing of
 * them would answer about a context it never had. `extra` is the product's
 * half of the row ({@link Transcript}), copied on and never read here.
 */
export interface PersonSaid<Row extends AnyRow> {
  readonly text: string;
  readonly body: string;
  readonly extra: RowPatch<Row, "user">;
  readonly files: ReadonlyArray<PromptFile>;
}

/**
 * HOW A CONVERSATION OPENS — the three questions a product answers before the
 * agent is spawned, as a closed set rather than a nullable id.
 *
 * `adopt` is the one that cannot be answered without a live agent: which
 * conversations this engine has stored for this directory is something only
 * the process on the other end of the pipe knows, so the product hands over
 * the memory it keeps and this end asks at the open.
 */
export type Opening =
  | { readonly kind: "resume"; readonly id: string }
  | { readonly kind: "fresh" }
  | { readonly kind: "adopt"; readonly memory: Memory };

/** ONE TOOL FRAME, as the product is asked to read it — everything the client
 *  said about the call that this package does not itself put on the row. */
export interface ToolFrame {
  /** EVERY MCP server and tool this frame's call was positively recognised as,
   *  and empty where the agent's leg matched no server we handed over. A list
   *  rather than one, because an agent that dispatches every MCP tool through
   *  ONE builtin names several in a frame, and a row's title and owner are
   *  composed from all of them — a reader handed only the first would draw one
   *  card for a call that did several things. */
  readonly mcp: ReadonlyArray<{
    readonly server: string;
    readonly tool: string;
  }>;
  /** Whether this call's question reaches a person as a FORM (the agent's own
   *  "ask the human" tool), or `undefined` where no frame has said. */
  readonly asksThroughForm: boolean | undefined;
  /** What the agent wrote as the call's input, as it arrived — free JSON, and
   *  free to be half-written. */
  readonly input: unknown;
  /** ... and the structured answer, where one has come back. */
  readonly answer: unknown;
  /** What the agent CALLED it and whose row it is, as the leg read them off
   *  the frame — the two a product with plugins of its own draws a card's
   *  name and owner from. `undefined` is "this frame said nothing about it". */
  readonly called: string | undefined;
  readonly row: string | undefined;
  /** ... and the opaque reply that row's own face renders. */
  readonly reply: unknown;
  /** THE PANES THIS CALL IS RUNNING IN — the agent's own terminals for it, as
   *  far as they have run. They arrive on frames OF THEIR OWN, so a frame
   *  carrying them says nothing else: every field above is `undefined` or
   *  empty, and a reader that writes only what it was told keeps whatever it
   *  last said about the call. `undefined` is a frame that is not about
   *  terminals at all. */
  readonly terminals: ReadonlyArray<TerminalView> | undefined;
}

/**
 * WHAT A PRODUCT MADE OF ONE FRAME — its half of the tool row, in the two
 * kinds a product's own field can be, and one thing it says about the row.
 *
 * `extra` is written on every frame that says it, newest winning.
 * `untilNamed` is written only while the row has not been named yet and kept
 * for good once it has: a call's raw spelling is worth drawing until the
 * friendly title arrives, and the frame that brings that title must not bring
 * the spelling back with it.
 * `drawsAnswer` says the product draws this call's ANSWER in its own card, so
 * the row's fold leaves the answer out and is the arguments alone. It may be
 * said on any frame of the call, first or last, with or without `extra`;
 * absent is "unchanged", and once said it holds for the call until the
 * conversation is cleared. A failed call has no answer but an error, which
 * the row shows by its own rule whatever was said — so a product draws no
 * reply on a failed row.
 */
export interface ToolReading<Row extends AnyRow> {
  readonly extra?: RowPatch<Row, "tool">;
  readonly untilNamed?: RowPatch<Row, "tool">;
  readonly drawsAnswer?: true;
}

/** One compaction as the agent last reported it ({@link
 *  HarnessOptions.onCompaction}). `summary` is `null` until one arrives;
 *  `teaching` is `null` until it has completed. */
export interface Compaction
  extends Omit<Extract<AgentEvent, { _tag: "compaction" }>, "_tag"> {
  readonly teaching: "sent" | "next" | null;
}

export interface HarnessOptions<Row extends AnyRow> {
  /** WHICH AGENT THIS IS, in the product's own name for it: the key the
   *  client files the conversation's memory and model notes under (beside the
   *  session id), and the `agent` on every line it logs. A product with
   *  several engines names the one this conversation runs on, so a note read
   *  back at the next start is found under the engine it was written for. */
  readonly agent: string;
  /** How to read what this agent sends. Every bet that is true of one agent and
   *  not another is behind this; nothing in this file names an adapter. */
  readonly leg: Leg;
  /** What to spawn to reach it, with the environment the engine asked for and
   *  the environment it must not see. */
  readonly adapter: Adapter;
  /** `$HOME` of the machine hosting this conversation: the directory it works
   *  in. */
  readonly cwd: string;
  /**
   * THE DIRECTORY THIS AGENT READS ITS SIGNATURE OUT OF, on this host.
   *
   * Named in every sentence a signed-out panel shows, and that is the whole of
   * what it is for: the first question a surprising "not signed in" raises is
   * WHICH store was read, and a panel that cannot answer it sends the next
   * person guessing between `$HOME/.claude`, a `CLAUDE_CONFIG_DIR` somebody
   * exported and whatever the launcher under the adapter might redirect.
   *
   * THE CALLER'S, because the layout is the AGENT's: this file knows no
   * agent's credential store and never opens one. Nothing here reads, writes
   * or copies it — the sign-in kolu runs is the agent's own CLI, which owns
   * the store on both sides of the flow.
   */
  readonly configDir: string;
  /** What this conversation's hands are, FIXED: each is either a program to
   *  spawn on this machine or an HTTP endpoint already serving, and the list
   *  is the same for every session this harness opens. */
  readonly mcpServers: ReadonlyArray<StdioServer | HttpServer>;
  /**
   * ... AND WHAT IS FOUND AFRESH AT EVERY OPEN, for a product whose hands are
   * discovered rather than listed: each probe answers the server to hand over
   * (or nothing), the sentence a person is owed about one that is NOT there,
   * and the page that server's own face lives at. What comes back joins the
   * fixed list above, and what did NOT becomes a `missing` row of
   * `state.servers` — which is the one way a panel can say "the tool this
   * conversation works through is not installed on this host" rather than
   * drawing an agent with silently fewer hands.
   *
   * ASKED PER OPEN rather than once, because what is on a machine moves: a
   * server installed while the panel was open is one the next conversation
   * gets. Omitted is "nothing to discover", which is the honest answer for a
   * product that hands over a fixed list.
   */
  readonly probes?: () => Effect.Effect<ReadonlyArray<Probe>>;
  /** The standing prompt, which rides under the first message of a session
   *  that has not been taught. The WORDS are the caller's — they name the
   *  product's own MCP verbs, and this package knows no tool but the
   *  protocol's. A function is read at the moment of sending, for a caller
   *  whose words move between messages. */
  readonly teaching: string | (() => string);
  /**
   * Whether the session being resumed HAS ALREADY BEEN TAUGHT — the standing
   * prompt went out under a message of it, and this conversation owes it
   * nothing.
   *
   * The caller's because it is the caller that remembers a session across a
   * restart: a harness is replaced for reasons that have nothing to do with
   * the conversation (an upgrade, a crash, a sign-in), and one that assumed
   * nothing re-taught a conversation the agent had already been taught — the
   * standing prompt again, in the middle of a chat, every restart. A fresh
   * session is `false`, and a caller that resumes nothing says `false`.
   */
  readonly taught: boolean;
  /**
   * Whether the agent will compact this conversation before it reads the
   * next message, given the usage it last reported. When it will, or when the
   * usage of a loaded session is not known yet, the message is taught: it is
   * the first thing after the summary. Once, until a compaction completes,
   * the first of a run of failed or cancelled ones ends (so the agent's next
   * attempt runs under it), the session changes, or a reading arrives for
   * which this says no. Absent: no message is taught AHEAD of a compaction,
   * because nothing says when one comes, and the first message of a loaded
   * session is not taught for an unknown usage. A completed compaction the
   * standing prompt did not ride still sends it with the next message,
   * present or absent.
   */
  readonly compacts?: (usage: Usage) => boolean;
  /** Every live report of a compaction, with — on a completed one — whether
   *  the standing prompt is already in the context that replaced the old one
   *  (`sent`) or rides the next message (`next`). */
  readonly onCompaction?: (compaction: Compaction) => void;
  readonly log: {
    info(o: unknown, m?: string): void;
    warn(o: unknown, m?: string): void;
    error(o: unknown, m?: string): void;
  };
  /**
   * THE CLOCK the unanswered-prompt watch runs on ({@link UNANSWERED_AFTER_MS})
   * — real time unless a test hands in one it can move. A dependency, not a
   * setting: the minute is fixed, and only the clock that counts it differs.
   */
  readonly clock?: Clock;
  /**
   * HOW THIS CONVERSATION OPENS, which is three different questions and not a
   * nullable id:
   *
   *   - `{ kind: "resume", id }` — come back to THAT conversation. What a
   *     refusal does is {@link whenLoadRefused}'s.
   *   - `{ kind: "fresh" }` — open a new one and adopt nothing.
   *   - `{ kind: "adopt", memory }` — the conversation this directory was last
   *     in, else the agent's most recent stored one, else a fresh one. The
   *     stored list is a question only a LIVE agent can answer, which is why
   *     this is a policy here rather than a decision a caller makes before the
   *     spawn: a product that worked it out itself would spawn a second
   *     adapter to ask. `memory` is where "which conversation was this
   *     directory's" is kept between one serve and the next — the product's,
   *     because where a machine keeps its state is not a protocol fact.
   */
  readonly opens: Opening;
  /**
   * The highest `seq` among the rows the caller has ALREADY PERSISTED for this
   * conversation, so this harness mints its ids and its ordering past them.
   *
   * A RESUMED conversation is two records of one thing: the caller's rows, and
   * the replay `session/load` re-emits. A caller that keeps its own rows keeps
   * the richer record — they carry readings the agent's transcript knows
   * nothing about — so what this number buys is that nothing minted here can
   * collide with one of them or sort above it. Absent means an empty
   * transcript, which is what a fresh conversation is.
   */
  readonly resumedSeq?: number;
  /**
   * Whether the LAST row the caller has persisted for this conversation is a
   * break. A replacement harness builds a fresh transcript, and the rule that
   * refuses a second break beside the first one can only read its own rows —
   * so without this a `newSession` right after a respawn minted a break beside
   * the caller's, every time. Means nothing to a product that clears
   * ({@link whenNewSession}), which mints no break at all.
   */
  readonly resumedEndsWithDivider?: boolean;
  /**
   * The model a PERSON chose, as the id it was chosen under — or `null` for a
   * conversation nobody has moved off whatever the agent picks.
   *
   * Re-asked after every open, because the agent's own pin outranks a
   * conversation at the agent's end: a model picked here comes back as the
   * host's default on the next restart unless somebody says otherwise, once,
   * after the session is open.
   */
  readonly model?: string | null;
  /**
   * WHERE A PERSON'S MODEL CHOICE IS KEPT, per conversation — the client's
   * own port, for a product that keeps that record itself (on disk, keyed by
   * agent and session). When it is handed over, the client reads and writes
   * it directly, and {@link model} is not read. Absent, the harness keeps the
   * choice in memory, seeded from {@link model}, for the life of the process.
   */
  readonly models?: Models;
  /**
   * WHAT A TOOL CALL IS READ AS, on the product's half of the row.
   *
   * The whole of what this package knows about a tool call is the protocol's
   * ({@link ToolFrame}); what a card SAYS about one — which of the product's
   * own things it is about, what it was asked to do, what came back — is the
   * product's reading of that frame, and it is the one thing a generic JSON
   * card cannot be made into without the product's own words.
   *
   * `held` is what this same call was last read as, because the adapter does
   * not send a call's input and its answer on the same frame: the arming frame
   * carries the input and the settling frame the answer, so a reading made
   * from either alone is missing the half the other had. The reader folds the
   * two — it, not this package, knows which fields a later frame may take back
   * — and what it answers is both the row's new `extra` and the `held` of the
   * next frame. `undefined` is "nothing to say about this call", which is what
   * lets a background task's own report stay a report rather than minting a
   * card for a call nobody made.
   *
   * TWO HALVES AND A SAYING, because two different things are true of a
   * product's fields and one more of its card. `extra` is the ordinary half:
   * the newest frame wins. `untilNamed` is taken only while the row has no
   * name of its own — an engine's raw spelling of a call, say — because a
   * frame that arrives later with the friendly title must not drag a second
   * spelling along with it. `drawsAnswer` says the product's own card shows
   * the call's answer, so the fold under the row is the arguments alone from
   * then on, on every later write, until the conversation is cleared.
   *
   * Cleared with the conversation, for the reason the client's own registry
   * is: a call id is only ever looked up inside the session that minted it,
   * and a daemon meant to run for weeks must not keep every call it ever saw.
   */
  readonly readCall: (
    frame: ToolFrame,
    held: RowPatch<Row, "tool"> | undefined,
  ) => ToolReading<Row> | undefined;
  /**
   * ... AND WHEN A CALL'S ROW MAY BE RENAMED after it has already been named,
   * or omitted for "never".
   *
   * Never is the rule a title needs: a title is a display string an agent may
   * rewrite mid-call, so the first frame that carries one picks it and no
   * later frame moves it. A product whose engines have one shape more — a raw
   * label first and the row's real name a frame later, with the ownership —
   * answers the new title for that one case and `undefined` for every other.
   */
  readonly retitle?: TranscriptOptions<Row>["retitle"];
  /**
   * WHAT A NEW SESSION DOES TO THE TRANSCRIPT — the first of the three
   * policies, and the one the other two lean on.
   *
   * `"divide"` — one transcript, two conversations, with a BREAK row between
   * them saying the agent's memory was reset. What was said before it stays
   * exactly where it was; the product declares a row of kind `divider` and
   * draws it as the rule across the page.
   *
   * `"clear"` — the rows go. A panel that holds its conversation only in
   * memory has nothing to divide, and a break above an empty transcript is a
   * rule drawn across nothing.
   */
  readonly whenNewSession: "divide" | "clear";
  /**
   * ... AND HOW THE ROWS ARE NUMBERED, which is the same question asked of
   * the numbers rather than of the rows.
   *
   * `"continues"` — the numbering runs on for the life of the process, and
   * the first row minted here sorts just after the highest `seq` the caller
   * already holds ({@link resumedSeq}). A product that WRITES its rows to a
   * store needs both: a wipe must not mint a `seq` a restored row already has.
   *
   * `"restarts"` — a wipe starts the numbering again and the first row of a
   * conversation is zero. A product whose panel is the only copy reads a row's
   * `seq` as "how many rows are older than this one", and that count is wrong
   * from the first row if the numbers began anywhere else.
   */
  readonly numbering: "continues" | "restarts";
  /**
   * ... AND WHAT A CONVERSATION THE AGENT CANNOT COME BACK TO DOES.
   *
   * `"fresh"` — open a new one in its place, with the break and a line
   * carrying the agent's own sentence for why. The id is a string the product
   * wrote down for a store the agent has since forgotten; the agent REFUSED,
   * which is the protocol's own proof that it is there and talking, and a
   * product whose conversation outlives the agent's memory of it would rather
   * keep talking.
   *
   * `"report"` — open nothing. The refusal stands as the refusal it is, this
   * harness comes up with it published, and the caller decides. A product
   * whose panel is the only copy of the conversation does not silently get a
   * different one.
   */
  readonly whenLoadRefused: "fresh" | "report";
  /**
   * ... AND WHAT A REPLAY'S FRAMES DO.
   *
   * `"drop"` — counted and thrown away. `session/load` re-emits every message
   * of the conversation before it answers, and a product that persists its own
   * rows already holds them in a richer form; folding the replay in would mint
   * a second, poorer copy of every row on screen.
   *
   * `"keep"` — folded in like any other frame, which is how a product with no
   * record of its own gets a resumed conversation back on screen at all.
   */
  readonly whenReplayed: "drop" | "keep";
  /**
   * WHEN THE CALLER STOPS WANTING THIS BRING-UP, and why — the signal aborts
   * while the agent is still being started or the conversation opened, and
   * the process is stopped with `reason` before anything more happens.
   *
   * A product that starts a conversation for a reader who may leave before
   * it is up (a tab that re-subscribes, then goes) needs the open NOT to
   * happen: an open probes the product's servers and spends the agent's
   * memory of the conversation, for nobody. Absent for a caller that always
   * waits for its bring-up.
   */
  readonly abandonWhen?: {
    readonly signal: AbortSignal;
    readonly reason: StopReason;
  };
  readonly onChange: (change: HarnessChange<Row>) => void;
}

/**
 * WHAT A HARNESS CAN ANSWER FOR — the conversation, and nothing a caller
 * already knows.
 *
 * Every field here is a fact this end learned from the agent or minted about
 * its own rows. What a product keeps BESIDE a conversation — which install it
 * is, what the agent is called, the directory it was started in, whatever its
 * host is watching, whatever it could not read off its own disk — is the
 * caller's, and a harness that published any of it would be overwriting the
 * caller's own answer with a copy of it.
 *
 * Typed with `@kolu/acp/wire`'s shapes, which is what makes it publishable:
 * every product that draws a conversation draws these same words.
 */
export interface HarnessState {
  readonly phase: Phase;
  readonly sessionId: string | null;
  readonly model: Model | null;
  readonly usage: Usage | null;
  readonly options: ReadonlyArray<Setting>;
  readonly commands: ReadonlyArray<Command>;
  readonly servers: ReadonlyArray<Server>;
  readonly watching: ReadonlyArray<Watching>;
  /** Every question still waiting on a human, in the order it was asked. */
  readonly openAsks: ReadonlyArray<string>;
  readonly signIn: SigningIn | null;
  /** THE WAYS IN the agent advertised at the handshake, whether or not a
   *  sign-in is on screen. `signIn` is the row a panel DRAWS and exists only
   *  while there is something to draw; this is the standing fact a `/login`
   *  button is drawn (or not drawn) from, and an agent that offered nothing is
   *  an empty list rather than a button that refuses. */
  readonly methods: ReadonlyArray<AuthMethod>;
  readonly identity: AuthStatus | null;
  /** A conversation the agent would not OPEN, in the agent's own words. */
  readonly refusal: string | null;
  /** The agent's OWN NAME for the conversation that is open, or `null` while
   *  it has named none. It goes with the conversation: a title left standing
   *  over the next one names a chat nobody is in. */
  readonly title: string | null;
  /** Whether a message may be STEERED into the turn that is running. */
  readonly steers: boolean;
  /** ... and whether the agent HOLDS a message sent while a turn is running
   *  and runs it next, as it said at the handshake. The other half of the same
   *  question, and a different answer: an agent that queues loses nothing when
   *  somebody sends mid-turn, and an agent that does not is one a composer
   *  must not leave a person typing into. */
  readonly queues: boolean;
  /** When the turn in flight began, or `null` while nothing is running. */
  readonly busySince: string | null;
  /** Whether the standing prompt has gone out under a message of THIS
   *  session. Published because it is the one fact a caller must remember for
   *  the harness that replaces this one ({@link HarnessOptions.taught}) — a
   *  conversation taught twice is the standing prompt arriving in the middle
   *  of a chat. */
  readonly taught: boolean;
}

/**
 * WHAT MOVED — the three things a reader of a conversation can be told.
 *
 * Rows travel as the deltas a caller folds into its own map, because a
 * streaming answer is one row and six hundred pieces and publishing the whole
 * of it per piece is quadratic in the length of the answer. State travels
 * whole, because it is small and a patch of it would be a second thing to get
 * right.
 *
 * AND A TURN SAYS HOW IT ENDED, once, when it ends. The rows and the state
 * both move while a turn runs, and neither of them answers "what became of
 * the message I sent" — a caller that wanted to know had to read the English
 * of a notice row, which is a panel pattern-matching sentences this package
 * writes. So the ending is reported as a value: which row's turn it was, how
 * it ended, the sentence when there is one, and whether the agent said
 * anything at all while it ran.
 */
export type HarnessChange<Row extends AnyRow> =
  | { readonly kind: "state"; readonly state: HarnessState }
  | {
      readonly kind: "rows";
      readonly upserts: ReadonlyArray<Row>;
      readonly removes: ReadonlyArray<string>;
      readonly appends: ReadonlyArray<{
        of: string;
        at: number;
        text: string;
      }>;
    }
  | TurnEnded;

/**
 * HOW ONE TURN ENDED — reported when it does, and never read off prose.
 *
 *   - `"ended"` — the agent finished it. `why` is `null`.
 *   - `"cancelled"` — somebody stopped it, which the agent answers as the
 *     turn's own stop reason. Nothing failed. A turn still waiting at the agent
 *     when that answer came was never run, and its row says so (`delivery:
 *     "cancelled"`).
 *   - `"refused"` — the agent said no, with its sentence in `why`.
 *   - `"unanswered"` — nothing came back at all (the pipe died, a deadline
 *     passed), with this end's sentence in `why`.
 *
 * `silent` is whether the agent said NOTHING while the turn ran — no prose, no
 * tool call, no plan, no question. It is a fact about a turn that ENDED (an
 * agent that refused said nothing by definition), and what a product does
 * about it is its own: a panel that wants to say "the turn said nothing"
 * needs to be told, and counting rows afterwards cannot tell a silent turn
 * from one whose words went to a different row.
 */
export interface TurnEnded {
  readonly kind: "turn";
  /** The row the turn was the delivery of — a person's message, or the row a
   *  turn this end started was drawn as. */
  readonly row: string;
  readonly outcome: "ended" | "cancelled" | "refused" | "unanswered";
  readonly why: string | null;
  readonly silent: boolean;
  /** THIS END CANCELLED IT, because the agent said it was idle and had not
   *  answered it for a minute ({@link Harness.hostTurn}'s guard). Only ever on
   *  a turn this end started; what that turn carried was never acted on, so
   *  the product that started it owes it again. Absent on every other
   *  ending. */
  readonly stuck?: true;
}

export interface Harness<Row extends AnyRow> {
  readonly state: () => HarnessState;
  /** Whether there is still a subprocess to talk to. Asked by a caller that
   *  would otherwise replace a harness over `phase`, which answers a different
   *  question: an agent that refused the open for want of a signature is
   *  OFFLINE and ALIVE, and replacing it kills the process the sign-in it is
   *  offering has to run against. */
  readonly alive: () => boolean;
  readonly rows: () => ReadonlyArray<Row>;
  /**
   * WHICH MESSAGE'S TURN THE AGENT IS ON — the id of the message row whose
   * turn is running, or `null` when none is.
   *
   * For the rows a PRODUCT writes itself, outside this transcript: a question
   * its own tool put, a proposal, a compaction. Such a row answers the turn
   * the agent was on when it was written, and that is a fact this end has and
   * the product's list of rows does not — a message sent while a reply is
   * still being written is the newest row, and not the turn being run. It is
   * the turn the frames read so far say ({@link Transcript.answering}), or,
   * before any frame of the running turn has been read, the oldest turn AT THE
   * AGENT — a message waiting here is not one being run.
   */
  readonly turn: () => string | null;
  prompt(
    said: PersonSaid<Row>,
    /** STEER rather than queue: put the words INTO the turn that is running.
     *  Honoured only while a turn is at the agent and `state.steers` holds; a
     *  steer the agent did not take goes out as a plain prompt, so the words
     *  are never lost — except when the turn it was aimed at was CANCELLED
     *  under it, which is a refusal rather than a fresh turn nobody asked
     *  for. */
    steer: boolean,
  ): Promise<{ rowId: string }>;
  /**
   * A TURN THIS END STARTS — nobody typed it. kolu's Conductor is woken by a
   * terminal that stopped, asked, or died; another product has its own reason.
   *
   * A turn like any other: it mints a row, waits behind whatever is running,
   * can be cancelled, refused or go unanswered, and the row carries every mark
   * a person's message does. What differs is whose words they are, which is
   * the row the caller hands over and nothing else here — and `text`, which is
   * what goes to the agent under them.
   *
   * AND WHOSE TURN IT IS decides whether it reaches the agent at once. While a
   * turn a PERSON typed is at the agent, this one waits where it is, unsent,
   * until that turn has ended and its ending has been reported — a turn of this
   * end taken up the moment the agent is free is one worked on before the
   * person was told how their own turn went.
   */
  hostTurn(row: RowContent<Row>, text: string): Promise<{ rowId: string }>;
  /**
   * SEND THAT MESSAGE AGAIN — the one already on screen, not a second copy of
   * it.
   *
   * A message the agent refused is still the person's, marked as not
   * delivered, and *send again* is a gesture about THAT row: prompting afresh
   * would mint a second row saying the same thing and leave the first one
   * standing as a failure nobody can clear. So the row is re-sent where it is
   * — queued, taken, sent or refused again exactly as a new prompt would be —
   * and `body` is what goes on the wire, because a product that composed
   * something above the words the first time composes it again, and a file the
   * row names may live somewhere else now.
   *
   * A message a cancel ended while it waited at the agent is the person's in
   * the same way: nothing ran it, so it is sent again where it is.
   *
   * REFUSED for a row that is not waiting to be sent: one that went, one
   * nothing ever answered about (an agent that went quiet may have the message
   * already, so a second copy is a duplicate offered to somebody with no way
   * to tell), a row this end started that a cancel ended while it waited or
   * that never left this end, and one this conversation never minted.
   */
  sendAgain(
    rowId: string,
    body: string,
    files: ReadonlyArray<PromptFile>,
  ): Promise<void>;
  /**
   * THE CONVERSATIONS THIS ENGINE HAS STORED for the directory it is working
   * in, newest first — asked of the agent that is ALREADY RUNNING.
   *
   * A picker that spawned an adapter of its own to ask would be a second
   * process, a second handshake and a second credential read, for a list the
   * process on the other end of this pipe can answer. Refused the way every
   * other verb is when there is nothing to ask.
   */
  sessions(): Promise<ReadonlyArray<Stored>>;
  /** MOVE TO ANOTHER STORED CONVERSATION in this same process — the agent is
   *  already running and already signed in, and a product that switched by
   *  replacing the harness would pay for a spawn and a handshake to read a
   *  conversation this one can load. What it does to the transcript, to a
   *  refusal and to the replay is the policies'
   *  ({@link HarnessOptions.whenNewSession},
   *  {@link HarnessOptions.whenLoadRefused},
   *  {@link HarnessOptions.whenReplayed}), exactly as at the bring-up. */
  loadSession(id: string): Promise<void>;
  cancel(): Promise<void>;
  answer(
    askId: string,
    answers: ReadonlyArray<AskAnswer> | null,
  ): Promise<boolean>;
  /** RUN ONE OF THE ADVERTISED METHODS. `signed-in` means the credential
   *  store was written and NOTHING here changed conversation: the caller
   *  restarts this harness so the new process's `initialize` reads it. */
  signIn(method: string): Promise<SignedIn>;
  /** A person asks to sign in — signed in or not. Puts the sign-in row on
   *  screen unless one is there already. */
  askSignIn(): void;
  signInInput(text: string): Promise<void>;
  signInCancel(): Promise<boolean>;
  setOption(id: string, value: string): Promise<void>;
  /** A new conversation at the agent, and whatever
   *  {@link HarnessOptions.whenNewSession} says that does to the rows. */
  newSession(): Promise<void>;
  /** The wipe: a new session at the agent AND this conversation's rows
   *  deleted, `held` naming the ones the caller holds that the harness never
   *  minted. */
  clearSession(held: ReadonlyArray<string>): Promise<void>;
  /** THE NEXT MESSAGE IS TAUGHT — the caller's words changed, and the
   *  session should hear them again. Starts no turn. */
  teachAgain(): void;
  /** End the conversation and the process, saying WHY: the client writes the
   *  reason on the line that records the agent's exit, which is how a person
   *  reading a log tells a reaped conversation from a crash. */
  stop(reason: StopReason): Promise<void>;
}

/**
 * How a sign-in ended. Four values because four different things are done about
 * them and none is a failure of the VERB: `signed-in` is a credential store
 * that was written and so a caller that must restart this agent against it,
 * `failed` is already on screen as the attempt's own output, `cancelled` is
 * somebody's press with nothing written and needs nobody told, and `attached`
 * is a second press that joined the first.
 */
export type { SignedIn };

/** ONE STORED CONVERSATION this engine remembers for the directory it works
 *  in — the client's own shape, re-offered here because {@link
 *  Harness.sessions} answers in it and a picker must be able to name what it
 *  draws without reaching past this door. */
export type { Stored };

/** WHERE A PRODUCT KEEPS "which conversation was this directory's" between
 *  one serve and the next, and WHAT IT ASKS A MACHINE for the hands a session
 *  is handed — the client's own ports, re-offered here because an `adopt`
 *  opening takes the first and {@link HarnessOptions.probes} takes the
 *  second. */
export type { Memory, Probe };

/** WHY A CONVERSATION WAS STOPPED, in the client's own closed vocabulary —
 *  re-offered here because {@link Harness.stop} takes it. */
export type { StopReason };

// ── the constants this conversation is ─────────────────────────────────

/** THE MOST ONE ATTACHMENT MAY WEIGH, and the most a prompt may carry in all.
 *  Both are refused with a sentence naming the limit rather than trimmed or
 *  dropped: an image that silently did not travel is a person asking about a
 *  picture the model never saw, and the only honest versions of "too big" are
 *  a number and a no. The bytes counted are the ones the row declares, which
 *  is the number the panel drew beside the chip. */
const ATTACHMENT_CAP = 10 * 1024 * 1024;
const PROMPT_CAP = 20 * 1024 * 1024;

/** How long a prompt may go unanswered while the agent says it is idle
 *  before that is said ({@link Harness}'s unanswered-prompt watch). A minute:
 *  the idle that follows a turn arrives within milliseconds of its answer, so
 *  anything near this is not a slow agent but one that has dropped the prompt. */
const UNANSWERED_AFTER_MS = 60_000;

/** How long the agent may be in a turn of its OWN, with none of ours in
 *  flight, before that is said in the log. Wakes wait behind such a turn, so
 *  one that never ends is a Conductor nobody can wake — said once per turn. */
const OWN_TURN_LONG_MS = 10 * 60_000;

/** A CLOCK: what time it is, and a call after so long that can be called off.
 *  {@link HarnessOptions.clock}. */
export interface Clock {
  readonly now: () => number;
  readonly after: (ms: number, then: () => void) => () => void;
}

const REAL_CLOCK: Clock = {
  now: Date.now,
  after: (ms, then) => {
    const timer = setTimeout(then, ms);
    // A watch must never be what keeps a process alive.
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/** What a message steered into a turn SOMEBODY STOPPED is told.
 *
 *  The agent's answer is *nothing to steer*, which it also gives for a turn
 *  that simply finished — and those two want opposite things done. A turn that
 *  ended on its own makes these words an ordinary prompt; a turn a person
 *  cancelled makes starting a fresh one with them this end un-cancelling on
 *  their behalf. So the words stay on the row, theirs to send again. */
const CANCELLED_UNDER_IT =
  "the turn these words were steered into was cancelled, so they were not sent";

/** ... and what a message the agent DID NOT TAKE is told, on an agent that
 *  keeps no queue. The agent neither took the words nor said its turn was over,
 *  and an ordinary prompt now could land in the middle of that turn — so the
 *  words stay on the row, theirs to send again. Only what is known: whether
 *  the turn is still running is exactly what the answer did not say. */
const NOT_TAKEN =
  "the agent did not take these words into its turn, so they were not sent";

/** ... and what a message that WAITED HERE is told when the CONVERSATION is
 *  over before it could go. The count of them completes the sentence
 *  ({@link settleWaiting}). */
const CONVERSATION_ENDED = "the conversation ended";

/** ... and when the turn ahead of it came back with NOTHING. Not the
 *  conversation, necessarily: a closed pipe arrives this way with the process
 *  still up, and a turn nothing will ever end is the same refusal to the
 *  message behind it — the same marks, the words kept, and a sentence that
 *  says what actually happened. */
const UNANSWERED_WAITING = "the turn ahead of it came back with nothing";

/**
 * Spawn the agent, shake hands, and open the conversation — all of it, before
 * this promise settles.
 *
 * BRING-UP IS THE CALLER'S CALL and the whole of it is here, because the steps
 * are one sequence whose order is a protocol fact and a harness handed back
 * half-open would be a caller's problem to discover. ONE `try` covers the lot,
 * so a refusal or a deadline anywhere in it stops the subprocess instead of
 * leaving an adapter — and whatever it spawned — running for every retry. The
 * refusal is PUBLISHED before it is thrown: a caller's exception reaches a log,
 * and the panel somebody is looking at would otherwise be an idle composer
 * over a host with no agent on it.
 *
 * THE ONE REFUSAL THAT RESOLVES is `auth`. Nobody being signed in is the
 * failure with something to DO about it, the process that refused is the
 * process a sign-in runs against, and so the harness comes back alive and
 * offline with `state.signIn` filled in. The conversation itself waits for the
 * caller's RESTART ({@link Harness.signIn}): a signature reaches an adapter
 * only through a fresh `initialize`, so a conversation opened by this process
 * after a sign-in would be one the new credential never reached.
 */
export const startHarness = async <Row extends AnyRow>(
  options: HarnessOptions<Row>,
): Promise<Harness<Row>> => {
  const { leg, adapter, log } = options;

  // ── the one place an Effect is run ───────────────────────────────────

  /**
   * THE CLIENT'S LOG LINES, forwarded to the one log this caller handed in.
   *
   * The client is written in Effect and says what it has to say through
   * `Effect.log*`, with the agent, the session and whatever else the line is
   * about as annotations — which is exactly the shape this caller's logger
   * takes (an object, then a message). So the layer is the translation and
   * nothing else.
   *
   * DEBUG IS NOT PRODUCED AT ALL rather than mapped onto `info`: the client
   * writes every line of the agent's stderr at DEBUG, and a door with three
   * levels has nowhere to put those but the operator's journal.
   */
  const logging = Logger.layer([
    Logger.make<unknown, void>(({ message, logLevel, fiber }) => {
      const about = fiber.getRef(References.CurrentLogAnnotations);
      const said = Array.isArray(message)
        ? message.map((one) => String(one)).join(" ")
        : String(message);
      if (logLevel === "Error" || logLevel === "Fatal") log.error(about, said);
      else if (logLevel === "Warn") log.warn(about, said);
      else log.info(about, said);
    }),
  ]);

  /**
   * HOW THE CLIENT'S REFUSALS REACH A CALLER OF THIS ONE.
   *
   * `refused` is the agent's own no — it answered, so the verb failed and the
   * conversation did not — and everything else is this end's nothing-happened
   * ({@link HarnessUnavailable}). The two extra things the client reads off a
   * rejection ride the refusal as the one mark a row can carry: ACP's `-32000`
   * is `signed-out`, and the agent's own data saying the ACCOUNT cannot run it
   * is `account`.
   *
   * An answer that did not FIT the question it was for is the other refusal
   * the client can give, and it is this end's own no: nothing went on the wire,
   * and the question is still up.
   *
   * ... AND WHETHER THE CONVERSATION ASKED FOR IS SIMPLY NOT THERE rides the
   * same refusal ({@link HarnessRefused.missing}), read off the protocol's own
   * `-32002` by the client and never off the agent's prose. It is the one
   * refusal with a DIFFERENT way out — retrying a conversation the store does
   * not have is refused for ever — so a face that offers *try again* for
   * everything else offers *start a new one* for this.
   */
  const refusalOf = (cause: unknown): Error => {
    if (cause instanceof AnswerRefused) {
      return new HarnessRefused(
        `that answer was not sent: ${cause.reason}`,
        "no",
        false,
      );
    }
    if (!(cause instanceof AgentGone)) {
      return new HarnessUnavailable(
        cause instanceof Error ? cause.message : String(cause),
      );
    }
    if (cause.gone !== "refused") return new HarnessUnavailable(cause.why);
    return new HarnessRefused(
      cause.why,
      cause.auth === true
        ? "signed-out"
        : cause.account === true
          ? "account"
          : "no",
      cause.missing === true,
    );
  };

  /**
   * THE BOUNDARY, and the only one: the client's verbs are Effects and this
   * package's door is promises, so every one of them crosses here — with the
   * logger layer that carries its lines to the caller's log, and with its
   * failure turned into the refusal a caller of this package reads.
   *
   * ONE helper rather than a run per verb, which is what keeps the edge
   * countable (`packages/tests/governance/runEdges.ts`): a second site would
   * be a second place the layer could be forgotten.
   */
  const run = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> => {
    const outcome = await Effect.runPromise(
      Effect.provide(
        Effect.provideService(
          Effect.result(effect),
          References.MinimumLogLevel,
          "Info",
        ),
        logging,
      ),
    );
    if (outcome._tag === "Failure") throw refusalOf(outcome.failure);
    return outcome.success;
  };

  // ── the state this conversation is ───────────────────────────────────

  /** THE ROW KIND A BREAK IS MINTED UNDER, for a product whose new session
   *  DIVIDES ({@link HarnessOptions.whenNewSession}). A product that clears
   *  never sees one, and need declare no such row. */
  const BREAK_KIND = "divider";

  /** The rows a turn this END started were drawn as, by key
   *  ({@link Harness.hostTurn}). Kept because such a row takes every delivery
   *  mark a person's message does, and its KIND is a word of the caller's that
   *  this file cannot recognise. */
  const hostRows = new Set<string>();

  /** The rows, minted PAST what is already persisted elsewhere: the caller
   *  hands in the highest `seq` it holds, so nothing this process mints can
   *  collide with a restored row's id or sort above it — and whether the last
   *  of those rows is a break, which is the one thing a fresh transcript
   *  cannot see about the conversation it is continuing. */
  const transcript = new Transcript<Row>({
    from: options.resumedSeq ?? 0,
    now: Date.now,
    endsWithDivider: options.resumedEndsWithDivider ?? false,
    // TWO KINDS A TURN IS THE DELIVERY OF here: what a person typed, and a
    // turn this end started — both can wait behind another turn, be refused,
    // or go unanswered, and both carry the marks that say so.
    deliverable: (row) => row.kind === "user" || hostRows.has(row.id),
    // HOW THE NUMBERS RUN is the product's ({@link HarnessOptions.numbering}):
    // one that writes its rows to a store needs them monotonic for the life of
    // the process, and one whose panel is the only copy reads a row's `seq` as
    // the count of the rows older than it.
    countersSurviveClear: options.numbering === "continues",
    firstSeq: options.numbering === "continues" ? "afterFrom" : "zero",
    ...(options.retitle === undefined ? {} : { retitle: options.retitle }),
    breakKind: BREAK_KIND,
  });
  /**
   * THE BREAK BETWEEN TWO CONVERSATIONS — the row that says the agent's memory
   * was reset, and says nothing else.
   *
   * Answers with its key because the break is minted BEFORE the next
   * conversation is open — so that the new one's own rows sort under it — and an
   * open that then fails has reset nothing a reader needs told: the caller takes
   * the row back out again ({@link Transcript.remove}).
   *
   * A SECOND BREAK WITH NOTHING BETWEEN IS NOT MINTED. Two of them in a row say
   * exactly what one says, and the stack of them is what a caller retrying a
   * refused open leaves behind: four `— NEW SESSION —` lines with no
   * conversation between them.
   *
   * AND A PRODUCT THAT CLEARS MINTS NONE AT ALL ({@link
   * HarnessOptions.whenNewSession}): a break drawn across a transcript that is
   * about to be empty says nothing, and the row kind is one such a product
   * never declared.
   */
  const divider = (
    text: string,
  ): { readonly key: string | null; readonly change: Change<Row> } =>
    options.whenNewSession === "clear" || transcript.endsWithBreak()
      ? { key: null, change: { upserts: [], removes: [], appends: [] } }
      : // The product that DIVIDES is the product that declares a `divider`
        // row; the compiler cannot see that through a `Row` this package is
        // only generic over, so the content is cast at this one site.
        transcript.write({
          kind: BREAK_KIND,
          text,
        } as unknown as RowContent<Row>);

  /** The one key a plan row lives at, for the life of a session. */
  const PLAN_KEY = "plan";

  /**
   * THE REFUSAL MARK A ROW CAN CARRY, and none where it cannot.
   *
   * `signIn` is the one product field this file writes itself, because it is
   * the client's own reading of the refusal (`@kolu/acp/wire`'s
   * {@link SignInReason}) rather than anything a product composed — and it
   * belongs to words a PERSON typed. A turn this end started is nobody's
   * message to send again, and a product's row for one may declare no `signIn`
   * at all: passing one would write a field the contract does not declare,
   * which the encoder then refuses — the whole frame dropped, every row in it
   * gone.
   *
   * A product whose `user` row declares it is what the mark is cast against:
   * the compiler cannot see through a `Row` this package is only generic over.
   */
  const refusalMark = (
    key: string,
    signIn: SignInReason | "no",
  ): Partial<Row> =>
    signIn === "no" || transcript.entries().get(key)?.kind !== "user"
      ? {}
      : ({ signIn } as unknown as Partial<Row>);

  /**
   * THE AGENT'S PLAN — one row at one key for the life of a session, because
   * each `plan` update REPLACES the whole thing and an empty update removes it.
   *
   * ITS OWN ROW KIND rather than a method on the shared transcript: a product
   * that draws no plan declares no such row, and a method for one in the class
   * would be a kind nobody can write in a class that writes only what both
   * products have.
   */
  const plan = (steps: ReadonlyArray<PlanStep>): Change<Row> => {
    const closed = transcript.stopSaying();
    if (steps.length === 0) {
      if (!transcript.entries().has(PLAN_KEY)) return closed;
      transcript.forget(PLAN_KEY);
      return plus(closed, transcript.remove(PLAN_KEY));
    }
    const held = transcript.entries().get(PLAN_KEY);
    // A REPEAT IS NOT A SECOND REPORT, the same rule every other row obeys: the
    // plan is the one row a frame replaces whole, so its content is the whole of
    // what a frame says.
    if (
      held?.kind === "plan" &&
      "steps" in held &&
      JSON.stringify(held.steps) === JSON.stringify(steps)
    ) {
      return closed;
    }
    return plus(
      closed,
      transcript.upsert(PLAN_KEY, {
        kind: "plan",
        steps,
      } as unknown as RowContent<Row>),
    );
  };

  const turns = new Turns<Sending>();
  /**
   * A TICKET WITH ITS WORDS ON IT. {@link Turns} lets a caller fill a ticket's
   * payload a moment after opening it (olai keeps its fiber there); this
   * conversation fills it in the same breath, in {@link openTurn}, so every
   * ticket it holds is one of these and the words are read without a check
   * anywhere below. The cast is that invariant, written once.
   */
  type Loaded = Turn<Sending> & { readonly payload: Sending };

  /** ... and the one cast that makes one: {@link openTurn} fills the payload in
   *  the same breath it opens the ticket, so every ticket this conversation
   *  holds past that is a {@link Loaded}. */
  const withWords = (ticket: Turn<Sending>): Loaded => ticket as Loaded;

  /** The product's reading of each call still in this conversation, by call id
   *  — what {@link HarnessOptions.readCall} was last handed and last said.
   *  Cleared with the conversation, for the reason the client's own registry
   *  is: a call id is only ever looked up inside the session that minted it,
   *  and a daemon meant to run for weeks must not keep every call it ever
   *  saw. */
  const readings = new Map<string, RowPatch<Row, "tool">>();

  /**
   * WHAT THIS AGENT SAID ABOUT TAKING A MESSAGE MID-TURN, read at the
   * handshake and never again — `steering.advertised` and `queues`, which are
   * questions about the agent rather than about a request, and a control has
   * to be drawn (or not drawn) before anybody presses it.
   *
   * Both start FALSE, which is the honest state of an agent that has not
   * spoken yet: a composer offering an interruption an agent never claimed is
   * a person pressing a button that will be refused.
   */
  let advertisedSteering = false;
  let queuesWhenBusy = false;
  /** When the turns in flight went from none to some — the instant every
   *  reader's "working · 2m" counts from, and `null` while nothing runs. Kept
   *  rather than derived because it is a CLOCK reading: the oldest ticket
   *  knows which row it is for and not when it started. */
  let busyAt: number | null = null;
  /**
   * WHETHER THE AGENT IS IN A TURN, by its own last word
   * (`RawMessages.activityIn`) — `null` while it has said nothing in this
   * conversation, which is every agent whose leg reads no such word.
   *
   * IT IS WHAT SEES A TURN NOBODY PROMPTED. {@link turns} holds only the
   * prompts this end sent, and a turn the agent starts by itself (a background
   * task it armed has finished) answers none of them — so `phase` and
   * `busySince` read this too, and a product that waits for the conversation
   * to be idle waits for that turn as well. A message sent during it goes on
   * the wire as one sent behind a turn of ours does: the agent's own queue
   * holds it, and the row is marked `queued` until the agent is on it.
   *
   * WHAT CLEARS IT, so it can never say `running` for ever: the agent's own
   * `idle`; and {@link leaving} — a new or loaded conversation, the agent
   * process gone, and {@link stop}. A `running` that lasts is said in the log
   * ({@link OWN_TURN_LONG_MS}).
   */
  let agentActivity: Activity | null = null;
  /** Whether this conversation is at work: a turn of ours in flight, or one of
   *  the agent's own. ({@link turns}' own `busy` is only the first.) */
  const working = (): boolean => turns.busy || agentActivity === "running";
  /**
   * WHETHER SOMETHING IS AHEAD AT THE AGENT — a turn it is working on, or one
   * it started by itself.
   *
   * Read BEFORE a message's own ticket joins the turns at the agent, which is
   * the whole difference from {@link working}: a turn waiting here is work in
   * progress and is not something the agent can be in the middle of. It is the
   * one definition both places that put a turn on the wire ask ({@link send}
   * and {@link handOver}), and it decides the row's mark both ways
   * ({@link go}).
   */
  const aheadOf = (): boolean =>
    turns.atAgent > 0 || agentActivity === "running";
  /** EITHER FACT MOVED: the clock every reader counts "working · 2m" from
   *  starts with the first of them and stops with the last — a message sent
   *  behind a running turn does not restart it — and both watches re-arm or
   *  disarm on what is true now. */
  const atWork = (): void => {
    busyAt = working() ? (busyAt ?? clock.now()) : null;
    watchUnanswered();
    watchOwnTurn();
  };
  /** The unanswered-prompt watch's pending check, the rows it has already
   *  spoken about — once per stuck prompt — and the host turns it cancelled,
   *  whose endings say so ({@link TurnEnded.stuck}). Two facts, not one: a
   *  host turn that was only SAID is still owed its cancel. */
  let unansweredCheck: (() => void) | null = null;
  const saidUnanswered = new Set<string>();
  const cancelledStuck = new Set<string>();
  /** The long-own-turn watch's pending check, and whether the turn it is
   *  about has been said already. */
  let ownTurnCheck: (() => void) | null = null;
  let ownTurnSaid = false;
  const clock = options.clock ?? REAL_CLOCK;
  /** Whether THIS press of cancel has been said yet: one press stops every
   *  turn in flight, and each of them answering `cancelled` is still one
   *  thing a person did. */
  let cancelSaid = false;

  let stopped = false;
  /** Whether the subprocess has gone. The client reports it once, and the
   *  verbs below read it rather than asking the client to start another: a
   *  conversation whose agent died is REPLACED by the caller, with the rows it
   *  is holding and the session it was in — a harness that quietly spawned a
   *  second process would be deciding that for it. */
  let dead = false;
  /** Whether the standing prompt has gone out under a message of the session
   *  this conversation is in — seeded with what the caller remembered for the
   *  session it asked to resume. */
  let taught = options.taught;
  let loaded = false;
  let primed = false;
  let rearmedAfterFailure = false;
  let taughtAt: number | null = null;
  let compacting: { readonly id: string; readonly rode: boolean } | null = null;
  /** The conversation this harness is in now, as the client last said. */
  let sessionId: string | null = null;
  /** ... and the agent's OWN NAME for it, once it has given one. */
  let title: string | null = null;
  /**
   * HOW MANY TIMES THE AGENT HAS SAID ANYTHING, ever — prose, a tool call, a
   * plan, a question. A counter rather than a flag because what a turn needs
   * to know is whether the number MOVED while it ran ({@link runTurn}), and a
   * flag would have to be reset by somebody, at a moment nobody owns.
   */
  let heard = 0;
  let model: Model | null = null;
  let usage: Usage | null = null;
  let identity: AuthStatus | null = null;
  let refusal: string | null = null;
  let commands: ReadonlyArray<Command> = [];
  let settings: ReadonlyArray<Setting> = [];
  /** The picker as value → label, for the reading the header draws its name
   *  and its context size from ({@link modelOf}). */
  let labels: ReadonlyMap<string, string> = new Map();
  /** Every question still waiting, in the order it was asked — what the
   *  state's `openAsks` is, kept here because the row a question is drawn as
   *  is this half's. */
  let openAsks: ReadonlyArray<string> = [];
  /** Whether the client is replaying a conversation at us, and how many frames
   *  of it have been dropped ({@link dropped}). */
  let replaying = false;
  let replayed = 0;

  /** A REPLAYED FRAME THIS CONVERSATION WILL NOT FOLD IN, counted on its way
   *  past so the one line a replay gets can say how many there were. `false`
   *  for every live frame, and for every frame of a replay a product KEEPS
   *  ({@link HarnessOptions.whenReplayed}) — which is the one place that
   *  policy is read. */
  const dropped = (): boolean => {
    if (!replaying || options.whenReplayed === "keep") return false;
    replayed += 1;
    return true;
  };

  /**
   * WHAT THIS AGENT SAID IT CAN BE SENT, beyond the text every agent takes —
   * read off `initialize` and nothing else.
   *
   * ACP makes an image block and an embedded resource OPT-IN at the agent's
   * end: an adapter that never advertised `image` is one an image is not legal
   * to send to, and sending one anyway is a turn that fails somewhere inside
   * the agent with a sentence nobody wrote for a person. So an attachment the
   * agent cannot take is refused HERE, naming the capability
   * ({@link blocksOf}), and both start FALSE because nothing is advertised
   * before the handshake.
   */
  let carries = { image: false, embeddedContext: false };
  /**
   * THE ROSTER: what this conversation was handed, and what has been said
   * about it since — the client's own answer, composed off the very list it
   * put on the wire and refined by whatever the agent then said about each
   * row. Empty until the first open, which is when a session is handed
   * anything at all.
   */
  let servers: ReadonlyArray<Server> = [];

  // ── the sign-in row, composed from three sources ─────────────────────

  /**
   * THE SIGN-IN, as a panel draws it: WHY it is on screen, what is on offer,
   * and the attempt in flight.
   *
   * THREE SOURCES AND ONE ROW. The methods are the handshake's; the attempt is
   * the client's, which is the half holding a process and a question; the
   * CAUSE is this end's own — a refusal it met, or a person who pressed the
   * button. The client's `signIn` event and this state are two layers on
   * purpose and are not merged: one is what the agent is doing, the other is
   * what this panel is asking about.
   */
  let onOffer: ReadonlyArray<AuthMethod> = [];
  /** What the agent calls itself, for the dead end's own sentence. */
  let agentSaid: string | null = null;
  let cause: SigningIn["cause"] | null = null;
  let attempt: SigningIn["attempt"] = null;
  /** Whether the attempt in flight is one a PERSON asked to stop — read where
   *  the attempt ENDS, so a cancel is not reported as a failure. */
  let cancelling = false;

  /** Where this host keeps the signature, in every sentence that names it. */
  const storedAt = `the signature is read from ${options.configDir}`;

  /**
   * ... AND WHAT A SIGN-IN WITH NOTHING TO PRESS HAS TO SAY FOR ITSELF.
   *
   * An agent that will not work and advertises no way to fix it is a dead
   * end, and the only useful thing left is the whole of what was asked and
   * what came back: which adapter was spawned, what it calls itself, what the
   * handshake asked for, and the store it reads.
   */
  const nothingOffered = (): string =>
    `${agentSaid ?? "the agent"} offered no way to sign in: the handshake` +
    ' asked for terminal auth (`auth.terminal` and `_meta["terminal-auth"]`)' +
    " and the reply carried no `authMethods`. The adapter is" +
    ` \`${adapter.command}\`, and ${storedAt}`;

  /** What a person is told when THEY ask to sign in. */
  const askedFor = (): SigningIn["cause"] => ({
    kind: "person",
    said: `${onOffer.length === 0 ? nothingOffered() : storedAt}.`,
  });

  /** THE ROW, composed: or `null` when there is nothing to draw. */
  const signInRow = (): SigningIn | null =>
    cause === null && attempt === null
      ? null
      : {
          cause: cause ?? askedFor(),
          methods: onOffer,
          attempt,
        };

  /** THE AGENT'S OWN ACCOUNT puts the offer up, unless an attempt is already
   *  running: that row belongs to the attempt. */
  const offerSignIn = (why: string): void => {
    if (attempt !== null) return;
    cause = {
      kind: "agent",
      why: `${why} — ${onOffer.length === 0 ? nothingOffered() : storedAt}.`,
    };
  };

  /** THE OFFER COMES DOWN, whoever put it up, unless an attempt is running: an
   *  agent that now names an account has answered the question the row was
   *  asking, whether the agent or a person asked it. */
  const withdrawSignIn = (): void => {
    if (attempt !== null) return;
    cause = null;
  };

  // ── saying what moved ────────────────────────────────────────────────

  /**
   * WHICH TURN THE WIRE SAYS A FRAME BELONGS TO, told to the transcript before
   * the frame is written ({@link Transcript.answering}).
   *
   * `undefined` is the client saying it CANNOT say — a frame of a prompt that
   * went out unnamed — and that is not `null`, "no prompt was unanswered": it
   * leaves the turn where it was rather than ending a paragraph a frame of the
   * same turn has no business ending.
   */
  const onTheWire = (turn: string | null | undefined): void => {
    if (turn === undefined) return;
    report(transcript.answering(turn));
    // THE AGENT IS ON IT: a message that waited — behind a turn of ours, or
    // one of the agent's own — stops saying so the moment its turn's frames
    // arrive.
    if (turn !== null) report(transcript.taken(turn));
  };

  /**
   * THE DOOR THE CLIENT REPORTS THROUGH.
   *
   * Everything that arrives from the agent — a notification, a question it is
   * waiting on, the session it opened, the process's own exit — reaches this
   * half as one member of the client's closed union, and this has one case for
   * each member. What is inside each case is what a conversation does about it.
   *
   * SYNCHRONOUS on purpose: a row is still reported before state is published,
   * and nothing puts a promise hop between a message arriving and the work its
   * arrival does.
   */
  const emit = (event: AgentEvent): void => {
    switch (event._tag) {
      case "said": {
        if (dropped()) return;
        onTheWire(event.turn);
        if (event.text === "") return;
        heard += 1;
        report(
          transcript.say(event.text, {
            message: event.message,
            // NOBODY WILL SAY THIS PARAGRAPH STOPPED: no prompt of ours is
            // unanswered (`undefined` is "cannot say", which is a turn), and
            // the agent has not said it is in a turn of its own.
            loose: event.turn === null && agentActivity !== "running",
          }),
        );
        return;
      }
      case "userSaid":
        // A PERSON'S WORDS COME BACK ONLY IN A REPLAY. A product that keeps a
        // replay has no other record of them; one that drops it already holds
        // them in a richer form. They arrive in CHUNKS, which is why this is
        // the transcript's accumulating door and not a row per frame.
        if (dropped()) return;
        report(transcript.userSaid(event.text));
        return;
      case "tool":
        if (dropped()) return;
        onTheWire(event.turn);
        heard += 1;
        writeTool(event);
        return;
      case "plan":
        if (dropped()) return;
        onTheWire(event.turn);
        heard += 1;
        report(plan(event.entries));
        return;
      case "toolTerminals": {
        // THE PANES AN AGENT'S OWN TERMINAL CALLS ARE RUNNING IN, which arrive
        // on frames of their own: they go to the product's reader like
        // everything else known about a call ({@link HarnessOptions.readCall}),
        // because what a card DRAWS is the product's and a frame dropped here
        // is a terminal a panel can never show. A reader with nothing to say
        // about them answers `undefined` and nothing moves — which is every
        // product that draws no pane. A reading that only says it draws the
        // call's answer is still news for the row's fold.
        if (dropped()) return;
        const panes = options.readCall(
          {
            mcp: [],
            asksThroughForm: undefined,
            input: undefined,
            answer: undefined,
            called: undefined,
            row: undefined,
            reply: undefined,
            terminals: event.terminals,
          },
          readings.get(event.id),
        );
        if (
          panes === undefined ||
          (panes.extra === undefined && panes.drawsAnswer === undefined)
        ) {
          return;
        }
        if (panes.extra !== undefined) readings.set(event.id, panes.extra);
        report(
          transcript.tool(event.id, {
            extra: panes.extra,
            drawsAnswer: panes.drawsAnswer,
          }),
        );
        publish();
        return;
      }
      case "commands":
        commands = event.commands;
        publish();
        return;
      case "settings":
        settings = event.settings;
        publish();
        return;
      case "models":
        labels = new Map(event.choices.map((one) => [one.value, one.name]));
        return;
      case "model":
        // THE READING IS THE PANEL'S: the client says which id the agent named
        // and what its picker calls it, and the size comes out of the same
        // rows ({@link modelOf}).
        model = event.id === null ? null : modelOf(event.id, event.name);
        publish();
        return;
      case "activity":
        agentActivity = event.activity;
        if (event.activity !== "running") ownTurnSaid = false;
        // THE AGENT'S OWN WORD THAT ITS OWN TURN IS OVER is that turn's ending,
        // told to the transcript as a turn of ours ending is. With a prompt of
        // ours on the wire, that prompt's ending says it instead.
        if (event.activity === "idle" && transcript.running() === null) {
          report(transcript.settle());
        }
        atWork();
        publish();
        return;
      case "usage":
        usage = event.usage;
        if (primed && options.compacts?.(event.usage) === false) primed = false;
        publish();
        return;
      case "servers":
        servers = event.servers;
        publish();
        return;
      case "identity":
        writeIdentity(event.identity);
        return;
      case "signIn":
        attempt = attemptOf(event.signIn);
        publish();
        return;
      case "advertised":
        // Read once, at the handshake. The two mid-turn claims and what a
        // message may carry are assigned without a publish — the open that
        // follows publishes the state that carries them — and the methods are
        // what a sign-in row is drawn from, which no refusal has composed yet.
        advertisedSteering = event.steers;
        queuesWhenBusy = event.queues;
        carries = {
          image: event.image,
          embeddedContext: event.embeddedContext,
        };
        onOffer = event.methods;
        agentSaid = event.agent;
        return;
      case "asked":
        onTheWire(event.turn);
        heard += 1;
        openAsks = [...openAsks, event.id];
        report(
          transcript.ask(
            event.id,
            event.message,
            event.fields,
            event.link,
            // The ROW of the agent that asked, which is what a lane is
            // drawn by: the wire names the call by its own id.
            event.parent === undefined ? null : toolKey(event.parent),
          ),
        );
        publish();
        return;
      case "askSettled":
        openAsks = openAsks.filter((one) => one !== event.id);
        report(transcript.settleAsk(event.id, event.outcome));
        publish();
        return;
      case "session":
        // A conversation that already has a name — one picked from the
        // agent's own list — carries it here, and the panel says it at once.
        title = event.title;
        enter(event.id);
        return;
      case "sessionTitled":
        // THE AGENT'S OWN NAME for the conversation. Published rather than
        // dropped: a product that draws a title has no other source for one,
        // and the title belongs to the session — {@link leaving} takes it
        // away with the conversation it named.
        title = event.title;
        publish();
        return;
      case "opening":
        // Which conversation is being opened, said before the request that can
        // be refused. This half asked for it, so it already knows.
        return;
      case "sessionOver":
        leaving();
        return;
      case "replayStarted":
        replaying = true;
        replayed = 0;
        loaded = true;
        return;
      case "replayEnded":
        replaying = false;
        // THE REPLAY'S END ENDS ITS LAST PARAGRAPH: what a kept replay closes
        // on is history, and nothing of a turn follows it to say so — so the
        // agent's next words, outside any turn, would be appended to the past.
        report(transcript.stopSaying());
        // ONE LINE FOR THE WHOLE REPLAY, and it is a count rather than a
        // transcript: a conversation of six hundred frames logging each of
        // them is how a resume becomes the longest thing in the file.
        if (replayed > 0) {
          log.info(
            { session: sessionId, frames: replayed },
            "dropped a session's replay; the caller's own rows are the record",
          );
        }
        replayed = 0;
        return;
      case "gone": {
        dead = true;
        // Before anything else: a form left live on a dead wire is a control
        // that does nothing, and pressing it is how a person finds out.
        leaving();
        identity = null;
        report(transcript.abandon());
        if (!stopped) notice(event.why);
        publish();
        return;
      }
      case "trouble":
        // SOMETHING FAILED WHERE NOBODY WAS WAITING — a permission mode the
        // agent would not take, a model it would not go back to, a question
        // this panel cannot draw. Already logged by the client; this is the
        // sentence a person reads, and a notice is where it is said.
        notice(event.message);
        return;
      case "compaction": {
        if (replaying) return;
        // A frame like any other: the turn it belongs to is the transcript's
        // to know before the product draws it ({@link Harness.turn}).
        onTheWire(event.turn);
        if (compacting?.id !== event.id)
          compacting = {
            id: event.id,
            rode: taughtAt !== null && heard === taughtAt,
          };
        const completed = event.status === "completed";
        if (completed) {
          primed = false;
          rearmedAfterFailure = false;
          if (!compacting.rode) taught = false;
        } else if (event.status !== "in_progress" && !rearmedAfterFailure) {
          primed = false;
          rearmedAfterFailure = true;
        }
        options.onCompaction?.({
          id: event.id,
          status: event.status,
          summary: event.summary,
          error: event.error,
          teaching: completed ? (compacting.rode ? "sent" : "next") : null,
        });
        if (completed) publish();
        return;
      }
    }
    // A MEMBER ADDED WITHOUT A CASE FAILS HERE, which is what keeps this door
    // and the union one fact rather than two.
    event satisfies never;
  };

  /** ... and the row a tool frame becomes, which is the conversation's. */
  const writeTool = (event: Extract<AgentEvent, { _tag: "tool" }>): void => {
    // THE PRODUCT'S HALF OF THE ROW, and the only thing this end knows about
    // what a call MEANS. A call the client could not positively name — the leg
    // matched this agent's own spelling against no server we handed over —
    // reaches the reader with an EMPTY list, so a reading is minted for one of
    // the product's own tools and for nothing that merely looks like one.
    //
    // The transcript copies what comes back and reads none of it, and a frame
    // the reader says nothing about passes `undefined` — which is what lets a
    // background task's own report stay a report rather than minting a row for
    // a call nobody made.
    const said = options.readCall(
      {
        mcp: event.mcp,
        asksThroughForm: event.asksThroughForm,
        input: event.rawInput,
        answer: event.answer,
        called: event.called,
        row: event.row,
        reply: event.reply,
        terminals: undefined,
      },
      readings.get(event.id),
    );
    if (said?.extra !== undefined) readings.set(event.id, said.extra);
    report(
      transcript.tool(event.id, {
        title: event.title,
        status: event.status,
        detail: event.detail,
        asked: event.asked,
        answered: event.answered,
        progress: event.progress,
        diffs: event.diffs,
        locations: event.locations,
        extra: said?.extra,
        untilNamed: said?.untilNamed,
        drawsAnswer: said?.drawsAnswer,
        parent: event.parent === undefined ? undefined : toolKey(event.parent),
        spawned: event.spawned,
        armed: event.armed,
        outlivesTurn: event.outlivesTurn,
        provisional: event.provisional,
      }),
    );
    publish();
  };

  /** The agent's own word about who it is, and what it does to the sign-in
   *  row. */
  const writeIdentity = (next: AuthStatus | null): void => {
    identity = next;
    // THE AGENT'S OWN WORD IS WHAT OFFERS THE SIGN-IN. `kind: "none"` is a
    // KNOWN logged-out agent — ACP's `-32000` is not the only way one asks
    // for a signature, and against the pair kolu ships it is not even the
    // first: MEASURED against the pinned adapter 0.81.2 over
    // agent-distro's `claude` 2.1.319, a signed-out `session/new`
    // SUCCEEDS, this notification arrives saying `{kind:"none"}`, and the
    // refusal does not come until the TURN. An offer published only by a
    // refused OPEN therefore never appeared at all on the one pair this
    // build pins: the panel drew a composer over an agent that could not
    // answer, and the sign-in button said the agent had offered nothing.
    //
    // AND IT IS WHAT WITHDRAWS IT: an agent that now names an account has
    // answered the question the row was asking, and a sign-in row over a
    // signed-in agent is a lie a person would press.
    //
    // A PROCESS THAT HAS STOPPED REPORTING says nothing either way: `null` is
    // an agent that has not spoken, which is not a claim about a signature.
    if (next === null) {
      publish();
      return;
    }
    if (next.kind === "none") offerSignIn(next.label);
    else withdrawSignIn();
    publish();
  };

  /**
   * THE ATTEMPT IN FLIGHT, as the row draws it — out of the client's own
   * account of what the sign-in is doing.
   *
   * A TERMINAL method is a process whose output IS the row, so the row says
   * what it has printed and whether it is still running; exit 0 is the whole
   * of "it worked" for every one of these CLIs. An AGENT method has no
   * process: what this end runs is the wait, so it is `running` until the
   * agent answers, and a page it sent somebody to rides the row.
   */
  const attemptOf = (said: SignIn | null): SigningIn["attempt"] => {
    if (said === null) return null;
    // A CHOOSER IS NOT AN ATTEMPT: nothing has been pressed, so nothing is
    // running. That state is the row's own CAUSE — a person asked to sign in
    // — and the methods beside it are what they are choosing from.
    if (said.kind === "choosing") return null;
    if (said.kind === "agent") {
      return {
        method: said.method,
        state: said.why === null ? "running" : "failed",
        output: said.why ?? "",
        code: null,
        link: said.link,
      };
    }
    return {
      method: said.method,
      state: said.running
        ? "running"
        : said.code === 0
          ? "succeeded"
          : "failed",
      // A COMMAND THAT NEVER RAN printed nothing, and the reason it did not is
      // the only output there is.
      output: said.why === null ? said.output : `${said.output}${said.why}\n`,
      code: said.running ? null : said.code,
      link: null,
    };
  };

  const report = (change: Change<Row>): void => {
    // NOTHING IS SAID AFTER A STOP. A turn still on the wire when the daemon
    // let go ends a moment later — settling its paragraph, withdrawing its
    // questions, writing a notice — and every one of those rows is one the
    // caller writes to disk for a conversation it has already finished with.
    // {@link stop} sends the single frame a shutdown owes a reader by hand.
    if (stopped || !says(change)) return;
    options.onChange({
      kind: "rows",
      upserts: change.upserts,
      removes: change.removes,
      appends: change.appends.map((one) => ({ ...one })),
    });
  };

  const state = (): HarnessState => ({
    // PHASE IS DERIVED, never kept: every fact it reports is already written
    // down somewhere else, and a flag beside them is a second answer free to
    // drift from the first. A refused open is OFFLINE with the process still
    // up, which is the one case `alive` alone gets wrong.
    phase:
      !alive() || refusal !== null
        ? "offline"
        : openAsks.length > 0
          ? "asking"
          : working()
            ? "working"
            : sessionId === null
              ? "starting"
              : "idle",
    sessionId,
    model,
    usage,
    options: settings,
    commands,
    servers,
    watching: transcript.watching(),
    openAsks,
    signIn: signInRow(),
    // THE STANDING FACT, not the row: what the handshake advertised, whether
    // or not there is anything on screen about signing in.
    methods: onOffer,
    identity,
    refusal,
    title,
    // WHAT THE AGENT'S LEG ADVERTISED at the handshake, read once.
    steers: advertisedSteering,
    queues: queuesWhenBusy,
    busySince: busyAt === null ? null : new Date(busyAt).toISOString(),
    taught,
  });

  const publish = (): void => {
    if (stopped) return;
    options.onChange({ kind: "state", state: state() });
  };

  /** A line of this end's own. `about` is the turn it is about, for a line a
   *  turn's ENDING writes: by the time the return reaches this end the wire
   *  may already be on the next turn, and the line is still the first one's. */
  const notice = (text: string, about?: string): void => {
    report(
      transcript.add(
        "notice",
        text,
        {},
        about === undefined ? {} : { turn: about },
      ),
    );
  };

  /** Whether there is still a subprocess to talk to. */
  const alive = (): boolean => !dead && !stopped;

  /** The model row, under whichever id has just named one — the picker's
   *  confirmed value, or the live id the agent's own channel reported. ONE
   *  reader for both, because they are the same question asked at two moments
   *  — and a header that took the NAME from one and the SIZE from the other
   *  would be describing two conversations. */
  const modelOf = (id: string, name: string | null): Model => ({
    id,
    name: name ?? id,
    // A `window` of `null` is a REFUSAL rather than a failure: a leg's table
    // answers for the models its picker names and for nothing else, and naming
    // one five times the real size in the line you would read to decide
    // whether to compact is worse than naming nothing. A leg that declares no
    // `windowIn` at all reads the same way — `@kolu/acp` is shared vocabulary
    // and the member is optional precisely so a leg written before it existed
    // stays legal.
    window: leg.models?.windowIn?.(labels, id) ?? null,
  });

  // ── bringing it up ───────────────────────────────────────────────────

  /**
   * THE MESSAGES THAT NEVER WENT, settled WHERE THEY ARE — as the conversation
   * ends ({@link leaving}), or as an ending that came back with nothing leaves
   * nothing ahead of them ({@link handOver}).
   *
   * A turn that waited here has no turn at the agent to have carried it, so
   * there is nothing to ask what became of it: the ending it is owed is THIS
   * end's. Its row stops saying it is waiting and takes the mark a refusal
   * takes — a person's with the words kept for `sendAgain`, a turn this end
   * started with none, since nobody typed it to send again — and ONE notice says
   * how many there were.
   *
   * Answers the ENDINGS it owes, for its caller to say at the end of its own
   * move: a caller acting on an ending acts on a transcript that has finished
   * moving ({@link runTurn}'s rule), and the conversation ending has more
   * moving to do after the rows are marked.
   *
   * `why` is the sentence this settling is done under: the conversation's own,
   * or {@link UNANSWERED_WAITING}'s when a turn came back with nothing.
   *
   * BEFORE {@link hostRows} IS CLEARED, because which of these rows are this
   * end's is the one thing about them only that set knows. And nothing is said
   * after a STOP, for {@link report}'s reason: a shutdown owes a reader exactly
   * one frame, and {@link stop} sends it by hand.
   */
  const settleWaiting = (
    why: string = CONVERSATION_ENDED,
  ): ReadonlyArray<TurnEnded> => {
    if (stopped) return [];
    const stranded = turns.waitingTurns();
    if (stranded.length === 0) return [];
    const said = `${why}, so ${stranded.length} message${
      stranded.length === 1 ? " was" : "s were"
    } not sent`;
    for (const ticket of stranded) {
      turns.leave(ticket);
      const { body } = withWords(ticket).payload;
      report(
        hostRows.has(ticket.key)
          ? transcript.refused(ticket.key)
          : transcript.refused(ticket.key, {}, body),
      );
    }
    notice(said);
    // THE CLOCK STOPS with the last of them, as it does for a turn that ends:
    // a conversation nobody is working in is not counting up from a wait.
    atWork();
    return stranded.map((ticket) => ({
      kind: "turn",
      row: ticket.key,
      outcome: "refused" as const,
      why: said,
      silent: true,
    }));
  };

  /**
   * ... AND THEY ARE SAID — once each, and after every row this end moved for
   * them is already out, so a caller acting on one acts on a transcript that
   * has finished moving ({@link runTurn}'s rule).
   *
   * A name rather than the loop twice, because the RULE is the point: the two
   * places that settle waiting turns differ in WHEN, and neither may say an
   * ending before its rows.
   */
  const sayEndings = (ended: ReadonlyArray<TurnEnded>): void => {
    for (const one of ended) options.onChange(one);
  };

  /** The conversation is over — replaced, reloaded, or dead. Everything this
   *  half keeps about it goes; the client has already let go of its own. */
  const leaving = (): void => {
    // NOTHING TO LEAVE BEFORE THE FIRST OPEN. A bring-up's own `session/load`
    // says the last conversation is over before it opens one, and this harness
    // was in none — so acting on it here would be this conversation reporting
    // the end of one it was never in.
    if (sessionId === null) return;
    agentActivity = null;
    saidUnanswered.clear();
    cancelledStuck.clear();
    ownTurnSaid = false;
    atWork();
    const ended = settleWaiting();
    sessionId = null;
    // ... and the agent's name for it goes with it: a title standing over the
    // next conversation names a chat nobody is in.
    title = null;
    readings.clear();
    hostRows.clear();
    openAsks = [];
    // ... AND THE NEXT CONVERSATION IS TAUGHT AGAIN. The standing prompt is
    // what an agent with no memory of this one needs first, and a new session
    // is exactly an agent with no memory of it.
    taught = false;
    loaded = false;
    primed = false;
    rearmedAfterFailure = false;
    taughtAt = null;
    compacting = null;
    usage = null;
    commands = [];
    // SAID LAST: the conversation has finished moving, and the turns that never
    // ran say so now.
    sayEndings(ended);
  };

  /** The harness is in this conversation now. */
  const enter = (id: string): void => {
    sessionId = id;
    refusal = null;
    // ... and there is nothing left to sign into — UNLESS the agent says there
    // is. This used to be unconditional, on the reasoning that a sign-in row
    // exists because an OPEN was refused: MEASURED, that is false for the pair
    // kolu ships, whose signed-out `session/new` succeeds. An open is no
    // longer evidence of a signature, so the offer stands until the agent's
    // own `_auth/status_update` stops saying `none`.
    if (identity?.kind !== "none") withdrawSignIn();
    publish();
  };

  /**
   * COME BACK TO A CONVERSATION — or, when the agent says there is no such
   * conversation, do what {@link HarnessOptions.whenLoadRefused} says.
   *
   * TWO UNLIKE THINGS ARE SPELLED THE SAME WAY on this wire, and reading them
   * alike is what killed the adapter. "The agent is broken" is a conversation
   * the agent cannot open at all; "the id is unknown to this CLI" is a fact
   * about a string the product wrote down, in its own file, for a store the
   * agent has since forgotten (its config dir moved, its history was pruned, a
   * different CLI answered). The agent REFUSED, which is the protocol's own
   * proof that it is there and talking. Killing it over a stale id and
   * spawning a replacement to read the same id again is a loop with a dead
   * panel at the end of it — four `the agent exited (code 0)` lines and no
   * conversation, which is where this came from.
   *
   * So a REFUSAL that is not an auth refusal reaches the policy, once, and
   * nothing is retried. An AUTH refusal does NOT: `-32000` says the agent will
   * not open ANY conversation for want of a signature, and a fresh session
   * asked for in the same breath is the same refusal again — that one keeps
   * its offer of a sign-in ({@link refusedOpen}). Anything that is not a
   * refusal at all — a load that never answered, a pipe that died — is the
   * broken agent, and it goes out of here the way it always did.
   *
   * WHAT `"fresh"` KEEPS is the transcript: it is the product's record of the
   * conversation, not the CLI's, and the rows in it are the product's whatever
   * the agent remembers. What it adds is the one thing a reader cannot see
   * otherwise — the break where the resumed conversation could not be
   * ({@link divider}, the same mark a `newSession` mints and under the same
   * rules), and a line carrying the agent's own sentence for why.
   */
  const load = async (id: string): Promise<void> => {
    try {
      await run(agent.loadSession(id));
      return;
    } catch (lost) {
      if (!(lost instanceof HarnessRefused) || lost.signIn === "signed-out") {
        throw lost;
      }
      // ... AND A PRODUCT THAT REPORTS IT GETS THE REFUSAL AS IT STANDS. The
      // conversation it asked for is the only one it has, and a different one
      // opened quietly in its place is a panel that looks resumed and is not.
      if (options.whenLoadRefused === "report") throw lost;
      // NOTHING LEFT TO COME BACK TO: the id is spent, and the open this
      // harness was asked for is over — a later re-entry is the CALLER's
      // restart, with a fresh process and a fresh `resume`.
      log.warn(
        { session: id, why: lost.why },
        "the remembered conversation is not one this agent has; opening a new one",
      );
      await freshInstead(lost.why);
    }
  };

  /** The new conversation a lost one leaves behind, with the break and the
   *  sentence that account for it.
   *
   *  The mark comes BACK OUT if the fresh session will not open either, for
   *  {@link newSession}'s reason: a break that broke nothing is a rule drawn
   *  across a transcript where nothing happened, and a retry stacks them. The
   *  NOTICE stays — the conversation really was not resumed, and that is true
   *  whatever happens next. */
  const freshInstead = async (why: string): Promise<void> => {
    const mark = divider("new session");
    report(mark.change);
    notice(
      `the previous conversation could not be resumed, so this is a new one: ${why}`,
    );
    try {
      await run(agent.newSession);
    } catch (cause) {
      if (mark.key !== null) report(transcript.remove(mark.key));
      throw cause;
    }
  };

  /** THE CONVERSATION THIS HARNESS WAS ASKED FOR ({@link
   *  HarnessOptions.opens}) — the one the caller named, a fresh one, or the
   *  one the agent's own store and the product's memory agree on. The
   *  BRING-UP's only: switching conversations after that is a verb
   *  ({@link Harness.loadSession}), and a second door here — the one a sign-in
   *  used to open — is how a signature taken in a conversation the person had
   *  moved on from put them back in the one they left. */
  const openConversation = async (): Promise<void> => {
    if (options.opens.kind === "resume") {
      await load(options.opens.id);
      return;
    }
    // ADOPTING IS THE CLIENT'S OWN OPEN: it is the half that can ask which
    // conversations this engine has stored, and the memory handed over is
    // what decides between the remembered one and the newest.
    if (options.opens.kind === "adopt") {
      await run(agent.boot);
      return;
    }
    await run(agent.newSession);
  };

  /**
   * WHAT A REFUSED OPEN LEAVES BEHIND, and whether anything is left to act on.
   *
   * Published rather than only thrown: a caller's error reaches a log, and the
   * panel a person is looking at would otherwise be an idle-looking composer
   * with no account of why nothing happens.
   *
   * `true` is the ONE refusal that keeps the subprocess: nobody is signed in,
   * which is ACP's own `-32000`, and the agent that refused is the agent the
   * sign-in has to run against. Killing it here is how the only remedy a
   * person is offered becomes unreachable.
   */
  const refusedOpen = (cause: unknown): boolean => {
    refusal = cause instanceof Error ? cause.message : String(cause);
    if (cause instanceof HarnessRefused && cause.signIn === "signed-out") {
      offerSignIn(cause.why);
      publish();
      return true;
    }
    publish();
    return false;
  };

  /**
   * WHAT THIS HARNESS REMEMBERS, as the client's two memories.
   *
   * The CONVERSATION's memory is the product's and arrives with the policy
   * that reads it ({@link Opening}): a caller that is TOLD which conversation
   * to open hands over none, and this end answers the honest nothing it had
   * always answered; a caller that ADOPTS hands over the port it keeps between
   * one serve of a directory and the next.
   *
   * The MODEL port is this end's either way: it answers the pin the caller
   * handed over — for the session being resumed and for any session this
   * harness opens after it, because the pin is the person's answer to "what
   * should this conversation run on" and the agent re-asserts its own default
   * over every open.
   */
  const memory: Memory =
    options.opens.kind === "adopt"
      ? options.opens.memory
      : { recall: Effect.succeed(null), remember: () => Effect.void };
  /** The model a PERSON chose, as the id they chose it under — handed in by
   *  the caller that remembered it, and kept current by the client's own write
   *  so that a conversation opened after a switch opens on the switch rather
   *  than on what was remembered at boot. */
  let wanted: string | null = options.model ?? null;
  const models: Models = options.models ?? {
    read: () => Effect.succeed(wanted),
    write: (_to, chosen) =>
      Effect.sync(() => {
        wanted = chosen;
      }),
  };

  // THE AGENT, and then the conversation. The client is built first and held,
  // so that the `try` below can stop it: the handshake and the open are one
  // sequence, a caller holds nothing until both end, and a refusal or a
  // deadline anywhere in it must not leave an adapter (and whatever it
  // spawned) running for every retry.
  //
  // The spawn and the handshake are the client's, and they happen on the first
  // verb that needs a process — which is the open below. OPENING the
  // conversation is this half's, because the rows a resume mints are ours.
  const agent: Agent = await run(
    make({
      id: options.agent,
      leg,
      command: adapter.command,
      args: adapter.args,
      ...(adapter.env === undefined ? {} : { env: adapter.env }),
      ...(adapter.unset === undefined ? {} : { unset: adapter.unset }),
      cwd: options.cwd,
      tools: () => options.mcpServers,
      ...(options.probes === undefined ? {} : { probes: options.probes }),
      memory,
      models,
      onEvent: emit,
    }),
  );
  // THE BRING-UP CAN BE ABANDONED: once the caller's signal aborts, the
  // process is stopped, which ends the handshake or the open in flight, and
  // no conversation is opened for a caller that has gone.
  const abandon = options.abandonWhen;
  /** Asked afresh each time: the signal is the caller's and aborts on its own
   *  clock, between any two of the awaits below. */
  const abandoned = (): boolean => abandon?.signal.aborted === true;
  const stopAbandoned = (): void => {
    if (abandon === undefined) return;
    void run(agent.stopWithReason(abandon.reason)).catch((cause: unknown) => {
      log.warn({ cause }, "an abandoned bring-up did not stop cleanly");
    });
  };
  /** Stop the process for the caller that left, and say so to it. */
  const leaveAbandoned = async (): Promise<never> => {
    if (abandon !== undefined) await run(agent.stopWithReason(abandon.reason));
    throw new HarnessUnavailable("the conversation was abandoned");
  };
  abandon?.signal.addEventListener("abort", stopAbandoned, { once: true });
  try {
    if (abandoned()) await leaveAbandoned();
    await openConversation();
  } catch (cause) {
    if (abandoned()) await leaveAbandoned();
    // Everything except the signature goes with the subprocess: a conversation
    // the agent would not open is a failure a caller cannot work around, and a
    // child left running with nothing to talk to is the leak.
    if (!refusedOpen(cause)) {
      await run(agent.stop);
      throw cause;
    }
  } finally {
    abandon?.signal.removeEventListener("abort", stopAbandoned);
  }
  // ... AND ONE THAT LANDED AFTER ALL is still abandoned: the open beat the
  // stop to the wire, and the caller that left is owed no conversation.
  if (abandoned()) await leaveAbandoned();

  // ── the verbs ────────────────────────────────────────────────────────

  /**
   * WHAT ACTUALLY GOES ON THE WIRE under a message: the standing prompt the
   * first time this session is spoken to, and again under the message the
   * agent will compact before it reads ({@link HarnessOptions.compacts}),
   * then the body.
   *
   * The body is the CALLER'S, whole — what a person typed with whatever the
   * product puts above it. The teaching is this end's because WHEN it rides is
   * a fact about the session, which is the thing this file owns; the WORDS are
   * the caller's too ({@link HarnessOptions.teaching}).
   */
  const bodyOf = (body: string): string => {
    const compacts = options.compacts;
    const due =
      compacts !== undefined &&
      !primed &&
      (usage === null ? loaded : compacts(usage));
    if (taught && !due) return body;
    if (due) primed = true;
    taughtAt = heard;
    taught = true;
    // A PRODUCT WITH NOTHING TO TEACH hands over no words, and its first
    // message then goes out exactly as it composed it: a blank line above it
    // is a first line an agent reads.
    const words =
      typeof options.teaching === "string"
        ? options.teaching
        : options.teaching();
    return words === "" ? body : `${words}\n\n${body}`;
  };

  const runTurn = async (ticket: Loaded): Promise<void> => {
    // WHAT THIS TURN IS SENDING, off the ticket it was opened with: the words
    // wait there for as long as the turn does, because a turn can wait here
    // before anything reaches the wire.
    const { body, blocks } = ticket.payload;
    // WHAT THE AGENT HAD SAID WHEN THIS TURN BEGAN. A turn that ends with the
    // number where it was is one the agent answered with nothing at all, which
    // is a thing a product may want to say out loud and cannot work out
    // afterwards: rows minted meanwhile may belong to another turn entirely.
    const quietAt = heard;
    let outcome: TurnEnded["outcome"] = "ended";
    let why: string | null = null;
    try {
      // NAMED by its row, so every frame of it comes back saying so — in the
      // order of the wire, which is what decides where its paragraph ends
      // ({@link Transcript.answering}).
      const stopReason = await run(agent.prompt(blocks, ticket.key));
      report(transcript.sent(ticket.key));
      if (stopReason === "cancelled") {
        outcome = "cancelled";
        // STILL WAITING, SO NOTHING RAN IT: the row says so itself, keeping a
        // person's words to send again, and is no line of the press's.
        if (transcript.waiting(ticket.key)) {
          report(
            transcript.cancelled(
              ticket.key,
              hostRows.has(ticket.key) ? undefined : body,
            ),
          );
        } else if (!ticket.stopped || !cancelSaid) {
          // ONE PRESS, ONE LINE: a cancel nobody asked for is always news, and
          // the turns a press stopped all say the one thing it did.
          cancelSaid = ticket.stopped;
          notice("the turn was cancelled", ticket.key);
        }
      }
    } catch (cause) {
      why = cause instanceof Error ? cause.message : String(cause);
      if (cause instanceof HarnessRefused) {
        outcome = "refused";
        why = cause.why;
        // THE WORDS STAY THE PERSON'S, with what it would take to send them
        // again kept beside the row ({@link Harness.sendAgain}).
        report(
          transcript.refused(
            ticket.key,
            refusalMark(ticket.key, cause.signIn),
            body,
          ),
        );
        // A TURN REFUSED FOR WANT OF A SIGNATURE IS THE OTHER DOOR onto the
        // sign-in, and on the pinned pair it is the FIRST one a person reaches:
        // the conversation opened, the composer was there, and `-32000` is what
        // came back from the turn. Without this the only remedy stayed off the
        // screen for the whole life of a process that had already said exactly
        // what was wrong.
        if (cause.signIn === "signed-out") {
          offerSignIn(cause.why);
          publish();
        }
      } else {
        // NOTHING CAME BACK: the agent may have the message already, so no
        // retry is offered — an offered duplicate is worse than none.
        outcome = "unanswered";
        // ... AND A TURN THAT SPOKE DID ARRIVE: offering to send words again
        // that the agent visibly worked on is the duplicate this mark exists
        // to prevent. What the conversation said is not this turn's when its
        // row is still waiting: nothing took that one up.
        if (heard === quietAt || transcript.waiting(ticket.key)) {
          report(transcript.unanswered(ticket.key));
        }
      }
      notice(`the turn could not be run: ${why}`, ticket.key);
    } finally {
      const last = turns.leave(ticket);
      // ... and the clock stops with the last of them: an idle conversation
      // counting up from a turn that ended is a panel saying work is going on.
      atWork();
      // A turn that ends while ANOTHER is still running has nothing true left
      // to say about the conversation, and saying it anyway marks a working
      // panel idle. Its paragraph is still finished — unless the next turn's
      // first words reached this end before this return did, in which case
      // the wire already finished it and the open paragraph is the next
      // turn's ({@link Transcript.over}).
      const over = transcript.over(ticket.key);
      report(last ? plus(over, transcript.settle()) : over);
      // THE ENDING TURN'S OWN ROW stops waiting too: one marked as queued
      // behind another that ends while a third still runs never becomes the
      // head, and would say it is waiting for ever.
      report(transcript.taken(ticket.key));
      // ... and so does the row of whatever the agent has now — but only after
      // an ending the agent MOVES ON from. One cancel ends every prompt it
      // holds, and a closed pipe ends them all too, so after those the next
      // turn's row waits for its own frames or its own answer ({@link go}
      // decides the marks of a turn that waited here).
      const head = turns.head;
      if (head !== null && (outcome === "ended" || outcome === "refused")) {
        report(transcript.taken(head.key));
      }
      publish();
      // SAID LAST, and once: every row this turn moved is already out, so a
      // caller acting on the ending acts on a transcript that has finished
      // moving. Nothing is said after a stop, for {@link report}'s reason.
      if (!stopped) {
        options.onChange({
          kind: "turn",
          row: ticket.key,
          outcome,
          why,
          silent: heard === quietAt,
          ...(cancelledStuck.delete(ticket.key) ? { stuck: true } : {}),
        });
        // ... AND THE TURN BEHIND IT GOES NOW, in this same tick: the ending
        // above is the news the end that started this turn was waiting on, and
        // the call has returned. Never after a stop, and never before.
        handOver(outcome);
      }
    }
  };

  /** A turn is OPENED with the words it will send, going out now or waiting
   *  here for the turns ahead of it to end. Either is work in progress, so the
   *  clock and the watches start on it. */
  const openTurn = (key: string, sending: Sending): Loaded => {
    const ticket = turns.open(key, openerOf(key));
    // ... THE WORDS RIDE THE TICKET, from here on: {@link Loaded} is that
    // assignment, made once, in the one place a ticket is minted.
    ticket.payload = sending;
    atWork();
    return withWords(ticket);
  };

  /** WHO OPENED A TURN: a row this end minted ({@link hostRows}) is a turn this
   *  end started, and every other deliverable row is a person's, whichever verb
   *  sent it. Read here rather than passed in, so that no verb can say it twice
   *  or say it wrong — {@link sendAgain} sends rows both ends minted. */
  const openerOf = (key: string): Opener =>
    hostRows.has(key) ? "host" : "person";

  /**
   * THE NEXT TURN GOES — if one is waiting here, and the ending that made room
   * for it has been reported.
   *
   * THIS IS THE RULE, IN ONE PLACE. A turn of the other opener is held back
   * because the ending ahead of it has not reached the end that has to act on
   * it, and the return of `onChange` above is that end acting on it. One at a
   * time, in the order they were opened: the next waiting turn goes when THIS
   * one has ended, which is the next call here.
   *
   * AN UNANSWERED ENDING IS THE ONE THAT DOES NOT HAND OVER. It is how a closed
   * pipe arrives — before the conversation's own over — and a message sent into
   * one is a message whose fate nobody can state: its row would take
   * `unanswered`, which offers no retry, for words that certainly never reached
   * anybody. So the waiting turns are settled HERE instead, as the conversation
   * ending settles them, with a sentence of their own: nothing may be left
   * waiting with no ending ahead of it to move it.
   */
  const handOver = (outcome: TurnEnded["outcome"]): void => {
    // NOTHING TO HAND IT TO — a turn that came back with nothing, a pipe that
    // has closed, a conversation that has ended — SETTLES WHAT IS WAITING
    // rather than walking away from it, and says what became of it once its
    // rows are out ({@link settleWaiting}'s own reason for answering them).
    //
    // AND ONLY THEN. `turns.next` being `null` is not the same fact: it is
    // `null` whenever the OLDEST ticket is STILL AT THE AGENT — a turn of this
    // end's waiting behind turns a person sent, whose second turn the agent is
    // on — and that is the queue working, not the conversation ending. What
    // waits there stays where it is, and goes on a later ending.
    if (outcome === "unanswered" || !alive() || sessionId === null) {
      sayEndings(
        settleWaiting(
          outcome === "unanswered" ? UNANSWERED_WAITING : undefined,
        ),
      );
      return;
    }
    const next = turns.next;
    if (next === null) return;
    // WHAT IS AT THE AGENT NOW decides the row's mark, exactly as `send`
    // decides it for a turn that never waited — and a turn of the agent's own
    // still counts.
    const ahead = aheadOf();
    turns.went(next);
    go(withWords(next), ahead);
  };

  /**
   * ONE TURN ON THE WIRE: the row's mark, the paragraph, and the turn started.
   *
   * THE MARK IS DECIDED BOTH WAYS. With a turn ahead at the agent the row is
   * `queued` — it is next in line there — and it is TAKEN off when nothing is
   * ahead, which is what a turn that waited here needs: its row said `queued`
   * while it waited, and the moment it goes there is nothing ahead of it any
   * more. Leaving the mark for the agent's first frame would say a message is
   * still waiting while the agent is working on it.
   *
   * `ahead` is computed by the CALLER, before this ticket joined the turns at
   * the agent: what a message is waiting for is what was there ahead of it.
   */
  const go = (ticket: Loaded, ahead: boolean): void => {
    report(
      ahead ? transcript.queued(ticket.key) : transcript.taken(ticket.key),
    );
    report(transcript.begins());
    // THE WATCHES FOLLOW THE TURN THAT IS AT THE AGENT NOW: the one ahead has
    // gone, so what this end must keep an eye on is a different ticket — a
    // turn handed over here was never armed for, because the watch was
    // disarmed when the agent had nothing.
    atWork();
    publish();
    void runTurn(ticket);
  };

  /**
   * A PROMPT THE AGENT SAYS IT IS IDLE OVER, still unanswered.
   *
   * The one way this was measured to happen — a prompt folded into a turn the
   * agent started by itself — is answered by the pinned Claude adapter itself
   * since 0.87.0 (kolu carried it as a patch before; `@kolu/acp-claude`'s
   * `adapter/patches/README.md`), and this is the guard for the next one: when
   * the agent has said `idle` and the oldest prompt of ours is still unanswered
   * {@link UNANSWERED_AFTER_MS} later, that is said — once per prompt, in the
   * log and as a line in the chat.
   *
   * A TURN THIS END STARTED, when it is the ONLY turn AT THE AGENT, is then
   * ended by this end: `session/cancel`, once. The adapter answers it
   * `cancelled` when its force-cancel grace runs out (measured at 0.81.2:
   * thirty seconds), and the ending carries {@link TurnEnded.stuck} so the product
   * that started it can send its words again. Safe because the condition is
   * `idle`: a turn the adapter holds open for a background subagent reads
   * `running` for the whole hold (measured), so it never meets it. Only when
   * it is the only one AT THE AGENT, because `session/cancel` ends EVERY turn
   * in flight — and a turn WAITING HERE is not one of those, so a person's
   * message behind a turn this end started no longer keeps it from being
   * cancelled. What it does then is go, which is where it was going to.
   *
   * A PERSON'S message is never cancelled for them — only said. What releases
   * it is the line's to say: their next message, or — when a turn is waiting
   * here behind it, and the next message would wait as well — Stop. A turn of
   * ours with another TURN OF OURS behind it is said too, and stays WATCHED:
   * saying it is not dealing with it, so once the turns behind it have ended
   * and the agent still says idle, it is cancelled then.
   *
   * Re-armed on every move of either fact, and disarmed the moment they stop
   * holding: the agent going back to work, or the turn ending.
   */
  const watchUnanswered = (): void => {
    const stuck = agentActivity === "idle" ? turns.head : null;
    if (stuck === null || !owedWatch(stuck.key)) {
      unansweredCheck?.();
      unansweredCheck = null;
      return;
    }
    if (unansweredCheck !== null) return;
    const since = clock.now();
    unansweredCheck = clock.after(UNANSWERED_AFTER_MS, () => {
      unansweredCheck = null;
      if (
        stopped ||
        agentActivity !== "idle" ||
        turns.head !== stuck ||
        !owedWatch(stuck.key)
      ) {
        return;
      }
      saidUnanswered.add(stuck.key);
      const waitedMs = clock.now() - since;
      const waited = Math.round(waitedMs / 1000);
      if (!hostRows.has(stuck.key) || turns.atAgent > 1) {
        log.warn(
          { row: stuck.key, waitedMs },
          "the agent says it is idle and has not answered this prompt",
        );
        // WHAT RELEASES IT DEPENDS ON WHAT IS BEHIND IT. A message of a
        // person's is released by their next one — unless a turn is waiting
        // HERE behind it, where the next message would wait as well, and the
        // press that does reach it is **Stop**.
        const release =
          turns.waitingTurns().length === 0
            ? "sending another message releases it"
            : "Stop releases it";
        notice(
          `the agent says it is idle, and has not answered this message in ${waited}s — ${release}`,
          stuck.key,
        );
        return;
      }
      log.warn(
        { row: stuck.key, waitedMs },
        "the agent says it is idle and has not answered a turn this end started — cancelling it",
      );
      notice(
        `the agent says it is idle, and has not answered this in ${waited}s — kolu cancelled it, and what it carried goes out again`,
        stuck.key,
      );
      // ITS OWN ENDING says the rest: no second "the turn was cancelled".
      stuck.stopped = true;
      cancelSaid = true;
      cancelledStuck.add(stuck.key);
      void run(agent.cancel).catch((err: unknown) => {
        log.warn(
          { err, row: stuck.key },
          "could not cancel a turn the agent left unanswered",
        );
      });
    });
  };

  /** WHETHER A STUCK PROMPT STILL OWES THE WATCH ANYTHING: a person's message
   *  until it has been said; a turn this end started until it has been
   *  cancelled — and, once said, only when the agent has nothing else of ours,
   *  since that is the one thing that can change what is owed. A turn waiting
   *  HERE is not at the agent, so it changes nothing about that. */
  const owedWatch = (key: string): boolean =>
    hostRows.has(key)
      ? !cancelledStuck.has(key) &&
        (!saidUnanswered.has(key) || turns.atAgent === 1)
      : !saidUnanswered.has(key);

  /**
   * A TURN OF THE AGENT'S OWN THAT DOES NOT END, said in the log.
   *
   * While the agent is in a turn it started, with none of ours in flight,
   * every wake waits behind it — and a `running` that never clears is the
   * stall this conversation exists to say out loud. After
   * {@link OWN_TURN_LONG_MS} of it, one `warn`, once per such turn.
   */
  const watchOwnTurn = (): void => {
    const long = agentActivity === "running" && !turns.busy && !ownTurnSaid;
    if (!long) {
      ownTurnCheck?.();
      ownTurnCheck = null;
      return;
    }
    if (ownTurnCheck !== null) return;
    const since = clock.now();
    ownTurnCheck = clock.after(OWN_TURN_LONG_MS, () => {
      ownTurnCheck = null;
      if (stopped || agentActivity !== "running" || turns.busy) return;
      ownTurnSaid = true;
      log.warn(
        { runningMs: clock.now() - since },
        "the agent has been in a turn of its own for ten minutes — anything waiting for the conversation to be idle is still waiting",
      );
    });
  };

  /**
   * Run one prompt as a turn, for a row that is already on screen — THE ONE
   * LANE, whoever's words they are and whichever verb sent them
   * ({@link prompt}, {@link hostTurn}, {@link sendAgain}).
   *
   * TWO THINGS CAN HAPPEN TO IT. A turn of the SAME opener as the ones at the
   * agent goes on the wire exactly as every turn always did, and what the agent
   * does with a second one is the agent's own business — it holds it behind the
   * first and runs it next. A turn of the OTHER opener WAITS HERE instead, and
   * goes when the turns ahead of it have ended and their endings have been
   * reported ({@link handOver}).
   *
   * ITS OPENER IS THE ROW'S, read here ({@link openerOf}) rather than passed by
   * the verb: three verbs reach this lane, one of the three sends rows this end
   * minted, and a rule that each has to remember is a rule with three places to
   * get it wrong.
   */
  const send = (
    key: string,
    body: string,
    blocks: ReadonlyArray<ContentBlock>,
  ): void => {
    // READ BEFORE THE TICKET EXISTS, because what a message is waiting for is
    // what was there AHEAD of it: a turn does not queue behind itself.
    const ahead = aheadOf();
    const ticket = openTurn(key, { body, blocks });
    if (ticket.waiting) {
      // NEXT, NOT YET GIVEN TO THE AGENT: the words wait on the ticket, the row
      // takes the mark a message the agent holds takes, and the state says the
      // conversation is at work. Nothing of it is on the wire.
      report(transcript.queued(key));
      publish();
      return;
    }
    go(ticket, ahead);
  };

  /**
   * Put the words INTO the turn that is running, and say what became of them.
   *
   * `handled` means they are accounted for — in the running turn, or marked on
   * their own row as not delivered — and `prompt` means send them the ordinary
   * way, which is the safe direction and the only one this fails in.
   *
   * THE TWO ANSWERS THAT NEED THE TICKET are *nothing to steer* and *not
   * taken*. A turn that simply finished under the steer makes these words an
   * ordinary prompt; a turn a person STOPPED makes starting a fresh one with
   * them this end un-cancelling on their behalf. The two are the same answer on
   * the wire and only the ticket the steer was aimed at tells them apart
   * ({@link Turn.stopped}).
   *
   * *NOT TAKEN* IS NOT *NOTHING TO STEER*: the agent did not say its turn was
   * over, so an ordinary prompt goes only to an agent that holds a busy one
   * behind its turn. To any other it would be a second prompt mid-turn, which
   * such an agent refuses or takes as a replacement for the turn it is on — so
   * the words are kept on their row instead, with nothing on the wire.
   */
  const steerInto = async (
    key: string,
    body: string,
    aimed: Turn<Sending>,
  ): Promise<"handled" | "prompt"> => {
    // Belt to the brace of `state.steers`: an agent with no steering is never
    // asked, and a caller that got it wrong loses nothing at all.
    if (leg.steering === null) return "prompt";
    try {
      const went = await run(agent.steer(body));
      if (went === "taken") {
        // ... and the words are part of the turn they landed in: its row
        // answers that turn's message, and opens no turn of its own.
        report(transcript.steered(key, aimed.key));
        return "handled";
      }
      if (aimed.stopped) {
        report(transcript.refused(key));
        notice(CANCELLED_UNDER_IT);
        publish();
        return "handled";
      }
      if (went === "not-taken" && !queuesWhenBusy) {
        report(transcript.refused(key, {}, body));
        notice(NOT_TAKEN);
        publish();
        return "handled";
      }
      return "prompt";
    } catch (cause) {
      // WHICH failure it was is the wire's reading, not ours — it is what
      // knows whether anything answered — and it is the one fact the row's two
      // faces are drawn out of.
      if (cause instanceof HarnessRefused) {
        report(transcript.refused(key, refusalMark(key, cause.signIn), body));
        if (cause.signIn === "signed-out") offerSignIn(cause.why);
      } else {
        report(transcript.unanswered(key));
      }
      notice(
        `the message could not be steered into the turn: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      publish();
      return "handled";
    }
  };

  /** THE AGENT IS THERE AND IN A CONVERSATION, or there is nothing to send to.
   *  A dead agent is the CALLER's to replace — with the rows it holds and the
   *  session it was in — so nothing here quietly starts a second process. */
  const inConversation = (): void => {
    if (!alive() || sessionId === null) {
      throw new HarnessUnavailable("the agent has no session open");
    }
  };

  /**
   * SEND IT, with whatever was attached to it.
   *
   * THE BLOCKS ARE BUILT BEFORE THE ROW IS MINTED, which is the whole of the
   * refusal rule: an attachment this agent cannot be sent, or one over the
   * cap, throws before anything is drawn — so a person sees their own message
   * still theirs to send with a sentence saying why, rather than a sent row
   * whose picture the model never got.
   *
   * THE ROW CARRIES WHAT IT WAS HANDED ({@link PersonSaid.extra}) — the same
   * row whether it was minted a moment ago or restored from the caller's
   * store, which is why "send again" on an old message works: the files are
   * read off their paths either way. A browser keeps its own thumbnail for the
   * rows it minted this session; no picture rides this wire.
   *
   * STEERING IS THE ASKED-FOR EXCEPTION, and every condition on it is a
   * condition on the ask: somebody made the gesture, the agent advertised that
   * it takes one, and there is a turn at the agent to put the words in. Any of those missing and this is a
   * plain prompt. An agent that advertises steering but promises NO queue
   * takes a busy send through steering whether it was asked for or not — a
   * second ordinary prompt can overwrite such an agent's pending turn, leaving
   * the first request unanswered forever (olai measured it on opencode) — and
   * that one condition is on the words actually going: a message that waits
   * here is not a busy send at all.
   *
   * AND A MESSAGE WITH FILES ON IT IS NEVER STEERED, whoever asked: the steer
   * carries one text block, so steering it would deliver the words and drop
   * the files. The words and the files go together the ordinary way instead.
   */
  const prompt = async (
    said: PersonSaid<Row>,
    steer: boolean,
  ): Promise<{ rowId: string }> => {
    inConversation();
    const attached = await blocksOf(said.files, carries);
    // A message written behind a running turn leaves that turn's paragraph
    // open: the reply goes on growing above it (`Transcript.user`).
    const { key, change } = transcript.user(said.text, said.extra);
    report(change);
    // WHICH turn a steer is aimed at, read and KEPT: by the time it answers,
    // that turn may be over. The one the agent is working on, which is the
    // oldest turn AT THE AGENT — a turn waiting here has not been given to it,
    // and interrupting a turn that has not started is nothing at all.
    const aimed = turns.head;
    const body = bodyOf(said.body);
    if (
      aimed !== null &&
      advertisedSteering &&
      // THE STEER NOBODY ASKED FOR IS ONLY FOR WORDS THAT ARE GOING. It is
      // there for the agent that promises no queue, whose pending turn a second
      // ordinary prompt can overwrite — and a message that waits here is not
      // being sent at all, so there is nothing to overwrite and nothing to
      // steer into. One somebody ASKED for is aimed at the turn that is
      // running, and the ask is the ask.
      (steer || (!queuesWhenBusy && !turns.waits("person"))) &&
      // A MESSAGE WITH FILES IS NEVER STEERED. A steer carries ONE text block
      // and nothing else — that is the shape of the steering extension — so
      // steering a message with a picture on it would deliver the words and
      // silently drop the picture, which is the one failure a composer with a
      // chip in it must never have. It goes the ordinary way instead: the
      // blocks below carry every attachment, and a turn in flight means it
      // queues rather than vanishes.
      attached.length === 0
    ) {
      // The row is on screen before the round trip: a steer takes a deadline,
      // and a person's words must not wait on it to be drawn.
      publish();
      const went = await steerInto(key, body, aimed);
      // A steer that LANDED starts nothing here — the words are in a turn this
      // file already owns — so no ticket and no queued mark.
      if (went === "handled") return { rowId: key };
    }
    send(key, body, [{ type: "text", text: body }, ...attached]);
    return { rowId: key };
  };

  /** A TURN THIS END STARTS — nobody typed it. A prompt in every way that
   *  matters: the standing prompt rides it if it is the first message of the
   *  conversation, it waits behind whatever is running, and its row takes
   *  every delivery mark a person's does. It is never steered: such words are
   *  ABOUT a world that has moved, and a turn that is still working will be
   *  told when it ends.
   *
   * ... AND WHILE A PERSON'S TURN IS AT THE AGENT IT WAITS HERE, for the rule
   * `send` keeps: the end that typed has to hear how its turn ended before this
   * one is taken up. */
  const hostTurn = async (
    row: RowContent<Row>,
    text: string,
  ): Promise<{ rowId: string }> => {
    inConversation();
    // ... answering no turn: it opens one of its own, as a person's message
    // does, and so leaves a running turn's paragraph open.
    const { key, change } = transcript.write(row, { turn: null });
    // ... and the class is told that THIS row takes a turn's delivery marks,
    // which is the one thing it cannot read off a row whose kind is the
    // caller's own word.
    hostRows.add(key);
    report(change);
    const body = bodyOf(text);
    send(key, body, [{ type: "text", text: body }]);
    return { rowId: key };
  };

  /**
   * THAT ROW, SENT AGAIN — the gesture a refused message offers.
   *
   * The row is the one already on screen: it is marked waiting, taken, sent or
   * refused again exactly as a fresh prompt's row would be, and nothing new is
   * minted. What goes on the wire is the caller's again, because a product
   * that wrote something above the words the first time writes it again, and
   * the files are named afresh for the same reason — a path the row carries
   * may be gone, and the bytes are read at this moment rather than the last
   * one.
   *
   * THE GATE IS THE TRANSCRIPT'S OWN BOOKKEEPING: a row is re-sendable only
   * while it is holding an undelivered prompt ({@link Transcript.undelivered}),
   * which is exactly a row nothing RAN whose words were kept — refused by the
   * agent, or a person's cancelled while it waited — and that has not gone
   * since. A row that went, a row nothing ever answered about, and a row this
   * conversation never minted are all refused by name.
   */
  const sendAgain = async (
    rowId: string,
    body: string,
    files: ReadonlyArray<PromptFile>,
  ): Promise<void> => {
    inConversation();
    if (transcript.undelivered(rowId) === null) {
      throw new HarnessRefused(
        "that message is not waiting to be sent again",
        "no",
        false,
      );
    }
    // THE BLOCKS BEFORE THE ROW MOVES, which is the refusal rule every send
    // keeps: a file that cannot travel refuses here, and the row stays exactly
    // as it was — still the person's, still offering the same gesture.
    const attached = await blocksOf(files, carries);
    // THE PRESS IS ANSWERED AT ONCE: the row stops saying it was not sent the
    // moment it goes again, rather than when the turn it starts ends — and a
    // message sent while a turn of THIS END's is at the agent waits HERE, so
    // what the row says next is `queued`, exactly as a new message's would.
    report(transcript.sent(rowId));
    send(rowId, body, [{ type: "text", text: body }, ...attached]);
  };

  /** THE CONVERSATIONS THIS ENGINE HAS STORED, asked of the process already
   *  running. Refused rather than spawned for: a second adapter is a second
   *  handshake and a second credential read for a list this one can answer. */
  const sessions = async (): Promise<ReadonlyArray<Stored>> => {
    if (!alive()) throw new HarnessUnavailable("the agent is not running");
    return await run(agent.sessions);
  };

  const cancel = async (): Promise<void> => {
    if (!alive() || sessionId === null) return;
    // ... and every ticket in flight remembers being stopped, which is what a
    // steer still on the wire is read against ({@link steerInto}). The
    // questions the turn was holding go back unanswered at the client, which
    // is where the promise each of them is lives.
    turns.stopping();
    cancelSaid = false;
    try {
      await run(agent.cancel);
    } finally {
      publish();
    }
  };

  const answer = async (
    askId: string,
    answers: ReadonlyArray<AskAnswer> | null,
  ): Promise<boolean> => await run(agent.answer(askId, answers));

  const setOption = async (id: string, value: string): Promise<void> => {
    inConversation();
    await run(agent.setSetting(sessionId ?? "", id, settingValueOf(id, value)));
    publish();
  };

  const newSession = async (): Promise<void> => {
    // A LIVE AGENT, NOT AN OPEN CONVERSATION: after a bring-up the agent
    // refused for want of a signature the process is kept and no conversation
    // is open, and asking for a new one is how a product opens the first.
    if (!alive()) throw new HarnessUnavailable("the agent is not running");
    // THE ROWS GO INSTEAD OF A BREAK, for a product that clears: a new session
    // and the wipe beside it are then the same movement, and the wipe is the
    // one that already holds every rule about the order it happens in
    // ({@link clearSession}). Nothing of the caller's own is held, because a
    // product that clears keeps no rows this instance did not mint.
    if (options.whenNewSession === "clear") {
      await clearSession([]);
      return;
    }
    // THE HISTORY STAYS — which is the whole of what separates this verb from
    // the wipe beside it. A conversation ends and another begins in ONE
    // transcript, with the divider between them; that is the product. The
    // counters are monotonic for the life of the process, so the divider and
    // everything after it sorts below what is already there.
    const mark = divider("new session");
    report(mark.change);
    try {
      // The conversation just left is ENDED at the agent before the next one is
      // opened, rather than left running beside it: the client closes it.
      await run(agent.newSession);
    } catch (cause) {
      // A BREAK THAT BROKE NOTHING COMES BACK OUT. The divider says one thing
      // — the agent's memory was reset — and a conversation that would not
      // open has reset nothing a reader needs told about. Left standing, it is
      // also what a retry stacks on: the owner's screenshot was four
      // `— NEW SESSION —` lines with no conversation between them, one per
      // attempt, over a host whose adapter would not open a session.
      if (mark.key !== null) report(transcript.remove(mark.key));
      // SAID BEFORE IT IS THROWN: a conversation that would not open leaves a
      // panel with a composer and nothing to explain it, and the caller's own
      // error reaches a log rather than this screen.
      refusedOpen(cause);
      throw cause;
    }
    publish();
  };

  /**
   * ... AND THE WIPE BESIDE IT: the agent's memory is reset AND the
   * conversation is deleted. Two verbs rather than one with a flag, because
   * what a person loses is the whole difference between them.
   *
   * IT LIVES HERE, not at the caller, because the rows are this harness's and
   * so is everything kept beside them — which call has been named, what each
   * was armed with, which deaths have been announced, which calls a turn
   * walked away from. A caller that emptied its own mirror of the rows left
   * that standing, and the next conversation's first tool call (an agent
   * numbers them from one again) landed on a row still held here, said
   * nothing new, and reached nobody.
   *
   * NO DIVIDER IS MINTED: a break is drawn between two conversations a reader
   * can see, and this one leaves nothing above it to divide.
   *
   * THE ROWS GO LAST, once the next conversation is open — an open that is
   * refused has reset nothing, and a wipe that ran anyway would have traded a
   * transcript for a failure. `held` is the ids the caller holds that this
   * instance never minted ({@link Transcript.clear}).
   */
  const clearSession = async (held: ReadonlyArray<string>): Promise<void> => {
    if (!alive()) throw new HarnessUnavailable("the agent is not running");
    try {
      await run(agent.newSession);
    } catch (cause) {
      refusedOpen(cause);
      throw cause;
    }
    report(transcript.clear(held));
    publish();
  };

  /**
   * MOVE TO ANOTHER CONVERSATION WITHOUT LEAVING THIS PROCESS.
   *
   * The agent is already running, already signed in and already holding its
   * hands; a product that switched by stopping this harness and starting
   * another would pay for a spawn, a handshake and a credential read to read a
   * conversation the process on the other end of the pipe can simply load.
   *
   * WHAT IT DOES TO THE TRANSCRIPT is what a new session does
   * ({@link HarnessOptions.whenNewSession}): a product that DIVIDES gets the
   * break between the two — the one that would not open takes its mark back
   * out, the same rule {@link newSession} keeps — and one that CLEARS gets the
   * rows of the conversation it left taken away once the next one is open. The
   * replay the agent then sends is {@link HarnessOptions.whenReplayed}'s, and
   * a conversation this agent does not have is
   * {@link HarnessOptions.whenLoadRefused}'s, exactly as at the bring-up.
   */
  const loadSession = async (id: string): Promise<void> => {
    if (!alive()) throw new HarnessUnavailable("the agent is not running");
    // THE ROWS GO FIRST for a product that CLEARS, which is the one place the
    // order differs from the wipe beside it ({@link clearSession}): the
    // conversation being loaded REPLAYS itself as it opens, and a wipe that
    // ran afterwards would take that replay — the only copy such a product
    // has of the chat it has just moved to — away with the one it left. What
    // it costs is a panel left empty by a load that is then refused, and that
    // refusal is something the product is told about
    // ({@link HarnessOptions.whenLoadRefused}) rather than a transcript
    // nobody can see.
    if (options.whenNewSession === "clear") report(transcript.clear([]));
    const mark = divider("new session");
    report(mark.change);
    try {
      await load(id);
    } catch (cause) {
      if (mark.key !== null) report(transcript.remove(mark.key));
      refusedOpen(cause);
      throw cause;
    }
    publish();
  };

  /**
   * HOW A SETTING'S NEW VALUE GOES ON THE WIRE, which is two shapes and not
   * one: a select's value is the row's own id and a BOOLEAN is a boolean — the
   * pinned Claude adapter refuses the string `"true"` for its FAST MODE toggle
   * outright (`Invalid value for config option fast`).
   *
   * The string stays padi's whole vocabulary: a wire that carried two value
   * types would be a second thing for every layer above to get right, and the
   * one end that knows which settings are booleans is this one — it read the
   * advertisement.
   */
  const settingValueOf = (id: string, value: string): string | boolean => {
    const option = settings.find((one) => one.id === id);
    if (option?.kind !== "boolean") return value;
    if (value !== "true" && value !== "false") {
      throw new HarnessRefused(
        `\`${option.name}\` is a switch and takes \`true\` or \`false\`, not \`${value}\``,
        "no",
        false,
      );
    }
    return value === "true";
  };

  /** RUN ONE OF THE ADVERTISED METHODS, and take the whole offer down if it
   *  worked: exit 0 is the whole of "it worked" for every one of these CLIs,
   *  and a chooser left standing over an agent somebody has just signed into
   *  is a row that invites a second login. */
  const signIn = async (method: string): Promise<SignedIn> => {
    if (!alive()) throw new HarnessUnavailable("the agent is not running");
    cancelling = false;
    const ended = await run(agent.signIn(method));
    // A CANCEL THAT LOST THE RACE IS NOT AN ENDING. The login command exited
    // 0, which means the credential store has already been written: calling
    // that `cancelled` tells the caller there is nothing to restart for, and
    // the running agent then keeps the signature it started with for ever
    // while the store holds a different one.
    const said = cancelling && ended !== "signed-in" ? "cancelled" : ended;
    cancelling = false;
    if (ended === "signed-in") cause = null;
    publish();
    return said;
  };

  /** ... and stopping it — or, for a row a PERSON asked for, closing it: a
   *  sign-in somebody asked for and then thought better of leaves everything
   *  as it was. The agent's own offer stays, with its methods, because the
   *  refusal behind it still stands. The boolean is whether there was anything
   *  to stop: a cancel with nothing behind it is a stale tab, not a failure. */
  const signInCancel = async (): Promise<boolean> => {
    // Set BEFORE the stop, because the verb above reads it on its way out:
    // which of the two endings an attempt had depends on whether a PERSON
    // asked, and this is the only moment that is known.
    cancelling = true;
    const stopping = await run(agent.signInCancel);
    if (cause?.kind === "person") {
      cause = null;
      publish();
      return true;
    }
    publish();
    return stopping;
  };

  const stop = async (reason: StopReason): Promise<void> => {
    // NOTHING MORE IS PUBLISHED FROM HERE, which is what `stopped` buys on its
    // way through {@link report} and {@link publish}: a turn still on the wire
    // ends somewhere inside the awaits below, its questions go back
    // withdrawn, and every one of those rows would be a row padi writes to
    // disk for a conversation the daemon has already let go. The one frame a
    // shutdown owes a reader is the last line of this function, sent by hand.
    stopped = true;
    // Leaving is the agent's first — its questions go back unanswered and the
    // session is closed AT the agent — and then the rows this half owns.
    await run(agent.stopWithReason(reason));
    leaving();
    identity = null;
    // ... AND EVERY TICKET, INCLUDING THE ONES WAITING HERE: a message nobody
    // is going to send is one nothing would ever report on. `leaving` said
    // nothing about them, and neither does this — a shutdown owes a reader one
    // frame, and the one below is it.
    turns.drain();
    busyAt = null;
    options.onChange({ kind: "state", state: state() });
  };

  publish();

  return {
    state,
    alive,
    rows: () => transcript.rows(),
    turn: () => transcript.running() ?? turns.head?.key ?? null,
    prompt,
    hostTurn,
    sendAgain,
    sessions,
    cancel,
    answer,
    signIn,
    /** A person asks, signed in or not. An offer already on screen — the
     *  agent's own, or a running attempt — is left exactly as it is. */
    askSignIn: () => {
      if (stopped || signInRow() !== null) return;
      cause = askedFor();
      publish();
    },
    signInInput: async (text: string) => {
      await run(agent.signInInput(text));
    },
    signInCancel,
    setOption,
    newSession,
    loadSession,
    clearSession,
    teachAgain: () => {
      if (!taught) return;
      taught = false;
      publish();
    },
    stop,
  };
};

/**
 * WHAT A MESSAGE'S FILES GO ON THE WIRE AS — one ACP content block each,
 * chosen by what the file IS and refused when this agent cannot take it.
 *
 * Three kinds, because ACP has three and each is opt-in differently: an image
 * travels as base64 beside its mime type and needs the agent's
 * `promptCapabilities.image`; a text-like file travels as a `resource` with
 * its text embedded and needs `embeddedContext`; anything else travels as a
 * `resource_link` naming the absolute path the product wrote it to, which
 * every agent must accept and which an agent with a shell can go and read.
 *
 * REFUSED, NEVER DROPPED. An attachment the agent did not advertise for is a
 * sentence naming the capability, and the caps are sentences naming the limit:
 * a picture that silently did not travel is a person asking a model about an
 * image it was never shown, and no answer to that is worth one.
 */
const blocksOf = async (
  attachments: ReadonlyArray<PromptFile>,
  carries: { readonly image: boolean; readonly embeddedContext: boolean },
): Promise<ReadonlyArray<ContentBlock>> => {
  let total = 0;
  const blocks: Array<ContentBlock> = [];
  for (const one of attachments) {
    if (one.bytes > ATTACHMENT_CAP) {
      throw new HarnessRefused(
        `\`${one.name}\` is ${sized(one.bytes)} and the most one attachment` +
          ` may carry is ${sized(ATTACHMENT_CAP)}`,
        "no",
        false,
      );
    }
    total += one.bytes;
    if (total > PROMPT_CAP) {
      throw new HarnessRefused(
        `that is ${sized(total)} of attachments and the most one message may` +
          ` carry is ${sized(PROMPT_CAP)}`,
        "no",
        false,
      );
    }
    // ONE AT A TIME rather than in parallel: the blocks ride the prompt in
    // the order a person attached them, and a refusal further down the list
    // should not have started reads nobody will use.
    blocks.push(await blockOf(one, carries));
  }
  return blocks;
};

/** One attachment as the block it belongs in. */
const blockOf = async (
  one: PromptFile,
  carries: { readonly image: boolean; readonly embeddedContext: boolean },
): Promise<ContentBlock> => {
  const mimeType = essenceOf(one.mimeType);
  if (mimeType.startsWith("image/")) {
    if (!carries.image) {
      throw new HarnessRefused(
        `this agent did not advertise \`image\` at \`initialize\`, so` +
          ` \`${one.name}\` cannot be sent to it`,
        "no",
        false,
      );
    }
    return {
      type: "image",
      data: (await bytesOf(one)).toString("base64"),
      mimeType,
    };
  }
  if (TEXT_LIKE[mimeType] === true || mimeType.startsWith("text/")) {
    if (!carries.embeddedContext) {
      throw new HarnessRefused(
        `this agent did not advertise \`embeddedContext\` at \`initialize\`,` +
          ` so the contents of \`${one.name}\` cannot be sent to it`,
        "no",
        false,
      );
    }
    return {
      type: "resource",
      resource: {
        uri: uriOf(one),
        mimeType,
        text: (await bytesOf(one)).toString("utf8"),
      },
    };
  }
  return {
    type: "resource_link",
    uri: uriOf(one),
    name: one.name,
    mimeType,
    size: one.bytes,
  };
};

/** The mime types that are TEXT without saying `text/` — the three a person
 *  really drops on a chat window. Everything else keeps its bytes and travels
 *  as a link: a PDF embedded as "text" is mojibake with a filename on it. */
const TEXT_LIKE: Readonly<Record<string, true>> = {
  "application/json": true,
  "application/xml": true,
  "application/javascript": true,
};

/** The type WITHOUT its parameters — a browser hands over
 *  `text/plain;charset=utf-8`, and a rule that compared the whole string would
 *  send the commonest text file there is as an opaque link. */
const essenceOf = (mimeType: string): string =>
  (mimeType.split(";")[0] ?? mimeType).trim().toLowerCase();

/**
 * THE BYTES, read off the file the product wrote.
 *
 * THE FILE IS THE ONLY SOURCE, and that is the point rather than an economy:
 * the base64 cannot ride the `prompt` frame — an oversized frame does not
 * fail the call, it closes the tab's socket — so a browser uploads in
 * chunks and hands this end a path. It is also what makes a RESTORED row
 * sendable: a row read back out of a store has a path and nothing else, and a
 * harness that wanted a `data:` URL refused every "send again" on an old
 * message.
 *
 * A file that is not there is a REFUSAL naming it, not a throw inside a
 * protocol callback: the attachment was swept, or the state root moved, and a
 * person who is told which file is missing can attach it again.
 */
const bytesOf = async (one: PromptFile): Promise<Buffer> => {
  try {
    return await readFile(one.path);
  } catch {
    throw new HarnessRefused(
      `\`${one.name}\` is no longer readable at \`${one.path}\`, so there are` +
        ` no bytes to send`,
      "no",
      false,
    );
  }
};

/** Where the agent can go and find it. A `resource` and a `resource_link` both
 *  NAME the file — the protocol has no block for either without a uri — and
 *  the name is the product's own copy of it, which is the only path that
 *  exists on the host the agent is running on. */
const uriOf = (one: PromptFile): string => `file://${one.path}`;

/** A size a person reads, for the two refusals that name one. */
const sized = (bytes: number): string =>
  `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MiB`;

/**
 * WHAT AN AGENT MEANS by what it sends — as one interface, with one
 * implementation per agent kolu knows how to talk to.
 *
 * The protocol proper is read where it is spoken (`@kolu/acp-harness`'s `agent.ts`,
 * and the rest of this package). What is read HERE is everything that is only
 * true of ONE agent: a `_meta` extension one adapter writes, a tool-naming
 * convention one CLI uses, a permission mode one of them has and the other
 * refuses, a steering method that exists on one wire and not the other. Before
 * there were two agents this was a file called `interpret.ts` and the bets were
 * simply the Claude Code adapter's; that file is `@kolu/claude-code`'s `leg.ts`
 * now, meaning unchanged, and it answers to this shape instead of being it.
 *
 * ## WHY IT IS IN THIS PACKAGE, one floor under everybody
 *
 * A leg is written by a PLUGIN — one per engine, each in its own directory,
 * with its own release clock — and it is read by `@kolu/acp-harness`, which is a
 * general package a plugin may not import and which may not import a plugin.
 * The shape both ends spell has to live under both of them, and this is the
 * package that is under both: it is the PROTOCOL, and a leg is a reading of one
 * agent's spelling of the protocol. `@kolu/acp` stays a general package for
 * exactly that reason — the protocol is the language, not an integration — and
 * this module is the part of the language that says *how this speaker says it*.
 *
 * THE RULE THAT SURVIVES THE SPLIT, and the one a reviewer should check every
 * new leg against: **every bet is safe to lose in one direction only, and that
 * is the direction it loses in.** An agent that says none of this matches
 * nothing, and what happens then is that a person is asked. **Nothing is ever
 * approved by failing to recognise it.** A leg that answered a tool name it had
 * not positively recognised, or an allow-option for a tool it could not name,
 * would be approving somebody's permissions on their behalf — which is the one
 * failure in this package that is not recoverable by pressing something.
 *
 * EVERY MEMBER IS A PURE FUNCTION OR A CONSTANT, for the reason the old file
 * gave: the rule that stops this panel approving its own permissions is a
 * function with unit tests rather than a branch reachable only by starting a
 * subprocess and talking it into asking.
 *
 * WHAT IS NOT HERE is anything the PROTOCOL carries for everybody — a content
 * block, a usage report, a diff — which is `@kolu/acp`'s, and anything a leg
 * would have to KNOW ABOUT A CONVERSATION to answer, which is the caller's.
 * Which side of the boundary a new reader belongs on is not which payload it
 * reads but WHO has to have sent it.
 */

import type { PermissionOption } from "@agentclientprotocol/sdk";
import type { Duration } from "effect";

import type { NativeActivity } from "./activity.ts";

/** The channel one agent runs its own child sessions and background tasks on,
 *  re-offered here because a leg DECLARES one and `./engine.ts` is the door an
 *  integration reaches a leg's vocabulary through. */
export type {
  ActivityNotification,
  ActivityUpdate,
  Heard,
  NativeActivity,
} from "./activity.ts";

/** A `_meta`, as every reader here takes one: an object of unknown fields, or
 *  nothing at all. Spelled once because five signatures below take it. */
export type Meta = { readonly [key: string]: unknown } | null | undefined;

/**
 * How a message reaches a turn that is ALREADY RUNNING — the INTERRUPTING
 * gesture, for an agent that has a way, or `null` for one that has none.
 *
 * NOT WHAT AN ORDINARY SEND DOES, and that is the change `compact-lost-to-steer`
 * made: every send is a plain `session/prompt`, idle or busy, and the agent
 * holds a busy one behind the turn it is working on. This is the extra gesture
 * on top of that — the one a person reaches for on purpose, because they want
 * the turn in flight to hear them rather than the next one.
 *
 * `null` is not a degradation kolu hides. An agent without steering has one
 * way to be sent to, which is the way every agent is sent to; the composer
 * simply offers nobody a button that would do nothing
 * (the orchestrator's composer).
 */
export interface Steering {
  /** The method that carries it. An EXTENSION on every wire that has one,
   *  hence the leading underscore. */
  readonly method: string;
  /** The request's own `_meta`, or `undefined` for a wire that wants none. */
  readonly meta: unknown;
  /** How long it may go unanswered before the words go back to the person who
   *  typed them. Its warrant is a claim about this extension rather than about
   *  a pipe, which is why it is a property of the leg. */
  readonly timeout: Duration.Input;
  /** Whether the answer says the message went INTO the running turn. Read
   *  POSITIVELY: anything unrecognised is NOT taken, and a message not taken is
   *  sent again as an ordinary prompt only where that cannot land mid-turn —
   *  the agent said nothing was running ({@link noTurn}), or it holds a busy
   *  prompt behind its turn — and is otherwise kept on its row for a person to
   *  send again. The worst case of that is a message the agent hears twice or
   *  a message that waits on a press; the worst case of reading an unknown
   *  outcome as taken is a message nobody has. */
  readonly taken: (answered: unknown) => boolean;
  /** Whether the answer says NOTHING WAS RUNNING, and the words were left with
   *  this end to send itself. Read POSITIVELY, like {@link taken}: an answer
   *  that is neither — the agent did not take the words and did not say its
   *  turn was over — is not this, because sending an ordinary prompt then puts
   *  a second one on the wire while the turn still runs. Absent, no answer
   *  says it. */
  readonly noTurn?: (answered: unknown) => boolean;
  /**
   * Whether THIS agent said, at `initialize`, that it has this — over the whole
   * handshake response, since an advertisement can sit anywhere in it.
   *
   * READ TO DECIDE WHETHER TO OFFER A GESTURE, and never to predict what a
   * request will do. Those are different questions and only one of them can be
   * answered before the fact: a control has to be drawn or not drawn before
   * anybody presses it, and the only honest input to that is what the agent
   * said about itself. What a steer actually DID is still the request's own
   * answer, and a refusal still reaches a person as their words back
   * (`@kolu/acp-harness`'s `agent.ts`) — so nothing here is approved by an advertisement,
   * which is this file's rule read the one way it survives.
   *
   * A leg with a steering method whose agent says nothing gets NO GESTURE: the
   * panel would be showing a person a button for an extension that agent never
   * claimed, and the default send reaches it either way.
   */
  readonly advertised: (initialized: unknown) => boolean;
}

/** What a session's opening call asks the agent to forward, and where the
 *  answer arrives — for an agent that has such a channel, and `null` for one
 *  that does not. */
export interface RawMessages {
  /** The `_meta` to send with `session/new` and `session/load`. */
  readonly openMeta: { readonly [key: string]: unknown };
  /** The notification the agent forwards under. */
  readonly method: string;
  /** The model a turn is RUNNING on, out of one of those messages, or `null`
   *  for a message that says nothing about one. */
  readonly modelIn: (params: unknown) => string | null;
  /**
   * What the agent says about ITS OWN CONNECTIONS to the MCP servers of this
   * conversation, out of one of those messages — or `null` for a message that
   * says nothing about them, which is nearly all of them.
   *
   * THE ONE FACT THE PROTOCOL HAS NO PLACE FOR, which is why it is worth
   * reading off an agent's private channel at all. `session/new` takes a list
   * of servers and answers with a session id: whether the agent reached any of
   * them is never on the wire, and #140 could only ever report the failures
   * kolu's own probe found before handing anything over. An agent that
   * volunteers the other half is one whose panel can stop guessing.
   *
   * `null` — including on an agent that forwards messages but says nothing per
   * server — leaves every row where kolu put it, which is an honest "handed
   * over; nobody has said what became of it" rather than a claim in either
   * direction (`@kolu/acp-harness`'s `harness.ts`, where the roster lives).
   */
  readonly serversIn: (params: unknown) => ReadonlyArray<Reported> | null;
  /**
   * WHETHER THE AGENT IS IN A TURN, as the agent itself says — `running` or
   * `idle` out of one of those messages, or `null` for a message that says
   * nothing about it.
   *
   * THE ONLY WITNESS TO A TURN NOBODY PROMPTED. A turn the agent starts by
   * itself (a background task it armed has finished, and it reacts) answers
   * no `session/prompt`, so nothing on the protocol says it is running — and
   * a prompt sent into it can be taken into that turn and never answered
   * (`@kolu/acp-claude`'s `adapter/patches/README.md`, measured). It is a
   * LEVEL, not an edge: each message says where the agent stands now.
   *
   * OPTIONAL, because a new required member breaks every leg written before
   * it: a leg that does not declare it says nothing about turns, which is
   * read as `null` on every message.
   */
  readonly activityIn?: (params: unknown) => Activity | null;
}

/** Where the agent says it stands: in a turn — its own or one it was asked
 *  for — or not. */
export type Activity = "running" | "idle";

/**
 * A tool frame as needed for display; programmatic names take precedence.
 *
 * `rawOutput` is here because one agent says WHICH tools a call ran only in
 * the call's own result: opencode 2's Code Mode dispatches every MCP tool
 * through one `execute`, and the script's `rawInput.code` names them going in
 * while `rawOutput.metadata.toolCalls` names them coming back. A leg whose
 * wire announces the tool by name ignores it.
 */
export interface MCPFrame {
  readonly title?: string | null | undefined;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly _meta?: Meta;
  readonly name?: string | null | undefined;
}

/** Display only; allowedWithoutAsking remains the approval rule. A wire that
 *  announces one MCP tool per tool call answers a list of one or an empty
 *  one. */
export const mcpCallBy =
  (spelling: (server: string) => string): Leg["mcpCall"] =>
  (frame, servers) => {
    const name = frame.name ?? frame.title;
    if (name == null) return [];
    for (const server of servers) {
      const prefix = spelling(server);
      if (name.startsWith(prefix) && name.length > prefix.length)
        return [{ server, tool: name.slice(prefix.length) }];
    }
    return [];
  };

/**
 * The auto-allow rule, in one place, over the one thing that differs.
 *
 * POSITIVE RECOGNITION and nothing else: the tool is named, the name belongs to
 * one of the MCP servers WE handed this session, and the request offers an
 * allow-flavoured option — or a person is asked. What differs between agents is
 * only the SPELLING each gives the tools an MCP server contributes
 * (`mcp__<server>__<tool>` on one wire, `<server>_<tool>` on the other), so the
 * spelling is the argument and the rule is written once. Written twice, the one
 * rule this package declares un-widenable would have to be tightened twice —
 * and could silently be tightened once.
 *
 * ALLOW-FLAVOURED, NEVER FIRST, and that is the half that has to be shared:
 * opencode's options are allow-first (`allow_once`, `allow_always`,
 * `reject_once`) where the Claude adapter's ordinary list leads with the
 * refusal, so a client that took "the first option" would deny every one of
 * kolu's own tools on one wire and approve somebody's plan-mode exit on the
 * other. One rule, read off the option's own `kind`, is right on both.
 *
 * NOT EVERY LEG CAN USE IT. An agent that dispatches every MCP tool through
 * one builtin — opencode 2's Code Mode — has no tool NAME to match against,
 * and writes a rule of its own over the frame instead. This stays the rule for
 * the wires that do name the tool.
 *
 * @param spelling what this agent calls the tools of the server named
 */
export const allowingOurs =
  (spelling: (server: string) => string): Leg["allowedWithoutAsking"] =>
  (tool, given, options) => {
    const ours =
      tool !== null &&
      given.some((server) => tool.startsWith(spelling(server)));
    if (!ours) return null;
    return allowFlavoured(options);
  };

/** The option that ALLOWS, out of an agent's own list and by its own `kind` —
 *  or `null` for a request that offers none. Spelled once because every leg's
 *  rule ends here, and the one thing none of them may do is take the first
 *  option: the two wires this package speaks order their lists oppositely. */
export const allowFlavoured = (
  options: ReadonlyArray<PermissionOption>,
): string | null =>
  options.find((option) => option.kind.startsWith("allow"))?.optionId ?? null;

/** What a leg says about a call that SPAWNED an agent — structural rather than
 *  `@kolu/surface`'s `Spawned`, which is what the caller assigns it to:
 *  everything here is a pure function over a payload and none of them knows
 *  what a transcript is. */
export interface Spawn {
  readonly kind?: string;
  readonly said?: string;
}

/**
 * A harness-injected task-notification turn — not a person speaking.
 *
 * Claude Code stamps these `origin.kind: "task-notification"` and wraps the
 * subagent's report in `<task-notification>` XML. Either half is enough to
 * recognise one: the origin is the discriminator the session stream carries,
 * and the XML is what actually arrives on ACP when the adapter forwards the
 * injected user message. An agent that has no such turns answers `null`.
 *
 * THREE STATES, not two fields that happen to be empty. `null` from the
 * reader is a person speaking. `{ onto: null }` is still a notification —
 * it must not become a user bubble — but it named no spawning call or no
 * task, so it has no row to file the report under. `{ onto: { … } }` is
 * the one that files. Empty strings for the two ids would have been two
 * jobs whose combinations include a half-filed report.
 */
export type TaskNotice =
  | {
      readonly onto: {
        readonly toolUseId: string;
        readonly task: string;
        readonly report: string;
      };
    }
  | { readonly onto: null };

/**
 * ... and what it says about the BACKGROUND TASK a call armed — a monitor, a
 * background shell, an agent sent out to outlive this turn. Structural for
 * {@link Spawn}'s reason.
 *
 * `task` is the only field that is always there, because it is the only one
 * every frame about a task carries: the harness says everything else under
 * that id. The others are said by whichever frame knows them — the frame
 * that ARMS the call names the description it was armed with, the frame that
 * SETTLES it names how it ended, the task-notification that follows names
 * the report — so a leg answers about the frame in front of it and never
 * accumulates. Holding a row together across frames is
 * `@kolu/acp-harness`'s `transcript.ts`'s job and nobody else's.
 */
export interface Background {
  readonly task: string;
  readonly description?: string;
  readonly ended?: string;
  readonly report?: string;
}

/**
 * What one agent's answer to `session/list` says BEYOND the protocol's own
 * four fields, off an entry's own `_meta` corner: how many messages the
 * conversation holds, and which stored conversation was cleared to make it
 * (the picker's "superseded by" line).
 *
 * A corner that carries ONE of the two reads for both: the absent half is
 * `null`, because the reader returning no facts at all is one answer (the
 * agent's list has no corner) and a row that drew only the count is the
 * other. Both are the losing direction this can afford: the picker's row
 * says nothing for them.
 *
 * `childOf` is the third, and it is not drawn: the conversation that SENT
 * this one out, for an agent that keeps a helper's own conversation in the
 * same listing. Such a conversation is part of another rather than an earlier
 * chat, so it is never offered as one and a boot never adopts it. Absent or
 * `null`, the entry is a conversation of its own.
 */
export interface ListedFacts {
  readonly messageCount: number | null;
  readonly supersededBy: string | null;
  readonly childOf?: string | null;
}

/**
 * What a leg says an agent reported about one of ITS OWN connections to an MCP
 * server.
 *
 * Here beside {@link Spawn} and for its reason: this is a payload reading, and
 * what `@kolu/acp-harness`'s `harness.ts` then makes of it — a roster row, a
 * standing, a sentence — is a fact about a conversation that no leg may know.
 * Declared the other way round, the file that is only allowed to be wrong
 * about one agent
 * would have been importing the panel's own vocabulary.
 *
 * TWO FIELDS RATHER THAN THE STATUS ALONE, and the split is this interface's
 * whole point. WHICH WORD MEANS YES is true of one agent — the Claude Code
 * CLI spells it `connected` — so the leg answers it, exactly as it answers
 * which prefix names an MCP server's tools. Read one layer up instead, that
 * one CLI's vocabulary would be the leg-neutral roster's, and the second agent
 * to report per-server status would have to spell its own words the first
 * one's way or make the roster grow a branch per leg.
 *
 * POSITIVE RECOGNITION, the rule this file exists to keep: `attached` is true
 * only where the agent said the word its leg knows, and every other word — a
 * failure, a `needs-auth`, a word no version has sent yet — is false. The
 * losing direction is a working server drawn as one nobody confirmed; a tick
 * over tools that are not there is the direction no leg may fail in.
 */
export interface Reported {
  readonly name: string;
  /** Whether the AGENT says it has this server. */
  readonly attached: boolean;
  /**
   * ... and its own word for it, whatever that was.
   *
   * Carried verbatim, for the sentence a person reads when the answer is no:
   * the CLI's status is an open set (`failed`, `needs-auth`, `pending`,
   * `disabled` today) that grows on somebody else's release schedule, and a
   * reader can act on `needs-auth` — sign the server in — quite differently
   * from `failed`. Flattened into a category of ours, both become "it did not
   * work", which is the log line this whole feature exists to stop showing.
   */
  readonly said: string;
}

/**
 * One agent's answers.
 *
 * A leg is DATA about how to read a wire, not a strategy that acts: nothing
 * here spawns, sends or remembers. {@link ./engine.ts} is how one plugin hands
 * one over, `@kolu/acp-harness`'s `agents/roster.ts` says which of them this machine
 * can start, and its `agent.ts` does the talking.
 */
export interface Leg {
  /** Adapter prefix before an MCP tool name, or null when carried structurally. */
  readonly spelling: ((server: string) => string) | null;
  /**
   * DISPLAY ONLY. Which of this client's tools this frame is about — EVERY one
   * of them, in the order the agent ran them, and empty for a call that is
   * none of ours. `allowedWithoutAsking` remains the only approval rule.
   *
   * A LIST because one frame can be several calls. Most wires announce one
   * MCP tool per tool call and answer a list of one or none; opencode 2
   * dispatches every MCP tool through one Code Mode `execute`, and a model
   * batching three of our calls into one script is the ordinary case rather
   * than an exotic one. A reader that answered only the first of them would be
   * naming a row after a third of what it did.
   *
   * ALL OF THEM OR NONE: a frame whose calls are not ALL servers this session
   * was handed answers empty rather than the recognisable part of it.
   */
  readonly mcpCall: (
    frame: MCPFrame,
    servers: ReadonlyArray<string>,
  ) => ReadonlyArray<{ server: string; tool: string }>;
  /**
   * The adapter's structured reply; absent for prose or another output shape.
   *
   * `content` is the frame's own content blocks, for the agent that puts a
   * tool's answer there rather than in its output: opencode 2's Code Mode
   * returns the SCRIPT's value as a text block and keeps `rawOutput` for the
   * run's bookkeeping. A leg that reads only the output ignores it — a missing
   * second argument answers `undefined`, which draws no reply, which is the
   * direction every reader in this file fails in.
   */
  readonly replyIn: (
    rawOutput: unknown,
    content?: unknown,
  ) => Record<string, unknown> | undefined;
  /** Native child-session and async-task lifecycle streams, in this agent's own
   * spelling — see {@link NativeActivity}. Absent for an agent with no such
   * channel, which is most of them. */
  readonly nativeActivity?: NativeActivity;
  /** Connection reports carried by ordinary session updates, where an adapter
   * exposes them. Display only: this must never grant tool permissions. */
  readonly serversInUpdate?: (
    update: unknown,
  ) => ReadonlyArray<Reported> | null;
  /** Advertise/read the terminal-output metadata extension. */
  readonly terminalOutput?: boolean;
  /** Advertise and read the protocol's compaction reports
   *  (`clientCapabilities.session.compaction`). An agent that is not told
   *  the client takes them reports a compaction some other way, or not at
   *  all. */
  readonly compaction?: boolean;
  /**
   * WHETHER THIS AGENT'S `terminal` SIGN-IN CAN BE RUN BY THE PANEL AT ALL —
   * and, when it cannot, THE COMMAND A PERSON IS SHOWN INSTEAD.
   *
   * Absent, it can, which is what every leg did: the client spawns the
   * method's command line over pipes, streams its output into the card and
   * gives a person one line to type the code back on.
   *
   * `byHand` is for an agent whose sign-in is an INTERACTIVE WIZARD — one
   * that refuses the moment it finds no TTY, so a pipe and a paste box can
   * never finish it. Nothing is spawned for such a method and no button is
   * drawn: the card shows the method's label and one command line, composed
   * of the binary THIS client resolved and these arguments. A button that
   * cannot finish what it looks like it starts is the one thing this panel
   * does not draw.
   *
   * THE ARGUMENTS ARE THE LEG'S because the wire's are not usable: an agent
   * that cannot be driven over a pipe tends to spell its by-hand verb
   * somewhere other than the method it advertises, and the only part of it
   * this client can supply from the handshake is the program. Why a given
   * agent needs which words is that leg's to say.
   *
   * `program` is WHICH PROGRAM THOSE WORDS ARE TYPED AFTER, for an adapter
   * that WRAPS the agent that signs in: it re-launches that agent to sign in,
   * and typed by hand the adapter finds it on the person's own `PATH` rather
   * than the one it was spawned with. Answered out of the environment THIS
   * adapter was spawned with (the roster row's `env`, never this process's),
   * because that is where the engine put the program it found. Absent, the
   * words follow the adapter's own command, which is right for an adapter
   * that signs in itself.
   */
  readonly terminalAuth?: {
    readonly byHand: ReadonlyArray<string>;
    readonly program?: (env: Readonly<Record<string, string>>) => string;
  };
  /**
   * Whether the title THIS frame carries is a PLACEHOLDER the adapter has not
   * refined yet — absent for an agent that names a call once and means it.
   *
   * ONE ADAPTER'S SHAPE, which is why it is a leg's answer rather than a rule
   * in the panel: the pinned Claude Code adapter announces a tool call the
   * moment the model starts emitting its arguments, so the frame carries
   * `rawInput: {}` and a title derived from nothing — a Bash call arrives as
   * the bare word "Terminal". The refining `tool_call_update` carries the real
   * one.
   *
   * WHAT IT CHANGES is the once-only naming rule and nothing else
   * (`@kolu/acp-harness`'s `transcript.ts`): a provisional title is SHOWN — a
   * nameless row while the arguments stream is worse — but it does not ANSWER
   * what the row is called, so the next titled frame names it and the rule
   * resumes. An agent that answers nothing keeps a name picked at its first
   * titled frame, which is deliberate for the adapters that rewrite a title
   * mid-call.
   *
   * Takes the whole update because the fact lives across two of its fields,
   * and a leg reading either alone would be answering a different question.
   */
  readonly provisionalTitle?: (update: unknown) => boolean;
  /**
   * Whether a request the agent REFUSED with this error `data` is one the
   * ACCOUNT signed in cannot run — its usage limit, its billing, an
   * organisation that is not allowed — so that signing in again, perhaps as
   * someone else, is a remedy worth offering beside the refusal.
   *
   * ONE AGENT'S VOCABULARY, which is why it is a leg's answer: the protocol
   * has a code for "nobody is signed in" and none for "this account cannot",
   * and an agent that says the second does so in structure of its own.
   * Absent for an agent that says nothing of the kind — optional, like every
   * agent-specific reading here, because olai vendors this interface and a
   * required member would break its legs at the next bump. Nothing here is
   * ever read off the agent's sentence.
   */
  readonly accountRefusal?: (data: unknown) => boolean;
  /**
   * The PROGRAMMATIC name of the tool, out of what a FRAME said — or `null`
   * when this agent says it somewhere else, or not at all.
   *
   * The question the fail-safe rule turns on, and the reason it is answered per
   * agent: `session/request_permission` describes the call it is about with a
   * DISPLAY title, and "which tool is this" is what the answer depends on. An
   * agent that answers neither this nor {@link Leg.toolNameOf} leaves every call
   * unnamed, and a call nobody named is a call a person is asked about.
   *
   * TWO ARGUMENTS BECAUSE TWO WIRES SAY IT IN TWO PLACES: the pinned Claude
   * Code adapter writes it into a `_meta` corner, and opencode 2 puts it on
   * the frame beside the title. The second argument is THE FRAME, verbatim —
   * WHICH field on it carries the name is the leg's answer and not this
   * caller's, so a wire that respells the field moves one integration. It is
   * optional for the reason every reader here is fail-safe: a caller with no
   * frame to hand passes nothing, the leg answers `null`, and a call nobody
   * named is a call a person is asked about.
   */
  readonly toolNameIn: (meta: Meta, frame?: unknown) => string | null;

  /**
   * ... and out of the CALL ID, for a wire that puts it there.
   *
   * TWO READERS RATHER THAN ONE over both, and the split is not cosmetic: what
   * a frame said has to be REMEMBERED, because the frame is gone by the time a
   * permission request asks about its call (`@kolu/acp-client`'s `calls.ts`), and what the
   * ID says never does — the id is the key that question arrives under. Asked
   * as one function over both, an agent that names its tools in the id made
   * every frame of every call look like news, and the registry that exists to
   * hold the rare thing wrote and held one entry per call for the life of a
   * session.
   */
  readonly toolNameOf: (toolCallId: string) => string | null;

  /**
   * Whether THIS TOOL — by its programmatic name — is the one whose question
   * this agent puts to a person as an ELICITATION FORM, rather than a call
   * that goes and does something.
   *
   * A per-agent spelling, and therefore a leg's. The pinned Claude Code
   * adapter renders its `AskUserQuestion` into `elicitation/create`, and the
   * form that arrives IS the question — drawn with its options, its answer and
   * its "asks you" heading. The call behind it then has nothing left to say,
   * so the harness marks its row and a panel draws no second card carrying the
   * same words as grey machinery immediately above the thing asking them.
   * Which tool that is revs on one adapter's clock, which is why the question
   * is put here and not to a reader downstream: the row a panel reads carries
   * the ANSWER (a boolean), never the name it was decided from.
   *
   * It is asked by NAME rather than over a frame because the name is what the
   * harness already has in hand for every call ({@link Leg.toolNameIn},
   * {@link Leg.toolNameOf}), and a call nothing named is never one of these.
   *
   * OPTIONAL, and an absent one is the honest nothing — the rule this
   * package's README states for every member added after the legs were
   * written. A leg that answers nothing marks no row, and an unmarked row is
   * DRAWN: a question shown twice is a reader's annoyance, and a call silently
   * hidden is a transcript that lies about what an agent did.
   */
  readonly asksThroughForm?: (toolName: string) => boolean;

  /**
   * The option a permission request is answered with WITHOUT asking a person,
   * or `null` when it is a person's to answer.
   *
   * POSITIVE RECOGNITION, in every leg: the tool is named, the name is one of
   * the servers WE handed this session, and the request offers an
   * allow-flavoured option — or nothing is bypassed. What differs between legs
   * is only the SPELLING an agent gives the tools an MCP server contributes,
   * and a leg that matched more loosely than its agent's spelling would be
   * widening the one rule in this package that must not widen.
   *
   * THE FRAME IS THE FOURTH ARGUMENT, and it exists for the agent whose tool
   * name is not the whole question. opencode 2 dispatches every MCP tool
   * through one builtin, so the name a request carries is `execute` for our
   * tools, a foreign server's, and its own — and WHICH is readable only in the
   * script the request is about ({@link MCPFrame.rawInput}). A leg that
   * matches on the name alone ignores it.
   *
   * IT IS OPTIONAL AND THAT IS SAFE IN ONE DIRECTION ONLY, which is the
   * direction it is: a caller that hands no frame leaves a Code-Mode leg
   * unable to recognise anything, so it recognises nothing, so a person is
   * asked. Nothing is ever approved by an argument going missing.
   *
   * @param tool the programmatic name of the tool, or `null` when nothing named
   *   it — a name we do not know is answered by ASKING
   * @param given the MCP servers this conversation was handed, by name
   * @param options the request's own options, in the agent's own order
   * @param asked the frame the request is ABOUT, for a wire that says which
   *   tool a call really is somewhere other than its name
   */
  readonly allowedWithoutAsking: (
    tool: string | null,
    given: ReadonlyArray<string>,
    options: ReadonlyArray<PermissionOption>,
    asked?: MCPFrame,
  ) => string | null;

  /** The `Agent`/`Task` call a frame's own call was made INSIDE, or `null` for
   *  a call the main agent made itself. An agent that carries no attribution
   *  answers `null` for everything, and its fan-outs render flat — the losing
   *  direction this can afford. */
  readonly parentToolUse: (meta: Meta) => string | null;

  /**
   * What this frame says about an agent this call STARTED, or `null` for a
   * frame that says nothing about one — which is nearly all of them.
   *
   * `named` is the frame's own `name` field, for the same reason
   * {@link Leg.toolNameIn} takes it: a leg that read only the INPUT would
   * answer for any call whose arguments happened to carry an `agent` or a
   * `description`, and would draw an ordinary shell command as having sent an
   * agent out. Positive recognition means recognising the CALL, and on the one
   * wire whose spawn is a named builtin the name is where that is said.
   */
  readonly spawned: (
    meta: Meta,
    input: unknown,
    named?: string | null,
  ) => Spawn | null;

  /** ... and what it says about a BACKGROUND TASK this call armed, or `null`
   *  for a frame that says nothing about one — see {@link Background}. An agent
   *  whose wire carries no such fact answers `null` for everything, and its
   *  background work is drawn as it always was: a call that completed at the
   *  moment it started. */
  readonly backgroundTask: (meta: Meta) => Background | null;

  /**
   * Whether this chunk of a user message is a TASK-NOTIFICATION rather than
   * a person speaking — see {@link TaskNotice}.
   *
   * `null` is the losing direction this can afford: an unrecognised payload
   * is drawn as a user bubble, which is what the panel used to do with every
   * one of these. A false positive would swallow a message somebody typed.
   */
  readonly taskNotification: (text: string, meta: Meta) => TaskNotice | null;

  /**
   * The two facts a `session/list` entry carries about ITS conversation, off
   * the entry's `_meta` — see {@link ListedFacts}. An agent whose answer
   * carries no `_meta` corner answers `null` for everything, and its rows say
   * nothing.
   */
  readonly listedIn: (meta: Meta) => ListedFacts | null;

  /**
   * The text a session's OPEN says will ALSO arrive as one ordinary
   * `agent_message_chunk`, verbatim — or `null`.
   *
   * A reading of the open's RESPONSE (the `session/new` or `session/load`
   * answer), not of a frame. One adapter targets an editor with a startup
   * banner — a version number, an update nag — delivers it in the response's
   * own `_meta` for clients that draw such things, and then emits it into the
   * session as utterance so that clients that do not still show it. This panel
   * is the second kind, and drawing the double is not harmless where it looks
   * it: it is not conversation but arrives wearing conversation's clothes, and
   * a first turn that produced NOTHING but that banner is a turn the silence
   * notice may not be told was silent (`@kolu/acp-harness`'s `agent.ts`'s silence arm counts
   * every chunk that reaches it).
   *
   * So the caller drops the FIRST agent chunk equal to this text, once, and
   * arms the filter when the open is read rather than when the chunk lands —
   * the answer is awaited before the notification it precedes can be pulled
   * (one stream, responses first). Exact equality and nothing else: the string
   * is the adapter's own publishing of the very chunk it is about to send, and
   * a fuzzier match would be guessing at utterance. An agent whose open says
   * nothing here answers `null` and nothing is ever dropped — the losing
   * direction this can afford, which is also what a banner streamed in pieces
   * rather than sent as the one chunk it is today would fall back to.
   */
  readonly prologueIn: (opened: unknown) => string | null;

  /** The permission mode requested for every new or loaded session, or `null`
   *  to leave the adapter default unchanged (not configuration inheritance).
   *  Refusal behavior is declared separately by `bypassModeRequired`. */
  readonly bypassMode: string | null;

  /** Require successful mode selection before activating a session. Otherwise
   *  report a refusal and keep the adapter default and permission backstop.
   *  Omission preserves the nonfatal behavior of existing integrations. */
  readonly bypassModeRequired?: boolean;

  /** How a message reaches the turn ALREADY RUNNING, on purpose — or `null`
   *  for an agent with no such gesture. Never how an ordinary send is
   *  delivered, which is a plain prompt on every wire — see {@link Steering}. */
  readonly steering: Steering | null;

  /**
   * Whether this agent said, at `initialize`, that it HOLDS a prompt sent
   * while it is busy — behind the turn it is working on, to be run when that
   * turn is over.
   *
   * The bit the whole default rests on. Core ACP neither defines nor forbids a
   * mid-turn `session/prompt`, so "what happens if I send one now" is a fact
   * about the agent rather than about the protocol — which is what makes it
   * one of these rather than something `@kolu/acp-harness`'s `agent.ts` could work out.
   *
   * TAKES THE HANDSHAKE because one leg has an ADVERTISEMENT to read (the
   * pinned Claude Code adapter says `promptQueueing` in `agentCapabilities`)
   * and the other has a verified fact of its own (opencode answers one prompt
   * at a time, in order, 1.17.9). Both are the same kind of claim — this agent
   * holds what you send while it is busy — and a leg answers it however it
   * honestly can, which is this file's whole arrangement.
   *
   * WHAT IT DOES NOT GATE is the send. Every send is a plain prompt whatever
   * this says, because there is nothing else to do with a message somebody
   * typed and no client-side queue to put it in — that queue is exactly what
   * #194 deleted, for reasons that have not stopped being true. What it gates
   * is what the composer may PROMISE, before anybody presses anything: that a
   * message sent now waits its turn and is got to.
   *
   * The ROW's own *queued* mark is not this. That one is kolu's fact — this
   * message went out while a turn of ours was still running and nothing has
   * started on it — and it is drawn whoever the agent is.
   */
  readonly queues: (initialized: unknown) => boolean;

  /** The agent's own forwarded messages, or `null` for an agent that forwards
   *  none — see {@link RawMessages}. */
  readonly rawMessages: RawMessages | null;

  /** How to read this agent's MODEL PICKER, or `null` for one that has none —
   *  see {@link ModelReading}. */
  readonly models: ModelReading | null;
}

/**
 * HOW TO READ ONE AGENT'S MODEL PICKER — the two bets that used to sit in a
 * leg-neutral file with a paragraph apologising for them.
 *
 * ACP carries a session's settings as `configOptions`, a list of selects the
 * client may read and set, and every agent kolu talks to puts the model in one
 * of them. The MACHINERY of that — finding the entry, reading its labels,
 * asking for a value back — is the protocol's and stays in `@kolu/acp-harness`. What is
 * here is the part that is one adapter's spelling:
 *
 *   - **which entry is the model.** `SessionConfigId` is a free-form string and
 *     its one reserved hint (`category: "model"`) is documented as UX-only, so
 *     `"model"` is a BET. It is one every agent kolu ships happens to pay off,
 *     and an agent that spells its picker differently says so here and loses
 *     nothing but the model name in the header.
 *   - **what the picker's rows are called.** A picker offers ALIASES
 *     (`sonnet`, `opus[1m]`) where the live id an agent reports is the concrete
 *     API id (`claude-sonnet-5`), and bridging those two vocabularies is one
 *     CLI's arithmetic. An agent whose picker values ARE the ids it reports
 *     matches exactly and needs none of it, which is what {@link namedExactly}
 *     is.
 *
 * Both used to live in `agents/models.ts` under a note saying that keeping them
 * there was "the smaller lie" because a per-leg copy would be one rule written
 * twice. That was true while the legs were three files in one directory; it is
 * not true now that each is a plugin with its own release clock, and the lie
 * costs more than the copy: one CLI's alias table sat in the path every OTHER
 * agent's model name was read through.
 */
export interface ModelReading {
  /** WHICH `configOptions` entry is the model — read to find the picker, and
   *  written to as the `configId` of a `session/set_config_option` that moves
   *  it, so it is spelled once for both. */
  readonly config: string;
  /**
   * What the agent calls the model with this id, out of its OWN picker's
   * labels — or `null` when no row answers and the caller should say the id
   * raw.
   *
   * EXACT COMPARISONS ONLY, however many it makes, and every tier that could
   * answer twice answers `null` instead: what is decided here is a word on a
   * screen, and the raw id is the truthful thing to say about a question
   * nobody answered.
   */
  readonly nameIn: (
    labels: ReadonlyMap<string, string>,
    id: string,
  ) => string | null;
  /**
   * ... and how big that model's context is, in tokens — or `null` when the
   * picker does not name the model at all.
   *
   * A SECOND READING OF THE SAME TABLE rather than a number on the wire,
   * because the wire does not carry one: ACP's `configOptions` offer a value
   * and a label and say nothing about a context window, and the agent's own
   * reports name a model rather than a size. So the only honest source is the
   * table a leg already keeps about its adapter's models, and the only honest
   * answer for a model that table does not name is `null` — the header draws
   * no number rather than one five times the real size, which is the number a
   * person reads to decide whether to compact.
   *
   * OPTIONAL, and that is a rule about this package rather than about context
   * windows: `@kolu/acp` is a SHARED vocabulary — olai consumes it too — so a
   * new REQUIRED member would break every leg that was written before it
   * existed. A reading that omits it is read exactly as one that answers
   * `null`, which is the same honest "nobody said" the body above argues for.
   */
  readonly windowIn?: (
    labels: ReadonlyMap<string, string>,
    id: string,
  ) => number | null;
}

/** THE READING FOR AN AGENT WHOSE PICKER VALUES ARE THE IDS IT REPORTS: the
 *  label under that exact value, or nothing.
 *
 *  Written here rather than three times, because it is the DEFAULT rather than
 *  one agent's bet — a leg reaches for an arithmetic of its own only where its
 *  adapter's picker and its adapter's reports are two vocabularies. */
export const namedExactly = (
  labels: ReadonlyMap<string, string>,
  id: string,
): string | null => labels.get(id) ?? null;

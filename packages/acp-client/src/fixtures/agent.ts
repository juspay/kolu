/**
 * A REAL ACP AGENT, small enough to read — the one the harness's tests talk to.
 *
 * Spawned as `process.execPath <this file>`: Node strips the types itself, so
 * there is no loader, no build step and no second toolchain between a test and
 * the subprocess it is asserting about. The tests spawn this rather than mock a
 * connection because every hazard this package exists to handle — a frame from
 * a session we left, a question still open when a turn is cancelled, a prompt
 * that arrives while the agent is busy — is a fact about TWO processes and a
 * pipe, and a mock that could express it would be the harness written twice.
 *
 * EVERY OPEN GETS ITS OWN SESSION ID, the way a real agent's does. A fixture
 * that answered `sess-1` to every `session/new` made the leftover-frame fence
 * untestable: the id a client had just left and the id it had just entered
 * were the same string, so a stale frame addressed to the first was news about
 * the second whatever the client did.
 *
 * What a turn does is chosen by its prompt text, so one fixture covers the
 * suite:
 *
 *   hello        — one chunk of prose, then `end_turn`
 *   stale        — a frame for the session this client has LEFT (the real id
 *                  of the previous open), then one for the live one; the first
 *                  must not be drawn
 *   ask          — an `elicitation/create` the agent waits on; `session/cancel`
 *                  ends the turn as `cancelled`
 *   visit        — a page to visit for this conversation (a URL
 *                  `elicitation/create`), and straight after it the agent's
 *                  `elicitation/complete` for the same id; the turn ends when
 *                  the client answers the page
 *   background   — a call that ARMS a background task and does not report back
 *   reap         — ... and the frame that says how that task ended
 *   kolu         — an MCP call to the `kolu` server, with a structured answer
 *   slow         — a turn held open until a SECOND prompt arrives, so one can
 *                  be queued behind it without anybody timing anything
 *   talkingSlow  — `slow` with words in it: the first words before it is held,
 *                  and when the second prompt arrives the rest — prose, a call,
 *                  prose — then its answer, with the second prompt's first
 *                  words written straight after in the same tick
 *   taskAcrossProse — a task armed, prose, the task's end in the middle of the
 *                  prose, more prose, a child agent sent out: all of it in the
 *                  fixture dialect only a `nativeActivity` leg reads
 *   childOut     — a child agent sent out, in the same dialect, that makes a
 *                  call of its own and is still out when the turn ends
 *   childBack    — ... and the child's own word that it is done
 *   partlyStreamed — a command whose output streamed only in part, completed
 *                  with the WHOLE output as text content and the exit on the
 *                  terminal corner
 *   quietCommand — a command that streamed nothing, completed with its whole
 *                  output and its exit on the terminal corners and no content
 *   twoHalves    — a call whose arguments ride its announcement and whose
 *                  answer rides its completion alone, neither repeated
 *   lateReports  — the prompt answered, then three chunks with no turn and no
 *                  word of activity: two under one message id, one under
 *                  another
 *   fail         — a JSON-RPC error, after writing to stderr
 *   die          — the process EXITS mid-turn, which is an adapter that
 *                  crashed: no answer, a closed pipe, and a client that has
 *                  to notice by itself
 *   close its output — the OUTPUT GOES mid-turn with the process still up:
 *                  descriptor 1 is closed, so the pipe ends and the client
 *                  reads *nothing came back* with no exit to report
 *   roster       — one of the agent's own forwarded messages, naming the model
 *                  it is running and what it reached of the servers it was
 *                  handed
 *   groups       — a `config_option_update` whose model picker sorts its rows
 *                  under HEADINGS, which ACP allows and this adapter does not
 *                  send: only the leaves are values anybody can pick
 *   recorded     — the `config_option_update` the pinned adapter REALLY sent,
 *                  recorded off a live session, and one of the agent's own
 *                  forwarded messages naming a model only that payload offers
 *
 * Seven more turns say back what this process was TOLD, which is the only way a
 * test can ask the one thing that knows: `servers` says the server names every
 * open was handed and `serverShapes` those entries verbatim (the stdio/http
 * arm is a key's presence, not a name), `meta` the `_meta` each open carried,
 * `modes` the permission
 * modes that were asked for, `prompts` the bodies of the prompts that have
 * arrived, and `blocks` their CONTENT BLOCKS — whether an attachment really
 * crossed the pipe as an `image`, a `resource` or a `resource_link` is a
 * question only this end can answer. `leftAnswers` says what the permission
 * requests `--ask-about-the-left-session` sent were answered. Through the
 * harness's own door rather than around it.
 *
 * `session/set_mode` REFUSES anything but `bypassPermissions`, which is how one
 * fixture covers both halves of the bypass rule: the mode a leg really asks for
 * is confirmed, and a leg that asks for another gets the refusal that must not
 * be fatal. `session/set_config_option` refuses a STRING for the boolean
 * setting, exactly as the pinned adapter refuses one.
 *
 * `session/load` ANSWERS TO THE ID IT IS ASKED FOR, the way a real store does:
 * `gone-…` is a conversation this agent does not have (`-32002 Resource not
 * found: <id>`, the pinned adapter's own refusal for a session id its CLI has
 * forgotten) and `locked-…` is one it will not open for want of a signature
 * (`-32000`). Anything else loads.
 */

interface Message {
  readonly id?: unknown;
  readonly method?: string;
  readonly params?: {
    readonly sessionId?: string;
    readonly modeId?: string;
    readonly configId?: string;
    readonly value?: string | boolean;
    readonly type?: string;
    readonly prompt?: ReadonlyArray<Record<string, unknown>>;
    readonly mcpServers?: ReadonlyArray<{ readonly name?: string }>;
    readonly _meta?: unknown;
    readonly clientCapabilities?: unknown;
  };
  readonly result?: unknown;
}

const write = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

const respond = (id: unknown, result: unknown): void => {
  write({ jsonrpc: "2.0", id, result });
};

const refuse = (
  id: unknown,
  code: number,
  message: string,
  data?: unknown,
): void => {
  write({
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  });
};

const update = (sessionId: string, body: unknown): void => {
  write({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: body },
  });
};

/** The conversation this process is in, and the one before it. A fresh id per
 *  `session/new` — `sess-1`, `sess-2`, … — so "the session we left" is a
 *  different string from "the session we are in", which is the whole subject of
 *  the leftover fence. */
let opened = 0;
let session = "sess-1";
let previous: string | null = null;

/** The model this conversation is on, as the picker's own value. Moved by
 *  `session/set_config_option` and reported back in `configOptions`, which is
 *  how a client's remembered model is put back after an open. */
let model = "default";

/** ... and whether this conversation is on FAST MODE, which is the pinned
 *  adapter's one BOOLEAN setting: no rows to pick from, a `true`/`false`
 *  `currentValue`, and a `session/set_config_option` that takes a real boolean
 *  rather than the string `"true"` — refused here exactly as the adapter
 *  refuses it, because a client that sent the string would otherwise pass a
 *  test and fail against the thing it is a fixture for. */
let fast = false;

/** The server names handed to each open, in the order the opens happened. */
const handed: Array<ReadonlyArray<string>> = [];
/** ... and the ENTRIES themselves, verbatim. The names alone cannot see the
 *  one thing the wire shape turns on: a stdio entry must carry NO `type` key
 *  and an http entry must carry `type: "http"`, because the pinned adapter
 *  reads the arm off the key's presence and silently drops an entry that
 *  carries `type: "stdio"`. A test that only counted names would stay green
 *  while the conductor lost its hands. */
const handedRaw: Array<ReadonlyArray<unknown>> = [];
/** ... and the `_meta` each open carried, same order. */
const metas: Array<unknown> = [];
/** ... and every permission mode asked for, as `[session, mode]`. */
const modes: Array<ReadonlyArray<string>> = [];
/** ... and the BODY of every prompt that has arrived, whole — what the teaching
 *  test needs, because "did the standing prompt ride the second turn" is a
 *  question about a string nobody but this process ever sees. */
const prompts: Array<string> = [];
/** ... and the CONTENT BLOCKS of every prompt, whole. The bodies above are the
 *  text and nothing else; an attachment is a block beside it, and whether an
 *  image arrived as an `image` block with its base64 intact is a question only
 *  the process at the other end of the pipe can answer. */
const blocks: Array<unknown> = [];
/** ... and the words STEERED into a running turn, in order — the only record
 *  that a steer really landed, since nothing else about it reaches a reader. */
const steered: Array<string> = [];
let capabilities: unknown = null;
/**
 * `--ask-about-the-left-session`: every `session/new` after the first sends a
 * PERMISSION REQUEST naming the session being left, and holds its own answer
 * until that request is answered — the moment a client has left one
 * conversation and not yet been told the next, which is exactly when a stale
 * request has no live session to be compared with.
 */
const askAboutLeft = process.argv.includes("--ask-about-the-left-session");
/** ... what those requests were answered, in order, and the open waiting on
 *  the one in flight. */
const leftAnswers: Array<unknown> = [];
let heldOpen: { readonly id: unknown; readonly result: unknown } | null = null;
/** `--patient-login`: the sign-in command waits for a typed line instead of
 *  finishing at once. */
const patientLogin = process.argv.includes("--patient-login");
/** `--odd-sign-ins`: the handshake also advertises sign-in kinds nobody
 *  implements. */
const oddSignIns = process.argv.includes("--odd-sign-ins");
/**
 * `--stored`: this agent KEEPS conversations and will list them
 * (`session/list`, advertised as `sessionCapabilities.list`). Behind a flag
 * because listing changes what a boot does — an agent with stored
 * conversations is one a client may adopt from — and every suite that does not
 * ask about the picker wants the agent that keeps nothing.
 */
const storedSessions = process.argv.includes("--stored");
/** `--stored-child`: the listing also holds a HELPER's own conversation, the
 *  newest of all, marked in a corner of its entry's `_meta` as sent out by
 *  `stored-1` — the shape of an agent that keeps a subagent's conversation
 *  beside the one that sent it. */
const storedChild = process.argv.includes("--stored-child");
/** `--says-on-setting`: a setting changed says one unnamed chunk of prose
 *  first, with no prompt unanswered — words between turns, triggered by a
 *  request rather than by a clock. */
const saysOnSetting = process.argv.includes("--says-on-setting");

/** Whether the handshake is answered only after a pause, so a client has a
 *  bring-up in flight long enough to abandon it. */
const slowHandshake = process.argv.includes("--slow-handshake");
let handshakeHeld = false;

/** Whether this process has CLOSED ITS OWN OUTPUT (`close its output`). What
 *  arrives on stdin afterwards is DROPPED: there is nowhere to answer it, and
 *  a write to a closed descriptor is a crash. Reading it is what keeps the
 *  process up — a paused stdin is not a hold on anything. */
let silent = false;

/** The turn whose prompt is still unanswered, so a cancel can end it. */
let openTurn: unknown = null;
/** ... and the `slow` turn, which is held open until a SECOND prompt arrives.
 *  A TRIGGER rather than a timer: the test about a queued message is about the
 *  message waiting its turn, and a fixture that released on a clock made it a
 *  test about how fast a machine is. */
let slowTurn: unknown = null;
/** ... and the `talkingSlow` turn, held the same way, which has already SAID
 *  something when it is held and says the rest when it is let go. The rest,
 *  the answer and the next turn's first words leave in one tick, which is
 *  what an agent that finished one prompt and took up the next one looks like
 *  on the wire. */
let talkingTurn: unknown = null;
/** ... and the `speakAgainThenDie` turn, held the same way: it has spoken when
 *  it is held, speaks AGAIN when the next prompt arrives, and then the process
 *  exits with neither prompt answered — words from the turn ahead that reach
 *  this end after the message behind it went out. */
let dyingTurn: unknown = null;
/**
 * ... and A TURN THE AGENT STARTED BY ITSELF (`ownTurn`). No prompt is behind
 * it, so nothing this process owes an answer for says it is running: only the
 * agent's own forwarded word does (`_test/raw`'s `activity`, standing in for
 * the pinned Claude adapter forwarding its CLI's `session_state_changed`).
 *
 * A prompt that arrives DURING it is taken INTO it — as the wrapped CLI takes
 * pushed input into the turn it is on at a tool round — and the turn ends.
 * What then becomes of that prompt is the pinned adapter's, MEASURED
 * (`@kolu/acp-claude`'s `adapter/patches/README.md`):
 *
 *   - with kolu's third patch (this fixture's default), the turn's result
 *     answers it, `end_turn`, as the turn ends;
 *   - without it (`--swallows`), it is answered by nobody until the NEXT
 *     prompt's echo (`end_turn`) or a cancel's force-cancel grace
 *     (`cancelled`, thirty seconds on the real adapter, at once here).
 *     `swallowed` is that prompt. `--keeps-swallowed` is an adapter whose
 *     next prompt does NOT release it (the CLI has not taken that one in),
 *     which leaves a cancel as the only way out — one that ends the prompt
 *     behind it too.
 *
 * Left alone the turn ends on its own a moment later, which is the one clock
 * in this file: an own turn is by definition one nothing here can trigger.
 *
 * `ownTurnUnsaid` is the same turn starting a moment AFTER the prompt that
 * preceded it was answered, before the agent said it was running.
 */
let ownTurn: ReturnType<typeof setTimeout> | null = null;
let swallowed: Message | null = null;
const swallows = process.argv.includes("--swallows");
const keepsSwallowed = process.argv.includes("--keeps-swallowed");
const OWN_TURN_MS = 1_500;

function endOwnTurn(said: string, tookIn: Message | null = null): void {
  clearTimeout(ownTurn ?? undefined);
  ownTurn = null;
  update(session, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: said },
  });
  // The turn's result answers the prompt it took in — or, unpatched, nobody.
  if (tookIn !== null) {
    if (swallows) swallowed = tookIn;
    else respond(tookIn.id, { stopReason: "end_turn" });
  }
  write({ jsonrpc: "2.0", method: "_test/raw", params: { activity: "idle" } });
}
/**
 * ONE TURN AT A TIME, with the rest behind it — which is what every agent kolu
 * talks to does with a prompt sent while it is busy, and what the harness's
 * `queued` mark is a claim about. A fixture that answered its prompts in
 * whatever order they finished would make the queue's whole subject —
 * the message waiting its turn, got to in order — unassertable.
 */
const waiting: Array<Message> = [];
let busy = false;
/** An agent that holds NO queue: a prompt sent while it is busy is refused,
 *  which is the opposite promise to the one above and the one a product has
 *  to draw differently. */
const noQueue = process.argv.includes("--no-queue");
/** `--steer-fails`: a steer while a turn runs is answered `failed` — the turn
 *  is running and the words could not be put into it, which says neither
 *  that they were taken nor that nothing was running. */
const steerFails = process.argv.includes("--steer-fails");
/** `--steer-lost`: the held `slow` turn ends JUST BEFORE a steer is answered,
 *  and the steer is then told nothing was running — the race a client steering
 *  a turn it believes is running loses, made deterministic. */
const steerLost = process.argv.includes("--steer-lost");
/** `--cancel-ends-all-running-first` is the cancel below answering the RUNNING
 *  prompt before the ones waiting behind it. Which order the pinned adapter
 *  answers in is not known, so a client has to read both the same. */
const runningFirst = process.argv.includes("--cancel-ends-all-running-first");
/** A cancel that ends EVERY prompt the agent holds, each with `cancelled`,
 *  rather than only the one it is running — one press, several turns over.
 *  That is the pinned Claude adapter's behaviour, from 0.86.0 (upstream
 *  PR 1228; measured at 0.117.1: a queued prompt is answered `cancelled` and
 *  no turn reads it). The default, where a queued prompt runs once the
 *  cancelled turn ends, is the older adapters' (measured at 0.81.2). */
const cancelEndsAll =
  process.argv.includes("--cancel-ends-all") || runningFirst;
/** `--quiet-load`: a load reports no usage, as the pinned adapter's does —
 *  nothing about how full the context is arrives until the first turn. */
const quietLoad = process.argv.includes("--quiet-load");

function enqueue(message: Message): void {
  if (swallowed !== null && !keepsSwallowed) {
    // THE NEXT PROMPT is one of the two things that drains a swallowed one.
    const stuck = swallowed;
    swallowed = null;
    respond(stuck.id, { stopReason: "end_turn" });
  }
  if (ownTurn !== null) {
    endOwnTurn(" own-turn: took that in, and done", message);
    return;
  }
  if (busy && noQueue) {
    // `refuse`, not `refuseTurn`: the turn it is busy with is still running.
    refuse(message.id, -32603, "busy: one prompt at a time");
    return;
  }
  if (busy) {
    waiting.push(message);
    // The second prompt is what lets the first one go: see `slowTurn` — unless
    // a cancel is what this run is about, which ends them all itself.
    if (slowTurn !== null && !cancelEndsAll) {
      const held = slowTurn;
      slowTurn = null;
      finish(held, "end_turn");
    }
    if (talkingTurn !== null) {
      const held = talkingTurn;
      talkingTurn = null;
      update(session, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "A-reply-part-2" },
      });
      update(session, {
        sessionUpdate: "tool_call",
        toolCallId: "call-of-A",
        title: "a call the first turn made",
        status: "completed",
      });
      update(session, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "A-reply-part-3" },
      });
      finish(held, "end_turn");
    }
    if (dyingTurn !== null) {
      dyingTurn = null;
      update(session, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: " and still talking" },
      });
      setTimeout(() => {
        process.stderr.write("fixture-agent: gone\n");
        process.exit(1);
      }, 50);
    }
    return;
  }
  busy = true;
  turn(message);
}

/** A turn's answer, and the next one off the queue. Every ending goes through
 *  here, including the cancel's, so the queue cannot be left holding a turn
 *  nothing is going to start. */
function finish(id: unknown, stopReason: string): void {
  respond(id, { stopReason });
  busy = false;
  const next = waiting.shift();
  if (next !== undefined) {
    busy = true;
    turn(next);
  }
}

/** ... and a turn the agent REFUSES is a turn that ended too: the request
 *  fails, but this agent is still there and the next prompt in the queue is
 *  its to run. Without this, one refused turn left the fixture busy for ever
 *  and every later prompt — a *send again*, the next message — waited on a
 *  turn nothing was going to finish. */
function refuseTurn(
  id: unknown,
  code: number,
  message: string,
  data?: unknown,
): void {
  refuse(id, code, message, data);
  busy = false;
  const next = waiting.shift();
  if (next !== undefined) {
    busy = true;
    turn(next);
  }
}

/**
 * END WHATEVER IS RUNNING — after `session/cancel`, and after a `session/close`
 * too, because ACP says a close MUST cancel anything ongoing in the session as
 * if a cancel had been asked for.
 *
 * `swallowed` first and on its own: it is a prompt the agent took INTO a turn of
 * its own and never answered, so the turn it was part of is already over.
 */
function cancelWork(): void {
  if (swallowed !== null) {
    // ... and a CANCEL is the other way out of a swallowed prompt, as
    // `cancelled` — and it does not stop there.
    const stuck = swallowed;
    swallowed = null;
    respond(stuck.id, { stopReason: "cancelled" });
  }
  if (openTurn !== null) {
    // THE SLOT IS CLEARED BEFORE THE TURN IS FINISHED: `finish` runs the next
    // prompt in the queue, and one of those may take the slot again — clearing
    // afterwards would take the NEXT turn's question away from it.
    const held = openTurn;
    openTurn = null;
    finish(held, "cancelled");
    return;
  }
  if (slowTurn !== null) {
    const held = slowTurn;
    slowTurn = null;
    // THE PROMPTS BEHIND IT LEAVE THE QUEUE FIRST, in either order: `finish`
    // runs the next prompt in the queue, and none of these may run.
    const behind = cancelEndsAll ? waiting.splice(0, waiting.length) : [];
    if (runningFirst) finish(held, "cancelled");
    for (const one of behind) respond(one.id, { stopReason: "cancelled" });
    if (!runningFirst) finish(held, "cancelled");
  }
}

/** Outgoing requests of our own (the elicitation), by id. */
let asked = 0;
process.stderr.write("fixture-agent: started\n");

let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  // NOTHING IS READ AFTER THE OUTPUT IS GONE: the handle is held open so the
  // process stays up, and what it carries is dropped ({@link silent}).
  if (silent) return;
  pending += chunk;
  const lines = pending.split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) {
    if (line.trim() === "") continue;
    handle(JSON.parse(line) as Message);
  }
});

/**
 * THE SETTINGS THIS CONVERSATION REPORTS — four in the pinned Claude
 * adapter's own shape. The adapter sends five (`ultracode` came in 0.97.0, the
 * order model, effort, fast, ultracode, mode, agent in 0.109.0);
 * nothing kolu reads depends on the count or the order, and these four cover
 * every kind it draws.
 *
 * A MODEL picker whose values are ALIASES (so the harness's own picker reading
 * is exercised), a MODE selector, which is the row a confirmed
 * `session/set_mode` has to move, an EFFORT selector under the adapter's own
 * `thought_level` category — a select like any other, and the one a panel that
 * filtered sections by category would silently lose — and FAST MODE, which is
 * a BOOLEAN: no rows at all, which is what a popover that only knew how to
 * draw rows rendered as a heading with nothing under it.
 */
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    description: "AI model to use",
    type: "select",
    category: "model",
    currentValue: model,
    options: [
      { value: "default", name: "Default" },
      { value: "sonnet", name: "Sonnet" },
      { value: "haiku", name: "Haiku" },
    ],
  },
  {
    id: "mode",
    name: "Permission mode",
    type: "select",
    category: "mode",
    currentValue: "default",
    options: [
      { value: "default", name: "Ask every time" },
      { value: "bypassPermissions", name: "Bypass permissions" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    description: "Available effort levels for this model",
    type: "select",
    category: "thought_level",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
  {
    id: "fast",
    name: "Fast mode",
    description: "Answer quickly, with a smaller model where it will do",
    type: "boolean",
    category: "model_config",
    currentValue: fast,
  },
];

/**
 * THE PICKER THE REAL ADAPTER REALLY SENDS — one live session's
 * `configOptions`, recorded off the wire (`initialize` + `session/new` against
 * the pinned adapter, driving agent-distro's own `claude`) and pasted here
 * UNEDITED.
 *
 * It is recorded rather than written because the shapes in it are nobody's
 * invention: `_meta` on the mode rows, an `effort` row with six levels, a
 * `fast` row that is a SELECT of on/off rather than the boolean the settings
 * above send, and a model picker whose fourteen rows mix aliases
 * (`opus`, `fable`) with dated API ids. The row that matters is
 * `claude-fable-5-2`: the adapter used to drive the CLI bundled in the Claude
 * Agent SDK, whose picker had five rows and no Fable 5.2 in it at all, so a
 * model the machine's own terminals offered could not be chosen in the
 * conductor — and the missing row read as a reading that dropped what it
 * did not recognise. This payload is what proves that reading keeps it.
 */
const RECORDED = [
  {
    id: "mode",
    name: "Mode",
    description: "Session permission mode",
    category: "mode",
    type: "select",
    currentValue: "default",
    options: [
      {
        value: "default",
        name: "Manual",
        description: "Always ask before making changes",
        _meta: { kind: "standard" },
      },
      {
        value: "acceptEdits",
        name: "Accept edits",
        description: "Automatically accept all file edits",
        _meta: { kind: "standard" },
      },
      {
        value: "plan",
        name: "Plan",
        description: "Create a plan before making changes",
        _meta: { kind: "plan" },
      },
      {
        value: "auto",
        name: "Auto",
        description: "Claude handles permission decisions",
        _meta: { kind: "auto_review" },
      },
      {
        value: "bypassPermissions",
        name: "Bypass permissions",
        description: "Accepts all permissions",
        _meta: { kind: "full_access" },
      },
    ],
  },
  {
    id: "model",
    name: "Model",
    description: "AI model to use",
    category: "model",
    type: "select",
    currentValue: "default",
    options: [
      {
        value: "default",
        name: "Default (recommended)",
        description: "Opus 5.5",
      },
      {
        value: "opus",
        name: "Opus 5.5",
        description: "For complex work and everyday tasks",
      },
      {
        value: "claude-fable-5-2",
        name: "Fable 5.2",
        description: "For your toughest challenges",
      },
      {
        value: "sonnet",
        name: "Sonnet 5.5",
        description: "Most efficient for simpler tasks",
      },
      {
        value: "haiku",
        name: "Haiku 5.5",
        description: "Fastest for quick answers",
      },
      {
        value: "fable",
        name: "Fable 5.1",
        description: "Most capable for your hardest and longest-running tasks",
      },
      {
        value: "claude-haiku-4-5-20251001",
        name: "Haiku 4.5",
        description: "Fastest for quick answers",
      },
      {
        value: "claude-sonnet-5",
        name: "Sonnet 5",
        description: "Efficient for routine tasks",
      },
      {
        value: "claude-opus-5",
        name: "Opus 5",
        description: "Best for everyday, complex tasks",
      },
      {
        value: "claude-fable-5",
        name: "Fable 5",
        description: "Most capable for your hardest and longest-running tasks",
      },
      {
        value: "claude-opus-4-8",
        name: "Opus 4.8",
        description: "Best for everyday, complex tasks",
      },
      {
        value: "claude-opus-4-7",
        name: "Opus 4.7",
        description: "Best for everyday, complex tasks",
      },
      {
        value: "claude-opus-4-6",
        name: "Opus 4.6",
        description: "Best for everyday, complex tasks",
      },
      {
        value: "claude-sonnet-4-6",
        name: "Sonnet 4.6",
        description: "Efficient for routine tasks",
      },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    description: "Available effort levels for this model",
    category: "thought_level",
    type: "select",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Xhigh" },
      { value: "max", name: "Max" },
    ],
  },
  {
    id: "fast",
    name: "Fast mode",
    description: "Faster responses on supported models",
    category: "model_config",
    type: "select",
    currentValue: "off",
    options: [
      { value: "on", name: "On" },
      { value: "off", name: "Off" },
    ],
  },
];

function handle(message: Message): void {
  if (
    message.method === undefined &&
    typeof message.id === "string" &&
    message.id.startsWith("left-")
  ) {
    leftAnswers.push(message.result ?? null);
    if (heldOpen !== null) respond(heldOpen.id, heldOpen.result);
    heldOpen = null;
    return;
  }
  switch (message.method) {
    case "initialize":
      if (slowHandshake && !handshakeHeld) {
        handshakeHeld = true;
        setTimeout(() => handle(message), 500);
        return;
      }
      capabilities = message.params?.clientCapabilities ?? null;
      respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          // ... and, behind `--stored`, that this agent KEEPS conversations
          // and will list them. Off by default because an agent with stored
          // conversations is one a client may adopt from, and every suite
          // that is not about the picker wants the agent that keeps none.
          ...(storedSessions ? { sessionCapabilities: { list: {} } } : {}),
          // What an attachment is allowed to be, said by the agent — the two
          // the pinned adapter advertises. A client may send an `image` block
          // or embed a file's text only because of this line.
          promptCapabilities: { image: true, embeddedContext: true },
          // ... and what this agent does with a prompt sent while it is BUSY:
          // it holds it behind the turn it is working on, which is the claim
          // the pinned adapter makes in its own corner of `_meta` and the one
          // `queued` is a promise about.
          _meta: { claudeCode: { promptQueueing: true } },
        },
        // STEERING IS ADVERTISED HERE, beside `agentCapabilities` rather than
        // inside it, which is where the steering extension's contract puts it
        // and where a leg reads it. Without this line the harness would offer
        // no interruption at all and the steer lane would be unreachable.
        _meta: { steering: { supported: true } },
        authMethods: [
          {
            id: "subscription",
            name: "Claude subscription",
            type: "terminal",
            // A login that finishes at once — so a person signing in AGAIN
            // (another account, a stale login) runs to "signed-in" here.
            // `--patient-login` makes it wait for one typed line instead, so a
            // test can do something else while an attempt is running.
            _meta: {
              "terminal-auth": {
                command: process.execPath,
                args: patientLogin
                  ? [
                      "-e",
                      "process.stdout.write('type the code\\n'); process.stdin.once('data', () => process.exit(0))",
                    ]
                  : ["-e", "process.stdout.write('signed in\\n')"],
              },
            },
          },
          // `--odd-sign-ins`: two more methods, of kinds no client here runs —
          // a credential box (`env_var`) and one no version has defined — so a
          // test can ask whether either is offered as a button.
          ...(oddSignIns
            ? [
                {
                  id: "api-key",
                  name: "An API key",
                  type: "env_var",
                  vars: [{ name: "EXAMPLE_API_KEY" }],
                },
                { id: "pigeon", name: "By carrier pigeon", type: "pigeon" },
              ]
            : []),
        ],
      });
      return;
    case "session/list":
      // THE CONVERSATIONS THIS ENGINE HAS, scoped to the directory the client
      // asked about — which is what the protocol says a listing is, and what
      // a picker draws.
      respond(message.id, {
        sessions: storedSessions
          ? [
              {
                sessionId: "stored-1",
                cwd: process.cwd(),
                title: "the conversation before this one",
                updatedAt: "2026-01-02T00:00:00.000Z",
              },
              ...(storedChild
                ? [
                    {
                      sessionId: "stored-helper-1",
                      cwd: process.cwd(),
                      title: "a helper's own conversation",
                      updatedAt: "2026-01-03T00:00:00.000Z",
                      _meta: { corner: { childOf: "stored-1" } },
                    },
                  ]
                : []),
            ]
          : [],
      });
      return;
    case "session/new":
      opened += 1;
      previous = opened === 1 ? null : session;
      session = `sess-${opened}`;
      handed.push(
        (message.params?.mcpServers ?? []).map((one) => one.name ?? ""),
      );
      handedRaw.push(message.params?.mcpServers ?? []);
      metas.push(message.params?._meta ?? null);
      if (askAboutLeft && previous !== null) {
        heldOpen = {
          id: message.id,
          result: { sessionId: session, configOptions: configOptions() },
        };
        write({
          jsonrpc: "2.0",
          id: `left-${opened}`,
          method: "session/request_permission",
          params: {
            sessionId: previous,
            toolCall: { toolCallId: `late-${opened}`, title: "Edit a file" },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        return;
      }
      respond(message.id, {
        sessionId: session,
        configOptions: configOptions(),
      });
      return;
    case "session/load": {
      // WHICH CONVERSATION THIS AGENT ADMITS TO HAVING, chosen by the id the
      // client asks for — the same trick the turns play with their prompt
      // text, because a resume's only input IS the id.
      //
      // `gone-…` is the one the owner's host hit: a session id kolu wrote
      // down and this CLI knows nothing about, refused with the pinned
      // adapter's own answer — measured at 0.117.1, `-32002 Resource not
      // found` with the id in `data.sessionId` and not in the sentence.
      // `locked-…` is the other refusal a
      // load can take — ACP's `-32000`, nobody is signed in — and the two must
      // not be read alike: one is a dead id, the other is a dead agent until
      // somebody signs in.
      const asked = message.params?.sessionId ?? "";
      if (asked.startsWith("gone-")) {
        refuse(message.id, -32002, "Resource not found", { sessionId: asked });
        return;
      }
      if (asked.startsWith("locked-")) {
        refuse(message.id, -32000, "Authentication required");
        return;
      }
      previous = session === message.params?.sessionId ? previous : session;
      session = message.params?.sessionId ?? session;
      handed.push(
        (message.params?.mcpServers ?? []).map((one) => one.name ?? ""),
      );
      handedRaw.push(message.params?.mcpServers ?? []);
      metas.push(message.params?._meta ?? null);
      // A LOAD REPLAYS, then answers — and what it replays is TWO unlike
      // things down one stream. These two frames are the conversation this
      // client is coming back to, as the agent remembers it: history the
      // client already holds, which is what makes dropping them the point.
      update(session, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "what did I ask you before?" },
      });
      update(session, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "the answer you already have" },
      });
      // ... and these two are the session AS IT STANDS — the slash commands it
      // offers and how full its context is. Nobody but this process knows
      // either, so a client that dropped the whole stream would come back to a
      // conversation with no completion and no context meter.
      update(session, {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "compact", description: "summarise the conversation" },
          { name: "cost", description: "what this has cost" },
        ],
      });
      if (!quietLoad)
        update(session, {
          sessionUpdate: "usage_update",
          used: 22102,
          size: 200000,
        });
      respond(message.id, { configOptions: configOptions() });
      return;
    }
    case "session/set_mode":
      // POSITIVELY: the one mode this fixture has, and a refusal for anything
      // else — the shape a host that cannot have the mode really answers with.
      if (message.params?.modeId !== "bypassPermissions") {
        refuse(
          message.id,
          -32602,
          `mode \`${message.params?.modeId ?? ""}\` is not available here`,
        );
        return;
      }
      modes.push([
        message.params?.sessionId ?? "",
        message.params?.modeId ?? "",
      ]);
      // Acknowledged WITHOUT a `config_option_update`, exactly as the pinned
      // adapter does: whether the mode row on screen follows is the client's
      // problem to solve, and it is one the client is supposed to have solved.
      respond(message.id, {});
      return;
    case "session/set_config_option":
      // THE BOOLEAN SETTING TAKES A BOOLEAN, which is the pinned adapter's own
      // refusal: `{type: "boolean", value: true}` and nothing else — the
      // string `"true"` is `Invalid value for config option fast` there, so a
      // client that sent one would pass here and fail against the real thing.
      if (message.params?.configId === "fast") {
        if (
          message.params.type !== "boolean" ||
          typeof message.params.value !== "boolean"
        ) {
          refuse(
            message.id,
            -32602,
            `invalid value for config option fast: ${String(message.params.value)}`,
          );
          return;
        }
        fast = message.params.value;
        respond(message.id, { configOptions: configOptions() });
        return;
      }
      if (message.params?.configId !== "model") {
        refuse(message.id, -32602, "there is no such setting");
        return;
      }
      // A VALUE THE PICKER DOES NOT OFFER IS REFUSED, which is what a real
      // agent does with one: the conversation stays on the model it was on,
      // and the client has a refusal to report rather than a confirmation of
      // something that did not happen.
      if (
        typeof message.params.value !== "string" ||
        !["default", "sonnet", "haiku"].includes(message.params.value)
      ) {
        refuse(
          message.id,
          -32602,
          `no model is called \`${String(message.params.value ?? "")}\``,
        );
        return;
      }
      model = message.params.value;
      if (saysOnSetting)
        update(session, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "a word between turns" },
        });
      respond(message.id, { configOptions: configOptions() });
      return;
    case "session/close":
      // A CONVERSATION ENDED, which every agent that holds anything per
      // session has to be told — the pinned adapter holds a `claude` CLI, and
      // a client that opened a second conversation without this left the
      // first one running for the life of the process. The subprocess that has
      // to die is `subprocess-agent.ts`'s, where the count is the assertion.
      //
      // ... AND ITS WORK GOES WITH IT: ACP says a close MUST cancel anything
      // ongoing in the session, as if `session/cancel` had been called. A
      // session answered as closed with a turn still running is a prompt
      // nothing will ever answer, which a client cannot tell from an agent
      // that has hung.
      cancelWork();
      respond(message.id, {});
      return;
    case "session/cancel":
      // A CANCEL ENDS WHATEVER IS RUNNING, which is what makes the steer's
      // hardest case reachable: a turn a person stopped answers a steer aimed
      // at it the same way a turn that merely finished does.
      cancelWork();
      return;
    case "session/prompt":
      enqueue(message);
      return;
    case "_session/steering": {
      // THE EXTENSION, as the pinned adapter behaves: words go INTO the turn
      // that is running, and when nothing is running they come BACK for the
      // client to send itself — which is the `idleBehavior: "promptRequired"`
      // kolu asks for on every steer, and the only answer a client that owns
      // its own turns can use.
      if (steerLost && slowTurn !== null) {
        const held = slowTurn;
        slowTurn = null;
        finish(held, "end_turn");
      }
      if (!busy) {
        respond(message.id, { outcome: "promptRequired" });
        return;
      }
      if (steerFails) {
        respond(message.id, { outcome: "failed" });
        return;
      }
      const first = message.params?.prompt?.[0];
      steered.push(typeof first?.text === "string" ? first.text : "");
      respond(message.id, { outcome: "injected" });
      return;
    }

    default:
      // A response to a request WE made — the elicitation, and the turn it
      // belongs to ends here. THE SLOT IS CLEARED FIRST, for the reason the
      // cancel gives: `finish` runs the next prompt in the queue, and one of
      // those may take the slot again.
      if (message.method === undefined && openTurn !== null) {
        const answered = openTurn;
        openTurn = null;
        finish(answered, "end_turn");
      }
      return;
  }
}

function turn(message: Message): void {
  // THE LAST LINE, not the whole message. A real prompt carries kolu's standing
  // instruction above the words somebody typed, and that instruction is prose
  // about asking, waiting and servers — so a fixture that matched anywhere in
  // the body answered the teaching rather than the turn.
  const first = message.params?.prompt?.[0];
  const body = typeof first?.text === "string" ? first.text : "";
  prompts.push(body);
  blocks.push(message.params?.prompt ?? []);
  const text = body.trimEnd().split("\n").pop() ?? "";
  const says = (said: string): void => {
    update(session, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: said },
    });
  };
  if (text === "locked") {
    // A TURN THE ACCOUNT CANNOT RUN — ACP's `-32000`, the same refusal
    // `session/load` gives for a `locked-…` id. It is here for the row kinds a
    // turn can be the delivery of: a wake refused this way must not be told to
    // sign in, because a wake is kolu's own line and has no such field.
    refuseTurn(message.id, -32000, "Authentication required");
    return;
  }
  if (text === "servers") {
    // WHAT EVERY OPEN OF THIS PROCESS WAS HANDED, in order — the only process
    // that knows, answering the only question a test can ask it through the
    // harness's own door.
    says(JSON.stringify(handed));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "serverShapes") {
    // ... and the same opens as WHOLE ENTRIES, so a test can read the one key
    // the adapter's arm selection turns on.
    says(JSON.stringify(handedRaw));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "capabilities") {
    says(JSON.stringify(capabilities));
    finish(message.id, "end_turn");
    return;
  }
  const used = /^used (\d+)$/.exec(text)?.[1];
  if (used !== undefined) {
    update(session, {
      sessionUpdate: "usage_update",
      used: Number(used),
      size: 1000000,
    });
    says("noted");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "compactLate") {
    says("working");
    update(session, {
      sessionUpdate: "compaction_update",
      compactionId: `compaction-${prompts.length}`,
      status: "in_progress",
    });
    update(session, {
      sessionUpdate: "compaction_update",
      compactionId: `compaction-${prompts.length}`,
      status: "completed",
      summary: [{ type: "text", text: "The turn was half done." }],
    });
    says("done");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "compact" || text === "compactFails") {
    // A COMPACTION AT THE START OF A TURN: the opening frame, the summary in
    // chunks, the terminal frame, then the status-only duplicate of it the
    // pinned adapter sends with the token counts.
    const compactionId = `compaction-${prompts.length}`;
    const report = (body: Record<string, unknown>): void =>
      update(session, {
        sessionUpdate: "compaction_update",
        compactionId,
        ...body,
      });
    report({ status: "in_progress" });
    if (text === "compactFails") {
      report({
        status: "failed",
        error: "the summary request was refused (overloaded)",
      });
    } else {
      for (const chunk of ["Two works are open. ", "Nothing waits on you."])
        update(session, {
          sessionUpdate: "compaction_summary_chunk",
          compactionId,
          content: { type: "text", text: chunk },
        });
      report({ status: "completed" });
      report({
        status: "completed",
        _meta: { contextCompaction: { trigger: "automatic" } },
      });
      update(session, {
        sessionUpdate: "usage_update",
        used: 14000,
        size: 1000000,
      });
    }
    says("carried on");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "meta") {
    says(JSON.stringify(metas));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "modes") {
    says(JSON.stringify(modes));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "leftAnswers") {
    says(JSON.stringify(leftAnswers));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "blocks") {
    // EVERY BLOCK OF EVERY PROMPT, whole and in order — minus this one, which
    // is the question rather than the subject. The only record of what
    // actually crossed the pipe: an `image` block's base64, a `resource`'s
    // embedded text, a `resource_link`'s absolute path.
    says(JSON.stringify(blocks.slice(0, -1)));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "groups") {
    // A GROUPED SELECT, which ACP allows and the pinned adapter does not send:
    // a model picker that sorts its aliases under headings is the shape in the
    // wild, and a client that offered the headings would offer values nobody
    // can pick. ALL groups and no bare rows, because the protocol's own type
    // is `Array<option> | Array<group>` and a mixed list is a frame the SDK
    // refuses before any client sees it.
    update(session, {
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          id: "model",
          name: "Model",
          type: "select",
          category: "model",
          currentValue: "sonnet",
          options: [
            {
              group: "anthropic",
              name: "Anthropic",
              options: [
                { value: "sonnet", name: "Sonnet" },
                { value: "haiku", name: "Haiku" },
              ],
            },
            {
              group: "aliases",
              name: "Whatever the host picks",
              options: [{ value: "default", name: "Default" }],
            },
          ],
        },
      ],
    });
    says("grouped");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "recorded") {
    // THE REAL PICKER, pushed whole (see `RECORDED`), and then one of the
    // agent's own forwarded messages naming a model only that payload offers.
    // Both halves in one turn because they are one question: the rows a person
    // is offered and the name the header draws are read off the SAME payload,
    // and a model that survives into the picker but comes back out of the
    // header as a raw id is still a conversation nobody can read.
    update(session, {
      sessionUpdate: "config_option_update",
      configOptions: RECORDED,
    });
    write({
      jsonrpc: "2.0",
      method: "_test/raw",
      params: { model: "claude-fable-5-2" },
    });
    says("recorded");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "steered") {
    // Every body this process was handed through `_session/steering`, whole
    // and in order — the only place a steer that LANDED is visible, since a
    // taken steer sends nothing back down the session stream.
    says(JSON.stringify(steered));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "prompts") {
    // Every prompt BODY this process has been sent, whole and in order — minus
    // this one, which is the question rather than the subject.
    says(JSON.stringify(prompts.slice(0, -1)));
    finish(message.id, "end_turn");
    return;
  }
  if (text === "stale") {
    // The leftover FIRST, so a client that drew it would have it above the
    // live one and no later frame could take it back. Addressed to the id this
    // client really held a moment ago, which is the only version of this frame
    // the fence has to catch.
    update(previous ?? "sess-0", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "from the conversation you left" },
    });
    says("live");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "roster") {
    // ONE OF THE AGENT'S OWN MESSAGES, forwarded because the open asked for it
    // — the model this turn is really running on, and what the agent reached
    // of the servers it was handed. `ghost` is a server nobody gave it: a row
    // for that one would be the roster answering a question nobody asked.
    write({
      jsonrpc: "2.0",
      method: "_test/raw",
      params: {
        model: "sonnet",
        servers: [
          { name: "kolu", status: "connected" },
          { name: "ghost", status: "connected" },
        ],
      },
    });
    says("said");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "ask") {
    openTurn = message.id;
    write({
      jsonrpc: "2.0",
      id: `elicit-${++asked}`,
      method: "elicitation/create",
      params: {
        sessionId: session,
        mode: "form",
        message: "Which branch should I use?",
        requestedSchema: {
          type: "object",
          properties: {
            branch: { type: "string", title: "Branch" },
          },
          required: ["branch"],
        },
      },
    });
    return;
  }
  if (text === "visit") {
    // A PAGE TO VISIT for this conversation, and the agent's own word that it
    // is done, back to back: the question is held under the agent's id, and
    // only `elicitation/complete` can settle it, since a page has no fields
    // for a person to answer. The turn ends when the client answers.
    openTurn = message.id;
    write({
      jsonrpc: "2.0",
      id: `elicit-${++asked}`,
      method: "elicitation/create",
      params: {
        sessionId: session,
        mode: "url",
        elicitationId: "page-1",
        url: "https://example.test/approve",
        message: "Approve the change on the page",
      },
    });
    write({
      jsonrpc: "2.0",
      method: "elicitation/complete",
      params: { elicitationId: "page-1" },
    });
    return;
  }
  if (text === "background") {
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "task-1",
      title: "Monitor the build",
      status: "in_progress",
      _meta: {
        background: { task: "build-watch", description: "watch the build" },
      },
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "reap") {
    update(session, {
      sessionUpdate: "tool_call_update",
      toolCallId: "task-1",
      status: "completed",
      _meta: { background: { task: "build-watch", ended: "completed" } },
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "title") {
    // THE AGENT NAMES THE CONVERSATION, which is a fact about the session and
    // arrives on its own frame rather than as part of a turn's answer.
    update(session, {
      sessionUpdate: "session_info_update",
      title: "what we are working on",
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "quiet") {
    // A TURN THAT SAID NOTHING AT ALL: no prose, no call, no plan, no
    // question — it simply ends. Rare and real (a tool-only agent that found
    // nothing to do), and the one ending a reader cannot tell from a turn
    // whose words went somewhere else without being told.
    finish(message.id, "end_turn");
    return;
  }
  if (text === "subagent") {
    // A CALL MADE INSIDE ANOTHER: the agent sends a subagent out
    // (`call-agent`), and the subagent's own call names it as its parent in
    // the `_meta` corner a leg reads (`parentToolUse`).
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-agent",
      title: "explore the outline",
      status: "in_progress",
    });
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-child",
      title: "read a file",
      status: "completed",
      _meta: { parent: "call-agent" },
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "twoTools") {
    // ONE FRAME, TWO MCP CALLS — the shape of an agent that dispatches every
    // MCP tool through one builtin. A client that reported only the first
    // would have a card naming half of what the call did.
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-2",
      title: "mcp__kolu__lifecycle_create + mcp__kolu__agent_say",
      status: "completed",
      rawInput: { host: "remote:prod" },
      // NO `_meta.name`: an agent that dispatches several MCP tools through
      // one builtin has no single name to give, which is exactly why the
      // frame's own title carries both and a leg reads the list off it.
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "panes") {
    // A CALL WITH A TERMINAL IN IT: the announcement opens the pane and the
    // update carries its output, which is the two-frame shape the extension
    // really has. `terminal_info` and `terminal_output` are the metadata a
    // leg that reads terminal output is reading.
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-3",
      title: "run the build",
      status: "in_progress",
    });
    update(session, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-3",
      status: "in_progress",
      content: [{ type: "terminal", terminalId: "term-1" }],
      _meta: {
        terminal_info: { terminal_id: "term-1" },
        terminal_output: { terminal_id: "term-1", data: "building…\n" },
      },
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "partlyStreamed" || text === "quietCommand") {
    // A COMMAND IN A TERMINAL, in the shape of an adapter that can only
    // REPLACE what a call shows: announced with its pane, and completed
    // either with the whole output as text (part of it streamed, so the pane
    // must go) or with no content at all (the pane stays, and the whole
    // output arrives on the terminal corner).
    const partly = text === "partlyStreamed";
    const call = partly ? "call-4" : "call-5";
    const terminal = partly ? "term-2" : "term-3";
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: call,
      title: "run the tests",
      status: "in_progress",
      content: [{ type: "terminal", terminalId: terminal }],
      _meta: { terminal_info: { terminal_id: terminal } },
    });
    if (partly) {
      update(session, {
        sessionUpdate: "tool_call_update",
        toolCallId: call,
        _meta: {
          terminal_output: { terminal_id: terminal, data: "first half\n" },
        },
      });
      update(session, {
        sessionUpdate: "tool_call_update",
        toolCallId: call,
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "first half\nsecond half\n" },
          },
        ],
        _meta: { terminal_exit: { terminal_id: terminal, exit_code: 0 } },
      });
    } else {
      update(session, {
        sessionUpdate: "tool_call_update",
        toolCallId: call,
        status: "completed",
        _meta: {
          terminal_output: {
            terminal_id: terminal,
            data: "first half\nsecond half\n",
          },
          terminal_exit: { terminal_id: terminal, exit_code: 0 },
        },
      });
    }
    finish(message.id, "end_turn");
    return;
  }
  if (text === "twoHalves") {
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-6",
      title: "list the files",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    update(session, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-6",
      status: "completed",
      rawOutput: "a\nb",
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "kolu") {
    update(session, {
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      title: "mcp__kolu__lifecycle_create",
      status: "completed",
      rawInput: {
        // THE FLEET GRAMMAR: `lifecycle_create` names the HOST it is creating
        // on (it has no terminal yet to carry one) and answers a REF. The
        // rest is the tool's own argument set: a worktree cut from a repo,
        // and a command typed at the first prompt.
        host: "remote:prod",
        placement: { kind: "toplevel" },
        repo: "/home/u/kolu",
        worktree: "fix-parser",
        run: "claude",
      },
      rawOutput: {
        id: "remote:prod/7f3e0a91-0000-4000-8000-000000000000",
        pid: 42,
        worktree: {
          path: "/home/u/kolu/.worktrees/fix-parser",
          branch: "fix-parser",
        },
        ran: "claude",
      },
      _meta: { name: "mcp__kolu__lifecycle_create" },
    });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "ownTurn" || text === "ownTurnUnsaid") {
    // THE PROMPT IS ANSWERED, and the agent goes straight on working: a
    // background command it armed has finished, and it starts a turn nobody
    // prompted. It says so the only way an agent can — its own forwarded word
    // — unless this is the turn that started before it could.
    says("armed");
    finish(message.id, "end_turn");
    if (text === "ownTurn") {
      write({
        jsonrpc: "2.0",
        method: "_test/raw",
        params: { activity: "running" },
      });
    }
    ownTurn = setTimeout(() => {
      endOwnTurn(" own-turn: done");
    }, OWN_TURN_MS);
    says(" own-turn: the background command finished");
    return;
  }
  if (text === "slow") {
    slowTurn = message.id;
    return;
  }
  if (text === "talkingSlow") {
    says("A-reply-part-1 ");
    talkingTurn = message.id;
    return;
  }
  if (text === "taskAcrossProse") {
    // A TASK AND A CHILD in the fixture DIALECT's words (`fixture_*`), which
    // only a leg that reads that dialect (`nativeActivity`) understands: the
    // task is armed, the prose starts, the task ends in the middle of it, the
    // prose goes on, and a child agent is sent out.
    update(session, {
      sessionUpdate: "fixture_task",
      id: "t1",
      name: "watch the build",
    });
    says("the first half, ");
    update(session, {
      sessionUpdate: "fixture_task_ended",
      id: "t1",
      state: "completed",
    });
    says("and the second");
    update(session, { sessionUpdate: "fixture_spawned", id: "kid" });
    finish(message.id, "end_turn");
    return;
  }
  if (text === "childOut") {
    // A CHILD STILL OUT WHEN THE TURN ENDS: its end is said on its own
    // channel (`childBack`), not by this turn's.
    update(session, { sessionUpdate: "fixture_spawned", id: "helper" });
    update("helper", {
      sessionUpdate: "tool_call",
      toolCallId: "inner-1",
      title: "read inside the helper",
      status: "in_progress",
    });
    says("sent a helper out");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "childBack") {
    update(session, { sessionUpdate: "fixture_child_ended", id: "helper" });
    says("the helper is back");
    finish(message.id, "end_turn");
    return;
  }
  if (text === "lateReports") {
    // WORDS NOBODY WILL SAY HAVE STOPPED: the prompt is answered first, and
    // no activity word comes before or after them — the agent that says
    // nothing about a turn of its own.
    says("answered");
    finish(message.id, "end_turn");
    for (const [said, messageId] of [
      ["a late ", "late-1"],
      ["report", "late-1"],
      ["another report", "late-2"],
    ])
      update(session, {
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text: said },
      });
    return;
  }
  if (text === "speakThenDie") {
    // A TURN THAT SPOKE BEFORE IT DIED: the words reached the person, so the
    // message they answered plainly arrived.
    says("about to fall over");
    setTimeout(() => {
      process.stderr.write("fixture-agent: gone\n");
      process.exit(1);
    }, 50);
    return;
  }
  if (text === "speakAgainThenDie") {
    says("about to fall over");
    dyingTurn = message.id;
    return;
  }
  if (text === "die") {
    // THE ADAPTER CRASHES, mid-turn and without an answer — the ending nobody
    // asked for and the one a client finds out about through a closed pipe
    // rather than through a reply.
    process.stderr.write("fixture-agent: gone\n");
    process.exit(1);
  }
  if (text === "close its output") {
    // THE WIRE ENDS WITH THE PROCESS STILL UP: descriptor 1 is closed under it,
    // so the parent's read end sees the stream end — which is how a client
    // learns that nothing more will come back — while stdin is still being
    // READ, which is the one open handle that keeps the process alive. What
    // arrives on it is dropped ({@link silent}). `process.stdout.end()` is NOT
    // this: in Node it flushes and leaves the descriptor open, and the parent
    // never sees the end.
    silent = true;
    // THE DESCRIPTOR ITSELF, not `process.stdout.destroy()`: what the parent
    // reads is the pipe, and closing 1 is what ends it.
    process.getBuiltinModule("node:fs").closeSync(1);
    return;
  }
  if (text === "fail") {
    process.stderr.write("fixture-agent: json-rpc boom\n");
    refuseTurn(message.id, -32603, "the model said no");
    return;
  }
  if (text === "limit") {
    // THE ACCOUNT AT ITS LIMIT, the way the pinned Claude adapter refuses a
    // turn for it: `-32603` with the SDK's categorical error kind in `data`.
    // The sentence is the human's own and nothing is read off it.
    refuseTurn(
      message.id,
      -32603,
      "You've hit your weekly limit · resets 4pm",
      { errorKind: "rate_limit" },
    );
    return;
  }
  says("hello back");
  finish(message.id, "end_turn");
}

// A MODULE, not a script: these files import nothing, and two scripts in one
// program share a scope — so `write` here and `write` next door would be one
// redeclared binding rather than two private ones.
export {};

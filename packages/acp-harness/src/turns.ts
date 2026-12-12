/**
 * The turns in flight, IN THE ORDER THEY WENT OUT — which of them the agent
 * has, which of them are still WAITING HERE, and the questions anybody asks
 * about them.
 *
 * There is more than one whenever somebody types while the agent is working:
 * the words go out as a plain prompt, the agent holds them behind the turn it
 * is working on, and until it gets to them there are two turns this process
 * owns and neither has finished.
 *
 * AND TWO TURNS OF DIFFERENT OPENERS ARE NEVER AT THE AGENT TOGETHER. A turn
 * this end started has an ending its caller has to act on (`onChange`'s turn
 * arm), and a turn that goes on the wire the moment the agent is free starts
 * before that caller has been told — so whatever the caller keeps about its own
 * turn is stale for the first moments of the other one. A turn therefore WAITS
 * HERE, unsent, in exactly two cases:
 *
 *   - something is already waiting — one at a time, so a queue keeps its order;
 *   - the turns AT THE AGENT were opened by the OTHER side ({@link Opener}).
 *
 * Turns of the same opener go on the wire together, exactly as they always did,
 * and a turn the agent started by itself is neither opener's and changes
 * nothing here. A waiting turn goes when every turn ahead of it has ended and
 * its ending has been reported — the caller asks ({@link Turns.next}) at that
 * moment and is told ({@link Turns.went}).
 *
 * A SET rather than a slot, and each reader below is the same question asked of
 * it:
 *
 *   - **is the conversation busy** — the composer's `thinking`, and the guard
 *     that refuses to switch conversations out from under a running turn;
 *   - **which one is the agent ON** — the oldest ticket at the agent, since
 *     prompts are taken in order. It is what an interruption is aimed at, what
 *     a steer lands in, and what tells a waiting row from one being worked on
 *     ({@link Turn.key});
 *   - **which one goes next** — the oldest ticket, when it is waiting here;
 *   - **am I the last one out** — which is what decides whether a turn that
 *     ended may say where the conversation stands. A turn that ends while
 *     another is still going has nothing true left to say about it, and saying
 *     it anyway marks a thinking panel idle;
 *   - **stop all of them** — a person pressing cancel means the things the
 *     agent has, not the newest of them, and not the ones that never went;
 *   - **take all of them** — a shutdown, which owns every fiber it started.
 *
 * A SLOT answered the first two by comparing identities and the last two by
 * holding the newest, which is right for one turn and quietly wrong for two: a
 * cancel aimed at the newest left the other running, a shutdown left its fiber
 * behind, and a conversation could be swapped out from under a turn nothing was
 * pointing at.
 *
 * ITS OWN MODULE, and that is what makes any of the above assertable. Every rule
 * here is otherwise reachable only by starting a subprocess, holding a turn open
 * and typing into it — so the rules live where a test can call them.
 *
 * It knows nothing about what a turn IS: `payload` is the caller's, handed in at
 * {@link Turns.open} and handed back (kolu needs none; olai keeps the fiber here
 * so a cancel has something to interrupt), and what ending one costs is the
 * caller's too.
 */

/**
 * WHO OPENED a turn: the person in front of the chat, or the end that runs it —
 * a Conductor's wake, a product's own reason ({@link Harness.hostTurn}).
 *
 * It is the whole of the ordering rule above: two turns are only ever at the
 * agent together when they are the same one of these.
 */
export type Opener = "host" | "person";

/**
 * One turn in flight, as a TICKET rather than as a handle.
 *
 * It exists because the handle does not, yet: the ticket is written down before
 * the work is started, so there is no window in which a turn is running and
 * nothing says so. What the caller keeps in `payload` is filled in a moment
 * later (olai's fiber, for the callers that have to interrupt it); a caller with
 * nothing to keep leaves it `undefined`.
 */
export interface Turn<Payload = undefined> {
  /** The CALLER's own handle on this turn — olai's fiber, a cancel's target.
   *  `null` until the caller has one, and `undefined` for a caller that never
   *  keeps any. */
  payload: Payload | null;
  /**
   * WHOSE message started it — the transcript key of the `user` row this turn is
   * the delivery of.
   *
   * It is here because the SET is what knows the order. A message sent while a
   * turn is running is waiting behind it at the agent, and the row says so
   * (`queued`) — so something has to answer "which row is the agent on now", and
   * the only honest answer is "the oldest turn still running", which is a fact
   * about this collection and nothing else.
   */
  readonly key: string;
  /** {@link Opener} — read when this ticket was opened, and never again. */
  readonly opener: Opener;
  /**
   * WAITING HERE: opened, said to the reader, and not yet on the wire.
   *
   * It is TRUE from the moment the ticket is opened until the caller sends it
   * ({@link Turns.went}), and the ticket carries it because the two questions
   * that are asked of a turn in flight are different ones for a waiting turn:
   * the agent is not on it, a cancel is not about it, and the ending the caller
   * owes it is the conversation's rather than a turn's.
   */
  waiting: boolean;
  /**
   * Somebody asked THIS turn to stop.
   *
   * It outlives the turn on purpose, because the thing that needs it is a steer
   * still on the wire: a message aimed at a turn a person then cancelled comes
   * back "nothing to steer", which is indistinguishable from the turn having
   * simply ended — unless the ticket it was aimed at remembers being stopped.
   * Without that, the two are the same answer and the message starts a fresh
   * turn the person just pressed a button to end.
   */
  stopped: boolean;
}

export class Turns<Payload = undefined> {
  #live = new Set<Turn<Payload>>();

  /** Whether anything is running — a turn at the agent, or one waiting here.
   *  Both are work the conversation is in the middle of. */
  get busy(): boolean {
    return this.#live.size > 0;
  }

  /** How many, for a caller that wants to say it. Every ticket, waiting or
   *  not. */
  get size(): number {
    return this.#live.size;
  }

  /**
   * The OLDEST turn still here, or `null` — waiting or at the agent alike.
   *
   * A `Set` iterates in insertion order, and insertion order is the order these
   * prompts were opened: the agent runs them in the order it received them, and
   * a turn that waits here goes before anything opened after it. So the oldest
   * ticket is the one that goes next, whichever half it is in.
   *
   * It is deliberately a read of the set rather than a flag ordering the turns
   * — a second copy of the order would be one whoever remembered to keep in
   * step.
   */
  get head(): Turn<Payload> | null {
    return this.#live.values().next().value ?? null;
  }

  /**
   * The OLDEST turn AT THE AGENT, or `null` — the one it is working on now,
   * with everything else behind it.
   *
   * This is the turn an interruption is aimed at, the one a cancel is about,
   * and the one whose row a reader marks as being worked on. {@link head} is
   * the same ticket whenever anything is at the agent at all; it differs only
   * in the moment between the last turn's ending and the next one's going,
   * when every ticket left is waiting here.
   */
  get top(): Turn<Payload> | null {
    for (const ticket of this.#live) if (!ticket.waiting) return ticket;
    return null;
  }

  /** THE TURN TO HAND OVER: the oldest ticket, when it is waiting here — and
   *  `null` when the agent already has it, or when there is nothing to send. */
  get next(): Turn<Payload> | null {
    const oldest = this.head;
    return oldest !== null && oldest.waiting ? oldest : null;
  }

  /** Every ticket WAITING HERE, oldest first — what a conversation that has
   *  ended owes a message that never went, and nothing else. */
  waitingTurns(): ReadonlyArray<Turn<Payload>> {
    return [...this.#live].filter((ticket) => ticket.waiting);
  }

  /** HOW MANY THE AGENT HAS — the count a question about "another turn in
   *  flight" is really asking for, since a turn waiting here is not one the
   *  agent can be in the middle of. */
  get atAgent(): number {
    let at = 0;
    for (const ticket of this.#live) if (!ticket.waiting) at += 1;
    return at;
  }

  /**
   * WOULD A TURN THIS OPENER OPENS WAIT HERE? — asked before there is a ticket,
   * by a caller deciding whether a gesture can still reach the agent at all.
   *
   * The rule, once, for {@link open} and for that caller: something is already
   * waiting (so this one is behind it), or the turns at the agent were opened
   * by the other side.
   */
  waits(opener: Opener): boolean {
    for (const ticket of this.#live) {
      if (ticket.waiting) return true;
      if (ticket.opener !== opener) return true;
    }
    return false;
  }

  /** A turn is starting, for the message on `key`, opened by `opener`. The
   *  ticket is the caller's to fill a payload into — and it says, in
   *  {@link Turn.waiting}, whether this one is waiting here or going out now. */
  open(key: string, opener: Opener): Turn<Payload> {
    const ticket: Turn<Payload> = {
      payload: null,
      key,
      opener,
      waiting: this.waits(opener),
      stopped: false,
    };
    this.#live.add(ticket);
    return ticket;
  }

  /** ... AND IT IS ON THE WIRE: it waited here, and the turns ahead of it have
   *  ended. Its row's `queued` mark and what the conversation counts as busy
   *  are the caller's to decide at that moment; this is only the ticket. */
  went(ticket: Turn<Payload>): void {
    ticket.waiting = false;
  }

  /** ... and it has ended. Answers whether it was the LAST one — which is what
   *  decides whether it may say where the conversation stands. Answers `false`
   *  for a ticket that had already left, so the belt-and-braces call every
   *  caller makes on its way out cannot report a second ending. */
  leave(ticket: Turn<Payload>): boolean {
    if (!this.#live.delete(ticket)) return false;
    return this.#live.size === 0;
  }

  /** Whether this ticket is still running — asked by a cancel that has waited
   *  its grace and wants to know whether anything came of it. */
  has(ticket: Turn<Payload>): boolean {
    return this.#live.has(ticket);
  }

  /**
   * Every turn AT THE AGENT, MARKED stopped — and answered, so a caller can ask
   * later what became of the ones it was about.
   *
   * ALL OF THEM rather than the newest: `session/cancel` is the conversation's
   * rather than one turn's, and what a person pressed is about everything they
   * have in flight.
   *
   * AND ONLY THE ONES AT THE AGENT, because a waiting turn is not one a cancel
   * can reach: it never went, so there is nothing at the agent to end, and
   * marking it stopped would be this end ending a message the person pressed a
   * button about — it goes when the cancelled turns' endings have been
   * reported.
   */
  stopping(): ReadonlyArray<Turn<Payload>> {
    const asked = [...this.#live].filter((ticket) => !ticket.waiting);
    for (const ticket of asked) ticket.stopped = true;
    return asked;
  }

  /** The conversation is over: every ticket taken, and the set left empty. The
   *  caller interrupts what it is handed — one left running past a shutdown is
   *  one nothing will ever report on. */
  drain(): ReadonlyArray<Turn<Payload>> {
    const taken = [...this.#live];
    this.#live.clear();
    return taken;
  }
}

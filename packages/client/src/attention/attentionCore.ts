/** The attention ENGINE — the stateful FIRE half of `useAttention`, off the
 *  wire so it is unit-testable. The DETECT half is a derivation: the caller
 *  folds each host's frame in a `createMemo` (previous frame and previous
 *  unseen set as its accumulator) and hands the result over as an
 *  {@link AttentionObservation}. This engine owns what a derivation must not
 *  do — ring, clear a dock mark, and carry the memory across pages — plus the
 *  fire-once latch those decisions need.
 *
 *  Its memory outlives the page: after each frame it hands that memory back to
 *  be saved (`hooks.remember`), and a page loaded later starts from what was
 *  saved (the observation's `saved`) instead of from nothing — so a reload or a
 *  kolu restart neither forgets what you had not seen nor re-announces what you
 *  had.
 *
 *  This is the path `__koluSimulateAlert` (and therefore e2e) BYPASSES —
 *  simulate calls `hooks.deliver` directly — so its only real coverage is the
 *  unit tests that drive `observe` with frames and assert the `deliver` calls. */

import type {
  AttentionFrame,
  AttentionTransition,
  TerminalId,
} from "kolu-common/surface";

/** What the engine remembers about one host — everything `observe` needs to
 *  carry on from where a previous page left off. */
export interface AttentionMemory {
  /** The last frame the engine saw. */
  readonly frame: AttentionFrame;
  /** Terminals whose current episode the user has already been made aware of
   *  — the fire-once latch. */
  readonly latched: readonly TerminalId[];
  /** Finished terminals on this host the user has not looked at since — the
   *  host tab's quiet dot. */
  readonly unseenFinished: readonly TerminalId[];
}

/** ONE HOST'S VIEW FACTS, as of the frame being folded — everything the fold
 *  needs to know about where the person is looking, what the Conductor drives
 *  and whether alerts are on, plus the delivery that carries those same facts.
 *
 *  It is READ BY THE CALLER'S COMPUTE PHASE and handed in, because the fold
 *  itself runs in an effect's imperative phase, where reading reactive state
 *  is a strict-read defect: every accessor here is a plain closure over
 *  values already read (a DOM question like "does the window have focus" is
 *  not reactive and is still asked at the instant it matters). */
export interface AttentionView {
  /** The master gate — the `attentionAlerts` preference. */
  readonly alertsEnabled: boolean;
  /** Is this host the one on screen right now. */
  readonly isActiveHost: boolean;
  /** Is the user looking right AT this terminal (active host + active tile +
   *  focus) — a live gate they've already "seen". */
  isWatched(id: TerminalId): boolean;
  /** Is the Conductor driving this terminal? It answers its own agents (the
   *  Conductor is woken about them), so the terminal is never delivered and
   *  never in its host tab's unread count. Its needs-you count is not this
   *  engine's: a driven terminal blocked on a prompt still counts there. A
   *  terminal the human has taken over is theirs again and reaches them as
   *  any other. */
  isDriven(id: TerminalId): boolean;
  /** Reach the user for one terminal — the channel the engine decides to
   *  fire. `loud` is the sound and the OS popup, held back only on a resumed
   *  first frame; the dock unread is drawn either way. */
  deliver(id: TerminalId, asking: boolean, loud: boolean): void;
}

/** ONE HOST'S FOLDED FRAME — what the caller's COMPUTE phase decided about the
 *  frame it is handing over. The fold itself is a derivation (a `createMemo`
 *  that carries the previous frame and the previous unseen set as its own
 *  accumulator), because the host tab's quiet dot is READ beside the frame it
 *  is folded from: published by a write from this engine's effect, the chip
 *  binding answers one finish twice — once for the frame, once for the mark.
 *  So the engine is handed the decision and does only what cannot be derived:
 *  ring, clear a dock mark, save. */
export interface AttentionObservation {
  /** The frame being folded, already copied — the value `remember` saves. */
  readonly frame: AttentionFrame;
  /** The view facts it is folded against ({@link AttentionView}). */
  readonly view: AttentionView;
  /** What changed since the previous frame — the shared vocabulary's pure
   *  diff, computed once by the caller's fold and never re-diffed here. */
  readonly transition: AttentionTransition;
  /** The host tab's quiet dot, as the caller's fold derived it
   *  (`./unseenFinished`'s `nextUnseenFinished`). The engine keeps it only to
   *  save it. */
  readonly unseen: ReadonlySet<TerminalId>;
  /** What an earlier page saved for this host, read once as the host joined —
   *  `null` when this browser has saved nothing for it. Used on the host's
   *  FIRST frame and ignored after. */
  readonly saved: AttentionMemory | null;
}

/** What the engine does to the world that does NOT depend on where the person
 *  is looking — the writes, and the memory it carries across pages. */
export interface AttentionHooks {
  /** Drop one terminal's dock unread mark — its episode is over (`ended`, whose
   *  definition in `attentionTransitions` names every way that happens).
   *  Host-addressed, like every other hook: a mark set on host A must clear while
   *  the user is looking at host B. */
  clearUnread(encHost: string, id: TerminalId): void;
  /** Save the engine's memory of this host — after every frame it changes. */
  remember(encHost: string, memory: AttentionMemory): void;
}

export interface AttentionCore {
  /** Apply one host's folded frame ({@link AttentionObservation}).
   *  The FIRST frame per host either resumes from what an earlier page saved —
   *  diffed against that frame by the caller's fold, with anything new marked
   *  but not rung — or, with nothing saved, is the baseline (records only,
   *  never fires — attention is a transition, not a discovery). Every later
   *  frame may fire. */
  observe(encHost: string, observation: AttentionObservation): void;
  /** The host left the pool — drop all its state. */
  forgetHost(encHost: string): void;
}

export function createAttentionCore(hooks: AttentionHooks): AttentionCore {
  // The hosts whose first frame has already been applied — "has this engine
  // seen this host yet", the one question the caller's fold cannot answer for
  // it (the fold is rebuilt with the host's owner; this engine outlives one).
  const started = new Set<string>();
  // The last frame applied per host, kept as the value `remember` saves. The
  // DIFF against it belongs to the caller's fold, which carries its own copy;
  // saving is this module's concern.
  const frameByHost = new Map<string, AttentionFrame>();
  // The last dot the caller's fold derived, kept for the SAME reason and no
  // other: it is save material. Nothing reads it to decide anything.
  const unseenByHost = new Map<string, ReadonlySet<TerminalId>>();
  // Per-host fire-once latch — same `Map<encHost, …>` shape as its two siblings, so
  // a host's latch is data the structure holds directly (a `forgetHost` delete),
  // never something replayed from `prevByHost`.
  const latched = new Map<string, Set<TerminalId>>();
  /** This host's latch set, created on first touch — one place for the get-or-create. */
  const latchOf = (encHost: string): Set<TerminalId> => {
    let set = latched.get(encHost);
    if (!set) {
      set = new Set();
      latched.set(encHost, set);
    }
    return set;
  };

  // What was last handed back per host, serialized: most frames the engine is
  // fed move only the working or linger lists, which it does not remember, and
  // each hand-back is a `localStorage` write.
  const lastSaved = new Map<string, string>();
  /** Hand this host's memory back to be saved, when it changed. */
  const save = (encHost: string): void => {
    const frame = frameByHost.get(encHost);
    if (frame === undefined) return;
    const memory: AttentionMemory = {
      frame,
      latched: [...latchOf(encHost)],
      unseenFinished: [...(unseenByHost.get(encHost) ?? [])],
    };
    const serialized = JSON.stringify(memory);
    if (lastSaved.get(encHost) === serialized) return;
    lastSaved.set(encHost, serialized);
    hooks.remember(encHost, memory);
  };

  const observe = (
    encHost: string,
    { frame, view, transition, unseen, saved }: AttentionObservation,
  ): void => {
    // The host's FIRST frame on this page? If an earlier page saved this host,
    // the engine carries on from there instead of starting blank. A RESUMED
    // first frame: what changed since the saved one happened while no page was
    // watching. It is marked for you to find, but nothing rings — five agents
    // that finished while you were away are five marks, not five chimes the
    // moment you open kolu. With nothing saved, it is the BASELINE.
    const first = !started.has(encHost);
    if (first) {
      started.add(encHost);
      if (saved !== null) latched.set(encHost, new Set(saved.latched));
    }
    const baseline = first && saved === null;
    const resumed = first && saved !== null;
    const { candidates, ended } = transition;
    frameByHost.set(encHost, frame);
    unseenByHost.set(encHost, unseen);

    // Episode end, two consequences, one edge: the terminal's latch drops (so its
    // NEXT finish/ask is a fresh episode that fires again) and so does the dock
    // unread mark that episode raised. `ended` (see `attentionTransitions`) is the
    // only test for both — an escalation finished→asking is NOT an end, so the
    // mark survives it.
    for (const id of ended) {
      latched.get(encHost)?.delete(id);
      hooks.clearUnread(encHost, id);
    }

    // BASELINE pre-latch: on the first frame per host, PRE-LATCH ids already
    // ASKING, so a settle-flap around a PRE-EXISTING gate (asking→waiting→asking
    // — e.g. an app reload that catches a terminal mid-ask) does not phantom-chime
    // on the re-escalation. This is per-terminal, restoring the retired machine's
    // guarantee. A baseline FINISHED id is deliberately NOT pre-latched, so a later
    // genuine finished→asking gate over it still fires (#1177); and the latch clears
    // when the terminal leaves both sets (`ended`), so a real NEW episode chimes.
    if (baseline && frame.asking.length > 0) {
      for (const id of frame.asking) latchOf(encHost).add(id);
    }

    // `candidates` is empty on the baseline (a finish already present when a host
    // binds is a discovery, not a transition — enforced in `attentionTransitions`),
    // so this loop records-only on the first frame with no guard here.
    for (const { id, asking } of candidates) {
      if (latched.get(encHost)?.has(id) ?? false) continue;
      // A terminal the Conductor drives raises nothing, and is not latched
      // either: should the person take it over mid-episode, a question it
      // then asks is the first they hear of it, and rings.
      if (view.isDriven(id)) continue;
      const seen = view.isWatched(id);
      const alerted = view.alertsEnabled && !seen;
      if (alerted) view.deliver(id, asking, !resumed);
      // Latch once the user has been MADE AWARE — an actual alert, OR looking
      // right at a live gate (eyes work with sound off). A `finished` seen
      // while watched is NOT latched, so a later real gate still fires (#1177).
      if (alerted || (asking && seen)) latchOf(encHost).add(id);
    }
    save(encHost);
  };

  const forgetHost = (encHost: string): void => {
    started.delete(encHost);
    frameByHost.delete(encHost);
    lastSaved.delete(encHost);
    unseenByHost.delete(encHost);
    latched.delete(encHost);
  };

  return { observe, forgetHost };
}

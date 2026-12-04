/** The CONDUCTOR mirror — ONE subscription to kolu-server's `conductor`
 *  cell, and the one place every surface reads it from.
 *
 *  There is one conversation now, hosted by kolu-server, and it covers every
 *  host — so this is a reading of the KOLU surface, never of a host's padi.
 *  The per-host mirror this replaced existed because the conversation used to
 *  live in each host's padi and the badge had to count questions on hosts
 *  nobody was looking at; with one conversation that fold is the cell's own
 *  `openAsks`, and a second subscription to the same member would only be a
 *  second frame to disagree with.
 *
 *  The cell is SMALL — phase, model, options, rosters, the open-ask ids — and
 *  carries none of the conversation: the transcript is its own stream, opened
 *  only by the panel that draws it. So the standing cost of keeping it open
 *  for the badge alone is a handful of values. */

import {
  DEFAULT_CONDUCTOR_STATE,
  type ConductorAway,
  type ConductorState,
} from "kolu-common/conductor";
import { type Accessor, createMemo } from "solid-js";
import { createSharedRoot } from "../createSharedRoot";
import { sameFields } from "../sameItems";
import { app } from "../wire";
import { useMemoryNeed } from "./memory/useMemory";
import { useNeedsYou, useUnreadDecisions } from "./useWorks";
import { waitingCount } from "./workReadings";

/** The cell exactly as it arrived — `undefined` until kolu-server's first
 *  frame lands. This is the ONE subscription; every reading below derives
 *  from it, so the defaulted view and the "has the server answered yet" view
 *  can never be two frames that disagree. */
const useConductorCell = createSharedRoot(() => {
  // Bare `.use()`: the cell DECLARES its own `onError` policy (`hostToast`,
  // labelled `conductor`) on the spec, so the use-site carries none and
  // the one shared interpreter surfaces a failure.
  const { value } = app.cells.conductor.use();
  return value;
});

/** The live conversation state, mirrored once for the whole app.
 *
 *  `DEFAULT_CONDUCTOR_STATE` before the first frame lands — `phase:
 *  "offline"`, which is exactly what this end knows about a conversation it
 *  has not heard from yet. */
export const useConductorFacts = createSharedRoot<Accessor<ConductorState>>(
  () => {
    const cell = useConductorCell();
    return () => cell() ?? DEFAULT_CONDUCTOR_STATE;
  },
);

/** IS THE HUMAN AWAY, and since and until when — the ONE derivation every
 *  surface that marks the conversation from outside it reads: the chrome
 *  bar's tab, the phone's sheet entry and the bell. (The header's switch
 *  reads the same field off the state its pane hands in, as it does the
 *  model.) A mode that changes who answers a question must say the same thing
 *  wherever it is drawn.
 *
 *  A memo over the cell's own field, so a tab wakes when the switch flips and
 *  not when a row lands — gated on what the record SAYS: the cell is decoded
 *  afresh for every frame, so its `away` is a new object each time even when
 *  neither field moved. */
export const useConductorAway = createSharedRoot<
  Accessor<ConductorAway | null>
>(() => {
  const facts = useConductorFacts();
  return createMemo(() => facts().away, {
    name: "conductorAway",
    equals: sameFields,
  });
});

/** The open questions' ids, as the cell gives them — the conversation's own
 *  (`ownAsks`) apart from those about a piece of work (`workAsks`) — or
 *  `undefined` while the server has not reported yet. The one reader that
 *  must tell those apart is the bell: the default's empty lists are not a
 *  reading, and taking them for one would make the real first frame look like
 *  questions that just arrived.
 *
 *  COPIES, never the cell's own arrays. The cell's value lives in a Solid
 *  STORE (`createSubscription`), so `cell.openAsks` is a store proxy, and the
 *  bell walks both lists in an effect's IMPERATIVE phase
 *  (`useAttention.ts`'s effect hands this reading to
 *  `createConductorBell.observe`), where a proxy read is untracked by
 *  construction — `STRICT_READ_UNTRACKED`, a reading that cannot re-ask. The
 *  spread here IS the tracking read, taken in the caller's compute: it
 *  subscribes to the length and to every id, so a frame that changes what is
 *  being asked re-runs that effect however the merge delivered it, and what
 *  leaves this function is plain data the effect phase may walk. */
export function conductorAsks():
  | {
      readonly ownAsks: readonly string[];
      readonly workAsks: readonly string[];
    }
  | undefined {
  const cell = useConductorCell()();
  return cell === undefined
    ? undefined
    : { ownAsks: [...cell.openAsks], workAsks: [...cell.workAsks] };
}

/** THE ONE COUNT OF WHAT IS WAITING ON YOU, derived once for every place that
 *  wears it — the desktop tab, the phone's Conductor entry, the phone's pull
 *  handle and the OS badge.
 *
 *  ONE NUMBER, and it is HOW MANY THINGS ARE WAITING ON YOU: every item of the
 *  one needs-you reading (`useNeedsYou` — a work waiting on you counts once
 *  however many questions it holds, the card is the one place to answer
 *  them), plus every open ask that is about NO work, which is the
 *  conversation's own question and has no card to carry it. That is the
 *  number a person acts on; the count of work in flight is a readout and
 *  lives on the status line, where there is room to say what it counts.
 *
 *  VIOLET, always — a badge that only ever says "it is your turn" has one
 *  colour. ABSENT at zero, never a `0`: a badge that renders its own silence
 *  is one every reader has to parse before ignoring it.
 *
 *  A memo over a number, so the tab wakes when that number moves and not
 *  when a row lands, a model changes or a terminal on some host ticks — a tab
 *  in the chrome bar must not re-render the strip because an unrelated
 *  terminal breathed. */
export const useConductorBadge = createSharedRoot(() => {
  const facts = useConductorFacts();
  const needs = useNeedsYou();
  const memory = useMemoryNeed();
  const unread = useUnreadDecisions();
  return {
    /** How many things are waiting on the human. */
    waiting: createMemo(
      () => waitingCount(needs(), facts().openAsks, memory()),
      { name: "conductorBadge.waiting" },
    ),
    /** How many decisions made for the human they have not read yet — a
     *  QUIET count, never the violet one: nothing is waiting on them, it is
     *  something to read back. */
    toRead: createMemo(() => unread().length, {
      name: "conductorBadge.toRead",
    }),
  };
});

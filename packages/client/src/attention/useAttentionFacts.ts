/** The ONE per-host attention mirror, and the per-terminal reader over it.
 *
 *  Two things arrive from padi and together answer "what is happening in this
 *  terminal": the `urgency` cell's class lists (padi's `attentionClass`
 *  partition, computed once, on the host) and the `activity` stream's live set.
 *  This module opens BOTH — one root per host, over the FULL member set,
 *  because a background host is exactly the one whose terminals you can't
 *  otherwise see — and writes each frame into that host's record in the shared
 *  marks store. Every surface then reads ONE value per terminal through
 *  `attentionOf`, and the attention engine (`useAttention`) consumes the same
 *  store rather than subscribing again.
 *
 *  ONE root, deliberately. The urgency mirror and the activity mirror used to
 *  be two `mapArray` fan-outs in two modules over the same `hostKeys()`
 *  membership, both building a `padiMap.entry`, both writing the same record,
 *  and both calling `setHostMarked(encHost, false)` on cleanup — a
 *  coherence rule ("either may do the delete") held by two matching comments
 *  instead of by the structure, with the record's completeness depending on two
 *  disposal orders being equivalent. One host, one root, one deleter.
 *
 *  It replaces two near-identical mirrors: the old `useTerminalActivity` (its
 *  own flat live map) and `useFinishedQuiet` (a SECOND per-host subscription to
 *  the very `urgency` cell this root already holds). One subscription per host
 *  per member, one store, one reader.
 *
 *  On the live set itself: it is NOT `lastActivityAt`, which bumps only on agent
 *  semantic-key transitions and is an hours-scale staleness clock — a plain
 *  `npm run build`, a `tail -f`, or any non-agent shell churning output would
 *  never light it up. Activity is owned by KAVAL (the one process that sees
 *  every PTY byte AND every resize), which emits a host-global, resize-EXCLUDED
 *  meaningful-output edge; padi folds that into a live SET over its short idle
 *  window (`TERMINAL_IDLE_AFTER_MS`) and this module mirrors it. No client-side
 *  byte tap, and no resize-suppress hack: kaval already excluded the
 *  reveal/resize repaint at the source, so switching to an idle terminal no
 *  longer flashes its dot — and the dot works for BACKGROUND (non-attached)
 *  terminals too, since the fact comes off the wire rather than the tile's own
 *  attach sink. */

import { createAttentionIndex } from "./createAttentionIndex";

import { decodeHostKey, encodeHostKey } from "kolu-common/hostKey";
import type { AttentionClass, TerminalId } from "kolu-common/surface";
import {
  type Accessor,
  createEffect,
  createMemo,
  mapArray,
  onCleanup,
  onSettled,
} from "solid-js";
import { copyKeys, foldEach } from "@kolu/surface/solid";
import type { PadiProgramNotification } from "@kolu/padi-client/surface";
import { createSharedRoot } from "../createSharedRoot";
import { hostKeys, interpretClientError, padiMap } from "../wire";
import {
  emptyByClass,
  type FrameClass,
  type ProgramState,
  programStatesOf,
  type TerminalAttention,
  urgencyListOf,
} from "@kolu/padi-client/attention";
import {
  dropHostLease,
  leaseHost,
  terminalAttention,
  terminalClass,
  setHostMarked,
} from "./attentionMarks";
import { forgetAttentionRecord } from "./savedAttention";

/** The empty source a copy reads when there is nothing to copy — one frozen
 *  array, so an empty tick hands `mapArray` the same reference and it has
 *  nothing to diff. */
const NO_IDS: readonly TerminalId[] = Object.freeze([]);
/** The same, for a host whose program notifications have not arrived. */
const NO_NOTES: readonly PadiProgramNotification[] = Object.freeze([]);

export const useAttentionFacts = createSharedRoot(() => {
  // One eager root per host, holding BOTH of that host's attention members.
  // Keyed on the ENCODED host string (a stable primitive) so `mapArray` retains
  // one owner per host, disposed on membership exit.
  const roots = mapArray(
    () => hostKeys().map(encodeHostKey),
    (encHost) => {
      const host = decodeHostKey(encHost);
      const entry = padiMap.entry(host);
      // Bare `.use()` — the `urgency` cell declares its own `onError` policy
      // (`hostToast`, host-prefixed) on the spec, so per SR11 the use-site
      // carries NO policy; the declared interpreter surfaces a per-host cell
      // failure.
      const { value: urgency, sub } = entry.cells.urgency.use();
      // Unlike a cell/collection, a `StreamSpec` has no `client` field to declare
      // a policy on (see `define.ts`) — so, unlike the SR11 bare `.use()` cells get
      // for free, a stream's use-site MUST supply `onError` itself or a terminal
      // subscription failure silently freezes this host's live set with no
      // surface (the package's own canonical example, `consume-solid.ts`, does
      // the same). Routed through the shared `interpretClientError`
      // (`hostToast`) for the same per-host-toast shape the declared-policy
      // members get. Each frame is the full current live set for THIS host.
      const activity = entry.streams.activity.use(() => ({}), {
        onError: (err) =>
          interpretClientError({ kind: "hostToast", label: "activity" }, err, {
            key: host,
          }),
      });
      // Live only when the link is up AND the urgency sub is neither errored nor
      // ended — urgency is no `liveWhen` gate, so a stale value must read STALE
      // (dim, uncounted), never lie live.
      if (!sub.complete)
        throw new Error("Urgency subscription must expose completion");
      const complete = sub.complete;
      const live = createMemo(
        () => entry.state().kind === "connected" && !sub.error() && !complete(),
      );

      // Has padi finished looking? Only a SETTLED frame moves the reading
      // below. An unsettled one is padi saying it has not looked yet (a
      // redeploy's fresh padi, a kaval recycle), so its empty lists are no
      // news: the reading stays at what padi last said it saw, and the marks
      // and counts it drives do not blink to idle and back.
      const settled = createMemo(() => urgency()?.settled === true);

      // ONE CLASS LIST, COPIED OFF THE WIRE. The wire→class rename is
      // `urgencyListOf`, in `@kolu/padi-client/attention` beside the cell it
      // reads, so this mirror and any other consumer of the same surface
      // translate the wire identically.
      //
      // Copied through `copyKeys`, never a spread: `.use()` hands back a
      // `reconcile` proxy that mutates in place across ticks, so the copy is
      // what makes a held reading hold still, and the copy's shape is what
      // keeps this scope narrow — four class lists plus the live set, read
      // per id, is the dependency width that helper's own header owns.
      const copyOf = (klass: FrameClass): Accessor<readonly TerminalId[]> =>
        copyKeys(`attentionFacts.${klass}`, () => {
          const value = urgency();
          return value?.settled === true ? urgencyListOf(value, klass) : NO_IDS;
        });
      // Spelled out per class rather than folded over `FRAME_CLASSES`: the
      // record type makes a sixth class a compile error here instead of a
      // silently missing list.
      const copies: Record<FrameClass, Accessor<readonly TerminalId[]>> = {
        asking: copyOf("asking"),
        working: copyOf("working"),
        linger: copyOf("linger"),
        finished: copyOf("finished"),
      };
      const byClass = createMemo(
        (
          previous: Record<FrameClass, readonly TerminalId[]> = emptyByClass(),
        ) =>
          settled()
            ? {
                asking: copies.asking(),
                working: copies.working(),
                linger: copies.linger(),
                finished: copies.finished(),
              }
            : previous,
        { name: "attentionFacts.byClass" },
      );
      // WHICH LISTED TERMINALS ARE A PROGRAM'S, and what each reported —
      // held with the lists (an unsettled frame keeps the last one), and
      // copied into a map, never the store proxy itself.
      const programStates = createMemo(
        (
          previous: ReadonlyMap<TerminalId, ProgramState> = new Map(),
        ): ReadonlyMap<TerminalId, ProgramState> => {
          const value = urgency();
          if (value?.settled !== true) return previous;
          return programStatesOf(value);
        },
        { name: "attentionFacts.programStates" },
      );
      // The live set is a store array too, so it is copied the same way.
      const liveCopy = copyKeys(
        "attentionFacts.liveCopy",
        () => activity() ?? NO_IDS,
      );
      const liveIds = createMemo(
        (previous: readonly TerminalId[] = []): readonly TerminalId[] =>
          activity.pending() ? previous : liveCopy(),
        { name: "attentionFacts.liveIds" },
      );
      // Has padi said what it SAW? Once it has, the held reading above is
      // its word, so this stays true across a later unsettled frame.
      const reported = createMemo(
        (previous: boolean = false) =>
          activity.pending() ? previous : previous || settled(),
        { name: "attentionFacts.reported" },
      );
      // THE HOST'S PROGRAM NOTIFICATIONS — the latest bell or message of each
      // terminal running no agent, which `useAttention` folds into rings.
      // Bare `.use()`: the cell declares its own `hostToast` policy. Copied
      // one row memo per entry (`foldEach`): the list grows with the host's
      // terminals, and `.use()` hands back a `reconcile` proxy that mutates
      // in place, so the copy is what holds a reading still.
      const { value: programNotes } = entry.cells.programNotifications.use();
      const programRows = foldEach(
        "attentionFacts.programNotifications",
        () => programNotes() ?? NO_NOTES,
        (e): PadiProgramNotification => ({
          id: e.id,
          at: e.at,
          notification:
            e.notification.type === "bell"
              ? { type: "bell" }
              : {
                  type: "message",
                  title: e.notification.title,
                  body: e.notification.body,
                },
        }),
        (a, b) => a.id === b.id && a.at === b.at,
      );
      leaseHost(encHost, {
        facts: () => ({
          get reported() {
            return reported();
          },
          get byClass() {
            return byClass();
          },
          get liveIds() {
            return liveIds();
          },
          get live() {
            return live();
          },
        }),
        index: createAttentionIndex(byClass, liveIds),
        // `null` until the cell's first frame: silence is not an empty list.
        programNotifications: () =>
          programNotes() === undefined ? null : programRows(),
        programStates,
      });
      // Publish membership, independent of the live facts above. A store write
      // cannot happen in this mapper's own computation, so it lands in the
      // settled (imperative) phase of this host's owner — and its undo is the
      // cleanup that callback returns. The removal cannot sit in `onCleanup`
      // below: a write from there is refused in a development build
      // (`REACTIVE_WRITE_IN_OWNED_SCOPE`), and a store has no `ownedWrite`
      // to declare. A returned cleanup may write, and it is bound to the very
      // settle that marked the host, so a host disposed before it settled was
      // never marked and has nothing to unmark. It runs as this owner's child
      // is disposed, just before the `onCleanup` below; nothing reads the
      // store between the two, since a read re-runs only on a later flush.
      onSettled(() => {
        setHostMarked(encHost, true);
        return () => setHostMarked(encHost, false);
      });

      // Host left the pool — drop its whole record, the index whose memos
      // are disposed with this owner, and what this browser saved about its
      // attention (a page reload does not run this). With the unmark above,
      // the ONE deleter.
      onCleanup(() => {
        dropHostLease(
          encHost,
          "facts",
          "index",
          "programNotifications",
          "programStates",
        );
        forgetAttentionRecord(encHost);
      });
      return null;
    },
  );
  // Instantiate the roots (mapArray is lazy until read): the compute phase is
  // that read, and there is nothing imperative to do with the result.
  createEffect(roots, () => {});

  return {
    /** A terminal's class WITHOUT its live flag — the dock's rank/paint read.
     *  Kept separate so the row order does not re-sort on every byte tick. */
    classOf: (encHost: string, id: TerminalId): AttentionClass =>
      terminalClass(encHost, id),
    /** The ONE way to obtain a terminal's attention facts — keyed by the host
     *  the terminal is on, which is the key the mirror itself is keyed by. It
     *  hands back the whole value and nothing beside it: every ingredient this
     *  once offered separately (`isLive`, `isFinished`) was a route back to the
     *  loose-booleans shape a call site could assemble wrongly. */
    attentionOf: (encHost: string, id: TerminalId): TerminalAttention =>
      terminalAttention(encHost, id),
  };
});

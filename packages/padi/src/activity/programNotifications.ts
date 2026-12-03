/**
 * The backing for padiSurface's `programNotifications` cell — the latest time a
 * program in each terminal asked for attention (a bell, or an OSC 9 / 99 / 777
 * message), as kaval's host-global `programNotification` stream reports it.
 *
 * Two decisions are made here, both AT ARRIVAL and never again:
 *
 *  - A terminal running an AGENT is skipped. Its agent's own state already
 *    rings (a finished turn, a question), so its program's bell would ring a
 *    second time for the same moment. The test is read once, when the
 *    notification lands, and the answer is kept by never storing the record.
 *    Deriving "has no agent" later, over kept records, would be wrong: an agent
 *    that exits afterwards would make an old record appear as new, and ring.
 *  - Each kept record is stamped `at` with padi's wall clock, strictly
 *    increasing per terminal, so a reader can tell a new notification from the
 *    same one replayed by a reconnect.
 *
 * A record goes when its PTY ends, as kaval's inventory says (`exited`, or
 * absent from a snapshot after a re-subscribe). It is never re-derived from the
 * terminals collection, so a terminal woken from sleep (a new PTY, the same id)
 * starts with nothing.
 *
 * Both kaval subscriptions are daemon-lifetime and re-subscribe across a kaval
 * recycle (`resubscribeStream`), like the finish fold's activity feed.
 */

import type {
  PadiProgramNotification,
  ProgramNotification,
} from "@kolu/padi-client/surface";
import type { TerminalId } from "@kolu/terminal-vocab/schema";
import type { Logger } from "pino";
import { padiSurfaceCtx } from "../padiSurfaceCtx.ts";
import { ptyHostClient } from "../ptyHost/index.ts";
import { getActiveTerminal } from "../terminal-registry.ts";
import {
  ACTIVITY_RESUBSCRIBE_DELAY_MS,
  resubscribeStream,
} from "../terminalEndpoint/local.ts";

/** The kept records and the two things that move them. */
export interface ProgramNotificationLedger {
  /** A notification arrived for `id`: kept (and published) only when `id` is
   *  a live terminal running no agent right now. */
  arrive(id: TerminalId, notification: ProgramNotification): void;
  /** `id`'s PTY ended. */
  forget(id: TerminalId): void;
  /** Keep only the records of these PTYs — a fresh inventory snapshot, which
   *  covers any `exited` missed while the subscription was down. */
  retainOnly(live: ReadonlySet<string>): void;
  /** The kept records, in arrival order of each terminal's first record. */
  records(): readonly PadiProgramNotification[];
}

export function createProgramNotificationLedger(opts: {
  /** Whether a notification for `id` may be kept: a live terminal with no
   *  agent. Asked once per arrival, never again for that record. */
  admits: (id: TerminalId) => boolean;
  /** The whole list, after every change. */
  publish: (records: readonly PadiProgramNotification[]) => void;
  now: () => number;
}): ProgramNotificationLedger {
  const latest = new Map<TerminalId, PadiProgramNotification>();
  const records = (): readonly PadiProgramNotification[] => [
    ...latest.values(),
  ];
  return {
    arrive(id, notification) {
      if (!opts.admits(id)) return;
      const prior = latest.get(id)?.at;
      // Strictly increasing per terminal: two notifications inside one clock
      // tick, or a clock stepped back, still read as two.
      const at =
        prior === undefined ? opts.now() : Math.max(opts.now(), prior + 1);
      latest.set(id, { id, at, notification });
      opts.publish(records());
    },
    forget(id) {
      if (latest.delete(id)) opts.publish(records());
    },
    retainOnly(live) {
      let changed = false;
      for (const id of latest.keys()) {
        if (!live.has(id)) changed = latest.delete(id) || changed;
      }
      if (changed) opts.publish(records());
    },
    records,
  };
}

/** A live terminal whose record carries no agent — the arrival gate. */
function liveWithoutAgent(id: TerminalId): boolean {
  const entry = getActiveTerminal(id);
  return entry !== undefined && entry.snapshot.agent === null;
}

/** Start the daemon-lifetime feed into the `programNotifications` cell: kaval's
 *  `programNotification` stream in, its `inventory` stream for when a PTY
 *  ends. Returns the stop. */
export function startProgramNotificationFeed(log: Logger): () => void {
  const ledger = createProgramNotificationLedger({
    admits: liveWithoutAgent,
    publish: (records) =>
      padiSurfaceCtx.cells.programNotifications.set(records),
    now: Date.now,
  });
  const abort = new AbortController();
  void resubscribeStream({
    signal: abort.signal,
    delayMs: ACTIVITY_RESUBSCRIBE_DELAY_MS,
    getStream: () => ptyHostClient.surface.programNotification.get({}),
    onEvent: (frame) =>
      ledger.arrive(frame.id as TerminalId, frame.notification),
    onDrop: (err) =>
      log.debug(
        { err },
        "kaval programNotification subscribe failed; will re-subscribe",
      ),
  });
  void resubscribeStream({
    signal: abort.signal,
    delayMs: ACTIVITY_RESUBSCRIBE_DELAY_MS,
    getStream: () => ptyHostClient.surface.inventory.get({}),
    onEvent: (event) => {
      if (event.kind === "exited") ledger.forget(event.id as TerminalId);
      else if (event.kind === "snapshot")
        ledger.retainOnly(new Set(event.entries.map((e) => e.id)));
    },
    onDrop: (err) =>
      log.debug(
        { err },
        "kaval inventory subscribe failed (program notifications); will re-subscribe",
      ),
  });
  return () => abort.abort();
}

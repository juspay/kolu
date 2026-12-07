/** The PROGRAM sensor — what a terminal's Program Status records (OSC 7501)
 *  say about a program that is not an agent, published as the record's
 *  `program` so it enters the one attention partition every surface reads.
 *
 *  Two pure pieces and the sensor that runs them:
 *
 *   - {@link programOfRecords}: the terminal's main record (`id` null) as a
 *     program, unless it carries a name a known agent reports under
 *     (`AGENT_STATUS_APPS`, read off the agents' own declarations). An agent
 *     that quits leaves its last report behind; this is what keeps that
 *     leftover from reading as a program. The other test — no agent detected
 *     — is the fold's (`foldSnapshot`), where the agent is.
 *   - {@link stepProgramGate}: the bound on how often a program may ring. A
 *     program can flip states as fast as it writes, and every entry into
 *     "needs you" or "finished" is a new episode that chimes, notifies and
 *     marks the row unread on every client. So an ENTRY — a change the shared
 *     transition rule says can ring: into asking from anything that is not
 *     asking, into finished from neither — spends a token from the gate's own
 *     bucket, on the rule a program's notifications use (`takeProgramToken`:
 *     three back to back, then one per ten seconds). Over the limit the entry
 *     WAITS: the record keeps the program as last admitted, and the newest
 *     report is published once a token is earned. Nothing is dropped, only
 *     held — at most ten seconds per entry. Changes that are no entry (new
 *     words, a new percentage, `blocked` to `error`, `blocked` or `error` to
 *     `done`, back to `working`, cleared) pass at once.
 *
 *  Gated HERE, in the producer, so one decision serves every reader of the
 *  record and of the urgency lists folded from it: the row, the strip, the
 *  counts, the chime, the Conductor and the MCP lists all see the same held
 *  value. Pure parts take `now`; only the sensor reads the clock.
 *
 *  The words (`msg`) are the program's, cleaned at the parser. Nothing here
 *  logs them. */

import {
  FULL_PROGRAM_NOTIFICATION_BUDGET,
  type ProgramNotificationBudget,
  type ProgramStatusRecord,
  takeProgramToken,
} from "@kolu/terminal-protocol";
import {
  type AttentionClass,
  programAttentionClass,
} from "@kolu/terminal-vocab/agentProjection";
import {
  type AttentionFrame,
  attentionTransitions,
} from "@kolu/terminal-vocab/attentionTransitions";
import {
  type TerminalEvent,
  type TerminalId,
  type TerminalProgram,
  TerminalProgramSchema,
} from "@kolu/terminal-vocab/schema";
import { Schema } from "effect";
import type { Logger } from "pino";
import type { SensorSignals } from "./sensors.ts";

/** The terminal's main record as a PROGRAM, or `null` — no main record, or
 *  one under a name in `agentApps`. A record with no `app` is a program's: a
 *  known agent always names itself. */
export function programOfRecords(
  records: readonly ProgramStatusRecord[],
  agentApps: ReadonlySet<string>,
): TerminalProgram | null {
  const root = records.find((r) => r.id === null);
  if (root === undefined) return null;
  if (root.app !== null && agentApps.has(root.app)) return null;
  return {
    state: root.state,
    kind: root.kind,
    name: root.app,
    msg: root.msg,
    progress: root.progress,
  };
}

/** One terminal's gate: the bucket, and the program as last admitted. */
export interface ProgramGate {
  readonly budget: ProgramNotificationBudget;
  readonly shown: TerminalProgram | null;
}

/** A new terminal's gate: a full bucket, nothing shown. */
export const OPEN_PROGRAM_GATE: ProgramGate = {
  budget: FULL_PROGRAM_NOTIFICATION_BUDGET,
  shown: null,
};

const classOf = (program: TerminalProgram | null): AttentionClass =>
  program === null ? "idle" : programAttentionClass(program.state);

/** One terminal's attention frame, for asking the shared rule about it. */
const ONE = "program";
const frameOf = (klass: AttentionClass): AttentionFrame => ({
  asking: klass === "asking" ? [ONE] : [],
  finished: klass === "finished" ? [ONE] : [],
});

/** WHETHER `from` → `to` CAN RING — read off the shared transition rule
 *  (`attentionTransitions`) on a one-terminal frame rather than restated: an
 *  entry into asking from anything that is not asking, or into finished from
 *  neither. A de-escalation (asking → finished) and a move inside asking
 *  (blocked → error) ring for nobody, so they spend nothing here. */
const rings = (from: AttentionClass, to: AttentionClass): boolean =>
  attentionTransitions(frameOf(from), frameOf(to)).candidates.length > 0;

/** Offer `candidate` at `now`. The gate after it — whose `shown` is what the
 *  record should carry — and, when the entry was held, the instant to offer
 *  the newest candidate again (`retryAt`). Only a change that can ring is an
 *  entry and spends a token; any other passes at once, over the limit too. */
export function stepProgramGate(
  gate: ProgramGate,
  candidate: TerminalProgram | null,
  now: number,
): { readonly gate: ProgramGate; readonly retryAt: number | null } {
  if (!rings(classOf(gate.shown), classOf(candidate)))
    return { gate: { ...gate, shown: candidate }, retryAt: null };
  const take = takeProgramToken(gate.budget, now);
  return take.admitted
    ? { gate: { budget: take.budget, shown: candidate }, retryAt: null }
    : {
        gate: { budget: take.budget, shown: gate.shown },
        retryAt: take.nextAt,
      };
}

const sameProgram = Schema.toEquivalence(Schema.NullOr(TerminalProgramSchema));

/** Run the sensor: read each records set, gate it, and emit the record's
 *  `program` when what it should carry changes. `reoffer` emits the program
 *  as it stands again — the host calls it when an agent leaves, since the fold
 *  dropped the program while the agent was there. */
export function startProgramSensor(
  terminalId: TerminalId,
  signals: Pick<SensorSignals, "programStatus">,
  agentApps: ReadonlySet<string>,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): { readonly stop: () => void; readonly reoffer: () => void } {
  const plog = log.child({ provider: "program", terminal: terminalId });
  let gate = OPEN_PROGRAM_GATE;
  let candidate: TerminalProgram | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const offer = (): void => {
    clearTimeout(retry);
    retry = undefined;
    const now = Date.now();
    const step = stepProgramGate(gate, candidate, now);
    const changed = !sameProgram(gate.shown, step.gate.shown);
    gate = step.gate;
    if (step.retryAt !== null) {
      plog.debug({ retryAt: step.retryAt }, "program entry held at the limit");
      retry = setTimeout(offer, Math.max(0, step.retryAt - now));
    }
    if (changed) emit({ kind: "program", program: gate.shown });
  };
  const cleanup = signals.programStatus.consume({
    onEvent: (records) => {
      candidate = programOfRecords(records, agentApps);
      offer();
    },
    onError: (err) => plog.error({ err }, "program status subscription failed"),
  });
  return {
    stop: () => {
      clearTimeout(retry);
      cleanup();
    },
    reoffer: () => {
      if (gate.shown !== null) emit({ kind: "program", program: gate.shown });
    },
  };
}

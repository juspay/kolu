/**
 * WHETHER THE HUMAN IS AWAY, as it is sent — the block that rides between
 * the rules and the memory, read at the moment the rules go out.
 *
 * Always present, so the Conductor reads one or the other and never infers
 * "here" from a missing block. A flip marks the rules as changed, so the
 * block rides the next message; a compaction or a restart sends the rules
 * again, and the block is read again with them.
 */

import type { ConductorAway } from "kolu-common/conductor";

export const AWAY_HEADING = "# [kolu] Away";

export function awayBlock(away: ConductorAway | null): string {
  return [
    AWAY_HEADING,
    away === null
      ? "The human is here. Ask them as usual."
      : `The human is away since ${away.since}, until ${away.until} unless they come back sooner. Every \`work_ask\` question you can decide is recorded as your decision; the rest are held for them. Follow "While the human is away" in your rules until this block says they are here.`,
  ].join("\n\n");
}

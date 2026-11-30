/**
 * An update landing on a host — `ready` → `ready` with ANOTHER set (package
 * or profile builds) for the SAME stack (`updateLanded`) — as a DERIVATION
 * of that host's status cell.
 *
 * Compares each status's PLAIN facts (`landedFacts`: the stack and the set,
 * copied out as strings), never the status value: a cell's value is reconciled
 * in place into one store object (`@kolu/surface`'s `writeWrappedValue`), so
 * the value read before and after a landing is the same proxy, and a watcher
 * keyed on it never sees the edge. `watchLanding.test.ts` drives it through a
 * real reconciled store.
 *
 * A MEMO THAT CARRIES ITS PREVIOUS FACTS, not an effect relaying the edge
 * through a signal: the last landing's set is a function of the frames the
 * cell has published, so whoever announces it reads it where it is computed
 * and runs once per landing.
 */

import type { AgentDistroStatus } from "@kolu/agent-distro/schema";
import {
  type LandedFacts,
  landedFacts,
  updateLanded,
} from "@kolu/agent-distro/status";
import { type Accessor, createMemo } from "solid-js";

/** The frame just read, and the set of the last landing seen so far. */
interface Landing {
  readonly facts: LandedFacts | undefined;
  readonly set: string | undefined;
}

const NOTHING_LANDED: Landing = { facts: undefined, set: undefined };

/** The set (`LandedFacts.set`) of the most recent update to LAND on this
 *  host, and `undefined` until one has. A frame that is not a landing keeps
 *  the set already published, so a reader wakes once per landing. */
export function landedSet(
  read: () => AgentDistroStatus | undefined,
): Accessor<string | undefined> {
  const seen = createMemo<Landing>((prev = NOTHING_LANDED) => {
    const now = landedFacts(read());
    return updateLanded(prev.facts, now) && now !== undefined
      ? { facts: now, set: now.set }
      : { facts: now, set: prev.set };
  });
  return createMemo(() => seen().set, { name: "landedSet" });
}

/** IS THE HUMAN AWAY — one answer per change, not one per frame.
 *
 *  The conversation cell is decoded afresh for every frame kolu-server sends,
 *  so its `away` record is a new object each time even when nothing about it
 *  moved. The chrome tab, the phone's sheet entry and the bell all read the
 *  one derivation; it must wake them when the human goes or comes back, and
 *  not for every row that lands in between. */

import { DEFAULT_CONDUCTOR_STATE } from "kolu-common/conductor";
import type { ConductorState } from "kolu-common/conductor";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";

const wire = vi.hoisted(() => ({
  frame: (() => undefined) as () => ConductorState | undefined,
}));

vi.mock("../wire", () => ({
  app: {
    cells: { conductor: { use: () => ({ value: () => wire.frame() }) } },
  },
}));
vi.mock("./memory/useMemory", () => ({ useMemoryNeed: () => () => null }));
vi.mock("./useWorks", () => ({ useNeedsYou: () => () => [] }));

import { useConductorAway } from "./useConductorFacts";

const SINCE = "2026-01-01T23:02:00.000Z";

it("wakes its readers when the human goes away, not for every frame after", () => {
  const [frame, setFrame] = createSignal<ConductorState | undefined>(
    undefined,
  );
  wire.frame = frame;
  /** A frame as the wire decodes it: every record in it is new. */
  const send = (away: { since: string; turnedAway: number } | null) => {
    setFrame({
      ...DEFAULT_CONDUCTOR_STATE,
      away: away === null ? null : { ...away },
    });
    flush();
  };

  const seen: unknown[] = [];
  const dispose = createRoot((disposeRoot) => {
    const away = useConductorAway();
    createEffect(away, (now) => {
      seen.push(now);
    });
    return disposeRoot;
  });
  flush();

  send({ since: SINCE, turnedAway: 0 });
  // Five more frames — rows landing, the agent working — with the human
  // still away since the same moment and nothing turned away.
  for (let i = 0; i < 5; i += 1) send({ since: SINCE, turnedAway: 0 });
  // Something WAS turned away: that is news.
  send({ since: SINCE, turnedAway: 1 });

  expect(seen).toEqual([
    null,
    { since: SINCE, turnedAway: 0 },
    { since: SINCE, turnedAway: 1 },
  ]);
  dispose();
});

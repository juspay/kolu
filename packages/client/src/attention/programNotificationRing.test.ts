/** WHEN A PROGRAM'S NOTIFICATION RINGS — the fold over a host's
 *  `programNotifications` frames, and the gates a new entry passes. */

import type { PadiProgramNotification } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { describe, expect, it } from "vitest";
import {
  foldProgramNotifications,
  type ProgramNotificationView,
  ringProgramNotifications,
  type SeenNotifications,
} from "./programNotificationRing";

const A = "11111111-1111-4111-8111-111111111111" as TerminalId;
const B = "22222222-2222-4222-8222-222222222222" as TerminalId;

const entry = (id: TerminalId, at: number): PadiProgramNotification => ({
  id,
  at,
  notification: { type: "bell" },
});

/** Fold a run of frames from nothing; which entries rang at each. */
function fold(
  ...frames: (readonly PadiProgramNotification[])[]
): (readonly [TerminalId, number][])[] {
  let seen: SeenNotifications = null;
  return frames.map((list) => {
    const step = foldProgramNotifications(seen, list);
    seen = step.seen;
    return step.candidates.map((c) => [c.id, c.at] as [TerminalId, number]);
  });
}

describe("foldProgramNotifications", () => {
  it("takes the first frame as the baseline and rings nothing", () => {
    expect(fold([entry(A, 5), entry(B, 7)])).toEqual([[]]);
  });

  it("rings a new `at` once", () => {
    expect(fold([entry(A, 5)], [entry(A, 6)], [entry(A, 6)])).toEqual([
      [],
      [[A, 6]],
      [],
    ]);
  });

  it("rings nothing when a reconnect replays the same frame", () => {
    const frame = [entry(A, 5), entry(B, 9)];
    expect(fold(frame, [...frame], [...frame])).toEqual([[], [], []]);
  });

  it("rings a terminal that joins after the baseline", () => {
    expect(fold([], [entry(B, 3)])).toEqual([[], [[B, 3]]]);
  });

  it("forgets an entry that left, so its return rings even with an old `at`", () => {
    // The PTY ended and a new one, under the same terminal id, rang.
    expect(fold([entry(A, 5)], [], [entry(A, 5)])).toEqual([[], [], [[A, 5]]]);
  });
});

describe("ringProgramNotifications", () => {
  /** A view over plain facts; records whom it delivered. */
  function view(facts: {
    alertsEnabled?: boolean;
    watched?: TerminalId[];
    driven?: TerminalId[];
  }): { view: ProgramNotificationView; delivered: TerminalId[] } {
    const delivered: TerminalId[] = [];
    return {
      delivered,
      view: {
        alertsEnabled: facts.alertsEnabled ?? true,
        isWatched: (id) => facts.watched?.includes(id) ?? false,
        isDriven: (id) => facts.driven?.includes(id) ?? false,
        deliverProgramNotification: (e) => delivered.push(e.id),
      },
    };
  }

  it("delivers each candidate no one is looking at", () => {
    const v = view({});
    ringProgramNotifications([entry(A, 1), entry(B, 2)], v.view);
    expect(v.delivered).toEqual([A, B]);
  });

  it("skips the terminal in front of you", () => {
    const v = view({ watched: [A] });
    ringProgramNotifications([entry(A, 1), entry(B, 2)], v.view);
    expect(v.delivered).toEqual([B]);
  });

  it("skips a terminal the Conductor drives", () => {
    const v = view({ driven: [B] });
    ringProgramNotifications([entry(A, 1), entry(B, 2)], v.view);
    expect(v.delivered).toEqual([A]);
  });

  it("delivers nothing with Attention alerts off", () => {
    const v = view({ alertsEnabled: false });
    ringProgramNotifications([entry(A, 1), entry(B, 2)], v.view);
    expect(v.delivered).toEqual([]);
  });
});

/**
 * The registry's GATES — `requireMutableTerminal`'s "PARKED is IMMUTABLE"
 * invariant (split-restore FIX 3), and `requireActiveTerminal`'s two refusals
 * (kolu#2361: an absent id is NOT the same fact as a sleeping one).
 *
 * A PARKED record is a restore-card placeholder standing in for a saved active
 * terminal until `session.restore` consumes it (the parked→active flip). A client
 * chrome mutation — `chrome.setParent` / `setSubPanel` / `setCanvasLayout` /
 * `setTheme` / `setIntent` / `setRightPanel`, all routed through
 * `requireMutableTerminal` in `servePadi.ts` — targeting one is a STALE write from
 * a supervised restart's drain window (the client's list-driven reconcile promoting
 * a split's sub the drain just removed). It MUST reject: silently un-parenting the
 * parked sub would make the split restore as an orphaned top-level. This closes the
 * hole at the RECORD level — timing-independent, not a restart-in-flight gate.
 *
 * The ACTIVE and SLEEPING arms stay MUTABLE (a chrome edit on a dormant tile is
 * valid); the read/query guard `requireTerminal` keeps ACCEPTING parked. The
 * active-only gate is the OTHER half: it accepts neither, but it says WHICH —
 * `TerminalNotFound` for an id nothing serves, `TerminalNotActive { state }`
 * for a record that is merely dormant.
 */

import {
  LOCAL_LOCATION,
  TerminalNotActive,
  TerminalNotFound,
} from "@kolu/padi-client/surface";
import type { TerminalId, TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ActiveTerminalProcess,
  registerTerminal,
  requireActiveTerminal,
  requireMutableTerminal,
  requireTerminal,
  terminalEntries,
  unregisterTerminal,
} from "./terminal-registry.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as TerminalId;

const snapshot = (): TerminalSnapshot => ({
  cwd: "/w",
  git: { kind: "none" },
  pr: { kind: "absent" },
  agent: null,
  foreground: null,
  ports: { status: "unknown" },
  program: null,
});

function seedActive(): void {
  registerTerminal(ID, {
    info: { id: ID, pid: 1 },
    meta: {
      state: "active",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      promptedAt: null,
    },
    snapshot: snapshot(),
    handle: {} as ActiveTerminalProcess["handle"],
  });
}

function seedSleeping(): void {
  registerTerminal(ID, {
    info: { id: ID, pid: 1 },
    meta: {
      state: "sleeping",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      promptedAt: null,
      sleptAt: 1,
    },
    snapshot: snapshot(),
  });
}

function seedParked(): void {
  registerTerminal(ID, {
    info: { id: ID, pid: 1 },
    meta: {
      state: "parked",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      promptedAt: null,
      parkedAt: 1,
    },
    snapshot: snapshot(),
  });
}

/** Run `fn` and return whatever it threw (or `undefined` if it didn't). */
function caught(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (e) {
    return e;
  }
}

afterEach(() => {
  for (const [id] of [...terminalEntries()]) unregisterTerminal(id);
});

describe("requireMutableTerminal — parked records are immutable", () => {
  it("REJECTS a mutation targeting a PARKED record (the declared TerminalNotFound)", () => {
    seedParked();
    const err = caught(() => requireMutableTerminal(ID));
    expect(err).toBeInstanceOf(TerminalNotFound);
    expect((err as TerminalNotFound)._tag).toBe("TerminalNotFound");
    expect((err as TerminalNotFound).id).toBe(ID);
    // ...yet the read/query guard STILL accepts it — the restore card reads it.
    expect(requireTerminal(ID).meta.state).toBe("parked");
  });

  it("ALLOWS a mutation on a live ACTIVE record", () => {
    seedActive();
    expect(requireMutableTerminal(ID).meta.state).toBe("active");
  });

  it("ALLOWS a mutation on a SLEEPING record (chrome edit on a dormant tile is valid)", () => {
    seedSleeping();
    expect(requireMutableTerminal(ID).meta.state).toBe("sleeping");
  });

  it("REJECTS an absent id (the declared TerminalNotFound)", () => {
    const err = caught(() => requireMutableTerminal(ID));
    expect(err).toBeInstanceOf(TerminalNotFound);
    expect((err as TerminalNotFound)._tag).toBe("TerminalNotFound");
    expect((err as TerminalNotFound).id).toBe(ID);
  });
});

describe("requireActiveTerminal — absent is not the same as asleep", () => {
  it("REJECTS an ABSENT id with TerminalNotFound", () => {
    const err = caught(() => requireActiveTerminal(ID));
    expect(err).toBeInstanceOf(TerminalNotFound);
    expect((err as TerminalNotFound)._tag).toBe("TerminalNotFound");
    expect((err as TerminalNotFound).id).toBe(ID);
  });

  it("REJECTS a SLEEPING id with TerminalNotActive, carrying its state", () => {
    // The regression this file exists for: a terminal the user can see in
    // their dock used to answer "Terminal <id> not found", and every face
    // repeated it. It EXISTS — it is asleep, and the caller can wake it.
    seedSleeping();
    const err = caught(() => requireActiveTerminal(ID));
    expect(err).toBeInstanceOf(TerminalNotActive);
    expect((err as TerminalNotActive)._tag).toBe("TerminalNotActive");
    expect((err as TerminalNotActive).id).toBe(ID);
    expect((err as TerminalNotActive).state).toBe("sleeping");
    expect((err as TerminalNotActive).message).toContain("is asleep");
  });

  it("REJECTS a PARKED id with TerminalNotActive, carrying its state", () => {
    seedParked();
    const err = caught(() => requireActiveTerminal(ID));
    expect(err).toBeInstanceOf(TerminalNotActive);
    expect((err as TerminalNotActive).state).toBe("parked");
    expect((err as TerminalNotActive).id).toBe(ID);
  });

  it("ACCEPTS a live ACTIVE record", () => {
    seedActive();
    expect(requireActiveTerminal(ID).meta.state).toBe("active");
  });
});

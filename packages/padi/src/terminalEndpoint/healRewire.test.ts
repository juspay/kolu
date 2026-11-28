/**
 * A mid-session link heal must RE-WIRE, never RE-ADOPT (juspay/kolu#2182).
 *
 * The heal exists because padi's held connection to kaval can die while kaval is
 * perfectly healthy — the field incident this PR fixes. What dies with the link
 * is the per-terminal taps: they are bridged ONCE, with no re-subscribe loop of
 * their own, so a healed terminal needs its sensor set re-installed.
 *
 * The trap this file pins is the shortcut of re-running the BOOT's adopt hook to
 * get that. Boot adoption reconciles a SAVED SESSION into an EMPTY registry;
 * mid-session neither premise holds, and running it over a live registry does
 * four kinds of damage to a session that was never lost:
 *
 *   1. it re-registers each terminal from the saved record, rewinding any chrome
 *      newer than the last autosave — which `saveSession` then PERSISTS;
 *   2. a terminal born inside the 500ms autosave debounce is not in the saved
 *      session at all, so it adopts as an ORPHAN and loses its chrome entirely;
 *   3. it stamps `adoptedAt`, so the client announces "N terminals reattached" —
 *      a boot-adoption sentence about a session that never left;
 *   4. a sensor-wiring throw reaps the PTY as a half-wired orphan, killing a
 *      terminal the user is looking at.
 *
 * The assertions below are written against fields the saved record and the live
 * registry entry deliberately DISAGREE on. That is the whole point: a test whose
 * hook is a bare counter cannot see a rewind, which is exactly how this survived
 * two earlier review rounds.
 */

import { Effect } from "effect";
import type { PtyHostListEntry } from "kaval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listEntries = vi.hoisted(() => ({ value: [] as PtyHostListEntry[] }));
const listFails = vi.hoisted(() => ({ value: false }));
/** Runs INSIDE the list call, after the entries are captured — the seam that
 *  reproduces "a terminal was born while the daemon was answering". */
const listDelay = vi.hoisted(() => ({
  value: undefined as undefined | (() => Promise<void>),
}));
const taps = vi.hoisted(() => ({ opened: [] as string[] }));
const killed = vi.hoisted(() => ({ ids: [] as string[] }));

vi.mock("../ptyHost/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ptyHost/index.ts")>();
  const { Stream } = await import("effect");
  const { emptySensorTaps } = await import("./sensorTaps.testlib.ts");
  // The SAME five tap names every other endpoint test mocks — taken from the one
  // list rather than re-typed here — but RECORDING, because re-wiring is what this
  // file is about. Each tap still yields nothing and ends, for the reason
  // `adoptTolerance.test.ts` names: re-wiring must not depend on any sensor
  // emitting, and a MISSING tap would make the wiring throw — a different case,
  // pinned separately below.
  return {
    ...actual,
    ptyHostClient: {
      surface: {
        terminal: {
          list: () =>
            listFails.value
              ? Effect.fail(new Error("daemon refused to list"))
              : Effect.promise(async () => {
                  const entries = listEntries.value;
                  await listDelay.value?.();
                  return { entries };
                }),
          kill: ({ id }: { id: string }) =>
            Effect.sync(() => {
              killed.ids.push(id);
            }),
        },
        ...emptySensorTaps((name) => ({
          get: () => {
            taps.opened.push(name);
            return Stream.empty;
          },
        })),
      },
    },
  };
});

import {
  encodeHostLocation,
  LOCAL_LOCATION,
  type SavedActiveTerminal,
} from "@kolu/padi-client/surface";
import { inMemoryStore } from "@kolu/surface/server";
import type { TerminalId } from "@kolu/terminal-vocab/schema";
import { setDaemonProcessId } from "../koluRoot.ts";
import {
  __resetPadiSurfaceCtxForTest,
  noopPadiSurfaceCtxForTest,
  setPadiSurfaceCtx,
} from "../padiSurfaceCtx.ts";
import {
  publishDaemonStatus,
  readDaemonStatus,
} from "../ptyHost/daemonStatus.ts";
import { unreachableDispatch } from "../ptyHost/dispatch.testlib.ts";
import { setPadiLastPairedDaemonStore } from "../session/confStores.ts";
import type { PairedDaemon } from "../session/pairedDaemon.ts";
import { setSavedSession } from "../session/session.ts";
import {
  getTerminal,
  terminalEntries,
  unregisterTerminal,
} from "../terminal-registry.ts";
import { adoptLocalTerminal, rewireLocalSurvivor } from "./local.ts";
import { rewireSurvivingSession } from "./reattach.ts";

setDaemonProcessId("heal-rewire-test-server");

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const YOUNG_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** The chrome the user had at the moment the link died. */
const LIVE_INTENT = "what the user renamed it to after the last autosave";
/** The chrome the last autosave captured — deliberately DIFFERENT, so a rewind
 *  to the saved record is visible as an assertion rather than invisible. */
const SAVED_INTENT = "stale intent from the last autosave";

function savedActive(id: string): SavedActiveTerminal {
  return {
    id,
    state: "active",
    cwd: "/repo",
    lastActivityAt: 5,
    promptedAt: null,
    themeName: "Dracula",
    intent: SAVED_INTENT,
    restoreTarget: { kind: "none" },
    git: { kind: "none" },
    pr: { kind: "absent" },
    location: LOCAL_LOCATION,
  };
}

function liveEntry(id: string): PtyHostListEntry {
  return { id, pid: 4242, cwd: "/repo", lastActivity: 0 };
}

function connectDaemon(startedAt: number): void {
  publishDaemonStatus(encodeHostLocation(LOCAL_LOCATION), {
    state: "connected",
    identity: undefined,
    startedAt,
    metadata: {
      contractVersion: "test",
      pid: 4242,
      dispatch: unreachableDispatch,
    },
  });
}

/** Put a terminal in the registry the way a live session holds it: adopt it once
 *  (the boot), then rename it the way a user would AFTER the last autosave. The
 *  registry now disagrees with the saved record, which is the state a heal must
 *  not resolve by reaching for the saved side. */
function seedLiveTerminal(id: string): void {
  adoptLocalTerminal(savedActive(id), liveEntry(id));
  const entry = getTerminal(id as TerminalId);
  if (!entry) throw new Error(`seed failed: ${id} did not register`);
  (entry.meta as { intent?: string }).intent = LIVE_INTENT;
}

beforeEach(() => {
  listEntries.value = [];
  listFails.value = false;
  listDelay.value = undefined;
  taps.opened = [];
  killed.ids = [];
  setPadiSurfaceCtx(noopPadiSurfaceCtxForTest());
  setPadiLastPairedDaemonStore(
    inMemoryStore<PairedDaemon | null>({ startedAt: 1000 }),
  );
  connectDaemon(1000);
});

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  vi.clearAllMocks();
  for (const [id] of [...terminalEntries()]) unregisterTerminal(id);
  __resetPadiSurfaceCtxForTest();
});

describe("a link heal re-wires the terminals padi holds (#2182)", () => {
  it("re-installs the sensor set of an already-held terminal", async () => {
    seedLiveTerminal(ID);
    listEntries.value = [liveEntry(ID)];
    taps.opened = [];

    await Effect.runPromise(rewireSurvivingSession);

    // The six per-terminal taps are bridged once each; re-wiring opens them
    // again, which is the entire job the heal has.
    expect(taps.opened).toEqual(
      expect.arrayContaining([
        "cwd",
        "title",
        "commandRun",
        "programStatus",
        "foreground",
        "exit",
      ]),
    );
  });

  it("does NOT rewind chrome the user changed since the last autosave", async () => {
    seedLiveTerminal(ID);
    // The saved session still holds the OLD name — the exact disagreement a
    // re-adoption would resolve in favour of the saved side, then persist.
    setSavedSession({
      terminals: [savedActive(ID)],
      activeTerminalId: ID,
      savedAt: 1,
    });
    listEntries.value = [liveEntry(ID)];

    await Effect.runPromise(rewireSurvivingSession);

    const entry = getTerminal(ID as TerminalId);
    expect((entry?.meta as { intent?: string }).intent).toBe(LIVE_INTENT);
  });

  it("does NOT stamp `adoptedAt` — nothing was adopted, so the client must not announce a reattach", async () => {
    seedLiveTerminal(ID);
    listEntries.value = [liveEntry(ID)];
    // Clear whatever the seeding adoption stamped, so this asserts the HEAL.
    connectDaemon(1000);
    const before = readDaemonStatus(
      encodeHostLocation(LOCAL_LOCATION),
    )?.adoptedAt;

    await Effect.runPromise(rewireSurvivingSession);

    const after = readDaemonStatus(
      encodeHostLocation(LOCAL_LOCATION),
    )?.adoptedAt;
    expect(after).toBe(before);
  });

  it("claims nothing it does not already hold — an out-of-band PTY is the inventory reconciler's", async () => {
    seedLiveTerminal(ID);
    // A PTY that appeared while the link was down: live on the daemon, no
    // registry entry. Adoption would invent one from the saved session (or as an
    // orphan); the heal must leave it alone.
    listEntries.value = [liveEntry(ID), liveEntry(YOUNG_ID)];

    await Effect.runPromise(rewireSurvivingSession);

    expect(getTerminal(YOUNG_ID as TerminalId)).toBeUndefined();
    // `unknown`, NOT `failed`: the caller must tell "not mine" from "mine and I
    // went blind to it", because only the second one means the heal is
    // incomplete and has to retry.
    expect(rewireLocalSurvivor(liveEntry(YOUNG_ID))).toBe("unknown");
  });

  it("never kills a terminal — a live PTY is not a half-wired orphan", async () => {
    seedLiveTerminal(ID);
    listEntries.value = [liveEntry(ID), liveEntry(YOUNG_ID)];

    await Effect.runPromise(rewireSurvivingSession);

    // The boot reaps a survivor it could not wire, because at boot such a PTY is
    // an orphan nothing else will claim. Mid-session the same reap would kill a
    // terminal the user is typing into.
    expect(killed.ids).toEqual([]);
  });

  it("FAILS when it cannot list, so the heal reports `incomplete` instead of announcing a restored link", async () => {
    seedLiveTerminal(ID);
    listFails.value = true;

    // The failure is the point. Succeeding quietly here is the trap: the heal's
    // converge would yield `adopted`, the healer would stamp the reconnect toast
    // and CANCEL its loop on `connected`, and the "next attempt" the old comment
    // promised would never come — leaving every terminal's taps dead until the
    // link happened to drop again. Failing routes to `onAdoptFailure: "report"`,
    // which retries without recycling.
    await expect(
      Effect.runPromise(rewireSurvivingSession),
    ).rejects.toBeDefined();

    // ...and nothing was destroyed on the way out: the boot answers an unfinished
    // reconcile with a recycle, which mid-session would kill the session this
    // exists to save.
    expect(getTerminal(ID as TerminalId)).toBeDefined();
    expect(killed.ids).toEqual([]);
  });

  it("drops a terminal that EXITED while the link was down — its exit tap died with the link", async () => {
    seedLiveTerminal(ID);
    seedLiveTerminal(YOUNG_ID);
    // The daemon lists only one of them: the other's shell ended during the
    // outage. Nothing else can ever notice — the per-id exit tap died with the
    // link, and the inventory reconciler's exited arm is a deliberate no-op
    // BECAUSE it trusts that tap.
    listEntries.value = [liveEntry(ID)];

    await Effect.runPromise(rewireSurvivingSession);

    expect(getTerminal(ID as TerminalId)).toBeDefined();
    expect(getTerminal(YOUNG_ID as TerminalId)).toBeUndefined();
  });

  it("does not drop a terminal merely because re-wiring is happening — the live one survives", async () => {
    seedLiveTerminal(ID);
    listEntries.value = [liveEntry(ID)];

    await Effect.runPromise(rewireSurvivingSession);

    // The membership sweep must key on the daemon's list, not on some property of
    // the sweep itself; a bug there would take the whole session with it.
    expect(getTerminal(ID as TerminalId)).toBeDefined();
  });

  it("never drops a terminal BORN while the list was in flight — it is absent from an answer that predates it", async () => {
    seedLiveTerminal(ID);
    listEntries.value = [liveEntry(ID)];
    // The race: a create or wake that gets its real pid AFTER the daemon
    // answered. It is legitimately missing from that snapshot, and a sweep that
    // read the registry as it stands afterwards would call that an exit — tearing
    // down the tile while the shell it started keeps running, because
    // `handleExit` does not kill the kaval PTY.
    listDelay.value = async () => {
      seedLiveTerminal(YOUNG_ID);
    };

    await Effect.runPromise(rewireSurvivingSession);

    expect(getTerminal(YOUNG_ID as TerminalId)).toBeDefined();
    expect(getTerminal(ID as TerminalId)).toBeDefined();
  });
});

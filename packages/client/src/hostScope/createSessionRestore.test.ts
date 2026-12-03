import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import {
  createEffect,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { describe, expect, it } from "vitest";
import { createBootPick } from "./createBootPick";
import type { HostWire } from "./createHostWire";
import { createSessionRestore } from "./createSessionRestore";

/** A latch for a host whose key list is empty and never moves — the phase
 *  cases below are about the state machine, not the census. */
const phaseLatch = () => createSessionRestore(() => []);

/** The `HydrationPhase` state machine (L18): the named transitions replace the
 *  pre-W7 `decided`/`viewSeeded` boolean pair and the raw `phase = "…"` writes.
 *  These pin the transition TABLE so the "seeded but undecided is unrepresentable"
 *  invariant is enforced by the API, not by call-site discipline. */
describe("createSessionRestore — HydrationPhase transitions", () => {
  it("starts pending", () => {
    expect(phaseLatch().phase).toBe("pending");
  });

  it("markDecided: pending → decided", () => {
    const latch = phaseLatch();
    latch.markDecided();
    expect(latch.phase).toBe("decided");
  });

  it("markSeeded: decided → seeded", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.markSeeded();
    expect(latch.phase).toBe("seeded");
  });

  it("markSeeded from a fresh (pending) latch is a no-op — the pending→seeded skip is unspellable", () => {
    const latch = phaseLatch();
    // seeded is reachable ONLY through decided; markSeeded before markDecided
    // must not skip the empty-vs-restore decision. The `if (phase === "decided")`
    // guard makes it a no-op, pinning the transition table total-and-legal-only.
    latch.markSeeded();
    expect(latch.phase).toBe("pending");
  });

  it("markDecided is idempotent — it can NEVER regress a seeded host", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.markSeeded();
    // A stray markDecided (e.g. the effect re-running) must not drop seeded→decided
    // and re-seed the view. The `if (phase === "pending")` guard makes it a no-op.
    latch.markDecided();
    expect(latch.phase).toBe("seeded");
  });

  it("reseedForRestore: seeded → decided (the in-session-restore re-arm)", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.markSeeded();
    latch.reseedForRestore();
    expect(latch.phase).toBe("decided");
    // …and re-seeding latches back to seeded, so a later reconnect stays a no-op.
    latch.markSeeded();
    expect(latch.phase).toBe("seeded");
  });
});

/** The kaval a seed belongs to (stage 5): padi restores a session BY ITSELF
 *  after kolu replaced the kaval the terminals were in, so nothing clicks —
 *  the view's re-arm has to come from the FACT that the daemon serving this
 *  host is a different process than the one the seeded view described. */
describe("createSessionRestore — the seeded kaval stamp", () => {
  it("a seeded host whose kaval start stamp CHANGES is re-armed", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.markSeeded(1_000);
    expect(latch.seededUnderOtherKaval(2_000)).toBe(true);
    // The verdict is a pure READ — the caller (the hydration effect) performs
    // the transition, which is the one `reseedForRestore` already is.
    expect(latch.phase).toBe("seeded");
    latch.reseedForRestore();
    expect(latch.phase).toBe("decided");
    // Re-seeded under the NEW kaval, the host is done again.
    latch.markSeeded(2_000);
    expect(latch.phase).toBe("seeded");
    expect(latch.seededUnderOtherKaval(2_000)).toBe(false);
  });

  it("the SAME stamp is not", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.markSeeded(1_000);
    expect(latch.seededUnderOtherKaval(1_000)).toBe(false);
  });

  it("an UNKNOWN stamp on either side is not evidence of a replacement", () => {
    // A disconnect, or a status that is not `connected`: re-arming on that
    // would re-seed (and re-pan) the view on every reconnect — the very thing
    // the seeded latch exists to stop.
    const seeded = phaseLatch();
    seeded.markDecided();
    seeded.markSeeded(1_000);
    expect(seeded.seededUnderOtherKaval(undefined)).toBe(false);

    // A seed taken with NO stamp at all remembers no kaval, so nothing can
    // ever re-arm it. That is the right answer here — the seed described a
    // kaval it cannot name — and it is the hydration effect's job never to
    // reach it by accident: it WAITS for this host's daemon-status row before
    // seeding (`terminal/useSessionRestore.ts`), so a seed gets an unknown
    // stamp only where the kaval genuinely is not connected, never merely
    // because the status row lost a race with the records.
    const blind = phaseLatch();
    blind.markDecided();
    blind.markSeeded();
    expect(blind.seededUnderOtherKaval(2_000)).toBe(false);
  });

  it("a host that has not seeded yet is never re-armed", () => {
    const latch = phaseLatch();
    expect(latch.seededUnderOtherKaval(2_000)).toBe(false);
    latch.markDecided();
    expect(latch.seededUnderOtherKaval(2_000)).toBe(false);
  });
});

/** `session.restore`'s ANSWER, parked for the next view seed. It exists because
 *  the seed must not read the saved-session cell for a restore's active tile —
 *  the terminals reach the client before that snapshot does. */
describe("createSessionRestore — the restore's answered active tile", () => {
  it("starts unanswered", () => {
    expect(phaseLatch().restoredActive).toBeNull();
  });

  it("boxes the answer, so 'host holds no active' is not 'no restore answered'", () => {
    const latch = phaseLatch();
    latch.reportRestoredActive(null);
    // `{ id: null }`, NOT `null`: the seed must take the host at its word here
    // rather than fall back to the blob the restore consumed.
    expect(latch.restoredActive).toEqual({ id: null });
    latch.reportRestoredActive("t-2");
    expect(latch.restoredActive).toEqual({ id: "t-2" });
  });

  it("the seed SPENDS it — markSeeded clears the answer", () => {
    const latch = phaseLatch();
    latch.markDecided();
    latch.reportRestoredActive("t-2");
    latch.markSeeded();
    // A consumed answer must never seed a LATER hydration (a reconnect, a
    // host switch-back): that restore is over.
    expect(latch.restoredActive).toBeNull();
  });
});

/** HOW MANY TIMES A NAMED NODE HAS RUN — the engine's own `rerun` record,
 *  subscribed at module load so no run is missed. */
const nodeRuns = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  nodeRuns.set(event.nodeName, (nodeRuns.get(event.nodeName) ?? 0) + 1);
});
const ranFor = (name: string): number => nodeRuns.get(name) ?? 0;
const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

const T1 = "t-1" as TerminalId;
const T2 = "t-2" as TerminalId;

/** THE RESTORE WINDOW, AND WHO CLOSES IT.
 *
 *  The window exists for ONE reader: this host's derived boot pick, which must
 *  answer `null` while a restore is re-spawning the census. It is a function
 *  of the facts that decide the seed — the click, the restore's answer, and
 *  that answered tile standing in this host's list — so it closes in the flush
 *  that makes the seed possible, with no write from the seed's own apply arm.
 *  The pick is driven here for real, three restores over three host scopes,
 *  and counted: one run per fact that moves, and an empty diagnostics drain. */
describe("createSessionRestore — the restore window", () => {
  /** One host scope's worth: the latch, the REAL boot pick over it, and the
   *  census the two share. */
  function hostUnderRestore() {
    const [keys, setKeys] = createSignal<readonly TerminalId[] | undefined>([]);
    const latch = createSessionRestore(keys);
    // The five members the pick reads, over the census this case moves. Cast
    // once: a wire is a dozen retained subscriptions, and the reader under
    // test is `createBootPick` itself, not the transport beneath it.
    const wire = {
      terminalKeys: keys,
      tileIds: () => [...(keys() ?? [])],
      tileParents: () =>
        new Map((keys() ?? []).map((id) => [id, null as TerminalId | null])),
      session: {
        value: () => ({ activeTerminalId: null }),
        sub: Object.assign(() => undefined, { pending: () => false }),
      },
    } as unknown as HostWire;
    const seen: (TerminalId | null)[] = [];
    const dispose = createRoot((d) => {
      const pick = createBootPick(wire, latch);
      createEffect(pick, (answer) => {
        seen.push(answer);
      });
      return d;
    });
    flush();
    expect(findings()).toEqual([]);
    return { latch, setKeys, seen, pick: () => seen.at(-1) ?? null, dispose };
  }

  it("holds the pick until the answered tile is listed, then hands it over", () => {
    for (let round = 0; round < 3; round++) {
      const host = hostUnderRestore();
      const runsPer: number[] = [];
      const drive = (move: () => void) => {
        const before = ranFor("bootPick");
        move();
        flush();
        runsPer.push(ranFor("bootPick") - before);
      };

      // The click: the window opens before anything is re-spawned.
      drive(() => host.latch.beginRestore());
      expect(host.latch.restoreInFlight()).toBe(true);

      // The host re-spawns its rows. The marker's row is not back yet, so the
      // census alone would answer `t-1` — and the pick is answered ONCE, so
      // that tile would be this host's active one for good.
      drive(() => host.setKeys([T1]));
      expect(host.pick()).toBeNull();

      // The restore answers which tile it made active. Still not listed.
      drive(() => host.latch.reportRestoredActive(T2));
      expect(host.latch.restoreInFlight()).toBe(true);
      expect(host.pick()).toBeNull();

      // It lands. The window closes on that fact, and the pick names the tile
      // the seed is about to prefer — in the same flush.
      drive(() => host.setKeys([T1, T2]));
      expect(host.latch.restoreInFlight()).toBe(false);
      expect(host.pick()).toBe(T2);

      // The seed runs. It closes nothing the pick reads: the answer is spent,
      // the trip is over, and the tile stands.
      host.latch.markDecided();
      const beforeSeed = ranFor("bootPick");
      host.latch.markSeeded();
      flush();
      expect(ranFor("bootPick") - beforeSeed).toBe(0);
      expect(host.latch.restoredActive).toBeNull();
      expect(host.latch.restoreInFlight()).toBe(false);
      expect(host.pick()).toBe(T2);

      // The pick runs for the facts that MOVE IT, and no more: once when the
      // window opens (its answer goes to `null`), and once when the window
      // closes on the answered tile. While the window is open the pick is
      // parked on it, and the census moving underneath costs nothing.
      expect(runsPer).toEqual([1, 0, 0, 1]);
      expect(findings()).toEqual([]);
      host.dispose();
    }
  });

  it("ends the window where the trip ends: a failure, and an expired answer", () => {
    const failed = hostUnderRestore();
    failed.latch.beginRestore();
    flush();
    expect(failed.latch.restoreInFlight()).toBe(true);
    failed.latch.endRestore();
    flush();
    expect(failed.latch.restoreInFlight()).toBe(false);
    failed.dispose();

    const stale = hostUnderRestore();
    stale.latch.beginRestore();
    stale.latch.reportRestoredActive(T2);
    flush();
    // The answered tile never reaches this host: the deadline expires it, and
    // the pick is free to answer from the census again.
    expect(stale.latch.restoreInFlight()).toBe(true);
    stale.latch.expireRestoredActive();
    stale.setKeys([T1]);
    flush();
    expect(stale.latch.restoreInFlight()).toBe(false);
    expect(stale.pick()).toBe(T1);
    expect(findings()).toEqual([]);
    stale.dispose();
  });
});

/** The host switch trail behind ⌘⇧H's default highlight.
 *
 *  Two halves: the pure list moves (front-promote with a monotonic stamp,
 *  dedupe, cap, and the tolerant parse of a persisted trail), and the wiring
 *  claims that make the feature true — that the BOOT VISIT names the host this
 *  tab was already seated on, and that every later switch is recorded WHERE THE
 *  HOST IS SEATED, whichever surface made it (palette row, selector strip,
 *  mobile chip, the membership reconcile's bounce to local), since they all
 *  reach the one seat.
 *
 *  The `./wire` stand-in is a PAGE LOAD: wire.ts's `kolu-active-host` pref,
 *  built the way wire.ts builds it — the REAL {@link persistedPref} over this
 *  tab's REAL `sessionStorage` — plus the real `hostSeated` announcement over
 *  it. That is what makes the boot visit falsifiable: the pref's accessor
 *  answers the LOCAL fallback until `makePersisted`'s hydration write lands on
 *  the next flush, so a trail that read the accessor while it was being built
 *  would record `local` for a tab stored on a remote host — and the hydration
 *  write never passes the seat, so nothing would correct it afterwards. */

import {
  type HostKey,
  LOCAL_HOST,
  decodeHostKey,
  encodeHostKey,
} from "kolu-common/hostKey";
import { type Accessor, createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

/** One loaded page's active-host pref — what `wire.ts` holds at module scope. */
type Page = {
  /** `wire.encActiveHost` — the memo over the pref's accessor. */
  enc: Accessor<string>;
  /** `wire.encBootHost` — what the stored string parsed to, at construction. */
  boot: string;
  /** `wire.seatActiveHost` — the pref write, then the switch announcement. */
  seat: (host: HostKey) => void;
  dispose: () => void;
};

const bag = vi.hoisted(() => {
  // Both set inside the mock factory (hoisted above the imports it needs).
  return {
    loadPage: (): void => {},
    page: undefined as Page | undefined,
  };
});

/** A function DECLARATION, not a const: the `./wire` stand-in's getters are
 *  read while this module is still being evaluated (importing `./hostRecency`
 *  builds its app-lifetime trail), so a `const` would be in its dead zone. */
function page(): Page {
  const held = bag.page;
  if (held === undefined) throw new Error("no page loaded — call bootTab()");
  return held;
}

vi.mock("../wire", async () => {
  const { createMemo, createRoot, untrack } = await import("solid-js");
  const { persistedPref } = await import("../persistedPref");
  const { hostSeated } = await import("./hostSeat");

  // A PAGE LOAD, as `wire.ts` performs it at module scope: build the pref over
  // whatever this tab has stored, then derive the encoded accessor and the
  // boot host from it. Re-run per case, because "what was stored when the page
  // loaded" is the fact under test.
  bag.loadPage = () => {
    bag.page?.dispose();
    const [active, setActive, loaded] = persistedPref<HostKey>({
      name: "kolu-active-host",
      fallback: LOCAL_HOST,
      parse: (raw) => decodeHostKey(raw),
      serialize: encodeHostKey,
      storage: sessionStorage,
    });
    const [enc, dispose] = createRoot(
      (d) => [createMemo(() => encodeHostKey(active())), d] as const,
    );
    bag.page = {
      enc,
      boot: encodeHostKey(loaded),
      dispose,
      // THE SEAT, spelled as `wire.ts` spells it: write the active-host pref,
      // then announce the switch — synchronously, and only when the ENCODED
      // host changed, so a fresh-but-equal `HostKey` write is not a switch.
      seat: (h: HostKey) => {
        const enc = encodeHostKey(h);
        const switched = enc !== encodeHostKey(untrack(active));
        setActive(h);
        if (switched) hostSeated(enc);
      },
    };
  };
  // THE FIRST LOAD, in the module's own evaluation — `wire.ts` builds its pref
  // at module scope, and the app-lifetime trail below is built on importing
  // `./hostRecency`, before any case runs.
  bag.loadPage();
  return {
    get encActiveHost(): Accessor<string> {
      return page().enc;
    },
    get encBootHost(): string {
      return page().boot;
    },
  };
});

import {
  createHostRecency,
  HOST_MRU_CAP,
  type HostVisit,
  parseHostMru,
  promoteHost,
} from "./hostRecency";

const GPU: HostKey = { kind: "remote", target: "gpu-box" };
const BUILDER: HostKey = { kind: "remote", target: "builder" };

const visit = (hostKey: string, switchedAt: number): HostVisit => ({
  hostKey,
  switchedAt,
});
const keys = (trail: readonly HostVisit[]): string[] =>
  trail.map((e) => e.hostKey);

describe("promoteHost", () => {
  const TRAIL = [visit("a", 300), visit("b", 200), visit("c", 100)];

  it("moves the host to the front", () => {
    expect(keys(promoteHost(TRAIL, "c", 400))).toEqual(["c", "a", "b"]);
  });

  it("dedupes rather than growing a second entry", () => {
    expect(keys(promoteHost(TRAIL, "a", 400))).toEqual(["a", "b", "c"]);
  });

  it("seeds an empty trail", () => {
    expect(promoteHost([], "a", 400)).toEqual([visit("a", 400)]);
  });

  it("caps the trail, dropping the least recent", () => {
    expect(keys(promoteHost(TRAIL, "d", 400, 3))).toEqual(["d", "a", "b"]);
  });

  it("forces the stamp strictly monotonic so same-ms switches still order", () => {
    const next = promoteHost(TRAIL, "c", 300);
    expect(next[0]?.switchedAt).toBeGreaterThan(TRAIL[0]!.switchedAt);
  });
});

describe("parseHostMru", () => {
  const NOW = 1_700_000_000_000;

  it("keeps well-formed entries in order", () => {
    const stored = [
      visit("local", NOW - 10),
      visit("remote:gpu-box", NOW - 20),
    ];
    expect(parseHostMru(JSON.stringify(stored), NOW)).toEqual(stored);
  });

  it("drops corrupt entries and duplicates without losing the good ones", () => {
    const raw = JSON.stringify([
      visit("local", NOW - 10),
      7,
      { hostKey: "not a host key!", switchedAt: NOW },
      { hostKey: "remote:gpu-box", switchedAt: "soon" },
      visit("local", NOW - 5),
    ]);
    expect(parseHostMru(raw, NOW)).toEqual([visit("local", NOW - 10)]);
  });

  it("caps a long stored trail", () => {
    const long = Array.from({ length: HOST_MRU_CAP + 5 }, (_, i) =>
      visit(i === 0 ? "local" : `remote:h${i}`, NOW - i),
    );
    expect(parseHostMru(JSON.stringify(long), NOW)).toHaveLength(HOST_MRU_CAP);
  });

  it("throws (so the pref falls back) when the stored value is not an array", () => {
    expect(() => parseHostMru(JSON.stringify({ local: 1 }))).toThrow();
  });
});

describe("createHostRecency", () => {
  let dispose: (() => void) | undefined;

  /** LOAD A TAB: wipe its storage, seed what this tab had stored, then build
   *  the page's active-host pref over it (the `./wire` stand-in above). The
   *  trail is built afterwards, as the app builds it — on a page whose pref
   *  already exists and has not yet hydrated. */
  function bootTab(
    stored: { activeHost?: string; trail?: readonly HostVisit[] } = {},
  ): Page {
    sessionStorage.clear();
    if (stored.activeHost !== undefined)
      sessionStorage.setItem("kolu-active-host", stored.activeHost);
    if (stored.trail !== undefined)
      sessionStorage.setItem("kolu-host-recency", JSON.stringify(stored.trail));
    bag.loadPage();
    return page();
  }

  /** A FRESH trail per case — `createHostRecency` is exported apart from the
   *  app-lifetime instance precisely so no case inherits another's residue.
   *  Built in its own root and RETURNED, so the switches a case drives land
   *  outside that root. The trail reads settled the moment it is built (the
   *  boot host is folded in, not written); the `flush` is where the app would
   *  have painted. */
  function freshTrail(): Accessor<readonly HostVisit[]> {
    const trail = createRoot((d) => {
      dispose = d;
      return createHostRecency();
    });
    flush();
    return trail;
  }

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    // The page itself stays loaded (the next `bootTab` replaces it): the
    // app-lifetime trail imported above still reads the stand-in's getters.
  });

  it("folds the boot visit for the host the TAB WAS STORED ON, not the pref's fallback", () => {
    const tab = bootTab({ activeHost: "remote:gpu-box" });
    // The trap this pins: during construction the pref's accessor still reads
    // the LOCAL fallback — hydration lands on the next flush.
    expect(tab.enc()).toBe("local");

    const recency = freshTrail();
    expect(keys(recency())).toEqual(["remote:gpu-box"]);

    // And the hydration write does NOT pass the seat, so no later announcement
    // would have corrected a boot entry taken from the accessor: the trail the
    // ⌘⇧H toggle reads once the page has settled is the same one.
    expect(tab.enc()).toBe("remote:gpu-box");
    expect(keys(recency())).toEqual(["remote:gpu-box"]);
  });

  it("boots on local when the tab has nothing stored", () => {
    bootTab();
    expect(keys(freshTrail()())).toEqual(["local"]);
  });

  it("keeps the stored trail's own entry for the boot host rather than a second one", () => {
    const tab = bootTab({
      activeHost: "remote:gpu-box",
      trail: [visit("remote:gpu-box", 300), visit("local", 200)],
    });
    const recency = freshTrail();
    expect(recency()).toEqual([
      visit("remote:gpu-box", 300),
      visit("local", 200),
    ]);
    expect(tab.enc()).toBe("remote:gpu-box");
  });

  it("records every switch at the seat, newest first", () => {
    const tab = bootTab();
    const recency = freshTrail();
    // The boot host is the trail's first entry.
    expect(keys(recency())).toEqual(["local"]);

    tab.seat(GPU);
    flush();
    expect(keys(recency())).toEqual(["remote:gpu-box", "local"]);

    tab.seat(BUILDER);
    flush();
    expect(keys(recency())).toEqual([
      "remote:builder",
      "remote:gpu-box",
      "local",
    ]);

    // Switching back re-promotes rather than appending a duplicate.
    tab.seat(GPU);
    flush();
    expect(keys(recency())).toEqual([
      "remote:gpu-box",
      "remote:builder",
      "local",
    ]);
  });

  it("ignores a re-assertion of the host already at the head", () => {
    const tab = bootTab();
    const recency = freshTrail();
    tab.seat(GPU);
    flush();
    const before = recency();
    // A write that names the host you are already on is not a switch: the trail
    // keeps its identity, so nothing re-stamps, re-serializes, or recomputes.
    tab.seat({ kind: "remote", target: "gpu-box" });
    flush();
    expect(recency()).toBe(before);
  });

  it("stamps a switch made in the boot visit's own millisecond after it", () => {
    // A FAST HOST builds the trail and makes its first switch within one
    // millisecond. The boot visit is the trail's oldest entry, so every switch
    // after it must carry a strictly greater stamp — tied, ⌘⇧H's rank could
    // not tell the boot host from the host you switched to, and landed on
    // whichever painted first.
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const tab = bootTab();
      const recency = freshTrail();
      tab.seat(GPU);
      flush();
      tab.seat(BUILDER);
      flush();
      const stamps = recency().map((e) => e.switchedAt);
      expect(keys(recency())).toEqual([
        "remote:builder",
        "remote:gpu-box",
        "local",
      ]);
      expect(
        stamps.every((at, i) => i === 0 || (stamps[i - 1] ?? 0) > at),
        `stamps newest-first, strictly: ${stamps.join(" > ")}`,
      ).toBe(true);
    } finally {
      now.mockRestore();
    }
  });
});

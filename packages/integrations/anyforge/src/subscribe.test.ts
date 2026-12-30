/// <reference types="node" />

import type { Logger } from "@kolu/log";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import type { ForgeAdapter, PrGitContext, PrResolveCause } from "./adapter.ts";
import type { PrResult, PrUnavailableSourceBase } from "./schemas.ts";
import {
  createPrLookups,
  type PrLookups,
  type PrWatcher,
} from "./subscribe.ts";

/** A `Logger` whose methods are spies, so we can assert what was logged and
 *  that a throwing consumer was contained rather than escaping. */
function spyLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Stub adapter resolving to a fixed result. */
function stubAdapter(result: PrResult): ForgeAdapter {
  return { kind: "github", resolve: async () => result };
}

/** One call the adapter received: what was asked, why, when, and with which
 *  logger. */
interface Asked {
  readonly git: PrGitContext;
  readonly cause: PrResolveCause;
  readonly at: number;
  readonly log: Logger | undefined;
}

/** An adapter that records every call and answers at once. */
function recordingAdapter(
  answer: (git: PrGitContext) => PrResult = () => ({
    kind: "absent",
  }),
): { adapter: ForgeAdapter; asked: Asked[] } {
  const asked: Asked[] = [];
  return {
    asked,
    adapter: {
      kind: "github",
      resolve: async (git, cause, log) => {
        asked.push({ git, cause, at: Date.now(), log });
        return answer(git);
      },
    },
  };
}

/** An adapter that records every call and answers only when told to. */
function heldAdapter(): {
  adapter: ForgeAdapter;
  asked: Array<Asked & { finish: (pr: PrResult) => void }>;
} {
  const asked: Array<Asked & { finish: (pr: PrResult) => void }> = [];
  return {
    asked,
    adapter: {
      kind: "github",
      resolve: (git, cause, log) => {
        const { promise, resolve: finish } = Promise.withResolvers<PrResult>();
        asked.push({ git, cause, at: Date.now(), log, finish });
        return promise;
      },
    },
  };
}

function ctx(overrides: Partial<PrGitContext> = {}): PrGitContext {
  return {
    repoRoot: "/repo",
    ask: { kind: "checked-out", branch: "feature" },
    remoteUrl: null,
    ...overrides,
  };
}

function okPr(number: number, title = "t"): PrResult {
  return {
    kind: "ok",
    value: {
      number,
      title,
      url: "u",
      state: "open",
      checks: null,
      checkRuns: [],
      reviewDecision: null,
      mergeStateStatus: "UNKNOWN",
      headSha: null,
      isDraft: false,
      closedAt: null,
    },
  };
}

/** Let floated lookups settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("createPrLookups", () => {
  // Precise mock type: a bare `ReturnType<typeof vi.fn>` widens to the
  // `Procedure | Constructable` union (a construct signature), which doesn't
  // match `process.on`'s listener overload.
  let unhandled: Mock<(reason: unknown, promise: Promise<unknown>) => void>;
  /** Every watcher a test subscribes, stopped after it. */
  const watchers: Array<{ stop: () => void }> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
  });

  afterEach(() => {
    for (const w of watchers.splice(0)) w.stop();
    vi.useRealTimers();
    process.off("unhandledRejection", unhandled);
  });

  /** Subscribe and remember the watcher for teardown. */
  function watch<W extends { stop: () => void }>(w: W): W {
    watchers.push(w);
    return w;
  }

  describe("one watcher", () => {
    it("contains a throwing onChange instead of escaping as an unhandled rejection", async () => {
      // The resolve lands, then `emit` runs our `onChange` with it. We make
      // that callback throw — the shape of a metadata write blowing up — and
      // assert it is logged, not propagated.
      const log = spyLogger();
      let calls = 0;
      const watcher = watch(
        createPrLookups(stubAdapter({ kind: "absent" })).subscribe(() => {
          calls += 1;
          throw new Error("metadata write blew up");
        }, log),
      );

      watcher.setGit(ctx());
      await settle();

      expect(calls).toBeGreaterThan(0); // the throwing consumer ran
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.anything() }),
        "pr watcher: emit failed",
      );
      expect(unhandled).not.toHaveBeenCalled(); // nothing escaped
    });

    it("contains a throwing onChange on the synchronous pending emit after the watcher has left its initial pending state", async () => {
      // `setGit` emits `{ kind: "pending" }` synchronously on a context
      // change. Once an answer has moved the watcher off its initial pending
      // state, a later branch change re-emits pending through the consumer
      // inside `setGit`; a throw there must not escape into the caller.
      const log = spyLogger();
      let shouldThrow = false;
      const watcher = watch(
        createPrLookups(stubAdapter({ kind: "absent" })).subscribe(() => {
          if (shouldThrow) throw new Error("metadata write blew up");
        }, log),
      );

      watcher.setGit(ctx());
      await settle(); // the answer lands → no longer pending

      shouldThrow = true;
      expect(() =>
        watcher.setGit(
          ctx({ ask: { kind: "checked-out", branch: "other-branch" } }),
        ),
      ).not.toThrow();
      await settle();

      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.anything() }),
        "pr watcher: emit failed",
      );
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("drops a stale in-flight resolve when the branch switches mid-flight", async () => {
      // A resolve from branch A is slow; while it's pending the terminal
      // switches to branch B and B resolves first. A's late result must NOT
      // overwrite B's.
      const { adapter, asked } = heldAdapter();
      const seen: PrResult[] = [];
      const watcher = watch(
        createPrLookups(adapter).subscribe((pr) => seen.push(pr)),
      );

      watcher.setGit(ctx({ ask: { kind: "checked-out", branch: "A" } }));
      watcher.setGit(ctx({ ask: { kind: "checked-out", branch: "B" } }));
      await settle();
      const [askA, askB] = asked;

      askB?.finish(okPr(2, "B"));
      await settle();
      askA?.finish(okPr(1, "A"));
      await settle();

      const last = seen.at(-1);
      expect(last?.kind).toBe("ok");
      if (last?.kind === "ok") expect(last.value.number).toBe(2);
      expect(seen.some((pr) => pr.kind === "ok" && pr.value.number === 1)).toBe(
        false,
      );
    });

    it("drops a stale in-flight resolve when the terminal leaves the repo", async () => {
      // A resolve that was in flight when we left must NOT land afterward —
      // nothing would ever correct it.
      const { adapter, asked } = heldAdapter();
      const seen: PrResult[] = [];
      const watcher = watch(
        createPrLookups(adapter).subscribe((pr) => seen.push(pr)),
      );

      watcher.setGit(ctx());
      await settle();
      watcher.setGit(null);
      await settle();

      asked[0]?.finish(okPr(9, "stale"));
      await settle();

      expect(seen.some((p) => p.kind === "ok")).toBe(false);
    });

    it("re-resolves and re-emits pending on a remoteUrl-only change", async () => {
      // A `git remote set-url` changes only `remoteUrl`. An upstream
      // dispatcher routes to a forge by the remote's host, so this must ask
      // again, and say pending meanwhile.
      const { adapter, asked } = recordingAdapter();
      const seen: PrResult[] = [];
      const watcher = watch(
        createPrLookups(adapter).subscribe((pr) => seen.push(pr)),
      );

      watcher.setGit(ctx({ remoteUrl: "https://github.com/owner/repo.git" }));
      await settle();
      watcher.setGit(ctx({ remoteUrl: "https://codeberg.org/owner/repo.git" }));
      await settle();

      expect(asked.map((a) => a.git.remoteUrl)).toEqual([
        "https://github.com/owner/repo.git",
        "https://codeberg.org/owner/repo.git",
      ]);
      expect(seen).toEqual([
        { kind: "absent" },
        { kind: "pending" },
        { kind: "absent" },
      ]);
    });

    it("drops a stale in-flight resolve when the remote changes mid-flight", async () => {
      const { adapter, asked } = heldAdapter();
      const seen: PrResult[] = [];
      const watcher = watch(
        createPrLookups(adapter).subscribe((pr) => seen.push(pr)),
      );
      const remoteA = "https://github.com/owner/repo.git";
      const remoteB = "https://codeberg.org/owner/repo.git";

      watcher.setGit(ctx({ remoteUrl: remoteA }));
      watcher.setGit(ctx({ remoteUrl: remoteB }));
      await settle();
      const [askA, askB] = asked;

      askB?.finish(okPr(2, "B"));
      await settle();
      askA?.finish(okPr(1, "A"));
      await settle();

      const last = seen.at(-1);
      expect(last?.kind).toBe("ok");
      if (last?.kind === "ok") expect(last.value.number).toBe(2);
    });

    it("dedups an unchanged git context", async () => {
      const { adapter, asked } = recordingAdapter();
      const watcher = watch(createPrLookups(adapter).subscribe(() => {}));

      watcher.setGit(ctx());
      await settle();
      watcher.setGit(ctx()); // same repoRoot/branch/remote — a no-op
      await settle();

      expect(asked).toHaveLength(1);
    });

    it("asks again when the pull request asked about changes", async () => {
      const { adapter, asked } = recordingAdapter();
      const watcher = watch(createPrLookups(adapter).subscribe(() => {}));

      watcher.setGit(ctx());
      await settle();
      // Same repo and remote: only WHICH pull request is asked about moved.
      watcher.setGit(ctx({ ask: { kind: "number", number: 7 } }));
      await settle();

      expect(asked.map((a) => a.git.ask)).toEqual([
        { kind: "checked-out", branch: "feature" },
        { kind: "number", number: 7 },
      ]);
    });
  });

  describe("a shared line", () => {
    it("asks once for two watchers on one context, and both hear the answer", async () => {
      const { adapter, asked } = recordingAdapter(() => okPr(5));
      const lookups = createPrLookups(adapter);
      const first: PrResult[] = [];
      const second: PrResult[] = [];
      const a = watch(lookups.subscribe((pr) => first.push(pr)));
      const b = watch(lookups.subscribe((pr) => second.push(pr)));

      a.setGit(ctx());
      b.setGit(ctx());
      await settle();

      expect(asked).toHaveLength(1);
      expect(first).toEqual([okPr(5)]);
      expect(second).toEqual([okPr(5)]);
    });

    it("hands a joiner the line's answer at once, with no lookup and no pending frame", async () => {
      const { adapter, asked } = recordingAdapter((git) =>
        git.ask.kind === "checked-out" && git.ask.branch === "feature"
          ? okPr(5)
          : { kind: "absent" },
      );
      const lookups = createPrLookups(adapter);
      const a = watch(lookups.subscribe(() => {}));
      a.setGit(ctx());
      await settle();

      // The joiner starts on another branch, so it holds a non-pending
      // answer: a pending frame on the move would be visible.
      const seen: PrResult[] = [];
      const b = watch(lookups.subscribe((pr) => seen.push(pr)));
      b.setGit(ctx({ ask: { kind: "checked-out", branch: "other" } }));
      await settle();
      expect(seen).toEqual([{ kind: "absent" }]);
      const before = asked.length;

      b.setGit(ctx());
      expect(seen).toEqual([{ kind: "absent" }, okPr(5)]);
      await settle();
      expect(asked).toHaveLength(before);
    });

    it.each<[string, PrGitContext, PrGitContext]>([
      ["branch", ctx(), ctx({ ask: { kind: "checked-out", branch: "other" } })],
      ["folder", ctx(), ctx({ repoRoot: "/elsewhere" })],
      [
        "remote",
        ctx({ remoteUrl: "https://github.com/a/r.git" }),
        ctx({ remoteUrl: "https://github.com/b/r.git" }),
      ],
      [
        "pull request number",
        ctx({ ask: { kind: "number", number: 7 } }),
        ctx({ ask: { kind: "number", number: 8 } }),
      ],
    ])("keeps a different %s on a line of its own", async (_axis, one, two) => {
      const { adapter, asked } = recordingAdapter();
      const lookups = createPrLookups(adapter);
      watch(lookups.subscribe(() => {})).setGit(one);
      watch(lookups.subscribe(() => {})).setGit(two);
      await settle();

      expect(asked.map((a) => a.git)).toEqual([one, two]);
    });

    it("never shares between two lookups objects", async () => {
      const { adapter, asked } = recordingAdapter();
      watch(createPrLookups(adapter).subscribe(() => {})).setGit(ctx());
      watch(createPrLookups(adapter).subscribe(() => {})).setGit(ctx());
      await settle();

      expect(asked).toHaveLength(2);
    });

    it("rechecks once every 30 s however many watchers are on the line", async () => {
      const { adapter, asked } = recordingAdapter();
      const lookups = createPrLookups(adapter);
      watch(lookups.subscribe(() => {})).setGit(ctx());
      watch(lookups.subscribe(() => {})).setGit(ctx());
      await settle();

      await vi.advanceTimersByTimeAsync(30_000);

      expect(asked.map((a) => a.cause)).toEqual(["context", "poll"]);
    });

    it("runs exactly one more lookup after a refresh during a running one, and every listener hears both answers", async () => {
      const { adapter, asked } = heldAdapter();
      const lookups = createPrLookups(adapter);
      const first: PrResult[] = [];
      const second: PrResult[] = [];
      const a = watch(lookups.subscribe((pr) => first.push(pr)));
      const b = watch(lookups.subscribe((pr) => second.push(pr)));
      a.setGit(ctx());
      b.setGit(ctx());
      await settle();

      a.refresh();
      b.refresh();
      a.refresh();
      await settle();
      expect(asked).toHaveLength(1);

      asked[0]?.finish(okPr(1));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(asked.map((x) => x.cause)).toEqual(["context", "refresh"]);

      asked[1]?.finish(okPr(2));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(asked).toHaveLength(2);
      expect(first).toEqual([okPr(1), okPr(2)]);
      expect(second).toEqual([okPr(1), okPr(2)]);
    });

    it("holds refreshes inside 5 s of a finished lookup to one, and runs a refresh after 5 s of quiet at once", async () => {
      const { adapter, asked } = recordingAdapter();
      const start = Date.now();
      const w = watch(createPrLookups(adapter).subscribe(() => {}));
      w.setGit(ctx());
      await settle();

      for (const step of [500, 1_000, 1_000, 1_000, 1_000]) {
        await vi.advanceTimersByTimeAsync(step);
        w.refresh();
      }
      await settle();
      expect(asked).toHaveLength(1); // 4.5 s in: still held

      await vi.advanceTimersByTimeAsync(500);
      expect(asked.map((a) => [a.cause, a.at - start])).toEqual([
        ["context", 0],
        ["refresh", 5_000],
      ]);

      await vi.advanceTimersByTimeAsync(5_000);
      w.refresh();
      await settle();
      expect(asked.map((a) => [a.cause, a.at - start])).toEqual([
        ["context", 0],
        ["refresh", 5_000],
        ["refresh", 10_000],
      ]);
    });

    it("rechecks 30 s after the last lookup finished, so a refresh pushes the recheck back", async () => {
      const { adapter, asked } = recordingAdapter();
      const start = Date.now();
      const w = watch(createPrLookups(adapter).subscribe(() => {}));
      w.setGit(ctx());
      await settle();

      await vi.advanceTimersByTimeAsync(10_000);
      w.refresh();
      await vi.advanceTimersByTimeAsync(20_000); // 30 s in
      expect(asked.map((a) => a.cause)).toEqual(["context", "refresh"]);

      await vi.advanceTimersByTimeAsync(10_000); // 40 s in
      expect(asked.map((a) => [a.cause, a.at - start])).toEqual([
        ["context", 0],
        ["refresh", 10_000],
        ["poll", 40_000],
      ]);
    });

    it("closes the line when the last watcher leaves, and a returning watcher opens a fresh one", async () => {
      const { adapter, asked } = heldAdapter();
      const lookups = createPrLookups(adapter);
      const seen: PrResult[] = [];
      const a = watch(lookups.subscribe((pr) => seen.push(pr)));
      const b = watch(lookups.subscribe(() => {}));
      a.setGit(ctx());
      b.setGit(ctx());
      await settle();

      a.setGit(null);
      b.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toHaveLength(1);

      // The answer still in flight lands on a closed line: nobody hears it.
      asked[0]?.finish(okPr(3));
      await settle();
      expect(seen).toEqual([]);

      a.setGit(ctx());
      await settle();
      expect(asked.map((x) => x.cause)).toEqual(["context", "context"]);
      asked[1]?.finish(okPr(4));
      await settle();
      expect(seen).toEqual([okPr(4)]);
    });

    it("logs a throwing adapter once on the shared logger, keeps the last answer, and asks again at the next recheck", async () => {
      const log = spyLogger();
      let broken = false;
      const causes: PrResolveCause[] = [];
      const lookups = createPrLookups(
        {
          kind: "github",
          resolve: async (_git, cause) => {
            causes.push(cause);
            if (broken) throw new Error("adapter bug");
            return okPr(6);
          },
        },
        log,
      );
      const w = watch(lookups.subscribe(() => {}));
      w.setGit(ctx());
      await settle();

      broken = true;
      await vi.advanceTimersByTimeAsync(5_000);
      w.refresh();
      await settle();

      expect(log.error).toHaveBeenCalledTimes(1);
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          err: expect.anything(),
          repoRoot: "/repo",
          ask: { kind: "checked-out", branch: "feature" },
        }),
        "pr watcher: resolve threw",
      );
      expect(unhandled).not.toHaveBeenCalled();

      // The last answer stands: a joiner hears it at once.
      const joined: PrResult[] = [];
      watch(lookups.subscribe((pr) => joined.push(pr))).setGit(ctx());
      expect(joined).toEqual([okPr(6)]);

      broken = false;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(causes).toEqual(["context", "refresh", "poll"]);
    });

    it("hands the adapter the shared logger with the line's folder and ask", async () => {
      const log = spyLogger();
      const { adapter, asked } = recordingAdapter();
      watch(createPrLookups(adapter, log).subscribe(() => {})).setGit(ctx());
      await settle();

      asked[0]?.log?.warn({ code: "x" }, "adapter said");
      expect(log.warn).toHaveBeenCalledWith(
        {
          repoRoot: "/repo",
          ask: { kind: "checked-out", branch: "feature" },
          code: "x",
        },
        "adapter said",
      );
    });

    it("keeps delivering to a watcher when another on the same line throws", async () => {
      const log = spyLogger();
      const lookups = createPrLookups(stubAdapter(okPr(8)));
      const seen: PrResult[] = [];
      watch(
        lookups.subscribe(() => {
          throw new Error("metadata write blew up");
        }, log),
      ).setGit(ctx());
      watch(lookups.subscribe((pr) => seen.push(pr))).setGit(ctx());
      await settle();

      expect(seen).toEqual([okPr(8)]);
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.anything() }),
        "pr watcher: emit failed",
      );
      expect(unhandled).not.toHaveBeenCalled();
    });

    describe("rechecks are spread", () => {
      /** Open one line per branch, all in the same instant. */
      function openLines(
        lookups: PrLookups<PrUnavailableSourceBase>,
        count: number,
      ): PrWatcher[] {
        return Array.from({ length: count }, (_, i) => {
          const w = watch(lookups.subscribe(() => {}));
          w.setGit(ctx({ ask: { kind: "checked-out", branch: `b${i}` } }));
          return w;
        });
      }

      /** When each branch was rechecked, in clock order, from `start`. */
      function polls(asked: Asked[], start: number): Array<[string, number]> {
        return asked
          .filter((a) => a.cause === "poll")
          .map((a) => [
            a.git.ask.kind === "checked-out" ? a.git.ask.branch : "",
            a.at - start,
          ]);
      }

      it("starts the first rechecks of ten lines 3 s apart, all within 60 s, and keeps them apart with no added wait", async () => {
        const { adapter, asked } = recordingAdapter();
        const start = Date.now();
        openLines(createPrLookups(adapter), 10);
        await settle();

        await vi.advanceTimersByTimeAsync(59_000);
        const first = polls(asked, start);
        expect(first.map(([, at]) => at)).toEqual(
          Array.from({ length: 10 }, (_, i) => 30_000 + 3_000 * i),
        );
        expect(new Set(first.map(([branch]) => branch)).size).toBe(10);

        await vi.advanceTimersByTimeAsync(30_000); // 89 s in
        const second = polls(asked, start).slice(10);
        // Each line's next recheck is exactly 30 s after its last.
        expect(second).toEqual(
          first.map(([branch, at]) => [branch, at + 30_000]),
        );
      });

      it("rechecks one line alone every 30 s with no added wait", async () => {
        const { adapter, asked } = recordingAdapter();
        const start = Date.now();
        openLines(createPrLookups(adapter), 1);
        await settle();

        await vi.advanceTimersByTimeAsync(90_000);

        expect(polls(asked, start)).toEqual([
          ["b0", 30_000],
          ["b0", 60_000],
          ["b0", 90_000],
        ]);
      });

      it("spaces rechecks by the lines open now, so every remaining line is still rechecked within 60 s", async () => {
        const { adapter, asked } = recordingAdapter();
        const start = Date.now();
        const watchers = openLines(createPrLookups(adapter), 10);
        await settle();

        await vi.advanceTimersByTimeAsync(1_000);
        for (const [i, w] of watchers.entries()) if (i % 2 === 1) w.stop();
        await vi.advanceTimersByTimeAsync(58_000); // 59 s in

        expect(polls(asked, start)).toEqual([
          ["b0", 30_000],
          ["b2", 36_000],
          ["b4", 42_000],
          ["b6", 48_000],
          ["b8", 54_000],
        ]);
      });

      it("spaces the lines left by those open when their turn comes, so lines closing while due leave no gap behind", async () => {
        const { adapter, asked } = recordingAdapter();
        const start = Date.now();
        const watchers = openLines(createPrLookups(adapter), 10);
        await settle();

        // All ten come due at 30 s; b0 is rechecked at once. Then eight close.
        await vi.advanceTimersByTimeAsync(31_000);
        for (const [i, w] of watchers.entries()) if (i > 0 && i < 9) w.stop();
        await vi.advanceTimersByTimeAsync(28_000); // 59 s in

        // Two lines are open: the second is rechecked 30 s ÷ 2 after the first.
        expect(polls(asked, start)).toEqual([
          ["b0", 30_000],
          ["b9", 45_000],
        ]);
      });

      it("takes a line waiting its turn out when a refresh starts its lookup, and the line behind it is not delayed", async () => {
        const { adapter, asked } = recordingAdapter();
        const start = Date.now();
        const watchers = openLines(createPrLookups(adapter), 3);
        await settle();

        // Due together at 30 s, 10 s apart: b0 at 30, b1 at 40, b2 at 50.
        await vi.advanceTimersByTimeAsync(35_000);
        watchers[1]?.refresh(); // b1 is asked now, out of turn
        await vi.advanceTimersByTimeAsync(24_000); // 59 s in

        expect(polls(asked, start)).toEqual([
          ["b0", 30_000],
          ["b2", 40_000],
        ]);
        expect(
          asked.filter((a) => a.cause === "refresh").map((a) => a.at - start),
        ).toEqual([35_000]);
      });
    });

    it("tells the adapter why each lookup ran: opened, recheck, refresh — and a join asks nothing", async () => {
      const { adapter, asked } = recordingAdapter();
      const lookups = createPrLookups(adapter);
      const a = watch(lookups.subscribe(() => {}));
      a.setGit(ctx());
      await settle();
      watch(lookups.subscribe(() => {})).setGit(ctx());
      await settle();
      expect(asked.map((x) => x.cause)).toEqual(["context"]);

      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(5_000); // past the floor
      a.refresh();
      await settle();

      expect(asked.map((x) => x.cause)).toEqual(["context", "poll", "refresh"]);
    });
  });
});

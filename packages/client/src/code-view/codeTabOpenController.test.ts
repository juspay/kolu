import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Deferred, Effect } from "effect";
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
  OBSERVE,
} from "solid-js";
import { describe, expect, it, vi } from "vitest";

// The REAL right-panel selection writer is the landing this controller's
// `planResolved` reaches in the product (`CodeTab`'s `planOpenLanding` →
// the selection funnel's plan), and the write is the subject here — so it is
// driven, not spied.
// It needs the three singletons the panel reads: the wire's per-terminal
// report, the focused terminal, and the tile count.
const panel = vi.hoisted(() => ({
  activeId: null as string | null,
  setRightPanel: vi.fn(() => Effect.void),
}));

vi.mock("../wire", () => ({
  activePadiRpc: { chrome: { setRightPanel: panel.setRightPanel } },
  activeHost: () => "host-A",
  padiRpcOf: () => ({ chrome: { setRightPanel: panel.setRightPanel } }),
  updatePreferences: () => {},
  preferences: () => ({
    newTerminalCollapsed: false,
    rightPanel: { size: 0.25, codeTabTreeSize: 0.35 },
  }),
}));
vi.mock("../terminal/useTerminalStore", async () => {
  // Bound here: a `vi.mock` factory is hoisted above this file's imports.
  const { createSignal, flush } = await import("solid-js");
  const [activeId, setActiveId] = createSignal<string | null>(null);
  Object.defineProperty(panel, "activeId", {
    get: activeId,
    set: (value: string | null) => {
      setActiveId(() => value);
      flush();
    },
    configurable: true,
  });
  return {
    useTerminalStore: () => ({
      activeId,
      focusedTerminalId: activeId,
      getMetadata: () => undefined,
    }),
  };
});
vi.mock("../tile/useTileStore", () => ({
  useTileStore: () => ({ tileCount: () => (panel.activeId ? 1 : 0) }),
}));
vi.mock("solid-sonner", () => ({ toast: { error: () => {} } }));

import { useRightPanel } from "../right-panel/useRightPanel";
import { codeDoorCell } from "./codeDoor";
import {
  codeOwner,
  codeTabSelectionInventoryVerdict,
  type CodeTabOpenResolutionSource,
  type CodeTabOpenSnapshot,
  type CodeTabScope,
  createCodeTabOpenController,
  type OpenInCodeTabRequest,
} from "./codeTabOpenController";

const scope = (terminalId: string): CodeTabScope => ({
  host: { kind: "local" },
  owner: codeOwner("pane", terminalId),
  repoRoot: "/repo",
  mode: "browse",
});

const request = (terminalId: string): OpenInCodeTabRequest => ({
  scope: scope(terminalId),
  ref: { path: "new.ts", startLine: 1, endLine: 1 },
});

/** One microtask, then the settle pass. Every landing verb writes from
 *  `onSettled` (see `complete`), so a fresh read that answers on its own
 *  fiber lands in the flush the settle enqueued — which is a microtask away
 *  in the app and is taken here by hand. */
const tick = async (): Promise<void> => {
  await Promise.resolve();
  flush();
};

/** The `readFresh` seam takes a DESCRIPTION now, so a fixture that must be
 *  settled BY HAND parks on a `Deferred` instead of holding a `resolve`. The
 *  plain-value fixtures stay written as async bodies — a throw is the readable
 *  way to state "this read fails" — with `Effect.tryPromise` turning it into the
 *  error channel the controller reads. */
function asEffect<R>(
  fn: (request: OpenInCodeTabRequest, from: Snapshot) => Promise<R>,
): (
  request: OpenInCodeTabRequest,
  from: Snapshot,
) => Effect.Effect<R, unknown> {
  return (request, from) =>
    Effect.tryPromise({
      try: () => fn(request, from),
      // Pass the thrown value THROUGH: these fixtures state a failure by
      // throwing the exact error the assertion reads, and `tryPromise`'s default
      // wrap would hide it behind an `UnknownError`.
      catch: (e) => e,
    });
}

type Paths = readonly string[];
type Snapshot = CodeTabOpenSnapshot<Paths>;

function createHarness(options?: {
  snapshot?: Partial<Snapshot>;
  readFresh?: (
    request: OpenInCodeTabRequest,
    from: Snapshot,
  ) => Effect.Effect<Paths, unknown>;
}) {
  const req = request("t1");
  const [snapshot, setSnapshot] = createSignal<Snapshot>({
    request: req,
    scope: req.scope,
    inventoryScope: req.scope,
    paths: [],
    inventoryPending: false,
    includeIgnored: false,
    lister: "git",
    ...options?.snapshot,
  });
  const readFresh = vi.fn(options?.readFresh ?? asEffect(async () => []));
  // The landing is PLANNED: the controller asks for the write where it may
  // read, and runs it where it may not. The spy records the ask — which is
  // the landing, since the plan is taken for exactly the request it lands.
  const onResolved = vi.fn();
  const planResolved = (
    request: OpenInCodeTabRequest,
    resolved: string,
    source: CodeTabOpenResolutionSource,
  ): (() => void) => {
    onResolved(request, resolved, source);
    return () => {};
  };
  const onNotFound = vi.fn();
  const onError = vi.fn();
  const dispose = createRoot((dispose) => {
    createCodeTabOpenController<Paths, string>({
      snapshot,
      seat: () => {},
      resolve: (_request, paths) =>
        paths.includes("new.ts") ? "new.ts" : null,
      readFresh,
      planResolved,
      onNotFound,
      onError,
    });
    return dispose;
  });
  return {
    req,
    readFresh,
    onResolved,
    onNotFound,
    onError,
    patchSnapshot: (patch: Partial<Snapshot>) =>
      setSnapshot((current) => ({ ...current, ...patch })),
    dispose,
  };
}

describe("createCodeTabOpenController", () => {
  it("labels retained and fresh resolutions", async () => {
    const retained = createHarness({ snapshot: { paths: ["new.ts"] } });
    await tick();
    expect(retained.onResolved).toHaveBeenCalledWith(
      retained.req,
      "new.ts",
      "inventory",
    );
    retained.dispose();

    const fresh = createHarness({
      readFresh: asEffect(async () => ["new.ts"]),
    });
    await tick();
    await tick();
    expect(fresh.onResolved).toHaveBeenCalledWith(fresh.req, "new.ts", "fresh");
    fresh.dispose();
  });

  it("lands a fresh read that answers at once, without subscribing the landing to the snapshot", async () => {
    // A read whose description needs no suspension (a cached or in-process
    // listing) lands INSIDE the effect phase that forked it — a strict-read
    // window. The currency check reads the snapshot there, as a point-in-time
    // fact; read reactively it would raise STRICT_READ_UNTRACKED and, worse,
    // claim a dependency for a computation that has already run.
    const h = createHarness({
      readFresh: () => Effect.succeed(["new.ts"] as Paths),
    });
    await tick();
    expect(h.onResolved).toHaveBeenCalledWith(h.req, "new.ts", "fresh");
    h.dispose();
  });

  it("waits through null and mismatched scope, then resolves on the owner", async () => {
    const h = createHarness({ snapshot: { scope: null } });
    await tick();
    expect(h.readFresh).not.toHaveBeenCalled();

    h.patchSnapshot({ scope: scope("t2") });
    await tick();
    expect(h.readFresh).not.toHaveBeenCalled();
    expect(h.onNotFound).not.toHaveBeenCalled();

    h.patchSnapshot({ scope: h.req.scope, paths: ["new.ts"] });
    await tick();
    expect(h.onResolved).toHaveBeenCalledOnce();
    expect(h.onResolved).toHaveBeenCalledWith(h.req, "new.ts", "inventory");
    h.dispose();
  });

  it("resolves a retained inventory hit without a fresh read", async () => {
    const h = createHarness({ snapshot: { paths: ["new.ts"] } });
    await tick();
    expect(h.onResolved).toHaveBeenCalledOnce();
    expect(h.readFresh).not.toHaveBeenCalled();
    h.dispose();
  });

  it("does not resolve retained paths stamped for another owner", async () => {
    const h = createHarness({
      snapshot: {
        inventoryScope: scope("t2"),
        paths: ["new.ts"],
      },
      readFresh: asEffect(async () => []),
    });
    await tick();
    await tick();
    expect(h.readFresh).toHaveBeenCalledOnce();
    expect(h.onResolved).not.toHaveBeenCalled();
    expect(h.onNotFound).toHaveBeenCalledOnce();
    h.dispose();
  });

  it("resolves a retained miss from the fresh inventory", async () => {
    const h = createHarness({ readFresh: asEffect(async () => ["new.ts"]) });
    await tick();
    await tick();
    expect(h.readFresh).toHaveBeenCalledOnce();
    expect(h.onResolved).toHaveBeenCalledOnce();
    expect(h.onNotFound).not.toHaveBeenCalled();
    h.dispose();
  });

  it("consumes a confirmed fresh miss as not found", async () => {
    const h = createHarness({ readFresh: asEffect(async () => []) });
    await tick();
    await tick();
    expect(h.onNotFound).toHaveBeenCalledOnce();
    expect(h.onResolved).not.toHaveBeenCalled();
    h.dispose();
  });

  it("consumes a current fresh-read error exactly once", async () => {
    const failure = new Error("fresh inventory failed");
    const h = createHarness({
      readFresh: asEffect(async () => {
        throw failure;
      }),
    });
    await tick();
    await tick();
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledWith(h.req, failure);

    h.patchSnapshot({ paths: ["new.ts"] });
    await tick();
    expect(h.onResolved).not.toHaveBeenCalled();
    h.dispose();
  });

  it("waits for the retained inventory before starting a fresh read", async () => {
    const h = createHarness({ snapshot: { inventoryPending: true } });
    await tick();
    expect(h.readFresh).not.toHaveBeenCalled();

    h.patchSnapshot({ inventoryPending: false });
    await tick();
    expect(h.readFresh).toHaveBeenCalledOnce();
    h.dispose();
  });

  it("retires a late fresh read when the owning terminal changes", async () => {
    const req = request("t1");
    const [currentScope, setCurrentScope] = createSignal<CodeTabScope | null>(
      req.scope,
    );
    const onResolved = vi.fn();
    const gate = Deferred.makeUnsafe<readonly string[]>();

    const dispose = createRoot((dispose) => {
      createCodeTabOpenController<readonly string[], string>({
        snapshot: (): CodeTabOpenSnapshot<readonly string[]> => ({
          request: req,
          scope: currentScope(),
          inventoryScope: req.scope,
          paths: [],
          inventoryPending: false,
          includeIgnored: false,
          lister: "git",
        }),
        seat: () => {},
        resolve: (_request, paths) =>
          paths.includes("new.ts") ? "new.ts" : null,
        readFresh: () => Deferred.await(gate),
        planResolved: (request, resolved, source) => {
          onResolved(request, resolved, source);
          return () => {};
        },
        onNotFound: vi.fn(),
        onError: vi.fn(),
      });
      return dispose;
    });

    await tick();
    setCurrentScope(scope("t2"));
    await tick();

    // The retirement is asserted on the OUTCOME, not on an abort flag: the read
    // carries no cancellation token any more (a padi call takes none under
    // Effect, D10/#18), so what must hold is that a late answer owns nothing.
    Deferred.doneUnsafe(gate, Effect.succeed(["new.ts"]));
    await tick();
    expect(onResolved).not.toHaveBeenCalled();
    dispose();
  });

  it("makes ignored-file policy part of the fresh attempt identity", async () => {
    const req = request("t1");
    const [includeIgnored, setIncludeIgnored] = createSignal(false);
    const reads: Array<{
      includeIgnored: boolean;
      settle: (paths: readonly string[]) => void;
    }> = [];
    const onResolved = vi.fn();

    const dispose = createRoot((dispose) => {
      createCodeTabOpenController<readonly string[], string>({
        snapshot: () => ({
          request: req,
          scope: req.scope,
          inventoryScope: req.scope,
          paths: [],
          inventoryPending: false,
          includeIgnored: includeIgnored(),
          lister: "git",
        }),
        seat: () => {},
        resolve: (_request, paths) =>
          paths.includes("new.ts") ? "new.ts" : null,
        readFresh: (_request, from) => {
          const gate = Deferred.makeUnsafe<readonly string[]>();
          reads.push({
            includeIgnored: from.includeIgnored,
            settle: (paths) => {
              Deferred.doneUnsafe(gate, Effect.succeed(paths));
            },
          });
          return Deferred.await(gate);
        },
        planResolved: (request, resolved, source) => {
          onResolved(request, resolved, source);
          return () => {};
        },
        onNotFound: vi.fn(),
        onError: vi.fn(),
      });
      return dispose;
    });

    await tick();
    expect(reads.map((read) => read.includeIgnored)).toEqual([false]);

    setIncludeIgnored(true);
    await tick();
    expect(reads.map((read) => read.includeIgnored)).toEqual([false, true]);

    reads[0]?.settle(["new.ts"]);
    await tick();
    expect(onResolved).not.toHaveBeenCalled();

    reads[1]?.settle(["new.ts"]);
    await tick();
    expect(onResolved).toHaveBeenCalledOnce();
    dispose();
  });

  it("takes the front door's seat once settled and vacates it on disposal", () => {
    const req = request("t1");
    // Every seat call in order: a function is "took", `null` is "vacated".
    const seated: Array<"took" | "vacated"> = [];
    const dispose = createRoot((dispose) => {
      createCodeTabOpenController<readonly string[], string>({
        snapshot: (): CodeTabOpenSnapshot<readonly string[]> => ({
          request: null,
          scope: req.scope,
          inventoryScope: req.scope,
          paths: [],
          inventoryPending: false,
          includeIgnored: false,
          lister: "git",
        }),
        seat: (lander) => seated.push(lander === null ? "vacated" : "took"),
        resolve: () => null,
        readFresh: () => Effect.succeed([]),
        planResolved: () => () => {},
        onNotFound: vi.fn(),
        onError: vi.fn(),
      });
      return dispose;
    });
    // The seat belongs to a view that has settled: the controller's body has
    // run, and nothing has been seated yet.
    expect(seated, "before the settle").toEqual([]);
    flush();
    expect(seated, "after the settle").toEqual(["took"]);

    // And the teardown vacates exactly once, after it was taken.
    dispose();
    flush();
    expect(seated, "through the disposal").toEqual(["took", "vacated"]);
    expect(takeSolidDiagnostics()).toEqual([]);
  });

  it("leaves nothing seated when the view goes before it ever settles", () => {
    const req = request("t1");
    // The door's seat, as the product holds it: one slot, and "leaked" is a
    // lander still in it after the view is gone.
    let lander: unknown = null;
    const dispose = createRoot((dispose) => {
      createCodeTabOpenController<readonly string[], string>({
        snapshot: (): CodeTabOpenSnapshot<readonly string[]> => ({
          request: null,
          scope: req.scope,
          inventoryScope: req.scope,
          paths: [],
          inventoryPending: false,
          includeIgnored: false,
          lister: "git",
        }),
        seat: (next) => {
          lander = next;
        },
        resolve: () => null,
        readFresh: () => Effect.succeed([]),
        planResolved: () => () => {},
        onNotFound: vi.fn(),
        onError: vi.fn(),
      });
      return dispose;
    });

    // Disposed INSIDE the window the settle has not reached: the setup and its
    // teardown are one act, so neither half ran and the slot is empty.
    dispose();
    flush();
    expect(lander, "nothing was seated").toBeNull();
    expect(takeSolidDiagnostics()).toEqual([]);
  });
});

/** WHERE THE LANDING IS WRITTEN, over the real selection writer.
 *
 *  The controller's compute reads the retained inventory, the scope and the
 *  mode; its landing writes the pane's selection, which is one of the roots
 *  those facts are keyed on. So a reader that takes BOTH — the Code tab's
 *  per-mode frame, the browse query's input — runs twice for one open when
 *  the landing is written from the controller's effect: once against the
 *  request it is answering, and again after the answer lands.
 *
 *  An open the view can answer off the inventory it already holds is not
 *  that: the door runs the controller's landing from the handler that
 *  raises the request (`codeDoor.ts`'s cell), so the request and its answer
 *  are ONE batch and the reader runs ONCE. These count that reader's runs
 *  over five opens, and assert the judge is EMPTY, advisories included. */
describe("createCodeTabOpenController — the landing writes at the cause", () => {
  const PICKS = ["one.ts", "two.ts", "three.ts", "four.ts", "five.ts"];

  /** The REAL reader's runs, by the name the memo is given below. */
  const runs = new Map<string, number>();
  if (OBSERVE === undefined)
    throw new Error("this file needs Solid's development build");
  OBSERVE.records.subscribe("rerun", (event) => {
    runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
  });

  /** A pane with a standing pick, a door of its own, and a reader of both
   *  the request root and the selection leaf the landing writes — the
   *  victim, the shape of `CodeTab`'s `selectedRange`. The inventory already
   *  holds every file these opens ask for, which is what a repo slot the
   *  view has listed looks like. */
  const pane = (tile: string) => {
    panel.activeId = tile;
    const rp = useRightPanel();
    rp.code.planSelectedFile("browse", "seed.ts")();
    flush();
    const paneScope: CodeTabScope = {
      host: { kind: "local" },
      owner: codeOwner("pane", tile),
      repoRoot: "/repo",
      mode: "browse",
    };
    const cell = codeDoorCell();
    const snapshot = (): Snapshot => ({
      request: cell.pending(),
      scope: paneScope,
      inventoryScope: paneScope,
      paths: ["seed.ts", ...PICKS],
      inventoryPending: false,
      includeIgnored: false,
      lister: "git",
    });
    /** THE GESTURE: a click on a file link in this pane, which raises the
     *  request on this pane's door (`openInCodeTab.ts`). */
    const open = (path: string) => {
      cell.raise({
        scope: paneScope,
        ref: { path, startLine: 1, endLine: 1 },
      });
      flush();
    };
    const watch = () =>
      createEffect(
        createMemo(
          () =>
            `${snapshot().request?.ref.path}|${rp.code.selectedFile("browse")}`,
          { name: "shownFrame" },
        ),
        () => {},
        { name: "paintShownFrame" },
      );
    return { rp, snapshot, seat: cell.seat, open, watch };
  };

  it("lands an inventory open in the gesture's own frame", () => {
    const { rp, snapshot, seat, open, watch } = pane("open-at-cause-tile");
    const dispose = createRoot((dispose) => {
      watch();
      createCodeTabOpenController<Paths, string>({
        snapshot,
        seat,
        resolve: (request, paths) =>
          paths.includes(request.ref.path) ? request.ref.path : null,
        readFresh: asEffect(async () => []),
        // The product's landing: `CodeTab`'s `planOpenLanding` → the funnel's
        // plan → the right panel's per-key selection write. Every read is
        // made here, where the controller asks; the write is what comes back.
        planResolved: (_request, resolved) =>
          rp.code.planSelectedFile("browse", resolved),
        onNotFound: () => {},
        onError: () => {},
      });
      return dispose;
    });
    flush();
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    const frames: number[] = [];
    let seen = runs.get("shownFrame") ?? 0;

    for (const path of PICKS) {
      open(path);
      // The pane shows it already: the landing ran in the handler.
      expect(rp.code.selectedFile("browse")).toBe(path);
      const now = runs.get("shownFrame") ?? 0;
      frames.push(now - seen);
      seen = now;
    }

    // ONE run of the real reader per open, and nothing for the judge to
    // say: no relay, no deferral.
    expect(frames).toEqual([1, 1, 1, 1, 1]);
    expect(takeSolidDiagnostics()).toEqual([]);
    dispose();
  });

  it("tears when the same landing is written from an effect's arm", () => {
    // THE CONTROL, so the case above cannot become a sleeping detector: the
    // same five opens and the same victim, with the landing PLANNED and
    // written inside one effect's apply arm instead of at the cause.
    const { rp, snapshot, open, watch } = pane("open-inline-tile");
    const dispose = createRoot((dispose) => {
      watch();
      createEffect(
        snapshot,
        (current) => {
          const path = current.request?.ref.path;
          if (path !== undefined && current.paths.includes(path))
            rp.code.planSelectedFile("browse", path)();
        },
        { name: "inlinedLanding" },
      );
      return dispose;
    });
    flush();
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    const frames: number[] = [];
    let seen = runs.get("shownFrame") ?? 0;

    for (const path of PICKS) {
      open(path);
      const now = runs.get("shownFrame") ?? 0;
      frames.push(now - seen);
      seen = now;
    }

    expect(rp.code.selectedFile("browse")).toBe("five.ts");
    // TWO runs per open, and the judge says why.
    expect(frames).toEqual([2, 2, 2, 2, 2]);
    // THE WHOLE FRAME: the inlined landing raises relay tears and nothing
    // else.
    const events = takeSolidDiagnostics();
    expect([
      ...new Set(events.map((event) => `[${event.severity}] ${event.code}`)),
    ]).toEqual(["[info] EFFECT_RELAY_TEAR", "[warn] EFFECT_RELAY_TEAR"]);
    const tears = events.filter((event) => event.code === "EFFECT_RELAY_TEAR");
    expect(tears.length).toBeGreaterThan(0);
    dispose();
  });

  // THE THIRD PHASE: the fresh read's own fibre. A read that answers without
  // suspending lands on the stack that forked it — inside the effect phase —
  // so the landing it runs may read nothing reactive either. The plan is
  // taken there, by the fibre, which is what this drives: three opens the
  // retained inventory cannot answer, each resolved by a synchronous fresh
  // read, with the REAL panel writer behind the landing and the drain
  // asserted empty.
  it("lands a fresh read's answer with nothing read in the effect phase", async () => {
    const { rp, snapshot, seat, open, watch } = pane("open-fresh-tile");
    const dispose = createRoot((dispose) => {
      watch();
      createCodeTabOpenController<Paths, string>({
        snapshot,
        seat,
        // The retained inventory never holds the asked-for path, so every
        // open goes to the fresh read.
        resolve: (request, paths) =>
          paths.includes(request.ref.path) ? request.ref.path : null,
        readFresh: asEffect(async (request) => [request.ref.path]),
        planResolved: (_request, resolved) =>
          rp.code.planSelectedFile("browse", resolved),
        onNotFound: () => {},
        onError: () => {},
      });
      return dispose;
    });
    flush();
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);

    for (const path of ["fresh-1.ts", "fresh-2.ts", "fresh-3.ts"]) {
      open(path);
      await tick();
      flush();
      expect(rp.code.selectedFile("browse")).toBe(path);
      expect(takeSolidDiagnostics()).toEqual([]);
    }
    dispose();
  });
});

describe("codeTabSelectionInventoryVerdict", () => {
  it("pins a freshly resolved path until the retained inventory catches up", () => {
    expect(
      codeTabSelectionInventoryVerdict("new.ts", false, [], "new.ts"),
    ).toBe("keep");
    expect(
      codeTabSelectionInventoryVerdict("new.ts", false, ["new.ts"], "new.ts"),
    ).toBe("confirm-fresh");
    expect(codeTabSelectionInventoryVerdict("new.ts", false, [], null)).toBe(
      "clear",
    );
  });

  it("keeps any selection while its inventory is pending", () => {
    expect(codeTabSelectionInventoryVerdict("old.ts", true, [], null)).toBe(
      "keep",
    );
  });
});

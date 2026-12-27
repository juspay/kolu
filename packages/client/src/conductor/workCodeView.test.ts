/** A WORK'S CODE VIEW IN THE BROWSER — written first, reported after. A file
 *  click moves the view at once and the whole view is reported behind it; a
 *  report kolu refuses says so in one toast, however many clicks it refuses;
 *  and a work that goes takes this browser's view and history with it. */

import { Effect } from "effect";
import { ConductorRefused } from "kolu-common/conductorErrors";
import type { WorkCodeView } from "kolu-common/works";
import type { WorkId } from "kolu-work";
import { createEffect, createMemo, createRoot, flush, OBSERVE } from "solid-js";
import type { CodeViewState } from "../code-view/codeViewState";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  reports: [] as Array<{
    input: { work: string; view: WorkCodeView };
    shownWhenReported: string | null;
  }>,
  refuse: false,
  shown: (): string | null => null,
  toastError: vi.fn(),
  /** The works mirror's keys, driven by a test. */
  setWorks: (_ids: string[]): void => {},
}));

vi.mock("../wire", async () => {
  // The factory runs before this file's own imports are bound.
  const { createSignal } = await import("solid-js");
  const [works, setWorks] = createSignal<string[]>([]);
  h.setWorks = setWorks;
  return {
    app: {
      collections: {
        workCodeViews: {
          use: () => ({ keys: () => [], byKey: () => undefined }),
        },
        works: {
          use: () => ({
            keys: works,
            byKey: (id: string) => () => ({ title: id }),
          }),
        },
      },
      procedures: {
        conductor: {
          setWorkCodeView: (input: { work: string; view: WorkCodeView }) =>
            // A REPORT IS A WIRE HOP: it reaches kolu-server a tick after the
            // click, by which time the frame the click landed in has been
            // drawn — so what this records is what the browser SHOWS as it
            // reports, which is the whole of "moved first, reported after".
            Effect.andThen(Effect.yieldNow, () =>
              Effect.suspend(() => {
                h.reports.push({ input, shownWhenReported: h.shown() });
                return h.refuse
                  ? Effect.fail(new ConductorRefused({ why: "no such work" }))
                  : Effect.void;
              }),
            ),
        },
      },
    },
  };
});
vi.mock("solid-sonner", () => ({ toast: { error: h.toastError } }));

import { workCodeState } from "./workCodeView";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const letGo: Array<() => void> = [];

/** The state AS A VIEW HOLDS IT — under an owner, because it keeps an effect
 *  on the work's view, and let go of when the test ends, as the view is when
 *  it closes. */
const stateFor = (work: WorkId): CodeViewState =>
  createRoot((dispose) => {
    letGo.push(dispose);
    return workCodeState(work, () => "git");
  });

beforeEach(() => {
  h.reports = [];
  h.refuse = false;
  h.toastError.mockClear();
});

afterEach(() => {
  for (const dispose of letGo.splice(0)) dispose();
});

/** How wide a named scope stood after its last run — `depCount` off the
 *  engine's own records, the count of SUBSCRIPTIONS it holds. */
const widthOf = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
for (const record of ["create", "rerun"] as const)
  OBSERVE.records.subscribe(record, (event) => {
    widthOf.set(event.nodeName, event.depCount);
  });

describe("a work's Code view in the browser", () => {
  // THE WORK'S PICK IN ONE MODE IS ONE SOURCE TO WHOEVER READS IT, as the
  // Right panel's is for a pane: worked out in the reader's scope, every ask
  // walked this browser's views, the served view and the selection map there.
  it("costs a reader of one mode's pick one subscription however often it asks", async () => {
    const state = stateFor("w-width" as WorkId);
    let seen: string | null | undefined;
    const dispose = createRoot((letGoProbe) => {
      const probe = createMemo(
        () => {
          state.selectedFile("browse");
          state.selectedFile("browse");
          return state.selectedFile("browse");
        },
        { name: "workPickProbe" },
      );
      createEffect(probe, (pick) => {
        seen = pick;
      });
      // Another reader of the same pick, subscribing after the probe did.
      createEffect(
        () => state.selectedFile("browse"),
        () => {},
      );
      return letGoProbe;
    });
    try {
      flush();
      expect(widthOf.get("workPickProbe")).toBe(1);
      expect(seen).toBeNull();

      // The pick moves, twice: the probe follows and is no wider.
      state.planSelectedFile("browse", "notes.md")();
      flush();
      expect(seen).toBe("notes.md");
      state.planSelectedFile("browse", "plan.md")();
      flush();
      expect(seen).toBe("plan.md");
      expect(widthOf.get("workPickProbe")).toBe(1);
      expect(takeSolidDiagnostics()).toEqual([]);
    } finally {
      dispose();
      // The two reports ride a tick behind their writes: let them land here.
      await settle();
    }
  });

  it("moves at once, then reports the whole view", async () => {
    const state = stateFor("w-moves" as WorkId);
    h.shown = () => state.selectedFile("browse");

    state.planSelectedFile("browse", "notes.md")();
    // A store write is not on screen until the frame it lands in — the frame
    // a person's click is drawn in.
    flush();
    expect(state.selectedFile("browse")).toBe("notes.md");
    await settle();
    expect(h.reports).toEqual([
      {
        input: {
          work: "w-moves",
          view: {
            codeMode: "browse",
            selectedFileByMode: { browse: "notes.md" },
          },
        },
        // The report went out with the view ALREADY moved.
        shownWhenReported: "notes.md",
      },
    ]);
  });

  it("writes the picked mode's leaf and leaves the other mode's alone", async () => {
    // A WORK THAT ALREADY HAS A RECORD, picked in two modes: the shape the
    // store's immutable-update detector answers on (two leaves written, one
    // of them unchanged). A single-mode fixture cannot reach it however many
    // times it writes, which is how a whole-container `Object.assign` lived
    // in this writer while the Right panel's was already per-key. The work id
    // is fresh because the module's store — and the detector's per-path
    // census — are shared across this file.
    const state = stateFor("w-leaf" as WorkId);

    state.planSelectedFile("local", "x.ts")();
    flush();
    state.planSelectedFile("browse", "y.ts")();
    flush();

    await settle();
    await settle();
    expect(state.selectedFile("local")).toBe("x.ts");
    expect(state.selectedFile("browse")).toBe("y.ts");
    expect(takeSolidDiagnostics()).toEqual([]);
  });

  it("says a refused report in one toast, however many clicks it refuses", async () => {
    h.refuse = true;
    const state = stateFor("w-refused" as WorkId);

    state.planSelectedFile("browse", "a.md")();
    state.planSelectedFile("browse", "b.md")();
    await settle();

    // The view still says what the person picked.
    expect(state.selectedFile("browse")).toBe("b.md");
    expect(h.toastError).toHaveBeenCalledTimes(2);
    // ONE toast: both refusals name the same toast, so the second replaces
    // the first rather than stacking beside it.
    const [first, second] = h.toastError.mock.calls.map(([, opts]) => opts);
    expect(first).toHaveProperty("id");
    expect(second).toEqual(first);
    expect(h.toastError.mock.calls[0]?.[0]).toContain("no such work");
  });

  it("reports nothing for a click that changes nothing", async () => {
    const state = stateFor("w-same" as WorkId);
    state.setCodeMode("local");
    await settle();
    const reports = h.reports.length;

    state.setCodeMode("local");
    await settle();

    expect(h.reports).toHaveLength(reports);
  });

  it("reports both of two changes made in one turn", async () => {
    // A MODE CHANGE AND A FILE PICK, no frame between: the second report is
    // the whole view, so it must carry the first change too.
    const state = stateFor("w-compose" as WorkId);

    state.setCodeMode("local");
    state.planSelectedFile("local", "x.ts")();
    flush();
    await settle();

    expect(h.reports.at(-1)?.input).toEqual({
      work: "w-compose",
      view: { codeMode: "local", selectedFileByMode: { local: "x.ts" } },
    });
  });

  it("lets go of a work's view and history when the work goes", async () => {
    const work = "branch:local/%2Fsrv%2Fcode%2Fkestrel/export" as WorkId;
    h.setWorks([work]);
    const state = stateFor(work);
    await settle();
    state.planSelectedFile("browse", "notes.md")();
    state.planNavigation({ mode: "browse", path: "a.md" })();
    state.planNavigation({ mode: "browse", path: "notes.md" })();
    flush();
    expect(state.canNavigateBack()).toBe(true);

    // Declined, or off the finished list: kolu-server has dropped its view.
    h.setWorks([]);
    await settle();

    // The same branch opened again reads where a fresh view stands.
    const again = stateFor(work);
    expect(again.selectedFile("browse")).toBeNull();
    expect(again.canNavigateBack()).toBe(false);
  });

  /** THE VIEW IS KEPT IN STEP WITH THE WORKS, IN THE STORE'S OWN DERIVE.
   *  The reader counted is the real one — the selection the Code view
   *  draws — over three moves of the works list. */
  it("wakes the view's reader once per move of the works list", async () => {
    const work = "branch:local/%2Fsrv%2Fcode%2Fkestrel/one" as WorkId;
    h.setWorks([work]);
    const state = stateFor(work);
    await settle();
    state.planSelectedFile("browse", "notes.md")();
    flush();

    const seen: Array<string | null> = [];
    const stop = createRoot((dispose) => {
      createEffect(
        () => state.selectedFile("browse"),
        (file) => {
          seen.push(file);
        },
      );
      return dispose;
    });
    flush();
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    expect(seen, "what the view shows now").toEqual(["notes.md"]);

    // CHANGE 1 — another work joins: this one's view is untouched, and
    // nothing wakes for it.
    h.setWorks([work, "branch:local/%2Fsrv%2Fcode%2Fkestrel/two" as WorkId]);
    await settle();
    expect(seen, "a work joining is not this work's business").toEqual([
      "notes.md",
    ]);

    // CHANGE 2 — this work goes: its view goes with it, in one pass.
    h.setWorks([]);
    await settle();
    expect(seen, "the view went with the work").toEqual(["notes.md", null]);

    // CHANGE 3 — the same branch is opened again: a fresh view, no wake.
    h.setWorks([work]);
    await settle();
    expect(seen, "nothing came back").toEqual(["notes.md", null]);
    expect(
      takeSolidDiagnostics().map(
        (event) => `[${event.severity ?? "none"}] ${event.code}`,
      ),
      "three moves of the works list",
    ).toEqual([]);
    stop();
  });

  /** A WORK THAT WAS ONLY BROWSED STILL TAKES ITS STACK WITH IT. Letting go
   *  of a departed work's back/forward is an ACT, so it is the effect over
   *  the membership that does it, not the store's derive: a work whose pane
   *  never wrote a view has no entry in that store at all, so a derive
   *  looping over the store's own keys never reaches it and its stack would
   *  outlive it — and come back under the same branch id. A work still on
   *  the list keeps its stack through the same move. */
  it("lets go of a browsed-only work's stack, and keeps a standing work's", async () => {
    const gone = "branch:local/%2Fsrv%2Fcode%2Fkestrel/gone" as WorkId;
    const stays = "branch:local/%2Fsrv%2Fcode%2Fkestrel/stays" as WorkId;
    h.setWorks([gone, stays]);
    const goneState = stateFor(gone);
    const staysState = stateFor(stays);
    await settle();

    // BROWSED ONLY: navigation moves the stack and writes no view, so
    // neither work has an entry in the view store.
    for (const [state, file] of [
      [goneState, "one.md"],
      [staysState, "two.md"],
    ] as const) {
      state.planNavigation({ mode: "browse", path: "a.md" })();
      state.planNavigation({ mode: "browse", path: file })();
    }
    flush();
    expect(goneState.canNavigateBack()).toBe(true);
    expect(staysState.canNavigateBack()).toBe(true);
    expect(goneState.selectedFile("browse"), "no view was written").toBeNull();

    // One work leaves the list; the other does not move.
    h.setWorks([stays]);
    await settle();

    expect(stateFor(gone).canNavigateBack(), "the departed stack").toBe(false);
    expect(staysState.canNavigateBack(), "the standing stack").toBe(true);
    expect(
      takeSolidDiagnostics().map(
        (event) => `[${event.severity}] ${event.code} ${event.message}`,
      ),
    ).toEqual([]);
  });
});

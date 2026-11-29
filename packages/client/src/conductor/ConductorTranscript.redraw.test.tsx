// @vitest-environment happy-dom
/**
 * OPENING A FILE FROM THE PROSE MOVES THE TRANSCRIPT ONCE.
 *
 * Opening the reader writes ONE fact (`reader/useReader.ts`'s target) and two
 * things read it in the same flush: the pane's `chatShown` (a phone puts the
 * conversation aside behind a file — `conductorFrame.ts`), which is a
 * dependency of the transcript's follow effect; and every file link in the
 * prose, which reads it to say whether it is the open one. The second of
 * those rewrites the prose's HTML, and `@kolu/solid-markdown` reports that
 * rewrite from a USER effect.
 *
 * THE REPORT ANSWERS IT WITH DOM WORK, where the rewrite happens: it raises
 * a plain flag, and the transcript's `MutationObserver` drains that flag at
 * the browser's own mutation checkpoint — ONE placement for the whole batch,
 * however many rows the gesture rewrote. No counter, so the follow effect is
 * not woken by a redraw at all — which is what these count: the gesture's
 * own changes move it once each, and a redraw moves it not at all.
 *
 * So the package runs FOR REAL here: the write under judgement is the one the
 * package's effect makes, and a scripted `Markdown` is a different write. The
 * prose is one paragraph with one code span — no list and no raw HTML — which
 * is what DOMPurify renders faithfully under happy-dom (`ConductorProse.test`
 * explains why a list does not).
 */

import type { ConductorRow } from "kolu-common/conductor";
import { openWork, type Work, type WorkId, workIdOf } from "kolu-work";
import { render } from "@solidjs/web";
import { flush, OBSERVE } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";

const KEY = {
  kind: "branch",
  host: "local",
  repo: "/r",
  branch: "planned",
  repoBy: { kind: "git" },
} as const;
const ID: WorkId = workIdOf(KEY);
const PATH = ".waterfall/plan.md";

const WORK: Work = openWork({
  key: KEY,
  title: "The work that wrote the plan",
  at: "2026-11-16T01:00:00.000Z",
  request: { kind: "none" },
});

// A tool card's diffs block drags in the whole code viewer and its Nix-backed
// grammar aliases; the one row here is prose.
vi.mock("./ConductorDiffs", () => ({ default: () => null }));
vi.mock("./useWorks", () => ({
  useWorkMap: () => () => new Map<WorkId, Work>([[ID, WORK]]),
  useWorkMembers: () => () => new Map(),
  useSeen: () => () => new Map(),
  useFileHolders: () => () => new Map([[PATH, [ID]]]),
}));
vi.mock("./useConductor", () => ({
  useConductor: () => ({ answer: vi.fn(), send: vi.fn() }),
}));

import ConductorTranscript from "./ConductorTranscript";
import { Shown } from "../ui/shown";
import { showAllChat } from "./chatScope";
import { chatPutAside } from "./conductorFrame";
import { closeReader, openReader, readerTarget } from "./reader/useReader";
import { pinTranscript, WHOLE_TRANSCRIPT } from "./transcriptScroll";
import type { Turn } from "./turnWorks";

const VIEWPORT = 200;
const COLUMN = 1000;
/** How much taller the prose stands once the package has marked a link as the
 *  open file. */
const GROWTH = 120;

/** The column's height, as a browser laying this prose out would report it:
 *  the rewrite the note is about puts a marker in the paragraph, and the
 *  paragraph grows. Read off the DOM the package wrote rather than off the
 *  gesture, so nothing here grows a column the package did not redraw — the
 *  same stand-in for happy-dom's missing layout as the clamping `scrollTop`
 *  below. */
const columnHeight = (): number =>
  COLUMN + (root?.querySelector("[aria-current]") == null ? 0 : GROWTH);

/** THE BROWSER'S MUTATION CHECKPOINT, where the placement lands: the
 *  observer the transcript drains its rewrite flag from delivers a whole
 *  batch of records in one callback, on the microtask that ends the
 *  checkpoint. One `await` after the flush is past it. */
const checkpoint = (): Promise<void> => Promise.resolve();

/** Every scroll write the transcript made, by where it left the view — what
 *  says a gesture cost ONE placement rather than one per rewritten row. */
const writes: number[] = [];

/** The three numbers the follow rule reads, with a `scrollTop` that CLAMPS
 *  the way a browser's does — happy-dom lays nothing out. */
function measure(el: HTMLElement): void {
  let top = 0;
  Object.defineProperty(el, "scrollHeight", { get: columnHeight });
  Object.defineProperty(el, "clientHeight", { get: () => VIEWPORT });
  Object.defineProperty(el, "scrollTop", {
    get: () => top,
    set: (want: number) => {
      top = Math.max(0, Math.min(want, columnHeight() - VIEWPORT));
      writes.push(top);
    },
  });
}

const ROWS: readonly ConductorRow[] = [
  {
    id: "a1",
    seq: 1,
    since: "2026-01-01T00:00:00.000Z",
    kind: "agent",
    text: `the plan is at \`${PATH}\` now`,
  },
];

const TURNS: ReadonlyMap<string, Turn> = new Map([
  ["a1", { head: "a1", works: [ID] } satisfies Turn],
]);

/** FOUR REPLIES, each naming the file the gesture opens — so one gesture
 *  rewrites four rows' prose, which is the cost this file is about. */
const MANY: readonly ConductorRow[] = [1, 2, 3, 4].map((n) => ({
  id: `a${n}`,
  seq: n,
  since: "2026-01-01T00:00:00.000Z",
  kind: "agent",
  text: `the plan is at \`${PATH}\` now`,
}));

const MANY_TURNS: ReadonlyMap<string, Turn> = new Map(
  MANY.map((row) => [row.id, { head: row.id, works: [ID] } satisfies Turn]),
);

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

/** The pane's own reading of whether the conversation is being looked at
 *  (`ConductorPane.tsx`'s `chatShown`), on a phone — where a file open in the
 *  reader is what takes the chat's place. A DESKTOP's reader opens in its own
 *  pane and the chat keeps its own, so that shape is a plain `() => true`:
 *  nothing about the gesture reaches the transcript except the prose it
 *  rewrites, which is the frame the note has to move the view in. */
const chatShownOnPhone = (): boolean =>
  !chatPutAside({
    phone: true,
    view: "chat",
    reading: readerTarget() !== null,
    filled: false,
  });

function mount(
  shown: () => boolean,
  rows: readonly ConductorRow[] = ROWS,
  turns: ReadonlyMap<string, Turn> = TURNS,
): HTMLElement {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <Shown value={shown}>
        <ConductorTranscript
          rows={rows}
          turns={turns}
          pending={false}
          error={undefined}
          containerRef={measure}
        />
      </Shown>
    ),
    root,
  );
  return root;
}

const scrollerOf = (host: HTMLElement): HTMLElement => {
  const el = host.querySelector<HTMLElement>(
    '[data-testid="conductor-transcript"]',
  );
  if (el === null) throw new Error("the transcript rendered no scroller");
  return el;
};

/** The REAL reader of the follow rule, by the name the package gives it. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});
const followRuns = (): number => runs.get("transcriptFollow") ?? 0;

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  writes.length = 0;
  closeReader();
  showAllChat();
  pinTranscript(WHOLE_TRANSCRIPT);
  flush();
});

describe("a file opened from the prose", () => {
  it("moves the transcript once per change the gesture makes", () => {
    const host = mount(chatShownOnPhone);
    flush();
    const link = host.querySelector(
      '[data-testid="conductor-transcript"] code',
    );
    expect(link?.textContent).toBe(PATH);
    // The mount's own frame is not the subject.
    expect(findings()).toEqual([]);
    let seen = followRuns();
    const moves: number[] = [];

    // THE GESTURE, three times over: the reader opens on the file this reply
    // named, and closes again. On a phone each one changes what the follow
    // rule reads — the conversation is put aside behind the file and comes
    // back — and rewrites the prose, which the package reports.
    for (let round = 0; round < 3; round += 1) {
      openReader({ work: ID, path: PATH });
      flush();
      // The link now reads as the open one — so the package DID rewrite the
      // prose in this flush, which is the rewrite the report is about.
      expect(
        host.querySelector(
          '[data-testid="conductor-transcript"] [aria-current]',
        ),
      ).not.toBeNull();
      closeReader();
      flush();
      const now = followRuns();
      moves.push(now - seen);
      seen = now;
      // EMPTY, advisories included: no relay, nothing deferred, nothing to
      // grade.
      expect(findings()).toEqual([]);
    }

    // ONE run for the chat going aside and one for it coming back — the two
    // changes the gesture makes. The rewrite in between adds none.
    expect(moves).toEqual([2, 2, 2]);
  });

  it("moves a follower's view in the frame the prose landed in", async () => {
    // WHAT THE REPORT IS FOR: the rewrite grows the column under a view
    // nobody moved, and no row arrived to say so. The reader opens in its
    // own pane here, so NOTHING the follow rule reads changes — the rows,
    // the works, the pin and the shown fact all stand still — and the view
    // still ends at the new end, placed by the report's own drain.
    const host = mount(() => true);
    flush();
    await checkpoint();
    const scroller = scrollerOf(host);
    // The mount put the reader at the end: this conversation has no
    // remembered place, and no place IS following.
    expect(scroller.scrollTop).toBe(COLUMN - VIEWPORT);
    expect(findings()).toEqual([]);
    const before = followRuns();

    for (let round = 0; round < 3; round += 1) {
      openReader({ work: ID, path: PATH });
      flush();
      await checkpoint();
      expect(
        host.querySelector(
          '[data-testid="conductor-transcript"] [aria-current]',
        ),
      ).not.toBeNull();
      // The follower is at the NEW end, in the checkpoint the prose landed
      // in — before the browser has painted it.
      expect(scroller.scrollTop).toBe(COLUMN + GROWTH - VIEWPORT);
      closeReader();
      flush();
      await checkpoint();
      // And back at the end of the column the rewrite shrank again.
      expect(scroller.scrollTop).toBe(COLUMN - VIEWPORT);
      expect(findings()).toEqual([]);
    }

    // The follow rule never ran: a redraw is answered where it happens.
    expect(followRuns()).toBe(before);
  });

  it("places once for a gesture that rewrote every mounted row", async () => {
    // FOUR ROWS, ONE GESTURE. Each reply names the file, so opening the
    // reader rewrites all four — four reports, and the column is read and
    // written ONCE between them. The reader opens in its own pane again, so
    // nothing the follow rule reads changes and every write counted here is
    // the drain's.
    const host = mount(() => true, MANY, MANY_TURNS);
    flush();
    await checkpoint();
    const scroller = scrollerOf(host);
    expect(host.querySelectorAll('[data-testid="conductor-row"]')).toHaveLength(
      MANY.length,
    );
    expect(scroller.scrollTop).toBe(COLUMN - VIEWPORT);
    expect(findings()).toEqual([]);
    const before = followRuns();

    for (let round = 0; round < 3; round += 1) {
      writes.length = 0;
      openReader({ work: ID, path: PATH });
      flush();
      await checkpoint();
      // The package rewrote every row: each link now reads as the open file.
      expect(
        host.querySelectorAll(
          '[data-testid="conductor-transcript"] [aria-current]',
        ),
      ).toHaveLength(MANY.length);
      // ONE placement for the four rewrites, and it left the follower at the
      // end of the column they grew.
      expect(writes).toEqual([COLUMN + GROWTH - VIEWPORT]);

      writes.length = 0;
      closeReader();
      flush();
      await checkpoint();
      expect(writes).toEqual([COLUMN - VIEWPORT]);
      expect(findings()).toEqual([]);
    }

    expect(followRuns()).toBe(before);
  });
});

// @vitest-environment happy-dom
/**
 * A CHUNK ARRIVING MUST WAKE THE ROW IT LANDS IN, AND NOTHING ELSE.
 *
 * The transcript's folds run over the WHOLE conversation on every frame
 * (`foldNoticeRuns` → `foldToolRuns` → `foldFailureRuns`), so every row's
 * item object — and the list inside a folded one — is rebuilt while a reply
 * streams. `keepItems` is the gate: it answers the object an item was for as
 * long as the item says the same thing, so the keyed list tells only the
 * item a chunk landed in, and only that item's arms are asked. Without it
 * every row's arms are handed a new-but-equivalent value per chunk.
 *
 * Two things are held. No Solid diagnostic is raised while a reply streams.
 * And a chunk re-runs the scopes of one row: counted as every scope the
 * engine records a re-run of, under whatever name, for a conversation of
 * fifty rows against the same chunk in a conversation of one turn.
 *
 * `@kolu/solid-markdown` is scripted (DOMPurify needs more platform than
 * happy-dom gives — see `ConductorProse.test.tsx`), and the app's shared
 * readings are scripted because this is about one component's arms.
 */

import type { ConductorRow, ConductorToolRow } from "kolu-common/conductor";
import type { Work, WorkId } from "kolu-work";
import { createMemo, createSignal, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";

vi.mock("@kolu/solid-markdown", async () => {
  // The factory is hoisted above this file's imports, so the primitives it
  // needs are reached from inside it.
  const solid = await import("solid-js");
  return {
    Markdown: (props: { markdown: string; onRendered?: () => void }) => {
      const host = document.createElement("div");
      // A RENDER effect, as the real component's binding of its nodes is,
      // then the user effect that tells the caller the prose has landed.
      solid.createRenderEffect(
        () => props.markdown,
        (text) => {
          host.textContent = text;
        },
      );
      solid.createEffect(
        () => props.markdown,
        () => solid.untrack(() => props.onRendered)?.(),
      );
      return host;
    },
    decorateInlineCode: (markdown: string) => markdown,
    bindMarkdownLinks: () => () => {},
  };
});

// `@kolu/solid-pierre` reaches a Nix-backed virtual grammar module that only
// the app's Vite config aliases; the diff view is not what this test is
// about, so the two names `ConductorDiffs` imports are scripted.
vi.mock("@kolu/solid-pierre", () => ({
  CodeView: () => document.createElement("div"),
  textDiffItem: () => undefined,
}));

vi.mock("./useWorks", () => ({
  useWorkMap: () => () => new Map<WorkId, Work>(),
  useWorkMembers: () => () => new Map(),
  useSeen: () => () => new Map(),
  useFileHolders: () => () => new Map(),
}));

vi.mock("./useConductor", () => ({
  useConductor: () => ({ answer: vi.fn(), send: vi.fn() }),
}));

import ConductorTranscript from "./ConductorTranscript";
import { Shown } from "../ui/shown";
import { sameTurns, type Turn, turnWorks } from "./turnWorks";

/** Which scopes re-ran, by name: every run's scope id, so "how many scopes of
 *  this name ran" is a count of the set. Subscribed at module load, cleared
 *  by the test before the act it counts. */
const reran = new Map<string, Set<number>>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  const scopes = reran.get(event.nodeName) ?? new Set<number>();
  reran.set(event.nodeName, scopes);
  scopes.add(event.nodeId);
});

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

const SINCE = "2026-01-01T00:00:00.000Z";

const agent = (id: string, seq: number, text: string): ConductorRow => ({
  id,
  seq,
  since: SINCE,
  kind: "agent",
  text,
});

const notice = (id: string, seq: number, text: string): ConductorRow => ({
  id,
  seq,
  since: SINCE,
  kind: "notice",
  text,
});

/** A SETTLED tool call — one that joins the closed "Details" fold rather than
 *  keeping its place in the flow — or one still running, which keeps it. */
const tool = (
  id: string,
  seq: number,
  status: "completed" | "in_progress" = "completed",
): ConductorRow =>
  ({
    id,
    seq,
    since: SINCE,
    kind: "tool",
    text: id,
    status,
  }) as ConductorToolRow;

const user = (id: string, seq: number, text: string): ConductorRow => ({
  id,
  seq,
  since: SINCE,
  kind: "user",
  text,
  attachments: [],
});

describe("a transcript while a reply streams", () => {
  it("keeps every other row's arm across four chunks", () => {
    // The conversation: a reply that is done, two settled calls folded into
    // one "Details", a notice, and the reply still being written. Only the
    // last row's text moves.
    const settled: ReadonlyArray<ConductorRow> = [
      agent("a1", 1, "the first reply"),
      tool("t1", 2),
      tool("t2", 3),
      notice("n1", 4, "the agent exited"),
    ];
    const [rows, setRows] = createSignal<ReadonlyArray<ConductorRow>>([
      ...settled,
      agent("a2", 5, "wri"),
    ]);
    const turns: ReadonlyMap<string, Turn> = new Map(
      [...settled, agent("a2", 5, "")].map((row) => [
        row.id,
        { head: "a1", works: [] as ReadonlyArray<WorkId> },
      ]),
    );
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <Shown value={() => true}>
          <ConductorTranscript
            rows={rows()}
            turns={turns}
            pending={false}
            error={undefined}
            containerRef={() => {}}
          />
        </Shown>
      ),
      host,
    );
    const details = host.querySelector("details");
    const first = host.textContent ?? "";
    expect(first).toContain("the first reply");
    expect(details).not.toBeNull();

    // The mount's own frame is not the subject.
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);

    for (const chunk of ["writ", "writi", "writin", "writing"]) {
      // A CHUNK: the reducer replaces the streaming row's object and leaves
      // every other row's alone.
      setRows([...settled, agent("a2", 5, chunk)]);
      flush();
    }

    expect(host.textContent).toContain("writing");
    expect(host.textContent).toContain("the first reply");
    // The fold is the SAME element: its run never changed.
    expect(host.querySelector("details")).toBe(details);
    // Every chunk makes the package report a rewrite from a USER effect, and
    // the transcript's follow effect reads that note: EMPTY, advisories
    // included, so a tear fails at its first sighting.
    expect(takeSolidDiagnostics()).toEqual([]);
  });

  /** A conversation of `finishedTurns` finished turns of five rows each (a
   *  message, its reply, two settled calls and a notice) and one more still
   *  going: its message, a call still running, two settled ones, and the
   *  reply being written. Mounted, with the turns read as the pane reads
   *  them: one walk of the rows per change, the same turns while they say
   *  the same. */
  function mountConversation(finishedTurns: number) {
    const finished: ConductorRow[] = [];
    for (let turn = 0; turn < finishedTurns; turn++) {
      const seq = turn * 5;
      finished.push(
        user(`u${turn}`, seq + 1, `message ${turn}`),
        agent(`a${turn}`, seq + 2, `reply ${turn}`),
        tool(`t${turn}a`, seq + 3),
        tool(`t${turn}b`, seq + 4),
        notice(`n${turn}`, seq + 5, `note ${turn}`),
      );
    }
    const at = finishedTurns * 5;
    const open: ConductorRow[] = [
      user("u-open", at + 1, "the open message"),
      tool("t-running", at + 2, "in_progress"),
      tool("t-open-a", at + 3),
      tool("t-open-b", at + 4),
    ];
    const reply = (text: string): ConductorRow => agent("a-open", at + 5, text);
    const [rows, setRows] = createSignal<ReadonlyArray<ConductorRow>>([
      ...finished,
      ...open,
      reply("The answer"),
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    dispose?.();
    dispose = render(() => {
      const turns = createMemo(
        (): ReadonlyMap<string, Turn> =>
          turnWorks(rows(), new Map<WorkId, Work>(), new Map()),
        { equals: sameTurns },
      );
      return (
        <Shown value={() => true}>
          <ConductorTranscript
            rows={rows()}
            turns={turns()}
            pending={false}
            error={undefined}
            containerRef={() => {}}
          />
        </Shown>
      );
    }, host);
    flush();
    return { host, rows, setRows, finished, open, reply };
  }

  /** ONE CHUNK on the open reply, and what it re-ran: how many scopes under
   *  each name the engine gives them, ours and Solid's own alike. The
   *  reducer replaces the streaming row's object and leaves every other
   *  row's alone. */
  function oneChunk(conversation: ReturnType<typeof mountConversation>) {
    const { host, setRows, finished, open, reply } = conversation;
    reran.clear();
    setRows([...finished, ...open, reply("The answer, a word longer")]);
    flush();
    expect(host.textContent).toContain("The answer, a word longer");
    return Object.fromEntries(
      [...reran].map(([name, scopes]) => [name, scopes.size]),
    );
  }

  it("re-runs for a chunk in fifty rows what it re-runs in a conversation of one turn", () => {
    // THE MEASURE OF "ONE ROW": the same chunk on the same open turn, with
    // no turn before it. Whatever that re-runs is the open reply's own.
    const alone = mountConversation(0);
    expect(alone.rows()).toHaveLength(5);
    const ofOneTurn = oneChunk(alone);
    expect(takeSolidDiagnostics()).toEqual([]);
    document.body.innerHTML = "";

    const fifty = mountConversation(9);
    expect(fifty.rows()).toHaveLength(50);
    const { host } = fifty;
    const lastFold = (): HTMLElement => {
      const fold = [...host.querySelectorAll<HTMLElement>("details")].at(-1);
      if (fold === undefined) throw new Error("the last turn drew no fold");
      return fold;
    };
    const fold = lastFold();
    expect(fold.dataset.count).toBe("2");
    expect(takeSolidDiagnostics()).toEqual([]);

    const ofFifty = oneChunk(fifty);
    // Nine more turns on screen, forty-five more rows, and not one more
    // scope: every scope that ran is counted, whatever it is called, so a
    // row woken for a chunk that did not land in it shows as a larger count
    // under some name. That holds for the arms too, which are Solid's own
    // memos of each `<Match>`'s `when`.
    expect(ofFifty).toEqual(ofOneTurn);
    // And the two this file can name per row. The reply's item was handed a
    // new row, so whether it is drawn is asked once; its row and the head
    // over its item each ask for the turn's works again.
    expect({ drawn: ofFifty.drawn, works: ofFifty.works }).toEqual({
      drawn: 1,
      works: 2,
    });

    // A CALL THAT SETTLES still joins the fold of its run, in the same
    // element: the gate keeps what says the same, not what changed.
    fifty.setRows([
      ...fifty.finished,
      fifty.open[0] as ConductorRow,
      tool("t-running", 47, "completed"),
      fifty.open[2] as ConductorRow,
      fifty.open[3] as ConductorRow,
      fifty.reply("The answer, a word longer"),
    ]);
    flush();
    expect(lastFold()).toBe(fold);
    expect(fold.dataset.count).toBe("3");
    expect(takeSolidDiagnostics()).toEqual([]);
  });
});

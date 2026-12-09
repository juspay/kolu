/**
 * ONE WORK'S READING — its lines keep their objects while nothing in them
 * moves, so the faces drawn from them are not rebuilt: a member that did not
 * move keeps its line; one whose terminal's record moved gets a new line and
 * the others keep theirs; a work with no members (a finished one) has none.
 *
 * The last case drives the REAL collection store underneath: a line is kept by
 * the IDENTITY of its terminal's record, and a record the store merged a frame
 * into keeps that identity — so the kept line must still read the new values,
 * or every face drawn from it is stale.
 */

import { collection } from "@kolu/surface";
import { driveDeltas, settle } from "@kolu/surface/solid/testlib";
import { Schema } from "effect";
import type { TerminalId } from "kolu-common/surface";
import type { Work, WorkId, WorkMember } from "kolu-work";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FleetTerminalStanding } from "../palette/fleetTerminals";
import type { MemberLine, WorkFacts } from "./workFacts";
import type { WorkMemberRow } from "./workReadings";

const P = "11111111-1111-4111-8111-111111111111" as TerminalId;
const I = "22222222-2222-4222-8222-222222222222" as TerminalId;

const [records, setRecords] = createSignal<
  ReadonlyMap<string, FleetTerminalStanding>
>(new Map());

/** The store-backed answer, when a test has one: the seam `readWorkFacts` reads
 *  a terminal's standing through, answered from a real `deltas` collection view
 *  instead of a hand-written map. */
let fromStore:
  | ((host: string, id: string) => FleetTerminalStanding | undefined)
  | undefined;

// The seam is a module-level mock and the store-backed answer is preferred over
// the hand-written map, so it is cleared after the one test that installs it: a
// `view` from a disposed root would otherwise answer every later test's
// standing reads in file order.
afterEach(() => {
  fromStore = undefined;
});

vi.mock("../palette/fleetTerminals", () => ({
  fleetTerminalStanding: (host: string, id: string) =>
    fromStore?.(host, id) ?? records().get(`${host}/${id}`) ?? { kind: "gone" },
}));

// The two collection mirrors `createWorkFacts` joins. Empty here: the
// standing case below is about the WORK's own line, and a work with no
// members and no PR has the same line a face reads.
vi.mock("./useWorks", () => ({
  useWorkMembers: () => () => new Map(),
  useWorkPrs: () => () => new Map(),
  // No terminal of this work has a reading of its own here.
  useSeen: () => () => new Map(),
}));

import { createWorkFacts, readWorkFacts } from "./workFacts";

const here = (state: string): FleetTerminalStanding => ({
  kind: "here",
  meta: {
    state: "active",
    agent: null,
    // The daemon's contract now carries a reporting program on every record;
    // none is reporting here.
    program: null,
    foreground: { name: state },
    pr: { kind: "absent" },
  } as never,
});

/** The record shape this file's standings carry, as a collection entry: the
 *  fields `here("…")` spells, so a store-driven line and a hand-written one are
 *  the same reading. */
interface Row {
  readonly state: string;
  readonly agent: null;
  readonly program: null;
  readonly foreground: { readonly name: string };
  readonly pr: { readonly kind: string };
}

const row = (state: string): Row => ({
  state: "active",
  agent: null,
  program: null,
  foreground: { name: state },
  pr: { kind: "absent" },
});

/** The collection the store-driven case drives. Only `name` is read at runtime;
 *  the schemas type the frames at the call site. */
const terminalRows = collection({
  name: "terminals",
  keySchema: Schema.String,
  schema: Schema.Any,
});

const member = (role: WorkMember["role"]): WorkMember => ({
  work: "w",
  role,
  joinedAt: "2026-01-01T00:00:00Z",
});

const PLANNER = member("planner");
const IMPLEMENTOR = member("implementor");

const rowsOf = (): WorkMemberRow[] => [
  { terminal: `local/${P}`, member: PLANNER },
  { terminal: `local/${I}`, member: IMPLEMENTOR },
];

describe("one work's reading", () => {
  it("keeps every line when nothing in them moved, and the list too", () => {
    setRecords(
      new Map([
        [`local/${P}`, here("a")],
        [`local/${I}`, here("b")],
      ]),
    );
    const [rows, setRows] = createSignal(rowsOf());
    const { facts, dispose } = createRoot((disposeRoot) => ({
      facts: readWorkFacts(rows),
      dispose: disposeRoot,
    }));
    flush();
    const before = facts.members();
    // The members map handed over again, with the same members in it.
    setRows(rowsOf());
    flush();
    expect(facts.members()).toBe(before);
    dispose();
  });

  it("gives a new line to the member whose record moved, and keeps the other", () => {
    const planner = here("a");
    setRecords(
      new Map([
        [`local/${P}`, planner],
        [`local/${I}`, here("b")],
      ]),
    );
    const { facts, dispose } = createRoot((disposeRoot) => ({
      facts: readWorkFacts(() => rowsOf()),
      dispose: disposeRoot,
    }));
    flush();
    const [p, i] = facts.members();
    setRecords(
      new Map([
        [`local/${P}`, planner],
        [`local/${I}`, here("c")],
      ]),
    );
    flush();
    const [p2, i2] = facts.members();
    expect(p2).toBe(p);
    expect(i2).not.toBe(i);
    expect(i2?.standing).toEqual(here("c"));
    // The moved line is a new object, but its SPLIT did not move: a
    // `<Show when={one().split}>` gate is a memo over that value, and a
    // fresh-but-equal `{ host, id }` here is Solid's UNSTABLE_MEMO_OUTPUT.
    expect(i2?.split).toBe(i?.split);
    dispose();
  });

  it("has no lines for a work with no members", () => {
    createRoot((dispose) => {
      const facts = readWorkFacts(() => []);
      expect(facts.members()).toEqual([]);
      dispose();
    });
  });

  it("rebuilds the line whose words moved on a merged frame, and keeps the other", async () => {
    // The real store, the real rule: the collection store MERGES a frame into
    // the record standing at that key rather than replacing it, so the record
    // IS the same object across a value-only frame. A line COPIES what the
    // status line reads (what the agent says it is doing, its task list, the
    // watch's level) as it is built, so a value-only frame rebuilds the one
    // line whose words moved and leaves the other alone — and the rebuilt
    // line reads the NEW values, never the previous frame's.
    await driveDeltas<string, Row>(
      terminalRows,
      async ({ view, push, observe }) => {
        push({
          kind: "snapshot",
          entries: [
            [P, row("a")],
            [I, row("b")],
          ],
        });
        await settle();
        fromStore = (_host, id) => {
          const record = view.byKey(id)?.();
          return record === undefined
            ? { kind: "gone" }
            : { kind: "here", meta: record as never };
        };

        let members: () => ReadonlyArray<MemberLine> = () => [];
        let runs = 0;
        let seen: string | undefined;
        observe(() => {
          members = readWorkFacts(() => rowsOf()).members;
          createEffect(
            () => {
              const line = members()[0];
              return line?.standing?.kind === "here"
                ? (line.standing.meta as unknown as Row).foreground.name
                : undefined;
            },
            (name) => {
              runs++;
              seen = name;
            },
          );
        });
        await settle();
        expect(runs).toBe(1);
        expect(seen).toBe("a");
        const before = members()[0];
        const other = members()[1];

        // A VALUE-ONLY delta on the planner's terminal: its foreground moved and
        // nothing else did, so the key set is untouched and the record keeps its
        // identity.
        push({ kind: "delta", upserts: [[P, row("c")]], removes: [] });
        await settle();
        expect(seen).toBe("c");
        expect(runs).toBe(2);
        // The line whose words moved is new, and it says what the frame
        // carried. The other terminal's line is untouched.
        expect(members()[0]).not.toBe(before);
        expect(members()[0]?.live.doing).toBe("c");
        expect(members()[1]).toBe(other);
        expect(members()).toHaveLength(2);
      },
    );
  });
});

describe("a work's standing line", () => {
  /** The same work, read again — a fresh record built from the same facts,
   *  which is what the collection hands a face on every frame. */
  const reread = (): Work =>
    ({
      key: { kind: "watch", host: "local", id: "a" },
      title: "A work being watched",
      events: [],
      decisions: [],
      startedAt: "2026-01-01T00:00:00Z",
      state: { kind: "open" },
      worktree: { kind: "unread" },
    }) as Work;

  it("keeps the line while the record is read again five times", () => {
    const [work, setWork] = createSignal<Work>(reread());
    // The face lives in its own root, and the writes happen OUTSIDE it: a
    // write from inside an owned scope is a different fault entirely.
    let facts: WorkFacts | undefined;
    const dispose = createRoot((off) => {
      facts = createWorkFacts(() => "w" as WorkId, work);
      return off;
    });
    if (facts === undefined) throw new Error("the face read no facts");
    const first = facts.at();
    // Five, not four: the diagnostic names a memo at four equal publishes,
    // so the run has to go past it rather than stop on it.
    for (let move = 1; move <= 5; move += 1) {
      setWork(reread());
      flush();
    }
    // THE SAME OBJECT, so nothing drawn from the line — the rail's clock
    // and dot, the card's line, the chip's hover card — ran again.
    expect(facts.at()).toBe(first);
    expect(facts.at().lead).toBe("Watching");
    dispose();
  });
});

/** THE DROP LANDS IN THE FRAME THAT MOVES THE EDGE.
 *
 *  A dock drop re-homes a row with one RPC; the landing — the target tile's
 *  panel on the row, the focus on it, a visit to that tile — waits for the
 *  census frame carrying the new parent edge. Written from an effect watching
 *  that edge, every reader that folds the edge with the focus ran twice for one
 *  drop (Solid's dev lane: `EFFECT_RELAY_TEAR` on the focus memo, the command
 *  list and the visit trail). Written in the census's own per-key change
 *  callback, the landing commits with the frame.
 *
 *  Everything here is real but the transport: one `createSubscription` per
 *  terminal over a hand-driven stream (so `updated` fires before the store
 *  write, exactly as on the wire), the per-host view state the focus and the
 *  visit trail live in, and the pane chrome. Three drops: a split to another
 *  tile, a split promoted to its own tile, and a refused one. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSubscription, type Subscription } from "@kolu/surface/solid";
import {
  type ControllableStream,
  controllableStream,
  settle,
} from "@kolu/surface/solid/testlib";
import { Effect } from "effect";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import type { HostViewState } from "../../hostScope/createViewState";

type Row = { id: TerminalId; parentId: TerminalId | null };

const bag = vi.hoisted(() => ({
  scope: undefined as unknown,
  store: undefined as unknown,
  /** How the server answers the next re-home: applied, or refused. */
  applies: true,
}));

vi.mock("../../hostScope/hostScopes", () => ({
  activeScope: () => bag.scope,
}));
vi.mock("../../terminal/useTerminalStore", () => ({
  useTerminalStore: () => bag.store,
}));
vi.mock("../../terminal/useTerminalCrud", () => ({
  useTerminalCrud: () => ({
    reparent: () => Promise.resolve(bag.applies),
    promoteToTopLevel: (
      _id: TerminalId,
      _fromTile: TerminalId,
      settled: (applied: boolean) => void,
    ) => settled(bag.applies),
  }),
}));
vi.mock("solid-sonner", () => ({
  toast: { warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../wire", () => ({
  activePadiRpc: { chrome: { setSubPanel: () => Effect.void } },
  padiRpcOf: () => ({ chrome: { setActive: () => Effect.void } }),
}));

import { createViewState } from "../../hostScope/createViewState";
import { useSubPanel } from "../../terminal/useSubPanel";
import { useDockReparent } from "./useDockReparent";

const A = "a0000000-0000-4000-8000-000000000001" as TerminalId;
const B = "b0000000-0000-4000-8000-000000000002" as TerminalId;
const S1 = "c0000000-0000-4000-8000-000000000003" as TerminalId;
const S2 = "d0000000-0000-4000-8000-000000000004" as TerminalId;
const S3 = "e0000000-0000-4000-8000-000000000005" as TerminalId;
const KEYS: readonly TerminalId[] = [A, B, S1, S2, S3];

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

it("lands each drop in the frame that moves its edge, once, and not a refused one", async () => {
  localStorage.clear();
  drained();
  const streams = new Map<TerminalId, ControllableStream<Row>>();
  const rows = new Map<TerminalId, Subscription<Row>>();
  const edge = (id: TerminalId): TerminalId | null | undefined =>
    rows.get(id)?.()?.parentId;
  const topTile = (id: TerminalId): TerminalId => {
    let at = id;
    for (;;) {
      const parent = edge(at);
      if (typeof parent !== "string") return at;
      at = parent;
    }
  };
  /** The server's push for one row: a frame on that row's own stream. */
  const push = (row: Row): void => streams.get(row.id)?.push(row);

  let view: HostViewState | undefined;
  const runs: string[] = [];
  const dispose = createRoot((disposeRoot) => {
    for (const id of KEYS) {
      const stream = controllableStream<Row>();
      streams.set(id, stream);
      rows.set(id, createSubscription(stream.source));
    }
    view = createViewState(
      LOCAL_HOST,
      {
        placementOf: (id) => {
          const parent = edge(id);
          return parent === undefined
            ? { kind: "missing" }
            : parent === null
              ? { kind: "top-level" }
              : { kind: "split", parentId: parent };
        },
        tileIds: () => KEYS.filter((id) => edge(id) === null),
        terminalKeys: () => [...KEYS],
        listIsCensus: () => true,
      },
      () => A,
    );
    bag.scope = {
      view,
      wire: {
        terminalKeys: () => [...KEYS],
        terminals: { byKey: (id: TerminalId) => rows.get(id) },
      },
    };
    bag.store = {
      containingTile: topTile,
      getSplitPaneIds: (tile: TerminalId) =>
        KEYS.filter((id) => edge(id) === tile),
    };
    // THE READER: every moved row's edge folded with the focus — what the
    // focus memo, the visit trail and the command list each fold.
    createEffect(
      () =>
        `${[S1, S2, S3].map((id) => edge(id) ?? "-").join(",")}|${view?.focusedTerminalId()}`,
      (frame) => {
        runs.push(frame);
      },
    );
    return disposeRoot;
  });
  try {
    for (const row of [
      { id: A, parentId: null },
      { id: B, parentId: null },
      { id: S1, parentId: A },
      { id: S2, parentId: A },
      { id: S3, parentId: A },
    ])
      push(row);
    await settle();
    flush();
    const subPanel = useSubPanel();
    const drop = useDockReparent();
    flush();
    expect(subPanel.paneChrome(A).activeSubTab).toBe(S1);
    const mru = (): TerminalId | undefined => view?.mruOrder()[0];
    drained();

    // ── A SPLIT TO ANOTHER TILE ─────────────────────────────────────────
    runs.length = 0;
    drop(S1, B);
    await settle();
    flush();
    expect(runs, "the drop alone moves nothing").toEqual([]);
    push({ id: S1, parentId: B });
    await settle();
    flush();
    expect(runs, "one frame, one run").toEqual([`${B},${A},${A}|${S1}`]);
    expect(subPanel.paneChrome(B).activeSubTab).toBe(S1);
    expect(subPanel.paneChrome(A).activeSubTab, "A's strip").toBe(S2);
    expect(mru(), "the visit is the tile it landed in").toBe(B);
    expect(drained(), "split to another tile").toEqual([]);

    // ── A SPLIT PROMOTED TO ITS OWN TILE ────────────────────────────────
    runs.length = 0;
    drop(S2, null);
    await settle();
    flush();
    expect(runs, "the drop alone moves nothing").toEqual([]);
    push({ id: S2, parentId: null });
    await settle();
    flush();
    expect(runs, "one frame, one run").toEqual([`${B},-,${A}|${S2}`]);
    expect(subPanel.paneChrome(A).activeSubTab, "A's strip").toBe(S3);
    expect(mru(), "the visit is its own tile").toBe(S2);
    expect(drained(), "promote").toEqual([]);

    // ── A REFUSED DROP ──────────────────────────────────────────────────
    bag.applies = false;
    runs.length = 0;
    drop(S3, B);
    await settle();
    flush();
    // The edge moves later for some other reason: it is not this drop's
    // landing, which the refusal disarmed.
    push({ id: S3, parentId: B });
    await settle();
    flush();
    expect(runs).toEqual([`${B},-,${B}|${S2}`]);
    expect(view?.focusedTerminalId(), "no focus move").toBe(S2);
    expect(mru(), "no visit").toBe(S2);
    expect(drained(), "refused").toEqual([]);

    // ── A TILE NESTED UNDER ANOTHER TILE ────────────────────────────────
    // S2 is a tile now, with chrome of its own. Nested, it is a split, which
    // owns no tab strip: the pane-chrome derivation drops that chrome in the
    // frame the census lists it under B — nothing in the landing has to.
    bag.applies = true;
    subPanel.setActiveSubTab(S2, null);
    flush();
    const untouched = subPanel.paneChrome(
      "f0000000-0000-4000-8000-000000000006" as TerminalId,
    );
    expect(subPanel.paneChrome(S2)).not.toBe(untouched);
    drained();
    runs.length = 0;
    drop(S2, B);
    await settle();
    flush();
    push({ id: S2, parentId: B });
    await settle();
    flush();
    expect(runs, "one frame, one run").toEqual([`${B},${B},${B}|${S2}`]);
    expect(subPanel.paneChrome(B).activeSubTab).toBe(S2);
    expect(subPanel.paneChrome(S2), "its tile chrome is gone").toBe(untouched);
    expect(mru(), "the visit is the tile it landed in").toBe(B);
    expect(drained(), "tile to split").toEqual([]);
  } finally {
    bag.applies = true;
    dispose();
  }
});

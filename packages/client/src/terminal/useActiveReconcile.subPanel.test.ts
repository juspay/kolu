/** THE EVICTION RECONCILE OVER THE REAL SUB-PANEL, COUNTING THE READERS.
 *
 *  The other reconcile suite drives `planEviction` through spy ports, and a
 *  spy is exactly what hides this: the tab strip's repair and the focus that
 *  follows it ARE the subject here. Both used to be written from the
 *  reconcile's APPLY ARM, whose compute had just read the terminal census —
 *  so a reader folding that same census (a pane's "am I the shown split?",
 *  the right panel's subject) ran TWICE for one departure, the first time
 *  against the pane that had already gone. Both are derivations now
 *  (`useSubPanel`'s chrome store over the census, `createViewState`'s focus
 *  override), so this file asserts the count: THREE departures, exactly one
 *  reader run each, and an empty diagnostics drain with `info` included. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect } from "effect";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import type { HostViewState } from "../hostScope/createViewState";

/** The host scope the real `useSubPanel` reads through: this file's own view
 *  state over this file's own census, which is the list the pane chrome is
 *  kept in step with. */
const h = vi.hoisted(() => ({
  view: undefined as HostViewState | undefined,
  keys: (() => undefined) as () => string[] | undefined,
  parentOf: (() => null) as (id: string) => string | null,
}));

// The real `activeScope` is an accessor over a reactive map, so it registers
// its reads whatever it answers; this one is always present for the same
// reason — a double that appears only later would hide the derivation's
// first run.
vi.mock("../hostScope/hostScopes", () => ({
  activeScope: () => ({
    view: h.view,
    wire: {
      terminalKeys: () => h.keys(),
      // The records carry the one leaf the chrome folds — no saved split, so
      // every tile reads the split default.
      terminals: {
        byKey: (id: string) => () => ({ parentId: h.parentOf(id) }),
      },
    },
  }),
}));

vi.mock("../wire", () => ({
  padiRpcOf: () => ({ chrome: { setActive: () => Effect.void } }),
  activePadiRpc: { chrome: { setSubPanel: () => Effect.void } },
}));

vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));

import { createViewState } from "../hostScope/createViewState";
import {
  createEvictionDedup,
  planEviction,
  useActiveReconcile,
} from "./useActiveReconcile";
import { useSubPanel } from "./useSubPanel";

const T = (s: string) => s as TerminalId;
const P = T("p0000000-0000-4000-8000-000000000001");
const SUBS = [
  T("s1000000-0000-4000-8000-000000000002"),
  T("s2000000-0000-4000-8000-000000000003"),
  T("s3000000-0000-4000-8000-000000000004"),
  T("s4000000-0000-4000-8000-000000000005"),
];

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

it("hands the strip and the focus to the survivor once per departure", () => {
  localStorage.clear();
  const parents: Record<string, TerminalId | null> = { [P]: null };
  for (const sub of SUBS) parents[sub] = P;
  const [ids, setIds] = createSignal<TerminalId[]>([P, ...SUBS]);
  h.keys = () => ids();
  h.parentOf = (id) => parents[id] ?? null;
  const subPanel = useSubPanel();
  /** Every answer each victim was handed, one entry per run. */
  const shown: (TerminalId | null)[] = [];
  const subjects: (TerminalId | null)[] = [];
  const dispose = createRoot((dispose) => {
    const view = createViewState(
      LOCAL_HOST,
      (id) =>
        parents[id] === undefined
          ? { kind: "missing" }
          : parents[id] === null
            ? { kind: "top-level" }
            : { kind: "split", parentId: parents[id] as TerminalId },
      () => null,
      () => ids().filter((id) => parents[id] === null),
      ids,
      () => true,
    );
    h.view = view;
    // THE VICTIM, as the tile renders it: which split is on screen is the
    // census (is this pane still a pane of the tile?) AND the tab strip's
    // choice — the pair `TerminalContent`'s `subVisible` folds and the xterm
    // refit reads.
    createEffect(
      () => {
        const live = ids();
        const active = subPanel.paneChrome(P).activeSubTab;
        return active !== null && live.includes(active) ? active : null;
      },
      (visible) => {
        shown.push(visible);
      },
      { name: "subVisible" },
    );
    // THE SECOND VICTIM: the right panel's subject, which folds the same
    // census with the focus fact the departure moves.
    createEffect(
      () => {
        const live = ids();
        const focused = h.view?.focusedTerminalId() ?? null;
        return focused !== null && live.includes(focused) ? focused : null;
      },
      (subject) => {
        subjects.push(subject);
      },
      { name: "rightPanelSubject" },
    );
    const eviction = createEvictionDedup(
      (id, parentId, topLevelBefore, departing, removal) =>
        planEviction(
          {
            activeId: view.activeId,
            takeAutoSwitch: view.takeAutoSwitch,
            noteAutoSwitch: view.noteAutoSwitch,
            planActivate: (next) => () => {
              view.writeFocus(
                next === null ? null : { id: next, tileHint: next },
              );
            },
            planPromoteToTopLevel: () => () => {},
            rehomeUnder: () => {},
            // THE REAL WRITERS: the panel's own verbs, not spies.
            subPanel,
            removeRightPanel: () => {},
            removeSearch: () => {},
          },
          id,
          parentId,
          topLevelBefore,
          departing,
          removal,
        ),
    );
    useActiveReconcile({
      rawList: ids,
      parentOf: (id) => parents[id] ?? null,
      activeHostKey: () => "local",
      planEvictDeparted: eviction.planEvictDeparted,
      listIsAuthoritative: () => true,
    });
    return dispose;
  });
  // The user is on the first split, which is the tile's shown tab — a gesture,
  // so it is written from out here where one happens.
  h.view?.writeFocus({ id: SUBS[0] as TerminalId, tileHint: P });
  subPanel.setActiveSubTab(P, SUBS[0] as TerminalId);
  flush();
  expect(subPanel.paneChrome(P).activeSubTab).toBe(SUBS[0]);
  // Everything up to the first departure is this fixture's setup.
  diagnostics();

  for (const at of [0, 1, 2]) {
    const leaving = SUBS[at] as TerminalId;
    const survivor = SUBS[at + 1] as TerminalId;
    const shownBefore = shown.length;
    const subjectsBefore = subjects.length;

    // The shown split's PTY exits: the list drops it, and the strip must hand
    // itself to the surviving pane.
    delete parents[leaving];
    setIds(ids().filter((id) => id !== leaving));
    flush();

    // THE STATE THE DEPARTURE LEAVES: the next pane holds the strip, it is
    // the focused terminal, and the TILE it is a split of is still the active
    // one — a repair that promoted the successor to a tile of its own would
    // move `activeId` with it.
    expect(subPanel.paneChrome(P).activeSubTab).toBe(survivor);
    expect(h.view?.focusedTerminalId()).toBe(survivor);
    expect(h.view?.activeId()).toBe(P);
    // ONE RUN PER CHANGE, for both readers: the census and the facts derived
    // from it land in the same frame, so neither reader ever saw the
    // departed pane beside the new list.
    expect(shown.length - shownBefore).toBe(1);
    expect(subjects.length - subjectsBefore).toBe(1);
    expect(shown.at(-1)).toBe(survivor);
    expect(subjects.at(-1)).toBe(survivor);
    // RED AT THE FIRST SIGHTING: an advisory relay tear is a finding here.
    expect(diagnostics()).toEqual([]);
  }

  h.view = undefined;
  h.keys = () => undefined;
  subPanel.removePanel(P);
  dispose();
});

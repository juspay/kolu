/** WHAT THE SCREEN REPORTS, HELD: the state both views of a terminal (a live
 *  pane, `../LivePane.tsx`; the peek window, `./TerminalPeek.tsx`) keep out
 *  of `PeekTerminal`'s upward report — its grid, the cell and pad it
 *  measured, the cell at the base font, its phase and its keyboard door.
 *  Nothing about either view's layout lives here. The report runs one way, up
 *  from the screen (`../baseCellPeers.test.tsx`), so two peers of one
 *  terminal cannot drive each other.
 *
 *  The SIZE is keyed to the terminal and seeded again when a pane is pointed
 *  at another one (`../LivePane.repoint.test.tsx`); the MEASUREMENTS are the
 *  screen's font, the same whichever terminal is drawn, so they are not. */

import { sameGrid, type TerminalGrid } from "@kolu/xterm-kit/solid";
import { type Accessor, createSignal } from "solid-js";
import { DEFAULT_FONT_SIZE } from "terminal-themes";
import type { FleetTerminalStanding } from "../../palette/fleetTerminals";
import { liveArm } from "../terminalStatus";
import type { PeekTerminalHandle } from "./PeekTerminal";
import type { PeekCell, PeekPad } from "./peekSize";
import type { ScreenPhase } from "./TerminalHead";

/** The terminal a view's size belongs to, and that size. */
interface HeldGrid {
  readonly of: string;
  readonly grid: TerminalGrid | null;
}

export interface ScreenReport {
  /** The size the view shows: the terminal's when the view opened on it, and
   *  the screen's own reports from then on. */
  readonly grid: Accessor<TerminalGrid | null>;
  /** The cell and the pad the screen last measured, at whatever font it is
   *  drawn at. */
  readonly cell: Accessor<PeekCell | null>;
  readonly pad: Accessor<PeekPad | null>;
  /** THE CELL ONE CHARACTER TAKES AT THE BASE FONT — a measurement kept past
   *  the dispatch it arrived in, and the only such capture a view holds. It
   *  is latched from the font the screen states WITH its measurement, so no
   *  view re-derives one from its own staged state inside a render callback. */
  readonly baseCell: Accessor<PeekCell | null>;
  readonly phase: Accessor<ScreenPhase>;
  /** The screen's keyboard door AND its scroll-lock reading, for the status
   *  line that draws the lock. */
  readonly handle: Accessor<PeekTerminalHandle | undefined>;
  /** The same door as a PLAIN read, for a keyboard act: the act is a DOM one
   *  whose decision was derived above it, so it takes the door from here
   *  rather than carrying a value into the `focus()` it makes. */
  readonly screen: () => PeekTerminalHandle | undefined;
  /** The four props `PeekTerminal` reports upwards through. */
  readonly onGrid: (grid: TerminalGrid) => void;
  readonly onCell: (
    cell: PeekCell,
    pad: PeekPad,
    drawnFont: number | undefined,
  ) => void;
  readonly onPhase: (phase: ScreenPhase) => void;
  readonly onHandle: (handle: PeekTerminalHandle) => void;
}

export function createScreenReport(i: {
  /** The terminal this view is pointed at, read LIVE: a pane re-pointed at
   *  another terminal seeds its size again. */
  readonly ref: () => string;
  /** That terminal's standing, for the size it already has. */
  readonly standing: Accessor<FleetTerminalStanding>;
}): ScreenReport {
  // HELD BY VALUE. The screen re-reports on every render and every frame that
  // carries a grid — the same size, as a fresh object. Held by reference, every
  // reader (a pane's natural size, its pan test, its font) re-ran on each one
  // with an answer that had not changed.
  const [held, setHeld] = createSignal<HeldGrid>(
    (prev) => {
      const of = i.ref();
      if (prev?.of === of) return prev;
      // A PLAIN COPY of the seed: the standing's grid is the terminal's live
      // record, and the held size is the screen's from here on.
      const seed = liveArm(i.standing())?.grid;
      return { of, grid: seed ? { cols: seed.cols, rows: seed.rows } : null };
    },
    {
      equals: (a, b) =>
        a.of === b.of &&
        (a.grid && b.grid ? sameGrid(a.grid, b.grid) : a.grid === b.grid),
    },
  );
  const [cell, setCell] = createSignal<PeekCell | null>(null, {
    equals: sameCell,
  });
  const [baseCell, setBaseCell] = createSignal<PeekCell | null>(null, {
    equals: sameCell,
  });
  const [pad, setPad] = createSignal<PeekPad | null>(null, {
    equals: (a, b) => (a && b ? a.x === b.x && a.y === b.y : a === b),
  });
  const [phase, setPhase] = createSignal<ScreenPhase>("reading");
  /** `ownedWrite`: this is the view's OWN internal signal, and `onReady` runs
   *  under the view's owner (the kit re-enters it with `runWithOwner` once the
   *  font has loaded, `xterm-kit/solid/xtermLifecycle.ts`) — so the one write
   *  it ever takes is, by construction, a write in an owned scope. */
  const [handle, setHandle] = createSignal<PeekTerminalHandle | undefined>(
    undefined,
    { ownedWrite: true },
  );
  let door: PeekTerminalHandle | undefined;
  return {
    grid: () => held().grid,
    cell,
    pad,
    baseCell,
    phase,
    handle,
    screen: () => door,
    onGrid: (grid) => {
      setHeld({ of: i.ref(), grid });
    },
    onCell: (one, around, drawnFont) => {
      setCell(one);
      setPad(around);
      // THE FONT THIS CELL WAS DRAWN AT, as the screen states it: the base
      // cell is the one measured at the base font.
      if (drawnFont === DEFAULT_FONT_SIZE) setBaseCell(one);
    },
    onPhase: setPhase,
    onHandle: (one) => {
      door = one;
      setHandle(one);
    },
  };
}

function sameCell(a: PeekCell | null, b: PeekCell | null): boolean {
  return a && b ? a.width === b.width && a.height === b.height : a === b;
}

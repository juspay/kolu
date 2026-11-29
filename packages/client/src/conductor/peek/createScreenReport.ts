/** WHAT THE SCREEN REPORTS, HELD — the state both views of a terminal keep
 *  out of `PeekTerminal`'s upward report, and nothing about either view's
 *  layout.
 *
 *  A live pane (`../LivePane.tsx`) and the peek window (`./TerminalPeek.tsx`)
 *  mount the same screen and hold the same five things out of it: the grid it
 *  draws at, the cell and the pad it measured, the cell AT THE BASE FONT, the
 *  phase it is in, and its keyboard door. The report runs ONE WAY — the
 *  screen calls up into the view that mounted it and reads nothing back
 *  (`PeekTerminal.tsx`, `../baseCellPeers.test.tsx`) — so two peers of one
 *  terminal cannot drive each other, and that is a fact about the report, not
 *  about either view. What each view does with the answers (how it lays the
 *  screen out, what it offers, which head it draws) is its own.
 *
 *  THE SIZE IS KEYED TO THE TERMINAL, the measurements are not. A grid is a
 *  fact about the terminal, so it is seeded again — from the record's own arm
 *  — whenever this view is pointed at another one, and the pane can be
 *  (`../LivePane.repoint.test.tsx`). A cell is what one character of the
 *  SCREEN's font takes at the base size, which is the same measurement
 *  whichever terminal is drawn here, and only the screen this view mounted
 *  ever reports into it. */

import type { TerminalGrid } from "@kolu/xterm-kit/solid";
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
  const [held, setHeld] = createSignal<HeldGrid>((prev) => {
    const of = i.ref();
    if (prev?.of === of) return prev;
    return { of, grid: liveArm(i.standing())?.grid ?? null };
  });
  const [cell, setCell] = createSignal<PeekCell | null>(null);
  const [baseCell, setBaseCell] = createSignal<PeekCell | null>(null);
  const [pad, setPad] = createSignal<PeekPad | null>(null);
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

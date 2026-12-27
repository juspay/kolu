/** `SNAPSHOT_TTY_RESET` against the serializer kaval runs: paint a snapshot
 *  of a mirror that switched modes on into a second terminal (a stand-in for
 *  the user's real one under `kaval-tui attach`), write the reset, and the
 *  second terminal is back to what a shell expects. A serializer bump that
 *  starts writing a new mode fails here until the reset undoes it too. */

import { createRequire } from "node:module";
import { SNAPSHOT_TTY_RESET } from "@kolu/terminal-protocol";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { describe, expect, it } from "vitest";
import { linkLeftOfCursor } from "./linkCells.testutil.ts";

const require = createRequire(import.meta.url);
const { Terminal } =
  require("@xterm/headless") as typeof import("@xterm/headless");
const { SerializeAddon } =
  require("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

const COLS = 40;
const ROWS = 12;

function write(t: HeadlessTerminal, d: string): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  t.write(d, resolve);
  return promise;
}

function terminal(): HeadlessTerminal {
  return new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
}

/** The scroll region, which xterm keeps on its buffer and does not expose.
 *  The serializer reads it from the same place to write `DECSTBM`. */
function scrollRegion(t: HeadlessTerminal): { top: number; bottom: number } {
  const buffer = (
    t as unknown as {
      _core?: { buffer?: { scrollTop?: unknown; scrollBottom?: unknown } };
    }
  )._core?.buffer;
  expect(buffer?.scrollTop, "_core.buffer.scrollTop").toBeTypeOf("number");
  expect(buffer?.scrollBottom, "_core.buffer.scrollBottom").toBeTypeOf(
    "number",
  );
  return {
    top: buffer!.scrollTop as number,
    bottom: buffer!.scrollBottom as number,
  };
}

/** Every mode the pinned serializer's `_serializeModes` writes, switched on by
 *  the program the mirror ran — the whole vocabulary, so this file is the
 *  reset's audit and not a sample of it. Mouse tracking is one mode of four;
 *  each is its own case below. */
const SWITCHED_ON =
  "\x1b[?1h" + // application cursor keys
  "\x1b[?66h" + // application keypad
  "\x1b[?2004h" + // bracketed paste
  "\x1b[4h" + // insert mode
  "\x1b[?6h" + // origin mode
  "\x1b[?45h" + // reverse wraparound
  "\x1b[?1004h" + // focus reporting
  "\x1b[?7l" + // autowrap off
  "\x1b[?25l" + // cursor hidden
  "\x1b[1;31m"; // a pen colour

const MOUSE_MODES = [
  ["x10", "\x1b[?9h"],
  ["vt200", "\x1b[?1000h"],
  ["drag", "\x1b[?1002h"],
  ["any", "\x1b[?1003h"],
] as const;

/** The modes a snapshot of {@link SWITCHED_ON} must leave on, or the test that
 *  follows proves nothing about them. */
function expectSwitchedOn(screen: HeadlessTerminal, mouse: string): void {
  expect(screen.modes).toMatchObject({
    applicationCursorKeysMode: true,
    applicationKeypadMode: true,
    bracketedPasteMode: true,
    insertMode: true,
    originMode: true,
    reverseWraparoundMode: true,
    sendFocusMode: true,
    wraparoundMode: false,
    showCursor: false,
    mouseTrackingMode: mouse,
  });
}

/** After the reset: every mode as a fresh terminal has it, but origin mode,
 *  which the reset leaves on (see `SNAPSHOT_TTY_RESET`): the next program that
 *  sets a scroll region and addresses rows absolutely draws in the wrong rows
 *  until `reset`. And a full-screen scroll region. */
function expectShellModes(screen: HeadlessTerminal): void {
  const { originMode: _fresh, ...fresh } = terminal().modes;
  const { originMode: _left, ...modes } = screen.modes;
  expect(modes).toEqual(fresh);
  expect(scrollRegion(screen)).toEqual({ top: 0, bottom: ROWS - 1 });
}

function cursorOf(screen: HeadlessTerminal): { x: number; y: number } {
  return { x: screen.buffer.active.cursorX, y: screen.buffer.active.cursorY };
}

async function paintedSnapshotOf(program: string): Promise<HeadlessTerminal> {
  const mirror = terminal();
  const ser = new SerializeAddon();
  mirror.loadAddon(ser);
  await write(mirror, program);
  const screen = terminal();
  await write(screen, "$ prompt\r\n$ ");
  await write(screen, ser.serialize());
  return screen;
}

describe("SNAPSHOT_TTY_RESET undoes what a snapshot switched on", () => {
  it.each(
    MOUSE_MODES,
  )("a normal-screen snapshot with every mode on, %s mouse tracking, and a scroll region", async (mouse, sequence) => {
    const screen = await paintedSnapshotOf(
      `${SWITCHED_ON}${sequence}\x1b[3;8r\x1b[5;4Hhello`,
    );
    expectSwitchedOn(screen, mouse);
    expect(scrollRegion(screen)).toEqual({ top: 2, bottom: 7 });
    const cursor = cursorOf(screen);

    await write(screen, SNAPSHOT_TTY_RESET);

    // The reset does not move the cursor the shell's prompt is at.
    expect(cursorOf(screen)).toEqual(cursor);
    expectShellModes(screen);
  });

  it("an alternate-screen snapshot", async () => {
    const program = `\x1b[?1049h${SWITCHED_ON}\x1b[?1000h\x1b[2;6rfull screen app`;
    const screen = await paintedSnapshotOf(program);
    expect(screen.buffer.active.type).toBe("alternate");
    expectSwitchedOn(screen, "vt200");
    // Where leaving the alternate screen alone puts the shell's cursor: the
    // rest of the reset must not move it from there.
    const left = await paintedSnapshotOf(program);
    await write(left, "\x1b[?1049l");

    await write(screen, SNAPSHOT_TTY_RESET);

    expect(screen.buffer.active.type).toBe("normal");
    expect(cursorOf(screen)).toEqual(cursorOf(left));
    expectShellModes(screen);
  });

  it("a snapshot whose program left a hyperlink open", async () => {
    const screen = await paintedSnapshotOf(
      "\x1b]8;;https://example.com\x1b\\an open link",
    );
    // The snapshot left the pen in the link, or this test proves nothing.
    await write(screen, "A");
    expect(linkLeftOfCursor(screen)).toBe("https://example.com");

    await write(screen, SNAPSHOT_TTY_RESET);
    await write(screen, "B");

    expect(linkLeftOfCursor(screen)).toBeUndefined();
  });
});

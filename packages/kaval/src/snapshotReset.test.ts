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

/** Everything a program can switch on that the reset owns, written by the
 *  program the mirror ran. */
const SWITCHED_ON =
  "\x1b[?1h" + // application cursor keys
  "\x1b[?1000h\x1b[?1006h" + // mouse reporting
  "\x1b[?1004h" + // focus reporting
  "\x1b[?2004h" + // bracketed paste
  "\x1b[?7l" + // autowrap off
  "\x1b[?25l" + // cursor hidden
  "\x1b[1;31m"; // a pen colour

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
  it("a normal-screen snapshot with a scroll region and a hidden cursor", async () => {
    const screen = await paintedSnapshotOf(
      `${SWITCHED_ON}\x1b[3;8r\x1b[5;4Hhello`,
    );
    // The snapshot did switch them on, or this test proves nothing.
    expect(screen.modes.showCursor).toBe(false);
    expect(screen.modes.bracketedPasteMode).toBe(true);
    expect(scrollRegion(screen)).toEqual({ top: 2, bottom: 7 });
    const cursor = {
      x: screen.buffer.active.cursorX,
      y: screen.buffer.active.cursorY,
    };

    await write(screen, SNAPSHOT_TTY_RESET);

    expect(screen.modes).toEqual(terminal().modes);
    expect(scrollRegion(screen)).toEqual({ top: 0, bottom: ROWS - 1 });
    // The reset does not move the cursor the shell's prompt is at.
    expect({
      x: screen.buffer.active.cursorX,
      y: screen.buffer.active.cursorY,
    }).toEqual(cursor);
  });

  it("an alternate-screen snapshot", async () => {
    const screen = await paintedSnapshotOf(
      `\x1b[?1049h${SWITCHED_ON}\x1b[2;6rfull screen app`,
    );
    expect(screen.buffer.active.type).toBe("alternate");

    await write(screen, SNAPSHOT_TTY_RESET);

    expect(screen.buffer.active.type).toBe("normal");
    expect(screen.modes).toEqual(terminal().modes);
    expect(scrollRegion(screen)).toEqual({ top: 0, bottom: ROWS - 1 });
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

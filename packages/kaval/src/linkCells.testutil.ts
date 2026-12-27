/** Paints bytes into a headless terminal and reads its hyperlinks (OSC 8) by
 *  text, for tests that check a link survived a snapshot. Everything here reads
 *  the NORMAL screen — where text is found, where the cursor is, and the cell —
 *  because `@kolu/xterm-kit`'s one pinned reader of xterm's link internals,
 *  `cellLink`, reads that buffer. */

import { createRequire } from "node:module";
import { cellLink } from "@kolu/xterm-kit/linkInternals.testutil";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { expect } from "vitest";

const require = createRequire(import.meta.url);
const { Terminal } =
  require("@xterm/headless") as typeof import("@xterm/headless");

/** A fresh terminal of the given size with `data` painted into it, as a pane
 *  paints a snapshot. */
export async function painted(
  data: string,
  size: { cols: number; rows: number; scrollback?: number },
): Promise<HeadlessTerminal> {
  const term = new Terminal({ ...size, allowProposedApi: true });
  const done = Promise.withResolvers<void>();
  term.write(data, () => done.resolve());
  await done.promise;
  return term;
}

/** Where `text` first appears on the normal screen (row, column), or
 *  `undefined`. */
function findText(
  term: HeadlessTerminal,
  text: string,
): { row: number; col: number } | undefined {
  const buffer = term.buffer.normal;
  for (let row = 0; row < buffer.length; row++) {
    const col =
      buffer.getLine(row)?.translateToString(true).indexOf(text) ?? -1;
    if (col >= 0) return { row, col };
  }
  return undefined;
}

/** The link address under each character of the first `text` on the normal
 *  screen. */
export function linksOfText(
  term: HeadlessTerminal,
  text: string,
): (string | undefined)[] {
  const at = findText(term, text);
  expect(at, `"${text}" is on the normal screen`).toBeDefined();
  return Array.from(text, (_, i) => cellLink(term, at!.row, at!.col + i).uri);
}

/** The link address of the normal-screen cell just left of its cursor: the one
 *  the last printed character landed in. */
export function linkLeftOfCursor(term: HeadlessTerminal): string | undefined {
  const buffer = term.buffer.normal;
  return cellLink(term, buffer.baseY + buffer.cursorY, buffer.cursorX - 1).uri;
}

/** Reads a terminal's hyperlinks (OSC 8) cell by cell, for tests that check a
 *  link survived a snapshot. xterm exposes neither half publicly: a cell's link
 *  number lives on its extended attributes, and the number's address lives in
 *  the terminal's `_oscLinkService`. A missing private fails the test by name. */

import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { expect } from "vitest";

interface LinkService {
  getLinkData(id: number): { uri: string; id?: string } | undefined;
}

function linkService(term: HeadlessTerminal): LinkService {
  const links = (
    term as unknown as { _core?: { _oscLinkService?: LinkService } }
  )._core?._oscLinkService;
  expect(links?.getLinkData, "_core._oscLinkService.getLinkData").toBeTypeOf(
    "function",
  );
  return links!;
}

/** The link address of the cell at buffer row `row`, column `col`, or
 *  `undefined` when the cell is not part of a link. */
export function linkAt(
  term: HeadlessTerminal,
  row: number,
  col: number,
): string | undefined {
  const cell = term.buffer.active.getLine(row)?.getCell(col) as unknown as
    | { extended?: { urlId?: number } }
    | undefined;
  const urlId = cell?.extended?.urlId ?? 0;
  return urlId === 0 ? undefined : linkService(term).getLinkData(urlId)?.uri;
}

/** Where `text` first appears in the buffer (row, column), or `undefined`. */
export function findText(
  term: HeadlessTerminal,
  text: string,
): { row: number; col: number } | undefined {
  const buffer = term.buffer.active;
  for (let row = 0; row < buffer.length; row++) {
    const col =
      buffer.getLine(row)?.translateToString(true).indexOf(text) ?? -1;
    if (col >= 0) return { row, col };
  }
  return undefined;
}

/** The link address under each character of the first `text` in the buffer. */
export function linksOfText(
  term: HeadlessTerminal,
  text: string,
): (string | undefined)[] {
  const at = findText(term, text);
  expect(at, `"${text}" is in the buffer`).toBeDefined();
  return Array.from(text, (_, i) => linkAt(term, at!.row, at!.col + i));
}

/** The link address of the cell just left of the cursor: the one the last
 *  printed character landed in. */
export function linkLeftOfCursor(term: HeadlessTerminal): string | undefined {
  const buffer = term.buffer.active;
  return linkAt(term, buffer.baseY + buffer.cursorY, buffer.cursorX - 1);
}

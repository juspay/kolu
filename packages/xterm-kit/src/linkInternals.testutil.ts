/** The hyperlink (OSC 8) internals `scrollbackBackfill.ts` reaches through, as a
 *  contract pin run against both `@xterm/xterm` and `@xterm/headless` (the live
 *  terminal and the scratch can each be either), and the one reader of a cell's
 *  link the tests in this package use. A bump that moves one of these must fail
 *  here, by name, not as a backfilled link opening the wrong address. */

import { expect } from "vitest";

interface ExtendedAttrs {
  urlId: number;
  clone(): ExtendedAttrs;
}
interface Cell {
  fg: number;
  extended: ExtendedAttrs;
  getChars(): string;
  getUnderlineStyle(): number;
}
interface Line {
  length: number;
  getCell(x: number, cell?: Cell): Cell | undefined;
  setCell(x: number, cell: Cell): void;
}
interface LinkData {
  id?: string;
  uri: string;
}
interface LinkService {
  getLinkData(id: number): LinkData | undefined;
  registerLink(data: LinkData): number;
  addLineToLink(id: number, y: number): void;
}

/** Anything with a normal buffer: `@xterm/xterm` or `@xterm/headless`. */
interface LinkedTerminal {
  buffer: { normal: { getLine(y: number): unknown } };
}

function linkService(term: LinkedTerminal): LinkService {
  const service = (
    term as unknown as {
      _core?: { _oscLinkService?: Partial<LinkService> };
    }
  )._core?._oscLinkService;
  expect(service?.getLinkData, "_oscLinkService.getLinkData").toBeTypeOf(
    "function",
  );
  return service as LinkService;
}

/** xterm's own underline flag on a cell's foreground word (`FgFlags.UNDERLINE`).
 *  The public `isUnderline()` also answers 1 for any cell that carries a link,
 *  so it cannot tell a link from an SGR 4 underline. */
const FG_UNDERLINE = 0x10000000;

/** What a cell of the NORMAL buffer holds, link included: its characters, its
 *  link number and that number's address and `id` in `term`'s own link table,
 *  its underline style, and whether it is underlined on its own account. */
export interface CellLink {
  chars: string;
  linkId: number;
  uri: string | undefined;
  id: string | undefined;
  underlineStyle: number;
  ownUnderline: boolean;
}

export function cellLink(term: LinkedTerminal, y: number, x: number): CellLink {
  const line = term.buffer.normal.getLine(y) as Line | undefined;
  expect(line, `buffer line ${y}`).toBeTruthy();
  const cell = line!.getCell(x);
  expect(cell, `cell ${x} of line ${y}`).toBeTruthy();
  const linkId = cell!.extended?.urlId ?? 0;
  const data = linkId === 0 ? undefined : linkService(term).getLinkData(linkId);
  return {
    chars: cell!.getChars(),
    linkId,
    uri: data?.uri,
    id: data?.id,
    underlineStyle: cell!.getUnderlineStyle(),
    ownUnderline: (cell!.fg & FG_UNDERLINE) !== 0,
  };
}

/** The link address of `term`'s link number `linkId`, or undefined. */
export function linkUri(
  term: LinkedTerminal,
  linkId: number,
): string | undefined {
  return linkService(term).getLinkData(linkId)?.uri;
}

/** Write a link into `term`, then exercise every link internal the seam uses:
 *  read a cell's link number and its data, register a link, move a cell onto
 *  it with `clone` + `setCell`, and add a line to it. */
export async function pinLinkInternals(
  term: LinkedTerminal & { write(data: string, callback?: () => void): void },
): Promise<void> {
  const written = Promise.withResolvers<void>();
  term.write(
    "\x1b]8;id=pin;https://pin.example\x1b\\pin\x1b]8;;\x1b\\",
    written.resolve,
  );
  await written.promise;

  const service = (
    term as unknown as {
      _core?: { _oscLinkService?: Partial<LinkService> };
    }
  )._core?._oscLinkService;
  expect(service?.registerLink, "_oscLinkService.registerLink").toBeTypeOf(
    "function",
  );
  expect(service?.addLineToLink, "_oscLinkService.addLineToLink").toBeTypeOf(
    "function",
  );
  const links = linkService(term);

  // Through the buffer's private line list, as the seam reaches it.
  const line = (
    term as unknown as {
      _core?: {
        buffers?: { normal?: { lines?: { get(i: number): unknown } } };
      };
    }
  )._core?.buffers?.normal?.lines?.get(0) as Partial<Line>;
  expect(line?.length, "line.length").toBeTypeOf("number");
  expect(line?.getCell, "line.getCell").toBeTypeOf("function");
  expect(line?.setCell, "line.setCell").toBeTypeOf("function");
  const row = line as Line;

  const cell = row.getCell(0);
  expect(cell?.extended?.urlId, "cell.extended.urlId").toBeTypeOf("number");
  expect(cell?.extended?.clone, "cell.extended.clone").toBeTypeOf("function");
  expect(cellLink(term, 0, 0)).toMatchObject({
    id: "pin",
    uri: "https://pin.example",
  });

  // A link registered with the same `id` and address joins the existing one.
  expect(links.registerLink({ id: "pin", uri: "https://pin.example" })).toBe(
    cell!.extended.urlId,
  );

  const other = links.registerLink({ uri: "https://other.example" });
  const moved = cell!.extended.clone();
  moved.urlId = other;
  cell!.extended = moved;
  row.setCell(0, cell!);
  expect(cellLink(term, 0, 0).uri).toBe("https://other.example");
  links.addLineToLink(other, 0);
  expect(links.getLinkData(other)?.uri).toBe("https://other.example");
}

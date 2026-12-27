/** The hyperlink (OSC 8) internals `scrollbackBackfill.ts` reaches through, as a
 *  contract pin run against both `@xterm/xterm` and `@xterm/headless` (the live
 *  terminal and the scratch can each be either). A bump that moves one of these
 *  must fail here, by name, not as a backfilled link opening the wrong address. */

import { expect } from "vitest";

interface ExtendedAttrs {
  urlId: number;
  clone(): ExtendedAttrs;
}
interface Cell {
  extended: ExtendedAttrs;
}
interface Line {
  length: number;
  getCell(x: number, cell?: Cell): Cell | undefined;
  setCell(x: number, cell: Cell): void;
}
interface LinkService {
  getLinkData(id: number): { id?: string; uri: string } | undefined;
  registerLink(data: { id?: string; uri: string }): number;
  addLineToLink(id: number, y: number): void;
}

/** Write a link into `term`, then exercise every link internal the seam uses:
 *  read a cell's link number and its data, register a link, move a cell onto
 *  it with `clone` + `setCell`, and add a line to it. */
export async function pinLinkInternals(term: {
  write(data: string, callback?: () => void): void;
}): Promise<void> {
  const written = Promise.withResolvers<void>();
  term.write(
    "\x1b]8;id=pin;https://pin.example\x1b\\pin\x1b]8;;\x1b\\",
    written.resolve,
  );
  await written.promise;

  const core = (
    term as unknown as {
      _core?: {
        _oscLinkService?: Partial<LinkService>;
        buffers?: { normal?: { lines?: { get(i: number): unknown } } };
      };
    }
  )._core;
  const service = core?._oscLinkService;
  expect(service?.getLinkData, "_oscLinkService.getLinkData").toBeTypeOf(
    "function",
  );
  expect(service?.registerLink, "_oscLinkService.registerLink").toBeTypeOf(
    "function",
  );
  expect(service?.addLineToLink, "_oscLinkService.addLineToLink").toBeTypeOf(
    "function",
  );
  const links = service as LinkService;

  const line = core?.buffers?.normal?.lines?.get(0) as Partial<Line>;
  expect(line?.length, "line.length").toBeTypeOf("number");
  expect(line?.getCell, "line.getCell").toBeTypeOf("function");
  expect(line?.setCell, "line.setCell").toBeTypeOf("function");
  const row = line as Line;

  const cell = row.getCell(0);
  expect(cell?.extended?.urlId, "cell.extended.urlId").toBeTypeOf("number");
  expect(cell?.extended?.clone, "cell.extended.clone").toBeTypeOf("function");
  expect(links.getLinkData(cell!.extended.urlId)).toEqual({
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
  expect(row.getCell(0)?.extended.urlId).toBe(other);
  links.addLineToLink(other, 0);
  expect(links.getLinkData(other)?.uri).toBe("https://other.example");
}

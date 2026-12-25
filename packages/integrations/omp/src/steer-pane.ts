/** Reading omp's steering pane off the rendered screen — what `agent_say`
 *  checks after a steer, to tell a message omp holds for later from one it
 *  never took. Pure: the caller hands it the screen rows. */

import { type PaneReading, paneHolds } from "anyagent";

/** omp's steering pane — `Steering · <count>` on a row of its own, captured
 *  from omp 18.20.2 in an 80-column kolu terminal (2026-11-15). The items
 *  follow it, one per row, as `<n>. <message>`; `└ Alt+↑ to edit` closes the
 *  pane. The header's COUNT is what makes the pane readable or not: omp says
 *  how many messages it holds, so rows kolu could not parse into that many
 *  items (a wrapped item, a layout a new version changed) are a pane kolu
 *  cannot read rather than a pane without these words. */
const STEERING_HEADER = /^\s*Steering · (\d+)\s*$/;
const STEERING_ITEM = /^\s*\d+\.\s(.*)$/;
const STEERING_CLOSER = /^\s*└ Alt\+↑ to edit\s*$/;

/** What omp's steering pane says about THESE words — a steer omp accepted and
 *  is holding for a step it cannot interrupt to end, a pane without them, or a
 *  pane this reader could not parse. Over the rows it is GIVEN: the caller
 *  cuts the screen (`agent_say`'s `SAY_STEER_SCREEN_TAIL`), never this. */
export function ompSteerPane(screenText: string, words: string): PaneReading {
  const rows = screenText.split("\n");
  const header = rows.findIndex((line) => STEERING_HEADER.test(line));
  if (header === -1) {
    // The pane's CLOSER with no header above it: the pane is taller than the
    // rows kolu was given, so its items are off the top of them. Seeing part
    // of a pane is not seeing an absence.
    return rows.some((line) => STEERING_CLOSER.test(line))
      ? {
          kind: "unreadable",
          why: `omp's steering pane runs past the ${rows.length} rows kolu read, so its items are above them`,
        }
      : { kind: "absent" };
  }
  const held = Number(STEERING_HEADER.exec(rows[header] ?? "")?.[1]);
  const items: string[] = [];
  for (const line of rows.slice(header + 1)) {
    const item = STEERING_ITEM.exec(line);
    if (item === null) break;
    items.push(item[1] ?? "");
  }
  if (items.length !== held) {
    return {
      kind: "unreadable",
      why: `omp's steering pane says it holds ${held} message(s) and kolu could read ${items.length} of its rows`,
    };
  }
  return paneHolds(items, words);
}

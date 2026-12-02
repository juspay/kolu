/**
 * WHAT HAPPENED WHILE THE HUMAN WAS AWAY — the one notice kolu writes in the
 * chat when Away ENDS, by the person or by the clock, read off the record
 * rather than written by the Conductor, so it cannot leave anything out and
 * costs no turn.
 *
 *  - a first line saying which ending it was — how long they were away, from
 *    their own press to their return, or the length the clock ran to — with
 *    the counts (a duration: the server does not know the browser's time
 *    zone);
 *  - one "Decided" line per question the Conductor decided itself since
 *    then, oldest first;
 *  - one "Waiting on you" line per thing that needs them now (`needsYou`),
 *    open before they left or not;
 *  - a last line for the Conductor's own questions kolu declined and the
 *    memory proposals waiting, when there are any.
 *
 * With nothing decided and nothing waiting it is still one line, so an
 * ending always answers.
 */

import type { ConductorAway } from "kolu-common/conductor";
import {
  needsYou,
  ownDecisionsSince,
  questionLabel,
  type WorkRow,
} from "kolu-work";

/** `1 thing`, `2 things`. */
const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** How long, in hours and minutes — never clock times. */
const lasted = (from: string, to: Date): string => {
  const minutes = Math.max(
    0,
    Math.floor((to.getTime() - Date.parse(from)) / 60_000),
  );
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
};

export function awayDigest(
  works: ReadonlyArray<WorkRow>,
  away: ConductorAway,
  ended: { by: "you" | "time"; at: Date },
  memoryWaiting: number,
): string {
  const decided = works
    .flatMap(([id, work]) =>
      ownDecisionsSince(work, away.since).map((one) => ({
        id,
        title: work.title,
        one,
      })),
    )
    .sort((a, b) => a.one.at.localeCompare(b.one.at));
  const waiting = needsYou(works);
  const worksDecided = new Set(decided.map(({ id }) => id)).size;
  const counts = `${
    decided.length === 0
      ? "the Conductor decided nothing"
      : `the Conductor decided ${count(decided.length, "thing", "things")} on ${count(worksDecided, "piece", "pieces")} of work`
  }${
    waiting.length === 0
      ? ", and nothing is waiting on you."
      : `. ${count(waiting.length, "thing is", "things are")} waiting on you.`
  }`;
  // BY YOU: how long they were away, from their own press to their return.
  // BY THE CLOCK: the length they picked, from when it began to the instant it
  // ended — the words say which, because "you were away for" would be a lie
  // about who ended it.
  const first =
    ended.by === "you"
      ? `While you were away for ${lasted(away.since, ended.at)}: ${counts}`
      : `Away turned itself off after ${lasted(away.since, ended.at)}. While you were away: ${counts}`;
  const decidedLines = decided.map(({ title, one }) => {
    const said = one.answer.said;
    const picked = said.kind === "typed" ? [] : said.picked;
    const because = said.kind === "picked" ? "" : ` — ${said.text}`;
    return `Decided — «${title}» · ${questionLabel(one)}: ${picked.join(", ")}${because}`;
  });
  const waitingLines = waiting.map(
    (item) => `Waiting on you — «${item.title}» · ${item.wanted}`,
  );
  const declined =
    away.turnedAway === 0
      ? []
      : [
          away.turnedAway === 1
            ? "1 question outside any work was declined; it is in the chat above."
            : `${away.turnedAway} questions outside any work were declined; they are in the chat above.`,
        ];
  const memory =
    memoryWaiting === 0
      ? []
      : [
          `${count(memoryWaiting, "memory proposal is", "memory proposals are")} waiting.`,
        ];
  const last = [...declined, ...memory].join(" ");
  return [
    first,
    ...decidedLines,
    ...waitingLines,
    ...(last === "" ? [] : [last]),
  ].join("\n");
}

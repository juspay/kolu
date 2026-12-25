/** What `agy`'s own Program Status reports mean for its tile.
 *
 *  `agy` reports its state into the terminal (OSC 7501, the Program Status
 *  Protocol) once kolu answers its support check: `idle` at its prompt,
 *  `working` on a turn, `blocked` with `kind=permission` on a permission menu
 *  and `kind=question` on a question it asks, `done` when a turn ends. kaval
 *  keeps the terminal's records; padi hands them here with the transcript's
 *  latest state.
 *
 *  The transcript cannot see a wait: a tool-calling answer is its last line
 *  for the whole permission menu, and nothing is written for `Esc`. So the
 *  report decides two things, and only over a transcript that reads
 *  `thinking` or `tool_use`:
 *
 *   - `blocked` → `awaiting_user`;
 *   - `idle` → `waiting`: `agy` is back at its prompt. Seen after `Esc` in
 *     the middle of an answer and after `Esc` on a permission menu.
 *
 *  Anything else changes nothing, and `waiting` is never changed: the
 *  transcript's ended turn is already the answer. Only the root record counts,
 *  and only when it names `agy` (`app=antigravity`) — a record is terminal
 *  output, which anything printed in the terminal can forge, so one that does
 *  not claim to be `agy`'s is not read. Pure. */

import type { ProgramStatusRecord } from "@kolu/terminal-protocol/programStatus";
import type { AntigravityInfo } from "./schemas.ts";

/** The `app` value `agy` puts on its reports. */
export const ANTIGRAVITY_STATUS_APP = "antigravity";

/** The tile's state from the transcript's `info` and the terminal's records.
 *  Returns `info` itself when the records change nothing. */
export function applyAntigravityStatus(
  info: AntigravityInfo,
  records: readonly ProgramStatusRecord[],
): AntigravityInfo {
  if (info.state !== "thinking" && info.state !== "tool_use") return info;
  const root = records.find((r) => r.id === null);
  if (root?.app !== ANTIGRAVITY_STATUS_APP) return info;
  if (root.state === "blocked") return { ...info, state: "awaiting_user" };
  if (root.state === "idle") return { ...info, state: "waiting" };
  return info;
}

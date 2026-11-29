/** What an agent's own Program Status report (OSC 7501) means for its tile —
 *  the one reading every agent that reports declares as its
 *  `AgentAdapter.programStatus`.
 *
 *  The report says whose turn it is; the transcript says what kind of work is
 *  going on. So the report only ever moves the transcript's state between
 *  "the agent's turn" and "the person's turn":
 *
 *   - `blocked` → `awaiting_user`, over any transcript state. A prompt can sit
 *     over a transcript that already reads `waiting` (a question asked at
 *     rest, a sign-in), and its kind does not matter: blocked means the agent
 *     cannot go on until the person acts.
 *   - `idle`, `done`, `error` → `waiting`, over `thinking`, `tool_use` or
 *     `awaiting_user`: the agent says it is at rest, and the transcript has
 *     not caught up or cannot see why (an interrupt writes nothing).
 *   - anything else changes nothing. `working` cannot tell thinking from tool
 *     use, which the transcript can; `waiting` is already at rest, and a state
 *     past it (Claude Code's `running_background`) says more than `done`.
 *
 *  A new shell prompt (OSC 133 `A`) ends only `working` and `blocked`
 *  records, so the at-rest records this reading lowers on stay until the
 *  agent replaces or withdraws them.
 *
 *  Only the root record counts, and only when it names this agent's own
 *  program: a record is terminal output, which anything printed in the
 *  terminal can forge, so one that does not claim to be this agent's is not
 *  read. A forged one can only change what the tile shows, never what kolu
 *  runs. Pure, with no clock: when a prompt closes the agent reports again,
 *  the records change, and the host works the state out afresh from the
 *  transcript's own info. */

import type { AgentAdapter, AgentInfoShape } from "./agent-adapter.ts";

/** The two states this reading sets. An agent whose state cannot hold both
 *  cannot declare it. */
type ReportedState = "waiting" | "awaiting_user";

/** The `programStatus` member of `AgentAdapter`, for an agent whose reports
 *  name its program `app`. The type argument is the agent's `Info`; `app` only
 *  type-checks when that `Info`'s state can be both `waiting` and
 *  `awaiting_user`. */
export function programStatusReading<Info extends AgentInfoShape>(
  app: ReportedState extends Info["state"] ? string : never,
): NonNullable<AgentAdapter<unknown, Info>["programStatus"]> {
  return {
    apply(info, records) {
      const root = records.find((r) => r.id === null);
      if (root?.app !== app) return info;
      switch (root.state) {
        case "blocked":
          return info.state === "awaiting_user"
            ? info
            : { ...info, state: "awaiting_user" };
        case "idle":
        case "done":
        case "error":
          return info.state === "thinking" ||
            info.state === "tool_use" ||
            info.state === "awaiting_user"
            ? { ...info, state: "waiting" }
            : info;
        case "working":
          return info;
      }
    },
  };
}

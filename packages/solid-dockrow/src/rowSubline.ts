/** Second-line content for a dock row — the STATUS WORDS.
 *
 *  Every dock row reserves a sub-line under the annotation label so row height
 *  stays uniform across agent / plain-shell rows (no reflow on activation).
 *  What that sub-line carries depends on the row:
 *
 *    - agent row → `agent.summary` if the SDK gave one, else the live state
 *      label (`Thinking`, `Awaiting input`, …). Either way the user gets a
 *      meaningful "what is it doing right now" cue without unfolding the tile.
 *    - program row (a program that is not an agent reported its status, OSC
 *      7501) → its name, kolu's word for its state, and its own one line:
 *      `deploy · Blocked, asks permission · Apply 3 to add?`. An `idle`
 *      program has nothing to say, and falls through to the foreground.
 *    - plain-shell row with a foreground → the foreground process title
 *      (`nix build`, `vim file.ts`, `~/code/kolu`).
 *    - plain-shell row with nothing to say → the empty string, rendered as an
 *      invisible placeholder so the row still claims its second line.
 *
 *  `reported` rides ALONGSIDE the text rather than being re-tested at each
 *  call site, because it is what decides the needs-you hook (`data-dock-subline`
 *  — only words an agent or a program REPORTED about itself speak needs-you; a
 *  quiet foreground title does not) and the row's subline test id. Two
 *  answers derived from one read, returned together, so a surface cannot pair
 *  one row's words with another row's verdict.
 *
 *  A program's line is untrusted text — cleaned and cut at the parser — and
 *  every surface renders it as TEXT, never markup. */

import { activeArm, type TerminalMetadata } from "@kolu/padi-client/vocab";
import type { AgentInfo, TerminalProgram } from "@kolu/terminal-vocab/schema";

/** The live-state words shown when an agent gave no summary of its own. The
 *  pre-session states read as what a person sees: an agent `Starting` (its
 *  screen is still being drawn), one that is `Ready` (up, never prompted —
 *  the "fresh" state, named for what it means to the reader rather than for
 *  how kolu knows it), and one `Working` on a prompt it was just given before
 *  its transcript has said anything (`prompted`). */
export const stateLabels: Record<AgentInfo["state"], string> = {
  thinking: "Thinking",
  tool_use: "Running tools",
  waiting: "Waiting for input",
  awaiting_user: "Awaiting input",
  running_background: "Running in background",
  starting: "Starting",
  fresh: "Ready",
  prompted: "Working",
};

/** kolu's word for each state a PROGRAM reports, keyed by the protocol's
 *  states — read through {@link programStateWords}, the one wording every
 *  surface naming a program's state uses. `error` is said as a person would:
 *  the program failed. */
const programStateLabels: Record<TerminalProgram["state"], string> = {
  idle: "Idle",
  working: "Working",
  done: "Done",
  blocked: "Blocked",
  error: "Failed",
};

/** What a blocked program says it is waiting for, in a person's words. */
const programKindLabels: Record<
  NonNullable<TerminalProgram["kind"]>,
  string
> = {
  permission: "asks permission",
  question: "asks a question",
  auth: "asks you to sign in",
};

/** kolu's words for a program's state: the state, how far it says it is, and
 *  what it waits for — `Working 40%`, `Blocked, asks permission`. */
export function programStateWords(program: TerminalProgram): string {
  const progress = program.progress === null ? "" : ` ${program.progress}%`;
  const kind =
    program.kind === null ? "" : `, ${programKindLabels[program.kind]}`;
  return `${programStateLabels[program.state]}${progress}${kind}`;
}

export type RowSubline = {
  /** The words. `""` means "nothing to say" — render the invisible placeholder. */
  text: string;
  /** Are these words an agent or a program REPORTED about itself (rather than
   *  a foreground process title)? */
  reported: boolean;
};

export function rowSubline(meta: TerminalMetadata): RowSubline {
  const arm = activeArm(meta);
  if (!arm) return { text: "", reported: false }; // sleeping: no live overlay
  if (arm.agent) {
    return {
      text: arm.agent.summary ?? stateLabels[arm.agent.state],
      reported: true,
    };
  }
  const program = arm.program;
  if (program && program.state !== "idle") {
    return {
      text: [program.name, programStateWords(program), program.msg]
        .filter((part) => part !== null)
        .join(" · "),
      reported: true,
    };
  }
  return {
    text: arm.foreground?.title ?? arm.foreground?.name ?? "",
    reported: false,
  };
}

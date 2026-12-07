import {
  agentBucket,
  programAttentionClass,
} from "@kolu/terminal-vocab/agentProjection";
import type { TerminalProgram } from "@kolu/terminal-vocab/schema";
import { programStateWords, rowSubline } from "@kolu/solid-dockrow/rowValues";
import { activeArm } from "@kolu/padi-client/surface";
import type { ConductorReadingLevel } from "kolu-common/conductor";
import type { FleetTerminalStanding } from "../palette/fleetTerminals";
import {
  type AgentStateTone,
  formatTaskProgress,
  stateLabels,
  stateTones,
  taskProgressTitle,
} from "../ui/agentDisplay";

/** The dot's paint, per agent tone — the same families the dock pip and the
 *  Inspector's status card use: rust working, violet needs-you, violet at half
 *  strength for an agent that has finished its turn, and the muted `fg-3` both
 *  for an agent that is only PRESENT (`starting` / `fresh`) and for a terminal
 *  with no agent at all. The two share a dot deliberately: neither is anything
 *  happening, and the WORDS beside it are what tell them apart. */
export const STATUS_DOT: Record<AgentStateTone | "none", string> = {
  busy: "bg-busy animate-pulse motion-reduce:animate-none",
  alert: "bg-alert",
  "alert-linger": "bg-alert/50",
  quiet: "bg-fg-3",
  none: "bg-fg-3",
};

/** The status line's words: what the terminal is, how far through its task
 *  list the agent in it says it is, and what it says it is doing (when it
 *  says anything). */
export interface TerminalStatus {
  readonly tone: keyof typeof STATUS_DOT;
  readonly state: string;
  /** HOW MANY OF ITS OWN TASKS ARE DONE — `7/12` and the sentence that says
   *  what the fraction counts — for an agent that reports a task list, and
   *  `null` for one that does not (most states, and every agent that keeps no
   *  list). The fraction is the formatter the tile's meta line and the
   *  Inspector's card already print, so the Conductor does not spell progress
   *  a second way. A program that reports a percentage shows it here too.
   *
   *  It costs no reading of its own: it is on the record this line is already
   *  holding, which is what makes it drawable on the transcript's agent lines
   *  and on every watched row, in both placements, without a subscription per
   *  row. */
  readonly progress: { readonly text: string; readonly title: string } | null;
  readonly doing: string | null;
}

/** The terminal's live arm, when it has one — the ONE read of the standing
 *  both the words and the Look button derive from. Only an ACTIVE terminal
 *  has a screen: a sleeping one is in the roster but `screen.text` cannot
 *  read it, so "asleep" is a status with nothing behind it — like "terminal
 *  gone". */
export function liveArm(standing: FleetTerminalStanding) {
  return standing.kind === "here" ? activeArm(standing.meta) : undefined;
}

/** IS THERE A SCREEN RIGHT NOW — the instantaneous read of the same arm,
 *  named because four faces take it: a pane's publish guard, the peek's
 *  openable tabs, a member line's `up`, and the Look button. It is NOT
 *  `createLookable` (`peek/lookable.ts`), which is this answer HELD through
 *  a `loading` frame so an open screen is not torn down for one; a guard
 *  that must not vouch for a PTY that has gone asks this one. */
export function hasLiveArm(standing: FleetTerminalStanding): boolean {
  return liveArm(standing) !== undefined;
}

/** A REPORTING PROGRAM'S standing, through the one fold the watch's lists are
 *  built from (`programAttentionClass`): the level the watch reads it at, and
 *  the dot it paints. `null` for no program, or an `idle` one — nothing to
 *  tell, so the terminal reads as a shell. */
function programStanding(
  program: TerminalProgram | null,
): { level: ConductorReadingLevel; tone: keyof typeof STATUS_DOT } | null {
  if (program === null) return null;
  switch (programAttentionClass(program.state)) {
    case "asking":
      return { level: "asking", tone: "alert" };
    case "working":
    case "linger":
      return { level: "working", tone: "busy" };
    case "finished":
      return { level: "stopped", tone: "alert-linger" };
    case "idle":
      return null;
  }
}

/** THE WATCH'S LEVEL FOR THE WORDS THE BROWSER SHOWS — which level of kolu's
 *  own watch (`ConductorReadingLevel`) a terminal standing as it does here
 *  would be read at, or `null` where the watch has no level for it (still
 *  loading, a host not connected, an agent state no level holds). The watch
 *  reads padi's frame and the browser reads the record, so the two can
 *  disagree for a moment; a time from the watch belongs beside these words
 *  only when they name the same level. */
export function watchLevelOf(
  standing: FleetTerminalStanding,
): ConductorReadingLevel | null {
  switch (standing.kind) {
    // The watch's own level for a terminal padi parked: kolu restarted the
    // host under it, the record is kept, and the restore is what brings it
    // back.
    case "cut-off":
      return "cut-off";
    case "gone":
      return "gone";
    case "loading":
    case "unreachable":
      return null;
    case "here": {
      const arm = liveArm(standing);
      if (arm === undefined) return "asleep";
      // No agent: a program reporting its status stands where the watch's
      // lists put it. With none, no agent YET where kolu typed the resume
      // command is the watch's `resuming`, not a prompt an agent left.
      if (arm.agent === null)
        return (
          programStanding(arm.program)?.level ??
          (arm.restoreTarget?.kind === "exact" ? "resuming" : "shell")
        );
      switch (agentBucket(arm.agent.state)) {
        case "working":
          return "working";
        case "awaiting":
          return "asking";
        case "waiting":
          return "stopped";
        case "starting":
          return "starting";
        case "fresh":
          return "fresh";
        case "other":
          return null;
      }
    }
  }
}

/** The status line's words for a terminal, read off the one standing reading. */
export function terminalStatus(
  standing: FleetTerminalStanding,
): TerminalStatus {
  switch (standing.kind) {
    case "cut-off":
      return {
        tone: "none",
        state: "cut off · waiting to be restored",
        progress: null,
        doing: null,
      };
    case "gone":
      return {
        tone: "none",
        state: "terminal gone",
        progress: null,
        doing: null,
      };
    case "loading":
      return {
        tone: "none",
        state: "finding the terminal…",
        progress: null,
        doing: null,
      };
    case "unreachable":
      return {
        tone: "none",
        state: "its host is not connected",
        progress: null,
        doing: null,
      };
    case "here": {
      const arm = liveArm(standing);
      if (arm === undefined)
        return {
          tone: "none",
          state: "asleep",
          progress: null,
          doing: null,
        };
      const agent = arm.agent;
      if (agent !== null) {
        const tasks = agent.taskProgress;
        return {
          tone: stateTones[agent.state],
          state: stateLabels[agent.state] ?? agent.state,
          progress:
            tasks === null
              ? null
              : {
                  text: formatTaskProgress(tasks),
                  title: taskProgressTitle(tasks),
                },
          doing: agent.summary,
        };
      }
      // A PROGRAM reporting its status: its name and kolu's words for its
      // state and what it waits for (`programStateWords`, the row's own
      // wording), how far it says it is — in its own slot, so the words are
      // read without the percentage — and its own line: plain text, never
      // markup.
      const program = arm.program;
      const standingOfProgram = programStanding(program);
      if (program !== null && standingOfProgram !== null) {
        const words = programStateWords({ ...program, progress: null });
        return {
          tone: standingOfProgram.tone,
          state: program.name === null ? words : `${program.name} · ${words}`,
          progress:
            program.progress === null
              ? null
              : {
                  text: `${program.progress}%`,
                  title: `${program.progress}% done, as the program reports`,
                },
          doing: program.msg,
        };
      }
      // AT THE PROMPT there is no command to name. Anything else in front
      // is said as the Dock's row says it — the program's own title, else
      // its name (`rowSubline`, the one reading of a shell's words). A
      // terminal kolu is resuming an agent in says so: the agent is coming.
      const front = arm.foreground;
      return {
        tone: "none",
        state: arm.restoreTarget?.kind === "exact" ? "resuming" : "no agent",
        progress: null,
        doing:
          front === null || front.shell
            ? "at the shell"
            : rowSubline(standing.meta).text,
      };
    }
  }
}

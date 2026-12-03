/**
 * ENDING A PROCESS GROUP PADI STARTED — the one way padi does it: SIGTERM the
 * whole group, then SIGKILL it if the grace passed. A spawn asked for
 * `detached` leads its own session, so `-<pid>` is that group and every
 * descendant in it: the shell a question asked, the list command it started,
 * and whatever those started.
 *
 * `stop` is the polite attempt — the ladder — and `kill` is the outright end,
 * for a caller that has already answered and owes nothing a grace. ESRCH is
 * success: the group is already gone.
 */

import type { ChildProcess } from "node:child_process";

/** How long a group gets after SIGTERM before SIGKILL. A shell started with
 *  `-i` ignores SIGTERM, so this leg usually expires. */
export const GROUP_GRACE_MS = 2_000;

/** ... and how long SIGKILL itself gets before a caller that must answer
 *  answers anyway: a process the kernel was asked to destroy and has not is a
 *  hang, and the caller is owed a word either way. */
export const GROUP_KILL_MS = 1_000;

export interface GroupEnding {
  /** SIGTERM the whole group now; SIGKILL it after the grace. */
  readonly stop: () => void;
  /** SIGKILL the whole group now, dropping a pending SIGKILL. */
  readonly kill: () => void;
}

/** The one ladder. `child` must have been spawned `detached` (its own
 *  session) for the group to be more than the child itself. */
export function endProcessGroup(child: ChildProcess): GroupEnding {
  let pending: NodeJS.Timeout | undefined;
  const signal = (one: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, one);
      else child.kill(one);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ESRCH") throw cause;
    }
  };
  const kill = (): void => {
    if (pending !== undefined) {
      clearTimeout(pending);
      pending = undefined;
    }
    signal("SIGKILL");
  };
  return {
    stop: () => {
      signal("SIGTERM");
      pending ??= setTimeout(kill, GROUP_GRACE_MS);
    },
    kill,
  };
}

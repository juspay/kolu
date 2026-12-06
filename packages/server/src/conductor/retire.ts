/**
 * A MERGED WORK'S WORKTREE, retired on its machine — `kolu-conductor`'s
 * {@link WorktreeRetire} port, implemented over the fleet's padi clients.
 *
 * The record is the conductor's (it decides WHEN a tidy is owed and what the
 * verdict means); this module is the one hop to the machine the work runs on,
 * which does the careful checking and the removal itself
 * (`git.worktreeRetire`). No git runs here, and no folder is named here from
 * anything but the work's own key.
 *
 * A host that is not connected REJECTS with a sentence rather than answering
 * "kept": the work's own record then says `host {words}`, which is a machine
 * that did not answer — a waiting reason, asked about again the next time the
 * Conductor closes a terminal on that host.
 *
 * THE CALL HAS NO DEADLINE OF ITS OWN. It is an Effect RPC request over the
 * host's standing link, and the surface has no per-call timeout (the
 * heartbeat's probe is a separate request), so a removal that takes a minute
 * is waited out rather than cut in half. */
import { Effect, Result } from "effect";
import type { WorktreeRetire } from "kolu-conductor";
import type { FleetHosts } from "kolu-mcp";
import type { Logger } from "pino";

export function worktreeRetireOverHosts(deps: {
  /** The fleet, for the client behind a host key — the SAME map the work's
   *  files and terminals are read over. */
  readonly hosts: Pick<FleetHosts, "padi" | "display" | "state">;
  readonly log: Logger;
}): WorktreeRetire {
  const { hosts, log } = deps;

  const clientOf = (host: string) => {
    const padi = hosts.padi(host);
    if (padi === null) {
      throw new Error(
        `${hosts.display(host)} is ${hosts.state(host)}, not connected — kolu cannot retire the work's worktree until it reaches that host again`,
      );
    }
    return padi;
  };

  return {
    retire: async ({ host, repo, branch, pushed, savedFrom }) => {
      const padi = clientOf(host);
      log.info({ host, repo, branch }, "conductor: retiring a work's worktree");
      const answer = await Effect.runPromise(
        Effect.result(
          padi.surface.git.worktreeRetire({
            repoPath: repo,
            branch,
            pushed,
            savedFrom,
          }),
        ),
      );
      if (Result.isFailure(answer))
        throw new Error(
          `kolu could not retire the worktree on ${hosts.display(host)}: ${String(answer.failure)}`,
        );
      return answer.success;
    },
  };
}

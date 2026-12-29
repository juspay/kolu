/** Worktree operations — create and remove git worktrees with associated terminals. */

import { sleepingArm, type TerminalMetadata } from "@kolu/padi-client/surface";
import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import { toast } from "solid-sonner";
import type { UiAction } from "../runAction";
import { activePadiRpc } from "../wire";
import type {
  TerminalCreateRefused,
  TerminalDiscardFailed,
} from "./useTerminalCrud";
import type { TerminalStore } from "./useTerminalStore";

/** Whether the close dialog may offer worktree removal, as the host answered.
 *  `root` is the worktree's top folder — the one the dialog names and the
 *  removal acts on. A removal is withheld while another terminal on the host
 *  stands anywhere inside the worktree, or when the host could not say
 *  (`words` is why). */
export type WorktreeRemovalEligibility =
  | { eligible: true; root: string }
  | { eligible: false; reason: "sharedWithOtherTerminals" }
  | { eligible: false; reason: "checkFailed"; words: string };

/** WHETHER CLOSING A FAMILY MAY REMOVE ITS WORKTREE, from the host's answer.
 *  `standing` is every terminal the host says stands inside `worktreeRoot`
 *  (any arm, any depth); `family` is the tile being closed — its root and
 *  every split, which go with it. Anyone left keeps the worktree. */
export function worktreeRemovalOf(
  worktreeRoot: string,
  standing: readonly TerminalId[],
  family: readonly TerminalId[],
): WorktreeRemovalEligibility {
  const closing = new Set(family);
  return standing.some((id) => !closing.has(id))
    ? { eligible: false, reason: "sharedWithOtherTerminals" }
    : { eligible: true, root: worktreeRoot };
}

export function useWorktreeOps(deps: {
  store: TerminalStore;
  handleCreate: (
    cwd?: string,
  ) => Effect.Effect<TerminalId, TerminalCreateRefused>;
  /** Close a live terminal AND its splits — the one per-arm, deepest-first close
   *  path the canvas uses (a split slept on its own is discarded, not killed). */
  handleKillWithSubs: (id: TerminalId) => UiAction;
  /** Discard a SLEEPING terminal's record — the dormant arm has no PTY, so the
   *  worktree-removal close path routes it here instead of the live kill RPC.
   *  FAILS when the discard failed (and was toasted) so the caller aborts before
   *  removing the worktree out from under a still-live record — a fact this
   *  module cannot forget to check, where the old `Promise<boolean>` was one it
   *  could. */
  handleDiscard: (id: TerminalId) => Effect.Effect<void, TerminalDiscardFailed>;
}) {
  const { store } = deps;

  function handleCreateWorktree(
    repoPath: string,
    name: string,
    initialCommand?: string,
  ): UiAction {
    return Effect.suspend(() => {
      const id = toast.loading("Creating worktree…");
      return Effect.gen(function* () {
        const result = yield* activePadiRpc.git.worktreeCreate({
          repoPath,
          name,
        });
        toast.success(`Created worktree at ${result.path}`, { id });
        const newTerminalId = yield* deps.handleCreate(result.path);
        // Recent repos update reactively via trackRecentRepo → publishSystem

        // Optional initial command (phase 2 of #452): write the agent command
        // to the new terminal's input so the agent starts immediately.
        //
        // PTY input is buffered: the shell reads `initialCommand\r` at its
        // first prompt once rc initialization completes. Works reliably in
        // practice, but has a latent race on slow-rc systems (NixOS with
        // many sourced files) where init output can interleave with command
        // echo. If that becomes visible in dogfooding, promote to a
        // server-side createTerminal parameter gated on a shell-ready
        // signal (OSC 133;A prompt mark) — a contract change deliberately
        // deferred out of phase 2 scope.
        if (initialCommand !== undefined) {
          yield* activePadiRpc.lifecycle
            .sendInput({ id: newTerminalId, data: `${initialCommand}\r` })
            .pipe(
              Effect.catch((err) =>
                Effect.sync(() => {
                  toast.error(`Failed to start agent: ${toError(err).message}`);
                }),
              ),
            );
        }
      }).pipe(
        // Toast surfaces the message and RECOVERS — the caller (palette
        // value-mode onSubmit) is fire-and-forget, and user-typed names make
        // WORKTREE_NAME_COLLISION a normal-flow error rather than a bug.
        //
        // A `TerminalCreateRefused` from the create arm lands here too, and
        // deliberately: the worktree exists but its terminal does not, which is
        // exactly what "Failed to create worktree" should read as at this point
        // in the sequence — the operation the user asked for did not complete.
        Effect.catch((err) =>
          Effect.sync(() => {
            toast.error(`Failed to create worktree: ${toError(err).message}`, {
              id,
            });
          }),
        ),
      );
    });
  }

  /** What the close dialog may offer for `id`'s worktree — asked of the host
   *  (`git.worktreeTerminals`), which sees every terminal on it at any depth
   *  inside the worktree, asleep ones too, by real path. `meta` is the
   *  snapshot the dialog shows: the folder it names and the `root` this
   *  answers are the one value, read once. `undefined`, with no call, for a
   *  terminal that is not in a resolved linked worktree. A failed ask is
   *  `checkFailed` with its words: unknown keeps the worktree. */
  function worktreeRemovalFor(
    id: TerminalId,
    meta: TerminalMetadata,
  ): UiAction<WorktreeRemovalEligibility | undefined> {
    return Effect.suspend(() => {
      const git = meta.git;
      if (git.kind !== "repo" || !git.info.isWorktree)
        return Effect.succeed(undefined);
      const worktreeRoot = git.info.repoRoot;
      const family = store.getTilePaneIds(id);
      return activePadiRpc.git.worktreeTerminals({ worktreeRoot }).pipe(
        Effect.map(
          ({ ids }): WorktreeRemovalEligibility =>
            worktreeRemovalOf(worktreeRoot, ids, family),
        ),
        Effect.catch((err) =>
          Effect.succeed<WorktreeRemovalEligibility>({
            eligible: false,
            reason: "checkFailed",
            words: toError(err).message,
          }),
        ),
      );
    });
  }

  /** Close a terminal and remove the worktree the close dialog named.
   *  `worktreeRoot` is the folder the dialog showed and asked the host about,
   *  passed through so the removal acts on exactly what the person saw. The
   *  host refuses again by itself (`WorktreeInUse`) if a terminal has moved in
   *  since.
   *
   *  A SLEEPING terminal has no PTY to kill, so it takes the DISCARD path (F8) —
   *  routing it through the live `terminal.kill` RPC would try to kill a
   *  non-existent PTY and log a spurious pty-host kill error before unregistering.
   *  Sleep freezes the terminal's whole family, so that discard also drops its
   *  dormant splits (server-side subtree + `handleDiscard`'s local eviction).
   *  An active terminal takes the same family close the canvas uses
   *  (`handleKillWithSubs`): per-arm and deepest-first, so a split slept on its
   *  own is discarded rather than sent a kill the server refuses. */
  function handleKillWorktree(id: TerminalId, worktreeRoot: string): UiAction {
    return Effect.gen(function* () {
      if (sleepingArm(store.getMetadata(id))) {
        // No PTY to kill — discard the dormant subtree, then fall through to
        // remove the worktree. If the discard failed (toasted by handleDiscard),
        // the failure SHORT-CIRCUITS this whole program (F10): removing the
        // worktree now would strand the still-present terminal at a deleted cwd.
        // The user can retry the close once the server is reachable again.
        // `catchTag` recovers it to a plain early return, because the toast has
        // already been shown.
        const stop = yield* deps.handleDiscard(id).pipe(
          Effect.as(false),
          Effect.catchTag("TerminalDiscardFailed", () => Effect.succeed(true)),
        );
        if (stop) return;
      } else {
        yield* deps.handleKillWithSubs(id);
      }
      const tid = toast.loading("Removing worktree…");
      yield* activePadiRpc.git.worktreeRemove({ worktreeRoot }).pipe(
        Effect.tap(() =>
          Effect.sync(() => toast.success("Worktree removed", { id: tid })),
        ),
        Effect.catchTag("WorktreeInUse", (kept) =>
          Effect.sync(() => {
            toast.warning("Worktree kept — another terminal is still in it", {
              id: tid,
              description: kept.message,
            });
          }),
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            toast.error(`Failed to remove worktree: ${toError(err).message}`, {
              id: tid,
            });
          }),
        ),
      );
    });
  }

  return {
    worktreeRemovalFor,
    handleCreateWorktree,
    handleKillWorktree,
  };
}

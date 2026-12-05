/**
 * A MERGED WORK'S WORKTREE, retired on the machine it lives on — the port,
 * and nothing else.
 *
 * A port in a file of its own, the way {@link ./workFiles.ts} is: its
 * implementor lives in another package (`kolu-server`'s `conductor/retire.ts`,
 * over the padi client of the machine the work runs on), and a reader
 * following one end to the other should not have to find the declaration
 * inside a module about something else.
 *
 * Everything about it is volatile in a way the record is not: which daemon
 * answers, whether git on that machine would let the folder go, whether a
 * terminal or a program is still standing in it. What the record holds is the
 * verdict and, once removed, that the folder is absent.
 */

import type { CheckHead, WorktreeKeptWhy } from "kolu-work";

/** WHY THE WORK'S MACHINE KEPT THE FOLDER — exactly the arms that machine can
 *  answer (kolu's own reasons — files it could not save, a host it could not
 *  reach — never cross this line). A subset of the record's
 *  {@link WorktreeKeptWhy}, so a verdict is stored as it arrives. */
export type RetireKeptWhy = Extract<
  WorktreeKeptWhy,
  {
    readonly kind:
      | "main-checkout"
      | "changes"
      | "unpushed"
      | "terminals"
      | "processes"
      | "processes-unknown"
      | "git-refused"
      | "folder-moved";
  }
>;

/** What the machine's careful action came to. */
export type RetireAnswer =
  | { readonly kind: "removed"; readonly branch: "deleted" | "kept" }
  | { readonly kind: "kept"; readonly why: RetireKeptWhy }
  /** The branch is checked out nowhere on that machine. */
  | { readonly kind: "absent" };

/** WHAT A TIDY ASKS THE MACHINE — the work's key and the merge's head.
 *  `repo` is the repository's root as the key names it, and `savedFrom` is the
 *  folder kolu listed and saved the work's files from: a GUARD, never the
 *  target, so a machine whose git names a different folder removes nothing. */
export interface RetireAsked {
  readonly host: string;
  readonly repo: string;
  readonly branch: string;
  readonly pushed: CheckHead;
  readonly savedFrom: string;
}

export interface WorktreeRetire {
  /** Retire the work's worktree if nothing in it could be lost. Rejects with
   *  a sentence when the machine cannot be asked at all (its host is not
   *  connected) or the action itself failed — the store records that as a
   *  host that did not answer, and asks again later. */
  retire(at: RetireAsked): Promise<RetireAnswer>;
}

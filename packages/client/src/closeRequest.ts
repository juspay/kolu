/** THE PENDING CLOSE — one close request at a time, the latest wins.
 *
 *  Closing a terminal in a worktree opens its dialog only once the host has
 *  said who else stands in the worktree, so the person's decision and the
 *  host's answer run on two clocks. Bound into one write, a late answer could
 *  open over a dialog already on screen — close A (its answer on the way),
 *  close B (its dialog opens at once), and A's answer swaps the dialog to A,
 *  so the next click closes A, or removes A's worktree. The dialog's own rule
 *  is that it never shifts under the person's eyes while they decide.
 *
 *  So: a new request drops the pending one, and so does anything the person
 *  does with the dialog (`drop`: cancel, close, close-and-remove); an answer
 *  never opens over an open dialog. Dropping LATCHES the request retired
 *  before it interrupts the fiber: the interrupt is asynchronous, so an answer
 *  already past its last suspension can still arrive, and the latch is what
 *  refuses it (the `codeTabOpenController` pattern).
 *
 *  A plain closure, outside the shell, as `createImportSessionAction` is: the
 *  shell's reactive budget stays where it is (`App.shell.test.ts`), and the
 *  ordering is unit-testable on its own. */

import { Effect, type Fiber } from "effect";
import { runAction, type UiAction } from "./runAction";

export interface CloseRequest<Target> {
  /** Ask, then open the dialog for `target` with the answer — unless a newer
   *  request, a `drop`, or an open dialog got there first. Returns the ask's
   *  fiber for a caller that must wait for the answer to land (the tests);
   *  the shell ignores it. */
  request: (target: Target) => Fiber.Fiber<unknown, never>;
  /** Forget the pending request, if any. */
  drop: () => void;
}

export function createCloseRequest<Target, Answer>(deps: {
  /** What the dialog needs from the host before it opens. */
  ask: (target: Target) => UiAction<Answer>;
  /** Open the dialog. */
  open: (target: Target, answer: Answer) => void;
  /** Is a dialog on screen now? */
  isOpen: () => boolean;
}): CloseRequest<Target> {
  type Pending = {
    retired: boolean;
    fiber: Fiber.Fiber<unknown, never> | null;
  };
  let pending: Pending | null = null;

  const drop = (): void => {
    const current = pending;
    if (current === null) return;
    pending = null;
    current.retired = true;
    current.fiber?.interruptUnsafe();
  };

  const request = (target: Target): Fiber.Fiber<unknown, never> => {
    drop();
    const mine: Pending = { retired: false, fiber: null };
    pending = mine;
    // `runAction` runs on this stack until the first suspension, so an answer
    // that needs no host (a terminal in no worktree) opens the dialog here,
    // before the fiber is even stored.
    const fiber = runAction(
      "close terminal",
      deps.ask(target).pipe(
        Effect.tap((answer) =>
          Effect.sync(() => {
            if (mine.retired) return;
            if (pending === mine) pending = null;
            if (deps.isOpen()) return;
            deps.open(target, answer);
          }),
        ),
      ),
    );
    if (pending === mine) mine.fiber = fiber;
    return fiber;
  };

  return { request, drop };
}

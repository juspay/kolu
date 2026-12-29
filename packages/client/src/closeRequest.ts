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
 *  never opens over an open dialog. Dropping FORGETS the request before it
 *  interrupts the fiber: the interrupt is asynchronous, so an answer already
 *  past its last suspension can still arrive, and an answer from a request
 *  that is no longer the pending one is refused (the `codeTabOpenController`
 *  latch).
 *
 *  While a request is pending it holds the dialog's place (`hold`, the dialog
 *  stack's), so nothing that asks "is a dialog open" — the palette's refocus,
 *  above all — gives the keyboard to a terminal in the moment before the
 *  dialog appears.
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
  /** Count the dialog as open while its answer is on its way; returns the
   *  release (`useDialogStack().hold`). */
  hold: () => () => void;
}): CloseRequest<Target> {
  type Pending = {
    fiber: Fiber.Fiber<unknown, never> | null;
    release: () => void;
  };
  /** The one pending request — its identity is the latch: an answer whose
   *  request is no longer this one is refused. */
  let pending: Pending | null = null;

  const drop = (): void => {
    const current = pending;
    pending = null;
    current?.release();
    current?.fiber?.interruptUnsafe();
  };

  const request = (target: Target): Fiber.Fiber<unknown, never> => {
    drop();
    const mine: Pending = { fiber: null, release: deps.hold() };
    pending = mine;
    // `runAction` runs on this stack until the first suspension, so an answer
    // that needs no host (a terminal in no worktree) opens the dialog here,
    // before the fiber is even stored.
    const fiber = runAction(
      "close terminal",
      deps.ask(target).pipe(
        Effect.tap((answer) =>
          Effect.sync(() => {
            if (pending !== mine) return;
            pending = null;
            if (!deps.isOpen()) deps.open(target, answer);
          }),
        ),
        // Give the place back once the dialog has taken it over — and on a
        // refusal, an interrupt or a defect too, so no hold outlives its ask.
        Effect.ensuring(Effect.sync(() => mine.release())),
      ),
    );
    mine.fiber = fiber;
    return fiber;
  };

  return { request, drop };
}

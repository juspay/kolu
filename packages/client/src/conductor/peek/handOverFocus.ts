/** THE KEYBOARD FOLLOWS A HAND-OVER: when a terminal passes from the
 *  conductor to you, the screen in front of you takes the keys — one policy
 *  for both views of a terminal (`../LivePane.tsx`, `./TerminalPeek.tsx`).
 *
 *  Only the step FROM the conductor TO you is a hand-over, so the decision is
 *  a fold that counts those steps, and the effect wakes on the count without
 *  carrying a value. The act is a DOM act made inline: a view whose screen
 *  reports its focus back into reactive state sees the ledgered `info`
 *  `EFFECT_RELAY_TEAR`. `defer`: a view's first frame is nobody's hand-over.
 */

import { type Accessor, createEffect, createMemo, untrack } from "solid-js";

export function createHandOverFocus(i: {
  /** This view's name for the turn, in dev diagnostics. */
  readonly name: string;
  /** Who drives the terminal this view draws. */
  readonly driver: Accessor<string>;
  /** Give the screen the keyboard. */
  readonly focus: () => void;
  /** When a hand-over must NOT move the keyboard — the live pane while the
   *  peek is up, because the peek is in front of the pane and puts the keys
   *  in its own screen. READ AT THE HAND-OVER and not depended on: a peek
   *  opening or closing is not itself a reason to take the keys. */
  readonly suppress?: () => boolean;
}): void {
  const turns = createMemo<{ driver: string; count: number }>(
    (prev) => {
      const now = i.driver();
      const took =
        now === "you" &&
        prev?.driver === "conductor" &&
        !untrack(() => i.suppress?.() ?? false);
      return { driver: now, count: (prev?.count ?? 0) + (took ? 1 : 0) };
    },
    { name: `${i.name}Turns` },
  );
  const count = createMemo(() => turns().count, { name: `${i.name}Count` });
  createEffect(
    () => count(),
    () => {
      i.focus();
    },
    { name: i.name, defer: true },
  );
}

/** THE KEYBOARD FOLLOWS A HAND-OVER — the moment a terminal becomes the
 *  person's, wherever **Take over** was pressed, the screen in front of them
 *  takes the keys.
 *
 *  One policy, one spelling, for both views of a terminal (`../LivePane.tsx`,
 *  `./TerminalPeek.tsx`). The DECISION is derived here, because `driver`
 *  alone cannot say it: only the step FROM the conductor TO you is a
 *  hand-over, and a driver write that is not one must move nothing. So the
 *  fold mints a record per driver write and the COUNT is a memo of its own —
 *  an edge the effect below can be woken by without carrying a value.
 *
 *  THE ACT IS A DOM ACT, written where it is made: the arm takes no value and
 *  the focus it moves comes from the DOM, which is why a view whose screen
 *  reports its focus back into reactive state sees `EFFECT_RELAY_TEAR` graded
 *  `info` for as long as it repeats, and a view whose screen reports nowhere
 *  sees nothing at all. `defer`: a view's first frame is nobody's hand-over.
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

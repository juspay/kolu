/** RetainedHost — the one element a view is drawn in when it is KEPT while
 *  nobody is looking at it, rather than unmounted and rebuilt on the way back.
 *
 *  A kept view owes the person everything they left in it: what was open,
 *  where it was scrolled, what was half typed. Keeping the subtree mounted
 *  keeps all of that for free. The hiding is what this element owns, and it
 *  hides in ONE way:
 *
 *  - `content-visibility: hidden`, never `display: none`. The host keeps its
 *    own box, and a skipped subtree keeps the layout it last had, so nothing
 *    inside reads a zero size or a `scrollTop` of 0 while hidden, and coming
 *    back does not lay out a subtree that had been given no size. The subtree
 *    is still skipped: not painted, not hit-tested, not in the tab order, not
 *    found by find-in-page.
 *  - `inert`, the input half of the same fact. A hidden layer must not take a
 *    press or the focus meant for what is under it, and `inert` also removes
 *    the subtree from the accessibility tree.
 *  - No `aria-hidden`. `inert` already hides the subtree from assistive
 *    technology, and the browser refuses `aria-hidden` on an ancestor of the
 *    focused element with a console warning, which is exactly the instant a
 *    view is hidden with focus still inside it.
 *
 *  The host draws its own background and border even while hidden; only its
 *  contents are skipped. A caller that paints the host paints it always.
 *
 *  THE CALLER OWNS LAYOUT, through `class`, with one exception: `stacked`.
 *  Several kept views that share one slot cannot all be in the flow, so a
 *  stacked host that is shown is `position: relative` and sizes the slot,
 *  and a hidden one leaves the flow and takes the slot's size
 *  (`position: absolute; inset: 0`).
 *
 *  It answers "is this box skipped", and only that. "Is anybody looking at
 *  this view" is a different fact with its own owner at each call site: a
 *  view can be the shown one in a panel that is itself out of sight. */

import { type Component, omit } from "solid-js";
import type { JSX } from "@solidjs/web";

type DivAttributes = JSX.HTMLAttributes<HTMLDivElement>;

export type RetainedHostProps = Omit<
  DivAttributes,
  "class" | "style" | "inert" | "aria-hidden" | "children"
> & {
  /** Whether this view is the one being looked at. */
  shown: boolean;
  /** One of several kept views sharing a slot: hidden, it leaves the flow
   *  and takes the slot's size (`position: absolute; inset: 0`); shown, it
   *  is `position: relative` and sizes the slot. */
  stacked?: boolean;
  /** Out of reach while shown too (the caller's own reason). */
  inert?: boolean;
  /** The element's one class authority: layout and paint are the caller's. */
  class?: DivAttributes["class"];
  /** The host writes its own inline style and takes no other. */
  style?: never;
  /** Never set: `inert` is what hides the subtree from assistive technology. */
  "aria-hidden"?: never;
  children: JSX.Element;
};

/** What the host reads itself; everything else is the div's attribute bag. */
const OWN_KEYS = [
  "shown",
  "stacked",
  "inert",
  "class",
  "children",
] as const satisfies readonly (keyof RetainedHostProps)[];

export const RetainedHost: Component<RetainedHostProps> = (props) => {
  const rest = omit(props, ...OWN_KEYS);
  // After the spread, deliberately: these three are the host's own, and no
  // attribute handed in may stand in for them.
  return (
    <div
      {...rest}
      class={props.class}
      style={{
        "content-visibility": props.shown ? "visible" : "hidden",
        position: props.stacked
          ? props.shown
            ? "relative"
            : "absolute"
          : undefined,
        inset: props.stacked ? "0" : undefined,
      }}
      inert={!props.shown || props.inert === true}
    >
      {props.children}
    </div>
  );
};

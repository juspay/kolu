/** THE TWO-PHASE VERB, and its eager face.
 *
 *  A Solid 2 effect callback is a strict-read window, so a verb a caller may
 *  need to run from one comes in two phases: `planX(args)` does the READS and
 *  hands back the writes, and the caller runs that in its effect. A handler
 *  may read freely, so for it the two phases are one call — which is what
 *  this is. Written once here rather than as a hand-rolled body per verb: the
 *  rule the split encodes is the LIBRARY's, and when it moves there is one
 *  shape to move, not one per verb.
 *
 *  A verb whose plan hands back more than the writes (`planFocusTerminalSilently`
 *  answers the tile too) keeps its own body — this is for the plain
 *  `(...args) => () => void` shape only. */
export const eager =
  <A extends unknown[]>(plan: (...args: A) => () => void) =>
  (...args: A): void => {
    plan(...args)();
  };

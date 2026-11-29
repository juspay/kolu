/** THE MOTION GATE, in its two faces — one query, one definition.
 *
 *  `reducedMotion` is the SIGNAL: the media query watched, so a derive that
 *  reads it re-runs when the setting changes under a running page. Every
 *  reactive reader takes this one (`CanvasTile`'s entrance and exhale cues).
 *
 *  `prefersReducedMotion` is the one-shot read, for imperative code that is
 *  not in a reactive scope and must not open one (`animatePan`, called from
 *  handlers inside a strict-read window).
 *
 *  One query behind both: the signal is built at module load, beside
 *  `useMobile`'s queries and for the same reason — one listener for the page,
 *  not one per tile, and never two readings that can disagree inside a
 *  frame. */

import { createMediaQuery } from "@solid-primitives/media";
import { type Accessor, untrack } from "solid-js";

const QUERY = "(prefers-reduced-motion: reduce)";

const hasMatchMedia = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function";

/** Watched: a page whose setting changes while it is open re-folds. Where
 *  there is no `matchMedia` at all (a non-DOM test environment), motion is
 *  allowed — the same answer the one-shot read gives. */
export const reducedMotion: Accessor<boolean> = hasMatchMedia()
  ? createMediaQuery(QUERY)
  : () => false;

/** Shared canvas motion gate for imperative code — pan's jump-to-target. One
 *  query for the page: this is the signal's latest value, read untracked so a
 *  handler or timer cannot accidentally subscribe to it. */
export function prefersReducedMotion(): boolean {
  return untrack(reducedMotion);
}

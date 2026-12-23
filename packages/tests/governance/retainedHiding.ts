/**
 * The retained-hiding law — a view kept while hidden hides through ONE piece.
 *
 * A view that is kept mounted while nobody looks at it (a background
 * terminal, the side panel's other tab, the Conductor behind a host tab, a
 * shut dialog) is drawn in `RetainedHost` (`@kolu/solid-retained`). That
 * component is the only place that writes `content-visibility`, and it pairs
 * it with `inert` and never with `aria-hidden`.
 *
 * The lines it replaces were written by hand at nine places, and the copies
 * had drifted: some set `aria-hidden` (which the browser refuses on an
 * ancestor of the focused element, with a console warning), some did not;
 * one spelled the stacking differently from the other three. A tenth copy
 * type-checks, lints clean and looks right on screen, so nothing but a scan
 * would stop it.
 *
 * **What is a hit.** `content-visibility` or `contentVisibility` anywhere
 * outside a comment, in a non-test TypeScript source or a stylesheet under a
 * package's `src`, outside `packages/solid-retained`. String literals are
 * read, not blanked: a style key IS a string literal
 * (`"content-visibility": …`), and so is a `setProperty` name, an arbitrary
 * Tailwind class and an inline style string.
 *
 * **What is not.** A mention in a comment: the call sites say why their view
 * is kept, and may name the property while they do. Test files, which read
 * the property back to assert it.
 *
 * **Residual risk.** A string that only talks about the property (an error
 * message, say) is a hit too; say it in a comment instead. A name built at
 * run time (`"content-" + "visibility"`) is not seen.
 */

import { blankComments } from "./runEdges";
import { collectHits, lineOf, oneLine } from "./scanText";

export interface RetainedHidingHit {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

const PROPERTY = /content-visibility|contentVisibility/g;

/** The package that owns the property. */
const OWNER = "packages/solid-retained/";

/** Whether a repo-relative path is a package source the law reads. */
export function isRetainedHidingScope(file: string): boolean {
  return (
    file.startsWith("packages/") &&
    file.includes("/src/") &&
    !file.startsWith(OWNER)
  );
}

/** Every line of `source` that names the property outside a comment. */
export function findRetainedHidingHits(source: string): RetainedHidingHit[] {
  const code = blankComments(source);
  const lines = source.split("\n");
  const seen = new Set<number>();
  const hits: RetainedHidingHit[] = [];
  for (const match of code.matchAll(PROPERTY)) {
    const line = lineOf(code, match.index);
    if (seen.has(line)) continue;
    seen.add(line);
    hits.push({ path: "", line, text: oneLine(lines[line - 1] ?? "") });
  }
  return hits;
}

/** Scan every package source and stylesheet outside the owner. */
export function collectRetainedHidingHits(
  repoRoot: string,
): RetainedHidingHit[] {
  return collectHits(repoRoot, findRetainedHidingHits, {
    roots: ["packages"],
    skipTests: true,
    stylesheets: true,
  }).filter((hit) => isRetainedHidingScope(hit.path));
}

/** Throw unless `RetainedHost` is the only writer of `content-visibility`. */
export function validateRetainedHidingHits(
  hits: readonly RetainedHidingHit[],
): void {
  if (hits.length === 0) return;
  const listing = hits
    .map((h) => `  ${h.path}:${h.line}  ${h.text}`)
    .join("\n");
  throw new Error(
    "`content-visibility` written outside `@kolu/solid-retained` — a view " +
      "kept while hidden hides through one piece, so the hiding cannot " +
      "drift from site to site:\n" +
      `${listing}\n` +
      "Draw the view in `<RetainedHost shown={…}>` (add `stacked` when " +
      "several kept views share one slot) and keep layout in its `class`. " +
      "It writes `content-visibility` and `inert` itself, and never " +
      "`aria-hidden` (`packages/solid-retained/README.md`).",
  );
}

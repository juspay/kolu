/**
 * The retained-hiding law — a view kept while hidden hides through ONE piece.
 *
 * A view that is kept mounted while nobody looks at it (a background
 * terminal, the side panel's other tab, the Conductor behind a host tab, a
 * shut dialog) is drawn in `RetainedHost` (`@kolu/solid-retained`). That
 * component is the only place that writes `content-visibility`, and it pairs
 * it with `inert` and never with `aria-hidden`.
 *
 * **Why a scan.** A hand-written copy of those lines is a second owner of the
 * same decision, free to make it differently: to hide with no `inert`, so a
 * hidden layer's own box still takes the press meant for what is under it;
 * to add `aria-hidden`, which the browser refuses on an ancestor of the
 * focused element with a console warning; to hide from a stylesheet, where
 * nobody reading the call site sees it. Each of those type-checks, lints
 * clean and looks right on screen. Nothing but reading the source finds it.
 *
 * **What is a hit.** `content-visibility` or `contentVisibility` anywhere
 * outside a comment, outside `packages/solid-retained`, in either of:
 * - a non-test TypeScript source under a package's `src`;
 * - a stylesheet anywhere in a package. A stylesheet need not sit under
 *   `src` to be the app's: the client imports `packages/theme/theme.css`,
 *   which sits at its package's root.
 *
 * String literals are read, not blanked: a style key IS a string literal
 * (`"content-visibility": …`), and so is a `setProperty` name, an arbitrary
 * Tailwind class and an inline style string.
 *
 * **What is not.** A mention in a comment: the call sites say why their view
 * is kept, and may name the property while they do. Test files, which read
 * the property back to assert it.
 *
 * **Residual risk.** A string that only talks about the property (an error
 * message, say) is a hit too; say it in a comment instead. A name built at
 * run time (`"content-" + "visibility"`) is not seen. A stylesheet is read
 * with the reader the TypeScript scans share, to which `//` starts a comment:
 * a declaration written after a `//` on the same line (after a
 * `url(http://…)`, say) is not seen. The formatter puts each declaration on a
 * line of its own. And `content-visibility: auto` is a hit too, though it
 * hides nothing: the scan reads the property, not its value. There is none
 * in the tree today.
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

/** Whether a repo-relative path is one the law reads: a package's stylesheet
 *  wherever it sits, or a TypeScript source under its `src`. */
export function isRetainedHidingScope(file: string): boolean {
  return (
    file.startsWith("packages/") &&
    !file.startsWith(OWNER) &&
    (file.endsWith(".css") || file.includes("/src/"))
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

/** Scan every package's sources and stylesheets, the owner's excepted. */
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

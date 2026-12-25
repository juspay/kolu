/**
 * The lexical reader the source scans share.
 *
 * Every `*.ts` scan in this directory asks its own question — which primitive,
 * which argument position, what counts as a hit — of the SAME reading of
 * TypeScript: where a name was imported from, where its call's parentheses
 * open, how that call's top-level arguments are split, which line an index
 * falls on, and which files of the tree are worth opening at all. That reading
 * moves on one clock (how TypeScript is spelled, how the repo's tree is
 * shaped) and the questions move on another (Solid's API, kolu policy), so it
 * lives here once and each scan passes its own question in as an argument.
 *
 * Nothing here decides anything. A scan keeps its name table, its predicate,
 * its hit type and its failure prose; it hands this module the set of names it
 * cares about ({@link importedLocals}'s `accepts`), the roots it walks and
 * whether test files are in scope ({@link walkSources}).
 *
 * **What this reader cannot see** — the blind spots are the reader's, so they
 * are argued once, here, rather than in each ban's header. A namespace import
 * (`import * as solid`, then `solid.createEffect(…)`) reads as a method call
 * on an object of its own, and so does a name reached through a re-export
 * under another module specifier. An argument wrapped in parentheses or an
 * `as` cast is no longer top-level in its span. The type-argument reading is
 * shallow in two ways: an object or mapped type in the type arguments
 * (`createEffect<{ a: number }>(…)`) hides the call's opening parenthesis
 * behind a `{`, and {@link argumentSpans} splits on commas without counting
 * `<`/`>`, so a comma inside an argument's own type arguments
 * (`dep as Map<string, number>`, `<T,>(v: T) => …`) splits it in two. All of
 * them are outside what a lexical scan can know; the shapes that actually
 * ship are inside it.
 *
 * The lowest layer — {@link blankComments} / {@link blankNonCode}, the two
 * views every scan reads — stays in `runEdges.ts`, which owned it first.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** `import { a, b as c } from "…"` — the clause and the specifier. */
const IMPORT_CLAUSE =
  /import\s*(?:type\s+)?\{([^{}]*)\}\s*from\s*["']([^"']+)["']/g;

/** `const { createMemo } = await import("…")` — the dynamic spelling. */
const DYNAMIC_IMPORT =
  /\{([^{}]*)\}\s*=\s*(?:await\s+)?import\(\s*["']([^"']+)["']\s*\)/g;

/** The 1-based line `index` falls on. */
export const lineOf = (code: string, index: number): number =>
  code.slice(0, index).split("\n").length;

/** `text`, trimmed and collapsed onto one line. */
export const oneLine = (text: string): string =>
  text.replace(/\s+/g, " ").trim();

/** Local name → the export it stands for, for every import in `code` that
 *  `accepts` claims. `import { createMemo as memo } from "solid-js"` binds
 *  `memo` to `createMemo` when `accepts("createMemo", "solid-js")`.
 *
 *  `accepts` is where the scans deliberately differ: a module REGEX plus a
 *  name table for the Solid bans, an exact specifier PER NAME for the
 *  element-target ban, whose four primitives come from two packages. */
export function importedLocals(
  code: string,
  accepts: (exported: string, specifier: string) => boolean,
): Map<string, string> {
  const locals = new Map<string, string>();
  const take = (clause: string, specifier: string): void => {
    for (const part of clause.split(",")) {
      const [imported, local] = part.split(" as ").map((s) => s.trim());
      const exported = (imported ?? "").replace(/^type\s+/, "").trim();
      if (!accepts(exported, specifier)) continue;
      locals.set(
        local !== undefined && local !== "" ? local : exported,
        exported,
      );
    }
  };
  for (const match of code.matchAll(IMPORT_CLAUSE))
    take(match[1] ?? "", match[2] ?? "");
  for (const match of code.matchAll(DYNAMIC_IMPORT))
    take(match[1] ?? "", match[2] ?? "");
  return locals;
}

/** The top-level, comma-separated members of the bracketed group opening at
 *  `open` — a call's arguments, or an object literal's properties — as
 *  `[start, end)` spans into `code`. `null` when the bracket never closes. */
export function argumentSpans(
  code: string,
  open: number,
): readonly (readonly [number, number])[] | null {
  const spans: (readonly [number, number])[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) {
        if (code.slice(start, i).trim() !== "") spans.push([start, i]);
        return spans;
      }
    } else if (ch === "," && depth === 1) {
      spans.push([start, i]);
      start = i + 1;
    }
  }
  return null;
}

/** The index of the `(` that calls the name ending at `after`, or `null` when
 *  the name is not called there. An explicit type-argument list
 *  (`createSignal<number>(…)`, `createEffect<A, B>(…)`) is stepped over; the
 *  `>` of an arrow type inside it is not read as the list's end, and a
 *  statement boundary abandons the search, so a bare `a < b` cannot be taken
 *  for a call. */
export function callOpenParen(code: string, after: number): number | null {
  let i = after;
  while (/\s/.test(code[i] ?? "")) i += 1;
  if (code[i] === "<") {
    let depth = 0;
    for (; i < code.length; i += 1) {
      const ch = code[i] ?? "";
      if (ch === "<") depth += 1;
      else if (ch === ">" && code[i - 1] !== "=") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      } else if (ch === ";" || ch === "{" || ch === "}") return null;
    }
    if (depth !== 0) return null;
    while (/\s/.test(code[i] ?? "")) i += 1;
  }
  return code[i] === "(" ? i : null;
}

/** Directories with nothing to police. Deliberately SHORTER than the run-edge
 *  scan's list: `example` trees are consumer code people COPY, so a finding
 *  there is worse than one inside a package, not exempt from it. */
const SKIPPED = new Set(["node_modules", "dist", ".astro"]);

/** `foo.test.ts`, `foo.test.tsx`, `foo.test-d.ts`. Testlibs (`*.testlib.ts`)
 *  are never test files: they ship inside a production `src` tree and are
 *  compiled with it. */
const TEST_FILE = /\.test(?:-d)?\.tsx?$/;

/** Which roots a scan walks, and whether test files are in scope. Both are
 *  per-scan claims stated at the call site: `website` is out for a scan about
 *  packages only, and `skipTests` is the one exclusion the unnamed-primitive
 *  ban argues for in its header. */
export interface WalkOptions {
  readonly roots: readonly string[];
  readonly skipTests?: boolean;
  /** Open `*.css` too: for a scan whose question a stylesheet rule answers
   *  as well as a line of TypeScript does. */
  readonly stylesheets?: boolean;
}

function walk(dir: string, options: WalkOptions, out: string[]): void {
  const wanted =
    options.stylesheets === true ? /\.(ts|tsx|css)$/ : /\.(ts|tsx)$/;
  for (const entry of readdirSync(dir)) {
    if (SKIPPED.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, options, out);
    else if (
      wanted.test(entry) &&
      !(options.skipTests === true && TEST_FILE.test(entry))
    )
      out.push(full);
  }
}

/** Every TypeScript file under `options.roots` (and every stylesheet, when
 *  the scan asks for them), absolute and sorted. */
export function walkSources(
  repoRoot: string,
  options: WalkOptions,
): readonly string[] {
  const files: string[] = [];
  for (const root of options.roots) {
    const dir = path.join(repoRoot, root);
    if (statSync(dir).isDirectory()) walk(dir, options, files);
  }
  return files.sort();
}

/** `find` run over every walked file, each hit carrying its repo-relative,
 *  POSIX-separated path. The scans' one shared loop; the judgement is all in
 *  `find`. */
export function collectHits<T extends { readonly path: string }>(
  repoRoot: string,
  find: (source: string) => readonly T[],
  options: WalkOptions,
): T[] {
  const out: T[] = [];
  for (const full of walkSources(repoRoot, options)) {
    const file = path.relative(repoRoot, full).split(path.sep).join("/");
    for (const hit of find(readFileSync(full, "utf8")))
      out.push({ ...hit, path: file });
  }
  return out;
}

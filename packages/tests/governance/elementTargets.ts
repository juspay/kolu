/**
 * The element-target ban — a measured or listened-to element is a SIGNAL.
 *
 * `createResizeObserver`, `createElementSize`, `createEventListener` and
 * `makeEventListener` all take the element they work on as their first
 * argument. The first three read that target REACTIVELY — inside an effect's
 * compute, at creation
 * (`@solid-primitives/resize-observer/dist/index.js:59`) — which in Solid 2
 * runs while the component body is still executing, BEFORE the returned JSX
 * has assigned a single `ref`. So a target that is an arrow over a plain `let`
 * is read exactly once, as `undefined`, and never again: nothing is observed,
 * no listener is attached, and there is no error anywhere. The row keeps
 * showing the chips that no longer fit; the terminal never refits.
 *
 * That is the defect the owner hit in this port, and it is invisible to every
 * other tool. `() => containerRef` type-checks (the parameter is
 * `Accessor<T | undefined>`, and `undefined` is in the type), biome has no
 * opinion, and a test that replaces the primitive with a double calling the
 * target after render passes with the bug AND with the fix. The shape is only
 * safe by accident — the one site that survived did so because an `await`
 * happened to push its creation past the first render.
 *
 * **The rule, from `CHEATSHEET.md` § What changed from 1.x** ("Refs are
 * functions […] No `useRef`-style ref objects") and § Diagnostics ("Hooks and
 * adapters take accessors and read them in their own memos and effects"): the
 * target is a SIGNAL ACCESSOR, a STORE READ, or an `Accessor` the caller was
 * handed. Never an arrow over a plain `let`.
 *
 * **What is a hit.**
 * - An arrow or `function` target whose body reads a `let` or `var` declared
 *   in the same file — the shape above, under any of the four names. For
 *   `makeEventListener`, whose target is a plain value by design, a function
 *   target is a mistake of its own: it would register on the function object.
 * - A bare `let`/`var` identifier handed straight to one of the three
 *   REACTIVE names. The target is then a snapshot of a mutable binding, which
 *   is the same bug with the arrow removed.
 *
 * **What is not.** A plain value target — `window`, `document`, a `const`
 * element, a parameter the caller passed by value — under `makeEventListener`
 * and `createEventListener` alike: that is the library's own eager form, and
 * an element already in hand is not a timing question. An accessor call
 * (`() => [...twins()]`), a store read (`() => refs.panel`), a prop
 * (`() => props.el`) and an `Accessor` parameter all pass, which is the
 * positive rule.
 *
 * **No exception for test doubles.** The scan covers tests as well as
 * production, with no allowlist — including the constant `createElementSize`
 * stubs that once justified one. A double that hands the library a constant
 * chooses the timing the library was going to get wrong; the repo's answer is
 * the recording platform fake in `@kolu/solid-test-setup/fakes`, under which
 * no stub is needed and so no exception is either.
 *
 * **Residual risk.** A `let` declared in another module and imported is read
 * as a stable binding (it is one, from this file's point of view). A multi-
 * declarator `let a = x, b = y` registers only its first name when the
 * declarators carry initialisers. A target reached through a helper of the
 * repo's own is a hit only where that helper's own call is written. And a
 * namespace import (`import * as ro`, then `ro.createResizeObserver(…)`)
 * reads as a method call on an object of its own, as it does in the sibling
 * scans.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { blankComments, blankNonCode } from "./runEdges";

/** Name → the module it must come from. A local function of the same name is
 *  not this ban's business. */
const TARGET_PRIMITIVES: ReadonlyMap<string, string> = new Map([
  ["createResizeObserver", "@solid-primitives/resize-observer"],
  ["createElementSize", "@solid-primitives/resize-observer"],
  ["createEventListener", "@solid-primitives/event-listener"],
  ["makeEventListener", "@solid-primitives/event-listener"],
]);

/** The three that read their target reactively. `makeEventListener` attaches
 *  once, to the value it is given. */
const REACTIVE_PRIMITIVES: ReadonlySet<string> = new Set([
  "createResizeObserver",
  "createElementSize",
  "createEventListener",
]);

/** `import { a, b as c } from "…"` — the clause and the specifier. */
const IMPORT_CLAUSE =
  /import\s*(?:type\s+)?\{([^{}]*)\}\s*from\s*["']([^"']+)["']/g;

/** `const { createElementSize } = await import("…")` — the dynamic spelling. */
const DYNAMIC_IMPORT =
  /\{([^{}]*)\}\s*=\s*(?:await\s+)?import\(\s*["']([^"']+)["']\s*\)/g;

/** Why a target offends: `accessor-over-let`, a function target that reads a
 *  plain mutable binding; `mutable-target`, a plain mutable binding handed to
 *  a primitive that reads its target reactively. */
export type ElementTargetReason = "accessor-over-let" | "mutable-target";

export interface ElementTargetHit {
  /** Repo-relative path, POSIX separators. Empty from the source-only scan. */
  readonly path: string;
  /** 1-based line number of the call. */
  readonly line: number;
  /** The primitive, e.g. `createResizeObserver`. */
  readonly call: string;
  /** The `let`/`var` the target rests on. */
  readonly binding: string;
  /** The target argument, trimmed and collapsed onto one line. */
  readonly text: string;
  /** Which rule it broke. */
  readonly reason: ElementTargetReason;
}

const lineOf = (code: string, index: number): number =>
  code.slice(0, index).split("\n").length;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Local name → the primitive it stands for, for every import in `code` that
 *  comes from the primitive's own module. */
function primitiveLocals(code: string): Map<string, string> {
  const locals = new Map<string, string>();
  const take = (clause: string, specifier: string): void => {
    for (const part of clause.split(",")) {
      const [imported, local] = part.split(" as ").map((s) => s.trim());
      const exported = (imported ?? "").replace(/^type\s+/, "").trim();
      if (TARGET_PRIMITIVES.get(exported) !== specifier) continue;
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

/** The top-level, comma-separated arguments of the call opening at `open`, as
 *  `[start, end)` spans into `code`. `null` when the bracket never closes. */
function argumentSpans(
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
 *  the name is not called there. An explicit type-argument list is stepped
 *  over; a statement boundary abandons the search, so a bare `a < b` cannot be
 *  taken for a call. */
function callOpenParen(code: string, after: number): number | null {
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

/** Every name declared `let` or `var` in `code`. A declaration list without
 *  initialisers (`let a, b;`) contributes all of its names; one with them
 *  contributes the first, which is the shape a ref is written in. */
function mutableBindings(code: string): Set<string> {
  const names = new Set<string>();
  for (const match of code.matchAll(
    /\b(?:let|var)\s+([A-Za-z_$][\w$]*)((?:\s*,\s*[A-Za-z_$][\w$]*)*)/g,
  )) {
    names.add(match[1] ?? "");
    for (const rest of (match[2] ?? "").split(",")) {
      const name = rest.trim();
      if (name !== "") names.add(name);
    }
  }
  return names;
}

/** The body of the function the target IS, or `null` when the target is not a
 *  function literal. Only a top-level `=>` counts as the arrow's own. */
function functionBody(text: string): string | null {
  if (/^(?:async\s+)?function\b/.test(text)) {
    const brace = text.indexOf("{");
    return brace === -1 ? null : text.slice(brace + 1);
  }
  let depth = 0;
  for (let i = 0; i < text.length - 1; i += 1) {
    const ch = text[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (depth === 0 && ch === "=" && text[i + 1] === ">")
      return text.slice(i + 2);
  }
  return null;
}

/** Words that look like identifiers and are not bindings of this file. */
const NOT_A_BINDING = new Set([
  "as",
  "await",
  "document",
  "false",
  "globalThis",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "satisfies",
  "self",
  "true",
  "typeof",
  "undefined",
  "void",
  "window",
]);

/** The names `expression` READS without calling them — the root of a member
 *  chain included, since `ref.el` over a `let ref` is the same snapshot. A
 *  called name (`twins()`) is an accessor, which is the whole point of the
 *  positive rule. */
function readNames(expression: string): string[] {
  const names: string[] = [];
  for (const match of expression.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)/g)) {
    const name = match[2] ?? "";
    if (NOT_A_BINDING.has(name)) continue;
    let after = match.index + match[0].length;
    while (/\s/.test(expression[after] ?? "")) after += 1;
    const next = expression[after] ?? "";
    if (next === "(" || next === "<") continue;
    names.push(name);
  }
  return names;
}

/** Every target that rests on a plain mutable binding in `source`, with
 *  1-based line numbers. Comments and string literals are blanked for the
 *  structural reading — this ban is NAMED in prose in several files,
 *  including this one and its test — while the import specifiers and the
 *  reported text come from the view that kept the literals. */
export function findElementTargetHits(source: string): ElementTargetHit[] {
  const code = blankNonCode(source);
  const text = blankComments(source);
  const locals = primitiveLocals(text);
  if (locals.size === 0) return [];
  const mutable = mutableBindings(code);
  if (mutable.size === 0) return [];
  const hits: ElementTargetHit[] = [];
  for (const [local, exported] of locals) {
    for (const match of code.matchAll(
      new RegExp(`(^|[^.\\w$])${local}(?![\\w$])`, "g"),
    )) {
      const head = match.index + (match[1] ?? "").length;
      const open = callOpenParen(code, match.index + match[0].length);
      if (open === null) continue;
      const target = argumentSpans(code, open)?.[0];
      if (target === undefined) continue;
      const targetText = code.slice(target[0], target[1]).trim();
      const body = functionBody(targetText);
      const reading =
        body === null
          ? REACTIVE_PRIMITIVES.has(exported) &&
            /^[A-Za-z_$][\w$]*$/.test(targetText)
            ? [targetText]
            : []
          : readNames(body);
      const binding = reading.find((name) => mutable.has(name));
      if (binding === undefined) continue;
      hits.push({
        path: "",
        line: lineOf(code, head),
        call: exported,
        binding,
        text: oneLine(text.slice(target[0], target[1])),
        reason: body === null ? "mutable-target" : "accessor-over-let",
      });
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}

/** Directories with nothing to police — the same shortlist the sibling scans
 *  use. */
const SKIPPED = new Set(["node_modules", "dist", ".astro"]);

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIPPED.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
}

/** Scan every TypeScript file under `packages/` and `website/`. */
export function collectElementTargetHits(repoRoot: string): ElementTargetHit[] {
  const files: string[] = [];
  for (const root of ["packages", "website"]) {
    const dir = path.join(repoRoot, root);
    if (statSync(dir).isDirectory()) walk(dir, files);
  }
  const out: ElementTargetHit[] = [];
  for (const full of files.sort()) {
    const file = path.relative(repoRoot, full).split(path.sep).join("/");
    for (const hit of findElementTargetHits(readFileSync(full, "utf8")))
      out.push({ ...hit, path: file });
  }
  return out;
}

/** Throw unless every measured or listened-to element is a signal, a store
 *  read or an `Accessor` the caller was handed. */
export function validateElementTargetHits(
  hits: readonly ElementTargetHit[],
): void {
  if (hits.length === 0) return;
  const listing = hits
    .map((h) => `  ${h.path}:${h.line}  ${h.call}  ${h.binding}  ${h.text}`)
    .join("\n");
  throw new Error(
    "an element target that rests on a plain `let` — the primitive reads its " +
      "target in an effect's compute at creation, before the returned JSX has " +
      "assigned any `ref`, so it sees `undefined` once and never looks again; " +
      "nothing is observed and nothing errors:\n" +
      `${listing}\n` +
      "Make the element a SIGNAL and pass the accessor " +
      "(`const [el, setEl] = createSignal<HTMLDivElement>()`, `ref={setEl}`, " +
      "`createResizeObserver(el, …)`), or take an `Accessor` from the caller " +
      "(`CHEATSHEET.md` § What changed from 1.x, § Diagnostics; the shape " +
      "`HostSelectorStrip.tsx` and `TileTip.tsx` already use).",
  );
}

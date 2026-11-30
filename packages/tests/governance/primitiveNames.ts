/**
 * The unnamed-primitive ban — every reactive primitive carries a name.
 *
 * Solid 2's dev diagnostics address a source by its owner path: a finding
 * reads `ownerPath` + the primitive's name. A primitive bound to a declarator
 * takes that declarator's name for free — `const rows = createMemo(…)` is
 * reported as `rows`. One that is NOT bound to a declarator has no name to
 * take, so it is reported as the bare kind (`computed`, `signal`, `store`),
 * and every such primitive under an unnamed root collapses into ONE bucket.
 *
 * That is not a cosmetic loss. In the dev-mode e2e lane a single nameless
 * bucket absorbed 5 549 diagnostic events from a dozen distinct factories —
 * `WIDE_SCOPE_DEPS` from a works fold, `UNSTABLE_MEMO_OUTPUT` from three
 * empty-list memos and a relay-tear warning from the dock census, all under
 * the same `—` / `computed` row. Nothing in the report could say which file
 * to open. Naming them splits the bucket into per-memo, per-file findings; it
 * is the prerequisite that makes every other finding addressable.
 *
 * So the rule: a reactive primitive that YIELDS A NODE other code reads, and
 * is not bound to a `const`/`let`/`var` declarator, MUST pass a `name` IN ITS
 * OPTIONS ARGUMENT. The common shapes this catches are `return createMemo(…)`
 * straight out of a factory, a primitive handed to a property of an object
 * literal, and one passed as an argument to another call
 * (`makePersisted(createSignal(…), …)`, where the name has to come from the
 * caller).
 *
 * **There is no allowlist.** The two spellings that pass are both one line of
 * work: give the primitive a declarator and return it on the next line, or
 * pass `{ name: "…" }`. Either way the diagnostic gets an address.
 *
 * **The primitives, and WHERE their options sit** (`@solidjs/signals@2.0.4`:
 * `signals.d.ts`, `map.d.ts`, `deferred.d.ts`, `store/index.d.ts`,
 * `store/projection.d.ts`, `store/optimistic.d.ts`):
 *
 * | Primitive | Options argument |
 * | --- | --- |
 * | `createSignal`, `createOptimistic`, `createMemo`, `createDeferred` | 2nd |
 * | `mapArray`, `repeat` | 3rd |
 * | `createProjection` | 3rd (`fn, seed, options`) |
 * | `createStore`, `createOptimisticStore` | 2nd for the VALUE form, 3rd for the function (projection) form |
 *
 * **The effect primitives are deliberately OUT of scope** — `createEffect`,
 * `createRenderEffect`, `createTrackedEffect`, `createReaction`, `onSettled`.
 * An effect yields no node for anyone to read, and the compiler cannot name
 * one: `@solidjs/compiler` 2.0.3 emits `{ name, loc }` for a memo bound to a
 * declarator and NOTHING for an effect, declared or not. An effect's reported
 * location is therefore its nearest located OWNER's — the component's JSX
 * site — so every effect in one component folds into ONE key: Run A's groups
 * G and I both reported at `App.tsx:716:27` and could not be told apart.
 *
 * They stay out anyway, for the two reasons that are true: the tax is 181
 * call sites in 101 files, each needing a hand-written string the compiler
 * can never supply, and `onSettled` cannot be named at all — 2.0.4 declares
 * `onSettled(callback)` with no options parameter (`signals.d.ts:740`).
 *
 * **The rule this scan cannot enforce, so it is written here instead:** when
 * a commit adds an effect to a component that already has one, or touches an
 * effect Run A reported only by its owner's location, it NAMES that effect by
 * hand — `{ name }` in the 3rd argument of `createEffect`/`createRenderEffect`,
 * the 2nd of `createTrackedEffect`/`createReaction` — and records the name in
 * its group file, exactly as value-node names are recorded. A relay printed
 * only as `"effect"` in a run's line is the same trigger as a report by owner
 * location. The gap review 41
 * §3 found was declarator-less VALUE nodes, whose rows carry neither a name
 * nor a `loc`, and that is what this scan closes.
 *
 * **The position is checked, not merely the presence of a `name`.** A `name`
 * in the wrong argument is not an options bag: `createProjection(fn, { name },
 * …)` hands the object over as the SEED, and the function form of
 * `createStore` does the same. Both read as named to a position-blind scan
 * and are nameless at runtime, so the scan resolves each call's options index
 * — for the two store factories, from whether the first argument is a
 * function literal — and looks for the `name` only there.
 *
 * `createSelector` and `createAsync` are NOT covered: `@solidjs/signals`
 * 2.0.4 exports neither. Add them here if a later Solid brings them back.
 *
 * **Scope: every `.ts`/`.tsx` file under `packages/` and `website/` except
 * `*.test.ts` / `*.test.tsx` / `*.test-d.ts`** — the same tree, and the same
 * `node:fs` walk, as the effect-cleanup ban next door, minus the test files.
 * That exclusion is a claim: a test's primitives never appear in the dev
 * lane's report of the PRODUCT, and a diagnostics test has a positive reason
 * to build a nameless primitive on purpose — `canvas/canvasStrictReads.test.tsx`
 * and `ui/resizableStrictReads.test.tsx` each construct one through an IIFE
 * precisely to assert what a location-less finding looks like. Testlibs
 * (`*.testlib.ts`) are NOT excluded: they are libraries compiled alongside
 * production source.
 *
 * **Matched by IMPORT, not by name.** A local called `createStore` that came
 * from somewhere other than Solid is not this scan's business, and a renamed
 * import (`import { createMemo as memo }`) is.
 */

import {
  argumentSpans,
  callOpenParen,
  collectHits,
  importedLocals,
  lineOf,
  oneLine,
} from "./scanText";
import { blankComments, blankNonCode } from "./runEdges";

/** The primitives this ban covers, and the 0-based index of the argument that
 *  is their options bag. `"store"` is the two store factories, whose options
 *  sit second for the value form and third for the function (projection)
 *  form — see the header's table. */
const OPTIONS_INDEX: ReadonlyMap<string, number | "store"> = new Map<
  string,
  number | "store"
>([
  ["createSignal", 1],
  ["createOptimistic", 1],
  ["createMemo", 1],
  ["createDeferred", 1],
  ["mapArray", 2],
  ["repeat", 2],
  ["createProjection", 2],
  ["createStore", "store"],
  ["createOptimisticStore", "store"],
]);

/** The modules whose exports are Solid's own. `solid-js` re-exports the
 *  signals package, `solid-js/store` the store, and a few files reach for
 *  `@solidjs/signals` directly. */
const SOLID_MODULE = /^(?:solid-js(?:\/store)?|@solidjs\/signals)$/;

export interface PrimitiveNameHit {
  /** Repo-relative path, POSIX separators. Empty from the source-only scan. */
  readonly path: string;
  /** 1-based line number of the call. */
  readonly line: number;
  /** The primitive, e.g. `createMemo`. */
  readonly call: string;
  /** The call's head, trimmed and collapsed onto one line. */
  readonly text: string;
}

/** A `const`/`let`/`var` declarator whose initialiser starts right where the
 *  call does: a plain name, a destructuring pattern, either with a type
 *  annotation. `const [value, setValue] = createSignal(…)` is the whole
 *  reason this ban has an exemption at all — that declarator IS the name. */
const DECLARATOR =
  /\b(?:const|let|var)\s+(?:\[[^\]]*\]|\{[^{}]*\}|[\w$]+)\s*(?::[^=;]*)?=\s*$/;

/** Whether the call at `start` is bound to a declarator. Only the text since
 *  the last line break plus the preceding line is read: a declarator's name
 *  and its `=` sit on the call's own line in every spelling biome produces. */
function hasDeclarator(code: string, start: number): boolean {
  return DECLARATOR.test(code.slice(Math.max(0, start - 400), start));
}

/** A top-level `name` property of the object literal spanning `[start, end)`,
 *  or of nothing when the span is not an object literal. Both spellings
 *  count: `name: "rows"` and the shorthand `name` a factory that takes the
 *  name from its caller passes. */
function carriesName(code: string, start: number, end: number): boolean {
  const text = code.slice(start, end).trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  const inner = text.slice(1, -1);
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (depth === 0 && /^name\s*(?::|,|$)/.test(inner.slice(i).trim())) {
      const before = inner.slice(0, i).trimEnd().slice(-1);
      if (before === "" || !/[\w$.]/.test(before)) return true;
    }
  }
  return false;
}

/** Whether the argument spanning `[start, end)` is a function literal — an
 *  arrow or a `function` expression. The two store factories take their
 *  options third when their first argument is one (the projection form) and
 *  second when it is a plain value. */
function isFunctionArgument(code: string, start: number, end: number): boolean {
  const text = code.slice(start, end).trim();
  if (/^(?:async\s+)?function\b/.test(text)) return true;
  let depth = 0;
  for (let i = 0; i < text.length - 1; i += 1) {
    const ch = text[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (depth === 0 && ch === "=" && text[i + 1] === ">") return true;
  }
  return false;
}

/** The 0-based index of `exported`'s options argument for THIS call. */
function optionsIndexOf(
  exported: string,
  code: string,
  spans: readonly (readonly [number, number])[],
): number {
  const declared = OPTIONS_INDEX.get(exported);
  if (declared !== "store") return declared ?? 1;
  const first = spans[0];
  return first !== undefined && isFunctionArgument(code, first[0], first[1])
    ? 2
    : 1;
}

/** Every unnamed, declarator-less primitive in `source`, with 1-based line
 *  numbers. Comments and string literals are blanked first — this ban is
 *  NAMED in prose in several files, including this one and its test. */
export function findPrimitiveNameHits(source: string): PrimitiveNameHit[] {
  const code = blankNonCode(source);
  // The import clause is read from the view that KEPT string literals: the
  // module specifier is the question, and both views share offsets.
  const locals = importedLocals(
    blankComments(source),
    (exported, specifier) =>
      SOLID_MODULE.test(specifier) && OPTIONS_INDEX.has(exported),
  );
  if (locals.size === 0) return [];
  const hits: PrimitiveNameHit[] = [];
  for (const [local, exported] of locals) {
    const call = new RegExp(`(^|[^.\\w$])${local}(?![\\w$])`, "g");
    for (const match of code.matchAll(call)) {
      const nameStart = match.index + match[0].length - local.length;
      const open = callOpenParen(code, match.index + match[0].length);
      if (open === null) continue;
      if (hasDeclarator(code, nameStart)) continue;
      const spans = argumentSpans(code, open);
      if (spans === null) continue;
      const options = spans[optionsIndexOf(exported, code, spans)];
      if (options !== undefined && carriesName(code, options[0], options[1]))
        continue;
      hits.push({
        path: "",
        line: lineOf(code, nameStart),
        call: exported,
        text: oneLine(code.slice(nameStart, Math.min(open + 60, code.length))),
      });
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}

/** Scan every TypeScript file under `packages/` and `website/`, minus the test
 *  files the header's scope claim excludes. */
export function collectPrimitiveNameHits(repoRoot: string): PrimitiveNameHit[] {
  return collectHits(repoRoot, findPrimitiveNameHits, {
    roots: ["packages", "website"],
    skipTests: true,
  });
}

/** Throw unless every declarator-less primitive carries a name. */
export function validatePrimitiveNameHits(
  hits: readonly PrimitiveNameHit[],
): void {
  if (hits.length === 0) return;
  const lines = hits.map((h) => `  ${h.path}:${h.line}  ${h.call}  ${h.text}`);
  throw new Error(
    "a reactive primitive with neither a declarator nor a `name` — Solid's dev " +
      "diagnostics report it as the bare kind, so it folds into one nameless " +
      "bucket with every other anonymous primitive under the same owner:\n" +
      `${lines.join("\n")}\n` +
      'Bind it to a `const` and return that, or pass `{ name: "…" }`.',
  );
}

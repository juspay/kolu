/** THE PROPERTY THAT LETS A DOCUMENT BE DRAWN UNIT BY UNIT, as a check any
 *  test can run on a Markdown input.
 *
 *  `renderMarkdownUnits` is only allowed to exist because, for every input:
 *
 *   1. its units joined are `renderMarkdownToRawHtml`'s output, and
 *   2. its units sanitized one at a time and joined are that output sanitized
 *      whole.
 *
 *  The first says nothing was parsed differently. The second says no cut fell
 *  inside something the sanitizer reads across (an element left open, an id
 *  an anchor further on refers to), so drawing a unit alone draws what the
 *  whole document would have drawn there.
 *
 *  Both are checked for the input AND for every prefix of it that ends at a
 *  line end — a streamed answer is seen at each of those — under each
 *  variant's own options, streaming and not.
 *
 *  {@link renderMarkdownToRawHtml} below is the package's own, and it
 *  REMEMBERS what it was given: `render.test.ts` and `sanitize.test.ts` import
 *  it from here, and when either file's tests are over, every text the file
 *  rendered is held to the property as itself ({@link holdRendered}, an
 *  `afterAll` this module registers in the file that imports it) — a text a
 *  test cut off mid-line too, since a streamed table arrives through exactly
 *  those. So the corpus is those files' own inputs, and an input added to
 *  them later is in it without being listed anywhere.
 *
 *  NO EQUAL WORK IS DONE TWICE, and no work is left out: one check per
 *  distinct text and options, and one sanitize per distinct markup and
 *  policy. A line-end cut of one text is very often another text of the
 *  corpus, and a document's finished blocks are the same units at every later
 *  cut. */

import { afterAll, expect } from "vitest";
import {
  type RenderOptions,
  renderMarkdownToRawHtml as renderWhole,
  renderMarkdownUnits,
} from "./render";
import { type SanitizeOptions, sanitizeHtml } from "./sanitize";

/** The parse and sanitize options each `<Markdown variant>` renders with
 *  (`Markdown.tsx`), less the host's own hooks. */
export const VARIANTS: readonly {
  readonly name: string;
  readonly render: RenderOptions;
  readonly sanitize: SanitizeOptions;
}[] = [
  {
    name: "inline",
    render: { inline: true, breaks: true, rawHtml: false, frontMatter: false },
    sanitize: { links: false, richHtml: false },
  },
  {
    name: "compact",
    render: { breaks: true, rawHtml: false, frontMatter: false },
    sanitize: { links: true, richHtml: false },
  },
  {
    name: "document",
    render: { breaks: false, rawHtml: true, frontMatter: true },
    sanitize: { links: true, richHtml: true },
  },
];

/** The input, and each prefix of it that ends at a line end. */
export function cutAtLineEnds(markdown: string): string[] {
  const cuts = new Set<string>([markdown]);
  for (let at = markdown.indexOf("\n"); at !== -1; ) {
    cuts.add(markdown.slice(0, at));
    cuts.add(markdown.slice(0, at + 1));
    at = markdown.indexOf("\n", at + 1);
  }
  return [...cuts];
}

/** What a render came to: its value, or what it threw. A parse that throws
 *  for the whole document must throw the same for its units: "the same
 *  drawing" includes refusing the same texts. */
function outcome<T>(run: () => T): { value: T } | { threw: string } {
  try {
    return { value: run() };
  } catch (err) {
    return { threw: err instanceof Error ? err.message : String(err) };
  }
}

/** Markup sanitized under a policy, once per distinct pair. The policies here
 *  carry no host hook, so the answer depends on nothing else. */
const sanitized = new Map<string, string>();
function sanitizeOnce(html: string, policy: SanitizeOptions): string {
  const key = `${JSON.stringify(policy)}\u0000${html}`;
  let out = sanitized.get(key);
  if (out === undefined) {
    out = sanitizeHtml(html, policy);
    sanitized.set(key, out);
  }
  return out;
}

/** The texts already held, by the options they were held under. */
const held = new Set<string>();

/** Hold one text to both equalities under one pair of options — once. */
function expectUnitsOf(
  markdown: string,
  render: RenderOptions,
  sanitize: SanitizeOptions,
  where: string,
): void {
  const key = `${JSON.stringify(render)}\u0000${JSON.stringify(sanitize)}\u0000${markdown}`;
  if (held.has(key)) return;
  const said = `${where} ${JSON.stringify(render)} of ${JSON.stringify(markdown)}`;
  const whole = outcome(() => renderWhole(markdown, render));
  const units = outcome(() => renderMarkdownUnits(markdown, render));
  if ("threw" in whole || "threw" in units) {
    expect(units, `units refuse what the whole parse refuses, ${said}`).toEqual(
      whole,
    );
  } else {
    expect(units.value.join(""), `units joined, ${said}`).toBe(whole.value);
    expect(
      units.value.map((unit) => sanitizeOnce(unit, sanitize)).join(""),
      `units sanitized one at a time, ${said}`,
    ).toBe(sanitizeOnce(whole.value, sanitize));
  }
  held.add(key);
}

/** Hold `markdown`, and every prefix of it cut at a line end, to both
 *  equalities under each variant's options, streaming and not. */
export function expectUnitsHold(markdown: string): void {
  for (const text of cutAtLineEnds(markdown)) {
    for (const variant of VARIANTS) {
      for (const streaming of [false, true]) {
        expectUnitsOf(
          text,
          { ...variant.render, streaming },
          variant.sanitize,
          variant.name,
        );
      }
    }
  }
}

/** Every Markdown text the importing test file rendered, by the options it
 *  was rendered with. */
const rendered = new Map<string, { opts: RenderOptions; texts: Set<string> }>();

/** The package's `renderMarkdownToRawHtml`, remembering its input for
 *  {@link holdRendered}. */
export function renderMarkdownToRawHtml(
  markdown: string,
  opts: RenderOptions,
): string {
  const key = JSON.stringify(opts);
  const group = rendered.get(key) ?? { opts, texts: new Set<string>() };
  rendered.set(key, group);
  group.texts.add(markdown);
  return renderWhole(markdown, opts);
}

/** Hold every text the file rendered to the property: under each variant's
 *  options, and under the options it was rendered with (which need not be
 *  any variant's), with the sanitizer scope that goes with them — raw HTML is
 *  admitted only where the document allowlist is. */
function holdRendered(): void {
  for (const { opts, texts } of rendered.values()) {
    for (const text of texts) {
      for (const cut of cutAtLineEnds(text)) {
        expectUnitsOf(
          cut,
          opts,
          { links: !opts.inline, richHtml: opts.rawHtml ?? true },
          "as rendered",
        );
      }
      expectUnitsHold(text);
    }
  }
}

afterAll(holdRendered);

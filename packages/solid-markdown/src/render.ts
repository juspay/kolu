/** Markdown → HTML (raw, pre-sanitization). Pure and DOM-free: `marked` in
 *  GFM mode. The default renderer handles GitHub-Flavored Markdown — headings,
 *  tables, task lists, strikethrough, autolinks, links, images — and passes
 *  inline HTML through verbatim, so `<details>`, `<kbd>`, `<img>`, alignment
 *  wrappers and friends survive to the sanitizer.
 *
 *  What this renderer does NOT support — math/LaTeX, emoji shortcodes,
 *  @mentions, #issue/SHA autolinks, and the non-GitHub ecosystem syntaxes — is
 *  catalogued in ../LIMITATIONS.md. Keep it in sync when adding or dropping a
 *  feature here. A ` ```mermaid ` fence still renders here as a plain code
 *  block; `mermaidSources` lists the finished ones so the component can have
 *  them drawn (./diagram) and the sanitizer can swap the drawing in.
 *
 *  Link *and* image policy are deliberately *not* applied here. This layer is
 *  purely structural: it emits the default `<a href=…>` / `<img src=…>` tags,
 *  and the per-slot decisions — "is this href safe? should links be anchors at
 *  all? what target/rel? can this image src load?" — all live in the sanitize
 *  pass (./sanitize). That's where markdown `[]()`/`![]()` and inline
 *  `<a>`/`<img>` converge into one tree, so applying the policy there covers
 *  both halves uniformly instead of re-deriving it per source.
 *
 *  The output is *untrusted* HTML: every caller must run it through
 *  `sanitizeHtml` (see ./sanitize) before inserting it into the DOM. Keeping
 *  this layer DOM-free is deliberate — it lets the parse contract be unit
 *  tested in a plain Node environment, where DOMPurify (and `window`) are
 *  absent. */

import { escapeHtml } from "@kolu/html-escape";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import markedAlert from "marked-alert";
import markedFootnote from "marked-footnote";
import { gfmHeadingId } from "marked-gfm-heading-id";
import { parse as parseYaml } from "yaml";

export type RenderOptions = {
  /** Inline-only parse: no block wrapper, for single-line annotation slots. */
  inline?: boolean;
  /** Treat a single newline as a hard line break (GitHub does NOT — it folds
   *  soft breaks to a space). On for the chat/dock intent scale (message-like),
   *  off for the document preview (GitHub-faithful). Defaults on. */
  breaks?: boolean;
  /** Pass *raw* inline/block HTML through to the sanitizer (true) or escape it
   *  to literal text at parse time (false). Only the document preview is a
   *  document, so only it admits a README's raw HTML. The compact/inline intent
   *  slots are clickable UI rows built from user/agent strings — there a raw
   *  `<h1>`/`<pre>`/`<a>` must render as literal text, NOT as markup. The
   *  downstream tag allowlist can't make this distinction on its own (it would
   *  also have to drop the *same* tags when markdown legitimately produces
   *  them), so the boundary is enforced here, at the token level. Defaults on. */
  rawHtml?: boolean;
  /** Render a leading YAML front-matter block as a metadata table at the top of
   *  the document (true) or strip it entirely (false). Only the full document
   *  preview surfaces metadata, GitHub-faithfully; the compact intent slot
   *  drops it, since a chat row that happens to open with `---` is not a
   *  document. Inert for the inline parse (no block layout). Also inert unless
   *  the sanitize pass runs in richHtml/document scope, since the metadata table
   *  tags live only in the document allowlist — same coupling as rawHtml.
   *  Defaults on. */
  frontMatter?: boolean;
  /** The text is still arriving — a chat answer mid-stream. A table that has
   *  begun but whose delimiter row is not complete is held back until it is
   *  (`withholdUnfinishedTable`), so it appears as a table rather than
   *  flashing through raw pipes or a heading first. Inert for the inline
   *  parse. Defaults off. */
  streaming?: boolean;
};

// The fixed GFM extension stack — constant across every instance. These are
// GitHub-Flavored extensions the base parser dropped: stable heading ids (so
// in-page anchors + footnote back-refs have landing targets), footnotes, and
// `> [!NOTE]`-style alerts.
//
// WHAT THEY KEEP BETWEEN CALLS. The heading plugin starts its slugs again at
// every parse. The footnote plugin starts a document's notes again at every
// lex, but it COUNTS REFERENCES ON THE PARSER and returns to zero only when a
// reference is rendered: a call that lexes a reference and renders none
// leaves the count up for the next call on that parser. So a parser that
// renders is only ever asked to render (`instance`), and a pass that renders
// nothing has a parser of its own (`lexBlocks`).
function useGfmExtensions(inst: Marked): void {
  inst.use(gfmHeadingId());
  inst.use(markedFootnote());
  inst.use(markedAlert());
}

/** One `[[wikilink]]` token: an Obsidian-style internal reference. `target`
 *  is the note/path (never empty); `heading` is the optional `#…` fragment;
 *  `alias` is the optional `|…` display override; `embed` marks the `![[…]]`
 *  transclusion form, which this renderer deliberately does NOT expand. */
interface WikilinkToken {
  type: "wikilink";
  raw: string;
  target: string;
  heading?: string;
  alias?: string;
  embed: boolean;
}

// `[[target]]`, `[[target|alias]]`, `[[target#heading]]`, and the `![[…]]`
// embed form. Each captured part stops at the structural delimiters (`#`, `|`,
// `]]`) so `target` / `heading` / `alias` split cleanly. `target` is `+`
// (non-empty); the others are optional. A newline ends the candidate — a
// wikilink never spans lines.
const WIKILINK_RE =
  /^(!)?\[\[([^\][\n|#]+)(?:#([^\][\n|]+))?(?:\|([^\][\n]+))?\]\]/;

// The Obsidian-style `[[wikilink]]` inline extension. It desugars a wikilink
// into the *same* tagged anchor a repo-relative `[]()` link produces — minted
// here with `data-md-wikilink` so the sanitizer keeps the marker (it's in the
// document allowlist) and the component routes the click to the host's
// pathless, vault-wide resolver instead of the directory-relative one. The
// `![[…]]` embed (transclusion) form is intentionally left inert: it renders as
// literal text, never expanded into the referenced note's content.
function useWikilinkExtension(inst: Marked): void {
  inst.use({
    extensions: [
      {
        name: "wikilink",
        level: "inline",
        // Point the inline lexer at the next `[[` / `![[` so the default text
        // tokenizer stops there and this extension gets first refusal.
        start(src: string) {
          return src.match(/!?\[\[/)?.index;
        },
        tokenizer(src: string): WikilinkToken | undefined {
          const m = WIKILINK_RE.exec(src);
          if (!m || m[2] === undefined) return undefined;
          return {
            type: "wikilink",
            raw: m[0],
            target: m[2].trim(),
            heading: m[3]?.trim(),
            alias: m[4]?.trim(),
            embed: m[1] === "!",
          };
        },
        renderer(token) {
          const w = token as WikilinkToken;
          // Embeds are out of scope — emit the literal source so `![[Note]]`
          // shows as text rather than being silently expanded or half-linked.
          if (w.embed) return escapeHtml(w.raw);
          // Carry the resolver payload (`target` / `target#heading`) on its own
          // `data-md-wikilink` attribute — never on `href`. The host reads it
          // back at the click seam and strips the fragment; the anchor has no
          // navigable href to validate (or to masquerade as a URL). The marker
          // alone disambiguates a wikilink from a `[]()` relative link.
          const payload = w.heading ? `${w.target}#${w.heading}` : w.target;
          const display = w.alias ?? payload;
          return `<a href="#" data-md-wikilink="${escapeHtml(payload)}">${escapeHtml(display)}</a>`;
        },
      },
    ],
  });
}

/** The fence language a code block is labelled with: the first word of its
 *  info string, or "" when unlabelled. Shared by the renderer (which stamps it
 *  on `data-lang`) and `mermaidSources`, so both agree on what a mermaid block
 *  is. */
function fenceLang(token: Tokens.Code): string {
  return (token.lang ?? "").trim().split(/\s+/)[0] ?? "";
}

/** The fence language that draws as a diagram. */
export const DIAGRAM_LANG = "mermaid";

// The per-slot renderer override — the only thing the parser config varies on.
// Just the code fence today: carry the fence language on `data-lang` so the
// sanitize pass can find + syntax-highlight the block (see ./highlight), or
// swap a drawn diagram in for it (see ./diagram).
function useCodeFenceRenderer(inst: Marked): void {
  inst.use({
    renderer: {
      code(token) {
        // The sanitizer allowlists `data-lang` but strips `class`, so this is
        // what survives to drive highlighting. The body is escaped here;
        // highlighting replaces it with trusted markup downstream.
        const lang = fenceLang(token);
        const attr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
        return `<pre><code${attr}>${escapeHtml(token.text)}</code></pre>\n`;
      },
    },
  });
}

// The document-only raw-HTML boundary. `marked`'s `html` hook fires for both
// raw *block* HTML (`<div>…`) and inline raw *tags* (`<a>`, `<kbd>`, `<pre>`),
// so escaping it here neutralizes the whole raw-HTML surface for compact/inline
// at the token level — markdown-*produced* tags (which never flow through this
// hook) keep rendering. When `rawHtml` is on (the document preview), return
// false to fall back to marked's default passthrough. The downstream allowlist
// can't enforce this (it must keep `<h1>`/`<pre>`/`<a>` for markdown output),
// so the boundary lives here.
function useRawHtmlPolicy(inst: Marked, rawHtml: boolean): void {
  inst.use({
    renderer: {
      html({ text }) {
        return rawHtml ? false : escapeHtml(text);
      },
    },
  });
}

function buildMarked(breaks: boolean, rawHtml: boolean): Marked {
  const inst = new Marked({ gfm: true, breaks });
  useGfmExtensions(inst);
  // Wikilinks are a document-preview feature, scoped to the one variant that
  // admits a document's full surface (`rawHtml` is true only for the document
  // preview). The compact/inline intent slots leave `[[…]]` as plain text —
  // their links are off, so a wikilink anchor would just be unwrapped anyway.
  if (rawHtml) useWikilinkExtension(inst);
  useCodeFenceRenderer(inst);
  useRawHtmlPolicy(inst, rawHtml);
  return inst;
}

/** The leading YAML front-matter block (`---` … `---`) at the very start of a
 *  document: a `---` fence line, the captured YAML body, a closing `---` fence
 *  line, and its line ending. The body-plus-newline is optional, so the empty
 *  block `---\n---\n` matches too (captured body `""`) rather than slipping
 *  through as normal markdown. Only matches a block at the very start. */
const FRONT_MATTER_RE =
  /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Split a leading YAML front-matter block off the document. `yaml` is the raw
 *  YAML body (null when there is no front-matter); `body` is the markdown that
 *  follows. Separating the two lets the caller either render the metadata as a
 *  table or drop it, while the body always parses as plain markdown — never as a
 *  spurious top-of-page `<hr>` + Setext heading. Exported so a reader of a
 *  front-matter document that never renders it (kolu's plugin-skill loader)
 *  splits it the same way. */
export function splitFrontMatter(markdown: string): {
  yaml: string | null;
  body: string;
} {
  const m = FRONT_MATTER_RE.exec(markdown);
  if (!m) return { yaml: null, body: markdown };
  // `null` means *no* front-matter (no match); a matched-but-empty block
  // (`---\n---`) leaves the optional body group `undefined`, which coalesces to
  // the empty string — present, but with no metadata. `renderFrontMatterTable`
  // treats `""` like a non-mapping and renders no table, so the empty block
  // still vanishes cleanly.
  return { yaml: m[1] ?? "", body: markdown.slice(m[0].length) };
}

/** Render one front-matter value into a table cell's text. Scalars print as
 *  their string form; a list of scalars joins with commas (the common `tags:`
 *  case); anything deeper (a nested mapping, or a list holding one) falls back
 *  to compact JSON so the structure stays legible without nested tables. A valid
 *  YAML alias can build a cyclic structure (`a: &a [*a]`), which
 *  `JSON.stringify` rejects with a `TypeError` — degrade to a neutral
 *  placeholder so the row still renders. The result is plain text — the caller
 *  escapes it. */
function formatFrontMatterValue(value: unknown): string {
  const scalar = (v: unknown): string => {
    if (v == null) return "";
    if (typeof v === "object") {
      try {
        return JSON.stringify(v);
      } catch {
        return "[unserializable]";
      }
    }
    return String(v);
  };
  return Array.isArray(value) ? value.map(scalar).join(", ") : scalar(value);
}

/** Render a parsed front-matter mapping as a metadata table — the keys in a
 *  header column, their values beside them, GitHub-faithfully. The table is
 *  marked with `data-md-frontmatter` so the stylesheet can give it its own muted
 *  treatment; its text flows through the same sanitizer as the body, so the
 *  values are escaped downstream. */
function renderFrontMatterTable(entries: [string, unknown][]): string {
  const rows = entries
    .map(
      ([key, value]) =>
        `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(
          formatFrontMatterValue(value),
        )}</td></tr>`,
    )
    .join("");
  return `<table data-md-frontmatter><tbody>${rows}</tbody></table>\n`;
}

/** Show a front-matter block we can't tabulate as its verbatim source, in a YAML
 *  code block — so malformed (or non-mapping) metadata stays *visible and
 *  fixable* rather than silently dropped, and never misrenders as a stray `<hr>`
 *  + Setext heading. Tagged `data-lang="yaml"` so the code-block pass highlights
 *  it, and run through the same sanitizer as the body, so the text is escaped. */
function renderRawFrontMatter(yaml: string): string {
  return `<pre><code data-lang="yaml">${escapeHtml(yaml)}</code></pre>\n`;
}

/** Render a leading YAML front-matter block. A non-empty top-level mapping
 *  becomes a metadata table; an empty block renders nothing; anything else —
 *  malformed YAML, or a valid scalar/list that isn't a key/value mapping — is
 *  shown raw rather than dropped. A broken `---` block must never blow up the
 *  preview, vanish a user's metadata, or render as a half-parsed table. */
function renderFrontMatter(yaml: string): string {
  if (yaml.trim() === "") return "";
  let data: unknown;
  try {
    data = parseYaml(yaml);
  } catch {
    return renderRawFrontMatter(yaml);
  }
  if (data != null && typeof data === "object" && !Array.isArray(data)) {
    const entries = Object.entries(data as Record<string, unknown>);
    if (entries.length > 0) return renderFrontMatterTable(entries);
  }
  return renderRawFrontMatter(yaml);
}

/** Rewrite `marked-alert`'s class-based markup into an allowlist-safe
 *  `data-md-alert` attribute. The sanitizer drops `class` outright (an
 *  untrusted README must not apply app classes) and strips the injected
 *  octicon SVG, so the alert type is carried on a data attribute the allowlist
 *  permits and the icon comes from CSS instead. */
function rewriteAlerts(html: string): string {
  return html
    .replace(
      /<div class="markdown-alert markdown-alert-(\w+)"\s*>/g,
      '<div data-md-alert="$1">',
    )
    .replace(/<p class="markdown-alert-title"\s*>/g, "<p data-md-alert-title>");
}

/** Flag both footnote anchor kinds with allowlist-safe `data-md-footnote*`
 *  attributes, so the client can recognise each after the sanitizer strips
 *  marked-footnote's own markers (`class`, `data-footnote-*` and
 *  `aria-describedby` are all dropped). Same move alerts make above.
 *
 *  marked-footnote emits a *forward* ref as
 *  `<sup><a … data-footnote-ref aria-describedby="footnote-label">n</a></sup>`
 *  and the *back*-ref (↩) as `<a … data-footnote-backref>`. The bare
 *  `data-footnote-ref` / `data-footnote-backref` attributes uniquely tell the
 *  two apart — so we stamp `data-md-footnote` on the forward ref (the host opens
 *  its definition in a popover) and a sibling `data-md-footnote-backref` on the
 *  back-ref (the popover strips these from its clone — a "jump to marker" link
 *  is meaningless inside the note). Tagging here, on the parser's own output, is
 *  unambiguous; detecting either structurally *after* sanitization would mistake
 *  a back-ref (whose href is also `#md-footnote-…`) — or a heading literally
 *  titled "Footnote 1" minting the same id — for a marker, and couples the host
 *  to marked-footnote's id scheme. The forward ref's definition is found
 *  post-sanitize from the anchor's own `href`.
 *
 *  Spoof guard (mirrors the wikilink policy): `data-md-footnote` is in the
 *  document allowlist, so a README's *raw* inline HTML could pre-seed
 *  `<a data-md-footnote href="#md-…">` to opt an arbitrary same-page anchor into
 *  the host's footnote-popover callback. App-read data hooks must be
 *  parser-minted, not document-authored — so strip any pre-existing
 *  `data-md-footnote*` token from every anchor *first*, then re-mint it only
 *  beside marked-footnote's own `data-footnote-ref` / `data-footnote-backref`.
 *  Net: the markers only ever ride the parser's own footnote refs, never a raw
 *  anchor that merely declared them. */
// Strip every `data-md-footnote*` attribute from an anchor start tag, in any
// HTML attribute-value form — bare (`data-md-footnote`), double-/single-quoted
// (`data-md-footnote="x"`, `='x'`), and unquoted (`data-md-footnote=x`). Scoped
// to the tag's attribute span only: it never sees text nodes, so prose that
// merely mentions `data-md-footnote` is untouched, and an unquoted spoof value
// is consumed whole rather than leaving a dangling `=x` welded onto `<a`.
const DOC_FOOTNOTE_ATTR =
  /\s+data-md-footnote(?:-backref)?(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g;

function rewriteFootnotes(html: string): string {
  return (
    html
      // Drop document-authored markers before re-minting (see the spoof guard
      // above), but only inside anchor start tags — a global text strip would
      // corrupt prose containing the literal token and mangle unquoted spoof
      // attributes. Match the whole `<a …>` open tag and clean its attributes.
      .replace(/<a\b[^>]*>/g, (tag) => tag.replace(DOC_FOOTNOTE_ATTR, ""))
      .replace(/<a (?=[^>]*\bdata-footnote-ref\b)/g, "<a data-md-footnote ")
      .replace(
        /<a (?=[^>]*\bdata-footnote-backref\b)/g,
        "<a data-md-footnote-backref ",
      )
  );
}

// THE PARSERS THAT RENDER. The soft-break setting and the raw-HTML toggle are
// the axes that vary the parser, so one configured instance is kept per
// (breaks, rawHtml) rather than rebuilt on every call; rendering is
// synchronous, so sharing one is safe. Every call on one of these is a whole
// parse, lex through render — never a lex alone (`useGfmExtensions` says
// why; `lexBlocks` has its own).
const INSTANCES = new Map<string, Marked>();
function instance(breaks: boolean, rawHtml: boolean): Marked {
  const key = `${breaks}:${rawHtml}`;
  let inst = INSTANCES.get(key);
  if (!inst) {
    inst = buildMarked(breaks, rawHtml);
    INSTANCES.set(key, inst);
  }
  return inst;
}

// A line that can only be a delimiter row still arriving: pipes, dashes,
// colons and blanks, nothing else. The empty line just after a header row's
// newline is one — its delimiter row has not begun.
const DELIMITER_PREFIX_RE = /^ {0,3}[|:\- \t]*$/;
// A row that opens with a pipe: how an agent writes a table's header.
const PIPE_ROW_RE = /^ {0,3}\|/;

/** The text to show of a document still arriving, holding back a table that
 *  has begun but is not yet a table.
 *
 *  marked makes a table only once its header row and a complete delimiter row
 *  (one `---` cell per header cell) are both in. Before that it reads the
 *  lines as something else: `| Name | Size |` and the `| :-` under it as a
 *  paragraph of raw pipes, and `Name | Size` over a lone `-` as a setext
 *  heading. Streamed piece by piece, a table would flash through those before
 *  it snapped into place. So when the document's last block is a paragraph or
 *  heading that ends in such lines, they are withheld: the delimiter row in
 *  progress (with the empty line it starts on), and the header row above it
 *  when that opens with a pipe. A header with no outer pipes stays on show —
 *  it is indistinguishable from prose that mentions a pipe, and withholding
 *  it would stall that prose too.
 *
 *  Once the delimiter row completes the last block is a table, nothing is
 *  withheld, and its rows grow in place. A finished document is never passed
 *  here (`RenderOptions.streaming`), so nothing is withheld for good. */
function withholdUnfinishedTable(markdown: string): string {
  const lines = markdown.split("\n");
  const last = lines[lines.length - 1] ?? "";
  const above = lines[lines.length - 2];
  const drop =
    above?.includes("|") && DELIMITER_PREFIX_RE.test(last)
      ? PIPE_ROW_RE.test(above)
        ? 2
        : 1
      : PIPE_ROW_RE.test(last)
        ? 1
        : 0;
  if (drop === 0) return markdown;
  // Only lines marked has not already made a table — or put in a list, a
  // quote, a code block — are a table still arriving.
  const block = lexBlocks(markdown).findLast((token) => token.type !== "space");
  if (block?.type !== "paragraph" && block?.type !== "heading") return markdown;
  return lines.slice(0, -drop).join("\n");
}

/** Parse Markdown to raw (untrusted) HTML, the whole text as one string.
 *
 *  THE REFERENCE, NOT THE PATH THE COMPONENT DRAWS BY. `<Markdown>` draws
 *  from {@link renderMarkdownUnits}; nothing in the product calls this. It
 *  stays because it is the plain statement of what a text renders to, and the
 *  units are held against it for every text the tests render
 *  (`units.testlib.ts`). Sanitize before inserting, as with the units. */
export function renderMarkdownToRawHtml(
  markdown: string,
  opts: RenderOptions,
): string {
  const inst = instance(opts.breaks ?? true, opts.rawHtml ?? true);
  // Our config is fully synchronous (no async extensions), so both calls
  // return a string; the union with Promise only arises under `{ async: true }`.
  if (opts.inline) return inst.parseInline(markdown) as string;
  // Block parse: split front-matter off the body (so it never renders as a
  // spurious `<hr>` + Setext heading), parse the body, and normalize alerts.
  // The split runs for *every* block parse — the body must be stripped whether
  // or not the metadata is shown, or the compact intent slot would render the
  // `---` block as an hr + heading. The `frontMatter` option gates only whether
  // that stripped metadata comes back as a table (document) or is dropped
  // (compact); both are document-level concerns absent inline.
  const { yaml, body } = splitFrontMatter(markdown);
  const meta =
    (opts.frontMatter ?? true) && yaml !== null ? renderFrontMatter(yaml) : "";
  const shown = opts.streaming ? withholdUnfinishedTable(body) : body;
  return meta + rewriteFootnotes(rewriteAlerts(inst.parse(shown) as string));
}

/** A block parse's raw HTML, cut where the parser joins its top-level tokens.
 *
 *  THIS IS `Marked.parse` TAKEN APART AT ITS LAST STEP, and nothing else about
 *  it is different. `parse` runs, in this order: the `preprocess` hook (where
 *  `marked-gfm-heading-id` starts its slug count again), the lexer, the
 *  `processAllTokens` hook, the extensions' token walk (where
 *  `marked-footnote` moves its list to the end and `marked-alert` turns a
 *  quote into an alert), the parser, and the `postprocess` hook. The parser
 *  is a loop that renders each top-level token and appends the result
 *  (`Parser.parse`), and holds nothing from one token to the next: what a
 *  document keeps across its tokens — the heading slugs, the footnote
 *  numbers — lives in the extensions, and advances as each token is rendered.
 *  So the same steps are run once, on the same instance, and the parser is
 *  handed the tokens a group at a time in document order: every counter
 *  advances exactly as it does in one whole parse, and the pieces joined are
 *  the whole parse's output.
 *
 *  HOW THE TOKENS GROUP INTO UNITS:
 *   - a `space` token (blank lines; it renders nothing) joins the unit before
 *     it, or the first unit when it leads the document;
 *   - consecutive top-level `text` tokens are one unit: they are one run of
 *     text with no element between them;
 *   - every other token is its own unit;
 *   - a unit that renders nothing (a link definition, a footnote's own
 *     definition) is not listed.
 *
 *  RAW HTML MAKES THE BODY ONE UNIT, where raw HTML is admitted
 *  (`rawHtml`). That is a fact about the text, not about the renderer: a tag
 *  can open in one block and close in another (`<details>`, a blank line, a
 *  paragraph, a blank line, `</details>`), so no cut between blocks is known
 *  to fall between elements. One `html` token at any depth — block or inline
 *  — is enough. Where raw HTML is escaped to text it opens nothing, and the
 *  document is cut as any other.
 *
 *  NO TOKEN OUTLIVES THIS CALL. The footnote plugin's notes token is one
 *  object per parser, emptied at the next lex, so a token kept would change
 *  under its holder: what a caller keeps of a unit is its HTML string. */
function renderBlockUnits(
  inst: Marked,
  markdown: string,
  rawHtml: boolean,
): string[] {
  const options = { ...inst.defaults };
  const hooks = options.hooks;
  if (hooks) {
    hooks.options = options;
    hooks.block = true;
  }
  const source = hooks ? (hooks.preprocess(markdown) as string) : markdown;
  const lex = hooks ? hooks.provideLexer(true) : inst.Lexer.lex;
  const lexed = lex(source, options);
  const tokens = hooks ? hooks.processAllTokens(lexed) : lexed;
  if (options.walkTokens) inst.walkTokens(tokens, options.walkTokens);
  const parse = hooks ? hooks.provideParser(true) : inst.Parser.parse;
  const render = (group: Token[]): string => {
    const html = parse(group, options) as string;
    return hooks ? (hooks.postprocess(html) as string) : html;
  };

  if (rawHtml) {
    let holdsRawHtml = false;
    inst.walkTokens(tokens, (token) => {
      if (token.type === "html") holdsRawHtml = true;
    });
    if (holdsRawHtml) return [render(tokens)];
  }

  const groups: Token[][] = [];
  // `space` tokens ahead of the first unit: they join it.
  let leading: Token[] = [];
  for (const token of tokens) {
    const last = groups[groups.length - 1];
    if (token.type === "space") {
      if (last) last.push(token);
      else leading.push(token);
    } else if (
      token.type === "text" &&
      last?.[last.length - 1]?.type === "text"
    ) {
      last.push(token);
    } else {
      groups.push([...leading, token]);
      leading = [];
    }
  }
  return groups.map(render).filter((html) => html !== "");
}

/** Parse Markdown to raw (untrusted) HTML, as the UNITS the document is drawn
 *  by: `renderMarkdownUnits(markdown, opts).join("")` is
 *  `renderMarkdownToRawHtml(markdown, opts)` for every input, and each unit is
 *  whole markup on its own, so a unit that did not change need not be
 *  sanitized or drawn again. Sanitize each before inserting it.
 *
 *  A block parse's units are its top-level blocks ({@link renderBlockUnits}
 *  says how they group, and when a body is one unit). The front-matter
 *  table, when shown, is always a unit of its own and the first: it is this
 *  module's own closed markup with every value escaped, so nothing in the
 *  body — raw HTML included — can reach into it. An inline parse is one
 *  unit. */
export function renderMarkdownUnits(
  markdown: string,
  opts: RenderOptions,
): readonly string[] {
  const rawHtml = opts.rawHtml ?? true;
  const inst = instance(opts.breaks ?? true, rawHtml);
  if (opts.inline) return [inst.parseInline(markdown) as string];
  const { yaml, body } = splitFrontMatter(markdown);
  const meta =
    (opts.frontMatter ?? true) && yaml !== null ? renderFrontMatter(yaml) : "";
  const shown = opts.streaming ? withholdUnfinishedTable(body) : body;
  const units = renderBlockUnits(inst, shown, rawHtml).map((html) =>
    rewriteFootnotes(rewriteAlerts(html)),
  );
  return meta === "" ? units : [meta, ...units];
}

// A fence line: up to three spaces of indent, then a run of three or more
// backticks or tildes. The closer allows only trailing spaces/tabs after it.
const FENCE_OPENER_RE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSER_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** Whether a fenced code token's closing fence has arrived. Its `text` cannot
 *  tell: an unclosed fence at the end of the input is still a `code` token,
 *  and one character before the closer completes its text equals the finished
 *  text. Its `raw` can: a finished block's last line is a closing fence — the
 *  same character as the opener, at least as many of them, nothing else. */
function isFinishedFence(token: Tokens.Code): boolean {
  const lines = token.raw.replace(/\n+$/, "").split("\n");
  if (lines.length < 2) return false;
  const opener = FENCE_OPENER_RE.exec(lines[0] ?? "")?.[1];
  const closer = FENCE_CLOSER_RE.exec(lines[lines.length - 1] ?? "")?.[1];
  return (
    opener !== undefined &&
    closer !== undefined &&
    closer[0] === opener[0] &&
    closer.length >= opener.length
  );
}

/** THE PARSER THAT ONLY READS — built once, by the same `buildMarked` every
 *  rendering parser is built by (one grammar), kept out of `INSTANCES`, and
 *  never asked to render. A pass over a text's structure draws nothing, so it
 *  must not be able to change what the next drawing says; the footnote plugin
 *  counts references on the parser it is given (`useGfmExtensions`), and on
 *  this one that count is read by nobody. */
let structureReader: Marked | undefined;

/** The document's top-level block tokens, lexed with the package's own
 *  grammar on the parser that only reads ({@link structureReader}), with
 *  `visit` called on every token, nested ones included. Block structure does
 *  not depend on the `breaks` / `rawHtml` switches the rendering parsers
 *  differ by, so one reader serves every variant. The extensions' own token
 *  walk runs in the same pass, exactly as `parse` runs it: the footnote
 *  plugin ends a document's notes there, and without it the next lex of a
 *  reference on this parser throws. */
function lexBlocks(
  markdown: string,
  visit?: (token: Token) => void,
): TokensList {
  structureReader ??= buildMarked(false, true);
  const inst = structureReader;
  const tokens = inst.lexer(markdown);
  const extensionWalk = inst.defaults.walkTokens;
  inst.walkTokens(tokens, (token) => {
    extensionWalk?.call(inst, token);
    visit?.(token);
  });
  return tokens;
}

/** The text of every FINISHED ` ```mermaid ` block in the document, in order —
 *  the ones the component asks to have drawn. A block whose closing fence has
 *  not arrived (a chat answer still streaming, an intent being typed, a file
 *  still being written) is not listed, so it stays an ordinary code block and
 *  never reaches mermaid. Nor is an empty (or whitespace-only) block: there is
 *  nothing to draw, and mermaid would only answer "No diagram type detected".
 *  Each entry equals the `textContent` the sanitizer reads from that block's
 *  `<code>`, which is how a drawing finds its block.
 *
 *  Lexed with the package's own parser (`lexBlocks`, front-matter split off,
 *  as the render does), walking into lists and quotes. */
export function mermaidSources(markdown: string): string[] {
  const sources: string[] = [];
  lexBlocks(splitFrontMatter(markdown).body, (token) => {
    if (
      token.type === "code" &&
      fenceLang(token as Tokens.Code) === DIAGRAM_LANG &&
      (token as Tokens.Code).text.trim() !== "" &&
      isFinishedFence(token as Tokens.Code)
    ) {
      sources.push((token as Tokens.Code).text);
    }
  });
  return sources;
}

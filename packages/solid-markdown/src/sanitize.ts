/** DOM-dependent sanitization of `marked`-produced HTML, isolated from the
 *  parse layer (./render) so that layer stays Node-testable. DOMPurify needs a
 *  live `window`, so this module is browser-only.
 *
 *  The policy is a *tight, Markdown-specific allowlist* — not DOMPurify's broad
 *  defaults. DOMPurify's defaults keep `style`/`class`/`id` attributes plus the
 *  whole SVG/MathML/interactive-element surface, any of which an untrusted
 *  README could use to apply global app styles, render focusable controls, or
 *  otherwise take over the host. Since the result is inserted straight into
 *  Kolu's live DOM, we pin `ALLOWED_TAGS` / `ALLOWED_ATTR` to exactly the
 *  README subset we want and nothing else.
 *
 *  Two scopes share this module:
 *    - the *document* preview keeps the inline HTML a real-world README leans on
 *      — alignment wrappers (`<p align>`), `<details>`/`<summary>`, `<kbd>`,
 *      `<sub>`/`<sup>`, task-list `<input>`s, images;
 *    - the *intent* surfaces (compact / inline chat slots) get a stricter scope
 *      with no raw block HTML and no authored images, since those are
 *      clickable UI rows, not documents.
 *
 *  Sanitizing to a detached DOM (rather than a string) lets us run a few small
 *  passes on the *result*, where markdown-rendered and inline HTML have
 *  converged into one tree:
 *    - apply the per-slot link policy to *every* anchor (markdown- or
 *      inline-HTML-sourced): drop it when links are off, tag a repo-relative
 *      href for in-app interception, else force an external link to
 *      `target="_blank" rel="noopener noreferrer"`;
 *    - swap any image whose src can't load here (a repo-relative README image)
 *      for a labelled fallback chip instead of a broken-image icon;
 *    - swap a drawn ` ```mermaid ` block for its diagram (both scopes). The
 *      `<figure>` and its two `<img>`s are minted here, after DOMPurify, like
 *      the copy button — so the intent scope still admits no image an author
 *      wrote. The diagram's SVG reaches the DOM only as a `data:` image URL,
 *      never as markup: browsers run no script and apply no style from an
 *      `<img>`. */

import DOMPurify from "dompurify";
import type { Diagram } from "./diagram";
import { DIAGRAM_LANG } from "./render";
import { hasOwnScheme, isLoadableImage, safeHref } from "./url-policy";

/** Per-slot policy for the sanitize pass — mirrors the renderer's
 *  `RenderOptions` so one object threads parse + sanitize. */
export type SanitizeOptions = {
  /** Keep real anchors (true) or unwrap them to their inner content (false).
   *  Off for slots whose own click handler must win over a nested anchor. */
  links: boolean;
  /** Allow the README inline-HTML / image surface. Off for the compact and
   *  inline intent slots, which are clickable UI rows, not documents — there a
   *  user/agent string must not inject block HTML or images. */
  richHtml: boolean;
  /** Resolve a non-absolute image `src` (a repo-relative README image like
   *  `./docs/logo.png`) to a URL the browser can actually load — e.g. the
   *  host's per-repo file route. Returns `undefined` when the src can't be
   *  resolved, in which case the image degrades to a labelled chip. App-
   *  agnostic: the host supplies the mapping; the package just applies it. */
  resolveImageSrc?: (src: string) => string | undefined;
  /** Syntax-highlight a fenced code block, returning *trusted* HTML (Shiki
   *  output of escaped code text) or `undefined` to leave the block plain.
   *  Wired only for the document preview, once the highlighter is warm. */
  highlightCode?: (code: string, lang: string) => string | undefined;
  /** The drawn diagram for a ` ```mermaid ` block's source text, or
   *  `undefined` while it has none (unfinished, not asked yet, still drawing),
   *  in which case the block renders exactly as any code block. Honoured in
   *  both scopes. */
  diagram?: (source: string) => Diagram | undefined;
};

// The README inline-HTML subset, plus the tags `marked` emits for GFM. No
// `style`/`script`/`iframe`/`form`/`object`/`embed`/SVG/MathML, no media or
// arbitrary interactive controls — only the disabled task-list checkbox.
const DOCUMENT_TAGS = [
  // Block structure marked emits.
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  // Inline text.
  "a",
  "img",
  "code",
  "em",
  "strong",
  "del",
  "s",
  "ins",
  "mark",
  "sub",
  "sup",
  "kbd",
  "abbr",
  "small",
  "b",
  "i",
  "u",
  // README-flavoured containers.
  "details",
  "summary",
  "input",
  // Definition lists, figures, table caption/colgroup (raw-HTML in READMEs),
  // and the footnotes/alert containers the marked extensions emit.
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "caption",
  "colgroup",
  "col",
  "section",
];

// Intent slots: the text marks and blocks markdown produces, GFM tables
// included — no images, no raw-HTML containers, no inputs.
const INTENT_TAGS = [
  "p",
  "br",
  "span",
  "a",
  "code",
  "em",
  "strong",
  "del",
  "s",
  "ins",
  "mark",
  "sub",
  "sup",
  "kbd",
  "abbr",
  "small",
  "b",
  "i",
  "u",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

// Exactly the attributes the allowed tags need — `style`/`class`/`id` are
// deliberately *absent* so a previewed document can't restyle or anchor itself
// into the app. `href` is re-validated below; `target`/`rel` are re-stamped.
const DOCUMENT_ATTR = [
  "href",
  "title",
  "alt",
  "src",
  "align",
  "type",
  "checked",
  // Inert structural/state attributes (no script surface): list numbering,
  // image dimensions, table cell spans, disclosure state, lazy loading, and
  // `disabled` — which marked stamps on task checkboxes and is the signal the
  // task pass keys on (it must survive DOMPurify to be read back).
  "start",
  "width",
  "height",
  "colspan",
  "rowspan",
  "open",
  "loading",
  "disabled",
  // `id` is kept so heading anchors + footnote refs have landing targets, but
  // every id is namespaced (md- prefix) post-sanitize so an untrusted README
  // can't collide with an app id (see sanitizeHtml).
  "id",
  // The alert type + title marker the renderer rewrites marked-alert's class
  // markup into (class itself stays forbidden).
  "data-md-alert",
  "data-md-alert-title",
  // The marker the renderer stamps on a YAML front-matter table so the
  // stylesheet can give it its own muted, borderless treatment (`class` is
  // forbidden, so this data attribute carries the hook).
  "data-md-frontmatter",
  // The fence language the renderer stamps on `<code>` so the code-block pass
  // can syntax-highlight it (`class` is forbidden, so this carries it).
  "data-lang",
  // The wikilink marker the renderer stamps on a `[[Note]]` anchor. Unlike
  // `data-md-rel` (derived post-sanitize by the link policy below), this one
  // must come from the parser — only the parser can tell a `[[…]]` reference
  // from a `[]()` link — so it has to survive DOMPurify, hence the allowlist
  // entry. The link policy keys on it to route the click to the pathless
  // wikilink resolver instead of the directory-relative one.
  "data-md-wikilink",
  // The footnote markers the renderer (`rewriteFootnotes`) stamps on the two
  // anchor kinds: `data-md-footnote` on a forward reference, and the sibling
  // `data-md-footnote-backref` on the ↩ back-ref. Like `data-md-wikilink`, only
  // the parser can distinguish a forward ref from its back-ref, so both flags
  // are minted pre-sanitize and must survive DOMPurify (which strips
  // marked-footnote's own `class`/`data-footnote-*` markers). The client keys on
  // the forward flag to open the definition in a popover and on the back-ref
  // flag to strip ↩ links from the popover clone.
  "data-md-footnote",
  "data-md-footnote-backref",
];
// `data-lang` marks a fenced block's language, which is how a mermaid block is
// recognised, and `align` a table column's alignment. Safe here: this scope
// escapes raw HTML at parse time, so only the parser's own renderers — the
// fence and the table cell — can produce either attribute.
const INTENT_ATTR = ["href", "title", "data-lang", "align"];

function configFor(opts: SanitizeOptions) {
  // An explicit `ALLOWED_TAGS`/`ALLOWED_ATTR` *array* replaces DOMPurify's
  // default base (html+svg+mathml) outright — so SVG/MathML and every
  // unlisted interactive/media element are excluded simply by not being in
  // these lists. We deliberately do NOT set `USE_PROFILES`: a profile would
  // overwrite the explicit lists with the full html allowlist and silently
  // re-admit `style`/`class`/inputs/etc.
  //
  // `ALLOWED_ATTR` alone is *not* a complete allowlist: DOMPurify keeps any
  // `data-*` / `aria-*` attribute by default (its `ALLOW_DATA_ATTR` /
  // `ALLOW_ARIA_ATTR` short-circuit the `ALLOWED_ATTR` check). Markdown emits
  // neither, and we don't want an untrusted README seeding `data-*` hooks the
  // app might read or `aria-*` it didn't author — so we turn both off to make
  // the attribute set exactly `DOCUMENT_ATTR` / `INTENT_ATTR`.
  return {
    ALLOWED_TAGS: opts.richHtml ? DOCUMENT_TAGS : INTENT_TAGS,
    ALLOWED_ATTR: opts.richHtml ? DOCUMENT_ATTR : INTENT_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM: true,
  };
}

/** Prefix for every id/hash-href the sanitizer keeps, so an untrusted
 *  document's anchors stay self-consistent but can't collide with app ids. */
const ID_NS = "md-";

/** Trailing path segment, used to label a fallback chip whose image had no
 *  alt text so it still says something useful. */
function basename(src: string): string {
  // `split(…, 1)[0]` is always present at runtime, but `noUncheckedIndexedAccess`
  // types it `string | undefined`, so keep the `?? src` to satisfy the checker.
  const path = src.split(/[?#]/, 1)[0] ?? src;
  const segments = path.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? "image";
}

/** Apply the per-slot link policy to one anchor that survived sanitization
 *  (markdown- or inline-HTML-sourced alike). When links are off, unwrap it to
 *  its children so the text survives but the anchor doesn't. When on, drop a
 *  non-allowlisted href; otherwise sort the kept anchor into one of three
 *  buckets the component then handles on click. This is the *only* link-policy
 *  site: the render layer emits marked's default `<a href=…>` and applies no
 *  policy, so markdown `[]()` and raw inline `<a>` both pick the policy up here,
 *  uniformly, exactly once. */
function applyLinkPolicy(anchor: Element, links: boolean): void {
  const unwrap = () => anchor.replaceWith(...Array.from(anchor.childNodes));
  if (!links) {
    unwrap();
    return;
  }
  const href = anchor.getAttribute("href");
  // Wikilink marker (`[[Note]]`, stamped by the renderer): trust it ONLY on a
  // parser-minted anchor. The renderer always emits `href="#"` and carries the
  // resolver payload on `data-md-wikilink` itself, so a genuine wikilink reads
  // exactly `href="#"`. A README's *raw* HTML can mint `<a data-md-wikilink …>`
  // too (the marker is in the document allowlist) — but with any *other* href
  // that's a spoof trying to opt a raw anchor into the host's pathless resolver,
  // so strip the marker and let the href fall through to the normal policy below
  // (external → `target=_blank`, relative → `data-md-rel`, unsafe → unwrapped).
  // Net: the marker is only ever honoured on the renderer's own `href="#"`
  // output, so raw HTML can't opt into wikilink behaviour.
  if (anchor.hasAttribute("data-md-wikilink")) {
    if (href === "#") return;
    anchor.removeAttribute("data-md-wikilink");
  }
  const safe = href ? safeHref(href) : undefined;
  if (safe === undefined) {
    unwrap();
    return;
  }
  // In-page anchors (TOC jumps, footnote refs/back-refs) must stay in the
  // document — a new tab to `#frag` would just blank-load the app shell. The
  // component intercepts the click to scroll within the preview.
  if (safe.startsWith("#")) return;
  // A scheme-less href is a *repo-relative* path, not an external URL. Tag it
  // so the component intercepts the click and routes it through the host's
  // file-open front door, instead of letting the browser resolve it against the
  // app origin and navigate a new tab to a bogus route (#1161). The host opens
  // the linked file in the Code tab, GitHub-style.
  if (!hasOwnScheme(safe)) {
    anchor.setAttribute("data-md-rel", "");
    return;
  }
  // A genuine external link (http(s)/mailto) opens in a new tab with a severed
  // opener so it can't navigate or reach back into the Kolu tab.
  anchor.setAttribute("target", "_blank");
  anchor.setAttribute("rel", "noopener noreferrer");
}

/** The trusted-injection seam: when a highlighter is supplied and returns
 *  markup, replace the plain `<pre>` in the tree with Shiki's themed `<pre>` and
 *  return that; otherwise return the original `<pre>` untouched. Shiki's output
 *  is trusted (it escapes the code text into the span tree), so it's injected
 *  past the allowlist via a `<template>` — the `style`/`class` it relies on
 *  would otherwise be stripped. This is the one place class/style survive, so it
 *  owns nothing else: no wrapping, no buttons, no mutable reassignment leaking
 *  out — just the chosen element. */
function highlightInto(
  pre: Element,
  highlight?: (code: string, lang: string) => string | undefined,
): Element {
  if (!highlight) return pre;
  const code = pre.querySelector(":scope > code");
  const text = code?.textContent ?? "";
  const lang = code?.getAttribute("data-lang") ?? "";
  const html = highlight(text, lang);
  if (!html) return pre;
  const tpl = document.createElement("template");
  tpl.innerHTML = html; // trusted: Shiki output of escaped code text
  const shikiPre = tpl.content.querySelector("pre");
  if (!shikiPre) return pre;
  pre.replaceWith(shikiPre);
  return shikiPre;
}

/** Pure DOM decoration, highlight-agnostic: wrap the given code block in a
 *  `.kolu-md-code` container and append a copy button. The button + wrapper are
 *  elements we mint here, not from the document, so they need no allowlist
 *  entry. */
function wrapWithCopyButton(block: Element): void {
  const wrap = document.createElement("div");
  wrap.className = "kolu-md-code";
  block.replaceWith(wrap);
  wrap.appendChild(block);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "kolu-md-copy";
  button.setAttribute("data-md-copy", "");
  button.setAttribute("aria-label", "Copy code");
  wrap.appendChild(button);
}

/** Highlight (when a highlighter is supplied) and decorate a fenced code
 *  block: replace the plain `<pre>` with Shiki's themed markup, then wrap it in
 *  a `.kolu-md-code` container carrying a copy button. */
function enhanceCodeBlock(
  pre: Element,
  highlight?: (code: string, lang: string) => string | undefined,
): void {
  if (!pre.querySelector(":scope > code")) return;
  wrapWithCopyButton(highlightInto(pre, highlight));
}

/** The drawn diagram, as the sanitizer's own elements: a `<figure>` holding
 *  the light and the dark image (the stylesheet shows one by the app's
 *  `.dark` class). Each image states its size so a re-render of the
 *  surrounding text — a chat message rewrites its DOM on every piece — never
 *  collapses the row, and decodes synchronously so the re-created image
 *  paints in the same frame. */
function diagramFigure(diagram: Extract<Diagram, { ok: true }>): Element {
  const figure = document.createElement("figure");
  figure.setAttribute("data-md-diagram", "");
  for (const [scheme, image] of [
    ["light", diagram.light],
    ["dark", diagram.dark],
  ] as const) {
    const img = document.createElement("img");
    img.setAttribute("data-md-scheme", scheme);
    img.setAttribute("src", image.src);
    img.setAttribute("width", String(image.width));
    img.setAttribute("height", String(image.height));
    img.setAttribute("alt", "Mermaid diagram");
    img.setAttribute("decoding", "sync");
    figure.appendChild(img);
  }
  return figure;
}

/** Sanitize `marked`-produced HTML into DOM-safe markup under the given
 *  per-slot policy. Returns an empty string when there is no DOM (SSR / Node),
 *  since there is nothing to render into anyway. */
export function sanitizeHtml(rawHtml: string, opts: SanitizeOptions): string {
  if (typeof window === "undefined") return "";

  const root = DOMPurify.sanitize(
    rawHtml,
    configFor(opts),
  ) as unknown as HTMLElement;

  // Apply the link policy to every anchor — not just the renderer's, and not
  // just the ones that happen to carry a `target`.
  for (const anchor of root.querySelectorAll("a")) {
    applyLinkPolicy(anchor, opts.links);
  }

  // `<input>` is allowed only to carry a GFM task-list checkbox, and the
  // preview is read-only — so every checkbox stays presentational (disabled),
  // the way GitHub renders a README's task list. Any other input (a stray
  // `type="text"`, etc.) is dropped.
  for (const input of root.querySelectorAll("input")) {
    if (input.getAttribute("type") === "checkbox") {
      input.setAttribute("disabled", "");
    } else {
      input.remove();
    }
  }

  // Code blocks. A drawn mermaid block becomes its diagram; an undrawable one
  // keeps its source and gains the reason below it (both scopes). Otherwise,
  // in the document scope only, syntax-highlight (when a highlighter is
  // supplied) and wrap each in a copy-button affordance.
  for (const pre of Array.from(root.querySelectorAll("pre"))) {
    const code = pre.querySelector(":scope > code");
    const diagram =
      code?.getAttribute("data-lang") === DIAGRAM_LANG
        ? opts.diagram?.(code.textContent ?? "")
        : undefined;
    if (diagram?.ok) {
      pre.replaceWith(diagramFigure(diagram));
      continue;
    }
    if (diagram) {
      // Placed while the `<pre>` still stands where it was: the decoration
      // below replaces it in place, so the note ends up after the wrapper.
      const error = document.createElement("p");
      error.setAttribute("data-md-diagram-error", "");
      error.textContent = diagram.message;
      pre.after(error);
    }
    if (opts.richHtml) enhanceCodeBlock(pre, opts.highlightCode);
  }

  // Resolve images (markdown- or inline-HTML-sourced alike): absolute http(s)/
  // data URIs load as written; a repo-relative src is handed to the host's
  // resolver (→ the per-repo file route); anything still un-loadable degrades
  // to a labelled chip rather than a broken-image icon.
  for (const img of root.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (isLoadableImage(src)) continue;
    const resolved = opts.resolveImageSrc?.(src);
    if (resolved !== undefined) {
      img.setAttribute("src", resolved);
      img.setAttribute("loading", "lazy");
      continue;
    }
    const chip = document.createElement("span");
    chip.className = "kolu-md-img-fallback";
    chip.title = src;
    chip.textContent = img.getAttribute("alt") || basename(src);
    img.replaceWith(chip);
  }

  // Namespace every id and the in-page hrefs that target them, so a document's
  // heading/footnote anchors resolve among themselves without colliding with
  // the app's ids.
  for (const el of root.querySelectorAll("[id]")) {
    const id = el.getAttribute("id");
    if (id) el.setAttribute("id", `${ID_NS}${id}`);
  }
  for (const anchor of root.querySelectorAll('a[href^="#"]')) {
    const href = anchor.getAttribute("href");
    if (href && href.length > 1) {
      anchor.setAttribute("href", `#${ID_NS}${href.slice(1)}`);
    }
  }

  return root.innerHTML;
}

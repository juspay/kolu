# @kolu/solid-markdown

Markdown rendered into themed, sanitized DOM for a Solid app. The pipeline is
three stages: `marked` in GFM mode parses to raw HTML (`src/render.ts`),
DOMPurify sanitizes it (`src/sanitize.ts`), and the `Markdown` component mounts
the result in a `.kolu-md` container.

The component runs the pipeline unit by unit. A unit is a top-level block of
the document (`renderMarkdownUnits`), kept by its raw HTML. A unit whose raw
HTML did not change is not sanitized again and keeps its DOM nodes, so a
piece of a streaming answer rewrites the paragraph it lands in and nothing
else. No element is added per unit: the container's children are the blocks
themselves.

Finished ` ```mermaid ` blocks take a side path. `render.ts` lists them
(`mermaidSources`), `src/diagram.ts` draws each distinct source once, in a
hidden sandboxed iframe built for that one block and removed when it answers
(`src/diagram-frame.ts`, running `src/diagram-frame-program.js`; at most three
at a time), and remembers the result. The sanitize pass swaps each drawn block
for a `<figure>` holding a light and a dark `<img>`.

| Entry | What it holds |
| --- | --- |
| `.` | `Markdown`, `MarkdownVariant`, `bindMarkdownLinks`, `decorateInlineCode`, `InlineCodeAction`, `resolveWikilink`, `WikilinkResolution`. |
| `./render` | `renderMarkdownUnits` (the HTML, cut into the units `<Markdown>` draws a document by), `renderMarkdownToRawHtml` (the same HTML whole: the reference the units are tested against, which nothing in the product calls), `splitFrontMatter`, `mermaidSources`, `DIAGRAM_LANG`, `RenderOptions`. Output is untrusted HTML. |
| `./url-policy` | `safeHref`, `isLoadableImage`, and a re-export of `hasOwnScheme`. |
| `./markdown.css` | The stylesheet, scoped to `.kolu-md`. |

Depended on by `kolu-client` and `@kolu/solid-fileview`. It depends on
`@kolu/grammars`, `@kolu/html-escape` and `@kolu/url-shape` inside the
workspace, plus `marked` and three of its plugins, `dompurify`, `shiki`,
`yaml`, `solid-js` 2 and `@solidjs/web` 2, and `mermaid`. Only mermaid's
prebuilt single file is used, as an asset URL loaded into the frame.

A host that bundles this package takes `grammarsAlias()` from
`@kolu/grammars/vite` in its Vite config.

## Variants

`variant` picks the parse mode and the styling scale.

- `inline` — inline-only parse, no block wrapper, for annotation slots. Links
  default off, so the slot's own click handler wins.
- `compact` — block parse at chat and dock scale. Draws GFM tables and
  finished mermaid blocks.
- `document` — full-pane preview: GitHub-faithful soft breaks, Shiki
  highlighting (languages Shiki does not bundle come from `@kolu/grammars`),
  copy buttons, front-matter table, read-only task-list checkboxes, and
  finished mermaid blocks drawn as diagrams. The preview never writes back to
  the file.

`inline` never draws a diagram: a one-line parse cannot hold a code block.

The host wires the parts that are its concern: `resolveImageSrc` for a
repo-relative image, `onNavigateRelative` for a repo-relative link,
`onNavigateWikilink` for `[[Note]]`, and `onFootnote` for a footnote popover.
Each one unwired leaves that link kind inert, never navigating the app origin.

`streaming` says the text is still arriving. While it is set, a table whose
delimiter row is not complete is held back, so it appears as a table rather
than as raw pipes or a heading first. A block variant only.

`onRendered` is called once per update in which any unit's DOM was written,
including a re-render with unchanged text when a diagram lands. It is where a
host re-applies its own passes over the rendered DOM. A write replaces the
nodes of the units that changed and leaves the rest, so a host's pass must be
one that can run again over nodes it has already visited.

`inlineCode` makes inline code a host can act on pressable. The host answers
for one span's exact text (`action`: a name for the press and whether it is
open now, or `undefined`), and a span it answers for becomes a `<button>`
around the same `<code>`, with that name as its `aria-label`. `onPress` gets
the text and the button. kolu's Conductor uses it to open a file it names.
`action` is asked per unit: about a unit's spans when the unit is first drawn,
and again only when an answer it gave for one of them changes.

## What not to break

- Raw HTML from `./render` must pass through `sanitizeHtml` before it reaches
  the DOM. Keeping the parse layer DOM-free is what lets it be tested in plain
  Node, where DOMPurify and `window` are absent.
- `renderMarkdownUnits` joined is `renderMarkdownToRawHtml`, and its units
  sanitized one at a time and joined are that output sanitized whole.
  `units.testlib.ts` holds every text the render and sanitize tests render to
  both, cut at every line end, under each variant's options. A body that
  holds raw HTML, where raw HTML is admitted, is one unit: a tag can open in
  one block and close in another.
- A pass that only reads a text's structure (`mermaidSources`, the check for
  a table still arriving) lexes on a parser of its own, never on one that
  renders. The footnote plugin counts references on the parser it is given
  and returns to zero only when one is rendered.
- Link and image policy live in the sanitize pass only. Markdown-minted tags and
  inline HTML tags converge there, so one decision covers both.
- `rawHtml` is decided at the token level, not by the tag allowlist. A compact
  or inline slot is a UI row built from user and agent strings, so a raw `<h1>`
  or `<a>` must render as literal text there.
- Shiki output is trusted markup because Shiki escapes the code text itself. Any
  other injected HTML is not.
- `resolveWikilink` matches whole basenames, never stems: `[[lua-filters]]`
  resolves to `lua-filters.md` and not to `lua-filters.feature`. Matching is
  NFC-normalized and the returned path is the verbatim repo entry.
- `bindMarkdownLinks` is the single home for the `data-md-*` flag to handler
  mapping. Every consumer of sanitized Markdown DOM plugs into it rather than
  re-deriving the routing. It returns its unbind and registers no cleanup of
  its own: a caller binding from a `ref` callback (where Solid 2 forbids
  `onCleanup`) keeps the unbind and runs it from its component body's cleanup.
- `decorateInlineCode` runs after the sanitizer and only moves the `<code>`
  nodes the sanitizer produced into buttons it builds itself, so a span's text
  can never become markup. Code inside `<pre>` is never touched.
- Mermaid runs only inside a sandboxed frame (`sandbox="allow-scripts"`, so it
  cannot reach kolu). Its CSP blocks fetches, images and sockets, but a script
  in it can still navigate the frame or use WebRTC, so a frame draws exactly
  one block and is removed: it must never hold more than the block it is
  drawing. Never import `mermaid` into the page; the only reference is the
  `?url` asset path in `diagram-frame.ts`.
- A frame's answer is untrusted: its reported sizes are checked
  (`parseFrameImage`) before they reach the `<img>`.
- A diagram's SVG reaches the page only as an `<img>` source (a `data:` URL),
  and an error message only as `textContent`. Never parse either as markup.
- Only a block whose closing fence has arrived is a diagram. An unfinished
  block stays a code block, so streaming text never flashes a parse error.
- `streaming` only ever withholds the trailing lines of a table still
  arriving, and only while the last block is a paragraph or heading. A
  finished text is rendered whole.
- `LIMITATIONS.md` lists what the renderer does not support, such as maths and
  emoji shortcodes. Keep it in step when you add or drop a feature.

Tests sit beside each stage: `render.test.ts`, `units.test.ts`,
`sanitize.test.ts`, `diagram.test.ts`, `url-policy.test.ts`,
`wikilink.test.ts`, `highlight.test.ts` and `inlineCode.test.ts` are pure.
`Markdown.units.test.tsx` mounts the component, sanitizer included, and asks
which DOM node each block is. Every file runs under jsdom, which DOMPurify
supports.

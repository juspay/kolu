/** A DOCUMENT'S UNITS — what `renderMarkdownUnits` cuts a parse into, and the
 *  property that makes drawing by unit the same drawing (`units.testlib.ts`).
 *
 *  The rules are asserted on small documents whose units can be read. The
 *  property is asserted on a corpus of the constructs that could break it:
 *  the things a parser keeps across blocks (heading slugs, footnotes, link
 *  definitions), the things that span blocks (raw HTML), and the things that
 *  change shape while they arrive (a table, a fence). Every text
 *  `render.test.ts` and `sanitize.test.ts` render is held to it too, when
 *  each file's tests are over. */

import { describe, expect, it } from "vitest";
import { renderMarkdownToRawHtml, renderMarkdownUnits } from "./render";
import { cutAtLineEnds, expectUnitsHold } from "./units.testlib";

const compact = { breaks: true, rawHtml: false, frontMatter: false } as const;
const doc = { breaks: false, rawHtml: true, frontMatter: true } as const;

describe("renderMarkdownUnits — how a parse is cut", () => {
  it("gives each top-level block its own unit, in order", () => {
    expect(
      renderMarkdownUnits("one\n\n- a\n- b\n\n```js\nx\n```\n", compact),
    ).toEqual([
      "<p>one</p>\n",
      "<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n",
      '<pre><code data-lang="js">x</code></pre>\n',
    ]);
  });

  it("adds no unit for blank lines, wherever they fall", () => {
    expect(renderMarkdownUnits("\n\none\n\n\n\ntwo\n\n\n", compact)).toEqual([
      "<p>one</p>\n",
      "<p>two</p>\n",
    ]);
    expect(renderMarkdownUnits("\n\n\n", compact)).toEqual([]);
    expect(renderMarkdownUnits("", compact)).toEqual([]);
  });

  it("lists nothing for a block that renders nothing", () => {
    // A link definition is a block of its own and draws nothing.
    expect(
      renderMarkdownUnits("see [it][x]\n\n[x]: https://example.com\n", compact),
    ).toEqual(['<p>see <a href="https://example.com">it</a></p>\n']);
  });

  it("puts the front-matter table first, as a unit of its own", () => {
    const units = renderMarkdownUnits("---\ntitle: T\n---\n\nbody\n", doc);
    expect(units).toHaveLength(2);
    expect(units[0]).toContain("data-md-frontmatter");
    expect(units[1]).toBe("<p>body</p>\n");
    // Raw HTML makes the BODY one unit; the table is still its own.
    const withHtml = renderMarkdownUnits(
      "---\ntitle: T\n---\n\n<details>\n\ninside\n\n</details>\n\nafter\n",
      doc,
    );
    expect(withHtml).toHaveLength(2);
    expect(withHtml[0]).toBe(units[0]);
    // Where the table is not shown, it is not a unit either.
    expect(
      renderMarkdownUnits("---\ntitle: T\n---\n\nbody\n", compact),
    ).toEqual(["<p>body</p>\n"]);
  });

  it("makes an inline parse one unit", () => {
    expect(
      renderMarkdownUnits("a **b**\n\nc", { ...compact, inline: true }),
    ).toHaveLength(1);
  });

  it("makes a document that holds raw HTML one unit, where raw HTML is admitted", () => {
    // A tag that opens in one block and closes in another.
    const spanning = "<details>\n\ninside\n\n</details>\n\nafter\n";
    expect(renderMarkdownUnits(spanning, doc)).toHaveLength(1);
    // One inline tag, deep in a list, is enough.
    expect(
      renderMarkdownUnits("first\n\n- press <kbd>K</kbd>\n\nlast\n", doc),
    ).toHaveLength(1);
    // Where it is escaped to text it opens nothing: the cut is by block.
    expect(renderMarkdownUnits(spanning, compact).length).toBeGreaterThan(1);
    // And a document with none is cut by block in the document variant too.
    expect(renderMarkdownUnits("one\n\ntwo\n", doc)).toHaveLength(2);
  });

  it("counts heading slugs on across units", () => {
    expect(renderMarkdownUnits("# Same\n\ntext\n\n# Same\n", compact)).toEqual([
      '<h1 id="same">Same</h1>\n',
      "<p>text</p>\n",
      '<h1 id="same-1">Same</h1>\n',
    ]);
    // And from the start again for the next document on the same instance.
    expect(renderMarkdownUnits("# Same\n", compact)).toEqual([
      '<h1 id="same">Same</h1>\n',
    ]);
  });

  it("numbers footnotes across units and lists them as the last one", () => {
    const units = renderMarkdownUnits(
      "one[^a]\n\ntwo[^b]\n\n[^a]: A\n[^b]: B\n",
      compact,
    );
    expect(units).toHaveLength(3);
    expect(units[0]).toContain(">1</a></sup>");
    expect(units[1]).toContain(">2</a></sup>");
    expect(units[2]).toContain("data-footnotes");
    expect(units[2]).toContain("data-md-footnote-backref");
  });

  it("leaves a finished block's unit the same string while a later block streams in", () => {
    const text =
      "The first paragraph is done.\n\nThe second one is `still` arriving, word by word.";
    const firstUnits = new Set<string>();
    for (let end = text.indexOf("\n\n") + 3; end <= text.length; end++) {
      const units = renderMarkdownUnits(text.slice(0, end), {
        ...compact,
        streaming: true,
      });
      expect(units).toHaveLength(2);
      firstUnits.add(units[0] ?? "");
    }
    expect([...firstUnits]).toEqual(["<p>The first paragraph is done.</p>\n"]);
  });
});

/** Documents built from what could break the property. */
const CORPUS: Record<string, string> = {
  "paragraphs, soft and hard breaks": "one\ntwo  \nthree\\\nfour\n\nfive\n",
  "headings of both kinds, repeated":
    "# Title\n\nSetext\n======\n\n## Title\n\nSetext\n------\n\n### Title\n",
  "lists, tight, loose, nested, numbered, tasks":
    "- a\n- b\n  - b1\n  - b2\n\n1. one\n\n2. two\n\n- [ ] todo\n- [x] done\n",
  "a quote holding blocks":
    "> quoted\n>\n> - item\n>\n> ```\n> code\n> ```\n\nafter\n",
  alerts: "> [!NOTE]\n> Heads up.\n\n> [!WARNING]\n> Careful.\n\nplain\n",
  "a table and what follows it":
    "| a | b |\n| - | :-: |\n| 1 | 2 |\n| 3 | 4 |\n\nafter the table\n",
  "a table with no outer pipes": "a | b\n- | -\n1 | 2\n\nafter\n",
  "fences, closed, unclosed, tilde, indented":
    "```ts\nconst a = 1;\n```\n\n~~~\nplain\n~~~\n\n    indented\n\n```mermaid\ngraph TD; A-->B;\n```\n\n```\nnever closed\n",
  "rules and thematic breaks": "one\n\n---\n\ntwo\n\n***\n\nthree\n",
  "link definitions used before and after":
    "see [one][a] and [two][b]\n\n[a]: https://example.com/a\n\nand [one][a] again\n\n[b]: https://example.com/b 'title'\n",
  "links, autolinks, images":
    "[text](https://example.com) <https://example.com/auto> www.example.com\n\n![alt](./pic.png) ![alt](https://example.com/p.png)\n\n[rel](docs/guide.md) [hash](#title)\n",
  "footnotes, shared, repeated, defined between blocks":
    "one[^a] two[^b] again[^a]\n\n[^a]: First note.\n\nmiddle[^c]\n\n[^b]: Second note\n    with a second line.\n[^c]: Third.\n\nend\n",
  "a footnote nobody refers to": "text\n\n[^x]: unused\n\nmore\n",
  "inline marks and code":
    "**bold** _em_ ~~gone~~ `code` and `a | b`\n\nsecond `span` here\n",
  "entities and escapes":
    "&amp; &lt;b&gt; \\*not em\\* 1 < 2 > 0 & so on\n\n\\# not a heading\n",
  "raw HTML spanning blocks":
    "<details>\n<summary>More</summary>\n\ninside **bold**\n\n- item\n\n</details>\n\nafter\n",
  "raw HTML left open":
    "<div>\n\nopened and never closed\n\n<b>bold that runs on\n\nnext paragraph\n",
  "raw inline HTML and comments":
    "press <kbd>K</kbd> now\n\n<!-- a comment -->\n\nthen <span>this</span>\n",
  "raw HTML that names the footnote marker":
    'a <a data-md-footnote href="#x">spoof</a>\n\nb[^1]\n\n[^1]: real\n',
  "script and style in the text":
    "<script>alert(1)</script>\n\ntext\n\n<style>p{color:red}</style>\n\nmore\n",
  wikilinks: "see [[Note]] and [[Other#Part|shown]] and ![[Embed]]\n\nnext\n",
  "front matter, then a document":
    "---\ntitle: Doc\ntags: [a, b]\n---\n\n# Title\n\nbody\n",
  "front matter that is not a mapping": "---\n- a\n- b\n---\n\nbody\n",
  "front matter never closed": "---\ntitle: Doc\n\nbody\n",
  "windows line ends": "one\r\n\r\n- a\r\n- b\r\n\r\ntwo\r\n",
  "text against a list with no blank line":
    "intro\n- a\n- b\ntail\n\n1. x\ntail two\n",
  "an HTML block with text straight after it":
    "<div>x</div>\ntext right after\n\nlast\n",
  "leading and trailing blank lines": "\n\n  \nfirst\n\n\n\nsecond\n\n  \n",
};

describe("renderMarkdownUnits — the same drawing, unit by unit", () => {
  for (const [name, markdown] of Object.entries(CORPUS)) {
    it(`holds for ${name}`, () => {
      expectUnitsHold(markdown);
    });
  }

  it("holds for the stateful constructs in one document", () => {
    // Slugs, footnotes and link definitions from one part are live while the
    // next is cut.
    expectUnitsHold(
      [
        CORPUS["headings of both kinds, repeated"],
        CORPUS["footnotes, shared, repeated, defined between blocks"],
        CORPUS["link definitions used before and after"],
        CORPUS["headings of both kinds, repeated"],
        CORPUS["alerts"],
      ].join("\n"),
    );
  });

  it("holds when a second document follows a first on the same instance", () => {
    // State an extension keeps per document must start again for each.
    const first = "# Same\n\none[^a]\n\n[^a]: note\n";
    const second = "# Same\n\ntwo[^a]\n\n[^a]: other\n";
    for (const text of [first, second, first]) {
      expect(renderMarkdownUnits(text, compact).join("")).toBe(
        renderMarkdownToRawHtml(text, compact),
      );
    }
  });

  it("cuts a text at each line end, with and without the line end", () => {
    expect(cutAtLineEnds("a\nb\n")).toEqual(["a\nb\n", "a", "a\n", "a\nb"]);
  });
});

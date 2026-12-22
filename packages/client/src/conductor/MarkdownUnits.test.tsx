// @vitest-environment jsdom
/**
 * `<Markdown>` DRAWS A DOCUMENT UNIT BY UNIT: a block whose text did not
 * change keeps its DOM nodes.
 *
 * The component wrote its whole HTML through `innerHTML`, so every piece of a
 * streaming reply replaced every paragraph already on screen, sanitized and
 * decorated the whole reply again, and asked the host about every code span
 * again. It now keeps a unit (a top-level block) by its HTML: a unit that did
 * not change is not sanitized again, is decorated again only when the host's
 * answers changed, and stays the node it was.
 *
 * WHY THIS FILE IS HERE, AND UNDER JSDOM. The package's own suite is pure
 * (`.test.ts`, no Solid plugin), so a test that mounts the component needs a
 * package with both a DOM and the plugin: this one. The package runs FOR
 * REAL, sanitizer included. `ConductorTranscript.redraw.test` does that too,
 * through the whole transcript and under happy-dom, where DOMPurify drops
 * the first element's own tag and keeps what it held (`ConductorProse.test`
 * says more): enough to count effects by, not to ask which node a paragraph
 * is. These cases are about the nodes, so this file runs under jsdom, the
 * environment the package pins its sanitizer in.
 */

import { type InlineCodeAction, Markdown } from "@kolu/solid-markdown";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

const findings = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

/** The component's container, and its element children as they stand. */
const container = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>(".kolu-md");
  if (el === null) throw new Error("the Markdown rendered no container");
  return el;
};
const blocks = (): Element[] => [...container().children];

describe("a streaming reply", () => {
  it("keeps the first paragraph's node, and asks about its code span once, while a second arrives", () => {
    const [text, setText] = createSignal(
      "The first paragraph names `plan.md`.\n\nThe",
    );
    const asked: string[] = [];
    let rendered = 0;
    const action = (span: string): InlineCodeAction | undefined => {
      asked.push(span);
      return span === "plan.md"
        ? { label: "Open plan.md", current: false }
        : undefined;
    };
    dispose = render(
      () => (
        <Markdown
          markdown={text()}
          variant="compact"
          streaming
          inlineCode={{ action, onPress: () => {} }}
          onRendered={() => {
            rendered++;
          }}
        />
      ),
      document.body,
    );
    flush();
    // No wrapper: the container's children are the blocks themselves.
    expect(blocks().map((el) => el.tagName)).toEqual(["P", "P"]);
    const first = blocks()[0];
    const button = first?.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBe("Open plan.md");
    expect(asked).toEqual(["plan.md"]);
    expect(rendered).toBe(1);

    const chunks = [" second", " one", " arrives", " with `code`."];
    for (const chunk of chunks) {
      setText((was) => was + chunk);
      flush();
    }
    expect(blocks().map((el) => el.tagName)).toEqual(["P", "P"]);
    expect(blocks()[1]?.textContent).toBe("The second one arrives with code.");
    // Its span was asked about once; the new span once, when it arrived.
    expect(asked).toEqual(["plan.md", "code"]);
    // Told once per chunk: each chunk wrote the second paragraph.
    expect(rendered).toBe(1 + chunks.length);
    // The first paragraph is the node it was, with the button it had.
    expect(blocks()[0]).toBe(first);
    expect(first?.querySelector("button")).toBe(button);
    expect(findings()).toEqual([]);
  });

  it("says nothing was rendered when a change of the text changes no block", () => {
    const [text, setText] = createSignal("one\n\ntwo");
    let rendered = 0;
    dispose = render(
      () => (
        <Markdown
          markdown={text()}
          variant="compact"
          streaming
          onRendered={() => {
            rendered++;
          }}
        />
      ),
      document.body,
    );
    flush();
    const before = blocks();
    expect(rendered).toBe(1);
    // A blank line more between the two paragraphs.
    setText("one\n\n\ntwo");
    flush();
    expect(rendered).toBe(1);
    expect(blocks()).toEqual(before);
    expect(blocks().every((el, at) => el === before[at])).toBe(true);
    expect(findings()).toEqual([]);
  });
});

describe("the units of a document", () => {
  it("keeps two equal paragraphs as two nodes, and both when a third arrives", () => {
    const [text, setText] = createSignal("same\n\nsame");
    dispose = render(
      () => <Markdown markdown={text()} variant="compact" />,
      document.body,
    );
    flush();
    const [one, two] = blocks();
    expect(blocks()).toHaveLength(2);
    expect(one).not.toBe(two);
    setText("same\n\nsame\n\nmore");
    flush();
    expect(blocks().map((el) => el.textContent)).toEqual([
      "same",
      "same",
      "more",
    ]);
    expect(blocks()[0]).toBe(one);
    expect(blocks()[1]).toBe(two);
    expect(findings()).toEqual([]);
  });

  it("keeps the blocks around one that changed, and the ones after one that left", () => {
    const [text, setText] = createSignal("alpha\n\nbeta\n\ngamma");
    dispose = render(
      () => <Markdown markdown={text()} variant="compact" />,
      document.body,
    );
    flush();
    const [alpha, beta, gamma] = blocks();
    setText("alpha\n\nBETA\n\ngamma");
    flush();
    expect(blocks().map((el) => el.textContent)).toEqual([
      "alpha",
      "BETA",
      "gamma",
    ]);
    expect(blocks()[0]).toBe(alpha);
    expect(blocks()[1]).not.toBe(beta);
    expect(blocks()[2]).toBe(gamma);
    setText("BETA\n\ngamma");
    flush();
    expect(blocks().map((el) => el.textContent)).toEqual(["BETA", "gamma"]);
    expect(blocks()[1]).toBe(gamma);
    expect(findings()).toEqual([]);
  });

  it("decorates again only the block whose code span the host changed its answer for", () => {
    const [open, setOpen] = createSignal(false);
    let rendered = 0;
    const action = (span: string): InlineCodeAction | undefined =>
      span === "plan.md"
        ? { label: "Open plan.md", current: open() }
        : undefined;
    dispose = render(
      () => (
        <Markdown
          markdown={"Plain prose.\n\nIt names `plan.md`."}
          variant="compact"
          inlineCode={{ action, onPress: () => {} }}
          onRendered={() => {
            rendered++;
          }}
        />
      ),
      document.body,
    );
    flush();
    const [prose, naming] = blocks();
    expect(naming?.querySelector("button")?.hasAttribute("aria-current")).toBe(
      false,
    );
    expect(rendered).toBe(1);
    setOpen(true);
    flush();
    expect(
      blocks()[1]?.querySelector("button")?.getAttribute("aria-current"),
    ).toBe("true");
    // The paragraph with no span the host answers for was not touched.
    expect(blocks()[0]).toBe(prose);
    expect(rendered).toBe(2);
    expect(findings()).toEqual([]);
  });

  it("draws raw HTML that spans two blocks as one piece, as it did", () => {
    dispose = render(
      () => (
        <Markdown
          markdown={
            "<details>\n<summary>More</summary>\n\ninside **bold**\n\n</details>\n\nafter\n"
          }
          variant="document"
        />
      ),
      document.body,
    );
    flush();
    const details = container().querySelector("details");
    expect(details?.querySelector("summary")?.textContent).toBe("More");
    // The paragraph the tag was opened around is inside it; the one after
    // its closing tag is not.
    expect(details?.querySelector("strong")?.textContent).toBe("bold");
    expect(details?.textContent).not.toContain("after");
    expect(container().textContent).toContain("after");
    expect(findings()).toEqual([]);
  });
});

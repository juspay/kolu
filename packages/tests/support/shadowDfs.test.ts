/** The shadow-aware DOM walk's own order guarantees, driven against
 *  plain-object fake nodes: siblings in document order, shadow content before
 *  light children, and a truthy return stopping at the first match in that
 *  order. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { SHADOW_DFS_FN_SRC } from "./shadowDfs.ts";

interface FakeNode {
  nodeType: number;
  nodeValue?: string;
  childNodes?: FakeNode[];
  shadowRoot?: { childNodes: FakeNode[] } | null;
}

const shadowDfs = new Function(`${SHADOW_DFS_FN_SRC}\nreturn shadowDfs;`)() as (
  root: FakeNode,
  visit: (node: FakeNode) => unknown,
) => unknown;

const text = (nodeValue: string): FakeNode => ({ nodeType: 3, nodeValue });
const element = (
  childNodes: FakeNode[],
  shadowRoot?: FakeNode[],
): FakeNode => ({
  nodeType: 1,
  childNodes,
  shadowRoot: shadowRoot ? { childNodes: shadowRoot } : null,
});

test("joins sibling text nodes in document order", () => {
  const root = element([text("slug"), text(" "), text("four")]);
  let joined = "";
  shadowDfs(root, (node) => {
    if (node.nodeType === 3) joined += node.nodeValue ?? "";
  });
  assert.equal(joined, "slug four");
});

test("visits the shadow tree before light children, each in order", () => {
  const root = element(
    [text("light one"), text("light two")],
    [text("shadow one"), text("shadow two")],
  );
  const order: string[] = [];
  shadowDfs(root, (node) => {
    if (node.nodeType === 3) order.push(node.nodeValue ?? "");
  });
  assert.deepEqual(order, [
    "shadow one",
    "shadow two",
    "light one",
    "light two",
  ]);
});

test("a truthy return stops the walk at the first match in document order", () => {
  const shadowMatch = text("shadow match");
  const lightMatch = text("light match");
  const root = element([lightMatch], [shadowMatch]);
  const visited: string[] = [];
  const result = shadowDfs(root, (node) => {
    if (node.nodeType === 3) {
      visited.push(node.nodeValue ?? "");
      if ((node.nodeValue ?? "").includes("match")) return node.nodeValue;
    }
  });
  assert.equal(result, "shadow match");
  assert.deepEqual(visited, ["shadow match"]);
});

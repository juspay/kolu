/** Browser-side shadow-aware DFS, shared by every Pierre-DOM assertion in the
 *  e2e steps. Pierre mounts its rendered content inside an open shadow root;
 *  ordinary descendant CSS queries pierce it, but `textContent` and attribute
 *  walks need an explicit traversal that descends through each
 *  `shadowRoot.childNodes`.
 *
 *  The walk visits nodes in document order: a node first, then its shadow tree
 *  (if it is an element with a shadow root), then its light children — each
 *  child list first to last. Siblings therefore join in the order they render.
 *  A truthy return from `visit(node)` short-circuits the walk and bubbles back
 *  as the helper's return value; accumulator walks mutate closure state and
 *  return `undefined`.
 *
 *  The helper is exported as source text so callers can splice it into
 *  `page.waitForFunction` evaluators — `page.evaluate` arg functions crash on
 *  tsx's `__name` injection, which does not exist in the browser realm. */
export const SHADOW_DFS_FN_SRC = `
function shadowDfs(root, visit) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    const r = visit(node);
    if (r) return r;
    if (node.nodeType === 1) {
      const light = node.childNodes ?? [];
      for (let i = light.length - 1; i >= 0; i--) stack.push(light[i]);
      const shadow = node.shadowRoot?.childNodes ?? [];
      for (let i = shadow.length - 1; i >= 0; i--) stack.push(shadow[i]);
    }
  }
}`;

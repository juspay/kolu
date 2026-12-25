/** ONE KEY LIT AT A TIME, told to that key's readers only — the selector shape
 *  (`isSelected(key)`), spelled with Solid 2's mechanism for it, a projection.
 *
 *  A plain memo over "is MY key the chosen one?" would wake every row on every
 *  move of the selection: each row reads the same source. A PROJECTION is a
 *  derived store, so its readers subscribe per KEY — the derive lights the
 *  chosen key and clears the one it lit last, which notifies exactly the two
 *  rows whose answer changed and nobody else.
 *
 *  The key the last run lit is kept IN THE DRAFT, the shape Solid's own store
 *  RFC gives this primitive: one O(1) slot, so the derive never scans, and the
 *  remembered key is committed by the same run that lit it — a run whose
 *  commit is discarded cannot leave a closure variable pointing at a key the
 *  store never lit. Its slot is a module SYMBOL, so it can never collide with
 *  a row's key (those are strings and numbers) and no reader can reach it.
 *  `null`/`undefined` from the source means nothing is chosen.
 *
 *  Returns the same `isSelected(key)` shape the call sites already pass around,
 *  so a consumer cannot tell a selector from a projection. */

import { type Accessor, createProjection } from "solid-js";

/** The draft's own slot for the key this projection lit last. */
const LIT = Symbol("createKeySelector.lit");

export function createKeySelector<K extends string | number>(
  source: Accessor<K | null | undefined>,
): (key: K) => boolean {
  const chosen = createProjection<
    Record<string | number, boolean> & { [LIT]?: K }
  >((draft) => {
    const key = source() ?? undefined;
    const lit = draft[LIT];
    if (lit !== undefined && lit !== key) delete draft[lit];
    if (key !== undefined) draft[key] = true;
    draft[LIT] = key;
  }, {});
  return (key: K): boolean => chosen[key] === true;
}

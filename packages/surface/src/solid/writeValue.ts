/**
 * The ONE place `@kolu/surface`'s Solid layer merges a server value into a
 * store — and therefore the one place Solid's `reconcile` is imported at all.
 *
 * Objects and arrays go through `reconcile` for fine-grained per-field
 * reactivity; primitives — and the first frame, which has nothing to merge into
 * — are written by assignment.
 *
 * ── What a merge can carry across frames ──
 *
 * The store keeps "one signal per key a reader touches" (`@solidjs/signals`
 * 2.0.5 release note, the engine 2.0.6 ships): a merge writes each changed
 * leaf into its own node and writes through neither frame — not the one it was
 * handed, not the one standing there. `snapshot(store)` is a "Plain copy of
 * the reader's frame; untouched subtrees keep source identity" (`storeSnapshot`,
 * 2.0.6 `dist/dev.js`), so once a merge has changed a subtree the snapshot is a
 * copy, and its identity is not something to assert on.
 *
 * So the thing a merge can carry across records is not the raw object — it is
 * the store PROXY, which is the row identity every consumer actually holds: a
 * `<For>` item, a per-row memo, a component that captured a row. Per array slot,
 * a merge either hands the proxy standing there the incoming element (it keeps
 * its identity and its readers are notified field by field) or drops it for a
 * fresh one (every reader of that row re-reads). `key` is what decides which,
 * and it decides it PER ELEMENT (2.0.6 `reconcileTarget` and `merge$1`):
 *
 *   - `reconcile(v, "id")` / `reconcile(v, fn)` — slots are paired in place
 *     while the incoming key matches the standing row's; from the first slot
 *     where it does not, an incoming element is matched BY KEY against the
 *     rows standing from that slot on (`reconcileTarget`: "The old rows' keys
 *     from the first mismatch on"), so a surviving row keeps its proxy wherever
 *     it moved to and an element matching nothing gets a fresh row;
 *   - a keyed merge never hands a row to an element whose key differs from the
 *     row's, a missing key included (`merge$1`: `if (pk !== undefined && pk !==
 *     keyFn(nv)) return nv;`). An element whose key reads `undefined` therefore
 *     gets a fresh row wherever the row at its place has a key, and shares a row
 *     by POSITION only with a standing row that lacks the key too;
 *   - `reconcile(v, null)` makes every element keyless: the whole array merges
 *     by position (`reconcile`: "`null` positional"). Solid 2 has no spelling of
 *     "replace every element" among its three key forms; the one below is how
 *     this module asks for it.
 *   - a nested OBJECT (not an array element) goes through the same `merge$1`:
 *     merged in place unless the standing object carries the key and the
 *     incoming one reads different — absent included — in which case it is
 *     replaced whole. Two `undefined`s are not a mismatch, so a key no object
 *     outside the arrays carries leaves every object merging per field.
 *   - at the ROOT, a key that reads different on the two frames is not a
 *     replacement but a THROW — "Cannot reconcile states with different
 *     identity" (`reconcileTarget`, reached from `reconcile`). "Different" is
 *     `!==`, so two `NaN` keys differ too. This module answers that case
 *     itself (see {@link frameMerge}) with the same comparison, by replacing,
 *     which is what a frame-by-frame merge means: the member now holds a
 *     different entity.
 *   - a value `reconcile` cannot reach at all — a `Date`, `Map`, `Set`, typed
 *     array or class instance — is served RAW by the store (2.0.6: `if
 *     (!isWrappable(v) || isRawValue(v)) return v;`), so there is no proxy to
 *     merge into and `reconcile` throws "reconcile target is not a store
 *     proxy". {@link frameMerge} answers that case too, on EITHER side, by
 *     replacing.
 *
 * A row nothing has wrapped is not kept (`merge$1`: "A row nothing ever wrapped
 * has no identity or readers to keep."), and under a key a row nothing below
 * was read in through a node is swapped whole unless the list pass paired it by
 * key ("A keyed diff of a plain store does not walk a value nothing below ever
 * read through a node"). Identity is preserved where it is observable, which is
 * why every identity test beside this file OBSERVES the rows it then compares.
 *
 * **Never keyed unless the member SAID so.** `reconcile(next)` defaults to
 * `key: "id"`: it assumes every array element carries a top-level `id` and that
 * that field is the element's IDENTITY. A framework merging ARBITRARY app
 * payloads has no basis for either half of that assumption, and inheriting it
 * from a library default is how the assumption gets made without anyone deciding
 * to make it. Worse under the default than under any explicit key: a payload
 * that did not happen to name a field `id` reads EVERY element's key as
 * `undefined` on both frames, so every element shares a row by position (above)
 * — the guess silently degrades to the one behaviour this module exists to
 * avoid.
 *
 * The downstream report this file's default comes from is exactly that shape: a
 * live view that dropped and duplicated records on the edits that MOVE them
 * (mid-insert, mid-delete, reorder), while end-appends and in-place rewrites —
 * the two edits that move nothing — stayed green.
 *
 * ── The UNDECLARED spelling: replaced, never recycled ──
 *
 * An undeclared member passes a key FUNCTION that answers for the INCOMING
 * frame's array elements and `undefined` for everything else
 * ({@link freshElementKey}). Every clause of the law falls out of that one
 * asymmetry, because the previous frame's objects are never the incoming
 * frame's:
 *
 *   - an element of the previous frame reads `undefined` and an incoming
 *     element reads a key, so the aligned prefix breaks at the first slot and
 *     the by-key match finds nothing: every element is REPLACED, and no proxy
 *     ever comes to hold a record it did not already hold;
 *   - a nested object reads `undefined` on both sides, so it keeps merging per
 *     field — an unchanged leaf beside a changed one still notifies nobody;
 *   - the root reads `undefined`, so the root identity throw cannot fire.
 *
 * The frame is walked once to tag its array elements. The walk STOPS at an
 * element (it is replaced, so no merge ever descends into one), so it costs the
 * object spine plus one tag per element — an order below the decode that just
 * produced the frame, and nothing per unchanged leaf.
 *
 * **Stated precisely, because the alternative invites overclaiming:** both
 * spellings produce the same VALUES; what they differ in is proxy identity, and
 * therefore which consumers notify and what a reference-keyed reader sees. The
 * suite beside this file pins the identity law, not a value diff, because the
 * value diff is not where the defect lives.
 *
 * ── What replacing every element COSTS, and the declaration that pays for it ──
 *
 * Replacing is safe and it is also total: nothing off the wire is `===` what
 * came before, so a frame REPEATING what the store already holds still replaces
 * every element and still notifies every reader of every array. A live view
 * redrawn on each keystroke pays a full teardown of every keyed `<For>` under it
 * per frame, and every per-row binding re-runs for every row for a
 * one-character change in one row. Measured in this file's suite: an identical
 * frame notifies `rows[$TRACK]` once and `rows[0].node.title` once. Zero is what
 * those numbers should be — and zero is what they are once a key is declared.
 *
 * The framework cannot fix that by guessing better — the guess is the defect. It
 * fixes it by being TOLD: a cell or stream spec declares an `arrayKey` (see
 * `../define.ts`) — the field that identifies an element of an array inside that
 * member's value — and the declaration travels on the member's DESCRIPTOR, so
 * the definition site, not the use site, is where the answer lives. A declared
 * merge passes that field as the key:
 *
 *   - an array whose elements carry the field is diffed BY IT — a repeated frame
 *     recycles every element and notifies nothing; a reorder MOVES the proxies a
 *     keyed `<For>` is following instead of rebuilding its DOM;
 *   - an array whose elements do NOT carry it is merged BY POSITION, which is
 *     likewise silent on a repeated frame. This is the declared reach of the
 *     key, not a fallback around it: the member named one identity, and for
 *     arrays that identity does not describe, position is what is left. A
 *     consumer that needs those elements' identity declares THEIR field instead
 *     (the declaration is one field per member, because `reconcile` takes one)
 *     or reads them by value.
 *
 * **The named field must be REQUIRED and NON-NULLABLE on the element**, and that
 * is a property of the schema because it cannot be one of the merge. Solid 2
 * decides keyed-versus-positional PER ELEMENT, so an optional field does not
 * cost an array its keyed diff — it costs the rows that are missing it their
 * identity, one at a time and invisibly: an element whose key reads
 * `undefined` gets a fresh row on every frame wherever the row at its place has
 * a key, and shares a row by position with another element that lacks the key
 * — some other record's, once the two have moved. Pinned beside this file:
 * against `[{key:"a"},{key:"b"}]`, the frame `[{n:2},{key:"a"}]` gives the
 * keyless element a fresh row, and `a` one too. So the field is made
 * unrepresentable-when-absent in the schema, which is the only place it CAN be
 * made unrepresentable: the merge sees values, not schemas.
 *
 * The declared field is IDENTITY WHEREVER IT APPEARS, not only inside arrays: a
 * nested object that happens to carry it is merged in place while it reads the
 * same, and REPLACED WHOLE the moment it reads different. At the member's root
 * that same mismatch is Solid's "different identity" throw rather than a
 * replacement, so this module makes it a replacement — the only reading a
 * frame-by-frame merge admits.
 *
 * An undeclared member is replaced-never-recycled, and the suite beside this
 * file pins it. The objects that law protects are the store's PROXIES: a merge
 * writes through no frame and a snapshot is a copy, so a row's identity is the
 * proxy standing at its slot, not any frame object behind it.
 */

import { isWrappable, reconcile, type StoreSetter } from "solid-js";

/** The key an INCOMING frame's array element answers under an undeclared
 *  member. Any defined value does: the previous frame's elements are not in the
 *  tag map, so their key reads `undefined` and no incoming element can ever
 *  match one. Distinctness would buy nothing — matches are looked up in the
 *  PREVIOUS frame's keys, which are all `undefined` and therefore not indexed at
 *  all (2.0.6 `reconcileTarget`: `if (k !== undefined && !byKey.has(k))
 *  byKey.set(k, p);`). */
const ELEMENT_OF_THIS_FRAME = true;

/** Tag every array element reachable in `next` — at any depth — and answer with
 *  the element key `reconcile` reads.
 *
 *  The walk does NOT descend into an element: an element is replaced by this
 *  very key, so no merge ever descends into one either, and arrays nested inside
 *  one are never paired with anything. What it costs is the object spine plus
 *  one tag per element.
 *
 *  The map doubles as the walk's cycle guard (`false` = visited spine), because
 *  a frame is not guaranteed acyclic: the in-process link passes values through
 *  without serialization, the same reason `framesEqual` carries one. */
function freshElementKey(next: object): (item: unknown) => unknown {
  const tags = new WeakMap<object, boolean>();
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const element of value) {
        if (element !== null && typeof element === "object") {
          tags.set(element as object, ELEMENT_OF_THIS_FRAME);
        }
      }
      return;
    }
    if (tags.has(value)) return;
    tags.set(value, false);
    for (const key in value as Record<string, unknown>) {
      walk((value as Record<string, unknown>)[key]);
    }
  };
  walk(next);
  return (item: unknown) =>
    typeof item === "object" && item !== null && tags.get(item) === true
      ? ELEMENT_OF_THIS_FRAME
      : undefined;
}

/** Solid's own rule for "can a merge reach into this value?", imported rather
 *  than restated so this module cannot drift from the check it is pre-empting:
 *  a plain object, a null-prototype object or an array is WRAPPABLE; a `Date`,
 *  `Map`, `Set`, typed array, `RegExp` or class instance is not
 *  (`@solidjs/signals` 2.0.6 `dist/dev.js` `isWrappable`). The store serves an
 *  unwrappable child RAW (`if (!isWrappable(v) || isRawValue(v)) return v;`), so
 *  there is no store proxy at that slot, and `reconcile` throws "reconcile
 *  target is not a store proxy" at one.
 *
 *  The `typeof` half is the narrowing `isWrappable`'s own signature cannot give
 *  from `unknown` — it is the same question asked twice, never a second rule. */
function mergeable(value: unknown): value is object {
  return typeof value === "object" && value !== null && isWrappable(value);
}

/** The merge to run for this frame, or `null` when `next` must REPLACE what
 *  stands there rather than merge into it.
 *
 *  Three cases replace. Either side is something a merge cannot reach
 *  ({@link mergeable}): nothing mergeable stands there yet (the first frame, or
 *  a primitive where an object now arrives), or one of the two frames is a
 *  `Date`/`Map`/`Set`/class instance, which the store serves raw — merging
 *  into one throws "reconcile target is not a store proxy" on the SECOND frame,
 *  and merging one IN would leave a non-proxy as a container's backing. A
 *  member whose value is such a thing is REPLACED whole, frame for frame, which
 *  is the only merge its shape admits. And, under a declared key, a root whose
 *  key reads DIFFERENT from the incoming one: that is a different entity, which
 *  Solid's `reconcileTarget` answers with a throw rather than a replacement,
 *  while a replacement is what the member means. A root key that reads
 *  `undefined` on the standing value is no mismatch — the member's key simply
 *  does not describe the root — and merges. */
function frameMerge<T extends object>(
  prev: unknown,
  next: T,
  arrayKey: string | undefined,
): ((state: object) => unknown) | null {
  if (!mergeable(prev) || !mergeable(next)) return null;
  if (arrayKey === undefined) {
    return reconcile<T, object>(next, freshElementKey(next));
  }
  const was = (prev as Record<string, unknown>)[arrayKey];
  const now = (next as Record<string, unknown>)[arrayKey];
  // Solid's own root check, restated so it is answered before Solid throws
  // (2.0.6 `reconcileTarget`: `if (k !== undefined && k !== keyFn(next))`).
  // `!==` counts two `NaN` keys as different, so a root keyed `NaN` is
  // replaced each frame — as 2.0.6's `merge$1` replaces a row keyed `NaN`.
  if (was !== undefined && was !== now) return null;
  return reconcile<T, object>(next, arrayKey);
}

/** Merge `next` into a store ROOT under the member's DECLARED array identity —
 *  the merge `useCell`'s local store performs on a whole value (see the module
 *  docstring for what `arrayKey` buys and what an undeclared member gets
 *  instead). Exported so the other store-writing seams in `@kolu/surface/solid`
 *  reach the merge through this module rather than importing `reconcile` and
 *  re-deciding the question.
 *
 *  `arrayKey` undefined ⇒ array elements are replaced, never recycled. */
export function reconcileFrame<T extends object>(
  next: T,
  arrayKey?: string,
): (state: T) => T | undefined {
  return (state) => {
    const merge = frameMerge(state, next, arrayKey);
    // A setter callback that RETURNS a value replaces: every root key the frame
    // carries is written by reference and every key it drops is deleted, which
    // is the replacement a root identity change means.
    if (merge === null) return next;
    merge(state);
  };
}

/** Write `next` into the wrapped `{ v: T }` store at the `"v"` key, under the
 *  member's declared array identity (see {@link reconcileFrame}). The wrapper is
 *  what lets a member's value be of ANY shape — a primitive, or an object a
 *  merge can reach — while the store itself stays an object. */
export function writeWrappedValue<T>(
  setStore: StoreSetter<{ v: T | undefined }>,
  next: T,
  arrayKey?: string,
): void {
  if (next === null || typeof next !== "object") {
    setStore((draft) => {
      draft.v = next;
    });
    return;
  }
  const frame: object = next;
  setStore((draft) => {
    const prev: unknown = draft.v;
    // No second mergeability check on `prev`: {@link frameMerge} already
    // answers that question — it returns `null` for anything a merge cannot
    // reach — and re-asking it here would be the decision restated.
    const merge = frameMerge(prev, frame, arrayKey);
    if (merge === null) {
      draft.v = next;
      return;
    }
    merge(prev as object);
  });
}

/** Merge `next` into the value a DRAFT DICTIONARY holds at `key` — the merge the
 *  batched `deltas` store performs on one entry a frame named
 *  (`./useCollection.ts`'s `applySnapshot`/`applyDelta`), under the collection's
 *  declared array identity (see {@link reconcileFrame} for what that buys).
 *
 *  `prev` is the last frame written at `key`, handed in rather than read back out
 *  of the draft: the deltas store keeps a plain mirror of those frames beside its
 *  dictionary, and the store holds their values, so the question "can a merge
 *  reach into what stands there?" is answered from the mirror without walking
 *  the draft at all. The draft is read only on the path that then merges into
 *  it, which is the one place a mutation proxy for that entry has to exist.
 *
 *  A key the dictionary does not hold yet (`prev` undefined), a primitive on
 *  either side, or a value a merge cannot reach is ASSIGNED — the same three
 *  replacements {@link writeWrappedValue} makes, for the same reasons.
 *
 *  The frame standing at that entry is NOT written through: the store keeps a
 *  changed leaf in that key's own node ("one signal per key a reader touches",
 *  the `@solidjs/signals` 2.0.5 release note, the engine 2.0.6 ships), so a
 *  `fold` consumer holding a previous frame's object keeps it as it was,
 *  exactly as it did when every entry was replaced whole. What the merge
 *  changes is which READERS wake: the entry's leaf readers where the two frames
 *  disagree, instead of every reader under that key for the one leaf that
 *  moved. */
export function writeEntryValue<T>(
  draft: Record<string, T>,
  key: string,
  prev: unknown,
  next: T,
  arrayKey?: string,
): void {
  if (next === null || typeof next !== "object") {
    draft[key] = next;
    return;
  }
  const merge = frameMerge(prev, next as T & object, arrayKey);
  if (merge === null) {
    draft[key] = next;
    return;
  }
  merge(draft[key] as object);
}

/** A dnd-kit registration PINS its id: a draggable or droppable keeps the id
 *  it was created with for the owner's lifetime, so a hook that takes an id
 *  accessor samples it once and registers with that. Every later read is
 *  checked against the sample — an id that moved under one instance would be
 *  registered under the old id while the hook's own derivations (a preview
 *  slot, a hover verdict) followed the new one, and nothing would say so.
 *
 *  Every caller renders one registration per keyed list item, so an instance
 *  IS its id and the refusal is a tripwire, not a case to handle. */

import { type Accessor, untrack } from "solid-js";

export type PinnedId<T extends string> = {
  /** The sampled id — what dnd-kit is registered under. */
  registered: T;
  /** The same id, refused if the caller's accessor has moved off it. */
  read: () => T;
};

export function pinnedId<T extends string>(
  id: Accessor<T>,
  who: string,
): PinnedId<T> {
  const registered = untrack(id);
  return {
    registered,
    read: (): T => {
      const now = id();
      if (now !== registered) {
        throw new Error(
          `${who} was given a changing id (${registered} -> ${now}) — the ` +
            "dnd-kit draggable and droppable keep the id they were " +
            "registered with for this owner's lifetime, so the drag would " +
            "act for one item while the preview and verdict spoke for " +
            "another. Render one per id, under a keyed loop.",
        );
      }
      return now;
    },
  };
}

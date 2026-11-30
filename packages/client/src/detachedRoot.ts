/** A reactive root OWNED BY THE APP, not by whoever created it.
 *
 *  A root created while an owner is in scope is OWNED by it and dies with
 *  it, so a value built lazily inside a component, a memo or an effect would
 *  hand every later reader memos that stopped recomputing the moment that
 *  first caller re-ran or unmounted. The root built here belongs to the app
 *  instead: disposing the first caller's owner (fast-refresh, test teardown)
 *  does NOT freeze the value for anyone else.
 *
 *  THE APP'S OWN ROOT IS OPENED HERE, EAGERLY, at module load — where there
 *  is no owner to inherit, so the root is detached by construction and
 *  `runWithOwner(null, …)` has nothing to undo. Every later build is parented
 *  to it explicitly. That is not bookkeeping: `runWithOwner(null, () =>
 *  createRoot(…))` is REFUSED inside an effect's callback
 *  (`PRIMITIVE_IN_EFFECT_CALLBACK` — "a computation created here belongs to
 *  nobody … parent it explicitly with runWithOwner"), and a lazily built app
 *  singleton is routinely first read from one. Parented, the same build is
 *  allowed there and still outlives the reader that triggered it.
 *
 *  The app root is never disposed, so what is built under it lives as long as
 *  the page — the contract `createSharedRoot` states for its callers.
 *
 *  `fn` is handed the root's disposer, as `createRoot`'s is — keep it when
 *  the thing has an end (a per-host record that is forgotten), discard it
 *  when the thing lives as long as the page. */

import { createRoot, getOwner, type Owner, runWithOwner } from "solid-js";

const appRoot: Owner = createRoot(() => {
  const owner = getOwner();
  if (!owner)
    throw new Error(
      "detachedRoot: createRoot produced no owner — the app root is what " +
        "every detached build is parented to.",
    );
  return owner;
});

export const detachedRoot = <T>(fn: (dispose: () => void) => T): T =>
  runWithOwner(appRoot, () => createRoot(fn)) as T;

/** A SUBSCRIPTION THAT LIVES AS LONG AS THE PAGE — `app.cells.x.use()` and
 *  its kind, opened under the app's own root.
 *
 *  A bare module-const `.use()` takes the keyed-subscription cache's
 *  OWNERLESS path: with no ambient owner to hold its listener count above
 *  zero it acquires and releases the shared slot in the same tick, so the
 *  subscription is torn down a microtask after load — before the cell's
 *  first real (network) value can land, leaving every reader on the
 *  honest-unknown default forever. Opened here, there is an owner, and it is
 *  the app's.
 *
 *  EAGER, and it must stay eager: this is called at module load, so the
 *  first frame is asked for as the module is evaluated. `createSharedRoot` is
 *  lazy by design — swapping it in here would move that first ask to the
 *  first reader, which is a different program. */
export const appCell = <T>(open: () => T): T => detachedRoot(() => open());

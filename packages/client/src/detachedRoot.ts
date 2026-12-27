/** Reactive roots OWNED BY THE PAGE, not by whoever happened to ask first.
 *
 *  A root created while an owner is in scope is OWNED by it and dies with
 *  it, so a value built lazily inside a component, a memo or an effect would
 *  hand every later reader memos that stopped recomputing the moment that
 *  first caller re-ran or unmounted. The roots built here belong to the page
 *  instead: disposing the first caller's owner (fast-refresh, test teardown)
 *  does NOT freeze the value for anyone else.
 *
 *  THE RULE: a lazy build is never placed on an owner the running code sits
 *  under. Each thing that builds lazily makes its OWN home owner once, up
 *  front — at module load, through {@link moduleHome} — and builds under
 *  that. Solid enforces it: a running computation that uses `runWithOwner` to
 *  create a node on one of its own ancestors raises
 *  `RUN_WITH_ANCESTOR_OWNER` ("make the owner up front … and create lazily
 *  under it"). One shared app root parenting every build broke exactly that
 *  the moment one build asked for another: the new root landed on an ancestor
 *  of the code asking. A home per module is no other build's ancestor.
 *
 *  A HOME IS PARENTED, NOT BARE, for the second rule this file keeps:
 *  `runWithOwner(null, () => createRoot(…))` is REFUSED inside an effect's
 *  callback (`PRIMITIVE_IN_EFFECT_CALLBACK` — "a computation created here
 *  belongs to nobody … parent it explicitly with runWithOwner"), and a lazily
 *  built page singleton is routinely first read from one. The home itself is
 *  detached at module load, where there is no effect callback; every build
 *  after that is parented to it explicitly, which is allowed there and still
 *  outlives the reader that triggered it.
 *
 *  A home is never disposed, so what is built under it lives as long as the
 *  page — the contract `createSharedRoot` states for its callers. */

import { createRoot, getOwner, type Owner, runWithOwner } from "solid-js";

/** Make a module's home owner — call it at MODULE LOAD, once per thing that
 *  builds lazily — and get back the way to build a root under it. Called
 *  from inside an effect's callback it throws (`PRIMITIVE_IN_EFFECT_CALLBACK`),
 *  which is how a home made lazily fails loudly instead of quietly landing on
 *  whatever owner was ambient.
 *
 *  The builder hands `fn` the new root's disposer, as `createRoot`'s does —
 *  keep it when the thing has an end (a per-host record that is forgotten),
 *  discard it when the thing lives as long as the page. */
export function moduleHome(): <T>(fn: (dispose: () => void) => T) => T {
  const home: Owner | null = runWithOwner(null, () =>
    createRoot(() => getOwner()),
  );
  if (!home)
    throw new Error(
      "moduleHome: createRoot produced no owner — the home is what every " +
        "lazy build of this module is parented to.",
    );
  return (fn) => runWithOwner(home, () => createRoot(fn));
}

/** A SUBSCRIPTION THAT LIVES AS LONG AS THE PAGE — `app.cells.x.use()` and
 *  its kind, opened under a root of its own.
 *
 *  A bare module-const `.use()` takes the keyed-subscription cache's
 *  OWNERLESS path: with no ambient owner to hold its listener count above
 *  zero it acquires and releases the shared slot in the same tick, so the
 *  subscription is torn down a microtask after load — before the cell's
 *  first real (network) value can land, leaving every reader on the
 *  honest-unknown default forever. Opened here, there is an owner, and it is
 *  the page's.
 *
 *  EAGER, and it must stay eager: this is called at module load, so the
 *  first frame is asked for as the module is evaluated. `createSharedRoot` is
 *  lazy by design — swapping it in here would move that first ask to the
 *  first reader, which is a different program. Being eager, it needs no home:
 *  the root it opens at load IS its own. */
export const appCell = <T>(open: () => T): T =>
  runWithOwner(null, () => createRoot(() => open()));

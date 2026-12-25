/**
 * `createKeyedSubscriptionCache` — per-client ref-counted subscription dedup.
 *
 * A surface client builds ONE of these (in `buildSurfaceClient`). Every static-input
 * `.use()` on the client (a cell, a whole-collection subscription) routes its
 * construction through `use(cacheKey, make, enroll)`, so N views of the same
 * `(proc, static-input)` share ONE upstream subscription instead of opening N. This
 * replaces the "sharing by convention" idiom (module-const `createSharedRoot`
 * singletons) with sharing built into the base client — every consumer inherits it,
 * and the shared subscription tears down when the LAST consumer leaves (unlike a
 * `createSharedRoot`, which never tears down).
 *
 * Each slot is `@solid-primitives/rootless`'s `createSingletonRoot` — the audited
 * ecosystem primitive whose semantics are exactly "created once, ref-counted per
 * reactive listener, disposed (in a microtask) when the last leaves." The microtask
 * defer is load-bearing: a switch-away-and-back within a tick reuses the still-warm
 * root instead of tearing down and rebuilding.
 *
 * LIFETIME CONTRACT (the invariant the map's membership leans on):
 *   1. The shared root is owned by the CLIENT — by the slot owner the cache makes
 *      once, up front, as a child of the `clientOwner` passed explicitly, so it
 *      dies with the client — NEVER by whichever consumer happened to subscribe
 *      first: a first-consumer owner is the leak class this cache exists to kill.
 *      Not by `clientOwner` itself either: a consumer sits under the client's
 *      owner, and a slot it opens there would be a node created on an ancestor of
 *      the running code, which Solid refuses (`RUN_WITH_ANCESTOR_OWNER`: "make the
 *      owner up front … and run the lazy work under it").
 *   2. A slot is evicted from the map on the LAST-listener disposal (the root's
 *      `onCleanup`) AND on a TYPED completion (`make`'s `onTypedEnd`, fired only on
 *      a normal stream end — never on abort). So a re-added member never reuses an
 *      ended slot, and "a live cached sub for an absent member" is unrepresentable
 *      (paired with the map layer's absent-at-subscribe short-circuit, which never
 *      reaches this cache).
 *   3. `enroll` runs ONCE inside the shared slot (health() counts a shared slot once,
 *      not once per consumer) and un-enrolls on slot disposal (it rides the slot
 *      owner's cleanup). Per-consumer `onError` is NOT wired here — the caller wires
 *      it on the returned shared value under its own owner (`wireSubscriptionError`).
 */

import { createSingletonRoot } from "@solid-primitives/rootless";
import {
  createRoot,
  getOwner,
  type Owner,
  onCleanup,
  runWithOwner,
} from "solid-js";

export interface KeyedSubscriptionCache {
  /**
   * Get-or-create the ONE shared value for `cacheKey`, ref-counted per reactive
   * listener. `make` builds it, receiving `onTypedEnd` to wire into the underlying
   * subscription's `onComplete` (evict-on-typed-end). `enroll`, when given, runs
   * ONCE inside the shared slot with the shared value. Returns the shared value; the
   * CALLER wires per-consumer `onError` on it under its own owner.
   */
  use<R>(
    cacheKey: string,
    make: (onTypedEnd: () => void) => R,
    enroll?: (shared: R) => void,
  ): R;
}

// A module-private registry giving each distinct FUNCTION a stable short id, so a
// function-valued option (applyPatch / source / mutate) contributes a
// STABLE token to the cache key by IDENTITY — the same function → the same token, a
// different function → a different one (never source text, which two closures share).
const fnIds = new WeakMap<object, number>();
let fnCounter = 0;
function fnId(fn: object): number {
  let id = fnIds.get(fn);
  if (id === undefined) {
    id = ++fnCounter;
    fnIds.set(fn, id);
  }
  return id;
}

/** Whether a data value serializes through `JSON.stringify` INJECTIVELY — i.e. two
 *  distinct values can't collide to one string. `JSON.stringify` is lossy for `Set`/`Map`
 *  (both → `"{}"` regardless of contents), for nested `undefined`/`function`/`symbol`
 *  values (silently dropped), for a SPARSE-array hole (`[1,,3]` → `"[1,null,3]"`, colliding
 *  with an explicit `null`), for non-plain objects (`Date`/`RegExp`/class instances), and
 *  — the trap the number `typeof` hides — for the IEEE-754 special values: `NaN`/`Infinity`
 *  /`-Infinity` all serialize to `"null"`, and `-0` serializes to `"0"` (colliding with `0`).
 *  A plain tree of string/FINITE-non-`-0`-number/boolean/null + plain objects/arrays
 *  round-trips injectively (up to key order, which `stableOptsKey` normalizes). */
function isJsonInjective(v: unknown): boolean {
  if (v === null) return true;
  const t = typeof v;
  if (t === "string" || t === "boolean") return true;
  // A number is injective EXCEPT the values `JSON.stringify` can't tell apart: NaN/±Infinity
  // (all → "null") and -0 (→ "0", colliding with 0). Reject those so two divergent numeric
  // opts (a NaN "disabled" sentinel vs an Infinity "never" sentinel) can't fold to one slot.
  if (t === "number") return Number.isFinite(v) && !Object.is(v, -0);
  if (t !== "object") return false; // undefined / function / symbol / bigint — lossy
  if (Array.isArray(v)) {
    // Iterate INDICES, not `.every` (which spec-SKIPS holes): a hole reads as `undefined`
    // and `JSON.stringify` serializes it to `null`, so `[1,,3]` would collide with the
    // distinct `[1,null,3]`. The explicit `[1,undefined,3]` is already rejected (its element
    // is non-injective) — a hole is the same dropped-undefined, so reject it too.
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) return false; // a hole → null, colliding with an explicit null
      if (!isJsonInjective(v[i])) return false;
    }
    return true;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false; // Set/Map/Date/RegExp/class
  // A plain object: every own-enumerable value must itself be injective (an `undefined`
  // value would be dropped, colliding `{a:1,b:undefined}` with `{a:1}`).
  return Object.values(v as Record<string, unknown>).every(isJsonInjective);
}

/** `JSON.stringify` with object keys SORTED at EVERY depth, so two options that differ only in
 *  NESTED key order produce the same string — the "any key order → same key" invariant the
 *  top-level `Object.keys().sort()` alone does NOT reach (it left `{initial:{a,b}}` and
 *  `{initial:{b,a}}` as two distinct slots). `v` is already `isJsonInjective` here (a plain tree
 *  of string/finite-number/boolean/null + plain objects/arrays), so a recursive key-sort is
 *  total — no canonicalizing library needed. */
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/**
 * A STABLE, order-independent key fragment for a set of SHARED subscription options, so
 * two `.use()` sites that pass DIVERGENT options (a different `authority` / `initial` /
 * `coalesceMs` / `applyPatch`) get DISTINCT cache slots — divergent configs ARE two
 * subscriptions, not one silently-shared-by-convention. Data values serialize as JSON
 * (keys sorted for determinism); function values contribute a WeakMap-assigned stable id
 * (identity). Per-consumer options (`onError`/`onComplete`) are NOT passed here — they are
 * wired per-consumer on the shared value, never fold into the slot's identity.
 *
 * A non-injective-JSON data value (a `Set`/`Map`/`undefined`-bearing `initial`, or a
 * `NaN`/`±Infinity`/`-0` number) THROWS:
 * `JSON.stringify` can't distinguish it, so two divergent `.use()` would silently share one
 * subscription (the sharing-by-convention defect). Rejecting it makes that unrepresentable
 * NOW — a `Set`-valued shared option needs per-consumer wiring, which is demand-gated (not
 * yet built, since no live consumer passes one). Same discipline as the whole-collection
 * second-`onError` throw.
 */
export function stableOptsKey(opts: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of Object.keys(opts).sort()) {
    const v = opts[k];
    if (v === undefined) continue;
    if (typeof v === "function") {
      parts.push(`${k}=fn#${fnId(v as object)}`);
      continue;
    }
    if (!isJsonInjective(v)) {
      throw new Error(
        `surface dedup: the .use() option "${k}" is a non-injective-JSON value (a Set/Map/undefined-bearing object, a sparse-array hole, or a NaN/±Infinity/-0 number) — the shared-slot dedup key can't distinguish it, so two divergent .use() sites would silently share one subscription. Use a plain-JSON option value (finite, non-(-0) numbers, dense arrays), or per-consumer wiring (not yet built) is needed for a non-plain-JSON shared option.`,
      );
    }
    parts.push(`${k}=${canonicalJson(v)}`);
  }
  return parts.join("&");
}

export function createKeyedSubscriptionCache(
  clientOwner: Owner | null,
): KeyedSubscriptionCache {
  const slots = new Map<string, () => unknown>();
  // THE SLOTS' OWN OWNER, made here, once, while the cache is being built under
  // `clientOwner` — not lazily by a consumer. A child of `clientOwner`, so every
  // slot still dies with the client; but it is no consumer's ancestor, so opening
  // a slot under it never places a node on an ancestor of the code that asked
  // (Solid's `RUN_WITH_ANCESTOR_OWNER`). A client built with no owner keeps none.
  const slotOwner: Owner | null =
    clientOwner === null
      ? null
      : runWithOwner(clientOwner, () => createRoot(() => getOwner()));

  function use<R>(
    cacheKey: string,
    make: (onTypedEnd: () => void) => R,
    enroll?: (shared: R) => void,
  ): R {
    const existing = slots.get(cacheKey);
    if (existing) return read(existing) as R;

    // Evict this slot from the map. Guarded on identity so a slot rebuilt after a
    // prior eviction (last-listener or typed end) can never be clobbered by a stale
    // eviction from the previous generation. Referenced by both the last-listener
    // `onCleanup` and the typed-end callback below; `slot` is assigned before either
    // can fire (the factory runs on the first `slot()` call, after this `const`).
    const evict = (): void => {
      if (slots.get(cacheKey) === slot) slots.delete(cacheKey);
    };

    const slot = createSingletonRoot<R>(() => {
      // (1) Evict on LAST-listener disposal: createSingletonRoot disposes this root
      //     (in a microtask) once the last reactive listener leaves; `onCleanup`
      //     then drops the map entry so a later subscribe rebuilds a fresh slot.
      onCleanup(evict);
      // (2) Build the shared value; `onTypedEnd = evict` fires on a NORMAL stream end
      //     (typed completion) — never on abort — so a re-added member never reuses
      //     an ended slot.
      const shared = make(evict);
      // (3) Enroll ONCE inside the shared slot (un-enrolls on slot disposal), so N
      //     consumers of this slot count once in health(), not N times.
      enroll?.(shared);
      return shared;
    }, slotOwner);

    slots.set(cacheKey, slot as () => unknown);
    return read(slot) as R;
  }

  /** Call a `createSingletonRoot` accessor, registering ITS listener under an
   *  owner that can actually run its `onCleanup` — never bare. `createSingletonRoot`
   *  does `listeners++` then `onCleanup(() => listeners--)` under whatever owner is
   *  ambient when its accessor runs; called with a real reactive owner (a component's
   *  `.use()`), that `onCleanup` fires on that owner's disposal, exactly the intended
   *  ref-count. Called OWNERLESS (no `getOwner()` — e.g. kolu's `refuseIfWarming` →
   *  `entry(host).state()`, invoked from a DOM event handler with no reactive scope),
   *  Solid's `onCleanup` outside an owner warns and no-ops, so the increment would
   *  NEVER be paired with a decrement: a PERMANENT refcount leak that keeps the
   *  shared subscription (and, if this is the first-ever caller, its underlying wire
   *  stream) open for the rest of the client's life (the WEAKENED finding).
   *
   *  Fix: delegate to {@link runUnderOwner} — an ownerless call acquires under a
   *  throwaway `createRoot` and releases it in the SAME tick — a transient
   *  increment+decrement that nets to zero, exactly like a real consumer that mounts
   *  and immediately unmounts. If this is the first-ever caller, the underlying
   *  subscription opens for one microtask, then tears back down — never a standing
   *  leak. An owned call is completely unaffected (identical to calling `slot()`
   *  directly). */
  function read(slot: () => unknown): unknown {
    return runUnderOwner(slot, clientOwner);
  }

  return { use };
}

/**
 * THE CLASS: any paired increment/`onCleanup`-decrement (a ref-count, a registry
 * entry, an enrolment) run OWNERLESS — no `getOwner()`, e.g. a DOM event handler with
 * no reactive scope — is a PERMANENT leak: Solid's `onCleanup` outside an owner warns
 * and no-ops, so the decrement never fires. This recurs anywhere a `.use()`-shaped
 * call sites its `onCleanup` unconditionally, on whatever owner HAPPENS to be
 * ambient, instead of asserting one. `read()` above (the keyed-slot ref-count) is
 * one instance; `surfaceClient.ts`'s whole-collection `.use({onError})` registration
 * (the `collOnError` refcount) is its sibling, fixed by calling this same helper.
 *
 * Fix, generalized: run the increment+`onCleanup`+decrement under the CALLING owner
 * if one is ambient, else under a throwaway `createRoot` acquired and released in
 * the SAME tick — a transient increment/decrement that nets to zero, exactly like a
 * real consumer that mounts and immediately unmounts. An owned call is completely
 * unaffected (identical to calling `fn()` directly).
 */
export function runUnderOwner<R>(fn: () => R, parentOwner?: Owner | null): R {
  if (getOwner()) return fn();
  // The throwaway root is created UNDER `parentOwner` when there is one (the
  // client's own owner, passed at both call sites), not bare. Solid 2's effect
  // phase runs with NO ambient owner and FORBIDS creating an ownerless root there
  // (`PRIMITIVE_IN_EFFECT_CALLBACK`), while explicitly allowing one parented
  // through `runWithOwner` — so a bare `createRoot` here THROWS for exactly the
  // ownerless callers this helper exists to serve whenever they sit in an effect's
  // apply arm (padi's `entry(host).state()` read from a `createEffect` apply arm,
  // the surface-map `pendingProcedureFromApplyArm` shape). Parenting changes
  // nothing else: the root is disposed in the SAME tick, so it unlinks from the
  // parent immediately and the increment+decrement still nets to zero — the parent
  // never accumulates a child.
  //
  // THERE IS NO PARENT FOR EVERY CLIENT. `clientOwner` is whatever `getOwner()`
  // answered where the client was built (`surfaceClient.ts:1135`), and a client
  // built at module scope — kolu's own `connectSurfaces` at the top level of
  // `client/src/wire.ts:183`, and `app.cells.*`/`surfaceApp` clients — was built
  // with no owner at all, so `parentOwner` is null and this falls back to the bare
  // root. An apply-arm read through such a client therefore still throws
  // `PRIMITIVE_IN_EFFECT_CALLBACK`; only clients created under a reactive owner
  // (`connectSurfaceMap` under a component) are safe to read from an apply arm.
  // Take the entry in the owned scope and read it from the arm.
  //
  // Non-null assertion below: `createRoot` invokes its callback synchronously, so
  // `value` is always assigned by the time this returns — TS's control-flow analysis
  // just can't see through the callback boundary. The repo's `noNonNullAssertion`
  // rule is off (biome.jsonc), so no suppression is needed.
  let value: R;
  const acquireAndRelease = () => {
    createRoot((dispose) => {
      value = fn();
      dispose();
    });
  };
  if (parentOwner) runWithOwner(parentOwner, acquireAndRelease);
  else acquireAndRelease();
  return value!;
}

import type { CodeTabView } from "@kolu/padi-client/surface";
import { Effect, type Fiber } from "effect";
import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import { createEffect, onCleanup, onSettled, untrack } from "solid-js";
import { match } from "ts-pattern";
import { runAction } from "../runAction";
import type { LineRef } from "../ui/lineRef";
import type { CodeLister } from "./codeLister";

declare const codeOwnerBrand: unique symbol;

/** WHO OWNS a Code view's place — its selected file per mode, its history and
 *  the open requests made in it. An identity its CALLER mints with
 *  {@link codeOwner}; the view only compares two of them, and never looks
 *  inside one. */
export type CodeOwner = string & { readonly [codeOwnerBrand]: true };

/** Mint an owner from the caller's own kind of owner and its id. Two callers'
 *  kinds keep their owners apart whatever their ids. */
export function codeOwner(kind: string, id: string): CodeOwner {
  return JSON.stringify([kind, id]) as CodeOwner;
}

/** The complete owner of a Code-tab selection slot and open request. */
export interface CodeTabScope {
  host: HostKey;
  owner: CodeOwner;
  repoRoot: string;
  mode: CodeTabView;
}

/** Stable equality for the complete owner of a Code-tab request. */
export function codeTabScopesEqual(a: CodeTabScope, b: CodeTabScope): boolean {
  const left = codeTabScopeIdentity(a);
  const right = codeTabScopeIdentity(b);
  return left.every((value, index) => value === right[index]);
}

/** Collision-safe key for state scoped to one REPO SLOT of the Code tab — the
 *  (host, repo, mode) triple, deliberately WITHOUT the owner. The file list,
 *  the lazily-loaded folder levels, the tree's expansion and the filename filter
 *  are all facts about the repo, so moving focus between two panes of one repo
 *  must not reset any of them. (The owner IS part of a `CodeTabScope`, which
 *  owns the open-request identity — that really is per-pane.) */
export function codeTabRepoSlotKey(scope: CodeTabScope | null): string | null {
  return scope === null
    ? null
    : JSON.stringify([encodeHostKey(scope.host), scope.repoRoot, scope.mode]);
}

function codeTabScopeIdentity(
  scope: CodeTabScope,
): readonly [string, string, string, CodeTabView] {
  return [encodeHostKey(scope.host), scope.owner, scope.repoRoot, scope.mode];
}

/** A captured user intent to navigate one exact Code-tab owner to a file ref. */
export interface OpenInCodeTabRequest {
  /** The exact host + owner + repository + mode allowed to consume this request. */
  scope: CodeTabScope;
  /** Parsed `path:line[-end]` to navigate to. */
  ref: LineRef;
  /** Terminal cwd at dispatch time, for cwd-relative references. */
  cwd?: string;
  /** Whether a unique-basename match may resolve an otherwise missing path. */
  allowBasenameFallback?: boolean;
}

/** Current reactive facts used to decide whether and how a request may land —
 *  AND the facts a fresh read is issued with, since the effect phase that
 *  issues it may read nothing reactive of its own
 *  (STRICT_READ_UNTRACKED). Every field is produced by one compute. */
export interface CodeTabOpenSnapshot<Paths> {
  request: OpenInCodeTabRequest | null;
  scope: CodeTabScope | null;
  /** Owner stamped on the retained inventory, or null when it is unscoped. */
  inventoryScope: CodeTabScope | null;
  paths: Paths;
  inventoryPending: boolean;
  includeIgnored: boolean;
  /** Who lists the shown root — git, the disk, or nothing to list at all.
   *  A request only reaches the fresh read while its scope is the one shown,
   *  so the shown root's lister is the request's. */
  lister: CodeLister | null;
}

interface CodeTabOpenControllerOptions<Paths, Resolved> {
  snapshot: () => CodeTabOpenSnapshot<Paths>;
  /** THE DOOR'S LANDING SEAT (`codeDoor.ts`). The door runs what is seated
   *  here from the handler that raises a request, so an open this view can
   *  answer off the inventory it already holds lands in the gesture's own
   *  frame — one frame for the request and its answer, not two. The view
   *  leaves the seat when it goes away. */
  seat: (landing: ((request: OpenInCodeTabRequest) => void) | null) => void;
  resolve: (request: OpenInCodeTabRequest, paths: Paths) => Resolved | null;
  /** Read the authoritative inventory for this request — a DESCRIPTION, so this
   *  controller cancels a superseded read by interrupting its fiber. It takes no
   *  cancellation token because it no longer needs one: cancellation IS
   *  interruption (D10/#18).
   *
   *  Interruption does not REPLACE the `isCurrent` gate below, and must not: it
   *  is asynchronous, so a read already past its last suspension can still
   *  answer after the interrupt is requested. The gate is what refuses that
   *  answer. Two mechanisms, two jobs — stop the work, and refuse a stale
   *  result. */
  readFresh: (
    request: OpenInCodeTabRequest,
    from: CodeTabOpenSnapshot<Paths>,
  ) => Effect.Effect<Paths, unknown>;
  /** PLAN this request's landing: everything the view must READ to land it
   *  (the grounding frame, the place the selection is written to) happens
   *  when this is called, and what comes back is the write. Called from the
   *  handler that raises the request, from this controller's effect COMPUTE
   *  for a late inventory, and on the fresh read's own fibre — three phases,
   *  one of which may not read reactive state at all. */
  planResolved: (
    request: OpenInCodeTabRequest,
    resolved: Resolved,
    source: CodeTabOpenResolutionSource,
  ) => () => void;
  onNotFound: (request: OpenInCodeTabRequest) => void;
  onError: (request: OpenInCodeTabRequest, error: Error) => void;
}

export type CodeTabOpenResolutionSource = "inventory" | "fresh";

export type CodeTabSelectionInventoryVerdict =
  | "keep"
  | "confirm-fresh"
  | "clear";

/**
 * Reconcile the selected file with the retained tree inventory.
 *
 * A direct fresh read can resolve a just-created file before the retained tree
 * catches up. That fresh verdict pins the selection through the stale window;
 * once the retained inventory contains the path, the pin is consumed and later
 * removal is authoritative again.
 */
export function codeTabSelectionInventoryVerdict(
  selectedPath: string | null,
  inventoryPending: boolean,
  inventoryPaths: readonly string[],
  freshSelectionPath: string | null,
): CodeTabSelectionInventoryVerdict {
  if (selectedPath === null || inventoryPending) return "keep";
  if (inventoryPaths.includes(selectedPath)) {
    return freshSelectionPath === selectedPath ? "confirm-fresh" : "keep";
  }
  return freshSelectionPath === selectedPath ? "keep" : "clear";
}

type OpenAttempt =
  | { kind: "idle" }
  | {
      kind: "refreshing";
      request: OpenInCodeTabRequest;
      includeIgnored: boolean;
      /** The read's own fiber — interrupting it IS the cancel. A mutable slot
       *  because the attempt is recorded BEFORE the fork: `Effect.runFork` runs
       *  on the calling stack until the effect suspends, so a read that answers
       *  without suspending (an in-process double) would otherwise land against
       *  an attempt this line had not yet stored, and be discarded as stale. */
      fiber: { current: Fiber.Fiber<unknown, never> | null };
      /** Latched by `retire`/`complete` BEFORE the interrupt, so a frame already
       *  queued behind the interruption is still refused. */
      retired: { value: boolean };
    }
  | { kind: "complete"; request: OpenInCodeTabRequest };

/**
 * Own the consume-once, latest-request-wins lifecycle for Code-tab opens.
 *
 * The presenter supplies current facts and atomic outcome verbs. This controller
 * alone owns request identity, cancellation, retained-then-fresh resolution,
 * and the final consume-once verdict.
 */
export function createCodeTabOpenController<Paths, Resolved>(
  options: CodeTabOpenControllerOptions<Paths, Resolved>,
): void {
  let attempt: OpenAttempt = { kind: "idle" };

  const refreshingAttempt = (): Extract<
    OpenAttempt,
    { kind: "refreshing" }
  > | null =>
    match(attempt)
      .with({ kind: "refreshing" }, (refreshing) => refreshing)
      .otherwise(() => null);

  /** Stop the live read: latch it retired FIRST, then interrupt. The order is
   *  the point — the latch is synchronous and the interrupt is not, so the
   *  window between them is exactly where a late frame would otherwise land. */
  const stopRefreshing = (): void => {
    const refreshing = refreshingAttempt();
    if (refreshing === null) return;
    refreshing.retired.value = true;
    refreshing.fiber.current?.interruptUnsafe();
  };

  const retire = (): void => {
    stopRefreshing();
    attempt = { kind: "idle" };
  };

  /** THE ONE LANDING VERB, and it writes WHERE IT IS CALLED.
   *
   *  The latch above is synchronous, so a second resolution of the same
   *  request is refused at once. Two callers reach this, and neither writes
   *  from inside a frame it could tear:
   *
   *  - {@link landFromInventory}, run by the door from the handler that
   *    raises the request (`options.seat`), so the pane's selection and the
   *    request that asked for it are written in ONE gesture's frame;
   *  - the fresh read's own fibre, which answers in a later task — a frame
   *    of its own, because the answer itself is.
   *
   *  The remaining caller is the effect below, for a request whose inventory
   *  was still pending when it was raised: that landing answers an inventory
   *  that arrived later, and is a frame of its own for the same reason the
   *  fresh read's is. */
  const complete = (request: OpenInCodeTabRequest, apply: () => void): void => {
    stopRefreshing();
    attempt = { kind: "complete", request };
    apply();
  };

  /** Can this request be answered off the inventory the view ALREADY holds?
   *  Then answer it here, in the handler that raised it.
   *
   *  The snapshot is what the view holds BEFORE this gesture's writes: Solid
   *  stages a write until the flush, so the door's own four writes — the
   *  focused pane, the tab's mode, the panel's visibility and the request
   *  itself — are not readable yet. None is needed: the request is the
   *  argument, and the inventory a repo slot holds is not what a gesture
   *  changes. A gesture that MOVES the view (another pane, another mode)
   *  reads a scope that does not match the request's and lands from the
   *  effect below instead, with the frame that costs.
   *
   *  `untrack` because this runs on the CALLER's stack — a click handler,
   *  the front door's — where a tracked read would claim a dependency for
   *  whatever computation happens to be on it. The effect below is where
   *  this controller subscribes. */
  const landFromInventory = (request: OpenInCodeTabRequest): void => {
    const current = untrack(options.snapshot);
    if (
      current.scope === null ||
      !codeTabScopesEqual(current.scope, request.scope) ||
      current.inventoryPending ||
      current.inventoryScope === null ||
      !codeTabScopesEqual(current.inventoryScope, request.scope)
    )
      return;
    const resolved = options.resolve(request, current.paths);
    if (resolved === null) return;
    // A handler is not an effect callback, so planning and writing here are
    // one breath — the request and its answer land in the gesture's frame.
    const land = options.planResolved(request, resolved, "inventory");
    complete(request, land);
  };

  /** THE LATE INVENTORY'S LANDING, PLANNED IN THE COMPUTE — the request was
   *  raised while the inventory was pending, so the door's own landing could
   *  not answer it and the effect below is the first pass that can. Its
   *  callback may read nothing, so the whole decision is taken here, in the
   *  compute that already tracks the snapshot: the same guards the callback
   *  applies, the resolve, and the view's plan. `null` is "nothing to land in
   *  this pass".
   *
   *  `attempt` is a plain field, not reactive state: reading it here claims
   *  no dependency, and the callback re-checks every guard before it writes. */
  const planLateLanding = (
    current: CodeTabOpenSnapshot<Paths>,
  ): (() => void) | null => {
    const request = current.request;
    if (request === null) return null;
    if (attempt.kind === "complete" && attempt.request === request) return null;
    if (
      current.scope === null ||
      !codeTabScopesEqual(current.scope, request.scope) ||
      current.inventoryPending ||
      current.inventoryScope === null ||
      !codeTabScopesEqual(current.inventoryScope, request.scope)
    )
      return null;
    const resolved = options.resolve(request, current.paths);
    return resolved === null
      ? null
      : options.planResolved(request, resolved, "inventory");
  };

  // The front door's seat is this controller's for exactly as long as it
  // lives: taken once the view has settled, and vacated by the cleanup.
  onSettled(() => {
    options.seat(landFromInventory);
    return () => options.seat(null);
  });

  const isCurrent = (
    request: OpenInCodeTabRequest,
    includeIgnored: boolean,
    token: { value: boolean },
  ): boolean => {
    const refreshing = refreshingAttempt();
    if (
      refreshing === null ||
      refreshing.request !== request ||
      refreshing.includeIgnored !== includeIgnored ||
      refreshing.retired !== token ||
      token.value
    ) {
      return false;
    }
    // A POINT-IN-TIME read, deliberately `untrack`ed: this runs on the read's
    // fiber, asking what is true at the moment the answer landed. A read that
    // needs no suspension lands inside the effect phase that forked it — a
    // strict-read window — so a tracked read would raise STRICT_READ_UNTRACKED
    // and claim a dependency for a computation that has already finished. The
    // effect's own compute (`createEffect(options.snapshot, …)` below) is where
    // this snapshot is subscribed to; the landing only tests it.
    const current = untrack(options.snapshot);
    return (
      current.request === request &&
      current.scope !== null &&
      codeTabScopesEqual(current.scope, request.scope) &&
      current.includeIgnored === includeIgnored
    );
  };

  createEffect(
    (): {
      current: CodeTabOpenSnapshot<Paths>;
      landLate: (() => void) | null;
    } => {
      const current = options.snapshot();
      return { current, landLate: planLateLanding(current) };
    },
    ({ current, landLate }) => {
      const request = current.request;

      if (request === null) {
        retire();
        return;
      }
      if (
        match(attempt)
          .with(
            { kind: "complete" },
            (completeAttempt) => completeAttempt.request === request,
          )
          .otherwise(() => false)
      )
        return;

      if (
        current.scope === null ||
        !codeTabScopesEqual(current.scope, request.scope)
      ) {
        // A scope mismatch can be transient: the producer may have selected a
        // different terminal in the same batch, while this consumer still sees
        // the prior projection. Abort work tied to the departed scope, but keep
        // the latest request eligible for the matching scope to arrive.
        retire();
        return;
      }

      const refreshing = refreshingAttempt();
      if (
        refreshing !== null &&
        (refreshing.request !== request ||
          refreshing.includeIgnored !== current.includeIgnored ||
          current.inventoryPending)
      ) {
        retire();
      }

      if (current.inventoryPending) return;

      // THE LATE INVENTORY: planned in the compute above, because this
      // callback may read nothing. A frame of its own, because the answer is.
      if (landLate !== null) {
        complete(request, landLate);
        return;
      }

      if (refreshingAttempt() !== null) return;

      const includeIgnored = current.includeIgnored;
      const retired = { value: false };
      const fiber: { current: Fiber.Fiber<unknown, never> | null } = {
        current: null,
      };
      attempt = { kind: "refreshing", request, includeIgnored, fiber, retired };
      // The whole read AND its landing live on one fiber, so interrupting it stops
      // both. Recovered to a total program before the fork: the outcome is applied
      // by `complete`, which is this controller's one landing verb.
      //
      // Forked with `runAction`, not `runOwnedAction`: this is the effect phase,
      // where `onCleanup` — which is how `runOwnedAction` ties a fiber to an
      // owner — is forbidden (CLEANUP_IN_FORBIDDEN_SCOPE). The fiber's
      // interruption is owned here instead: `stopRefreshing` interrupts it when
      // a newer attempt supersedes it, and the body's `onCleanup(retire)` when
      // the view goes away.
      fiber.current = runAction(
        "open in code tab",
        options.readFresh(request, current).pipe(
          Effect.map((paths) => () => {
            const freshResolved = options.resolve(request, paths);
            if (freshResolved === null) {
              complete(request, () => options.onNotFound(request));
              return;
            }
            const land = options.planResolved(request, freshResolved, "fresh");
            complete(request, land);
          }),
          Effect.catch((raw) =>
            Effect.succeed(() => {
              const error = raw instanceof Error ? raw : new Error(String(raw));
              complete(request, () => options.onError(request, error));
            }),
          ),
          Effect.tap((land) =>
            Effect.sync(() => {
              // A superseded read no longer belongs to the latest user intent; its
              // answer — success OR failure — must not land over the replacement
              // request. Checked HERE, after the read, because interruption alone
              // cannot guarantee this frame never runs.
              if (isCurrent(request, includeIgnored, retired)) land();
            }),
          ),
        ),
      );
    },
    { name: "codeTabOpenRequest" },
  );

  // `onCleanup`: the effect above can fork a fiber in the same flush this body
  // is built in, so the interrupt must be registered before any settle.
  onCleanup(retire);
}

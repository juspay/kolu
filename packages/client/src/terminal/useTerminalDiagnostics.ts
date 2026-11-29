/** Per-terminal live observable state — the volatility axis this module
 *  encapsulates is "per-terminal runtime facts that a UI needs to observe
 *  reactively." Current consumers: the Diagnostic Info dialog. Future
 *  consumers (e.g. a dev inspector) read through the same snapshot.
 *
 *  Rule for adding new fields: this module is for **per-terminal,
 *  live-subscribed facts only**. Session-wide facts (WS status, terminal
 *  count) belong in `useViewState` or similar. One-shot facts read at
 *  dialog-open time (user agent, memory snapshot) belong in the consumer.
 *
 *  Separation from `terminalRefs`: `terminalRefs` is an imperative Map
 *  for handlers that grab xterm/addons on demand; this is a reactive
 *  store for UI subscription. Same lifecycle, different volatility axes
 *  — both registrations happen in Terminal.tsx at mount and teardown. */

import type { TerminalId } from "kolu-common/surface";
import {
  type Accessor,
  createEffect,
  createMemo,
  createRoot,
  createStore,
  getOwner,
  onSettled,
} from "solid-js";
import { sameItems } from "../conductor/sameItems";
import { foldEach } from "@kolu/surface/solid";
import type { ScrollLockEvent, TerminalGrid } from "@kolu/xterm-kit/solid";

export type Renderer = "webgl" | "dom";

/** Live scroll-lock state per terminal — whether output is currently being
 *  held instead of painted, how much, and the transition that engaged it
 *  (#1272 field diagnosis). */
export interface ScrollLockDiagnostics {
  locked: boolean;
  pendingChunks: number;
  lastEvent: ScrollLockEvent | null;
}

export interface TerminalDiagnostics {
  id: TerminalId;
  /** The size the terminal IS — what the bytes in its buffer are laid out for.
   *  Moves only when the attach stream says the pty's mirror moved. */
  term: TerminalGrid;
  /** The size this pane's BOX can hold, and has asked the pty for — `null`
   *  until the pane has measured its own box at all, which is also "no attach
   *  stream has opened yet". The two grids differ for a settle window plus a
   *  round trip after any box change, and a dialog showing only one of them
   *  cannot explain a terminal that looks a row short. */
  wanted: TerminalGrid | null;
  renderer: Renderer;
  scrollLock: ScrollLockDiagnostics;
}

/** Project the three live scroll-lock accessors into a flat snapshot. The
 *  {locked, pendingChunks, lastEvent} shape lives here only, so the initial
 *  paint and the live effect can never silently diverge. */
function scrollLockSnapshot(sl: {
  locked: Accessor<boolean>;
  pendingChunks: Accessor<number>;
  lastEvent: Accessor<ScrollLockEvent | null>;
}): ScrollLockDiagnostics {
  return {
    locked: sl.locked(),
    pendingChunks: sl.pendingChunks(),
    lastEvent: sl.lastEvent(),
  };
}

/** What the register STORES: every published field except `renderer`, which is
 *  derived from the caller's own accessor below rather than copied in. A
 *  stored copy would be a second home for a value the caller already owns —
 *  written one flush after the source moved, and read by the fold in between. */
type StoredDiagnostics = Omit<TerminalDiagnostics, "renderer">;

const [store, setStore] = createStore<Record<TerminalId, StoredDiagnostics>>(
  {},
);

/** THE RENDERER, HELD AS THE CALLER'S ACCESSOR rather than a stored value: the
 *  row memo below calls it, so the published field tracks the caller's signal
 *  directly and no flush sits between the two. A plain `Map` because only that
 *  memo reads it: an id is in it from the registration CALL (one settle before
 *  the store's key) until the pane drops, and the drop is unconditional so a
 *  pane that never reached its settle leaves nothing behind. */
const renderers = new Map<TerminalId, Accessor<Renderer>>();

/** The ids whose renderer accessor this register still holds — the membership
 *  the rule above states, readable so it can be asserted. Not reactive: the
 *  published list is `getDiagnostics`. */
export function heldRendererIds(): readonly TerminalId[] {
  return [...renderers.keys()];
}

/** Register per-terminal diagnostic tracking. `renderer` is an accessor
 *  so the caller's signal stays the single source of truth — any code
 *  path that flips the renderer in Terminal.tsx is reflected here
 *  automatically, no imperative updater to forget.
 *
 *  Returns a cleanup function to call from `onCleanup`. */
export function registerDiagnostics(
  id: TerminalId,
  {
    term,
    renderer,
    wanted,
    scrollLock,
  }: {
    term: Accessor<TerminalGrid>;
    renderer: Accessor<Renderer>;
    wanted: Accessor<TerminalGrid | null>;
    scrollLock: {
      locked: Accessor<boolean>;
      pendingChunks: Accessor<number>;
      lastEvent: Accessor<ScrollLockEvent | null>;
    };
  },
): () => void {
  if (!getOwner()) {
    throw new Error(
      `diagnostics: registerDiagnostics(${id}) must run inside the pane's ` +
        "reactive owner — the registration rides it (the row is published " +
        "when the pane settles and dropped when it is disposed).",
    );
  }
  renderers.set(id, renderer);
  /** Whether this terminal's row is in the register right now — true from the
   *  registration settle below until teardown, and the one thing {@link write}
   *  consults before touching a leaf. */
  let listed = false;
  const drop = (): void => {
    // The renderer accessor is handed over ABOVE the settle, so it leaves
    // unconditionally: a pane disposed before its registration settles is
    // never `listed`, and a guarded delete would leave its accessor — and
    // the dead pane it closes over — in `renderers` forever.
    renderers.delete(id);
    if (!listed) return;
    listed = false;
    setStore((s) => {
      delete s[id];
    });
  };
  // THE REGISTRATION RIDES THE CALLER'S OWNER. `registerDiagnostics` is called
  // from `Terminal.tsx`'s `onReady`, which the kit runs inside the pane's own
  // owner — an owned scope, where a store setter is
  // REACTIVE_WRITE_IN_OWNED_SCOPE. `onSettled` is the primitive for exactly
  // this: its callback runs after the current activity settles, outside the
  // owned scope, and the cleanup it returns runs when that owner is disposed.
  // So a pane that never calls the disposer below still leaves the register —
  // the row's lifetime IS the pane's, by construction rather than by the
  // caller's discipline.
  //
  // The snapshot is read HERE rather than in the body because the settle is
  // where it lands: a grid that moved between the call and the settle is the
  // one the row should start on, and it is also what makes the dropped
  // pre-registration frames below lossless.
  onSettled(() => {
    setStore((s) => {
      const entry: StoredDiagnostics = {
        id,
        term: term(),
        wanted: wanted(),
        scrollLock: scrollLockSnapshot(scrollLock),
      };
      const held = s[id];
      if (held) Object.assign(held, entry);
      else s[id] = entry;
    });
    listed = true;
    return drop;
  });

  /** Write this terminal's registered entry in place. Frames that land BEFORE
   *  the registration settles are DROPPED, not an error: the registration
   *  reads every source live, so the row opens on the newest values and there
   *  is nothing those frames could add. After teardown there is likewise
   *  nothing to write — a late frame from an accessor the pane still holds is
   *  not a fault of this register. A listed terminal with no entry IS one:
   *  that pair is only reachable through a write from outside this module. */
  const write = (edit: (entry: StoredDiagnostics) => void): void => {
    if (!listed) return;
    setStore((s) => {
      const entry = s[id];
      if (!entry) throw new Error(`diagnostics: ${id} is not registered`);
      edit(entry);
    });
  };

  // A root of its own so the subscriptions can also be ended EARLY, by the
  // disposer below, without waiting for the pane's owner (which disposes this
  // root too, as the parent of any root created under it). A grid or snapshot
  // is merged into the one it replaces, so a reader of one field is not woken
  // by another's write.
  const disposeRoot = createRoot((dispose) => {
    createEffect(term, (next) => {
      write((entry) => {
        Object.assign(entry.term, next);
      });
    });
    createEffect(wanted, (next) => {
      write((entry) => {
        if (entry.wanted && next) Object.assign(entry.wanted, next);
        else entry.wanted = next;
      });
    });
    createEffect(
      () => scrollLockSnapshot(scrollLock),
      (next) => {
        write((entry) => {
          Object.assign(entry.scrollLock, next);
        });
      },
    );
    return dispose;
  });

  return () => {
    disposeRoot();
    drop();
  };
}

/** Whether two readings of one terminal's diagnostics say the same thing. The
 *  row memos below mint a fresh record per run, so this is what keeps an
 *  untouched terminal's row — and the published list — still. */
function sameDiagnostics(
  a: TerminalDiagnostics,
  b: TerminalDiagnostics,
): boolean {
  return (
    a.id === b.id &&
    a.term.cols === b.term.cols &&
    a.term.rows === b.term.rows &&
    a.wanted?.cols === b.wanted?.cols &&
    a.wanted?.rows === b.wanted?.rows &&
    (a.wanted === null) === (b.wanted === null) &&
    a.renderer === b.renderer &&
    a.scrollLock.locked === b.scrollLock.locked &&
    a.scrollLock.pendingChunks === b.scrollLock.pendingChunks &&
    a.scrollLock.lastEvent === b.scrollLock.lastEvent
  );
}

/** THE REGISTER, READ ONE TERMINAL AT A TIME.
 *
 *  `Object.values(store)` handed back the store's own records, so a consumer
 *  that read a field off each of them — the Diagnostic dialog's dump, and the
 *  terminal count in its own render effect — took the container plus a leaf
 *  per field per terminal on ITS scope: eight to twelve per pane, past Solid's
 *  200-source `WIDE_SCOPE_DEPS` judge at about twenty terminals. The cost
 *  belongs here, where it can be paid once and split: `Object.keys` of a store
 *  is the container node ALONE (one source at any size), each terminal gets a
 *  row memo holding its own leaves, and the rows are joined a chunk at a time.
 *  So every consumer below reads ONE source and PLAIN records.
 *
 *  An app-lifetime root, like the register itself: these memos outlive every
 *  terminal and every dialog that reads them. */
const registered = createRoot(() => {
  const ids = createMemo(() => Object.keys(store) as TerminalId[], {
    name: "terminalDiagnostics.ids",
    equals: sameItems,
  });
  return foldEach(
    "terminalDiagnostics",
    ids,
    (id): TerminalDiagnostics | undefined => {
      const entry = store[id];
      // The renderer is READ from the caller's accessor here, so this row —
      // and every reader of the published list — moves in the same flush as
      // the WebGL addon's own signal. An id in the store always has one; a
      // row without both is the same "not registered" answer either way.
      const renderer = renderers.get(id);
      if (entry === undefined || renderer === undefined) return undefined;
      return {
        id: entry.id,
        term: { cols: entry.term.cols, rows: entry.term.rows },
        wanted:
          entry.wanted === null
            ? null
            : { cols: entry.wanted.cols, rows: entry.wanted.rows },
        renderer: renderer(),
        scrollLock: {
          locked: entry.scrollLock.locked,
          pendingChunks: entry.scrollLock.pendingChunks,
          // The ring's events are replaced whole, never edited, so the latest
          // one rides by reference: a reader of its fields is that reader's own
          // narrow scope, and an unchanged event keeps this row still.
          lastEvent: entry.scrollLock.lastEvent,
        },
      };
    },
    sameDiagnostics,
  );
});

/** Reactive snapshot of all registered terminals, as PLAIN records: ONE source
 *  for the whole list, whatever a consumer reads off it. */
export function getDiagnostics(): readonly TerminalDiagnostics[] {
  return registered();
}

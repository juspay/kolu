/**
 * Test-only hooks installed on `window` by the client at app startup and
 * read by Cucumber e2e step definitions. Plus the Badging API surface
 * the alert tests stub out. Declared here in `kolu-common` so both sides
 * (client setter, test reader) type-check against the same shape —
 * without this, `(window as any).__koluFoo` and `(navigator as any)`
 * casts proliferate at every call site (the noExplicitAny migration
 * in #710 / #721).
 *
 * Usage: `import "kolu-common/test-hooks"` for side-effect (loads the
 * `Window` / `Navigator` augmentations). They're module-scoped — TS
 * only sees these properties in files that transitively import this
 * module.
 */

export {};

declare global {
  interface Window {
    /** Triggers the attention codepath. Set by `useAttention.simulateAlert`
     *  so e2e tests can fire alerts without driving the underlying
     *  server-pushed event. */
    __koluSimulateAlert?: (opts?: { target?: "active" | "inactive" }) => void;

    /** Stash for `setAppBadge` / `clearAppBadge` calls captured by the
     *  alert e2e suite's `I stub the Badging API` step. Test-only. */
    __badgeCalls?: Array<
      { method: "set"; count?: number } | { method: "clear" }
    >;

    /** Stash of the sources the notification sound was asked to play,
     *  captured by the alert e2e suite's `I stub the notification sound`
     *  step. Test-only. */
    __soundPlays?: string[];

    /** Reads the live xterm buffer for the `idx`-th element matching `sel`,
     *  installed once per scenario by the e2e harness in `hooks.ts` via
     *  `page.addInitScript`. Returns the joined visible-buffer text, or
     *  `""` if the selector matches nothing or the element has no
     *  `__xterm` attached. Used by the shared `support/buffer.ts` helpers.
     *
     *  `opts.viewport` narrows the read to the rows the user can actually SEE
     *  (`[viewportY, viewportY + rows)`) instead of the whole buffer including
     *  scrollback. The distinction is load-bearing: a terminal can hold the
     *  right bytes while showing the wrong window onto them, which is exactly
     *  the split-render defect — a whole-buffer read passes on a screen the
     *  user sees as broken. */
    __readXtermBuffer?: (
      sel: string,
      idx: number,
      opts?: { viewport?: boolean },
    ) => string;

    /** Stash of stringified `WebSocket.send` payloads captured by
     *  `Given I intercept oRPC sendInput calls`. The interceptor monkey-
     *  patches `WebSocket.prototype.send` once per scenario; subsequent
     *  steps `evaluate` and read this array. */
    __wsSent?: string[];

    /** Append-only history of every `applyMany(...)` call on a canvas's
     *  pending layouts — set by the client's `canvas/pendingLayouts.ts`.
     *  Each entry records the ids the call seeded. E2e tests use this to
     *  assert that arrange seeded pending synchronously without depending
     *  on the read hitting the brief window before the dead-tile pass
     *  clears entries — the canvas names the dead ids in an effect's
     *  compute (`deadIds`) and drops them in that effect (`dropIds`) — a
     *  window that under CI load can be shorter than the polling
     *  interval. The history survives the cleanup. */
    __koluPendingApplyHistory?: string[][];
  }

  /** Structural subset of `xterm.Terminal` that e2e steps read off the
   *  `__xterm` DOM attachment below — kept narrow on purpose so adding
   *  this augmentation here doesn't pull `@xterm/xterm` into
   *  `kolu-common`'s dependency surface. `Terminal.tsx` assigns the full
   *  `XTerm` instance, which is structurally assignable to this shape. */
  interface KoluXtermProbe {
    cols: number;
    rows: number;
    /** Programmatic viewport scroll — drives the #1272 repro (a scroll no
     *  user input produced). */
    scrollLines(amount: number): void;
    buffer: {
      active: {
        length: number;
        baseY: number;
        viewportY: number;
        getLine(
          i: number,
        ): { translateToString(trim: boolean): string } | undefined;
      };
    };
  }

  /** xterm's per-container reference. `Terminal.tsx` attaches the xterm
   *  instance to the canvas tile's wrapping `<div>` so e2e tests can
   *  reach the terminal API without going through the SolidJS reactivity
   *  layer. `__xterm` is `undefined` until the component's mount-time
   *  (`onSettled`) body runs and is cleared on cleanup (#591 leak fix). */
  interface HTMLDivElement {
    __xterm?: KoluXtermProbe;
  }

  /** Badging API (Chrome/Edge PWAs) — not yet in TypeScript's lib.dom.
   *  Used in production by `useAttention.ts`; the e2e suite
   *  reassigns these stubs in `I stub the Badging API`. */
  interface Navigator {
    setAppBadge(count?: number): Promise<void>;
    clearAppBadge(): Promise<void>;
  }
}

/** App shell: layout + wiring. State lives in useXxx singletons, behavior in
 *  components. App.tsx mounts the chrome, the canvas surface (chosen by
 *  `canvasMode`), the dialogs, and the overlays — and holds nothing but the
 *  layout. New domain state belongs in a `useXxx.ts` singleton, NOT here; the
 *  `app-shell-stays-thin` rule + `App.shell.test.ts` enforce it.
 *
 *  The workspace mounts one macro layout chosen by `layoutMode` (useMobile):
 *  desktop is the spatial canvas; phone (below `sm`) is a single fullscreen
 *  tile; compact (a roomy finger-driven handheld — unfolded foldables, tablets)
 *  is a two-pane dock rail + active tile. (Per #622 it stays mode-less — one
 *  layout per form factor, no in-app switch.) Per-terminal chrome (theme pill,
 *  agent indicator, screenshot, split toggle) lives on the tile title bar via
 *  `canvas/TileTitleActions`. The header is intentionally minimal. */

import Resizable from "@corvu-next/resizable";
import { activeArm, sleepingArm } from "@kolu/padi-client/surface";
import { attachPageZoomGuard } from "@kolu/solid-browser";
import { createPwaInstall } from "@kolu/solid-pwa-install";
import { RetainedHost } from "@kolu/solid-retained";
import { Meta, Title } from "@solidjs/meta";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import {
  type Component,
  createMemo,
  createSignal,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Toaster } from "solid-sonner";
import AboutDialog from "./AboutDialog";
import TileTip from "./agents/TileTip";
import { useAttention } from "./attention/useAttention";
import ChromeBar from "./ChromeBar";
import CloseConfirm, { type CloseConfirmTarget } from "./CloseConfirm";
import { createCloseRequest } from "./closeRequest";
import { useDialogStack } from "./ui/useDialogStack";
import CommandPalette from "./CommandPalette";
import CompactTileView from "./CompactTileView";
import Dock from "./canvas/dock/Dock";
import { useDockFocus } from "./canvas/dock/useDockFocus";
import { useDockOrder } from "./canvas/dock/useDockOrder";
import TerminalCanvas from "./canvas/TerminalCanvas";
import TileTitleActions from "./canvas/TileTitleActions";
import { useCanvasArrange } from "./canvas/useCanvasArrange";
import { createCommands } from "./commands";
import DiagnosticInfo from "./DiagnosticInfo";
import EmptyState from "./EmptyState";
import ExportSessionDialog, {
  exportSessionDialog,
} from "./ExportSessionDialog";
import BootStalledCanvas from "./host/BootStalledCanvas";
import { ConnectCanvas } from "./host/ConnectCanvas";
import HostDiagnosticsHost from "./host/HostDiagnosticsHost";
import HostDownCanvas from "./host/HostDownCanvas";
import { hostHue, hostLabel } from "./host/hostChipTone";
import { savedSession as serverSavedSession } from "./hostScope/activeWire";
import { createImportSessionAction } from "./importSessionAction";
import { useShortcuts } from "./input/useShortcuts";
import IntentEditorDialog from "./intent/IntentEditorDialog";
import { useIntentEditor } from "./intent/useIntentEditor";
import DegradedCanvas from "./kaval/DegradedCanvas";
import { type CanvasMode, canvasMode } from "./kaval/useCanvasMode";
import { sameCanvasMode } from "./kaval/sameCanvasMode";
import MobileKeyBar from "./MobileKeyBar";
import MobilePullChrome from "./MobilePullChrome";
import ConductorPane from "./conductor/ConductorPane";
import { Shown } from "./ui/shown";
import {
  conductorEverSelected,
  conductorMode,
} from "./conductor/useConductorMode";
import { NEW_TERMINAL_GROUP } from "./palette/newTerminalGroup";
import { TERMINALS_GROUP_NAME } from "./palette/terminalsGroup";
import WebcamOverlay from "./recorder/WebcamOverlay";
import RightPanel from "./right-panel/RightPanel";
import RightPanelDrawer from "./right-panel/RightPanelDrawer";
import { useRightPanel } from "./right-panel/useRightPanel";
import { wsStatus } from "./rpc/rpc";
import TransportOverlay from "./rpc/TransportOverlay";
import { runAction } from "./runAction";
import ShortcutsHelp from "./ShortcutsHelp";
import StateBackupsDialog from "./StateBackupsDialog";
import { exportSession, importSession } from "./sessionTransfer";
import TipBanner from "./settings/TipBanner";
import { useColorScheme } from "./settings/useColorScheme";
import { useTips } from "./settings/useTips";
import TerminalContent from "./terminal/TerminalContent";
import TerminalMeta from "./terminal/TerminalMeta";
import { useTerminals } from "./terminal/useTerminals";
import {
  type TilePlacement,
  WorkspaceTerminals,
} from "./terminal/WorkspaceTerminals";
import { useTileStore } from "./tile/useTileStore";
import {
  controlledSizes,
  RESIZE_HANDLE_CLASS,
  twoPanelSplit,
} from "./ui/corvuResizable";
import { refocusTerminal } from "./ui/ModalDialog";
import { Z_HANDLE_OUTER } from "./ui/stackLayers";
import { useActionContext } from "./useActionContext";
import { useCommandPalette } from "./useCommandPalette";
import { useDeepLinks } from "./useDeepLinks";
import { isDesktop, layoutMode } from "./useMobile";
import { useServerIdentity } from "./useServerIdentity";
import { useThemeManager } from "./useThemeManager";
import { useVisualViewportHeight } from "./useVisualViewportHeight";
import WelcomeDialog from "./WelcomeDialog";
import { activeHost, activePadiRpc, hostKeys, setActiveHost } from "./wire";

const App: Component = () => {
  const { store, crud, session, worktree, getSubject } = useTerminals();
  // Attention (the ONE owner): every host runs the same rules — sound + OS popup +
  // app badge + host marks + dock unread — off each host's `urgency` cell, with the
  // active host supplying rich copy / dock unread. See `useAttention`.
  //
  // `activate` is the DOCK'S landing seam, not a bare `store.activate`: padi's
  // urgency counts agents living in splits, so a violet capsule click and a
  // notification click both have to be able to land on one — and a split has no
  // tile of its own to activate.
  const focus = useDockFocus();
  const attention = useAttention({
    activeId: store.activeId,
    focusedId: store.focusedTerminalId,
    activate: focus,
    activeSubject: getSubject,
    terminalIds: store.terminalIds,
    activeAgentState: (id) => activeArm(store.getMetadata(id))?.agent?.state,
    activeProgramLine: (id) =>
      activeArm(store.getMetadata(id))?.program?.msg ?? null,
  });
  // Deep links: a `#/…` URL (bookmark, conductor tag, PWA launch) commands the
  // view onto a host / terminal / file / settings — through the SAME view actions,
  // view-only by law. See `useDeepLinks`.
  useDeepLinks();
  // The tile registry — what the canvas, dock, switcher, and mode read for tile
  // PRESENCE (the set, layout, active selection, count). The terminal store
  // stays the source for terminal CONTENT (display info, metadata, the active
  // terminal behind RightPanel / theme / screenshot).
  const tileStore = useTileStore();

  const {
    committedThemeName,
    setPreviewThemeName,
    activeThemeName,
    activeTheme,
    getTerminalTheme,
    handleSetTheme,
  } = useThemeManager();

  const rightPanel = useRightPanel();
  const rightPanelSizes = controlledSizes(() =>
    rightPanel.collapsed()
      ? [1, 0]
      : [1 - rightPanel.panelSize(), rightPanel.panelSize()],
  );
  const { colorScheme } = useColorScheme();
  const { appTitle, themeColor } = useServerIdentity();
  const commandPalette = useCommandPalette();

  // `openInCodeTab` (in `right-panel/openInCodeTab.ts`) dispatches both
  // desktop uncollapse and mobile drawer-open imperatively from the
  // producer call. NOTHING here subscribes to `pendingOpen`: an effect
  // watching it dropped re-opens of the same request (see `openInCodeTab.ts`'s
  // header for the canary scenario), so the open is enacted where it is asked
  // for, not observed from a shell-level effect.

  // Dock row order for Cmd+1..9 (active host). The switcher indexes the
  // fleet separately via useFleetTerminalIndex in createCommands.
  const dockTree = useDockOrder();
  // `dockTree` is already a singleton memo and `.flatShortcutRows` is a stable
  // projection per memo run; the id-only view is computed at read time so the
  // mobile drawer still gets a narrow `TerminalId[]`.
  const orderedIds = (): TerminalId[] =>
    dockTree().flatShortcutRows.map((r) => r.id);

  // Close confirmation — snapshot ID + meta + split count at open time to prevent
  // stale-target bugs if the user switches terminals while the dialog is open.
  const [closeConfirmTarget, setCloseConfirmTarget] =
    createSignal<CloseConfirmTarget | null>(null);

  const { initTipTriggers } = useTips();
  initTipTriggers({ terminalIds: store.terminalIds });

  // Track the soft-keyboard-shrunk visible area on iOS — `--app-h` overrides
  // the root `h-dvh` so the terminal grid refits into the visible region.
  useVisualViewportHeight();

  // A pinch anywhere outside the canvas (dock, right panel, chrome bar) would
  // otherwise be the browser's to answer, and its answer — magnifying the page
  // — breaks the window-sized shell. The rule and the reasoning live in the
  // guard itself.
  onSettled(() => {
    const detachZoomGuard = attachPageZoomGuard(window);
    return detachZoomGuard;
  });

  // One shared install controller drives both the inline welcome moments
  // (EmptyState) and the on-demand WelcomeDialog. The browser captures
  // `beforeinstallprompt` against the served manifest, so `createPwaInstall`
  // takes no app-identity overrides.
  const pwaInstall = createPwaInstall();

  // Intent editor singleton — reads store + RPC directly. The dialog
  // is mounted at the App root; the chip in TerminalMeta and the palette
  // command both call `intentEditor.openTerminal(id)` to surface it.
  const intentEditor = useIntentEditor();

  const arrange = useCanvasArrange();

  // The single wiring shared by the keyboard dispatcher and the command
  // palette — composed from the domain singletons in `useActionContext`.
  const actionContext = useActionContext();
  useShortcuts(actionContext);

  /** One definition of "Dock → palette": how the receptacle reaches the
   *  command palette. Spread into every Dock mount (the empty-branch Dock
   *  and the one TerminalCanvas owns) so the wiring lives in one place. */
  const dockPalette = {
    onCreate: () => commandPalette.openGroup(NEW_TERMINAL_GROUP),
    // Dock search → host-scoped terminal list (Terminals › $activeHost).
    onOpenWorkspaceSearch: () =>
      commandPalette.openPath([TERMINALS_GROUP_NAME, hostLabel(activeHost())]),
  };

  // One pending close at a time, latest wins: a host's late answer never
  // opens over a dialog the person is already deciding (`closeRequest.ts`).
  const closeRequest = createCloseRequest({
    ask: (target: Omit<CloseConfirmTarget, "worktreeRemoval">) =>
      worktree.worktreeRemovalFor(target.id, target.meta),
    open: (target, worktreeRemoval) =>
      setCloseConfirmTarget({ ...target, worktreeRemoval }),
    isOpen: () => closeConfirmTarget() !== null,
    hold: useDialogStack().hold,
  });

  /** Close a terminal. Top-level terminals show a confirmation dialog;
   *  splits (sub-terminals) are closed directly — they are ephemeral
   *  sub-panes, like browser tabs, and should never pop the worktree
   *  removal prompt (#462). `crud.closeOne` routes per arm: a DORMANT split has
   *  no PTY to kill, so it is discarded (the server drops its dormant subtree)
   *  rather than sent a kill the server would refuse — which would evict the tab
   *  locally and leave the record to reappear on reload. Stays in the shell: it
   *  pops the root-mounted `<CloseConfirm>` dialog whose open-state the shell
   *  owns. */
  function closeTerminal(id: TerminalId) {
    const meta = store.getMetadata(id);
    if (!meta) return;
    if (meta.parentId) {
      runAction(
        sleepingArm(meta) ? "discard terminal" : "close terminal",
        crud.closeOne(id),
      );
      return;
    }
    const splitCount = store.getDisplayInfo(id)?.subCount ?? 0;
    // A terminal in a linked worktree opens the dialog once its host has said
    // who else stands in the worktree; any other opens it at once (the
    // check answers without suspending).
    closeRequest.request({ id, meta, splitCount });
  }

  // Import runs host-side now (padi is the one restore writer): replace the
  // persisted session with the picked blob and restore it in one RPC. The
  // client-side view-state seeds via the hydration effect once the restored
  // terminals arrive, exactly as `session.restore` does. The re-entry guard +
  // loading/success/error toast round-trip live in `createImportSessionAction`
  // (a plain closure, so it doesn't spend the shell's reactive-primitive
  // budget; see App.shell.test.ts). Created once at setup so the in-flight
  // guard persists across invocations.
  const runImportSession = createImportSessionAction({
    pick: importSession,
    runImport: ({ session }) => activePadiRpc.session.import({ session }),
  });

  const commands = createCommands({
    ...actionContext,
    handleCopyTerminalText: () =>
      runAction("copy terminal text", crud.handleCopyTerminalText()),
    handleCopyTerminalId: () =>
      runAction("copy terminal ID", crud.handleCopyTerminalId()),
    handleRunInActiveTerminal: (cmd) =>
      runAction("prefill command", crud.handleRunInActiveTerminal(cmd)),
    handleExportScrollbackAsPdf: crud.exportScrollbackPdf,
    handleExportSessionAsHtml: () => exportSessionDialog.openDialog(),
    committedThemeName,
    setPreviewThemeName,
    handleSetTheme,
    handleEditActiveIntent: intentEditor.openActive,
    handleCreateWorktree: (repoPath, name, initialCommand) =>
      runAction(
        "create worktree",
        worktree.handleCreateWorktree(repoPath, name, initialCommand),
      ),
    handleClose: () => {
      const id = store.activeId();
      if (id) closeTerminal(id);
    },
    handleClearLocalStorage: () => {
      localStorage.clear();
      location.reload();
    },
    handleResetActiveTileSize: arrange.resetActiveTileSize,
    handleExportSession: () => exportSession(serverSavedSession()),
    handleImportSession: () => runAction("import session", runImportSession()),
    simulateAlert: attention.simulateAlert,
    canvasCenterActive: arrange.centerActive,
    canvasAutoArrange: arrange.handleCanvasAutoArrange,
    hostKeys,
    activeHost,
    switchHost: setActiveHost,
  });

  // A body is visible when the SHELL THAT PLACED IT can see it — the canvas
  // tile's rect against the camera, the touch shells' active tile
  // (`WorkspaceTerminals`). App does not re-derive it: the old
  // `visible={isDesktop() || …}` called every desktop tile visible, so one
  // mount attached every terminal of the host (kolu#2362).
  const renderTerminalBody = (id: TerminalId, placement: TilePlacement) => (
    <TerminalContent
      terminalId={id}
      visible={placement.seen()}
      viewShown={placement.viewShown()}
      boxDecided={placement.boxDecided()}
      focused={tileStore.isActiveTile(id)}
      theme={getTerminalTheme(id)}
      onCloseTerminal={closeTerminal}
      onFocus={() => store.setActiveSilently(id)}
    />
  );

  /** Is the canvas the view being looked at? The Conductor covers it without
   *  unmounting it, so this — not the canvas's own existence — is what the
   *  retained subtree under it reads (`ui/shown.ts`). */
  const canvasShown = () => !conductorMode();

  // The one canvas-surface decision — which surface wins, in what order. The
  // precedence (and the #1034 / F3 correctness it carries) lives in
  // `useCanvasMode`; App just renders the chosen arm's layout.
  //
  // GATED on `sameCanvasMode`: the resolve reads the 1 s monotonic tick
  // unconditionally (boot-deadline accrual), so a steady canvas re-evaluates every
  // second and mints an equal-but-new arm. Without the gate that frame is published
  // to every reader under the canvas once a second, which is also what Solid's
  // attribution engine raises `UNSTABLE_MEMO_OUTPUT` on.
  const mode = createMemo<CanvasMode>(
    () =>
      canvasMode({
        isLoading: session.isLoading,
        // Keyed off the TILE count: a sleeping-only workspace (PR 2) stays on the
        // canvas instead of falling back to the empty state. Today === terminal
        // count.
        terminalCount: () => tileStore.tileCount(),
        // How many listed terminals' records haven't composed yet — lets the pure
        // resolver hold `connecting` over `empty` while a reload's live terminals are
        // still in flight, so the restore card can't flash before they appear.
        recordsAwaited: () => store.recordPhases().awaited,
      }),
    { equals: sameCanvasMode },
  );
  // Payload readers for thrash-sensitive canvas arms. Plain functions, not
  // memos — they don't add to the shell's reactive-primitive budget.
  // Key every Match on `mode().kind === "…"` (stable boolean): a payload-bearing
  // arm whose payload is re-minted still publishes a fresh object (the gate
  // compares payloads by identity), so an object-valued `when` would remount the
  // arm and wipe local state (elapsed baseline on ConnectCanvas #1962;
  // focus/action identity on BootStalledCanvas).
  // Fail loud (not `!`) if the arm is active without its payload — unrepresentable.
  const requireKind = <K extends CanvasMode["kind"], T>(
    kind: K,
    pick: (m: Extract<CanvasMode, { kind: K }>) => T,
    label: string,
  ): T => {
    const m = mode();
    if (m.kind !== kind) {
      throw new Error(
        `canvas Match ${label}: expected kind ${kind}, got ${m.kind}`,
      );
    }
    return pick(m as Extract<CanvasMode, { kind: K }>);
  };
  const downState = () => requireKind("down", (m) => m.down, "down");
  const bootStalledRecovery = () =>
    requireKind("boot-stalled", (m) => m.recovery, "boot-stalled");
  // Warming arm's kaval restart state (undefined while a remote provision
  // narrates off the connection cell) — undefined is a valid payload here.
  const warmingDaemonState = () => {
    const m = mode();
    return m.kind === "warming" ? m.daemonState : undefined;
  };

  return (
    <div
      data-testid="app-root"
      class="relative flex flex-col bg-surface-0 text-fg font-sans"
      style={{
        // `var(--app-h)` is set by useVisualViewportHeight to the visible area
        // in LAYOUT pixels — the soft-keyboard-shrunk height on iOS, the plain
        // window height everywhere else. `100dvh` is the fallback for browsers
        // without VisualViewport (or before mount fires).
        height: "var(--app-h, 100dvh)",
        "padding-top": "env(safe-area-inset-top)",
        "padding-bottom": "env(safe-area-inset-bottom)",
        "padding-left": "env(safe-area-inset-left)",
        "padding-right": "env(safe-area-inset-right)",
      }}
    >
      <Title>{appTitle()}</Title>
      <Show when={themeColor()}>
        {(color) => <Meta name="theme-color" content={color()} />}
      </Show>
      <TransportOverlay />
      <WebcamOverlay />
      <TipBanner />
      <Toaster
        position="bottom-right"
        theme={colorScheme()}
        richColors
        toastOptions={{
          style: {
            color: "var(--color-fg)",
            border: "1px solid var(--color-edge-bright)",
          },
          actionButtonStyle: {
            background: "var(--color-accent)",
            color: "var(--color-surface-1)",
            "font-weight": "600",
            "border-radius": "4px",
            padding: "4px 12px",
          },
        }}
      />
      <CommandPalette
        commands={commands}
        open={commandPalette.open()}
        onOpenChange={commandPalette.onOpenChange}
        initialPath={commandPalette.initialPath()}
      />
      <ShortcutsHelp />
      {/* The ONE host-details panel: every opener (a host tab's pip, its
          agents mark, a machine's name in Settings) drives one key, and the
          panel lives above them all because the chip row they hang off is
          not mounted at every width. */}
      <HostDiagnosticsHost />
      <DiagnosticInfo activeId={store.activeId()} />
      <StateBackupsDialog />
      <AboutDialog />
      <WelcomeDialog install={pwaInstall} />
      <ExportSessionDialog />
      <CloseConfirm
        target={closeConfirmTarget()}
        onCancel={() => {
          closeRequest.drop();
          setCloseConfirmTarget(null);
          requestAnimationFrame(refocusTerminal);
        }}
        onClose={() => {
          closeRequest.drop();
          const target = closeConfirmTarget();
          setCloseConfirmTarget(null);
          // Don't refocus — the natural reactive focus handlers (sub-panel,
          // active terminal) restore focus to the right place after the kill.
          // A sleeping terminal has no PTY to kill: DISCARD its record instead.
          if (!target) return;
          if (sleepingArm(target.meta))
            // `Effect.ignore`: a discard failure is already toasted by
            // `handleDiscard`, and this caller — unlike the worktree-removal
            // path — has nothing that must not happen afterwards.
            runAction(
              "discard terminal",
              crud.handleDiscard(target.id).pipe(Effect.ignore),
            );
          else runAction("close terminal", crud.handleKillWithSubs(target.id));
        }}
        onCloseAndRemove={(worktreeRoot) => {
          closeRequest.drop();
          const target = closeConfirmTarget();
          setCloseConfirmTarget(null);
          if (target)
            runAction(
              "close terminal and remove worktree",
              worktree.handleKillWorktree(target.id, worktreeRoot),
            );
        }}
      />
      {/* Desktop chrome — docked top bar carrying identity and global
       *  controls. The workspace switcher retired in favor of the
       *  dock's mega level (#903). The touch layouts have their own
       *  pull-down sheet (see MobileTileView) and do not render this
       *  band. */}
      <Show when={isDesktop()}>
        <ChromeBar
          status={wsStatus()}
          onOpenPalette={() => commandPalette.openDialog()}
        />
      </Show>
      {/* Touch chrome — the pull-down handle + chrome sheet (global controls +
       *  the host row), the mobile analog of the desktop ChromeBar. Rendered
       *  HERE, a sibling above the canvas `<Switch>`, so the host row stays
       *  reachable in EVERY canvas mode — including while a host is
       *  connecting/warming or down, which replace the workspace tile view with
       *  a full-screen status canvas. (It used to live inside MobileTileView,
       *  so switching to a not-yet-connected host stranded the user with no way
       *  to switch back.) */}
      <Show when={!isDesktop()}>
        <MobilePullChrome
          status={wsStatus()}
          appTitle={appTitle()}
          onOpenPalette={() => commandPalette.openDialog()}
        />
      </Show>
      {/* relative: anchor for overlay panels.
       *  --active-terminal-{bg,fg} published here so child components
       *  can read them via CSS without prop drilling. The fg lets sub-
       *  components re-tune text tiers against the terminal theme.
       *  --canvas-hue is the ACTIVE host's identity hue, published on this
       *  ONE wrapper that spans every canvas surface (empty · populated ·
       *  connecting · degraded · host-down) so the `.canvas-grid-bg` floor
       *  in ALL of them picks it up by inheritance and re-tints reactively
       *  the instant `activeHost` changes — no per-surface wiring. */}
      <div
        class="relative flex flex-1 min-h-0"
        style={{
          "--active-terminal-bg":
            activeTheme().background ?? "var(--color-surface-1)",
          "--active-terminal-fg": activeTheme().foreground ?? "var(--color-fg)",
          "--canvas-hue": hostHue(activeHost()),
        }}
      >
        {/* Exactly one canvas surface, chosen by `canvasMode` — a total,
            exclusive partition whose arm ORDER is the precedence (down beats
            empty per #1034; warming beats empty per F3). The decision lives in
            `useCanvasMode`; only the per-surface layout stays here.

            `<Switch>`, NOT a ts-pattern `match(mode())`, is load-bearing: the
            `mode` memo publishes a FRESH `CanvasMode` object whenever the decision
            or a payload moves (the `sameCanvasMode` gate only holds frames that are
            equal arm AND identical payload), so a `{match(mode())…}` JSX
            expression re-runs and RE-CREATES the matched subtree on every such
            tick — remounting `TerminalCanvas`/`TerminalContent`, which makes
            Corvu re-fire `onCollapse` and silently collapses a just-opened
            sub-panel (the whole `sub-terminal.feature` regressed this way).
            `<Match when={mode().kind === "…"}>` keys on a STABLE boolean, so the
            arm persists while the kind is unchanged and only inner props update
            fine-grainedly. Keep this as `<Switch>`. */}
        <Switch>
          <Match when={mode().kind === "connecting"}>
            {/* Neutral connecting state until BOTH the session cell AND the daemon-status
                stream have produced their first value. Funnels through `ConnectCanvas` (the
                ONE not-yet-connected renderer) with no `daemonState` — so it shows the SAME
                "Connecting to <host>…" copy as the `warming` overlay's gap/probing case, and a
                routing flap between the two modes produces identical pixels (no flicker). */}
            <ConnectCanvas daemonState={undefined} />
          </Match>
          <Match when={mode().kind === "down"}>
            {/* Boolean kind key — same thrash rule as warming (#1962). Payload via
                accessors (not object-valued `when`, which remounts ~1 Hz). Kind
                narrows: when this arm is active the payload is defined. */}
            <DegradedCanvas down={downState()} />
          </Match>
          <Match when={mode().kind === "host-failed"}>
            {/* The ACTIVE host's map-membership entry failed (ssh/contract fault,
                cause-typed) — distinct from `down` (a connected host's dead kaval).
                Its own surface: cause-typed copy + [Switch to local], no Retry. */}
            <HostDownCanvas />
          </Match>
          <Match when={mode().kind === "boot-stalled"}>
            {/* #1763 + #1908 D2: a boot overlay held past its per-host ceiling, rendered off the
                resolver's honest {@link BootStalledRecovery} verdict — a warming-remote campaign
                the server connector still owns (non-terminal copy, [Retry connection] → recheck())
                vs a genuinely client-side leg ([Reload]). A hung LOCAL kaval takes the down/dead
                arm above instead (byte-identical #1713). Boolean kind key so focus/action
                identity on BootStalledCanvas survives monotonic mode() thrash. */}
            <BootStalledCanvas recovery={bootStalledRecovery()} />
          </Match>
          <Match when={mode().kind === "warming"}>
            {/* The host binding is coming up. `ConnectCanvas` narrates a REMOTE cold
                provision off the connection cell (probing → provisioning, live log tail +
                elapsed) instead of a mute "Connecting…"; a kaval-restart warming
                (daemonState defined) keeps the neutral label.
                Key on the STABLE boolean `kind === "warming"` — NOT a mode object.
                `mode()` is a fresh object every getMonotonicNow tick (boot-deadline
                accrual); an object-keyed Match remounted ConnectCanvas every second,
                wiping its elapsed baseline so the timer only jumped when a log frame
                arrived (#1962). Boolean `when` keeps the arm mounted while kind holds. */}
            <ConnectCanvas daemonState={warmingDaemonState()} />
          </Match>
          <Match when={mode().kind === "empty"}>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the zero-terminal canvas surface is the same pointer-driven canvas widget as TerminalCanvas (which lives in biome's spatial-mouse-canvas a11y override) — double-click-to-create's keyboard equivalent is the ⌘K/⌘T palette it opens, so role/tabIndex/fake onKeyDown would claim a11y it doesn't deliver. Scoped inline because App.tsx is the composition root, not a dedicated canvas file that warrants a file-wide override. */}
            <div
              data-testid="canvas-container"
              class="relative flex-1 min-h-0 canvas-grid-bg"
              // Double-click the bare welcome surface to open the "New terminal"
              // flow — the SAME `onCreate` the populated canvas (TerminalCanvas)
              // and the dock's `+` reach, so the affordance is identical at zero
              // terminals or many. Guarded to the background
              // (`target === currentTarget`): EmptyState centers its card under a
              // `pointer-events-none` wrapper (the contract lives there), so a
              // bare-area double-click targets THIS container, while one on the
              // card or the dock targets that element instead and is left alone.
              onDblClick={(e) => {
                if (e.target === e.currentTarget) dockPalette.onCreate();
              }}
            >
              {/* The Dock stays mounted at zero terminals (desktop only) so its
               *  `+` new-terminal button is the always-reachable mouse path to
               *  the first terminal — the welcome card advertises ⌘⏎ but carries
               *  no clickable affordance (#1202). The empty Dock is just its
               *  header; the `relative` parent anchors its tiled-posture float
               *  (`top-16 left-4`), the only posture reachable at zero tiles.
               *  The touch layouts mount no tile view (and so no pull-down nav)
               *  at zero terminals — `EmptyState`'s own `onCreate` button is
               *  their tappable path to the first terminal instead. */}
              <Show when={isDesktop()}>
                <Dock {...dockPalette} />
              </Show>
              <EmptyState
                install={pwaInstall}
                savedSession={session.savedSession() ?? undefined}
                isRestoring={session.isRestoring()}
                isForfeiting={session.isForfeiting()}
                onRestore={(opts) =>
                  runAction(
                    "restore session",
                    session.handleRestoreSession(opts),
                  )
                }
                onForfeit={() =>
                  runAction("start fresh", session.handleForfeitSession())
                }
                onCreate={dockPalette.onCreate}
              />
            </div>
          </Match>
          <Match when={mode().kind === "workspace"}>
            <WorkspaceTerminals
              ids={isDesktop() ? tileStore.tileIds() : orderedIds()}
              renderBody={renderTerminalBody}
            >
              {(outlet) => (
                <Switch>
                  <Match when={!isDesktop()}>
                    <RightPanelDrawer
                      terminalId={store.focused().id}
                      meta={store.focused().meta}
                      tileId={store.active().id}
                      themeName={activeThemeName()}
                      onThemeClick={() => commandPalette.openGroup("Set theme")}
                      contentClass={
                        layoutMode() === "phone" ? "flex-col" : undefined
                      }
                    >
                      {/* The touch shell's answer to "is this view in
                       *  front?" — the same accessor the canvas is given
                       *  below, so a tile under the Conductor states no size
                       *  on any layout. */}
                      <Shown value={canvasShown}>
                        <CompactTileView
                          compact={layoutMode() === "compact"}
                          orderedIds={orderedIds()}
                          renderBody={outlet}
                          bottomBar={<MobileKeyBar />}
                        />
                      </Shown>
                    </RightPanelDrawer>
                  </Match>
                  <Match when={isDesktop()}>
                    {/*
                   Desktop host: horizontal `@corvu-next/resizable` split between
                   the canvas and the right panel. `sizes=[1, 0]` collapses
                   the panel to zero width while keeping it mounted — this
                   preserves `CodeTab`'s selectedPath signal and Pierre's
                   tree expansion across collapse round-trips (#818).
                  
                   **This container is expected to span the full viewport
                   width** — the Dock floats `position: absolute` over the
                   canvas in tiled mode rather than reflowing alongside it.
                   `ChromeBar` leans on this invariant for its
                   `right: panelSize * 100vw` offset; treating the Corvu
                   fraction as a viewport-width fraction only works while
                   the assumption holds. If a sibling ever shrinks this
                   container, the ChromeBar offset must move to a measured
                   pixel value or a host-published CSS custom property.
                  
                   `startIntersection={false}` on the handle opts out of
                   Corvu's module-level handle-pairing registry, which pairs
                   handles of differing orientation whose rects touch. Without the
                   opt-out, this outer horizontal handle pairs with
                   `CodeTab`'s inner vertical handle (their rects touch at
                   the corner) and clicks near the corner land on the
                   wrong handle. `CodeTab` defends from the inner side
                   with the same opt-out — both sides need it.
                */}
                    <Resizable
                      orientation="horizontal"
                      sizes={rightPanelSizes()}
                      onSizesChange={(sizes) => {
                        // `MIN_PANEL_SIZE = 0.05` inside `setPanelSize` drops
                        // the collapsed `sizes[1] = 0` case so `preferences.size`
                        // never persists as zero (which would re-expand into an
                        // ungrabbable zero-width panel).
                        const s = twoPanelSplit(sizes);
                        if (s) rightPanel.setPanelSize(s[1]);
                      }}
                      class="flex-1 min-h-0 overflow-hidden"
                    >
                      <Resizable.Panel
                        as="div"
                        class="min-w-0 min-h-0 flex"
                        minSize={0.3}
                      >
                        {/* IS ANYBODY LOOKING AT THE CANVAS? The Conductor
                         *  COVERS the workspace instead of replacing it
                         *  (below), so the canvas stays mounted with its
                         *  camera, its dock and every tile exactly as they
                         *  were — and every piece of work under it asks this
                         *  one accessor before spending anything
                         *  (`ui/shown.ts`). For a tile that means its pane's
                         *  attach: reading the conversation for a minute
                         *  stops the output of the terminals behind it.
                         *  Provided at each shell's consumer — this one and
                         *  the touch shell above; a third one (the dock, the
                         *  inspector) moves it up to the Switch. */}
                        <Shown value={canvasShown}>
                          <TerminalCanvas
                            tileIds={tileStore.tileIds()}
                            getLayout={tileStore.getLayout}
                            planLayoutChange={tileStore.planSetLayout}
                            onAutoArrange={arrange.handleCanvasAutoArrange}
                            onSelect={tileStore.setActiveSilently}
                            onClose={(id) => closeTerminal(id)}
                            {...dockPalette}
                            renderTileTitle={(id) => (
                              <TerminalMeta
                                terminalId={id}
                                info={store.getDisplayInfo(id)}
                                meta={store.getMetadata(id)}
                                unread={store.isUnread(id)}
                                onOpenIntent={() =>
                                  intentEditor.openTerminal(id)
                                }
                              />
                            )}
                            renderTileTitleActions={(id) => (
                              <TileTitleActions id={id} host={activeHost()} />
                            )}
                            renderTileBar={(id) => <TileTip id={id} />}
                            renderTileBody={outlet}
                          />
                        </Shown>
                      </Resizable.Panel>
                      <Show when={!rightPanel.collapsed()}>
                        <Resizable.Handle
                          data-testid="right-panel-handle"
                          startIntersection={false}
                          // `Z_HANDLE_OUTER` lifts the ::before pseudo above
                          // the canvas tile (`Z_CANVAS_TILE_ACTIVE`). The
                          // handle's ::before extends 4px left into the
                          // canvas area (`before:-left-1 before:w-2`); without
                          // the explicit z-index the tile paints over that
                          // half of the hit zone wherever its right edge
                          // meets or passes the right-panel boundary, killing
                          // both the visual hover indicator and the pointer
                          // target. See `ui/stackLayers.ts` for the full
                          // layering contract.
                          class={RESIZE_HANDLE_CLASS.horizontal}
                          style={{ "z-index": Z_HANDLE_OUTER }}
                          aria-label="Resize inspector panel"
                        />
                      </Show>
                      <Resizable.Panel
                        as="div"
                        class={[
                          "min-w-0 min-h-0 overflow-hidden",
                          { "border-l border-edge": !rightPanel.collapsed() },
                        ]}
                        minSize={0.1}
                      >
                        <RightPanel
                          terminalId={store.focused().id}
                          meta={store.focused().meta}
                          tileId={store.active().id}
                          onToggle={rightPanel.togglePanel}
                          themeName={activeThemeName()}
                          onThemeClick={() =>
                            commandPalette.openGroup("Set theme")
                          }
                          visible={!rightPanel.collapsed()}
                        />
                      </Resizable.Panel>
                    </Resizable>
                  </Match>
                </Switch>
              )}
            </WorkspaceTerminals>
          </Match>
        </Switch>
        {/* THE CONDUCTOR, when its tab is the selected one: the conversation
         *  fills everything below the chrome — no dock, no canvas, no peek, no
         *  inspector. It covers the workspace rather than replacing it in the
         *  `<Switch>` above, and that is load-bearing: a person reading the
         *  chat for a minute must not pay an xterm teardown, a stream re-attach
         *  and a dock rebuild for the round trip back to their terminals.
         *  Everything underneath stays mounted, attached and exactly as they
         *  left it.
         *
         *  AND SO DOES THE CONVERSATION. The pane is mounted on the FIRST
         *  visit (`conductorEverSelected`, a latch) and then retained: leaving
         *  for a host tab changes its VISIBILITY, never its existence. A
         *  `<Show when={conductorMode()}>` here destroyed the pane on every
         *  switch and built a new one on the way back, which threw away
         *  everything the person had opened in it — the watched panel, each
         *  Look, the open folds and failure lines, where they had scrolled to,
         *  and a half-typed message. Retaining it is the fix at the cause; no
         *  amount of hoisting individual signals out of the pane is
         *  (`/solidjs`, "Preserve views and identity").
         *
         *  It hides as every kept view does (`RetainedHost`), on an
         *  out-of-flow, explicitly sized host (`absolute inset-0`): the host
         *  keeps its geometry, so coming back does not re-lay-out a column of
         *  cards that had been given no size, and a hidden full-window layer
         *  takes no press meant for the canvas under it.
         *
         *  Hidden is not the same as asleep, and the pane is told which:
         *  `Shown` carries the one accessor every piece of work in the
         *  subtree asks before doing anything — Look's reads, the second
         *  hand, the `Escape` handler, the follow-the-end scroll, the header's
         *  popovers (`ui/shown.ts`, the same context the right panel's tabs
         *  provide for theirs).
         *
         *  ONE mount for every layout. On a phone it is the same full-height
         *  layer under the pull handle — not a sheet over the page — so it owns
         *  the screen inside the root's safe-area padding, and the handle above
         *  it opens the chrome sheet (the phone's tab row) exactly as it does
         *  from a host.
         *
         *  `z-[45]` sits above everything the canvas wrapper holds — the
         *  floating dock (`z-30`) and a maximized tile (`z-40`) — and below
         *  the chrome (`z-50`) that carries the tab you leave by. */}
        <Show when={conductorEverSelected()}>
          <RetainedHost shown={conductorMode()} class="absolute inset-0 z-[45]">
            <Shown value={conductorMode}>
              <ConductorPane class="absolute inset-0" />
            </Shown>
          </RetainedHost>
        </Show>
      </div>
      <IntentEditorDialog
        open={intentEditor.open()}
        title={intentEditor.title()}
        value={intentEditor.value()}
        allowClear={intentEditor.allowClear()}
        onOpenChange={intentEditor.onOpenChange}
        onSave={intentEditor.save}
        onClear={intentEditor.clear}
      />
    </div>
  );
};

export default App;

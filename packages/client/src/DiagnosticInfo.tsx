/** Diagnostic Info — runtime state dump for support tickets and
 *  self-diagnosis. Opened from command palette → Debug → Diagnostic
 *  info. Content split into `<DiagnosticInfoContent/>` so a future
 *  always-visible dev inspector can reuse it without the modal chrome. */

import { runAction, type UiAction } from "./runAction";
import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import Dialog from "@corvu-next/dialog";
import { encodeHostKey } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { type Component, createMemo, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import { useSurfaceApp } from "@kolu/surface-app/solid";
import type { KoluBuildInfo } from "kolu-common/surface";
import {
  type AttentionDiagnostic,
  attentionDiagnostic,
} from "./attention/attentionDiagnostics";
import CopyDiagnosticsButton from "./CopyDiagnosticsButton";
import WireDiagnosticsSection from "./WireDiagnosticsSection";
import PadiDiagnosticsSection, {
  createPadiDiagnosticsFetch,
} from "./PadiDiagnosticsSection";
import { frameClassOf, hostActiveIds } from "@kolu/padi-client/attention";
import { bindStatePip } from "@kolu/solid-dockrow/rowValues";
import { hostFrame } from "./attention/attentionMarks";
import { useAttentionFacts } from "./attention/useAttentionFacts";
import { serverProcessId, wsStatus } from "./rpc/rpc";
import { useTerminalStore } from "./terminal/useTerminalStore";
import { activeHost } from "./wire";
import { PAINT_STALL_WARN_MS } from "@kolu/xterm-kit/solid";
import { getTerminalRefs } from "./terminal/terminalRefs";
import { getDiagnostics } from "./terminal/useTerminalDiagnostics";
import { webglLifecycleSnapshot } from "./terminal/webglTracker";
import { writeTextToClipboard } from "@kolu/solid-logtail";
import { createDisclosure } from "./ui/createDisclosure";
import DocLink from "./ui/DocLink";
import ModalDialog from "./ui/ModalDialog";
import { formatSize, readJsHeap, sameJsHeap } from "./ui/memory";
import Row from "./ui/Row";
import Section from "./ui/Section";
import { surface } from "./ui/Surface";
import {
  kavalMemoryDisplay,
  padiMemoryDisplay,
  serverRssBytes,
} from "./ui/useMemoryUsage";
import { layoutMode } from "./useMobile";
import { foldEach } from "@kolu/surface/solid";

/** A per-process RSS display projected for the JSON snapshot — the byte figure
 *  when a live process answered, `"error"` when a believed-up process's read
 *  failed, or `null` (nothing to measure). Keeps a failed read distinct from
 *  no-data so the snapshot never conflates the two. */
function rssFigure(
  d: { kind: "ok"; rssBytes: number } | { kind: "error" } | null,
): number | "error" | null {
  return d === null ? null : d.kind === "ok" ? d.rssBytes : "error";
}

/** WebGL2 support detection creates a throwaway canvas + WebGL context
 *  that lingers on a detached node until GC. Compute once at module load
 *  so re-opening this dialog doesn't burn one context per open — the exact
 *  zombie-context pattern this dialog exists to diagnose (#591). */
const WEBGL2_SUPPORTED = (() => {
  const canvas = document.createElement("canvas");
  return !!canvas.getContext("webgl2");
})();

/** One-shot browser facts read at first render. Stable for the session,
 *  so no reactive source needed — keeps this module's dependency surface
 *  small. */
function browserFacts() {
  return {
    userAgent: navigator.userAgent,
    webgl2Supported: WEBGL2_SUPPORTED,
    crossOriginIsolated: self.crossOriginIsolated,
    devicePixelRatio: window.devicePixelRatio,
    xtermVersion: __XTERM_VERSION__,
  };
}

const DiagnosticInfoContent: Component<{ activeId: TerminalId | null }> = (
  props,
) => {
  const browser = browserFacts();
  const store = useTerminalStore();
  const facts = useAttentionFacts();
  // The server's build identity, off the cell the provider already subscribes —
  // read here and handed down, so the snapshot builder opens no subscription of
  // its own (it promises to make no network call).
  const pwa = useSurfaceApp<KoluBuildInfo>();
  // padi's own diagnostics for the active host — asked once as the dialog
  // opens, and again on the section's Refresh. The dump below carries the
  // same answer, with its fetch state, so a bug report has it.
  const padiDiagnostics = createPadiDiagnosticsFetch();

  /** The active host, encoded — read once for every row of the fold below. */
  const encHost = createMemo(() => encodeHostKey(activeHost()), {
    name: "diagnostics.encHost",
  });

  /** ONE ROW PER PANE: its paint inputs beside the verdict the counts came
   *  from. A row reads the pane's metadata slot and its projection, the
   *  attention value, and the dozen leaves the pip binder and the diagnostic
   *  fold narrow on — twelve to fifteen sources per pane, which on ONE memo
   *  passed Solid's `WIDE_SCOPE_DEPS` judge at the smallest N anywhere in the
   *  client (`dev/skills/kolu-client/SKILL.md` owns the threshold). Folded a
   *  row at a time, each pane's reads are that pane's row alone. */
  const attentionRows = foldEach(
    "diagnostics.attentionRows",
    store.terminalIds,
    (id): AttentionDiagnostic | undefined => {
      const meta = store.getMetadata(id);
      if (!meta) return undefined;
      // Bind through the REAL binder, off the REAL attention value, rather
      // than re-deriving either here — a diagnostic that re-spells the rule it
      // is diagnosing can drift from it and quietly report the wrong thing.
      const attention = facts.attentionOf(encHost(), id);
      const pip = bindStatePip({ meta, attention, unread: false });
      // `attentionClass` on the row IS padi's own verdict for this terminal —
      // it is read straight back off the mirrored frame's id lists. A blank
      // `agentState` beside a class of `working` is a client/server SYNC gap;
      // both blank while the title spins is a DETECTION gap. The pair is what
      // tells them apart. (This used to carry four `padiSaysX` booleans beside
      // it, each an `includes()` scan of the SAME frame the class came off, so
      // each was `attentionClass === "X"` re-derived — a second source in name
      // only, which could never have disagreed and so could never have caught
      // anything.)
      return attentionDiagnostic({
        id,
        meta,
        glyph: pip.glyph,
        pipVariant: pip.variant,
        motion: pip.motion,
        shellLive: pip.shellLive,
        attention,
      });
    },
  );

  /** The attention snapshot — every terminal's paint inputs beside the counts'
   *  inputs, plus this host's mirrored urgency frame, so a "why does the tab
   *  say 2 when I see 3 working" report carries its own diagnosis. The two
   *  sides are captured from the SAME render, so a disagreement in the dump is
   *  a real disagreement and not two reads a second apart. */
  const attention = createMemo(
    () => {
      const host = encHost();
      const urgency = hostFrame(host);
      const terminals = attentionRows();
      // Terminals padi COUNTS that this list never even examined. The client
      // enumerates top-level terminals; padi's urgency folds every terminal
      // record, INCLUDING split children — so an agent working in a split is
      // counted by the host tab and has no row here at all. Without this the
      // section cheerfully reports "paint and counts agree on every terminal"
      // while an entire working agent is missing from its own audit (that false
      // green is exactly how a 4-vs-3 mismatch reached a user).
      //
      // It folds through `hostActiveIds` — the very function the `active` count
      // beside it folds through — rather than hand-unioning class lists. Doing
      // that by hand reproduced the membership rule (and got it wrong): the hand
      // union ignored `liveIds`, so a PRINTING agentless split, which IS in
      // `hostActiveIds` and IS in the count, never landed here, and the section
      // printed a green "paint and counts agree" over exactly the case it exists
      // to catch. One population, one fold.
      const seen = new Set(terminals.map((t) => t.id));
      const uncounted = hostActiveIds(urgency)
        .filter((id: TerminalId) => !seen.has(id))
        .map((id: TerminalId) => ({ id, as: frameClassOf(urgency, id) }));
      return {
        host,
        hostLive: urgency.live,
        counts: {
          // The tab renders ACTIVE (working + lingering + printing shells), so
          // the dump must show the number the tab shows, not a leg of it.
          active: hostActiveIds(urgency).length,
          working: urgency.byClass.working.length,
          lingering: urgency.byClass.linger.length,
          asking: urgency.byClass.asking.length,
        },
        // A terminal this list can't see is a disagreement too — the count says
        // it exists and every visible surface says it doesn't.
        disagreements:
          terminals.filter((t) => t.disagreement !== null).length +
          uncounted.length,
        uncounted,
        terminals,
      };
    },
    { name: "diagnostics.attention" },
  );

  const snapshot = createMemo(
    () => {
      const webgl = webglLifecycleSnapshot();
      return {
        browser,
        session: {
          layout: layoutMode(),
          wsStatus: wsStatus(),
          serverProcessId: serverProcessId(),
          activeId: props.activeId,
          terminalCount: getDiagnostics().length,
          jsHeap: readJsHeap(),
          // The three server-side processes' RSS, off the `processMemory` cell (the
          // same source the rail reads). `serverRss` is always a real figure (the
          // server measures itself); `padiRss`/`kavalRss` are the honest three-way —
          // the byte figure when the process answered, `"error"` when a believed-up
          // process's read failed, or `null` (nothing to measure) — so the snapshot
          // never conflates a failed read with no-data. padi owns kaval now, so its
          // RSS rides padi's readout, folded into this cell server-side.
          serverRss: serverRssBytes() ?? null,
          padiRss: rssFigure(padiMemoryDisplay()),
          kavalRss: rssFigure(kavalMemoryDisplay()),
          domNodes: document.getElementsByTagName("*").length,
          canvases: webgl.totalDomCanvases,
          // Page-attention state AT SNAPSHOT TIME. The parked-rAF freeze
          // signature is visibility "visible" + hidden false + hasFocus FALSE
          // (window occluded by app-switch — see renderRecovery.ts). Captured
          // here, not per-terminal, since it's a whole-document fact.
          page: {
            visibility: document.visibilityState,
            hidden: document.hidden,
            hasFocus: document.hasFocus(),
          },
        },
        terminals: getDiagnostics().map((d) => {
          const refs = getTerminalRefs(d.id);
          const bufferLen = refs?.xterm.buffer.active.length ?? null;
          return {
            id: d.id,
            // What the terminal IS — the grid the bytes in its buffer are laid
            // out for, which moves only when the pty says its mirror did.
            cols: d.term.cols,
            rows: d.term.rows,
            // What this pane's BOX wants, and has asked the pty for. The two
            // differ for a settle window plus a round trip after a box change;
            // stuck apart means the pane's publish is not reaching the pty. Null
            // is "never measured", which is also "no attach stream has opened".
            wantedCols: d.wanted?.cols ?? null,
            wantedRows: d.wanted?.rows ?? null,
            measured: d.wanted !== null,
            renderer: d.renderer,
            bufferLen,
            scrollback: bufferLen !== null ? bufferLen - d.term.rows : null,
            atlas: refs?.probes.webglAtlas() ?? null,
            bufferBytes: refs?.probes.bufferBytes() ?? null,
            scrollLock: d.scrollLock,
            // Full transition ring for the JSON dump — the live row above only
            // shows the latest one (#1272 field diagnosis).
            scrollLockEvents: refs?.probes.scrollLockEvents() ?? [],
            // Render-pipeline state — climbing msSinceLastPaint with
            // debouncerPending=true while bufferBytes grows is the parked-rAF
            // freeze; debouncerPending=false with a stale paint means refreshRows
            // was never called (a kolu write-path/routing bug instead).
            render: {
              msSinceLastPaint: refs?.probes.msSinceLastPaint() ?? null,
              debouncerPending: refs?.probes.renderDebouncerPending() ?? null,
              isPaused: refs?.probes.isPaused() ?? null,
              syncOutput: refs?.probes.synchronizedOutput() ?? null,
            },
          };
        }),
        attention: attention(),
        webgl,
        padi: padiDiagnostics.state(),
      };
    },
    { name: "diagnostics.snapshot" },
  );

  /** The heap row's value, gated on the three figures: the dump memo mints a
   *  fresh readout on every recompute, so the row's `<Show>` was re-published
   *  for a heap that had not moved. */
  const jsHeap = createMemo(() => snapshot().session.jsHeap, {
    equals: sameJsHeap,
  });

  function copyJson(): UiAction {
    return Effect.suspend(() =>
      writeTextToClipboard(JSON.stringify(snapshot(), null, 2)),
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => toast.success("Diagnostic info copied")),
      ),
      Effect.catch((err) =>
        Effect.sync(() => {
          console.error("Failed to copy diagnostic info:", err);
          toast.error(
            `Failed to copy diagnostic info: ${toError(err).message}`,
          );
        }),
      ),
    );
  }

  const chrome = surface({ portalled: true });

  return (
    <div
      class={`${chrome.class} overflow-hidden flex flex-col max-h-[80vh]`}
      style={chrome.style}
    >
      <div class="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-edge shrink-0">
        <Dialog.Label class="font-semibold text-fg text-sm">
          Diagnostic info
        </Dialog.Label>
        <div class="flex items-center gap-2">
          <DocLink
            slug="troubleshooting"
            class="text-[11px] text-accent hover:underline"
            data-testid="diagnostic-docs"
          >
            Docs →
          </DocLink>
          {/* The wire's own account of itself, as plain text (kolu#2101 J2) —
              beside, not instead of, the JSON dump: the JSON is the whole
              runtime state, this is the block that proves a wire incident. */}
          <CopyDiagnosticsButton serverBuild={pwa.server()} />
          <button
            type="button"
            onClick={() => runAction("copy diagnostic info", copyJson())}
            class="text-[11px] px-2 py-0.5 rounded bg-surface-2 hover:bg-surface-3 text-fg-2 hover:text-fg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          >
            Copy JSON
          </button>
        </div>
      </div>

      <div class="overflow-y-auto">
        <Section title="Browser">
          <div class="space-y-0.5">
            <Row label="WebGL 2">
              <span class={browser.webgl2Supported ? "text-ok" : "text-danger"}>
                {browser.webgl2Supported ? "available" : "unavailable"}
              </span>
            </Row>
            <Row label="DPR">
              <span class="font-mono text-fg-3">
                {browser.devicePixelRatio}
              </span>
            </Row>
            <Row label="xterm.js">
              <span class="font-mono text-fg-3">{browser.xtermVersion}</span>
            </Row>
            <Row label="UA">
              <span class="font-mono text-fg-3 break-all">
                {browser.userAgent}
              </span>
            </Row>
          </div>
        </Section>

        <Section title="Session">
          <div class="space-y-0.5">
            <Row label="Layout">
              <span class="text-fg">{layoutMode()}</span>
            </Row>
            <Row label="WS" variant="badge">
              {wsStatus()}
            </Row>
            <Show when={serverProcessId()}>
              {(pid) => (
                <Row label="Server">
                  <span class="font-mono text-fg-3">{pid().slice(0, 8)}</span>
                </Row>
              )}
            </Show>
            <Row label="Active">
              <span class="font-mono text-fg-3">
                {props.activeId ? props.activeId.slice(0, 8) : "—"}
              </span>
            </Row>
            <Row label="Count">
              <span class="font-mono text-fg">{getDiagnostics().length}</span>
            </Row>
            <Show when={jsHeap()}>
              {(heap) => (
                <Row label="JS heap">
                  <span class="font-mono text-fg">
                    {heap().usedMiB} / {heap().totalMiB} MiB
                    <span class="text-fg-3/70">
                      {" "}
                      (limit {heap().limitMiB} MiB)
                    </span>
                  </span>
                </Row>
              )}
            </Show>
            <Show when={snapshot().session.serverRss}>
              {(rss) => (
                <Row label="Server RSS">
                  <span class="font-mono text-fg">{formatSize(rss())}</span>
                </Row>
              )}
            </Show>
            <Show when={snapshot().session.padiRss !== null}>
              <Row label="padi RSS">
                <span class="font-mono text-fg">
                  {(() => {
                    const rss = snapshot().session.padiRss;
                    return rss === "error"
                      ? "poll failed"
                      : formatSize(rss as number);
                  })()}
                </span>
              </Row>
            </Show>
            <Show when={snapshot().session.kavalRss !== null}>
              <Row label="kaval RSS">
                <span class="font-mono text-fg">
                  {(() => {
                    const rss = snapshot().session.kavalRss;
                    return rss === "error"
                      ? "poll failed"
                      : formatSize(rss as number);
                  })()}
                </span>
              </Row>
            </Show>
            <Row label="DOM">
              <span class="font-mono text-fg">
                {snapshot().session.domNodes}
              </span>
            </Row>
            <Row label="Canvases">
              <span class="font-mono text-fg">
                {snapshot().session.canvases}
              </span>
            </Row>
            <Row label="COI">
              <span
                class={browser.crossOriginIsolated ? "text-ok" : "text-fg-3"}
              >
                {browser.crossOriginIsolated ? "yes" : "no"}
              </span>
            </Row>
            <Row label="Page">
              {(() => {
                const p = snapshot().session.page;
                // visible + no focus = window occluded by app-switch: the
                // condition that parks xterm's rAF and freezes paints.
                const occluded = !p.hidden && !p.hasFocus;
                return (
                  <span
                    class={[
                      "font-mono",
                      occluded ? "text-danger" : "text-fg-3",
                    ]}
                  >
                    {p.visibility} · focus:{p.hasFocus ? "yes" : "no"}
                    {occluded ? " (occluded)" : ""}
                  </span>
                );
              })()}
            </Row>
          </div>
        </Section>

        {/* Attention — the paint inputs beside the count inputs. A row turns
         *  red when the two disagree, which is the bug this section exists to
         *  make self-reporting rather than pixel-forensic. */}
        <Section title="Attention">
          <div class="text-[11px] font-mono space-y-1">
            {/* The visible line a user copies into a bug report must show the
             *  number the TAB shows — it read `working`, a leg of it, which is
             *  the "tab says 2, I see 3" confusion reproduced inside the tool
             *  built to resolve it. Legs stay, in parentheses. */}
            <Row label="host counts">
              <span class="tabular-nums">
                {attention().counts.active} active ({attention().counts.working}{" "}
                working · {attention().counts.lingering} lingering) ·{" "}
                {attention().counts.asking} awaiting
                {attention().hostLive ? "" : " (host not live)"}
              </span>
            </Row>
            <Show
              when={attention().disagreements > 0}
              fallback={
                <div class="text-[10px] text-fg-3/60 italic">
                  paint and counts agree on every terminal this list can see
                </div>
              }
            >
              <div class="text-[10px] text-danger font-semibold">
                {attention().disagreements} disagreement(s) — details below
              </div>
            </Show>
            {/* Counted-but-invisible: the host tab includes these, no row in
             *  this list (or the dock) does. A split child running an agent is
             *  the known case. */}
            <For each={attention().uncounted}>
              {(u) => (
                <div class="border-l-2 border-danger pl-2 text-[10px] text-danger">
                  {u.id.slice(0, 8)} — padi counts this as{" "}
                  <span class="font-semibold">{u.as}</span>, but it has no row
                  here: the host count includes a terminal no visible surface
                  shows (a split child holds its own agent).
                </div>
              )}
            </For>
            <For each={attention().terminals}>
              {(t) => (
                <div
                  class={[
                    "space-y-0.5 border-l-2 pl-2",
                    {
                      "border-danger": t.disagreement !== null,
                      "border-edge/40": t.disagreement === null,
                    },
                  ]}
                >
                  <div class="grid grid-cols-[9ch_1fr_auto] items-baseline gap-3">
                    <span class="text-fg-3/70">{t.id.slice(0, 8)}</span>
                    <span class="text-fg-2 truncate">{t.label}</span>
                    <span class="text-[10px] text-fg-3/70">
                      {t.agentKind ?? "no-agent"}/{t.agentState ?? "—"}
                    </span>
                  </div>
                  <div class="pl-[9ch] text-[10px] text-fg-3/80 tabular-nums">
                    pip={t.pipVariant}
                    {t.shellLive ? "+shellLive" : ""} glyph={t.glyph} live=
                    {String(t.isLive)} fin={String(t.isFinished)} busy=
                    {String(t.paintsBusy)} counted={String(t.countedActive)}
                    {t.spinnerInTitle ? " spinner=YES" : ""} padi=
                    {t.attentionClass}
                  </div>
                  <Show when={t.disagreement}>
                    {(msg) => (
                      <div class="pl-[9ch] text-[10px] text-danger">
                        {msg()}
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Section>

        <Section title="Terminals">
          <Show
            when={snapshot().terminals.length > 0}
            fallback={
              <div class="text-[11px] text-fg-3/60 italic">No terminals</div>
            }
          >
            <div class="space-y-1">
              <For each={snapshot().terminals}>
                {(d) => (
                  <div class="text-[11px] font-mono space-y-0.5">
                    <div class="grid grid-cols-[9ch_8ch_1fr_auto] items-baseline gap-3">
                      <span class="text-fg-3/70">{d.id.slice(0, 8)}</span>
                      <span class="text-fg-2 tabular-nums">
                        {d.cols}×{d.rows}
                      </span>
                      <span
                        class={
                          d.renderer === "webgl" ? "text-accent" : "text-fg-2"
                        }
                      >
                        {d.renderer}
                      </span>
                      <Show when={props.activeId === d.id}>
                        <span class="text-[10px] text-fg-3/70">active</span>
                      </Show>
                    </div>
                    <Show when={d.scrollLock.locked || d.scrollLock.lastEvent}>
                      <div class="pl-[9ch] text-[10px] tabular-nums">
                        <span
                          class={
                            d.scrollLock.locked
                              ? "text-danger font-semibold"
                              : "text-fg-3/60"
                          }
                        >
                          lock:{" "}
                          {d.scrollLock.locked
                            ? `engaged · ${d.scrollLock.pendingChunks} chunks held`
                            : "released"}
                        </span>
                        <Show when={d.scrollLock.lastEvent}>
                          {(ev) => (
                            <span class="text-fg-3/60">
                              {" "}
                              · last: {ev().kind}
                              {ev().source ? `/${ev().source}` : ""} at{" "}
                              {new Date(ev().at).toISOString().slice(11, 23)}
                            </span>
                          )}
                        </Show>
                      </div>
                    </Show>
                    <div class="pl-[9ch] text-[10px] tabular-nums">
                      <span
                        class={
                          d.render.debouncerPending &&
                          // null = never painted, the most severe unknown
                          // (renderRecovery documents it so) — reds it too,
                          // rather than `?? 0` masquerading as the healthiest.
                          (d.render.msSinceLastPaint === null ||
                            d.render.msSinceLastPaint > PAINT_STALL_WARN_MS)
                            ? "text-danger font-semibold"
                            : "text-fg-3/60"
                        }
                      >
                        paint:{" "}
                        {d.render.msSinceLastPaint === null
                          ? "?"
                          : `${d.render.msSinceLastPaint}ms ago`}
                        <Show when={d.render.debouncerPending !== null}>
                          {" · rAF:"}
                          {d.render.debouncerPending ? "pending" : "idle"}
                        </Show>
                        <Show when={d.render.isPaused}> · paused</Show>
                        <Show when={d.render.syncOutput}> · sync2026</Show>
                      </span>
                    </div>
                    <Show when={d.scrollback !== null}>
                      <div class="pl-[9ch] text-[10px] text-fg-3/60 tabular-nums">
                        scrollback: {d.scrollback}
                        <Show when={d.atlas}>
                          {(a) => (
                            <span>
                              {" "}
                              · atlas: {a().w}×{a().h}
                            </span>
                          )}
                        </Show>
                        <Show when={d.bufferBytes}>
                          {(bb) => (
                            <span>
                              {" "}
                              · buf: {formatSize(bb().primary)}
                              <Show when={bb().alternate > 0}>
                                {" "}
                                (+alt {formatSize(bb().alternate)})
                              </Show>
                            </span>
                          )}
                        </Show>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Section>

        <WireDiagnosticsSection serverBuild={pwa.server()} />

        <PadiDiagnosticsSection fetch={padiDiagnostics} />

        {/* Debug-only instrumentation for #591 (WebGL zombie-context leak).
            Remove this section when the leak is root-caused and fixed. */}
        <Section title="WebGL lifecycle">
          <div class="space-y-0.5">
            <Row label="Created">
              <span class="font-mono text-fg tabular-nums">
                {snapshot().webgl.totalCreated}
              </span>
            </Row>
            <Row label="Disposed">
              <span class="font-mono text-fg tabular-nums">
                {snapshot().webgl.disposed}
              </span>
            </Row>
            <Row label="In DOM">
              <span class="font-mono text-fg tabular-nums">
                {snapshot().webgl.aliveInDom}
              </span>
            </Row>
            <Row label="Zombies">
              <span
                class={[
                  "font-mono tabular-nums",
                  snapshot().webgl.aliveDetached > 0
                    ? "text-danger font-semibold"
                    : "text-fg",
                ]}
              >
                {snapshot().webgl.aliveDetached}
              </span>
            </Row>
            <Row label="GCed">
              <span class="font-mono text-fg-3 tabular-nums">
                {snapshot().webgl.gced}
              </span>
            </Row>
            <Row label="Lost">
              <span class="font-mono text-fg-3 tabular-nums">
                {snapshot().webgl.contextsLost}
              </span>
            </Row>
          </div>
          <Show when={snapshot().webgl.aliveCanvases.length > 0}>
            <div class="mt-2 pt-2 border-t border-edge/50">
              <div class="text-[10px] text-fg-3/70 mb-1">Alive canvases</div>
              <div class="space-y-0.5 text-[10px] font-mono">
                <For each={snapshot().webgl.aliveCanvases}>
                  {(c) => (
                    <div class="flex items-baseline gap-2 whitespace-nowrap">
                      <span class="text-fg-3 tabular-nums w-[5ch] shrink-0">
                        #{c.canvasId}
                      </span>
                      <span
                        class={
                          c.isConnected
                            ? "text-fg-2 w-[9ch] shrink-0"
                            : "text-danger w-[9ch] shrink-0"
                        }
                      >
                        {c.isConnected ? "in-dom" : "detached"}
                      </span>
                      <span class="text-fg-2 tabular-nums">
                        {c.width}×{c.height}
                      </span>
                      <span class="text-fg-3">·</span>
                      <span class="text-fg-2 tabular-nums">
                        {formatSize(c.bytesEst)}
                      </span>
                      <Show when={c.contextLost}>
                        <span class="text-fg-3">·</span>
                        <span class="text-fg-3/70">ctx-lost</span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <Show when={snapshot().webgl.recentEvents.length > 0}>
            <div class="mt-2 pt-2 border-t border-edge/50">
              <div class="text-[10px] text-fg-3/70 mb-1">Recent events</div>
              <div class="space-y-0.5 text-[10px] font-mono">
                <For each={snapshot().webgl.recentEvents}>
                  {(ev) => (
                    <div class="flex items-baseline gap-2 whitespace-nowrap">
                      <span class="text-fg-3/60 tabular-nums shrink-0">
                        {new Date(ev.ts).toISOString().slice(11, 23)}
                      </span>
                      <span class="text-fg-3 tabular-nums w-[5ch] shrink-0">
                        #{ev.canvasId}
                      </span>
                      <span class="text-fg-2">
                        {ev.kind}
                        {ev.kind === "contextlost" && (
                          <span class="text-fg-3/70">
                            {" "}
                            (defaultPrevented={String(ev.defaultPrevented)})
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>
        </Section>
      </div>
    </div>
  );
};

/** Diagnostic-info open-state — the component owns it. Opened from the
 *  command palette's Debug group. */
export const diagnosticDialog = createDisclosure();

const DiagnosticInfo: Component<{
  activeId: TerminalId | null;
}> = (props) => (
  <ModalDialog
    open={diagnosticDialog.open()}
    onOpenChange={diagnosticDialog.onOpenChange}
    refocusOnClose
    size="md"
  >
    <Dialog.Content>
      <DiagnosticInfoContent activeId={props.activeId} />
    </Dialog.Content>
  </ModalDialog>
);

export default DiagnosticInfo;

/** MetadataInspector — live view of the FOCUSED PANE's full context.
 *
 *  Layout + arm gating for the shown pane's sections. This file decides WHICH
 *  sections show and in what order, not where their data comes from: a section that
 *  needs more than `meta` reads it itself — `ComposeSection` reaches `activePadiRpc`,
 *  `KavalAttachSection` and `PortsSection` the terminal store, `PortsSection` the
 *  active host. (It used to claim "pure rendering: receives metadata, renders
 *  sections", which three of its own children already broke — and a stated rule that
 *  is false is worse than an unstated one, because the next reader either enforces
 *  it wrongly or learns to ignore this file's comments.)
 *
 *  ── TWO SUBJECTS, TWO PROPS ────────────────────────────────────────────────
 *  The panel follows the focused pane, so the sections split by what they describe:
 *
 *  - **The pane** (`terminalId` + `meta`): Compose writes to it, `AgentStatusCard`
 *    and `WorkSection` read its git/PR/agent facts, and the foreground row names
 *    its process. Focus a split and these all follow it — a split in another repo
 *    shows that repo's branch and directory.
 *  - **The tile** (`tileId`): `PortsSection` and `KavalAttachSection` cover every
 *    pane of the tile already (a dev server usually runs in a split), so they keep
 *    the containing tile. The theme button carries no id at all.
 *
 *  The panel is organized in three tiers of attention (the inspector revamp):
 *  - **State** leads: `AgentStatusCard` answers "does it need me?" in semantic
 *    color before anything is read.
 *  - **Identity** is compact: the Work cluster (see `WorkSection.tsx`, which
 *    owns what it shows and how it folds).
 *  - **Reference** folds: the whole Attach section lives behind a disclosure. */

import { activeArm, type TerminalMetadata } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { type Component, Show } from "solid-js";
import { useTerminalStore } from "../terminal/useTerminalStore";
import { TerminalIcon } from "../ui/Icons";
import Section from "../ui/Section";
import AgentStatusCard from "./AgentStatusCard";
import ComposeSection from "./ComposeSection";
import KavalAttachSection from "./KavalAttachSection";
import PortsSection from "./PortsSection";
import { useOduLink } from "./useOduLink";
import WorkSection, { paneSubject } from "./WorkSection";
import { activeHost } from "../wire";

const MetadataInspector: Component<{
  /** The focused pane's metadata (its own, glitch-free pairing). */
  meta: TerminalMetadata | null;
  /** The focused pane the Inspector describes and Compose writes to. */
  terminalId: TerminalId | null;
  /** The containing tile — subject of the tile-wide Ports and Attach
   *  sections, which cover the main pane and every split. */
  tileId: TerminalId | null;
  themeName?: string;
  onThemeClick?: () => void;
}> = (props) => {
  const store = useTerminalStore();

  /** Is the TILE awake? The Attach section's subject is the tile (its picker
   *  spans the main pane and every split), so its liveness gate must read the
   *  TILE's metadata — not the focused pane's. A sleeping tile released its PTY
   *  (and its splits were closed), so no `kaval-tui attach`/`snapshot` command
   *  would have anything to reach. */
  const tileAwake = () => {
    const id = props.tileId;
    return id !== null && activeArm(store.getMetadata(id)) !== undefined;
  };

  return (
    <Show
      when={props.meta}
      fallback={
        <div class="flex flex-col items-center justify-center h-full text-fg-3/40 gap-2 text-[11px]">
          <TerminalIcon class="w-8 h-8 opacity-40" />
          No terminal selected
        </div>
      }
    >
      {(meta) => {
        /** The odu-link outlet — how a lane row, a recent-runs row or the chip
         *  reaches odu web. Opened here rather than inside `WorkSection` so that
         *  section can be rendered in a test with the link decision stubbed, and
         *  it reads the SAME active host the section's readout is keyed by, so
         *  the page a row opens is the daemon that row is describing.
         *
         *  INSIDE the subject gate, not above it: this outlet subscribes to
         *  odu's `service` cell, and padi dials odu for whoever is subscribed.
         *  Opened above the gate it would hold that link open on the active host
         *  while the Inspector showed "No terminal selected" — a reader looking
         *  at nothing, with nothing to paint. The `<Show>` owns its lifetime:
         *  no subject, no subscription. */
        const odu = useOduLink(activeHost);
        /** The pane's foreground process, read where each part is painted.
         *  The row below is gated on whether there IS one, never on the
         *  record: two panes running the same program hold equal but
         *  distinct records, so a gate holding the record is handed a
         *  new-but-equal object on every switch between them and redraws
         *  the row for a name that did not change. */
        const foreground = () => activeArm(meta())?.foreground;
        return (
          <div
            class="overflow-y-auto overflow-x-hidden h-full"
            data-testid="inspector-cwd"
          >
            {/* Compose — draft a prompt and send it to the active terminal.
             *  Gated on the ACTIVE arm (a sleeping tile released its PTY, so
             *  `sendInput` would quiet-drop) exactly like the Attach section
             *  below. `keyed` on the terminal id so a tile switch REMOUNTS the
             *  section — its per-terminal persisted draft then rebinds to the new
             *  terminal's localStorage key instead of the previous tile's. */}
            <Show when={activeArm(meta()) && props.terminalId} keyed>
              {(id) => (
                <Section title="Compose">
                  <ComposeSection host={activeHost()} terminalId={id} />
                </Section>
              )}
            </Show>

            {/* Agent — tier 1. The status card leads: state chip + left rail in
             *  semantic color, task, then the quiet meta row. */}
            <Show when={activeArm(meta())?.agent}>
              {(agent) => <AgentStatusCard agent={agent()} />}
            </Show>

            {/* Work — directory + git + PR as one identity cluster, plus the
              checkout's odu CI readout. That readout is the section's OWN
              subscription now (odu's `checkout` stream, keyed by the git fact
              the section already reads), so nothing about it is threaded
              through here; only the lane-link outlet is, so the address a row
              offers stays assertable without a forwards wire. */}
            <WorkSection
              subject={paneSubject(meta(), activeHost())}
              odu={odu}
            />

            {/* Ports — what this TILE is serving, its splits included (a dev server
              usually runs in a split, so a main-pane-only reading shows nothing in
              the common case). Gated on the TILE id — the subject is the whole
              tile, not the focused pane. `PortsSection` owns which panes to read
              AND which of them are awake — and the per-PANE arm read is the
              correct one, since a tile can be active while a pane is asleep. It
              also owns which chips are openable (that needs the active HOST, not
              just this metadata) and rendering nothing at all when the tile serves
              nothing. */}
            <Show when={props.tileId}>
              {(id) => <PortsSection terminalId={id()} />}
            </Show>

            {/* Attach/snapshot commands per terminal (main + splits) — see
             *  KavalAttachSection for the socket-pinning + short-id rationale.
             *  Reference tier: ships COLLAPSED (attach is an occasional act, not
             *  a status; it used to spend ~40% of the panel).
             *
             *  The subject is the TILE (its `getTilePaneIds` picker spans main +
             *  every split), so BOTH the gate and the `keyed` remount read the
             *  tile: `tileAwake()` (the tile's own arm — a sleeping tile released
             *  its PTY and closed its splits, so a command would have nothing to
             *  reach), and `keyed` on the tile id so a TILE switch remounts. The
             *  section holds PICKER state (which pane, which verb), and without a
             *  remount that state survives a tile switch — you would land on
             *  another tile showing `send` + "Split 1" preselected on a picker you
             *  never touched there. */}
            <Show when={tileAwake() && props.tileId} keyed>
              {(id) => (
                <Section
                  title="Attach"
                  collapsible
                  data-testid="inspector-attach-section"
                >
                  <KavalAttachSection terminalId={id} />
                </Section>
              )}
            </Show>

            {/* Footer meta — facts you rarely act on: the foreground process and
             *  the theme, one quiet mono row instead of two sections. */}
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 font-mono text-[10px] text-fg-3">
              <Show when={foreground() != null}>
                <span
                  data-testid="inspector-foreground"
                  title={foreground()?.title ?? undefined}
                >
                  fg <span class="text-fg-2">{foreground()?.name}</span>
                </span>
              </Show>
              <Show when={props.themeName}>
                {(name) => (
                  <button
                    type="button"
                    data-testid="inspector-theme-button"
                    class="cursor-pointer text-accent hover:underline"
                    onClick={props.onThemeClick}
                  >
                    {name()}
                  </button>
                )}
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
};

export default MetadataInspector;

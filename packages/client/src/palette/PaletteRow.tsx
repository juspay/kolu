/** Shared four-slot palette row — lead · identity · context · right rail.
 *
 *  Every result kind fills the same slots so a mixed root list stays scannable:
 *  terminal (StatePip + repo eyebrow + branch + intent + recency + `term`),
 *  host (connection dot + user@host + status + `host`),
 *  command (glyph/icon + name + description + keybind + drill chevron + `cmd`).
 *
 *  Kind tags appear only during cross-kind root search (`showKindTag`); scoped
 *  drill-ins drop them as noise. */

import { compactDelta } from "@kolu/terminal-vocab/duration";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import {
  encodeHostKey,
  type HostKey,
  hostKeysEqual as sameHost,
} from "kolu-common/hostKey";
import { DASH, type TerminalId } from "kolu-common/surface";
import { type Component, For, Show } from "solid-js";
import { dynamic } from "@solidjs/web";
import type { PaletteCommand, PaletteLabel } from "../CommandPalette";
import { rowSubline } from "@kolu/solid-dockrow/rowValues";
import { HostIdentityLabel } from "../host/HostIdentityLabel";
import {
  dotClass,
  hostHue,
  hostLabel,
  hostRowContext,
  statusTitle,
} from "../host/hostChipTone";
import { useHostKavalChain } from "../host/useHostKaval";
import { formatKeybind, type Keybind } from "../input/keyboard";
import { IntentMarkdownInline } from "../intent/IntentMarkdown";
import HostTerminalPip from "../terminal/HostTerminalPip";
import Kbd from "../ui/Kbd";
import RepoMonogram from "../ui/RepoMonogram";
import { activeHost, padiMap } from "../wire";
import HighlightedText, { type Segment } from "./highlightMatch";
import { identityPrimary } from "./identityPrimary";
import type { ResultKind } from "./rootIndex";

function encodeHostAttr(h: HostKey): string {
  return encodeHostKey(h);
}

export type PaletteRowMeta = {
  kind: ResultKind;
  /** Multi-field AND-token corpus (terminal dock fields / host label+status). */
  searchText?: string;
  /** Server activity / visit-unrelated age for the right-rail stamp (null = never). */
  recencyAt?: number | null;
  /** When YOU were last on this row, in milliseconds — the visit trail for a
   *  terminal, the switch trail for a host. Never painted as age (that is
   *  `recencyAt`, the activity clock).
   *
   *  These two clocks are the row's whole time story, and both are GROUNDED
   *  measurements. The palette's two questions — how warm is this row (ORDER)
   *  and when were you last here (HIGHLIGHT) — are derived from them where they
   *  are asked, in `rootIndex`. There is deliberately no stored rank.
   *
   *  A plain `number` (0 = never here), unlike `recencyAt` above: both
   *  producers emit a number, so `null` only ever existed in the type. Same
   *  shape as `rootIndex`'s — one field, one spelling. */
  visitedAt?: number;
  terminalId?: TerminalId;
  /** Meta snapshot for fleet rows (may be off the active host). */
  terminalMeta?: TerminalMetadata;
  /** Precomputed context (intent / foreground only — never the host name). */
  context?: string;
  repoName?: string;
  repoColor?: string;
  branchLabel?: string;
  /** Branch/intent paint — same fold as dock `annotationColor` / title bar. */
  annotationColor?: string;
  hostKey?: HostKey;
};

/** Compact right-rail age — `2m` / `1h` / `3d`, empty when never active. */
function compactRecency(ts: number | null | undefined): string {
  if (ts === null || ts === undefined) return "";
  const d = compactDelta(Date.now() - ts);
  // Host clock skew — see `compactDelta`. The stamp says so rather than
  // claiming the terminal was touched "now".
  if (d.kind === "unknown") return DASH;
  if (d.unit === "s") return "now";
  return `${d.value}${d.unit}`;
}

const KindTag: Component<{ kind: ResultKind }> = (props) => {
  // Read in JSX, never here: a component body is a strict-read window, so a
  // word computed up here would freeze at the first kind while `data-kind`
  // below followed.
  const label = (): string =>
    props.kind === "terminal" ? "term" : props.kind === "host" ? "host" : "cmd";
  return (
    <span
      data-testid="palette-kind-tag"
      data-kind={props.kind}
      class="shrink-0 font-mono text-[0.6rem] tracking-[0.08em] uppercase text-fg-3 border border-edge/80 rounded-full px-1.5 py-px"
    >
      {label()}
    </span>
  );
};

/** StatePip lead — the same mark the dock and the title paint, for a terminal
 *  on ANY host: the row's own host, since a fleet row can name a terminal on a
 *  host you are not looking at, and its facts must come off THAT host's frame
 *  and that host's saved unread record (`HostTerminalPip`). */
const TerminalLead: Component<{
  id: TerminalId;
  meta: TerminalMetadata;
  hostKey?: HostKey;
}> = (props) => (
  <HostTerminalPip
    host={encodeHostKey(props.hostKey ?? activeHost())}
    id={props.id}
    meta={props.meta}
  />
);

const HostLead: Component<{ host: HostKey }> = (props) => {
  const state = () => padiMap.entry(props.host).state();
  const kaval = useHostKavalChain(() => props.host);
  return (
    <span
      class={`inline-block h-2 w-2 rounded-full shrink-0 ${dotClass(state(), kaval())}`}
      aria-hidden="true"
    />
  );
};

/** Compact host chip for cross-host terminal rows — same visual language as the
 *  chrome-bar host strip: identity hue + connection-status dot + hostLabel.
 *  One deliberate place; never also written into the context line. */
const TerminalHostChip: Component<{ host: HostKey }> = (props) => {
  const state = () => padiMap.entry(props.host).state();
  const kaval = useHostKavalChain(() => props.host);
  return (
    <span
      data-testid="palette-host-chip"
      data-host={encodeHostAttr(props.host)}
      title={`${hostLabel(props.host)} — ${statusTitle(state(), kaval())}`}
      class="palette-host-chip inline-flex items-center gap-1 max-w-[7.5rem] shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[0.62rem] text-fg-2"
      style={{ "--host-hue": hostHue(props.host) }}
    >
      <span
        class={`inline-block h-1.5 w-1.5 rounded-full shrink-0 ${dotClass(state(), kaval())}`}
        aria-hidden="true"
      />
      <HostIdentityLabel
        host={props.host}
        glyphClass="h-2.5 w-2.5"
        labelClass="truncate min-w-0"
      />
    </span>
  );
};

const CommandLead: Component<{
  icon?: Component<{ class?: string }>;
  selected: boolean;
}> = (props) => (
  <span
    class={[
      "shrink-0 w-4 h-4 inline-flex items-center justify-center rounded text-fg-3",
      { "text-accent": props.selected },
    ]}
  >
    <Show
      when={props.icon}
      fallback={
        <span class="font-mono text-[0.7rem] leading-none select-none">⌘</span>
      }
    >
      {(icon) => {
        const Icon = dynamic(icon);
        return <Icon class="w-3 h-3" />;
      }}
    </Show>
  </span>
);

const PaletteRow: Component<{
  cmd: PaletteCommand | PaletteLabel;
  selected: boolean;
  /** The headline's highlight split, computed by the list — never the query
   *  itself, which would put one subscriber per row on it. */
  segments: readonly Segment[];
  /** Kind tags only during cross-kind root search. */
  showKindTag: boolean;
  drillable: boolean;
  /** How many options the list holds, and this one's place among them
   *  (1-based) — said on the option, because only the options near the view
   *  are in the DOM and a count of siblings would be a count of those. */
  setSize: number;
  posInSet: number;
  onSelect: () => void;
  onHover: () => void;
}> = (props) => {
  const row = () => props.cmd.row;
  const kind = (): ResultKind => row()?.kind ?? "command";

  const contextLine = (): string => {
    const r = row();
    if (r?.kind === "terminal") {
      // Host is the right-rail chip only — never here.
      // When intent owns the headline, demote branch into context (Dock
      // keeps branch off the headline in the same case). Otherwise the
      // Dock subline (agent summary / foreground).
      if (r.terminalMeta?.intent) return r.branchLabel ?? "";
      if (r.terminalMeta) return rowSubline(r.terminalMeta).text;
      if (r.context) return r.context;
      return props.cmd.description ?? "";
    }
    if (r?.kind === "host" && r.hostKey) {
      // Prefer explicit context from hostRootActions / Terminals headers
      // (may be "" when connected+quiet). Fall back only for unstamped rows.
      if (r.context !== undefined) return r.context;
      return hostRowContext(
        padiMap.entry(r.hostKey).state(),
        sameHost(r.hostKey, activeHost()),
      );
    }
    return props.cmd.description ?? "";
  };

  const recencyLabel = (): string => {
    if (kind() !== "terminal") return "";
    return compactRecency(row()?.recencyAt);
  };

  /** The right rail's keycaps — one per keybind, read where it is painted so a
   *  command whose shortcut changes repaints. */
  const keybinds = (): Keybind[] => {
    const kb = props.cmd.keybind;
    if (!kb) return [];
    return Array.isArray(kb) ? kb : [kb];
  };

  /** Host chip only when the terminal lives on a non-active host. */
  const foreignHost = (): HostKey | undefined => {
    const r = row();
    if (r?.kind !== "terminal" || !r.hostKey) return undefined;
    if (sameHost(r.hostKey, activeHost())) return undefined;
    return r.hostKey;
  };

  /** The repo the identity slot paints, as TWO PRIMITIVES rather than one
   *  pair object. The name gates the slot's `<Show>`, whose condition value is
   *  a memo: a minted pair would be a new-but-equal object on every row
   *  republish, waking the monogram and the spine for two strings that did not
   *  move. Both are `undefined` unless the row carries name AND colour — the
   *  slot paints them together. */
  const repoName = (): string | undefined => {
    const r = row();
    if (r?.kind !== "terminal" || !r.repoName || !r.repoColor) return undefined;
    return r.repoName;
  };
  const repoColor = (): string | undefined => {
    const r = row();
    if (r?.kind !== "terminal" || !r.repoName || !r.repoColor) return undefined;
    return r.repoColor;
  };

  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the option IS focusable — Solid 2's JSX types spell the attribute `tabindex` (lowercase, see `tabindex={-1}` below), which this rule only recognises as React's `tabIndex`. Delete this line once the rule follows the JSX framework in use: biomejs/biome#13421.
    <div
      role="option"
      tabindex={-1}
      aria-selected={props.selected ? "true" : "false"}
      aria-setsize={props.setSize}
      aria-posinset={props.posInSet}
      data-selected={props.selected}
      data-palette-kind={kind()}
      data-palette-name={props.cmd.name}
      data-host={row()?.hostKey ? encodeHostAttr(row()!.hostKey!) : undefined}
      class={[
        "flex items-center gap-2 py-1.5 pr-2.5 text-[0.86rem] rounded-lg cursor-pointer transition-colors duration-100 min-w-0",
        {
          "bg-accent/[0.14] text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--color-accent)_38%,transparent)]":
            props.selected,
          "text-fg-2 hover:bg-surface-2/50": !props.selected,
          "repo-spine pl-2": repoName() !== undefined,
          "pl-2.5": repoName() === undefined,
        },
      ]}
      style={
        repoColor() === undefined
          ? undefined
          : { "--repo-color": repoColor() as string }
      }
      onMouseEnter={() => props.onHover()}
      onClick={() => props.onSelect()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.onSelect();
        }
      }}
    >
      {/* 1 · Lead — always occupied so identity columns align. */}
      <span class="shrink-0 w-4 inline-flex items-center justify-center">
        <Show
          when={
            kind() === "terminal" && row()?.terminalId && row()?.terminalMeta
          }
        >
          <TerminalLead
            id={row()!.terminalId!}
            meta={row()!.terminalMeta!}
            hostKey={row()?.hostKey}
          />
        </Show>
        <Show when={kind() === "host" && row()?.hostKey}>
          {(host) => <HostLead host={host()} />}
        </Show>
        <Show when={kind() === "command"}>
          <CommandLead icon={props.cmd.icon} selected={props.selected} />
        </Show>
      </span>

      {/* 2 · Identity — monogram + repo name (repoColor) + branch/intent
       *  (annotationColor). Same two-hue vocabulary as the dock row. */}
      <div class="flex items-center gap-1.5 min-w-0 shrink">
        <Show when={repoName()}>
          {(name) => (
            <>
              <RepoMonogram
                group={name()}
                color={repoColor() as string}
                size="sm"
                data-testid="palette-repo-monogram"
              />
              <span
                class="repo-name-ink font-mono text-[0.72rem] font-semibold truncate max-w-[7rem]"
                data-testid="palette-repo-name"
              >
                {name()}
              </span>
            </>
          )}
        </Show>
        <span
          class="annotation-ink truncate min-w-0"
          style={
            row()?.annotationColor
              ? { "--annotation-color": row()!.annotationColor }
              : undefined
          }
          data-testid="palette-branch"
        >
          <Show
            when={kind() === "terminal" && row()?.terminalMeta?.intent}
            fallback={<HighlightedText segments={props.segments} />}
          >
            {/* Dock identity path for intents — always markdown-safe, including
                during typed search (raw `**` must never reappear). */}
            <IntentMarkdownInline markdown={identityPrimary(props.cmd)} />
          </Show>
        </span>
      </div>

      {/* 3 · Context — one truncating line, never wraps. No host text. */}
      <Show when={contextLine()}>
        {(line) => (
          <span class="flex-1 min-w-0 text-fg-3 text-[0.76rem] truncate">
            <span class="text-fg-3/50 mr-1">·</span>
            {line()}
          </span>
        )}
      </Show>
      <Show when={!contextLine()}>
        <span class="flex-1 min-w-0" />
      </Show>

      {/* 4 · Right rail — host chip (foreign only) · recency · keybind · kind · › */}
      <span class="ml-auto shrink-0 flex items-center gap-1.5">
        <Show when={foreignHost()}>
          {(host) => <TerminalHostChip host={host()} />}
        </Show>
        <Show when={recencyLabel()}>
          {(label) => (
            <span class="font-mono text-[0.68rem] tabular-nums text-fg-3/80">
              {label()}
            </span>
          )}
        </Show>
        <Show when={keybinds().length > 0}>
          <span class="flex items-center gap-1">
            <For each={keybinds()}>{(k) => <Kbd>{formatKeybind(k)}</Kbd>}</For>
          </span>
        </Show>
        <Show when={props.showKindTag}>
          <KindTag kind={kind()} />
        </Show>
        <Show when={props.drillable}>
          <span
            aria-hidden="true"
            class={[
              "text-sm leading-none",
              {
                "text-accent": props.selected,
                "text-fg-3/70": !props.selected,
              },
            ]}
          >
            ›
          </span>
        </Show>
      </span>
    </div>
  );
};

export default PaletteRow;

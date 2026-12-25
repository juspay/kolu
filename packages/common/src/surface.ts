/**
 * Kolu's typed reactive surface — every Cell, Collection, Stream, and Event
 * the app exposes, declared in one `defineSurface(...)` call. Plus the
 * domain schemas the surface is built from and the runtime types lifted
 * out of those schemas via `SurfaceTypes`.
 *
 * One module owns the surface domain end-to-end: schemas → spec →
 * inferred types. The kolu-specific sub-schemas (Persisted/Live/Server/Client
 * terminal fields, UI enums) live here because they're the building blocks
 * `PreferencesSchema` / `TerminalMetadataSchema` / `ActivityFeedSchema` are
 * composed from — splitting them across files would just re-fragment the same
 * domain. The generic awareness sub-schemas (agent + PR sub-types, foreground,
 * terminal identity) are OWNED by `@kolu/terminal-vocab/schema` (P1a) and
 * re-exported below; kolu's terminal-field schemas EXTEND that base rather than
 * declare it.
 *
 * The ROOT (non-surface) procedure I/O schemas (`ServerInfoSchema`,
 * `HostRefSchema`, …) live in `./contract` next to the `RpcGroup` that
 * declares them. External integration schemas (kolu-git, anyforge,
 * kolu-claude-code, …) re-export from `./integrations`.
 *
 * The surface produces the `surface/…` portion of the wire tag namespace; the
 * root procedures (`server/info`, `daemon/restart`, `hosts/*`) live in
 * `./contract` alongside, merged into one flat `RpcGroup`.
 *
 * Cell names align with persisted `Conf` keys so `confStore("preferences")`
 * / `confStore("activityFeed")` / `confStore("session")` continue working
 * without a migration ladder.
 */

// The host-daemon inventory shapes live in @kolu/padi's OWN surface vocabulary — padi
// owns the daemon domain (a kaval gate pid is a padi-domain fact, not terminal
// awareness). kolu-common's `daemonInventory` cell composes them here via the established
// `kolu-common → @kolu/padi` direction (the same edge `surfacesWithPadi`/`contract` use);
// the seal forbids the REVERSE (padi importing kolu). Types re-exported below so existing
// `kolu-common/surface` importers are unchanged.
import {
  type AgentDistroListing,
  AgentDistroListingSchema,
} from "@kolu/agent-distro/listing";
import { mibOf } from "@kolu/byte-units";

import {
  HostDaemonInventorySchema,
  type NewTerminalPolicy,
  type ToastOnlyPolicy,
} from "@kolu/padi-client/surface";
import {
  type AgentProfiles,
  AgentProfilesSchema,
  AgentDistroSettingSchema,
} from "@kolu/agent-distro/schema";
import {
  defineSurfaceWithPolicy,
  type SurfaceTypes,
} from "@kolu/surface/define";
import {
  type BuildInfo,
  defineBuildInfo,
  surfaceAppSurfaceWith,
} from "@kolu/surface-app/surface";
// The honest three-way process-RSS union — composed below into `ProcessMemorySchema`.
// Owned by the shared browser-safe leaf so both sides of the padi seal read one
// declaration; its `ProcessRss` type is re-exported above for this module's importers.
import {
  type ProcessRss,
  ProcessRssSchema,
  PrResultSchema,
  TcpPortSchema,
} from "@kolu/terminal-vocab/schema";
import type { TaskProgressSchema } from "anyagent/schemas";
import { Schema, Struct } from "effect";
import { match } from "ts-pattern";
// THE RECORD itself — the `works` collection's value is `kolu-work`'s own
// `Work`, imported rather than re-declared: a browser reads the stored record,
// and a second wire shape beside it would be a second answer to what a piece
// of work IS.
import { WorkMemberSchema, WorkSchema } from "kolu-work";
// The host key, from its own padi-LESS module — the forward vocabulary below is
// keyed by it, so a row can be filtered to a terminal's host without parsing an
// ssh string. `./hostKey.ts` imports nothing of padi, so this keeps the seal.
import { HostKeySchema } from "./hostKey.ts";
// The CONDUCTOR's wire vocabulary — the transcript row union, the state
// cell's shape, and the procedure I/O — plus the two errors its procedures
// declare. Their own modules beside this one (they import nothing of kolu, so
// they can never join a cycle with this file), re-exported below so a consumer
// reaches them through the `kolu-common/surface` door it already uses.
import {
  CONDUCTOR_COMPACTS_AT_DEFAULT,
  ConductorCompactsAtSchema,
  DEFAULT_CONDUCTOR_STATE,
  ConductorAnswerInputSchema,
  ConductorAnswerOutputSchema,
  ConductorAnswerWorkInputSchema,
  ConductorWorkInputSchema,
  ConductorMarkDecisionsInputSchema,
  ConductorSetAwayInputSchema,
  ConductorAnswerWorkOutputSchema,
  ConductorAttachInputSchema,
  ConductorAttachOutputSchema,
  ConductorEmptySchema,
  ConductorFrameSchema,
  ConductorPromptInputSchema,
  ConductorPromptOutputSchema,
  ConductorRecoverInputSchema,
  ConductorRecoverOutputSchema,
  ConductorSetOptionInputSchema,
  ConductorSignInInputSchema,
  ConductorSignInOutputSchema,
  ConductorStateSchema,
  ConductorTerminalInputSchema,
  ConductorTextInputSchema,
} from "./conductorSchema.ts";
import { ConductorRefused, ConductorUnavailable } from "./conductorErrors.ts";
import {
  ConductorMemoryViewSchema,
  EMPTY_MEMORY_VIEW,
  MemoryApproveInputSchema,
  MemoryApproveOutputSchema,
  MemoryEntryInputSchema,
  MemoryEntrySchema,
  MemoryImportInputSchema,
  MemoryImportOutputSchema,
  MemoryProposalInputSchema,
  MemoryRefused,
  MemorySaveInputSchema,
} from "./conductorMemory.ts";
export * from "./conductorSchema.ts";
export * from "./conductorErrors.ts";
import {
  MemberReadingSchema,
  WorkCodeViewInputSchema,
  WorkCodeViewSchema,
} from "./worksSchema.ts";
export * from "./worksSchema.ts";

// The host-daemon inventory row TYPES are re-exported from @kolu/padi-client/surface (their
// home) so existing `kolu-common/surface` importers (the client dialogs) keep resolving
// them here — the schema home moved to the daemon-domain package, the consumers didn't.
// kolu's app-owned client-error-policy union (SR11) — its home is `@kolu/padi`
// (so `padiSurface`'s members can reference it without the seal-forbidden
// `@kolu/padi → kolu-common` import); re-exported HERE so `koluSurface` above and
// the kolu client (`interpretClientError` in `wire.ts`) reach it through their
// usual `kolu-common/surface` door.
export type {
  ClientErrorPolicy,
  RunningKaval,
  RunningPadi,
  ToastOnlyPolicy,
} from "@kolu/padi-client/surface";
// The RESOLVED new-terminal theme policy — same seal reason as the error policy
// above: it types a `padiSurface` cell, so it is DECLARED in `@kolu/padi`
// (`newTerminalPolicy.ts`) and reaches `koluSurface`'s derivation below, and the
// kolu client, through this door.
export {
  DEFAULT_NEW_TERMINAL_POLICY,
  type NewTerminalPolicy,
  NewTerminalPolicySchema,
  newTerminalPolicyEqual,
} from "@kolu/padi-client/surface";
export type {
  AgentPaintClass,
  AlertClass,
  AttentionClass,
  Urgency,
} from "@kolu/terminal-vocab/agentProjection";
// The renderer-agnostic agent-state projection (bucket · urgency · needs-you
// rank) is OWNED by `@kolu/terminal-vocab/agentProjection` — the ONE source
// padi-tui and downstream dashboards (drishti) already share. The kolu client reaches it through the
// SAME door it already uses for the awareness schema (this module) rather than a
// second, direct `@kolu/terminal-vocab` edge, so the Dock joins as a third
// consumer of the same definition instead of re-deriving "needs-you".
export {
  ATTENTION_CLASSES,
  agentBucket,
  agentPaintClass,
  agentUrgency,
  alertClass,
  attentionActive,
  attentionClass,
  attentionCounted,
  DASH,
  paintClassOf,
  URGENCY_RANK,
} from "@kolu/terminal-vocab/agentProjection";
// The attention TRANSITION decision (which terminals just entered the attention
// class) rides the same door for the same reason — padi is its other consumer,
// so the browser's alert and a supervisor agent's nudge fire on one definition.
export type {
  AttentionFrame,
  AttentionTransition,
  AttentionTransitions,
} from "@kolu/terminal-vocab/attentionTransitions";
export {
  attentionTransitions,
  createAttentionTransitions,
} from "@kolu/terminal-vocab/attentionTransitions";
export type {
  AgentIdentity,
  AgentInfo,
  AgentKind,
  AgentMemory,
  ClaudeCodeInfo,
  CodexInfo,
  Foreground,
  GrokInfo,
  OpenCodeInfo,
  PortInfo,
  ProcessRss,
  PrResult,
  PrUnavailableSource,
  RestoreTarget,
  TerminalId,
  TerminalSnapshot,
} from "@kolu/terminal-vocab/schema";
// ── Re-exports — the awareness domain moved to @kolu/terminal-vocab (P1a) ──
//
// The generic `TerminalSnapshot` (terminal identity, agent status, PR resolution,
// foreground) is OWNED by `@kolu/terminal-vocab/schema` now. kolu-common
// EXTENDS that base — adding `location`, the client/UI fields, and kolu's
// remembered `AgentMemory` below — and re-exports the moved symbols so existing
// `kolu-common/surface` import sites are unchanged: the schema home inverted, the
// consumers didn't move.
export {
  AgentIdentitySchema,
  AgentInfoSchema,
  AgentKindSchema,
  AgentMemorySchema,
  ForegroundSchema,
  foldPorts,
  type HostListeners,
  type HostPort,
  knownPorts,
  type ListenerAt,
  listenerAt,
  type PortFamily,
  PortFamilySchema,
  type PortReach,
  PrResultSchema,
  PrUnavailableSourceSchema,
  portReach,
  preferredFamily,
  prUnavailableReason,
  prUnavailableSource,
  RestoreTargetSchema,
  reasonForSource,
  resumableCommand,
  samePortList,
  TcpPortSchema,
  TERMINAL_IDLE_AFTER_MS,
  TerminalIdSchema,
  type TerminalPorts,
  TerminalSnapshotSchema,
  UNKNOWN_HOST_LISTENERS,
  type PortBind,
} from "@kolu/terminal-vocab/schema";

// ── User preferences (server-side, shared with client) ────────────────

export const ColorSchemeSchema = Schema.Literals(["light", "dark", "system"]);

/** Which way the viewer's OS is leaning — the raw `prefers-color-scheme` media
 *  query answer, nothing folded in. An OBSERVATION, not a preference: the user
 *  never sets it, the browser reports it, and it matters only when
 *  `colorScheme === "system"` (see {@link resolveIsDark}). Kept RAW on the wire
 *  so the resolution against `colorScheme` happens in exactly one place. */
export const ViewerModeSchema = Schema.Literals(["dark", "light"]);

/** How a newly created terminal gets its theme. `inherit` copies the active
 *  terminal's theme (like new terminals inherit its size — set one theme once
 *  and every new terminal follows; the first terminal seeds from the server
 *  default); `shuffle` auto-picks a distinct tint via {@link ShuffleBehaviorSchema}. */
export const NewTerminalThemeSchema = Schema.Literals(["inherit", "shuffle"]);

/** Which themes a *shuffle* draws from — both a `shuffle` new terminal and the
 *  ⌘⇧J "Shuffle theme" action. `random` spreads across the whole catalogue;
 *  `dark`/`light` restrict to that luminance family; `auto` tracks the app's
 *  resolved light/dark mode; `colourful` prefers saturated (non-grey) tints
 *  across light and dark. */
export const ShuffleBehaviorSchema = Schema.Literals([
  "random",
  "dark",
  "light",
  "auto",
  "colourful",
]);

/** Right-panel preferences — workspace-level layout chrome: the panel's width
 *  and the Code-tab tree/content split. Both are viewer density taste — tuned
 *  once and left put, with real writers (`setPanelSize`/`setCodeTabTreeSize`).
 *  The LIVE per-panel `collapsed` state follows the terminal (#959) on
 *  `RightPanelPerTerminalStateSchema`; the new-terminal collapsed DEFAULT is the
 *  top-level `newTerminalCollapsed` preference (beside `newTerminalTheme`), NOT
 *  a field here — so this record carries only live-written geometry. Everything
 *  else *about* what each terminal is doing (active tab, code sub-mode, selected
 *  file) lives on the per-terminal record, not here. */
export const RightPanelPrefsSchema = Schema.Struct({
  size: Schema.Number,
  /** Vertical split fraction (0–1) inside the Code tab: tree pane occupies
   *  this share, content pane gets the rest. Persisted so layout survives
   *  reload, mirroring the horizontal `size` field's behavior. */
  codeTabTreeSize: Schema.Number,
});

/** The Agents setting — whether new terminals get agent-distro's harnesses on
 *  their PATH (`enabled`), and the profiles stacked over them (`profiles`, an
 *  ordered list of references; empty is the harnesses as they ship). Global,
 *  not per host or per terminal: kolu-server pushes it to every bound padi (its
 *  memory-only `agentDistro` cell) and delivers every host the set it means —
 *  the package and each profile, built — and padi applies it at each NEW
 *  terminal's spawn; a running terminal keeps what it started with. A profile
 *  that does not build is said under its entry in Settings (kolu-server's
 *  `agentProfiles` cell), never silently dropped. */
export const AgentDistroPrefsSchema = AgentDistroSettingSchema;

// kolu's listing cell value — the package's harnesses, from its own
// `versions` — and the profiles' resolution live in `@kolu/agent-distro`
// (kolu's contract with upstream); re-exported here so the surface and its
// importers reach them through their usual door.
export {
  type AgentDistroListing,
  AgentDistroListingSchema,
  type AgentProfiles,
  AgentProfilesSchema,
};

export const PreferencesSchema = Schema.Struct({
  seenTips: Schema.Array(Schema.String),
  startupTips: Schema.Boolean,
  /** How a new terminal gets its theme (inherit the active one, or shuffle a
   *  distinct tint) — see {@link NewTerminalThemeSchema}. */
  newTerminalTheme: NewTerminalThemeSchema,
  /** Whether a NEW terminal opens with its right panel collapsed. A
   *  copy-on-create seed: it lives here (a top-level new-terminal default,
   *  same seed shape as `newTerminalTheme`) rather than on `rightPanel`, whose
   *  fields are all live-written geometry. `freshPerTerminalState` reads it
   *  through when seeding a terminal's per-terminal record; the terminal owns
   *  its own `collapsed` thereafter (a toggle writes the terminal's record,
   *  never this). Read-through, not baked-at-create — and there is no settings
   *  UI to write it yet, so in production it stays the default. */
  newTerminalCollapsed: Schema.Boolean,
  /** Which themes any shuffle draws from — a `shuffle` new terminal and the
   *  ⌘⇧J action alike — see {@link ShuffleBehaviorSchema}. */
  shuffleBehavior: ShuffleBehaviorSchema,
  scrollLock: Schema.Boolean,
  attentionAlerts: Schema.Boolean,
  colorScheme: ColorSchemeSchema,
  /** Renderer policy. `auto` lets the system choose (WebGL on the focused+
   *  visible tile, DOM elsewhere — Chrome's per-tab GL context budget makes
   *  WebGL-everywhere unsafe at scale). `webgl` forces WebGL on every tile
   *  (higher throughput, but reintroduces the #575 context-budget risk with
   *  many terminals). `dom` forces DOM everywhere, eliminating the font-
   *  rendering shift on focus swap at the cost of WebGL throughput. */
  terminalRenderer: Schema.Literals(["auto", "webgl", "dom"]),
  rightPanel: RightPanelPrefsSchema,
  /** The Agents setting — see {@link AgentDistroPrefsSchema}. `null` until
   *  someone chooses: "never chosen" is the absence of a value, and it behaves
   *  as the agents on, as agent-distro ships them (`agentDistroSettingOf` in
   *  `@kolu/agent-distro/status` is the one fold to the effective setting). */
  agentDistro: Schema.NullOr(AgentDistroPrefsSchema),
  /** The profile references the user added before, most recent first, at
   *  most eight (`rememberProfiles` in `@kolu/agent-distro/status`) — the add
   *  field's suggestions. */
  agentProfilesRecent: Schema.Array(Schema.String),
  /** The tile tip's size: the full bar under the title bar (`false`), or a
   *  small tab hanging from its bottom-right edge (`true`). One switch for
   *  every tile; it says nothing about which tip shows. */
  tipBarCollapsed: Schema.Boolean,
  /** The user's HOST TAB arrangement — CANONICAL encoded host keys
   *  (`encodeHostKey`) in the order their tabs should sit, dragged on the
   *  desktop host strip. A preference rather than a per-device setting so every
   *  browser and device shows one arrangement.
   *
   *  An OVERLAY on pool membership, never a second membership authority: a
   *  member this list does not name sorts after the ones it does (in pool
   *  order), and a key that is no longer a member is ignored — the client's
   *  `host/hostOrder.ts` owns that fold. The LOCAL host is pinned first and so
   *  is never stored here, the same rule `PersistedHostsSchema` applies to the
   *  persisted fleet. */
  hostOrder: Schema.Array(Schema.String),
  /** Where the Conductor compacts its conversation — see
   *  {@link ConductorCompactsAtSchema}. */
  conductorCompactsAt: ConductorCompactsAtSchema,
});

/** Preference patch — top-level fields are optional; `rightPanel` is deep-partial.
 *
 *  The zod original was `.omit({rightPanel}).partial().extend({rightPanel:
 *  RightPanelPrefsSchema.partial().optional()})`; Effect spells the same three moves
 *  as field maps (`Struct.omit` / `Struct.map(optionalKey)` / `Struct.assign`).
 *  `optionalKey` — never `optional` — per the #17 law: a patch field is ABSENT when
 *  unset, and `Schema.optional` would round-trip an explicit `undefined` through
 *  `null`, which the local-authority merge below would then write as a real value.
 *
 *  `agentDistro` is written WHOLE and never `null`: a choice is one value (built
 *  by `agentDistroChoice`), and "never chosen" cannot be re-entered by any write. */
export const PreferencesPatchSchema = PreferencesSchema.mapFields(
  Struct.omit(["rightPanel", "agentDistro"]),
)
  .mapFields(Struct.map(Schema.optionalKey))
  .mapFields(
    Struct.assign({
      rightPanel: Schema.optionalKey(
        RightPanelPrefsSchema.mapFields(Struct.map(Schema.optionalKey)),
      ),
      agentDistro: Schema.optionalKey(AgentDistroPrefsSchema),
    }),
  );

// ── Schema-derived domain types — single source of truth via SurfaceTypes ──
//
// Most of Kolu's domain types fall into two buckets:
//
//   - **Surface entries**: `Preferences`, `ActivityFeed`, `TerminalMetadata`,
//     `SavedSession`, `TerminalInfo`. Lifted off `surface.spec` below via
//     `SurfaceTypes` so the surface declaration is the only place the
//     types are derived from schemas.
//   - **Sub-schema types**: `AgentInfo`, `Foreground`, `RecentRepo`, …
//     These aren't surface entries themselves — they're building blocks
//     of one. `typeof Schema.Type` here keeps the wiring local.

export type ColorScheme = typeof ColorSchemeSchema.Type;
export type NewTerminalTheme = typeof NewTerminalThemeSchema.Type;
export type ShuffleBehavior = typeof ShuffleBehaviorSchema.Type;
export type ViewerMode = typeof ViewerModeSchema.Type;
export type AgentDistroPrefs = typeof AgentDistroPrefsSchema.Type;

/** The candidate-pool filter a shuffle should apply, from the
 *  `shuffleBehavior` preference and the app's resolved dark mode.
 *  `undefined` means no restriction (`random` — the whole catalogue).
 *  Otherwise `"light"` / `"dark"` / `"colourful"` — the same literals
 *  `pickTheme`'s `mode` accepts (`ThemePickMode` in terminal-themes). The
 *  single source of truth for every shuffle: a `shuffle` new terminal AND the
 *  ⌘⇧J action both resolve their pool through here. */
export function shuffleMode(
  behavior: ShuffleBehavior,
  isDark: boolean,
): "light" | "dark" | "colourful" | undefined {
  return match(behavior)
    .with("random", () => undefined)
    .with("dark", () => "dark" as const)
    .with("light", () => "light" as const)
    .with("auto", () => (isDark ? ("dark" as const) : ("light" as const)))
    .with("colourful", () => "colourful" as const)
    .exhaustive();
}

/** Is the app in dark mode — the `colorScheme` preference folded against the
 *  viewer's raw OS reading. The ONE resolution: the client's `isDark` memo
 *  (`settings/useColorScheme.ts`) and kolu-server's policy derivation below both
 *  call it, so a browser and the daemon can never disagree about what "system"
 *  currently means. */
export function resolveIsDark(
  colorScheme: ColorScheme,
  prefersDark: boolean,
): boolean {
  return colorScheme === "dark" || (colorScheme === "system" && prefersDark);
}

/** The RESOLVED new-terminal theme policy kolu-server pushes into padi's
 *  `newTerminalPolicy` cell — the ONE point where the three preferences and the
 *  viewer's OS mode fold into a fact padi can act on without knowing any of them.
 *  `"auto"` is spent here and never crosses the wire; `shuffleMode`'s
 *  `undefined` (no family restriction) becomes the policy's explicit `"random"`,
 *  because a wire union does not get to say "absent". */
export function resolveNewTerminalPolicy(
  prefs: Pick<
    Preferences,
    "newTerminalTheme" | "shuffleBehavior" | "colorScheme"
  >,
  viewerMode: ViewerMode,
): NewTerminalPolicy {
  return match(prefs.newTerminalTheme)
    .with("inherit", () => ({ kind: "inherit" }) as const)
    .with(
      "shuffle",
      () =>
        ({
          kind: "shuffle",
          mode:
            shuffleMode(
              prefs.shuffleBehavior,
              resolveIsDark(prefs.colorScheme, viewerMode === "dark"),
            ) ?? "random",
        }) as const,
    )
    .exhaustive();
}

export type TaskProgress = typeof TaskProgressSchema.Type;

/** Default preference values — single source of truth for server and client. */
export const DEFAULT_PREFERENCES: typeof PreferencesSchema.Type = {
  seenTips: [],
  startupTips: true,
  newTerminalTheme: "shuffle",
  newTerminalCollapsed: false,
  shuffleBehavior: "auto",
  scrollLock: true,
  attentionAlerts: true,
  colorScheme: "dark",
  terminalRenderer: "auto",
  rightPanel: {
    size: 0.25,
    codeTabTreeSize: 0.35,
  },
  // Nobody has chosen yet, and the default is the agents themselves: kolu puts
  // agent-distro's harnesses on a new terminal's PATH, with no profile over
  // them, and the welcome card's first-run step offers one (Settings → Agents
  // is the same choice).
  agentDistro: null,
  agentProfilesRecent: [],
  tipBarCollapsed: false,
  // Nobody has rearranged yet — pool order, local first.
  hostOrder: [],
  conductorCompactsAt: CONDUCTOR_COMPACTS_AT_DEFAULT,
};

// `applyPreferencesPatch` references `Preferences` / `PreferencesPatch`
// before the surface is built, so we lift them off the schemas directly
// here. The post-`defineSurface` re-exports below derive the same types
// via `SurfaceTypes` for the public surface — same identity, single
// source of truth at the spec.
type _Preferences = typeof PreferencesSchema.Type;
type _PreferencesPatch = typeof PreferencesPatchSchema.Type;

/** Pure merge of a `PreferencesPatch` into the current preferences.
 *  `rightPanel` is deep-merged so callers can patch a single nested field
 *  without supplying the rest of the object; `agentDistro` is replaced whole. Lives on the surface spec
 *  (`cells.preferences.patch`) so server (`implementSurface`) and client
 *  (`surfaceClient`'s default `applyPatch`) reach the same logic without
 *  a duplicate import. */
export function applyPreferencesPatch(
  current: _Preferences,
  patch: _PreferencesPatch,
): _Preferences {
  const { rightPanel: rpPatch, ...rest } = patch;
  return {
    ...current,
    ...rest,
    ...(rpPatch !== undefined && {
      rightPanel: { ...current.rightPanel, ...rpPatch },
    }),
  };
}

/** Live process-memory readout for the chrome bar's identity rail — the RSS of the
 *  three server-side processes the rail names. The CLIENT's own JS-heap figure is
 *  NOT here: it's a browser-local fact read off `performance.memory` in the client
 *  (no wire round-trip), so this cell carries only what the client can't measure
 *  itself.
 *
 *  `serverRssBytes` is the kolu-server process (a plain number — always present, it
 *  is measuring ITSELF). `padi` + `kaval` are the padi PROCESS and its kaval daemon
 *  — a SEPARATE process pair kolu-server no longer runs in-process (W2.2). padi
 *  serves its OWN `{ padi, kaval }` readout on `padiSurface.processMemory`; the
 *  server's sampler folds that reading in here so the rail reads one cell. Each is
 *  the honest {@link ProcessRssSchema} three-way so the rail can tell "the process
 *  is down" (`absent`) apart from "its RSS read failed" (`error`), never a fake
 *  zero — when padi is down both read `absent`. */
export const ProcessMemorySchema = Schema.Struct({
  serverRssBytes: Schema.Number,
  padi: ProcessRssSchema,
  kaval: ProcessRssSchema,
});
export type ProcessMemory = typeof ProcessMemorySchema.Type;

/** kolu-server's live view of its binding to the local padi — the client folds this
 *  into the warming/degraded canvas so a padi drop shows an honest connecting state,
 *  never a frozen-but-live-looking world (#1034). Server-authored (kolu-server drives
 *  it off the bound padi session's connection state); clients read-only.
 *
 *    - `connecting` — the binding is (re)establishing (boot, or reconnecting after a drop);
 *    - `connected`  — kolu-server is bound to a live padi;
 *    - `degraded`   — the binding dropped (padi is down / the reconnect loop is re-dialing).
 *
 *  The kaval `daemonStatus` the canvas reads rides padi's RE-SERVED surface, whose
 *  value-fold HOLDS STALE while padi is unbound — so the client floors that status on
 *  THIS leg too (padiLink === "connected"), exactly as it already floors on the
 *  browser↔server ws liveness, and treats a not-`connected` link as the honest "coming
 *  up" (warming) rather than trusting the frozen re-served state. */
export const PadiLinkSchema = Schema.Literals([
  "connecting",
  "connected",
  "degraded",
]);
export type PadiLink = typeof PadiLinkSchema.Type;

/** Live boot-time readout for the identity rail's uptime — kolu-server's OWN boot
 *  time and the bound padi's. Server-authored (kolu-server stamps its own boot at
 *  module init and reads padi's honest `startedAt` off the bound session's control-core
 *  `hello`); clients read-only and render `now − startedAt`. kaval's boot time is NOT
 *  here — it already rides `daemonStatus.startedAt` (the Kaval dialog's uptime source),
 *  so this cell carries only the two processes that lacked one.
 *
 *  Honesty (#1034): `server` is `null` until the first server yield — an epoch of `0`
 *  is a real (if absurd) timestamp, not a safe in-band "unknown" sentinel, so the
 *  pre-yield state is the same honest `null` its `padi` sibling already uses, never a
 *  bogus multi-decade uptime climbing off `now − 0`. `padi` is `null` whenever padi is
 *  unbound (the (re)connecting / dropped binding) — an honest "unknown", never a fake
 *  `0`, and it re-reads a FRESH boot time when a respawned padi (a new process) binds. */
export const ProcessStartedAtSchema = Schema.Struct({
  server: Schema.NullOr(Schema.Number),
  padi: Schema.NullOr(Schema.Number),
});
export type ProcessStartedAt = typeof ProcessStartedAtSchema.Type;

/**
 * Wire-facing convergence identity — the same two axes the framework's
 * `ConvergenceIdentity` uses (`@kolu/surface-daemon`). Carried as data on every
 * arm that has a running/expected daemon; never padded with `Schema.Null`.
 */
export const DaemonBuildSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("known"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("off-nix") }),
]);
export type DaemonBuildWire = typeof DaemonBuildSchema.Type;

export const ConvergenceIdentitySchema = Schema.Struct({
  contractVersion: Schema.String,
  build: DaemonBuildSchema,
});
export type ConvergenceIdentityWire = typeof ConvergenceIdentitySchema.Type;

/**
 * Drain-budget instance key on the wire — named instance or `pre-instance`
 * (absent startedAt = older daemon). Never an overloaded null.
 */
export const InstanceKeySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("instance"),
    key: Schema.Union([Schema.String, Schema.Number]),
  }),
  Schema.Struct({ kind: Schema.Literal("pre-instance") }),
]);
export type InstanceKeyWire = typeof InstanceKeySchema.Type;

/** A STANDING, user-visible convergence anomaly the (remote) binder entered — the dialog
 *  shows it so nothing is "magically swallowed" into server logs. `null`/absent = the
 *  healthy converged case (no banner). Rides {@link DaemonInventorySchema.boundPadi}
 *  because that is the ONE binder→dialog channel orthogonal to the liveness gate: an
 *  `adopted-stale` keeps the connection `connected` (canvas alive) yet must still say WHY,
 *  which the connection cell (gated to `state === "connected"`) structurally cannot.
 *
 *  The wire shape **is** the framework's `ConvergenceAnomaly` union (plus app-only
 *  `link-failed`). Each arm carries its own typed evidence — no `Schema.Null` padding,
 *  no converter that throws facts away. Discriminant is `kind` (same as the framework).
 *  A UI must never parse `detail`; it reads the typed fields. */
export const PadiConvergenceSchema = Schema.Union([
  Schema.Struct({
    /** A build-mismatched survivor we could not drain-replace within the budget —
     *  we RIDE it, canvas works. Evidence: running + expected identities. */
    kind: Schema.Literal("adopted-stale"),
    running: ConvergenceIdentitySchema,
    expected: ConvergenceIdentitySchema,
    detail: Schema.String,
  }),
  Schema.Struct({
    /** An incompatible padiSurface contract (binder older) we won't adopt. */
    kind: Schema.Literal("skew-refused"),
    running: ConvergenceIdentitySchema,
    expected: ConvergenceIdentitySchema,
    detail: Schema.String,
  }),
  Schema.Struct({
    /** Drain/budget give-up that left canvas dead — typed cause evidence. */
    kind: Schema.Literal("unconverged"),
    /** null when running identity is honestly unknown (e.g. initial probe failed). */
    running: Schema.NullOr(ConvergenceIdentitySchema),
    expected: ConvergenceIdentitySchema,
    cause: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("budget-exhausted"),
        axis: Schema.Literals(["contract", "build"]),
        attempts: Schema.Number.check(Schema.isInt()),
        maxAttempts: Schema.Number.check(Schema.isInt()),
      }),
      Schema.Struct({
        kind: Schema.Literal("drain-not-taken"),
        axis: Schema.Literals(["contract", "build"]),
        ceilingMs: Schema.Number,
        rejection: Schema.NullOr(Schema.String),
      }),
      Schema.Struct({
        kind: Schema.Literal("adopt-bind-failed"),
        axis: Schema.NullOr(Schema.Literals(["contract", "build"])),
      }),
      Schema.Struct({ kind: Schema.Literal("identity-unverifiable") }),
      Schema.Struct({
        kind: Schema.Literal("probe-failed"),
        message: Schema.String,
      }),
      Schema.Struct({
        /** The daemon at our rendezvous speaks a protocol EPOCH this supervisor
         *  cannot decode (PLAN D6 / #3) — an explicit first-frame decode failure
         *  from a peer whose gate file is ours and whose pid we verified. NOT a
         *  version skew: a version is something you read off a wire you can speak,
         *  which is why it is its own cause rather than a widened `probe-failed`
         *  (that arm still protects a foreign socket-squatter from SIGTERM).
         *
         *  The disposition is TAKEOVER (PLAN D6 / Wave A) — stop the verified
         *  holder by signal and start a daemon of this epoch in its place — so
         *  this cause reaches a card only for the ONE residual it cannot act on:
         *  the gate stopped naming the classified pid between the observation and
         *  the kill, so NOTHING was signalled. The typed evidence is what the card
         *  shows — which socket, which gate, which pid was classified. */
        kind: Schema.Literal("unspeakable-protocol"),
        socketPath: Schema.String,
        gatePath: Schema.String,
        pid: Schema.Number.check(Schema.isInt()),
      }),
    ]),
    detail: Schema.String,
  }),
  Schema.Struct({
    /** Another supervisor is respawning this host's padi — fail-honest, never ride
     *  a contested build. Evidence: drained + observed instance keys. */
    kind: Schema.Literal("cross-supervisor"),
    drained: InstanceKeySchema,
    observed: InstanceKeySchema,
    running: ConvergenceIdentitySchema,
    detail: Schema.String,
  }),
  Schema.Struct({
    /** The ssh link gave up for good. App-only; not a framework convergence
     *  verdict. WHY it gave up (stalled vs setup kept failing) is the session's
     *  own `cause` on its `failed` state — read there, never copied here. */
    kind: Schema.Literal("link-failed"),
    detail: Schema.String,
  }),
]);
export type PadiConvergence = typeof PadiConvergenceSchema.Type;

/** Where kolu-server's padi is bound — and, when that is NOT the machine kolu-server
 *  itself runs on, its own-machine scan. The discriminant makes the coupling a TYPE, not
 *  prose: `local` carries no scan (kolu is bound to the local padi, whose `hostInventory`
 *  member already describes this machine — a second copy would show two lists for one
 *  truth), and `remote` ALWAYS carries both the `host` and the `localScan`. The illegal
 *  pairings — a local binding with a scan, or a remote binding missing its host/scan — are
 *  UNREPRESENTABLE, so a future writer cannot drift them apart. The BOUND host's own
 *  daemons never ride this cell either way: they ride padiSurface's `hostInventory` member
 *  (works local and remote). `local` is the honest pre-first-sample default. */
export const DaemonBindingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("local") }),
  Schema.Struct({
    kind: Schema.Literal("remote"),
    /** The ssh host the padi is bound to (`KOLU_PADI_HOST`) — drives the dialog's
     *  machine labels ("daemons on <host>" + "this machine, not the bound host"). */
    host: Schema.String,
    /** kolu-server's scan of the machine it ITSELF runs on — NOT the bound host, so a
     *  leaked daemon on the box you're actually using stays visible. The same @kolu/padi
     *  scanner the member uses, marking NONE active (kolu is bound elsewhere). */
    localScan: HostDaemonInventorySchema,
  }),
]);
export type DaemonBinding = typeof DaemonBindingSchema.Type;

export const DaemonInventorySchema = Schema.Struct({
  /** The binding + (remote-only) own-machine scan — see {@link DaemonBindingSchema}. */
  binding: DaemonBindingSchema,
  /** The BOUND padi's honest identity off its control-core `hello` — `surfaceVersion` +
   *  `buildCommit` — for BOTH arms (local socket OR remote ssh). The Padi dialog's
   *  version chip + build-commit row read THIS, not the local-scan `active` row: under a
   *  remote binding no locally-discovered padi is kolu's active one, so that row is null
   *  and the identity must instead ride the bound session's readouts (which work over
   *  ssh). `null` before the first sample / while padi is unbound with nothing to report.
   *
   *  There is EXACTLY ONE way to say "nothing to report": the top-level `null` above —
   *  never the inner object with all three of `surfaceVersion`/`buildCommit`/`convergence`
   *  also null. Without the `.refine` below, both shapes typecheck and mean the same
   *  thing, so a future writer could drift between them for no reason; the publisher
   *  (`server/src/padi/daemonInventory.ts`) already special-cases "all three null → publish
   *  `null` itself" for exactly this reason — the refine makes that the ONLY legal
   *  encoding rather than a convention a future call site could quietly break. */
  boundPadi: Schema.NullOr(
    Schema.Struct({
      surfaceVersion: Schema.NullOr(Schema.String),
      buildCommit: Schema.NullOr(Schema.String),
      /** A STANDING convergence anomaly (adopted-stale / skew-refused / unconverged /
       *  link-failed), or null when converged/healthy. So the dialog surfaces a degraded
       *  bind — build mismatch, contract skew, drain-failure, provisioning failure — as a
       *  visible state, not just server logs. Non-null even when the identity above is null
       *  (a refused/failed bind has a reason but no adopted identity). */
      convergence: Schema.NullOr(PadiConvergenceSchema),
    }).check(
      // The cross-field rule, as a filter returning the SAME user-visible message
      // zod's `.refine` carried (`undefined` = the value passes).
      Schema.makeFilter((v) =>
        v.surfaceVersion !== null ||
        v.buildCommit !== null ||
        v.convergence !== null
          ? undefined
          : "boundPadi: nothing to report is the top-level null, not an inner object with every field null",
      ),
    ),
  ),
});
export type DaemonInventory = typeof DaemonInventorySchema.Type;

// ── Port forwards (PRT2) ──────────────────────────────────────────────
//
// The doors kolu's server holds open so a port that answers only on some other
// machine's loopback answers on the name in the viewer's address bar. The
// MECHANISM is `@kolu/port-forward` (an ssh child per remote forward, an
// in-process relay for the kolu host's own loopback); what lives here is only
// the wire shape kolu's UI renders and acts on.
//
// They ride koluSurface rather than padi's, and that is the honest home: the
// listener is on the KOLU SERVER's machine, opened by the kolu server process,
// and dies with it. A forward for a remote host's port is not a fact about that
// host — it is a fact about this server.

/** WHY a forward exists, which is the whole of its death policy.
 *
 *  `auto` — kolu opened it because someone clicked a port chip. It is a
 *  convenience attached to a listener the scanner can see, so when the scanner
 *  reports that listener gone the door has nothing left behind it and closes.
 *  `manual` — someone asked for this target by name (⌘K, or the Inspector's
 *  "Forward a port…" row). It may point at something no scanner watches — a port
 *  outside every terminal's subtree, a service started before kolu — so nothing
 *  but an explicit cancel or the host's departure may close it. Guessing here
 *  would silently close the forward a user deliberately set up. */
export const ForwardOriginSchema = Schema.Literals(["auto", "manual"]);
export type ForwardOrigin = typeof ForwardOriginSchema.Type;

/** One live forward, as every kolu surface renders it. */
export const KoluForwardSchema = Schema.Struct({
  /** The forward map's own key, and the handle `forwards.cancel` takes. Opaque
   *  to the client on purpose: it is the library's identity for this target, so
   *  a row cancels exactly what it displays with no re-derivation in between. */
  key: Schema.String,
  /** WHOSE host the far end is on — the kolu host key, not an ssh string, so a
   *  row can be filtered to the active terminal's host without parsing. */
  host: HostKeySchema,
  /** The port on `host` that the forward points at. */
  remotePort: TcpPortSchema,
  /** The port it answers on, on every interface of the KOLU SERVER's host —
   *  the number that goes in the URL. */
  localPort: TcpPortSchema,
  origin: ForwardOriginSchema,
  /** Epoch ms when the listener came up — what an "up 12m" column renders. */
  createdAt: Schema.Number,
});
export type KoluForward = typeof KoluForwardSchema.Type;

/** Every live forward, oldest first. A plain array rather than a collection:
 *  the whole set is a handful of rows, every consumer renders all of them
 *  (filtered by host at most), and there is no per-key subscription anyone
 *  wants. */
export const ForwardsSchema = Schema.Array(KoluForwardSchema);
export type Forwards = typeof ForwardsSchema.Type;

/** What `forwards.create` takes. `origin` is the CALLER's to declare because only
 *  the caller knows why it is asking — a chip click is `auto`, a typed target is
 *  `manual` — and that reason is what decides whether the forward may be closed
 *  without being asked. */
export const ForwardCreateInputSchema = Schema.Struct({
  host: HostKeySchema,
  port: TcpPortSchema,
  origin: ForwardOriginSchema,
});
export type ForwardCreateInput = typeof ForwardCreateInputSchema.Type;

/** What `forwards.cancel` takes — the key off the row being cancelled. */
export const ForwardCancelInputSchema = Schema.Struct({ key: Schema.String });

/** Fields `key` already determines, so comparing them adds nothing: `targetKey`
 *  encodes `local:<port>` / `remote:<host>:<port>`, so two rows agreeing on
 *  `key` cannot disagree on either.
 *
 *  Excluding them is what keeps the read-off-the-schema promise below TRUE.
 *  `host` is the one object-valued field, and comparing it needed a hand-coded
 *  arm — which quietly made the promise false, because the NEXT object-valued
 *  field would fall through to `===`, compare by reference across freshly minted
 *  rows, never match, and silently stop the dedup with nothing to report why. */
const FORWARD_KEYS_DETERMINED_BY_KEY = new Set(["host", "remotePort"]);

/** The comparison keys, READ OFF the schema so a new `KoluForward` field is
 *  compared with no second edit here — the `PORT_INFO_KEYS` mechanism
 *  (`@kolu/terminal-vocab` ports vocabulary), for its reason: this is a DEDUP gate, so a field it
 *  does not compare is a field whose changes are swallowed, with nothing anywhere
 *  to report why the row never updated. (`Schema.Struct` spells its field map
 *  `.fields`, which is zod's `.shape` under the new schema library.) */
const FORWARD_KEYS = Object.keys(KoluForwardSchema.fields).filter(
  (k) => !FORWARD_KEYS_DETERMINED_BY_KEY.has(k),
) as (keyof KoluForward)[];

/** Are two forward lists the same fact? The cell's wire dedup point: the list is
 *  republished whenever the map moves, and a re-publish that changes nothing
 *  would tick every reader. Field-wise rather than `JSON.stringify` because key
 *  order in a serialization is not a fact. */
export function sameForwards(a: Forwards, b: Forwards): boolean {
  return (
    a.length === b.length &&
    a.every((f, i) => {
      // `noUncheckedIndexedAccess` types `b[i]` as possibly `undefined`; the
      // guard below is what makes that honest rather than a `b[i]!` the
      // compiler can't verify — `a.length === b.length` (checked above) means
      // it never actually fires, but the type system has no way to know that.
      const g = b[i];
      if (g === undefined) return false;
      // Every compared field is a PRIMITIVE, which is what makes the
      // read-off-the-schema promise true: a new field is covered here with no
      // second edit. `host` and `remotePort` are deliberately not in the set —
      // both are fully determined by `key` (`targetKey` encodes
      // `local:<port>` / `remote:<host>:<port>`), so comparing them adds
      // nothing, and `host` being an object needed a hand-coded arm that
      // quietly made the promise false: the NEXT object-valued field would
      // have fallen through to `===`, compared by reference across freshly
      // minted rows, never matched, and silently stopped the dedup.
      return FORWARD_KEYS.every((k) => f[k] === g[k]);
    })
  );
}

/** The honest pre-sample default — `local` binding (no own-machine scan to show yet),
 *  `boundPadi` null. The sampler's T+0 tick replaces it with the real binding at once; a
 *  fresh subscription renders no fabricated daemons until then. */
export const DEFAULT_DAEMON_INVENTORY: DaemonInventory = {
  binding: { kind: "local" },
  boundPadi: null,
};

/** Two per-process RSS readings render the same whole-MiB figure — same status and,
 *  when `ok`, the same whole MiB (an `absent`/`error` pair carries no number
 *  to compare). */
function rssMiBEqual(a: ProcessRss, b: ProcessRss): boolean {
  if (a.status !== b.status) return false;
  if (a.status === "ok" && b.status === "ok") {
    return mibOf(a.rssBytes, 0) === mibOf(b.rssBytes, 0);
  }
  return true;
}

/** Two readouts are equal when all three processes render the same whole-MiB figure
 *  — the `processMemory` cell's `equals`, so a sub-MiB RSS wobble never re-publishes
 *  to every connected client. Declared HERE at the spec (the derived poll cell is
 *  the one writer, per the reactive bridge's "equals lives at the member, once"
 *  law) and built on `@kolu/byte-units`' `mibOf` — the rounding the rail's
 *  `formatMiB(bytes, 0)` renders with — so the dedup boundary and the
 *  client's rendered figure are one computation. */
export function processMemoryMiBEqual(
  a: ProcessMemory,
  b: ProcessMemory,
): boolean {
  return (
    mibOf(a.serverRssBytes, 0) === mibOf(b.serverRssBytes, 0) &&
    rssMiBEqual(a.padi, b.padi) &&
    rssMiBEqual(a.kaval, b.kaval)
  );
}

export interface KoluBuildInfo extends BuildInfo {
  /** App version (X.Y.Z) — the rail's `srv` column shows it as `vX.Y.Z` beside the
   *  commit. Optional only in the library-seeded default (`{ commit }`); once
   *  the async buildInfo patch resolves it's always present — `pkg.version`,
   *  even in dev. The `expectedKaval` axis this cell once carried moved to padi's
   *  `status` cell in W1.R7 (so a kaval read no longer crosses `packages/server`). */
  version?: string;
}

export const koluBuildInfo = defineBuildInfo<KoluBuildInfo>({
  schema: Schema.Struct({
    commit: Schema.String,
    // `optionalKey`, never `optional` (#17): the key is ABSENT on a
    // library-seeded default, and it must stay absent on the wire rather than
    // round-tripping through an explicit `null`.
    version: Schema.optionalKey(Schema.String),
  }),
  default: { commit: "" },
});

// ── The surfaces ──────────────────────────────────────────────────────
//
// kolu serves TWO sibling surfaces over one transport (kolu#1197, R8) — plus the
// `padi` sibling kolu-server adds locally (`server/src/surface.ts`):
//
//   - `koluSurface` — the primitives kolu OWNS that are NOT part of the terminal
//     domain: the `preferences` + `processMemory` + `padiLink` + `processStartedAt`
//     cells, and the Conductor's `works` + `memberReadings` collections.
//     Served under the `kolu` key. Every terminal-DERIVED member (`activityFeed`, `session`,
//     the `terminalExit` event, the per-terminal record, urgency, daemon status,
//     the expected-kaval axis) relocated to `@kolu/padi` (the package-boundary
//     seal) — so koluSurface has NO events, and the terminal RECORD rides
//     padi's `terminals` collection, not here. The collections it DOES serve are
//     the Conductor's record, which is kolu's own and no terminal's.
//   - `surfaceAppSurface_kolu` — surface-app's COMPLETE surface (the
//     build-identity `buildInfo` cell — `commit` + `version`). Served under the
//     `surfaceApp` key; its wire path is `surface.surfaceApp.buildInfo`. The restart
//     axis is the RESERVED `surface.surfaceApp.system.identity` every surface carries. The `expectedKaval` axis
//     it once extended `buildInfo` with moved to padi's `status` cell (W1.R7).
//
// The GENERIC `@kolu/terminal-vocab` surface is no longer served here: kolu's
// own client reads padi's server-composed `terminals` collection, so kolu-server's
// dormant `terminalWorkspace` sibling had zero consumers and was retired (W1.R7).
// Its `terminalWorkspaceSurface` — and the `pulam` daemon that once served it —
// were BURIED at padi W2.3; the per-host terminal surface is `padiSurface` now.
//
// They are NOT merged — `composeSurfaceContracts` / `implementSurfaces` /
// `surfaceClients` multiplex them, each namespaced by its key. Each is already a
// complete surface; we serve them as siblings rather than splicing their halves
// into one surface.

/** surface-app served as a sibling, extended with kolu's build identity. */
export const surfaceAppSurface_kolu = surfaceAppSurfaceWith(koluBuildInfo);

/** The primitives kolu OWNS that are NOT part of the terminal domain —
 *  `preferences` (local-authority user prefs), `processMemory` (the live
 *  server+kaval RSS rail metric), `padiLink` (kolu-server's live view of its
 *  binding to padi — a #1034 canvas-honesty leg), and `processStartedAt` (the
 *  server + padi boot times the rail renders as uptime). Every terminal-DERIVED wire member —
 *  `activityFeed`, `session`, the `terminalExit` event, the terminal record,
 *  urgency, daemon status — now rides `padiSurface` (the package-boundary seal):
 *  only the conf-store STORAGE for session/activityFeed stays kolu-server-side
 *  (injected INTO padi at boot) until W2.2 gives padi its own state-root. So this
 *  surface serves NO events, and its only collections are the Conductor's own
 *  record (`works`, `memberReadings`) — kolu's, not the terminal domain's.
 *  surface-app's buildInfo/identity ride the sibling surface above, not here. */
export const koluSurface = defineSurfaceWithPolicy<ToastOnlyPolicy>()({
  cells: {
    /** User preferences — local-authority on the client; server-canonical
     *  on disk. Storage is flat (no discriminated-union subtrees), so the
     *  spec's `patch` is the only merge path — both server and client run
     *  it via `applyPatch` defaulting from the spec. */
    preferences: {
      schema: PreferencesSchema,
      default: DEFAULT_PREFERENCES,
      patchSchema: PreferencesPatchSchema,
      patch: applyPreferencesPatch,
      // `test__set` exposed for e2e fixtures.
      verbs: ["get", "patch", "test__set"],
      // Local-authority on the client (optimistic writes, server-canonical on disk);
      // the coalesce window trailing-debounces size drags (#1041). NO `initial` — the
      // local store seeds from the mandatory `default` above. `onError` covers both a
      // subscription drop and a coalesced-flush failure.
      client: {
        authority: "local",
        coalesceMs: 150,
        onError: { kind: "toast", label: "Preferences" },
      },
    },

    /** The viewer's raw OS light/dark reading (see {@link ViewerModeSchema}) —
     *  published by the browser, remembered on disk by kolu-server, and consulted
     *  ONLY when `colorScheme === "system"`. It rides beside `preferences`
     *  because it is the other input to {@link resolveNewTerminalPolicy}, but it
     *  is deliberately NOT a preference field: nobody chooses it, and a headless
     *  face (MCP, CLI) has no reading of its own to offer — it uses the last one a
     *  browser reported. Server-authority (a scalar cell cannot be
     *  local-authority) and writable, so the browser publishes with a plain `set`.
     *  `default: "dark"` matches `DEFAULT_PREFERENCES.colorScheme`, so a server
     *  that has never seen a browser resolves exactly as a default install does. */
    viewerMode: {
      schema: ViewerModeSchema,
      default: "dark" satisfies ViewerMode,
      // The one wire dedup point: a browser re-publishing the same reading (every
      // reconnect does) never re-notifies, and never re-fires the policy push.
      equals: (a, b) => a === b,
      verbs: ["get", "set"],
      client: { onError: { kind: "toast", label: "Viewer mode" } },
    },

    /** The harnesses agent-distro's package brings (see
     *  {@link AgentDistroListingSchema}) — read once at boot off the floor's
     *  `versions`, seeded into an in-memory store, never written after.
     *  Read-only on the client. */
    agentDistroListing: {
      schema: AgentDistroListingSchema,
      default: { kind: "unavailable" } satisfies AgentDistroListing,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Agents listing" } },
    },

    /** Whether each profile of the Agents setting builds (see
     *  {@link AgentProfilesSchema}) — kolu-server's answer from locking and
     *  building it for its own system: pending, resolved (its name,
     *  description and locked revision) or failed (Nix's own words).
     *  Written only by kolu-server's delivery; read-only on the client, where
     *  each profile's entry in Settings shows it. */
    agentProfiles: {
      schema: AgentProfilesSchema,
      default: [] satisfies AgentProfiles,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Agents profiles" } },
    },

    /** Live process-memory readout (kolu-server + padi + kaval RSS) for the rail.
     *  A DERIVED poll cell (`derived.cell(source(...))` in `server/src/index.ts`), so
     *  the reactor graph is the one writer — no ctx `.set`; clients read-only. It
     *  samples kolu-server's own RSS and FOLDS IN padi's `{ padi, kaval }` reading off
     *  the re-served padi surface — `padi`/`kaval` are `absent` until the first fold,
     *  and whenever padi is down. */
    processMemory: {
      schema: ProcessMemorySchema,
      default: {
        serverRssBytes: 0,
        padi: { status: "absent" },
        kaval: { status: "absent" },
      } satisfies typeof ProcessMemorySchema.Type,
      // Whole-MB dedup — a DERIVED poll cell (`derived.cell(source(...))` in
      // `server/src/index.ts`), so the graph is the one writer and `equals` is the
      // ONE wire dedup point, declared here at the member (the reactive bridge's law).
      // A sub-MiB RSS wobble never re-publishes to every connected client.
      equals: processMemoryMiBEqual,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Memory readout" } },
    },

    /** kolu-server's live view of its binding to the local padi (see
     *  {@link PadiLinkSchema}). Server-authored — a DERIVED PUSH cell scanning the bound
     *  padi's `onState` (`server/src/surface.ts`), so the reactor graph is the one writer
     *  (no ctx `.set`); clients read-only. The client folds it into the warming/degraded
     *  canvas so a padi drop shows an honest connecting state, never a frozen-but-live
     *  world (#1034). Gate-closed default `connecting`, so a fresh subscription reads
     *  "coming up" before the first transition rather than a premature `connected`. */
    padiLink: {
      schema: PadiLinkSchema,
      default: "connecting" satisfies PadiLink,
      // The derived cell's one wire dedup point: a repeated same-link transition
      // (onState fires once per endpoint status, several map to the same padiLink) never
      // re-publishes to every connected client.
      equals: (a, b) => a === b,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "padi link status" } },
    },

    /** Live boot-time readout (kolu-server + padi) for the rail's uptime (see
     *  {@link ProcessStartedAtSchema}). Server-authored — a DERIVED PUSH cell scanning the
     *  SAME padi `onState` that drives `padiLink` (`server/src/surface.ts`), so the graph
     *  is the one writer (no ctx `.set`); clients read-only. The `{ server: null, padi:
     *  null }` default is the honest pre-yield "unknown" for BOTH legs — no `0` sentinel
     *  (the rail gates a `null` out rather than rendering a bogus uptime off a fabricated
     *  boot time). */
    processStartedAt: {
      schema: ProcessStartedAtSchema,
      default: {
        server: null,
        padi: null,
      } satisfies typeof ProcessStartedAtSchema.Type,
      // The derived cell's one wire dedup point: a transition that leaves both boot times
      // unchanged never re-publishes.
      equals: (a, b) => a.server === b.server && a.padi === b.padi,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Uptime readout" } },
    },

    /** The host-daemon inventory — every running kaval + padi on this host, each
     *  marked whether kolu's bound padi owns it (see {@link DaemonInventorySchema}).
     *  Server-authored diagnostic readout — a DERIVED poll cell
     *  (`derived.cell(source(...))` in `server/src/index.ts`), so the reactor graph is
     *  the one writer (no ctx `.set`); clients read-only.
     *  The Kaval/Padi dialogs list it so a LEAKED post-upgrade daemon — invisible in
     *  the UI before, surfaced only by a `kaval-tui` CLI error — is diagnosable at a
     *  glance. Presentation data, so it rides koluSurface like memory/uptime — NOT a
     *  padiSurface member. Empty-lists default is the honest pre-sample "unknown". */
    daemonInventory: {
      schema: DaemonInventorySchema,
      default: DEFAULT_DAEMON_INVENTORY,
      // Structural dedup — a DERIVED poll cell (`derived.cell(source(...))` in
      // `server/src/index.ts`), so the graph is the one writer and `equals` is the
      // ONE wire dedup point, declared here at the member (the reactive bridge's law).
      // A steady-state re-enumeration (the daemon set changes rarely) never
      // re-publishes to every connected client — a shallow JSON compare is fine (the
      // lists are tiny, a handful of daemons at most).
      equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Daemon inventory" } },
    },

    /** Every port forward this kolu server currently holds open (PRT2) — see
     *  {@link KoluForwardSchema}. Server-authored: a DERIVED POLL cell scanning
     *  the forward map's own change feed (`server/src/surface.ts`), so the
     *  reactor graph is the one writer and clients are read-only. Mutations go
     *  through the `forwards.create` / `forwards.cancel` procedures below.
     *
     *  Empty-list default is the honest pre-first-frame state AND the honest
     *  steady state — unlike a port SAMPLE there is no "we could not look" arm to
     *  miss, because this is not an observation of the world: it is this
     *  process's own map, which it always knows exactly. */
    forwards: {
      schema: ForwardsSchema,
      default: [] satisfies Forwards,
      // The derived cell's one wire dedup point, declared at the member (the
      // reactive bridge's law). The map republishes on every move; a move that
      // leaves the rendered list identical never reaches a client.
      equals: sameForwards,
      // A row IS its `key` — the forward map's own identity for the target (see
      // {@link KoluForwardSchema}), and the handle its cancel button carries. So
      // the client's store merges these rows BY it rather than replacing them:
      // `ForwardRows`' `<For>` keys by reference, and without the declaration a
      // frame moving ONE forward rebuilt the DOM of ALL of them — dropping the
      // "Copied" tick on a row somebody had just copied, and any hover or focus
      // sitting on another. `equals` above stops the frames that say nothing;
      // this decides what a frame that DOES say something is allowed to disturb.
      arrayKey: "key",
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Port forwards" } },
    },
    /** THE CONDUCTOR — kolu's one ACP conversation, as a value.
     *
     *  kolu-server holds one Claude session whose hands are kolu's own MCP
     *  face lifted over the host map, and this cell is everything about it
     *  that is not a transcript row: the phase chip, the model and its context
     *  meter, the adapter's advertised options and commands, the MCP roster,
     *  what is still out, the open asks (whose COUNT is the chrome-bar badge —
     *  derived from the list, never a second number on the wire), the fleet it
     *  has touched, and the sign-in state. Read-only on the client: every
     *  write goes through the `conductor` procedure namespace, because a
     *  conversation is a thing you ask rather than a value you set. */
    conductor: {
      schema: ConductorStateSchema,
      default: DEFAULT_CONDUCTOR_STATE,
      verbs: ["get"],
      // A PLAIN toast, not padi's host-qualified one: `koluSurface` is served
      // by one process and `hostToast` has no host to name here — which is
      // exactly right for this member, because there is now one conversation
      // rather than one per host.
      client: { onError: { kind: "toast", label: "Conductor" } },
    },
    /** THE CONDUCTOR'S MEMORY — what is remembered, and the proposals
     *  waiting on the human. Its own cell rather than a field of `conductor`:
     *  it outlives every session, and it moves when a person chooses, not on
     *  the conversation's keystrokes. */
    conductorMemory: {
      schema: ConductorMemoryViewSchema,
      default: EMPTY_MEMORY_VIEW,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Memory" } },
    },
  },

  collections: {
    /** THE WORKS — every piece of work the Conductor opened, as kolu stores
     *  it, keyed by work id. Their own member rather than a field of
     *  `conductor`: a work outlives the conversation that opened it ("New
     *  session" clears the conversation, never the work), and every mark on a
     *  dock row or a tile reads membership from here.
     *
     *  A COLLECTION rather than one cell holding the list, because the list is
     *  long-lived and moves in one place at a time: an agent-state event on one
     *  piece of work sent the whole list — the twenty finished ones included —
     *  to every connected browser, and an agent that stops every minute for a
     *  day is tens of thousands of those. Keyed, a work that moved sends
     *  itself.
     *
     *  Read-only: the record is written by the Conductor's open/join calls and
     *  by what kolu observes, and the human's part is answering its questions
     *  (and taking a terminal over — `conductor.takeOver` below). */
    works: {
      keySchema: Schema.String,
      schema: WorkSchema,
      verbs: ["keys", "get"],
      client: { onError: { kind: "toast", label: "Works" } },
    },
    /** WHICH WORK EACH MEMBER TERMINAL IS IN — one entry per member, keyed by
     *  its `<host>/<id>` ref, holding the work it belongs to, its role, when
     *  it joined and where it is working.
     *
     *  ITS OWN COLLECTION, and that is what makes "a terminal is in at most
     *  one piece of work" true rather than checked: membership is one row
     *  under one key, so a terminal cannot be listed inside two works. A
     *  terminal with no row is a terminal no work has — and an open work with
     *  no rows pointing at it is the "no terminals" card. */
    workMembers: {
      keySchema: Schema.String,
      schema: WorkMemberSchema,
      verbs: ["keys", "get"],
      client: { onError: { kind: "toast", label: "Works" } },
    },
    /** HOW EACH MEMBER TERMINAL STANDS — one entry per terminal the watch has
     *  read in THIS process, keyed by its `<host>/<id>` ref. Runtime only and
     *  never stored: an absent key is "not read yet", never "0s".
     *
     *  Beside the works rather than inside them for the reason they are two
     *  members at all: a member's level moves on the terminal's clock (every
     *  keystroke an agent answers), the record on the work's, and a reader of
     *  one has no business re-receiving the other. */
    memberReadings: {
      keySchema: Schema.String,
      schema: MemberReadingSchema,
      verbs: ["keys", "get"],
      client: { onError: { kind: "toast", label: "Works" } },
    },
    /** EACH WORK'S PULL REQUEST, LIVE — the forge's last answer for the
     *  work's own `(repo, branch)`, keyed by work id: what the card's PR
     *  mark, its link and the check count beside "CI running" are drawn
     *  from. Runtime only and never stored. A key is present exactly while
     *  its work is an open branch work and the work's own watch has read its
     *  branch in this process. Written only by the work's PR watch
     *  (`observedPr`), never off a member terminal's record: a terminal may
     *  stand on any branch, and a work's PR is its branch's. */
    workPrs: {
      keySchema: Schema.String,
      schema: PrResultSchema,
      // A CHECK IS ITS NAME — the only array inside a PR reading is its
      // per-check breakdown, and the forge's name for a check is what
      // identifies it (`CheckRunSchema.name`, required and non-nullable). So
      // the client's store merges those rows BY it: a frame that moved the
      // PR's title, its review decision or one check's outcome keeps every
      // other check's row rather than replacing the list, and the Work
      // section's `<For>` — keyed by the same name — keeps the rows a reader
      // is looking at.
      arrayKey: "name",
      verbs: ["keys", "get"],
      client: { onError: { kind: "toast", label: "Works" } },
    },
    /** WHERE EACH WORK'S CODE VIEW STANDS — its mode and the file open in
     *  each mode, keyed by work id. Its own member rather than a field of the
     *  work: a person moves it on every file click, and a work republished on
     *  each would send the whole record to every browser. A work with no
     *  entry has never had its view moved. An entry lives exactly as long as
     *  its work. Written only by `conductor.setWorkCodeView`. */
    workCodeViews: {
      keySchema: Schema.String,
      schema: WorkCodeViewSchema,
      verbs: ["keys", "get"],
      client: { onError: { kind: "toast", label: "Works" } },
    },
  },
  streams: {
    /** The conductor's transcript — an EXPLICITLY discriminated
     *  snapshot-then-deltas feed. The snapshot is only ever the first frame of
     *  a FRESH stream, and a replayed one spliced into a live stream would
     *  double every row a reducer had already upserted. */
    conductorTranscript: {
      inputSchema: Schema.Struct({}),
      outputSchema: ConductorFrameSchema,
    },
  },

  procedures: {
    /** Open and close forwards. These are kolu-server's own acts on its own
     *  machine — no host is asked for permission, because the listener is HERE —
     *  which is why they sit on koluSurface beside the cell they move, rather
     *  than on the per-host padi surface. */
    forwards: {
      /** Open a forward for `(host, port)`, or return the live one if there
       *  already is one. Idempotent by target, so a double-clicked chip opens one
       *  door. Rejects if the door cannot be opened, with the mechanism's own
       *  reason (a refused host, no ssh on PATH, a tunnel that never came up). */
      create: {
        input: ForwardCreateInputSchema,
        output: KoluForwardSchema,
      },
      /** Take down the forward with this key. Rejects if there is no such key —
       *  nothing is "already fine" about cancelling a forward that was never
       *  there; it means the caller's view of the list disagrees with the map. */
      cancel: { input: ForwardCancelInputSchema },
    },
    /** Agents: kolu-server delivers agent-distro's package, and the profiles
     *  it builds, to every host. */
    agentDistro: {
      /** Deliver the newest agents now — to `host`, or to every connected host
       *  for `null` — reading upstream's index and locking every profile
       *  afresh. Answers once the
       *  delivery has started; each host's padi cells say how it ends. A host
       *  already being delivered to keeps its delivery. A no-op while agents
       *  are off, or on a kolu built without agents. */
      deliver: {
        input: Schema.Struct({ host: Schema.NullOr(HostKeySchema) }),
      },
    },
    /** Talking to kolu's conductor. Every one of these is a REQUEST of a
     *  conversation rather than a write of a value, which is why the cell
     *  beside them is read-only.
     *
     *  `prompt` never refuses for being busy: the queue is the AGENT'S, so a
     *  message sent mid-turn goes out immediately as a plain `session/prompt`
     *  and waits there — nothing is held on this side, which is also why
     *  `cancel` has nothing to throw away. */
    conductor: {
      prompt: {
        input: ConductorPromptInputSchema,
        output: ConductorPromptOutputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** ONE CHUNK of a file on its way up, ahead of the `prompt` that names
       *  it. Sequential per attachment: the server appends to one growing
       *  file, so two chunks in flight interleave and corrupt it with nobody
       *  the wiser. Refusable because every reason to say no here is one a
       *  person must read — an id that is not a filename, an `appendTo` that
       *  points outside the attachments directory, or a file that grew past
       *  the per-attachment cap as it was written. */
      attach: {
        input: ConductorAttachInputSchema,
        output: ConductorAttachOutputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      cancel: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** Settle one ask. `answers: null` DECLINES it. Refusable: two tabs
       *  looking at the same conversation settle the same ask, and the loser
       *  is told the agent is no longer asking — a server that let that escape
       *  undeclared would crash a caller doing the ordinary thing. */
      answer: {
        input: ConductorAnswerInputSchema,
        output: ConductorAnswerOutputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** ANSWER ONE OF KOLU'S OWN QUESTIONS ABOUT A PIECE OF WORK — from the
       *  card, the chat, the reader or its pop-out window. The decision is
       *  written on the work and the conversation is WOKEN with what was
       *  said; nothing was waiting on it, so nothing is released.
       *
       *  `ConductorRefused` ALONE, deliberately, exactly as the two hand-over
       *  verbs are: a person reading a plan must be able to approve it while
       *  the conversation is down, signed out or busy. The refusals are the
       *  work's own ("there is no piece of work called…").
       *
       *  Answering the same ask twice is NOT a refusal: the loser is told
       *  `settled: false`, because two tabs (or a card and a pop-out) looking
       *  at the same question is the ordinary thing. */
      answerWork: {
        input: ConductorAnswerWorkInputSchema,
        output: ConductorAnswerWorkOutputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      signIn: {
        input: ConductorSignInInputSchema,
        output: ConductorSignInOutputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** One line into a running `terminal`-kind sign-in — the code box.
       *  Refusable for the same reason `answer` is: the attempt it is typed
       *  into can have ended between the keystroke and the call. */
      signInInput: {
        input: ConductorTextInputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      signInCancel: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable]),
      },
      /** A PERSON ASKS TO SIGN IN — signed in or not: a limit reached, the
       *  wrong account, a login that went stale. Puts the sign-in row on
       *  screen with the methods the agent's handshake advertised (or the
       *  sentence saying it advertised none). */
      askSignIn: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable]),
      },
      /** PICK UP A SIGN-IN MADE ELSEWHERE — restart the agent so it reads the
       *  signature afresh, back into the same conversation. A running agent
       *  keeps the credential it started with. */
      reloadAgent: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** Change one adapter-advertised option (the model included — it is just
       *  the option whose id the agent's leg names). A refusal leaves the
       *  confirmed value where it was. */
      setOption: {
        input: ConductorSetOptionInputSchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** Start a fresh conversation OVER the transcript: the old one is left,
       *  the rows stay, the break gains a `— new session —` divider, and the
       *  standing prompt is taught again. The *try again* under a refused
       *  bring-up is what asks for this. */
      newSession: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** Start a fresh conversation AND EMPTY IT: the rows, the record, the
       *  files those rows named and the fleet the conversation remembered all
       *  go, while the works and the memory stay. The header menu's `New
       *  session` is the gesture, behind its one confirm; being explicit is
       *  why it leaves no divider behind — there is nothing above the break
       *  to divide from. */
      clearSession: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
      /** TAKE A DRIVEN TERMINAL OFF THE CONDUCTOR — the person is typing into
       *  it now. Appends the act to the work (it is a fact about the work, so
       *  it survives a reload and every browser sees it), and wakes the
       *  conversation so the agent stops sending that terminal input.
       *
       *  `ConductorRefused` ALONE, deliberately: the refusals are the work's
       *  own ("that terminal is not driven", "it is already yours"), and a
       *  conversation that is down or signed out must not stand between a
       *  person and the keyboard of a terminal in front of them.
       *  `terminal` is the `<host>/<id>` ref. */
      takeOver: {
        input: ConductorTerminalInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** ... and give it back: the Conductor drives it again, and is woken to
       *  say so. Same single error, for the same reason. */
      handBack: {
        input: ConductorTerminalInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** STOP A PIECE OF WORK — the card's button, behind its confirm. The
       *  work ends `stopped by you`, its members leave with it and its open
       *  questions are dropped. The ONLY endings are this, the Conductor's
       *  own `work_stop`, and the forge saying merged or closed: nothing kolu
       *  merely fails to SEE ends a work.
       *
       *  `ConductorRefused` alone, as the hand-over verbs are: stopping work
       *  must not wait on a conversation being up. */
      stopWork: {
        input: ConductorWorkInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** ... and bring one back: Ended → Open, every decision and the whole
       *  timeline kept, a `reopened` line on it. The same work — never a
       *  second card for the same branch. */
      reopenWork: {
        input: ConductorWorkInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** MARK THE DECISIONS MADE FOR THE HUMAN READ, or unread again — the
       *  human's own act, on a work in progress or an ended one. It moves
       *  the work's own record and nothing else: no chat row, no event, and
       *  nobody is woken. `ConductorRefused` alone, as the verbs beside it:
       *  the record answers while the conversation is down. */
      markDecisions: {
        input: ConductorMarkDecisionsInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** THE AWAY SWITCH — the person is leaving for a fixed time, or back.
       *  `away` turns it on for one of {@link AWAY_HOURS} hours and it stays
       *  on until that time runs out, whatever they write in between;
       *  `back` ends it early. While it is on, the Conductor decides the
       *  questions about a work it can and holds the rest for them; the end
       *  — by them or by the clock — writes one summary in the chat. Saved,
       *  and kept across a restart and `New session`. Turning it on while
       *  it is already on does nothing, and so does `back` while they are
       *  here.
       *
       *  No declared error, and never through the agent: it moves kolu's own
       *  state and asks the conversation nothing, so it works while the
       *  conversation is down, signed out or busy. */
      setAway: {
        input: ConductorSetAwayInputSchema,
      },
      /** PUT A WORK'S CODE VIEW WHERE A PERSON LEFT IT — the work and its
       *  whole view, a replace. A write equal to what is held is dropped,
       *  because the browser reports on every file click. Refused for a work
       *  kolu does not hold. `ConductorRefused` alone, as the other work verbs:
       *  it asks the agent nothing. */
      setWorkCodeView: {
        input: WorkCodeViewInputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** PUT A RECORD KOLU CANNOT READ BACK IN A STATE IT CAN — the two
       *  buttons under an unreadable-record refusal, and the only two things
       *  kolu can honestly do about one.
       *
       *  `how: "backup"` restores the newest state-backup snapshot whose
       *  store decodes; `how: "empty"` keeps the unreadable value aside in a
       *  file of its own and starts that record empty. The running server
       *  re-reads its records afterwards — no restart — and the answer says
       *  which snapshot it took or where the value was kept.
       *
       *  `ConductorRefused` ALONE: every no here is one a person reads and
       *  acts on ("no backup reads either", "there is nothing to recover —
       *  kolu can read its records"), and none of them is the agent being
       *  down. There is no agent: that is why this screen is up. */
      recoverStore: {
        input: ConductorRecoverInputSchema,
        output: ConductorRecoverOutputSchema,
        error: Schema.Union([ConductorRefused]),
      },
      /** THE HUMAN'S CHOICES ON THE CONDUCTOR'S MEMORY. `MemoryRefused`
       *  alone, as `answerWork`: they write the record and ask the agent
       *  nothing, so they work while the conversation is down. Each refusal
       *  is a sentence with its numbers in it. */
      approveMemory: {
        input: MemoryApproveInputSchema,
        output: MemoryApproveOutputSchema,
        error: Schema.Union([MemoryRefused]),
      },
      declineMemory: {
        input: MemoryProposalInputSchema,
        error: Schema.Union([MemoryRefused]),
      },
      saveMemory: {
        input: MemorySaveInputSchema,
        output: MemoryEntrySchema,
        error: Schema.Union([MemoryRefused]),
      },
      deleteMemory: {
        input: MemoryEntryInputSchema,
        error: Schema.Union([MemoryRefused]),
      },
      importMemory: {
        input: MemoryImportInputSchema,
        output: MemoryImportOutputSchema,
        error: Schema.Union([MemoryRefused]),
      },
      /** BRING OVER WHAT THE AGENT REMEMBERED ON ITS OWN — a message kolu
       *  writes, sent in the person's name, asking the Conductor to propose
       *  what is still true. It asks the agent, so it refuses as `prompt`
       *  does. */
      importOwnMemory: {
        input: ConductorEmptySchema,
        error: Schema.Union([ConductorUnavailable, ConductorRefused]),
      },
    },
  },
});

/** The two siblings, keyed — the single browser-safe source of which surfaces
 *  exist under which keys. `composeSurfaceContracts(surfaces)` (contract),
 *  `surfaceClients(link, surfaces)` (client), and `implementSurfaces(surfaces, …)`
 *  (server) all read this one map, so the keys can't drift across the three.
 *  kolu-server adds the `padi` sibling on top locally (`server/src/surface.ts`).
 *  The generic `@kolu/terminal-vocab` sibling was retired here — it had zero
 *  consumers once the client moved onto padi's `terminals` collection. */
export const surfaces = {
  kolu: koluSurface,
  surfaceApp: surfaceAppSurface_kolu,
} as const;

// The padi-FUL composed registry (`surfacesWithPadi = { ...surfaces, padi }`)
// lives in the sibling `./surfacesWithPadi.ts`, NOT here: it imports `padiSurface`
// from `@kolu/padi`, and keeping THAT import out of this heavily-imported module
// means `kolu-common/surface` stays free of the `@kolu/padi` dependency (only the
// client `wire.ts` + server `surface.ts` — the two that dial/serve the combined
// map — reach for it).

// ── Inferred runtime types — surface-bound, via SurfaceTypes ──────────
// `Surface` lifts each schema's decoded `Type` over the spec so consumers reach for
// `Surface["cells"]["preferences"]["Value"]` etc. The flat aliases below
// are the conventional re-exports for the surface entries that Kolu code
// references by name across packages.

export type Surface = SurfaceTypes<typeof koluSurface.spec>;

export type Preferences = Surface["cells"]["preferences"]["Value"];
export type PreferencesPatch = Surface["cells"]["preferences"]["Patch"];

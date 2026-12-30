/**
 * `@kolu/padi-client/surface` — the BROWSER-SAFE face of `@kolu/padi`: `padiSurface`
 * (the Effect Schema contract the client imports), the per-member
 * forwarding-policy annotations, and the frozen control-core types.
 *
 * `@kolu/padi` is BORN in W1.C (the padi plan of record, PR #1649): location is
 * structure — code destined for the per-host workspace daemon must not camp in
 * `packages/server`, or the seal at the end of W1.R would fight gravity and W2.2
 * would be a double move. The PACKAGE is born now; the PROCESS at W2.2. W1.C
 * defines the CONTRACT here — nothing served, zero runtime change. The motion
 * stage (W1.M) then physically relocates the terminal domain OUT of
 * `packages/server` INTO this package, and the rewiring stage (W1.R) serves
 * `padiSurface` natively from the package and migrates the client onto it, one
 * member per commit. No backings adapter ever exists — by the time anything
 * serves, the backing code already lives here.
 *
 * Unlike the frozen `terminalWorkspaceSurface` (3.0, the legacy generic base no
 * longer growing new members), this is a NEW surface — so a new per-host
 * capability lands here without being threaded through that frozen base. It composes the two
 * halves of a terminal record server-side into ONE `terminals` collection
 * (`authored ⋈ snapshot`), folds an `urgency` projection off the registry, and
 * gathers every host-side capability (lifecycle · chrome · attach · screen ·
 * fs/git · worktree · bytes · transcript · session) as procedures/streams.
 *
 * ── Two structural novelties this contract carries ──────────────────────
 *
 *   1. **Per-member forwarding policy** ({@link PADI_FORWARDING_POLICY}). Every
 *      member is typed `value` (hold-open — a rebind replays the current value:
 *      cells, collections, pulses, request/response procedures) or `delta`
 *      (fail-through — a mid-chain padi↔kolu-server disconnect MUST terminate
 *      the downstream browser stream so a scrollback snapshot is only ever the
 *      first frame of a fresh stream: `activity` and `terminalAttach`). W1.C
 *      only DECLARES the annotation; W2.1 graduates the forwarding *machinery*
 *      (the drishti-gated re-serve helpers, into `@kolu/surface`) that reads it.
 *
 *   2. **A reserved optional host axis** on the `terminals` value
 *      ({@link PadiHostAxisSchema}). Absent on every W1 record — one padi serves
 *      one host, so the dock has no foreign host to name yet — but present in
 *      the contract from 1.0 so the cross-host dock (W4) lands without a break.
 *
 * Beside the surface, the frozen {@link padiControlSurface} (hello · version ·
 * drain · clock.now) — version-agnostic, never versions, served for real in
 * W2.2. Its universal hello/drain fragment now comes from
 * `@kolu/surface-daemon`; padi extends that wire with its frozen legacy
 * `version` and `clock.now` members.
 *
 * BROWSER-SAFE face: like `koluSurface` this imports
 * only `@kolu/surface/define`, schema-only modules (its own `./vocab.ts` +
 * `./errors.ts` + `./transcriptSchema.ts`, `kolu-git/schemas`,
 * `@kolu/terminal-vocab/schema`),
 * and `effect` — no `node:`/kaval runtime (that lives beside this, in the node-only
 * side the motion stage adds). The terminal VOCABULARY now lives HERE (`./vocab.ts`,
 * re-exported below): the arrow points `kolu-common → @kolu/padi`, never back. The
 * one remaining edge into kolu-common is the `surfaces` config registry (the
 * coordinator restructures that next).
 */

import {
  composeSurfaceContracts,
  defineSurface,
  defineSurfaceWithPolicy,
  type Surface,
  type SurfaceTypes,
} from "@kolu/surface/define";
import { MAX_TIMER_MS } from "@kolu/surface/wait";
import {
  CONTROL_CORE_VERSION,
  type ControlCoreHello,
  ControlCoreHelloSchema,
  controlCoreProcedureSpec,
} from "@kolu/surface-daemon/control-core";
// The bucket VOCABULARY, straight from the leaf that owns the fold it is
// defined from — not through `terminalVocab.ts`, which type-imports this module
// back. A value import along that edge would make the pair a runtime cycle, and
// the layering `terminalVocab.ts`'s header states would be one an import graph
// refutes.
import {
  WAIT_STATES,
  WATCH_DEFAULT_STATES,
} from "@kolu/terminal-vocab/agentProjection";
import {
  FsFileInputSchema,
  FsReadFileTextOutputSchema,
  HostListenersSchema,
  hostListenersEqual,
  PrResultSchema,
  RepoChangePulseSchema,
  TerminalIdSchema,
  TerminalProgramSchema,
  UNKNOWN_HOST_LISTENERS,
} from "@kolu/terminal-vocab/schema";
import { oduServiceSurface } from "@odu/service-client/surface";
import { Effect, Schema } from "effect";
import {
  BranchCheckoutSchema,
  FsListAllInputSchema,
  FsListAllOutputSchema,
  FsListDirectoryInputSchema,
  FsListDirectoryOutputSchema,
  FsListIgnoredInputSchema,
  FsListIgnoredOutputSchema,
  GitDiffInputSchema,
  GitDiffOutputSchema,
  GitStatusInputSchema,
  GitStatusOutputSchema,
  WorktreeCreateInputSchema,
  WorktreeCreateOutputSchema,
  WorktreeRemoveInputSchema,
  WorktreeRetireInputSchema,
  WorktreeRetireOutputSchema,
} from "kolu-git/schemas";
import {
  CanvasLayoutSchema,
  RightPanelPerTerminalStateSchema,
} from "./chromeVocab.ts";
import { PadiDiagnosticsSchema } from "./diagnostics.ts";
import {
  AgentDistroReceiptSchema,
  AgentDistroSettingSchema,
  AgentDistroStatusSchema,
  agentDistroReceiptEqual,
  AgentDistroDeliveryReportSchema,
  agentDistroSettingEqual,
  agentDistroStatusEqual,
  DEFAULT_AGENT_DISTRO_SETTING,
  DEFAULT_AGENT_DISTRO_STATUS,
  EMPTY_AGENT_DISTRO_RECEIPT,
  TerminalAgentsSchema,
} from "@kolu/agent-distro/schema";
import {
  AgentLaunchSchema,
  AgentModelsSchema,
} from "@kolu/agent-distro/models";
import type { ClientErrorPolicy } from "./clientPolicy.ts";
import {
  AgentLaunchUnavailable,
  AgentModelsUnavailable,
  FsGitReadErrorSchema,
  GitBaseReadErrorSchema,
  GitFailed,
  KavalContractSkew,
  KavalNotReplaced,
  PreviewTooLarge,
  ScratchWriteRejected,
  TerminalGateErrorSchema,
  TerminalNotFound,
  TerminalParentCycle,
  TranscriptNoAgent,
  TranscriptNotFound,
  WatchSubscriptionNotFound,
  WorktreeCreateErrorSchema,
  WorktreeRemoveErrorSchema,
} from "./errors.ts";
import {
  DEFAULT_NEW_TERMINAL_POLICY,
  NewTerminalPolicySchema,
  newTerminalPolicyEqual,
} from "./newTerminalPolicy.ts";
import {
  ExportTranscriptHtmlInputSchema,
  ExportTranscriptHtmlOutputSchema,
} from "./transcriptSchema.ts";
import {
  ActiveTerminalSchema,
  ActivityFeedSchema,
  CreateTerminalInputSchema,
  DaemonLifetimeInfoSchema,
  DaemonStatusSchema,
  DEFAULT_PADI_PROCESS_MEMORY,
  KoluAuthoredFieldsSchema,
  PadiProcessMemorySchema,
  ParkedDiscriminantSchema,
  PersistedSnapshotSchema,
  PLACEMENT_REQUIRED,
  PtyHostIdentitySchema,
  SavedSessionSchema,
  SleepingTerminalSchema,
  TerminalInfoSchema,
  type TerminalMetadata,
  TerminalOnExitOutputSchema,
  TerminalPlacementSchema,
} from "./vocab.ts";

// The terminal VOCABULARY (schemas · records · pure helpers) lives HERE, in
// `@kolu/padi-client` — the terminal domain's client half. `@kolu/padi` depends on
// this package and serves the same object its clients dial, so there is one
// vocabulary and not two to keep in step. Re-exported from this browser-safe
// entry so consumers reach the schemas as `@kolu/padi-client/surface`. The UI-chrome half
// (`./chromeVocab.ts`, split out in L17) rides the same entry, so the export set is
// unchanged — a chrome schema is still `@kolu/padi-client/surface`'s to give.
export * from "./chromeVocab.ts";
// `diagnostics.read`'s answer (`./diagnostics.ts`) rides the same entry.
export * from "./diagnostics.ts";
// kolu's app-owned client-error-policy union (SR11) — declared here (not kolu-common)
// so `padiSurface`'s per-host members below can reference it without `@kolu/padi`
// importing `kolu-common` (the seal forbids that arrow); `kolu-common/surface`
// re-exports it for `koluSurface` and the client. See `./clientPolicy.ts`.
export type { ClientErrorPolicy, ToastOnlyPolicy } from "./clientPolicy.ts";
// The `branchCheckout` stream's answer is kolu-git's own shape, named where a
// consumer reaches the member that carries it.
export type { BranchCheckout } from "kolu-git/schemas";
// The DECLARED error vocabulary (PLAN D4) rides the same entry: the classes are
// both the wire schema this surface declares and the value a client narrows on,
// so a consumer reaches them where it reaches the members that raise them.
export * from "./errors.ts";
// The RESOLVED new-terminal theme policy the binding kolu-server pushes — declared
// here for the same seal reason as the client-error policy above, and re-exported
// by `kolu-common/surface` for `koluSurface` and the client. See
// `./newTerminalPolicy.ts`.
export {
  DEFAULT_NEW_TERMINAL_POLICY,
  type NewTerminalPolicy,
  NewTerminalPolicySchema,
  newTerminalPolicyEqual,
} from "./newTerminalPolicy.ts";
export * from "./vocab.ts";
// The agent-distro setting kolu-server pushes and the host status padi reports
// are VALUE schemas of `@kolu/agent-distro/schema` (kolu's contract with
// upstream, defined once); only the cells that carry them are declared here.
// Importers take them from there — no re-export, so there is one door.
// The transcript-export wire vocabulary rides the same entry as everything else
// `padiSurface` speaks. It had a door of its own until the two halves of ONE
// vocabulary were noticed to be split by nothing but which symbols the spec
// below happens to name: the two RPC schemas arrived through this entry, while
// `Transcript` / `TranscriptSchema` / `TranscriptHtmlMode` arrived through a
// second. A consumer should not have to know which half it wants.
export * from "./transcriptSchema.ts";
// The CONDUCTOR's wire vocabulary is NOT here: kolu-server hosts the one
// conversation now, so `ConductorStateSchema` and its family live beside
// `koluSurface` in `kolu-common/conductor`. padi serves terminals; what a
// supervisor says to them is the app's contract, not the daemon's.

// ── Version ─────────────────────────────────────────────────────────────

/** The wire-shape `major.minor` this build of `padiSurface` serves and expects.
 *  1.0 is the initial contract (the padi plan of record, PR #1649); 1.1 ADDS the
 *  `lifecycle.recycleKaval` procedure (the "Restart kaval" button's session-
 *  preserving kaval recycle); 1.2 ADDS the `hostInventory` cell (padi serving the
 *  running kaval + padi daemons on its OWN host — the "Running daemons" leak
 *  diagnostic, which rides the re-served surface so it works identically local and
 *  remote); 1.3 ADDS the `identity` cell (padi's own build commit / surfaceVersion /
 *  boot time, the per-host twin of the control-core `hello` — see
 *  {@link PadiIdentitySchema}).
 *
 *  2.0 is the first MAJOR bump, and it carries TWO independent breaking changes that
 *  landed in the same release:
 *
 *  (a) the per-terminal right-panel `collapsed` field is ADDED to
 *  `RightPanelPerTerminalStateSchema` (which rides BOTH the `terminals` metadata
 *  collection AND the `chrome.setRightPanel` command input) — the panel's collapsed
 *  posture moved off the global preference to follow the terminal (#959). Its unsafe
 *  skew direction is old-client/new-padi — the ONE direction `isContractVersionCompatible`
 *  would otherwise WAVE THROUGH (an old client accepts a newer-minor padi): a
 *  `chrome.setRightPanel` write is a whole-record REPLACE (`m.rightPanel = state` in
 *  `terminals.ts`), so an OLDER client that omits `collapsed` has the shared schema's
 *  `.default(false)` fill it in, then the replace CLOBBERS a newer client's persisted
 *  `collapsed:true` on that terminal — silent state loss a minor would not catch
 *  (mirrors `PTY_HOST_CONTRACT_VERSION` 5.0's reasoning).
 *
 *  (b) `fs.statFileMtimeMs` (a stat-mtime probe) is REMOVED and `fs.filePreviewTag`
 *  (a content-hash tag) put in its place — a shape-breaking rename in BOTH directions
 *  (a 1.x binder calling `statFileMtimeMs` on a 2.0 padi, or a 2.0 binder calling
 *  `filePreviewTag` on a 1.x padi, each hit a missing procedure).
 *
 *  Either one alone forces a major: only a major flips `isContractVersionCompatible`
 *  to refuse the skew in BOTH directions, so each side forces an honest "upgrade the
 *  other side" recycle rather than a silently-clobbered record or a vanished procedure.
 *  Additive growth (a new optional field / stream / procedure / cell that does NOT ride
 *  a shared whole-record client write) stays a minor bump; a shape-breaking change — or
 *  a persisted-record field addition on a client-written whole-record command, as in
 *  (a) — is a major. A remote dial gates an incompatible padi via
 *  `isContractVersionCompatible`. Distinct from {@link CONTROL_CORE_VERSION}, which is
 *  frozen forever so a contract-revving deploy can still reach the daemon's control
 *  core.
 *
 *  The read-only, server-seeded `identity` cell also gained an OPTIONAL `lifetime`
 *  field (padi's own `DaemonLifetimeInfo`, for the Padi dialog's lifetime row),
 *  added WITHOUT a contract bump: optional means a binder reading a survivor padi
 *  that predates it parses fine (falls back to "—"), so it needs no forced drain —
 *  the field simply arrives with padi's next respawn (which a code-change deploy
 *  triggers anyway). Kept symmetric with kaval's `system.version` lifetime field.
 *
 *  3.0 is the second MAJOR bump (scrollback-backfill). The `terminalAttach` stream's
 *  output was RESHAPED — from a bare `z.string()` (the bytes to write) to a
 *  discriminated `{ kind:"delta", data } | { kind:"snapshot", data, topLine }` frame
 *  (a `snapshot` carries the absolute mirror-line backfill seed; a `delta` is plain
 *  bytes), mirroring kaval's own `TerminalDataMsg` union rather than flattening it to
 *  an optional field. This is breaking in BOTH skew directions — an old client's
 *  `z.string()` schema rejects a new padi's object frame, and a new client's union
 *  schema rejects an old padi's string frame — so ONLY a major flips
 *  `isContractVersionCompatible` to refuse the skew both ways (an honest "upgrade the
 *  other side" recycle rather than a mis-parsed, dataless, or frozen pane). The
 *  additive `screen.history` procedure
 *  (the client's older-scrollback read) rides the same release; it alone would be a
 *  minor, but the `terminalAttach` reshape forces the major.
 *
 *  3.1 (additive · minor): the scrollback-backfill reflow guard (F3). Three
 *  OPTIONAL adds — a `reflowEpoch` on the `terminalAttach` snapshot frame, an
 *  `epoch` on `screen.history` input, a `stale` on its output — that let a
 *  client whose SHARED mirror a foreign attach reflowed (its own `term.cols`
 *  unchanged) HALT backfill instead of splicing a duplicated/skipped band. All
 *  optional, so both skew directions are graceful: an older 3.0 client ignores
 *  the extra fields, and a 3.1 client meeting a 3.0 padi reads them absent and
 *  runs fail-open (no epoch → no gate, the historical single-width behavior).
 *  A minor, not a major — no reshape, no required field, no emitted variant.
 *
 *  4.0 is a MAJOR bump that REMOVES the dead `lifecycle.restoreSleeping` procedure
 *  (retired per #1784's W12 review disposition: it had no production caller — the
 *  only writer, the client respawn loop, was already deleted; the real cold-boot
 *  restore seeds a sleeping terminal directly via `seedSleepingTerminal` in
 *  `sessionRestore.ts` / `reattach.ts`, never over the wire). A removed procedure is
 *  a shape-break in BOTH directions (an old binder that still called `restoreSleeping`
 *  would hit a missing proc on a 4.0 padi), so — exactly like 3.0's `terminalAttach`
 *  reshape — only a major flips `isContractVersionCompatible` to refuse the skew and
 *  force the honest recycle. The version is an honest statement of the wire SHAPE;
 *  encoding "no caller today" as a minor would bake in exactly the soft assumption the
 *  fail-fast rule rejects. Its consequence is the graceful padi-ONLY drain every
 *  code-change deploy already pays (a newer binder drains the straddling 3.x padi —
 *  save + exit — then respawns it at 4.0): kaval and the PTYs are UNTOUCHED, because a
 *  padi-surface bump does not touch the kaval contract.
 *
 *  4.1 (additive · minor): `daemonStatus` gains the `incompatible` arm — a NEW
 *  EMITTED VARIANT carrying `daemonVersion`/`requiredVersion` (SK4, the
 *  contract-skew-as-a-state fix). The version is an honest statement of the wire
 *  SHAPE: 3.1 stayed minor only because it had "no emitted variant"; here there
 *  IS one, so the minor bump is REQUIRED (the mirror of #1865, which folded an
 *  orphan 4.1 bump BACK because nothing emitted had changed — the two together
 *  teach the rule). Why a minor suffices — both skew directions converge before
 *  an unparseable frame is ever consumed: a NEWER binder (expects 4.1) against
 *  an old 4.0 padi fails `isContractVersionCompatible`'s minor rule (reported
 *  minor must be ≥ expected), so the binder drains-and-replaces the padi before
 *  consuming its surface; an OLDER 4.0 binder against a new 4.1 padi is
 *  version-compatible but BUILD-mismatched, so the build axis
 *  drains-and-replaces padi first — the old client schema (no `incompatible`
 *  arm) never sits against a padi that could emit it. (Two honest caveats on
 *  that second leg: the build drain is FENCED once per binder boot, and
 *  off-nix both build ids are "" so the axis is silent — in those windows an
 *  old binder rides a new padi version-compatibly, and IF that host's kaval
 *  then skews, the emitted `incompatible` frame fails the old client's
 *  discriminated-union parse LOUDLY — fail-fast, never mis-read as another
 *  state. That narrow edge is inherent to any additive minor; the common
 *  nix-run path converges the binder before it can occur.) That is
 *  the answer to "who reports the skew of the skew-reporter": the existing
 *  convergence machinery, before the new arm can reach an old parser.
 *
 *  4.2 (additive · minor): the ACTIVE terminal arm gains `ports` — the listening
 *  TCP ports padi's port sensor attributes to each terminal (PRT1). A new REQUIRED
 *  field on an emitted value, so the same rule 4.1 states applies: the shape a
 *  padi emits changed, therefore the version says so. Required rather than
 *  optional-with-a-default deliberately — an absent `ports` and an empty `ports`
 *  are different facts ("this padi cannot tell you" vs "this terminal serves
 *  nothing"), and spelling them the same would make the second unfalsifiable. The
 *  minor suffices for the reason spelled out at 4.1: a newer binder against an old
 *  4.1 padi fails the minor rule and drains it BEFORE consuming its surface, and an
 *  older binder against a 4.2 padi is build-mismatched and drains it first — so an
 *  old parser never meets a frame carrying (or missing) this field.
 *
 *  4.3 (RESHAPED field · minor): `ports`' `PortInfo` trades `wildcard: boolean`
 *  for `scope: "any" | "loopback" | "interface"` (PRT2). Not additive — a 4.2
 *  frame carries a field this parser no longer knows and lacks one it requires —
 *  yet still a MINOR, and for exactly the reason 4.1 and 4.2 give: the version
 *  gate is what keeps the two apart, and it works in both directions. A newer
 *  binder against a 4.2 padi fails `isContractVersionCompatible`'s minor rule and
 *  DRAINS it before consuming its surface; an older binder against a 4.3 padi is
 *  build-mismatched and drains it first. So no parser ever meets a frame of the
 *  other shape, and the reshape needs no compatibility arm — which is the point:
 *  a `wildcard`-or-`scope` union in the schema would be a permanent fallback path
 *  bought to smooth over a window the convergence machinery already closes. The
 *  reshape itself is in `@kolu/terminal-vocab` ports vocabulary, with the reason.
 *
 *  4.4 (additive · minor): a NEW `fs.listIgnored` procedure — git's collapsed
 *  gitignored listing, behind the Code tab's show-ignored toggle. `fs.listAll` is
 *  UNTOUCHED: an earlier draft grew it an `includeIgnored` flag and a required
 *  `ignoredPaths` output, which would have been a required-field emit change (4.2's
 *  rule) — but it also put a display toggle inside the main file-list query's value
 *  key, blanking the tree and remounting it collapsed on every flip. A separate
 *  procedure is both the better client architecture and the smaller wire change: a
 *  purely ADDITIVE procedure, the plainest minor there is. The minor suffices for
 *  the usual reason — a newer binder against an old 4.3 padi fails
 *  `isContractVersionCompatible`'s minor rule and DRAINS it before consuming its
 *  surface, so a 4.4 client never calls `fs.listIgnored` on a padi that lacks it
 *  (which would be a missing-procedure error, not a graceful absence).
 *
 *  4.5 (RESHAPED procedure input · minor): `session.restore` / `session.import`
 *  replace client-built `resumeIds?: string[]` with host-owned intent
 *  `{ resumeAgents?: boolean (default true), optOutIds?: string[] }`, and the
 *  saved-session cell stamps wire-only `resumableIds` (membership the client
 *  may only subtract from). Not additive — a 4.4 peer that still speaks
 *  `resumeIds` would silently lose toggle-off / opt-out under non-strict zod
 *  strip — so the version says so. The minor suffices for the reason 4.1–4.4
 *  give: convergence + minor-rule drain keeps the two shapes from meeting.
 *
 *  4.6 (additive · minor): a NEW `fs.listDirectory` procedure — ONE level of a
 *  directory, read when the user expands a row `fs.listIgnored`'s `--directory`
 *  collapse left childless (#2091). `fs.listIgnored` is UNTOUCHED, and keeping
 *  the read separate is the same call 4.4 made for the same reason: this input
 *  is keyed by DIRECTORY and fired by a CLICK, so folding it into either
 *  whole-repo listing would put a per-expansion value in that query's key and
 *  blank the tree on every click. Purely additive, so the plainest minor there
 *  is, and the minor suffices for the usual reason — a newer binder against a
 *  4.5 padi fails `isContractVersionCompatible`'s minor rule and DRAINS it
 *  before consuming its surface, so a 4.6 client never calls `fs.listDirectory`
 *  on a padi that lacks it.
 *
 *  4.7 (additive · minor): a NEW `newTerminalPolicy` cell — the RESOLVED
 *  new-terminal theme policy the binding kolu-server pushes, read by
 *  `lifecycle.create` so every face (browser, MCP, CLI) obeys the user's
 *  setting (#2045). Purely additive, and the minor suffices for the usual
 *  reason: a 4.7 binder — which CALLS `newTerminalPolicy.set` — fails
 *  `isContractVersionCompatible`'s minor rule against a 4.6 padi and DRAINS it
 *  before consuming its surface, so the write never lands on a padi that has
 *  no such member.
 *
 *  5.0 is the PROTOCOL-EPOCH flag day (PLAN D6). No payload shape moved — every
 *  member encodes byte-for-byte as it did under zod, which `surface.test.ts`
 *  now asserts as literal JSON strings rather than assumes. What moved is the
 *  framing beneath them: the oRPC peer protocol became Effect RPC ndjson, and
 *  the declared error channel stopped being a code map and became the tagged
 *  classes in `./errors.ts`. Two mutually undecodable epochs must never report
 *  the same version string — a "4.7"-reporting survivor would compare EQUAL to
 *  this build and be adopted as wire-compatible, silently disarming the very
 *  lever the break most needed to name — so the constant bumps even though the
 *  lever is inert across the one boundary that actually changed. The
 *  in-epoch skew mechanism (`isContractVersionCompatible`, the binder's
 *  drain-newer-else-refuse) keeps working unchanged from this epoch forward;
 *  CROSS-epoch peers are the supervisor's `unspeakable-protocol` domain (D6/#3),
 *  which this module never claims to classify.
 *
 *  5.1 (additive · minor): `session.restore` gains an OUTPUT — the active-terminal
 *  marker as of the end of the restore ({@link PadiSessionRestoreOutputSchema}).
 *  The procedure answered `void` before, and the client read the restored active
 *  tile off the `session` cell's NEXT snapshot instead; that is a race the client
 *  cannot win (the cell publishes behind a synchronous disk write, the terminals
 *  do not), and it cost the wrong tile whenever a loaded box lost it. A new
 *  emitted field on an existing procedure, so the same rule 4.1/4.2 state applies:
 *  the shape padi emits changed, therefore the version says so. The minor suffices
 *  for the usual reason — a newer binder against a 5.0 padi fails
 *  `isContractVersionCompatible`'s minor rule and DRAINS it before consuming its
 *  surface, and an older binder against a 5.1 padi is build-mismatched and drains
 *  it first, so no parser meets a frame of the other shape. `session.import` is
 *  UNTOUCHED: it restores a blob the client just handed over and seeds no view, so
 *  giving it an answer nothing reads would be shape for its own sake.
 *
 *  5.2 (additive · minor): a NEW `backups` procedure namespace — `backups.list`
 *  (enumerate the state-backup ring #1658 introduced, with a per-snapshot
 *  session summary) and `backups.restore` (restore a snapshot's session
 *  host-side, riding the same import machinery as `session.import` — and
 *  OUTPUT-LESS for the same reason `session.import` is: it restores a blob the
 *  user just picked and seeds no view from the call, so an answer nothing reads
 *  would be shape for its own sake). Purely additive, so the plainest minor
 *  there is, and the minor
 *  suffices for the usual reason — a newer binder against a 5.1 padi fails
 *  `isContractVersionCompatible`'s minor rule and DRAINS it before consuming
 *  its surface, so a 5.2 client never calls `backups.*` on a padi that lacks
 *  the ring.
 *
 *  5.3 (additive · minor): the agent-STATE watch. A new `watchStates` stream
 *  ({@link PadiWatchStatesInputSchema} → batches of
 *  {@link PadiStateEventSchema}), three new optional params on `watch.open`
 *  ({@link PadiWatchFilterFields}), and `watch.drain`'s `events` widened from
 *  the settle shape to {@link PadiWatchEventSchema} — the union of both event
 *  vocabularies. The widened OUTPUT is why this is a version bump and not a
 *  silent add: a 5.2 consumer's decoder would refuse a `snapshot`/`transition`/
 *  `nag` frame, and only the minor rule keeps it from ever meeting one (a newer
 *  binder against a 5.2 padi drains it before consuming its surface, and an
 *  older binder against a 5.3 padi is build-mismatched and drains it first). It
 *  can also never meet one by accident: a 5.2 caller cannot spell the params
 *  that put a state event in a queue.
 *
 *  5.4 (additive · minor): `screen.image` — the terminal as a rendered PNG
 *  ({@link PadiScreenImageInputSchema} → {@link PadiScreenImageOutputSchema}),
 *  serving the `screen_image` MCP tool and `kolu screenshot`.
 *
 *  A NEW PROCEDURE is exactly the shape the minor rule exists for, and the
 *  reasoning is the CLI/MCP face's, not the browser's. `connectPadi` gates on
 *  {@link isContractVersionCompatible}, and those faces are gate-only — they
 *  never drain (#1313). Left at 5.3, a fresh `kolu screenshot` would ADOPT a
 *  surviving 5.3 padi that does not serve the member and die on a missing
 *  procedure; the minor makes convergence drain-and-respawn it first, which is
 *  the honest recycle. This is the same call kaval's own 7.1 note makes for
 *  `getScreenCells`, and the same one 4.4 (`listIgnored`), 4.6
 *  (`listDirectory`) and 5.2 (backups) made before it.
 *
 *  5.5 (additive · minor): the terminal GRID, on two members, closing the two
 *  halves of one gap — a consumer of a shared pty could not learn the size the
 *  bytes it is being sent are laid out for.
 *
 *    · `streams.terminalAttach`'s `snapshot` frame gains `grid` — the cols×rows
 *      those bytes were serialized at (documented at the field below).
 *    · the terminal RECORD (`TerminalSnapshot.grid`, on the awareness half of
 *      `terminalWorkspace.snapshots`) gains the grid the pty is at NOW,
 *      published by padi's own resize path (`TerminalEndpoint.noteGrid`).
 *
 *  The frame answers "what size are these bytes?"; the record answers "what
 *  size is the terminal?", and only the record answers it CONTINUOUSLY. A
 *  snapshot rides the initial attach and an overflow re-attach and nothing
 *  else, so an attached client that loses last-attach-wins to a second viewer
 *  gets no frame at all — it keeps painting deltas laid out for a grid nothing
 *  ever named. On the record the change is a fact it can observe and re-attach
 *  on. (kolu's own pane does exactly that; see `client/src/terminal/Terminal.tsx`.)
 *
 *  Both are ADDITIVE and OPTIONAL — absent from an older padi, ignored by an
 *  older consumer's decoder — so the minor is the whole obligation, and it is
 *  the CLI/MCP face's reasoning again: those faces gate without draining, so a
 *  fresh consumer must be able to tell a padi that serves the fields from one
 *  that does not. */
/** 5.6 (additive · minor) — the nag CAP. `watch.open`/`watchStates` gain an
 *  optional `nagCount` (the transport encoding of what both faces spell in one
 *  argument: `--nag 30m/3`), and the `nag` STATE EVENT carries its arithmetic
 *  (`{ index, left? }`). Two optional keys an older decoder strips — so why
 *  not the `resizeTo` class? A stripped `resizeTo` degrades to an OBSERVABLE
 *  baseline (the pty keeps its earlier shape, and 5.5's record grid names it);
 *  a stripped `nagCount` degrades to a behavioural LIE — the face spelled a
 *  cap, the padi serves an UNCAPPED feed, and nothing on the wire says which.
 *  The faces that spell it are 5.4's gate-only faces (`kolu watch`, the MCP
 *  `watch.open` — #1313), so the minor is the whole obligation here too: a
 *  5.6 face REFUSES a surviving 5.5 padi at the gate, and convergence
 *  drain-and-respawns the straddler. The decode also newly refuses
 *  `nagCount` without `nagMs` — the pairing the faces make unparseable — one
 *  refusal, reachable from every entrance.
 *
 *  5.7 (additive · minor) — HOST-WIDE ports. A new read-only `hostListeners` cell
 *  (every TCP listener on the host, claimed ones with their owning program and
 *  unclaimed ones as bare binds), and `PortInfo` — on every terminal record's
 *  `ports` — gains a REQUIRED `command` (the owner's command line). The required
 *  field is why this is a version and not a silent add: a 5.7 decoder refuses a
 *  5.6 padi's `PortInfo`, and the minor rule keeps it from ever meeting one (a
 *  newer binder drains a 5.6 padi before consuming its surface). The other
 *  direction is the ordinary graceful one — an older decoder strips the unknown
 *  key and never subscribes to the new cell.
 *
 *  5.8 (minor) — agent-distro. Two NEW cells: `agentDistro`, the Agents
 *  setting the binding kolu-server pushes (memory-only, `get`/`set`, the
 *  `newTerminalPolicy` shape), and `agentDistroStatus`, padi's read-only report
 *  of whether that profile's agents are on its host (`ready`), being fetched
 *  (`downloading`), or failed to arrive (`error`, with its typed `reason`). The
 *  authored terminal record gains ONE optional field, `agents: { profile,
 *  bundle }`, stamped at spawn when the terminal got agents. A NEW procedure,
 *  `lifecycle.restart`, respawns an active terminal in place (same id, cwd,
 *  layout, parent, theme) and answers `{ id, pid, agents?, resumed }`. The
 *  minor carries the usual obligation: a 5.8 binder CALLS `agentDistro.set`
 *  and may call `lifecycle.restart`, and the minor rule drains a 5.7 padi
 *  before either can reach a padi with no such member.
 *
 *  5.9 (minor) — agent-distro updates. padi now keeps the chosen profile
 *  current on its host on upstream's schedule. The `agentDistroStatus` `ready`
 *  arm gains an OPTIONAL `update: { progress? }` (a run in flight while the old
 *  bundle serves); a NEW read-only cell, `agentDistroReceipt` (the serving
 *  bundle's versions, the last run and who wrote its words, the last few
 *  history events, every profile with a run in flight, and an `error` when
 *  the updater's files would not read); and a NEW
 *  procedure, `agentDistro.checkNow`, which runs an update at once and refuses
 *  with the declared `AgentDistroCheckRefused` while a run is going or nothing
 *  serves. A 5.9 client CALLS `checkNow` and subscribes to the receipt, so the
 *  minor drains a 5.8 padi that has neither.
 *
 *  5.10 (minor) — the terminal record's `git` becomes a three-case `GitFact`
 *  (`unresolved | none | repo`, `@kolu/terminal-vocab`'s `GitFactSchema`) in
 *  place of `GitInfo | null`, so a reader can tell "not a repo" from "git not
 *  checked yet"; the record's `foreground` gains a REQUIRED `shell` (padi's own
 *  `isShellIdle` answer: is the program in front the terminal's shell); and the
 *  authored record gains `promptedAt` (when the current agent first went live —
 *  `null` until then; a key-level backfill, so an older record decodes). The
 *  `git` and `shell` changes are NOT additive — a 5.10 decoder refuses a 5.9
 *  padi's `git: null` (and its `shell`-less foreground), and a 5.9 decoder
 *  refuses a 5.10 padi's `{ kind }`. The minor protects only part of that. A
 *  5.10 binder drains a 5.9 padi before consuming its surface, and a 5.9
 *  binder drains a 5.10 padi too. But an older GATE-ONLY face (`kolu ls`, the
 *  MCP face, `padi-tui --host`) only checks "majors equal and running minor ≥
 *  required" (`isContractVersionCompatible`), so it passes the gate against a
 *  5.10 padi and then meets a decode refusal on the record: loud, but not the
 *  clean `DaemonContractSkewError`, and not the graceful direction 5.7
 *  describes. Kept a minor anyway, as 5.3 and 5.7 were.
 *
 *  5.11 (additive · minor) — agent-distro profile references. The
 *  `agentDistro` setting's `profile` (already a string) may now be a
 *  REFERENCE (a flake reference or a path, `isProfileReference`): padi gives
 *  such a terminal the vanilla bundle with the reference as `AI_PROFILE`, and
 *  publishes its status and receipt under the reference. The record's `agents`
 *  gains an OPTIONAL `effective` (the profile in effect, as the bundle's
 *  `agent-distro --list --json` answered after the spawn), and a NEW read-only
 *  cell, `agentDistroResolved`, says whether the setting's profile resolves on
 *  the host at all (the same listing, asked once per setting). The minor
 *  carries the 5.8 obligation: a 5.11 binder may PUSH a reference, which a 5.10
 *  padi's write gate refuses as an unknown profile, and a 5.11 client
 *  subscribes to the new cell, so the minor drains a 5.10 padi first. An older
 *  decoder strips `effective`, the graceful direction.
 *
 *  5.12 (additive · minor) — the per-host agents retry. A NEW procedure,
 *  `agentDistro.retryDownload`, forgets this host's last download failure for
 *  the profile it is set to and settles it again — the retry the Agents
 *  setting performs when it is switched back on, for ONE host. It takes the
 *  setting already pushed (the cell's `equals` drops a re-push of the same
 *  value, so re-sending the setting could not do it), and is a no-op while
 *  agents are off there. A 5.12 client CALLS it from a machine's host details,
 *  so the minor drains a 5.11 padi that has no such member.
 *
 *  5.13 (minor) — kolu-server delivers every host's agents. padi no longer
 *  runs agent-distro's updater: `agentDistro.checkNow` and
 *  `agentDistro.retryDownload` (and the `AgentDistroCheckRefused` error) are
 *  GONE, and a NEW procedure, `agentDistro.report`, carries the binder's word
 *  on each delivery (`AgentDistroDeliveryReport`: delivering · landed ·
 *  failed), on which padi points `current` at the landed bundle. The
 *  `agentDistroStatus` `error` arm drops its `reason` (it was
 *  `nixMissing | updater`) and keeps only the cause, `message`, and a receipt
 *  run's `by` is `delivery | padi | agent-distro | log` in place of
 *  `updater | padi`. The `ready` arm's optional `update: { progress? }`
 *  is replaced by a REQUIRED `delivering: boolean`, and `downloading` drops its
 *  `progress` (no delivery counts bytes). Not additive in either
 *  direction — the 5.10 shape: a 5.13 binder CALLS `report`, and the minor
 *  drains a 5.12 padi before it can; a gate-only face older than 5.13 meets a
 *  decode refusal on a failed status, loud.
 *
 *  5.14 (additive · minor) — the Inspector's odu CI readout. A NEW stream,
 *  `ciStatus({ terminalId })`, folded odu's board for one terminal's checkout
 *  into a full-replacement frame. RETIRED in 6.0.
 *
 *  6.0 (BREAKING · major) — odu is a SIBLING, not a member. `ciStatus` is gone,
 *  and with it padi's hand-rolled odu client: the daemon now re-serves odu's own
 *  surface at `surface/odu/*` (see {@link oduCarriedSurface}), so a reader
 *  subscribes to odu's `checkout` stream rather than to padi's fold of it. A
 *  major because the member was REMOVED: a 5.14 client subscribing to `ciStatus`
 *  against a 6.0 padi meets a tag nobody serves, and that must refuse at the
 *  handshake rather than hang on a subscription.
 *
 *  7.0 (BREAKING · major) — agent-distro is one package, and profiles are built
 *  and delivered beside it. The `agentDistro` setting's `profile: string`
 *  becomes `profiles: string[]` (the stack, bottom to top); every
 *  `agentDistroStatus` arm that named a profile names the stack (`profiles`),
 *  and `ready` carries the whole `set` instead (the package and the built
 *  profiles new terminals get as `AI_PROFILE` — its stack is theirs);
 *  `agentDistro.report`'s arms name the stack, and `landed` carries the `set`;
 *  the receipt drops `profile`, `bundle` and `versions` for one optional
 *  `serving: { set, versions }`; the record's `agents` becomes
 *  `{ bundle, profiles, effective? }` with `effective` naming the composed
 *  stack (`name`, `description`, `source`). The `agentDistroResolved` cell is
 *  GONE: kolu-server resolves a profile when it builds it, so a host has
 *  nothing to ask. A major because a member was removed and no arm decodes
 *  across the change.
 *
 *  7.1 (additive · minor) — `screen.text` takes `tail`: the last N rendered
 *  lines, the blank viewport below the cursor dropped first, cut by padi so
 *  only the tail crosses the wire (every face used to read the whole
 *  scrollback and slice it). `tail` beside `startLine`/`endLine` is refused at
 *  the decode. The minor carries the 5.6 obligation: a 7.0 padi STRIPS the
 *  unknown key and answers the whole scrollback as if it were the tail — a
 *  behavioural lie, not a graceful degradation — so a 7.1 face REFUSES a
 *  surviving 7.0 padi at the gate, and convergence drain-and-respawns the
 *  straddler.
 *
 *  7.2 (additive · minor) — the ACTIVE-TERMINAL gate answers TWO errors. A new
 *  declared `TerminalNotActive` ({@link TerminalNotActive}: `id` + `state`,
 *  `sleeping | parked`) joins `TerminalNotFound` on every member behind
 *  `requireActiveTerminal` — `screen.state`/`text`/`history`/`image`,
 *  `scratch.write`, `transcript.exportHtml` and `lifecycle.create`'s
 *  `child-of` parent — as {@link TerminalGateErrorSchema}. Until now a
 *  SLEEPING terminal's screen read answered "Terminal <id> not found", which
 *  every face repeated: an agent told a terminal it can see in the roster does
 *  not exist drops it instead of waking it.
 *
 *  A WIDENED ERROR CHANNEL is the 5.3 case, not the `resizeTo` case: a 7.1
 *  consumer's decoder refuses a `TerminalNotActive` frame, so the minor rule is
 *  what keeps it from ever meeting one (a newer binder against a 7.1 padi
 *  drains it before consuming its surface; an older binder against a 7.2 padi
 *  is build-mismatched and drains it first). For the gate-only faces (`kolu`,
 *  the MCP face — #1313) it is the 5.4/7.1 obligation: a 7.2 face asked to
 *  read a sleeping terminal must not be answered the old lie by a surviving
 *  7.1 padi, so it REFUSES one at the gate and convergence respawns the
 *  straddler. The two STREAM members keep answering `TerminalNotFound` for a
 *  dormant id — a `StreamSpec` has no error channel to widen, and the client's
 *  attach loop ends on that tag (`requireAttachableTerminal`).
 *
 *  7.3 (additive · minor) — an agent is PRESENT before it has a session. The
 *  record's `agent` gains a member, `AgentPresenceSchema` (`kolu-agents/vocab`):
 *  `{ kind, state: "starting" | "fresh" | "prompted", sessionId: string | null }`
 *  with every transcript field `null` — padi now publishes an agent from its
 *  FOREGROUND alone (the registry's `cli` match), `starting` while its screen
 *  is drawn, `fresh` once it has settled with nothing submitted to it, and
 *  `prompted` once padi has forwarded a submit to it and no transcript has
 *  spoken yet, where a 7.2 padi published `agent: null` until the agent's
 *  transcript existed (most agents write none until their first prompt; omp
 *  none until its first reply is done). The wait/watch bucket vocabulary
 *  (`WAIT_STATES`) gains `starting` and `fresh` with it: `watch.open`'s and
 *  `watchStates`' `states` accept them, and a state event may carry them;
 *  `prompted` buckets as `working`, so it needs no new word on that wire.
 *
 *  A WIDENED EMITTED UNION, so the 5.3 class: a 7.2 decoder refuses a record
 *  whose agent is a presence, and the minor rule is what keeps it from ever
 *  meeting one (a newer binder against a 7.2 padi drains it before consuming
 *  its surface; an older binder against a 7.3 padi is build-mismatched and
 *  drains it first). For the gate-only faces (`kolu`, the MCP face — #1313) it
 *  is the 7.1 obligation: a 7.3 face that waits for `fresh` or says to a fresh
 *  agent must not be served by a surviving 7.2 padi, which would answer
 *  "no agent — a plain shell" about the very terminal it is waiting on, so it
 *  REFUSES one at the gate and convergence respawns the straddler. A consumer
 *  that reads agent state only through the `agentProjection` folds needs no
 *  code change: the folds decide all three states (`starting`/`fresh` quiet for
 *  attention, idle for urgency, buckets of their own; `prompted` is work). One
 *  that narrows an `AgentInfo` to one kind's info must now rule a presence out
 *  first (`isAgentPresence`).
 *
 *  7.4 (additive · minor) — THE ROSTER IS A FACT, not an absence. A new
 *  read-only `roster` cell ({@link PadiRosterSchema}) carries THE CENSUS of the
 *  terminals padi supervises, or says it has not taken one: `settling` while
 *  the kaval endpoint is being booted-and-reconciled (or recycled),
 *  `established` once it has — with the epoch it was, and the ids it holds.
 *  padi knew this already — the serve-time empty seed its `urgency` fold gates
 *  on (`attention/fleetGate.ts`) — and kept it to itself, so every consumer of
 *  the `terminals` collection had to guess whether an empty roster meant
 *  "nothing is running" or "nothing has been adopted YET". The Conductor's
 *  watch guessed wrong: a redeploy's fresh padi served one information-free
 *  frame and every member terminal of every work was recorded `gone` (#2376).
 *  The ids ride this cell rather than being read off `terminals.keys` beside it
 *  because a reader of TWO members can be told `established` by one and an
 *  empty list by the other — which is what a projection of this surface does
 *  while its collections are still folding ({@link PadiRosterSchema}).
 *
 *  A NEW MEMBER, so the 6.0 class in reverse: a 7.4 binder subscribing `roster`
 *  against a surviving 7.3 padi meets a tag nobody serves. The minor rule is
 *  what keeps it from ever meeting one (a newer binder against a 7.3 padi drains
 *  it before consuming its surface; an older binder against a 7.4 padi is
 *  build-mismatched and drains it first), and a 7.3 CONSUMER is unaffected: it
 *  never asks. A member ADDED is a minor; only a member removed or reshaped —
 *  which breaks a consumer that already reads it — forces the major.
 *
 *  7.4 also ADDS the `pullRequest` STREAM — the pull request of a BRANCH in a
 *  REPOSITORY on this host, snapshot-then-changes ({@link PrResultSchema}, the
 *  same reading the per-terminal `pr` field carries, resolved by the same
 *  shared lookups on the same 30 s cadence). It exists because a pull
 *  request belongs to a BRANCH, not to a terminal: kolu's Conductor watches a
 *  piece of work keyed `(host, repo, branch)`, and asking a member terminal's
 *  record for the PR meant the one fact that ENDS a work (the merge) had no
 *  observer the moment the terminals were closed — which is the ordinary end of
 *  a Conductor-run waterfall (#2376). No terminal has to exist for this one.
 *  Same member class as `roster` above: added, so a minor.
 *
 *  7.4 also NARROWS one field of an existing member: a saved terminal's `id`
 *  on the `session` cell is a `TerminalId`, not a bare string
 *  (`SavedTerminalIdSchema`). It is the same member class as an added one for
 *  every READER — the value was always a terminal id and still decodes as a
 *  string — and the narrowing is what makes the WRITER honest: restore now
 *  re-spawns each saved terminal UNDER ITS SAVED ID, so a blob naming a terminal
 *  "0" (only an e2e fixture ever did) asks padi to open a PTY called "0" and to
 *  publish it on the `roster` census above, whose `ids` encode as `TerminalId` —
 *  an outbound encode failure that unwinds the whole mirror kolu-server holds,
 *  leaving every padi procedure answering "no live upstream link" with the
 *  daemon alive and idle (#2376).
 *
 *  7.5 (additive · minor) — THE ATTACH STREAM SAYS WHEN THE PTY RESIZED. A new
 *  `resized` arm on {@link PadiTerminalAttachFrameSchema} carries the pty's new
 *  grid AT ITS POSITION in the byte stream, and the `snapshot` arm's `grid`
 *  becomes REQUIRED. Together they let a consumer change its own terminal's
 *  size at exactly the points the pty's mirror changed its own, which is the
 *  only way the two screens can be made to agree: a viewer used to resize when
 *  its own box moved and the pty resized when that grid reached it a settle
 *  window later, so everything written in between was laid out for one size and
 *  parsed at the other — a cursor row apart, different lines out of scrollback,
 *  and a full-screen program's relative repaint then erasing the wrong rows on
 *  the viewer's side only (#2362, #2372).
 *
 *  A WIDENED EMITTED UNION plus a field made required, so the 5.3/7.3 class, not
 *  the `resizeTo` class: a 7.4 decoder refuses a `resized` frame outright, and a
 *  7.4 PADI omits a grid a 7.5 consumer's decoder now demands. The minor rule is
 *  what keeps either from happening (a newer binder against a 7.4 padi drains it
 *  before consuming its surface; an older binder against a 7.5 padi is
 *  build-mismatched and drains it first), and draining a padi is not what
 *  draining a kaval is — padi hands its terminals back. The kaval contract this
 *  rides on top of took the MAJOR it needed for the same shape (9.0), because
 *  there a skew costs live PTYs.
 *
 *  One LOCAL consequence worth stating, since the wire now forbids what the code
 *  used to permit: an attach torn down before kaval answers describes no screen
 *  at all, so padi emits NO snapshot frame for it rather than one carrying an
 *  invented grid.
 *
 *  7.6 (additive · minor) — WHICH MODELS A HARNESS OFFERS on this host. A new
 *  procedure, `agentDistro.models` (`{ harness, cwd }` →
 *  {@link AgentModelsSchema}): padi runs its serving package's
 *  `agent-distro --models <harness>` in `cwd`, with the profiles a new
 *  terminal here would get, and answers upstream's word — the ids the harness
 *  listed, or `unlisted` for one that cannot list, and how a launch takes a
 *  model. A list command that fails, a host whose agents are not ready, or a
 *  serving package OLDER than `--models` (it says what it answers itself, in
 *  its `share/agent-distro/answers`) is the declared
 *  {@link AgentModelsUnavailable} with the words — never an empty list, and
 *  never an older picker's error read as one. kolu's setup form fills its
 *  model question from it, kolu-server checks a model answer against it, and
 *  the fleet face reads a planner's launch words off it. And the
 *  `agentDistroStatus` cell's `ready` arm gains `answers` (what the serving
 *  package answers), so kolu-server refuses a harness question for a host
 *  whose agents are too old before any form exists. A member added and a
 *  required field on an emitted arm — the 7.4 and 5.3/7.3 classes: a
 *  minor.
 *
 *  7.7 (additive · minor) — HOW A LAUNCH TAKES A MODEL, asked on its own. A
 *  new procedure, `agentDistro.launch` (`{ harness }` →
 *  {@link AgentLaunchSchema}): padi runs its serving package's
 *  `agent-distro --launch <harness>`, which reads the harness's adapter and
 *  runs nothing, so a start never depends on a list that fails today — the
 *  fleet face reads a planner's launch words off this now, not off
 *  `agentDistro.models`. A host whose agents are not ready, or a package
 *  older than `--launch`, is the declared {@link AgentLaunchUnavailable}.
 *  And `agentDistro.models` runs its list in the environment a new terminal
 *  there ends up with — the person's shell, after their dotfiles — so a key
 *  only an rc file exports reaches it; a shell that cannot be asked is
 *  {@link AgentModelsUnavailable} naming it. A member added — the 7.4 class:
 *  a minor.
 *
 *  7.8 (additive · minor) — WHAT THE NEWEST PROMPT SAID. The omp and pi arms of
 *  the record's `agent` gain `lastPromptText` beside `lastPromptId`: the newest
 *  user entry's words, whitespace collapsed and cut to 512 characters, or
 *  `null` when there is none. `agent_say` reports a steer `landed` only when
 *  the prompt that moved carries the words it sent. A required field on an
 *  emitted arm — the 5.3/7.3 class: a minor.
 *
 *  7.9 (additive · minor) — PADI SAYS WHY IT IS SLOW. A new procedure
 *  namespace, `diagnostics`, with one input-less verb: `diagnostics.read`
 *  answers {@link PadiDiagnosticsSchema} — the child processes padi started in
 *  the last minute (per kind: runs, still running, time inside the start call,
 *  start-to-exit, and why each `gh` ran), event-loop stalls, one row per file
 *  watcher with who asked for it, padi's memory, and per-procedure call time
 *  with the part spent in children (#2387). A procedure rather than a cell: it
 *  costs nothing until somebody asks.
 *
 *  A MEMBER ADDED, so the `pullRequest` class: a newer binder against a
 *  surviving 7.8 padi drains it before consuming its surface, so nobody asks a
 *  7.8 padi for a verb it does not serve, and a 7.8 consumer never asks. No
 *  existing member changes shape.
 *
 *  7.10 (additive · minor) — A REPO WITH NO WORKING TREE SAYS SO, AND A MISSING
 *  BASE BRANCH CROSSES THE WIRE. Two changes, one minor. The record's `git`
 *  fact ({@link GitInfoSchema}) gains `isBare`: true when the repo has no
 *  working tree at its root, so the Code tab reads that folder from disk
 *  instead of asking git for a file list it cannot give (#2392). And
 *  `git.getStatus` / `git.getDiff` declare {@link GitBaseReadErrorSchema},
 *  adding {@link WorktreeBaseBranchMissing} — the class their handler always
 *  raised for a Branch comparison whose `origin` default was never fetched, and
 *  which failed the response encode because neither member declared it. A
 *  required field on an emitted value and a widened emitted error union — the
 *  5.3/7.3 class: a minor.
 *
 *  7.11 (additive · minor) — A PULL REQUEST SAYS WHETHER IT IS A DRAFT. The
 *  forge's `PrInfo` gains a required `isDraft`: GitHub retired its `DRAFT`
 *  merge state for this field, so a draft with green checks read as mergeable
 *  (#2410). `PrInfo` rides the record's `pr` fact, the `pullRequest` stream,
 *  and the saved terminals of the `session` cell and the `session.import` and
 *  `test__set` payloads. A required field on an emitted value — the 5.3/7.3
 *  class: a minor. A newer binder drains a surviving 7.10 padi, so no reading
 *  without `isDraft` reaches a consumer. The session side is still a minor: an
 *  older client that SENDS a session whose resolved PR lacks `isDraft` is
 *  refused at the decode, loudly, and nothing is overwritten; padi's own saved
 *  file is brought up by its state rung 1.6.0 (`backfillPrDraft`).
 *
 *  7.12 (additive · minor) — THE URGENCY FOLD SAYS WHEN IT IS NOT YET
 *  EVIDENCE. `PadiUrgency` gains `settled`: false while padi has not finished
 *  looking — before it adopts kaval's terminals, while it re-reads each
 *  adopted survivor's agent for the first time, and through a kaval recycle's
 *  drain — and true otherwise. An empty list in an unsettled frame means
 *  nobody has looked, not that nothing is happening; a reader that took it as
 *  fact dropped every unread mark and then rang for every idle agent after a
 *  redeploy. It rides the value, not the `roster` cell beside it, because two
 *  members arrive apart. A decoding default of `true`: a frame from a 7.11
 *  padi, which omits the key, reads as it always did.
 *
 *  7.13 (additive · minor) — WHERE A BRANCH IS CHECKED OUT. A new STREAM,
 *  `branchCheckout` (`{ repoPath, branch }` → {@link BranchCheckoutSchema}),
 *  snapshot-then-changes: the repository's root, by the rule the record's
 *  `git.mainRepoRoot` is read by, and the folder git says the branch is
 *  checked out in, or none — re-asked when a worktree is added or removed
 *  and when any checkout's HEAD moves. It exists for the reason `pullRequest`
 *  did in 7.4: a work's folder belongs to its BRANCH, not to a terminal.
 *  kolu's Conductor read a work's folder off the first member terminal that
 *  was in any repository, so a terminal standing in another worktree lent
 *  the work that worktree's files. No terminal has to exist for this one. A
 *  member added, the `pullRequest` class: a minor.
 *
 *  7.14 (additive · minor) — PI CAN BE AWAITING YOU. The pi arm of the
 *  record's `agent` gains `awaiting_user` in its `state`: pi reports its own
 *  state into the terminal (OSC 7501), and a `blocked` report — an extension
 *  dialog, a sign-in — now shows as awaiting the person, which pi's
 *  transcript could never say. A value added to an emitted union — the
 *  5.3/7.3 class, like the error union 7.10 widened: a minor.
 *
 *  7.15 (additive · minor) — THE DAEMON STATUS SAYS WHEN IT IS SLOW, AND WHY
 *  IT WAS REPLACED. The `connected` arm gains `slowSince` (padi's clock, an
 *  identity for "this daemon is answering slowly, nothing has been restarted")
 *  and `autoRecoveredWhy` (`no-answer` / `not-listening` /
 *  `lost-on-reconnect`), set together with `autoRecoveredAt`. Two optional keys
 *  on one arm: an older padi omits both, and a newer reader treats their
 *  absence as it always did.
 *
 *  7.16 (additive · minor) — A PULL REQUEST SAYS WHEN IT CLOSED. The forge's
 *  `PrInfo` gains `closedAt`: the instant it stopped being open, as the forge
 *  spells it, or `null` while it is open. It is what tells a work whether a
 *  merged or closed pull request was open during that work. A decoding
 *  default of `null`: a 7.15 frame, and an older saved session, read as "not
 *  said", so no state rung is needed. A new field on an emitted value with a
 *  decoding default — the 7.12 class: a minor.
 *
 *  And the `pullRequest` stream's input changes shape: the branch becomes an
 *  `ask` — the pull request of a branch, found from its checkout, or one
 *  pull request by number. A reshaped procedure input is the 4.5 class:
 *  still a minor, because convergence drains the mismatched peer before it
 *  speaks. A branch checked out nowhere on the host answers `pending`.
 *
 *  7.17 (additive · minor) — A PROGRAM CAN ASK FOR YOU. A new CELL,
 *  `programNotifications`: the latest bell or OSC 9 / 99 / 777 message of
 *  each terminal that ran no agent when it arrived, stamped with padi's
 *  clock, from kaval's 9.2 `programNotification` stream. A member added, the
 *  1.2 `hostInventory` / 7.13 `branchCheckout` class: a minor.
 *
 *  7.18 (additive · minor) — THE FORM'S MODEL LIST, REMEMBERED AND CHECKED.
 *  A new STREAM, `agentDistroModelList` (`{ harness, cwd }` →
 *  {@link AgentModelListFrameSchema}): padi remembers the last list it READ
 *  for a harness, folder and agent layer, so a form opens on it at once and
 *  checks it again in the background on every open. Frames name their state:
 *  `asking` (nothing remembered), `checking` (the remembered list), `read` (a
 *  list just read), and `failed` (the host's words; the remembered list is
 *  kept for the next open). The form counts its own check's seconds, so no
 *  frame carries a stamp: a host's clock is not the browser's.
 *  `agentDistro.models` still answers a list read NOW — it never answers the
 *  remembered one — and what it reads is remembered. The memory is padi's and
 *  its alone: a process restart starts empty. A member added — the
 *  `pullRequest` class: a minor.
 *
 *  7.20 (additive · minor) — A MERGED WORK'S WORKTREE CAN BE RETIRED. A new
 *  member, `git.worktreeRetire` (`{ repoPath, branch, pushed, savedFrom }` →
 *  {@link WorktreeRetireOutputSchema}): remove the branch's worktree git says
 *  it is checked out in if nothing in it could be lost, and the local branch
 *  only by compare-and-delete at the commit the check saw. `savedFrom` is the
 *  folder kolu listed and saved the work's files from, a GUARD: git's answer
 *  for another folder is `kept: folder-moved`, never a removal. It answers
 *  `removed` (with whether the branch went), `kept` with a closed reason, or
 *  `absent` (the branch is checked out nowhere). A member added — the
 *  `pullRequest` class: a minor.
 *
 *  7.19 (additive · minor) — kolu RESTORES BY ITSELF when it replaced a kaval
 *  at start. `daemonStatus`'s `autoRecoveredWhy` gains `replaced-at-start` — a
 *  NEW EMITTED VARIANT, the 4.1 class: a newer binder against an older padi
 *  fails the minor rule and drains it first, and an older binder against a
 *  newer padi is build-mismatched and drained by the build axis, so no client
 *  schema without the literal ever reads a status that carries it. kaval and
 *  its contract are untouched.
 *
 *  7.21 (additive · minor) — A PROGRAM THAT IS NOT AN AGENT SAYS HOW IT IS.
 *  The ACTIVE arm gains `program`: the terminal's main Program Status record
 *  (OSC 7501, from kaval's 9.3 `programStatus` stream) when no agent is
 *  detected there and the record's name is not one a known agent reports
 *  under — its state, kind, name, cleaned message and progress — or `null`.
 *  It is a live fact, so the sleeping and parked arms and every saved session
 *  are untouched. The `urgency` lists now fold it in: a blocked or failed
 *  program is in `awaitingIds`, a working one in `workingIds`, a done one in
 *  `finishedIds`. A new field on an emitted value with a decoding default —
 *  the 7.12 / 7.16 class, the rolling-deploy precedent of `finishedIds`: a
 *  7.20 padi's record omits the key and reads as "no program".
 *
 *  The same release gives the `urgency` cell `programs`: which of the ids in
 *  its lists are a program's, with the state each reported — ids and states
 *  only, never the words — so an alert for a host that is not on screen says
 *  what the program did. Decodes to `[]` from a 7.20 padi, whose lists hold
 *  agents only.
 *
 *  7.22 (additive · minor) — RESTART KAVAL SAYS WHEN IT DID NOT RESTART.
 *  `lifecycle.recycleKaval`'s declared error gains `KavalNotReplaced` beside
 *  `KavalContractSkew`: the kaval it was asked to replace answered as ours and
 *  could not be proven the process to stop, so no daemon was stopped — `reason`
 *  names the missing proof, `pid` the pid it reported, `terminals` whether the
 *  programs were left untouched (refused before the drain) or are coming back
 *  on the old daemon (refused after it). A NEW EMITTED VARIANT, the 7.19 class: a newer binder
 *  against an older padi fails the minor rule and drains it first, and an
 *  older binder against a newer padi is build-mismatched and drained by the
 *  build axis, so no client schema without the tag ever reads it. kaval and
 *  its contract are untouched.
 *
 *  7.23 (minor) — THE HOST SAYS WHO IS IN A WORKTREE, AND KEEPS IT. A new
 *  member, `git.worktreeTerminals` (`{ worktreeRoot }` → `{ ids }`): every
 *  terminal on this host standing anywhere inside the worktree, in any arm,
 *  by real path — the close dialog's removal guard. `git.worktreeRemove`'s
 *  input is reshaped to `{ worktreeRoot }` (the 4.5 class) and its declared
 *  error widens with `WorktreeInUse` (the 7.22 class): padi refuses by itself
 *  to remove a worktree a terminal is in, removes the real path it checked,
 *  and answers a gone folder with the already-declared `FileGone` instead of
 *  asking git. And the record's `git` fact loses
 *  `worktreePath`, the folder the reading was asked about under a name that
 *  read as the worktree's root (#2519) — the terminal's `cwd` says the first,
 *  `repoRoot` the second. A newer reader ignores the key from an older padi;
 *  an older binder against a newer padi is build-mismatched and drained by
 *  the build axis; an older GATE-ONLY face meets a loud decode refusal on the
 *  record (the 5.10 caveat). Kept a minor, as 5.10 was. */
export const PADI_SURFACE_VERSION = "7.23";

/** The `version` cell payload — padi's self-declared surface contract version. */
export const PadiVersionSchema = Schema.Struct({
  contractVersion: Schema.String,
});
export type PadiVersion = typeof PadiVersionSchema.Type;

/** The value a fresh `version` subscriber sees — this build's version. */
export const DEFAULT_PADI_VERSION: PadiVersion = {
  contractVersion: PADI_SURFACE_VERSION,
};

/** ONE FRAME OF THE FORM'S LIVE MODEL LIST — the state of padi's remembered
 *  list for a harness, folder and agent layer:
 *
 *  - `asking`: nothing remembered, a check started now;
 *  - `checking`: a remembered list, being checked;
 *  - `read`: a list just read (and remembered for the next open);
 *  - `failed`: the check failed, in the host's own words. The remembered list
 *    is not erased; the next open offers it again.
 *
 *  No frame carries a stamp: the form counts the seconds of its own attempt,
 *  and a host's clock is not the browser's.
 *
 *  Snapshot-then-changes: the first frame is the state as it stands, and a
 *  layer change re-emits the new key's snapshot. DELTA/fail-through: a replayed
 *  late frame would describe another key's check. */
export const AgentModelListFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("asking"),
  }),
  Schema.Struct({
    kind: Schema.Literal("checking"),
    models: AgentModelsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("read"),
    models: AgentModelsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    why: Schema.String,
  }),
]);
export type AgentModelListFrame = typeof AgentModelListFrameSchema.Type;

// ── Identity (padi's own build commit · surfaceVersion · boot time) ───────

/** The `identity` cell payload — padi's own honest identity, PER HOST. padi is the
 *  sole authority on its own identity (P3): these are the EXACT facts it already
 *  advertises on the frozen control-core `hello` ({@link PadiHelloSchema}'s
 *  `commit`/`surfaceVersion`/`startedAt`, below) — re-served here, on `padiSurface`
 *  itself, so a per-host `padiMap` entry (W4's cross-host dock) can read the
 *  RUNNING padi's own identity directly instead of riding the single legacy bind
 *  (`daemonInventory.boundPadi` / `app.cells.padiLink`), which only ever describes
 *  whichever ONE padi kolu-server happens to be bound to — a wrong-host lie the
 *  instant a REMOTE host is active.
 *
 *  `commit` is DECLARED, not "absent until known": `null` means padi ITSELF has
 *  declared "no commit" (a dev/off-nix build with no `PADI_COMMIT_HASH`) — a real
 *  fact, rendered "—". This is NEVER the encoding for "the cell hasn't arrived over
 *  the wire yet" — that is the subscription's own pending state (the client reads
 *  `undefined`, not a synthesized `null`), so the two "unknown"s can't be conflated
 *  (see `padiPresentation.ts`'s `toPadiPresence` on the client). `surfaceVersion`
 *  and `startedAt` are likewise always DECLARED once the cell arrives — never
 *  optional-absent.
 *
 *  `startedAt` is padi's RAW boot epoch, stamped on padi's OWN clock — a consumer
 *  on a DIFFERENT host must reproject it through that entry's `clock.toLocal`
 *  before computing an uptime (never `browserNow − rawRemoteEpoch`, the
 *  metadata-boundary bug `useDaemonStatus.ts`'s `localDaemonStatus` already fixed
 *  for `daemonStatus.startedAt` — this cell's consumer must mirror it). */
export const PadiIdentitySchema = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  surfaceVersion: Schema.String,
  startedAt: Schema.Number,
  /** padi's lifetime policy (`forever` in production; `boundToPid` under a
   *  test/smoke run) — surfaced for the Padi dialog's lifetime row. A live padi
   *  seeds it synchronously at boot, so a subscriber sees the real value from the
   *  first frame; OPTIONAL only so a binder reading a survivor padi that predates
   *  the field parses without a forced drain (the reader falls back to "—"). */
  lifetime: Schema.optionalKey(DaemonLifetimeInfoSchema),
});
export type PadiIdentity = typeof PadiIdentitySchema.Type;

/** The pre-boot placeholder — practically unobservable: padi computes the real
 *  identity synchronously (no I/O) at surface-deps construction and seeds the
 *  store with it directly, so a fresh subscriber sees the real value from the
 *  first frame. Kept only because every cell needs a `default` (spec completeness,
 *  the `liveWhen`-adjacent contract every other cell here follows). */
export const DEFAULT_PADI_IDENTITY: PadiIdentity = {
  commit: null,
  surfaceVersion: PADI_SURFACE_VERSION,
  startedAt: 0,
  lifetime: { kind: "forever" },
};

// ── Status (the per-host build-currency axis) ─────────────────────────────

/** The `status` cell payload — host-side facts the dock's kaval column reads
 *  that are NEITHER a daemon-liveness transition (that rides the `daemonStatus`
 *  collection) NOR a terminal record. Today just `expectedKaval` — the identity
 *  of the kaval THIS padi would spawn (its own baked closure `staleKey` + git
 *  `navigableCommit`), the *expected* operand of B3.4's read-site currency nudge
 *  (`expectedKaval.staleKey !== daemonStatus.identity.staleKey`). A build
 *  CONSTANT (never changes at runtime), so padi seeds it once at boot; off-nix
 *  the id is "" and the field is omitted, so the nudge stays silent. This is the
 *  member that lets the last kaval read leave `packages/server` (W1.R7 — the
 *  expected identity was the surface-app `buildInfo` cell's extra axis before). */
export const PadiStatusSchema = Schema.Struct({
  expectedKaval: Schema.optionalKey(PtyHostIdentitySchema),
});
export type PadiStatus = typeof PadiStatusSchema.Type;

/** The value a fresh `status` subscriber sees before padi seeds it — no expected
 *  kaval known yet. */
export const DEFAULT_PADI_STATUS: PadiStatus = {};

// ── Roster (has this padi finished adopting its terminals?) ───────────────

/** The `roster` cell payload — THE CENSUS OF THIS HOST'S TERMINALS, or the
 *  statement that there isn't one yet.
 *
 *  Not the rows (those are the `terminals` collection): WHICH IDS THIS HOST
 *  HAS, as one frame padi states about itself. padi serves its surface BEFORE
 *  it boots the kaval endpoint and reconciles the saved session, so its first
 *  frame is an information-free empty registry, and a kaval recycle empties the
 *  registry again between the drain and the re-park. In both windows "that id
 *  is not listed" means NOTHING HAS BEEN ADOPTED YET, not "that terminal is
 *  dead" — a distinction padi already draws for its own attention folds
 *  (`attention/fleetGate.ts`) and now states out loud, because every consumer
 *  of an absence needs it: kolu-server's Conductor watch (`gone` requires a
 *  Ready host), the client's per-terminal standing, the deep-link gone-verdict.
 *
 *  THE CENSUS RIDES THE SAME FRAME AS THE STANDING, and that is the point. A
 *  reader that takes the standing from one member and the list from another can
 *  be told "established" by one and an empty list by the other — which is
 *  exactly what a PROJECTION of this surface does, because kolu-server's
 *  per-host mirror marks a session connected on its first folded CELL frame
 *  while the `terminals` collection it mirrors has not folded yet. The
 *  Conductor's watch read that pair and recorded every member of every work
 *  `gone` on a redeploy whose terminals were adopted, alive, under the same ids
 *  (#2376). Two members cannot be made to arrive together; one member cannot be
 *  made to arrive apart. So the ids are HERE, and a census that has not been
 *  taken has nowhere to be written down.
 *
 *  A SUM, not a boolean: `established` carries WHEN the roster became
 *  authoritative, which is the one thing a reader debugging a false absence
 *  wants (and what distinguishes "established at boot" from "re-established
 *  after a recycle" in a log). There is nowhere to put a timestamp — or a
 *  census — on a `settling` roster, because there isn't one. */
export const PadiRosterSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("settling") }),
  Schema.Struct({
    kind: Schema.Literal("established"),
    at: Schema.Number,
    /** Every terminal id this host holds — the SAME keys the `terminals`
     *  collection carries records for, stated by the registry that is their
     *  authority. A record may still be on its way; membership is answered
     *  here. */
    ids: Schema.Array(TerminalIdSchema),
  }),
]);
export type PadiRoster = typeof PadiRosterSchema.Type;

/** The honest pre-adopt value, and the cell's default: a padi that has not said
 *  otherwise has not finished adopting. A fresh subscriber therefore learns
 *  "settling" rather than an empty roster it would read as an absence — the
 *  whole point of the member. */
export const DEFAULT_PADI_ROSTER: PadiRoster = { kind: "settling" };

/** Is this roster EVIDENCE — may a reader conclude that a terminal missing from
 *  it is really gone? The one fold both sides read, so the browser's standing
 *  and kolu-server's watch cannot answer it differently.
 *
 *  A PREDICATE, so a caller that goes on to read the census does not have to
 *  re-spell the arm test to get at it.
 */
export const rosterIsEstablished = (
  roster: PadiRoster,
): roster is Extract<PadiRoster, { readonly kind: "established" }> =>
  roster.kind === "established";

/** Does this host hold that terminal? `null` when the roster is settling — the
 *  question has no answer yet, which is NOT `false`. The one place a caller's
 *  "is it there?" is decided, so nobody re-derives it from a list that may be a
 *  projection's empty seed. */
export const rosterHolds = (roster: PadiRoster, id: string): boolean | null =>
  roster.kind === "established" ? roster.ids.some((held) => held === id) : null;

// ── Host-daemon inventory rows (the "Running daemons" leak diagnostic) ─────
//
// One running kaval / padi the host-daemon scan enumerated — the read-only diagnostic
// rows the Kaval + Padi info dialogs list so a LEAKED daemon (a pre-upgrade kaval, a
// second padi at another state-root) is visible AT A GLANCE. (srid hit this dogfooding
// W2.2: a leaked pre-W2.2 kaval was invisible in the UI — only a `kaval-tui: more than
// one kaval daemon is running` CLI error surfaced it.) Read-only enumeration: scan the
// runtime dir, read each gate pid, read-only probe status — it NEVER kills/reaps.
//
// These live HERE, in @kolu/padi's browser-safe surface vocabulary, because padi OWNS
// the daemon domain (it discovers, adopts, and supervises the host's daemons — a kaval
// gate pid is a padi-domain fact, NOT terminal-awareness). One scan implementation (in
// @kolu/padi), one wire shape here. kolu-server's local-machine scan
// (`kolu-common/surface`'s `daemonInventory` cell) IMPORTS these shapes from here — the
// established `kolu-common → @kolu/padi` direction (the reverse is what the seal forbids).
//
// Honesty (#1034): every field the probe couldn't read is an honest `null` (rendered
// "—"), never a fabricated zero/version.

export const RunningKavalSchema = Schema.Struct({
  /** The rendezvous socket path — the pasteable `--socket` value. */
  socket: Schema.String,
  /** Discovery's human label ("standalone kaval" | "kolu @ <state-root>" |
   *  "kolu-server on port <port>"), decided at discovery's matching branch. */
  label: Schema.String,
  /** The structural kind: `stateRoot` (a padi's kaval — carries a state-root
   *  manifest, incl. an ADOPTED legacy-address kaval), `port` (an UN-adopted legacy
   *  `kaval-<port>/` with NO manifest — a genuine stray/leak), `standalone`, or
   *  `unknown`. */
  kind: Schema.Literals(["stateRoot", "port", "standalone", "unknown"]),
  /** The gate-holder pid (`kaval.pid`), or null if unreadable. */
  gatePid: Schema.NullOr(Schema.Int),
  /** Live terminal count from `terminal.list`, or null when the listener is honestly
   *  absent (never a fake 0 and never a swallowed protocol failure). */
  terminalCount: Schema.NullOr(Schema.Int),
  /** The kaval's build commit from the frozen `control.core.hello` identity fragment,
   *  or null for honest unknown (pre-fragment/off-Nix) or an absent listener. */
  buildCommit: Schema.NullOr(Schema.String),
  /** The pty-host contract version, or null when the listener is honestly absent. */
  contractVersion: Schema.NullOr(Schema.String),
  /** Whether the scanning host's kolu ACTIVELY owns this kaval ("in use by kolu"), and —
   *  when it does — whether it sits at the pre-padi LEGACY `kaval-<port>/` address (padi
   *  ADOPTED a live pre-W2.2 kaval on upgrade rather than leaking it — a KNOWN converging
   *  state, not a leak, until the next recycle spawns it at the digest address).
   *
   *  A discriminated pair, NOT two independent booleans: `atLegacyAddress` exists ONLY on
   *  the `active` arm, so the nonsense "legacy-but-not-owned" state is UNREPRESENTABLE
   *  (P4). Only the host serving its OWN `hostInventory` marks `active` — a local-machine
   *  scan under a remote binding is always `{ active: false }` (kolu is bound elsewhere). */
  held: Schema.Union([
    Schema.Struct({ active: Schema.Literal(false) }),
    Schema.Struct({
      active: Schema.Literal(true),
      atLegacyAddress: Schema.Boolean,
    }),
  ]),
});
export type RunningKaval = typeof RunningKavalSchema.Type;

export const RunningPadiSchema = Schema.Struct({
  /** padi's rendezvous socket path. */
  socket: Schema.String,
  /** padi's state-root (from the digest→root manifest), or null if unreadable. */
  stateRoot: Schema.NullOr(Schema.String),
  /** The gate-holder pid (`padi.pid`), or null if unreadable. */
  gatePid: Schema.NullOr(Schema.Int),
  /** True iff this is the padi the scanning host's kolu owns ("in use by kolu"). The
   *  active padi's contract version + build commit do NOT ride this row — padi cannot
   *  probe a foreign padi, so every non-active row would carry nulls; the one bound
   *  padi's identity is published once on `daemonInventory.boundPadi` (the honest
   *  fresh-each-tick live read that also works over ssh). */
  active: Schema.Boolean,
});
export type RunningPadi = typeof RunningPadiSchema.Type;

/** One host's daemon inventory — every running kaval + padi on a single machine. The ONE
 *  container both `padiSurface.hostInventory` (the bound host's own scan) and
 *  `kolu-common/surface`'s `daemonInventory.localScan` (kolu-server's local-machine scan)
 *  compose, so the scanner returns one neutral shape, not two lockstep copies. */
export const HostDaemonInventorySchema = Schema.Struct({
  kavals: Schema.Array(RunningKavalSchema),
  padis: Schema.Array(RunningPadiSchema),
});
export type HostDaemonInventory = typeof HostDaemonInventorySchema.Type;

/** The `hostInventory` cell payload — the bound padi's scan of its OWN host, riding the
 *  re-served surface so the dialog's bound-host list works identically local and remote.
 *  Structurally {@link HostDaemonInventorySchema} (the same shape kolu-server's local
 *  scan uses). */
export const PadiHostInventorySchema = HostDaemonInventorySchema;
export type PadiHostInventory = typeof PadiHostInventorySchema.Type;

/** The honest pre-sample value — empty lists, so a fresh subscriber renders no
 *  fabricated daemons until padi's first scan lands. */
export const DEFAULT_PADI_HOST_INVENTORY: PadiHostInventory = {
  kavals: [],
  padis: [],
};

// ── The composed `terminals` value — active | sleeping | parked ───────────

/** RESERVED cross-host dock axis. Absent on every W1 record (one padi serves
 *  ONE host, so a canvas holds no foreign host to name), but present in the
 *  contract from 1.0 so the cross-host dock (W4) — foreign hosts' rows in the
 *  dock, click = switch + focus — lands without a contract break. Merged onto
 *  every arm so the dock projection reads one field regardless of record state. */
export const PadiHostAxisSchema = Schema.Struct({
  /** The host a dock row belongs to, for the cross-host dock. Undefined on a
   *  single-host canvas (W1–W3) — never populated until the W4 aggregation. */
  host: Schema.optionalKey(Schema.String),
});

/** The active arm — the full live `TerminalMetadata` active record + the
 *  reserved host axis. */
export const PadiActiveTerminalSchema = Schema.Struct({
  ...ActiveTerminalSchema.fields,
  ...PadiHostAxisSchema.fields,
});

/** The sleeping arm — the restore-relevant sleeping record + the host axis. */
export const PadiSleepingTerminalSchema = Schema.Struct({
  ...SleepingTerminalSchema.fields,
  ...PadiHostAxisSchema.fields,
});

/** The parked arm — the restore-relevant persisted projection + the shared
 *  authored fields + the `parked` discriminant + the host axis. Built from the
 *  SAME `PersistedSnapshotSchema` + `KoluAuthoredFieldsSchema` base the
 *  `sleeping` arm uses, so the three arms can't drift on the authored shape. */
export const PadiParkedTerminalSchema = Schema.Struct({
  ...PersistedSnapshotSchema.fields,
  ...KoluAuthoredFieldsSchema.fields,
  ...ParkedDiscriminantSchema.fields,
  ...PadiHostAxisSchema.fields,
});

/** The `parked` arm as a standalone type — the reboot-killed active record padi
 *  parks at boot. Exported so a client type-guard (`isParked` in
 *  `useTerminalMetadata.ts`) can narrow the composed `PadiTerminal` union to it
 *  at the single client bridge, instead of re-deriving a widened `.state` cast. */
export type PadiParkedTerminal = typeof PadiParkedTerminalSchema.Type;

/** The composed terminal record padi serves — `active | sleeping | parked`,
 *  discriminated on `state`. The server-side `authored ⋈ snapshot` join
 *  (`composeTerminalMetadata`) produces the `active`/`sleeping` arms; `parked`
 *  is reserved (W1.R produces it). Supersedes the client-side reader-join: one
 *  writer composes both halves, so no fold crosses a wire. */
export const PadiTerminalSchema = Schema.Union([
  PadiActiveTerminalSchema,
  PadiSleepingTerminalSchema,
  PadiParkedTerminalSchema,
]);
export type PadiTerminal = typeof PadiTerminalSchema.Type;

/** The active arm as a standalone type — the live record a WIRE reader gets. */
export type PadiActiveTerminal = typeof PadiActiveTerminalSchema.Type;

/** Narrow a WIRE terminal record to its ACTIVE arm, or `undefined` when it is
 *  sleeping / parked / absent — `activePadiTerminal(rec)?.ports`.
 *
 *  The wire twin of `vocab.ts`'s {@link activeArm}, and it exists for the same
 *  reason that one does: so "is this record live?" has exactly one spelling per
 *  seam rather than a `state === "active"` check scattered through every reader.
 *  Two of them rather than one because they narrow two genuinely different types
 *  — `activeArm` takes the composed `TerminalMetadata` a store holds, this takes
 *  the `PadiTerminal` a collection frame carries, and the union's PARKED arm
 *  exists only on the wire side. A single reader over both would have to widen to
 *  their intersection, which is the shape neither caller actually has. */
export function activePadiTerminal(
  record: PadiTerminal | null | undefined,
): PadiActiveTerminal | undefined {
  return record?.state === "active" ? record : undefined;
}

/** Is this wire record the PARKED arm — a reboot-killed record padi parked at
 *  boot, which is a restore-card row rather than a live terminal?
 *
 *  Exported (rather than left as each reader's `state === "parked"`) for the
 *  same reason {@link activePadiTerminal} is: so a narrowing of padi's wire
 *  union has one spelling per seam. kolu declared this guard privately in its
 *  own client bridge; an out-of-repo consumer holding the same three-arm union
 *  had no way to reach it, and no honest way past it. */
export function isParkedTerminal(
  record: PadiTerminal,
): record is PadiParkedTerminal {
  return record.state === "parked";
}

/** Narrow a wire record to the TILE record — the honest two-arm
 *  `TerminalMetadata` (`active | sleeping`) that every tile-rendering consumer
 *  expects — or `undefined` for a parked record or an absent one.
 *
 *  This is the ONE type bridge where padi's wire shape meets a client's domain
 *  type, and it belongs here rather than in each client. A parked record has no
 *  live arm and no `sleptAt`: it is not a tile, it is a row on a restore card,
 *  and every fold over a terminal's live state (`activeArm`, `sleepingArm`, a
 *  dock row's paint) is undefined for it — not by oversight, by what the record
 *  IS. A reader who has one and wants a tile wants exactly this answer.
 *
 *  It folds "has not arrived" and "arrived but parked" into one `undefined`,
 *  deliberately: both mean "there is no tile here", which is the only question
 *  the caller is asking. A caller that needs the census apart (kolu's does, to
 *  count parked records for its restore card) tests {@link isParkedTerminal}
 *  itself, on the raw record, before reaching for this.
 *
 *  NOTE — two unrelated things are called "parked" in this stack, and they are
 *  not the same fact. THIS one is padi's record state: the terminal is gone, its
 *  record persisted. The dock row's `parked` BUCKET is a staleness verdict
 *  (`isStale(recencyAt)` — the row fell outside the user's activity window) over
 *  a terminal that is perfectly alive. A row fold's `parked: boolean` parameter
 *  always means the second one. */
export function tileTerminalOf(
  record: PadiTerminal | null | undefined,
): TerminalMetadata | undefined {
  if (record === null || record === undefined) return undefined;
  return isParkedTerminal(record) ? undefined : record;
}

// ── The urgency projection (recency-free) ─────────────────────────────────

/** The recency-FREE urgency fold off the registry: how many terminals await
 *  the user, and which. The ONE thing kolu-server reads from every warm binding
 *  (for cross-host badge fan-in), so it deliberately carries ids and NO
 *  recency — nothing cross-host ever compares two hosts' clocks. No separate
 *  count: a count that could disagree with `awaitingIds` is a second source of
 *  truth for one fact, so the count is DERIVED at every read site as
 *  `awaitingIds.length` (see `HostSelectorStrip.tsx`'s `awaiting()`), never
 *  carried on the wire. */
export const PadiUrgencySchema = Schema.Struct({
  /** The ids of the terminals whose agent is awaiting the user
   *  (`awaiting_user`) — or, with no agent, whose program reports `blocked`
   *  or `error` (`attentionClass`; the other lists take a program the same
   *  way: `working` here is working, `done` is finished) — for a badge
   *  deep-link to focus one, and for the badge COUNT (`.length`), read at the
   *  consumer, never duplicated here. */
  awaitingIds: Schema.Array(TerminalIdSchema),
  /** The ids of the terminals whose agent just FINISHED its turn and is idling
   *  (`waiting`) — the other half of the attention model. Carried so the ONE
   *  cross-host attention owner (`useAttention`) applies the SAME rules to a
   *  finished agent on a background host as on the active one (fire once if
   *  unseen, quiet host-tab mark), instead of a finish being legible only on the
   *  host you're looking at. Recency-free like `awaitingIds`.
   *
   *  A DECODING DEFAULT for ROLLING-DEPLOY safety: a newer client reading an
   *  OLDER padi's `urgency` frame (which predates this field) parses it as `[]`
   *  rather than failing validation and breaking the whole cell — asking keeps
   *  working, and finishes light up the moment that host's padi catches up.
   *
   *  KEY-level (`withDecodingDefaultKey`, PLAN #17), which reproduces zod's
   *  `.default([])` in BOTH directions and is pinned by a byte fixture: a
   *  MISSING key decodes to `[]`, an explicit `undefined` is REJECTED (an older
   *  padi omits the key, it never sends `undefined`), and ENCODING always emits
   *  the key — so a frame this build serves is byte-identical to the zod-era
   *  one. `Effect.sync` (not `Effect.succeed`) so each decode gets its OWN
   *  array rather than one shared mutable instance. */
  finishedIds: Schema.Array(TerminalIdSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.sync(() => [])),
  ),
  /** The ids of the terminals whose agent is WORKING (thinking / tools /
   *  background) — the third leg of the host-tab attention summary (working ·
   *  needs-you · unseen), carried so a background host's tab can say "3 agents
   *  in flight" without mirroring its full terminals collection. Ids, not a
   *  count, per the no-second-source law above (`.length` at the consumer).
   *  The same rolling-deploy decoding default as `finishedIds`. */
  workingIds: Schema.Array(TerminalIdSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.sync(() => [])),
  ),
  /** The ids of the terminals whose agent ended its turn but has NOT yet gone
   *  effectively quiet (`waiting` ∧ ¬EF2) — the lingering tail an agent leaves
   *  while its last output is still landing. Carried because ACTIVITY, not
   *  `working`, is what every attention surface actually means: the pip keeps
   *  MOVING through this window (`attentionActive`'s `linger` leg), so a host tab that
   *  counted only `workingIds` would show nothing beside a terminal visibly
   *  still going — the exact paint/count disagreement this cell exists to
   *  prevent. Disjoint from `finishedIds` by construction (a waiting agent is
   *  in exactly one of the two), so a consumer can add the lists without
   *  de-duplicating. The same rolling-deploy decoding default. */
  lingerIds: Schema.Array(TerminalIdSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.sync(() => [])),
  ),
  /** Whether this frame is EVIDENCE. `false` while padi has not finished
   *  looking: before it adopts kaval's terminals, while it reads each adopted
   *  survivor's agent for the first time, and through a kaval recycle's drain.
   *  The lists of an unsettled frame are empty because nobody has looked, not
   *  because nothing is happening, so a reader keeps what it last knew rather
   *  than taking them as fact. `true` for every frame padi folded from a fleet
   *  it has seen.
   *
   *  Decodes to `true` when ABSENT: a 7.11 padi never says, and every frame it
   *  served reads as it always did. */
  settled: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  /** WHICH OF THE TERMINALS IN THE LISTS ABOVE ARE A PROGRAM'S, and the state
   *  each reported — every terminal whose class came from a program that is
   *  not an agent (OSC 7501), written in the same `recomputeUrgency` pass,
   *  under the same no-agent rule the partition reads. An alert for a host
   *  that is not on screen has these ids and nothing else, so this is what
   *  lets it say what the PROGRAM did ("failed") instead of naming an agent.
   *
   *  Ids and states ONLY, never the program's words: this cell is read for
   *  every host, and a program's untrusted line stays on its terminal record.
   *  In the lists' order; every id here is also in one of the lists.
   *
   *  Decodes to `[]` when ABSENT, the `finishedIds` precedent: a padi that
   *  predates it lists agents only, so every id it serves is an agent's. */
  programs: Schema.Array(
    Schema.Struct({
      id: TerminalIdSchema,
      state: TerminalProgramSchema.fields.state,
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.sync(() => []))),
});
export type PadiUrgency = typeof PadiUrgencySchema.Type;

/** Two urgency readings are equal when they carry the same ids in ALL FOUR
 *  lists, each in the same order, AND the same `settled` — the urgency cell's
 *  `equals`, so the ~150 ms agent firehose (the `terminals` collection's
 *  write-triggers, which the derived `urgency` cell recomputes off) can't
 *  re-publish an unchanged projection. Comparing every list is load-bearing: a
 *  frame where only the finished set changed must survive this ONE wire dedup
 *  point so the finish transition reaches `useAttention` and fires, and a
 *  working→linger move (the same terminal, a different list) must reach the
 *  host tab or its activity count freezes. `settled` is load-bearing the same
 *  way: an unsettled empty frame and a settled empty one carry the same lists,
 *  and a quiet host that finished looking must still say so. `programs` too:
 *  a program going from blocked to failed stays in the asking list, and the
 *  alert that names what it did must still learn of it. Every count is
 *  derived (`.length`), so comparing these six is already complete. Lives
 *  here beside the value schema (it is a property of the `PadiUrgency` VALUE)
 *  so the spec can declare it directly — the bridge's "equals lives at the
 *  member, once" law — without `surface.ts` reaching into the fold module. */
export function urgencyEqual(a: PadiUrgency, b: PadiUrgency): boolean {
  return (
    a.settled === b.settled &&
    sameIds(a.awaitingIds, b.awaitingIds) &&
    sameIds(a.finishedIds, b.finishedIds) &&
    sameIds(a.workingIds, b.workingIds) &&
    sameIds(a.lingerIds, b.lingerIds) &&
    a.programs.length === b.programs.length &&
    a.programs.every(
      (p, i) => p.id === b.programs[i]?.id && p.state === b.programs[i]?.state,
    )
  );
}

/** Order-sensitive id-list equality — both attention lists carry ids in the
 *  map's insertion order, so a reorder is a real change worth publishing. */
function sameIds<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ── Program notifications (a program in a terminal asked for attention) ───

/** What a program asked for (`@kolu/terminal-protocol` programNotification):
 *  a bare bell, or a message whose title and optional body are the PROGRAM's
 *  words — already cleaned by kaval (no control or direction-flipping
 *  characters, cut short), and never kolu's. Written here, not derived from the
 *  protocol module, so a change there stops this contract compiling. */
export const ProgramNotificationSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("bell") }),
  Schema.Struct({
    type: Schema.Literal("message"),
    title: Schema.String,
    body: Schema.NullOr(Schema.String),
  }),
]);
export type ProgramNotification = typeof ProgramNotificationSchema.Type;

/** The latest program notification a terminal holds. `at` is padi's wall
 *  clock when it arrived, strictly increasing per terminal, so a reader that
 *  remembers the `at` it last saw knows a NEW one from the same one sent again
 *  (a reconnect replays the cell). Kept only for a terminal with no agent at
 *  the moment of arrival — an agent's own state already rings — and dropped
 *  when the terminal's PTY ends. */
export const PadiProgramNotificationSchema = Schema.Struct({
  id: TerminalIdSchema,
  at: Schema.Number,
  notification: ProgramNotificationSchema,
});
export type PadiProgramNotification = typeof PadiProgramNotificationSchema.Type;

/** Two lists are equal when they name the same terminals with the same `at`,
 *  in the same order — `at` moves with every new notification, so it stands
 *  for the notification. The `programNotifications` cell's one wire dedup
 *  point. */
export function programNotificationsEqual(
  a: readonly PadiProgramNotification[],
  b: readonly PadiProgramNotification[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.id !== b[i]?.id || a[i]?.at !== b[i]?.at) return false;
  }
  return true;
}

// ── Procedure I/O schemas (padiSurface's own — NOT the dying root ones) ────
//
// These are the NEW contract shapes lifecycle/chrome/screen/bytes/session
// migrate onto (the root `terminal.*` namespace dies across W1.R). They are
// intentionally distinct from `kolu-common/contract`'s raw-oRPC schemas — most
// notably `create` carries only the base chrome, never the three SERVER-DERIVED
// authored facts (`lastActivityAt`, `promptedAt`, `restoreTarget`) that padi
// earns from its own observation, so they are not duplicates to fold away.

/** Create input — the BASE `CreateTerminalInputSchema` (client chrome) plus the
 *  REQUIRED `placement` and an optional `cwd`. It derives from the base DIRECTLY
 *  rather than subtracting the three
 *  server-derived authored facts, so the exclusion is structural, not a maintained
 *  omit list: a future field added to `RestoreOnlyMetadataSchema` can never leak to
 *  the wire by someone forgetting to extend an omit. A fresh terminal has no truth
 *  about `lastActivityAt` / `promptedAt` / `restoreTarget` (the fold derives
 *  them from its own observation); `session.restore` threads them from the saved blob
 *  through `restoreSpawn`'s distinct `restoreOnly` arm, never this input.
 *
 *  `placement` is the one REQUIRED key, and the only one on this input that is not
 *  chrome: it says whether the new terminal is a tile of its own or a split inside
 *  another ({@link TerminalPlacementSchema}). `annotateKey` puts the SAME sentence on
 *  the absent-key issue that the sum itself carries for a malformed one, so the two
 *  ways of not naming a placement — omit the key, or name a third arm — both answer
 *  with the rule and both spellings rather than Effect's bare "Missing key".
 *
 *  A `child-of` with no `parentId` deliberately does NOT get that sentence: it fails
 *  as a missing key at `["placement"]["parentId"]`, and that is the more useful
 *  answer. That caller HAS chosen an arm and knows the vocabulary — re-reciting the
 *  whole rule at them would bury the one thing they need, which is that the parent id
 *  is the field that went astray. Pinned as such in `createPlacement.test.ts`.
 *
 *  The refusal is therefore the SCHEMA's, not a handler guard: a create with no
 *  placement never reaches padi's registry, and no TypeScript caller can compile
 *  one. */
export const PadiCreateInputSchema = Schema.Struct({
  placement: TerminalPlacementSchema.pipe(
    Schema.annotateKey({ messageMissingKey: PLACEMENT_REQUIRED }),
  ),
  cwd: Schema.optionalKey(Schema.String),
  ...CreateTerminalInputSchema.fields,
});

/** `lifecycle.restart`'s answer — what padi DID, read off its record after the
 *  respawn, so a caller reports what happened, not what it hoped: the restarted
 *  terminal, the agents its new PTY got (absent when none), and whether the
 *  live agent's conversation was resumed on them. */
export const PadiRestartOutputSchema = Schema.Struct({
  ...TerminalInfoSchema.fields,
  agents: Schema.optionalKey(TerminalAgentsSchema),
  resumed: Schema.Boolean,
});

/** A bare terminal-id input — kill/sleep/wake/discardSleeping/screen.state. */
export const PadiTerminalIdInputSchema = Schema.Struct({
  id: TerminalIdSchema,
});

/** A whole positive count — the `z.number().int().positive()` of this wire.
 *  Named once so every grid dimension and bound is the SAME check rather than
 *  a re-derivation per member that can drift. */
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

/** What a legal `screen.text` `tail` is — a whole count of lines, at least one.
 *  ONE spelling: the wire field below, the wait engine's guard (`./watch`) and
 *  the MCP faces that produce a tail all read it, so none can pass a tail padi
 *  refuses at the decode. */
export const ScreenTextTailSchema = PositiveInt;

/** A whole non-negative count/index — the `z.number().int().nonnegative()` of
 *  this wire (line cursors, scrollback extents).
 *
 *  Exported so a FACE can annotate it directly rather than re-spelling
 *  `integer ∧ ≥ 0` over the bound: since effect rc.111 a check's constraints
 *  and annotations compact onto the node they constrain, so
 *  `NonNegativeInt.annotate({description})` puts the blurb and the `minimum`
 *  on the property node an MCP host renders. */
export const NonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/** A terminal grid — cols AND rows, together or not at all. The ONE grid rule
 *  on this surface: every member carrying a grid reuses it, so tightening the
 *  rule is one edit instead of a re-derivation per member. */
export const EndpointGridSchema = Schema.Struct({
  cols: PositiveInt,
  rows: PositiveInt,
});

/** The whole vocabulary of an attach's `cause`, as a list so the one hop that
 *  reads it (kolu-server's attach telemetry) can walk the causes rather than
 *  test for one literal and silently fold every later addition into `attach`.
 *  The wire schema below is minted from it, so the two cannot drift. */
export const ATTACH_CAUSES = ["attach", "foreign"] as const;

/** Why an attach opened, as the client names it. */
export type AttachCause = (typeof ATTACH_CAUSES)[number];

/** Attach input: the terminal, plus — optionally — a grid to RESIZE it to
 *  first.
 *
 *  `resizeTo` is a command, not a description of the caller: the host runs its
 *  full resize before serializing (SIGWINCH to the child, a reflow of the
 *  shared mirror, and on a width change a reflow-epoch bump that stales every
 *  other attached client's backfill cursor). Attaching is a WRITE to shared
 *  state whenever it is present and differs from the terminal's current grid;
 *  the policy is last-attach-wins.
 *
 *  **The multi-client contract, stated (kolu#2101 G8e).** Last-attach-wins is
 *  the WHOLE policy — there is no follow-the-viewer, no smallest-wins, no
 *  ownership. Two viewers on one terminal therefore ping-pong its width, and a
 *  production recording shows exactly that: content re-wrapping 136 → ~65 → 136
 *  mid-session as a desktop and a resumed iOS tab alternately assert. The
 *  consequences each side sees, so nobody has to re-derive them:
 *    - The asserting client gets a snapshot serialized at ITS grid. Correct.
 *    - Every OTHER attached client is TOLD, on its own attach stream, that the
 *      pty is now N columns wide (the `resized` frame, 7.5), and follows — so
 *      it renders N columns of content inside its own 2N-column box, drawn at
 *      the size the bytes are actually laid out for, until it re-asserts.
 *    - A client that wants a different grid re-attaches at it (kolu's pane
 *      watches the record and waits out a settle first), so contention costs a
 *      repaint — never the attach loop, which is the property kolu#2101 G8
 *      restored and pins.
 *
 *  **Telling the viewer — three facts now, because they answer three
 *  questions.** A client used to know only its own grid and the grid it asked
 *  at, so a foreign resize was silent by construction. The tempting proxy — a
 *  `reflowEpoch` bump — was never one, because the epoch also bumps on a RIS
 *  re-anchor (`xterm-kit/src/mirrorAnchor.ts`), so an indicator driven by it
 *  lights on every `clear`. What the stream carries instead:
 *    - **the snapshot frame's `grid`** (REQUIRED at 7.5) — the cols×rows those
 *      BYTES are laid out at. The consumer sizes its terminal to it and then
 *      paints, so painting a screen at the wrong width is no longer a state it
 *      can reach.
 *    - **the `resized` frame** (7.5) — the pty's mirror changed size HERE,
 *      between these two bytes. This is the half nothing could express before:
 *      a foreign resize mid-stream produced no frame at all, so a client
 *      watching only frames painted reflowed bytes forever. It also carries the
 *      consumer's OWN resize back to it, which is what puts the two screens in
 *      step (the pty resizes a settle window after the box moved, not when).
 *    - **the terminal record's grid** (`TerminalSnapshot.grid`) — the grid the
 *      pty is at NOW, published by padi's own resize path. A standing fact
 *      rather than an event, so a client that was not attached at the time can
 *      still see that the terminal is not its size. kolu's pane re-asserts off
 *      this one.
 *  The ping-pong above is unchanged and remains the whole policy — what changed
 *  is that the losing side both SEES it lost and keeps a correct screen while it
 *  has lost, instead of painting bytes whose layout nothing ever told it about.
 *
 *  The fusion is the point. The snapshot is bytes laid out for a specific
 *  cols×rows — cursor moves and wraps only mean anything at the width they were
 *  serialized for. Carrying the grid on the attach REQUEST means the resize and
 *  the serialize are one act, so the bytes and the grid can never be two facts
 *  that raced. Without it the consumer had to publish its size through a
 *  SEPARATE `lifecycle.resize` and hope it landed first — and when it didn't,
 *  nothing repaired the screen, because a same-dimensions resize is (correctly)
 *  a no-op, so no SIGWINCH ever reached the process.
 *
 *  OPTIONAL, and deliberately un-versioned. Absence degrades to exactly the
 *  previous reading in BOTH skew directions — a newer client's grid is stripped
 *  by an older padi, a newer padi serves an older client at the PTY's current
 *  size — which is the `commandRooted`/`shellJoin` class this contract already
 *  carries without a bump, not the emitted-variant class that must recycle. A
 *  bump here would force-recycle a surviving daemon (killing live PTYs) to buy
 *  a graceful improvement. */
export const PadiTerminalAttachInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  // ONE optional composite, never two optional scalars: a grid is a cols AND a
  // rows, so `{ cols }` with no `rows` must not be a sendable request. Splitting
  // it would make half a grid representable on the wire and push the
  // both-or-neither rule out into hand-written guards at every reader — the very
  // class of "valid-looking value nobody can act on" this change exists to
  // remove. Optional as a UNIT is also what keeps the no-bump property: no schema
  // here is strict, so an older peer strips an unknown `resizeTo` exactly as it
  // would strip unknown `cols`/`rows`.
  //
  // `optionalKey`, never `optional` (PLAN #17): absent means ABSENT on this
  // wire — `Schema.optional` would round-trip an explicit `undefined` through
  // `null`, which is a value no peer ever sent.
  resizeTo: Schema.optionalKey(EndpointGridSchema),
  //
  // `cause` (additive · optional · UN-versioned) — WHY the attach was opened,
  // for the relaying server's telemetry and for nothing else. kolu-server
  // counts the PTY resizes a `resizeTo` actually performs (`server/src/padi/
  // attachTelemetry.ts`), and the one fact it cannot derive from the wire is
  // whether an open was a user looking at a terminal or the client's
  // foreign-grid watcher re-asserting a grid some other viewer moved: both are
  // an ordinary subscribe carrying a grid, byte for byte. Only the client knows
  // which it just did, so only the client can say.
  //
  // A DESCRIPTION, never a command: padi reads `id` and `resizeTo` and nothing
  // else, so a `cause` changes no behaviour on any hop. That is what makes the
  // strippable-optional argument airtight here — a peer that drops it (an older
  // padi decoding a newer client, a client too old to send it) degrades to an
  // attach whose cause is unknown, which is EXACTLY the reading every log had
  // before this key existed and the baseline the telemetry is written against.
  // The `resizeTo` class above, then — absence degrades to an observable
  // baseline — and not the `nagCount` class, whose absence would make the line
  // assert something untrue. So NO `PADI_SURFACE_VERSION` bump: the version
  // exists to drain daemons a consumer cannot be served by, and a bump bought
  // here would force-recycle a surviving daemon (killing live PTYs) to buy a
  // telemetry breakdown that degrades gracefully by construction.
  //
  // `optionalKey`, never `optional`, for the grid's own reason: an attach that
  // names no cause omits the key, and no peer ever sends an explicit
  // `undefined` here.
  cause: Schema.optionalKey(Schema.Literals(ATTACH_CAUSES)),
});

/** One frame of the per-subscriber terminal byte stream.
 *
 *  A discriminated union, not a bare string and not an optional field: a
 *  `delta` is bytes to write; a `snapshot` (the first frame of any fresh
 *  stream, and every overflow re-attach) is a serialized screen that also
 *  carries the absolute mirror-line `topLine` seed for a scrollback-backfill
 *  cursor and the grid its bytes are laid out at; a `resized` says the pty's
 *  mirror changed size at this exact point between two bytes. Mirrors kaval's
 *  own `TerminalDataMsg` one hop up.
 *
 *  NAMED and exported because a consumer has to be able to say this type to
 *  write a frame handler at all. See `./attach` for the rules that govern what
 *  a consumer must DO with each arm — in particular that a `snapshot` and a
 *  `resized` both SET the consumer's terminal size, and that a `resized` only
 *  means anything if it is applied in the order it arrived in.
 */
export const PadiTerminalAttachFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("delta"),
    data: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    data: Schema.String,
    topLine: NonNegativeInt,
    // `reflowEpoch` (3.1 · additive · optional) — the mirror's reflow
    // generation this snapshot was serialized under; the client re-seeds
    // its backfill epoch from it so a foreign-resize reflow halts backfill
    // rather than corrupts it (F3). Absent from a kaval predating 5.2.
    //
    // `Schema.optional`, NOT `optionalKey` — the one place on this wire
    // that reads the way zod's `.optional()` did, and deliberately. This
    // value is FORWARDED VERBATIM across five hops of optional-typed
    // records before it is encoded: kaval's decoded attach frame →
    // `OpenedAttach.reflowEpoch?` → `TerminalAttachment.reflowEpoch?` →
    // `reattachingDeltas`' re-attach frame → this frame. Reading an absent
    // optional key yields `undefined`, so EVERY hop re-creates the key
    // present-with-`undefined`, and no amount of conditional-spread
    // discipline at one hop survives the next (`exactOptionalPropertyTypes`
    // is not set, so the compiler never objects). `optional` is
    // `optionalKey` + `UndefinedOr`, so the emitted BYTES are unchanged —
    // the key is omitted, never nulled — and a non-integer is still
    // rejected. Pinned by a byte fixture in `surface.test.ts`.
    reflowEpoch: Schema.optional(NonNegativeInt),
    /** `grid` (5.5 · additive · optional; REQUIRED at 7.5) — the cols×rows this
     *  snapshot was SERIALIZED at, read inside the same synchronous act as the
     *  bytes and the epoch so it cannot describe a reflow they never saw.
     *
     *  REQUIRED, because a consumer now SIZES ITSELF TO IT rather than merely
     *  comparing against it. A snapshot is bytes already laid out for one
     *  cols×rows; the consumer sets its terminal to this grid and then paints,
     *  so "do these bytes fit my screen" stops being a question anything can
     *  get wrong. An OPTIONAL grid could not carry that rule — absence would
     *  mean "size however you like", which is the defect itself — and the two
     *  readings it used to serve are both subsumed:
     *
     *    · the OBSERVE-ONLY attach — one that passes no `resizeTo` because it
     *      has no size to assert (a monitor, a read-only pane, a CLI dumping the
     *      screen). It sizes to the frame, which is now always there.
     *    · the FOREIGN-RESIZE reading. A foreign resize now arrives as its own
     *      `resized` frame on this stream, so a consumer no longer has to infer
     *      one by comparing a snapshot's grid against its own box.
     *
     *  The three producers that could omit it are gone with kaval's 9.0 major:
     *  an older kaval is refused at the handshake rather than adopted, and
     *  `local.ts`'s abort-before-snapshot return now says `grid: null`, which
     *  `servePadi` answers by emitting NO snapshot frame — the honest encoding
     *  of "this attachment describes no screen". */
    grid: EndpointGridSchema,
  }),
  /** The pty's mirror CHANGED SIZE at this point in the stream (kaval contract
   *  9.0, padi 7.5 — see {@link PADI_SURFACE_VERSION} for why it exists, and
   *  the multi-client note on the attach INPUT for what it makes observable).
   *
   *  A control frame carrying one fact and no bytes, and its POSITION is the
   *  fact: every byte before it was laid out for the old grid, every byte after
   *  it for the new one. A consumer applies it exactly there and nowhere else;
   *  `./attach` rule 2 is what a consumer that BUFFERS bytes owes it. */
  Schema.Struct({
    kind: Schema.Literal("resized"),
    grid: EndpointGridSchema,
  }),
]);
export type TerminalAttachFrame = typeof PadiTerminalAttachFrameSchema.Type;

/** The grid an attach asks for, and the unit a snapshot is laid out at. */
export type EndpointGrid = typeof EndpointGridSchema.Type;

// The SAME grid rule the attach carries. `resize` and `attach` describe one
// value with one meaning, reaching the same mutator, so they must not derive it
// twice — a bare `z.number()` here accepted a float or a negative that kaval
// rejected one hop later, leaving the boundary that KNOWS what a grid is as the
// one that didn't enforce it. Tightening rejects only values kaval already
// refused, so no working call changes behaviour; the loud failure just moves to
// the boundary that owns the concept.
export const PadiResizeInputSchema = Schema.Struct({
  ...EndpointGridSchema.fields,
  id: TerminalIdSchema,
});

export const PadiSendInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  data: Schema.String,
});

// ── Standing settle-event subscriptions (`watch.*`) ───────────────────────
//
// A supervisor that is itself a kolu terminal needs none of this: padi delivers
// into its mailbox along the `parentId` edge. These verbs are for a supervisor
// that has NO terminal — a coding agent holding only an MCP connection — which
// the edge therefore cannot reach.
//
// The shape is padi's existing PULSE-THEN-REQUERY idiom (`subscribeRepoChange`):
// instant request/response verbs carry the data, and a stream carries only a
// doorbell. It is deliberately not a blocking `next` procedure — the buffer is
// authoritative and server-side, so a MISSED pulse costs a wait, never an event.

/** A settle edge on the wire — "this terminal just started needing someone".
 *
 *  THE one declaration of the shape: padi's own server-internal source aliases
 *  `PadiSettleEvent` rather than re-spelling the fields (`attention/settleEvents.ts`),
 *  so a reader tracing one event from emission to the MCP reply never changes
 *  vocabulary halfway through and the two halves cannot drift in a direction that
 *  still type-checks.
 *
 *  Thin on purpose: the recipient reads the terminal's screen itself, so it acts
 *  on CURRENT output rather than a copy that aged in the queue, and one delivery
 *  can't flood a supervisor's context with another agent's transcript. */
export const PadiSettleEventSchema = Schema.Struct({
  /** Monotonic per-daemon sequence — the cursor a standing subscription drains
   *  against, so "what have I not seen" is a number comparison and never a
   *  guess. */
  seq: PositiveInt,
  id: TerminalIdSchema,
  /** `asking` — the agent is blocked on a person (`awaiting_user`), reported
   *  immediately and UNGATED by the quiet window, because an agent that says it
   *  is blocked is definitionally not mid-output. `finished` — its turn ended AND
   *  its output then went quiet for padi's effective-finish window; that
   *  conjunction is what keeps a background sub-agent's churn from reading as
   *  "done". `gone` — the terminal left (it exited, was killed, or its id was
   *  retired by a kaval recycle). It rides this SAME channel deliberately: a
   *  supervisor waiting on a worker that no longer exists must be TOLD, not left
   *  waiting for a settle that can never come — otherwise a scoped subscription
   *  simply goes quiet after a recycle, and silence reads exactly like a calm
   *  workspace. */
  kind: Schema.Literals(["asking", "finished", "gone"]),
  /** ms epoch, stamped once per observed FRAME (not per event), so every edge one
   *  fold produced describes the same instant. */
  at: PositiveInt,
  /** Who spawned this terminal — lane attribution for the subscriber. Absent for a
   *  root terminal (nobody spawned it). For a DEPARTURE it is the edge REMEMBERED
   *  from the last frame that still had one, because by then there is no record to
   *  read. */
  parentId: Schema.optionalKey(TerminalIdSchema),
  /** The terminal's freeform intent annotation, when set — the one piece of "what
   *  was this lane doing" a recipient can't cheaply re-derive. */
  intent: Schema.optionalKey(Schema.String),
});
export type PadiSettleEvent = typeof PadiSettleEventSchema.Type;

// ── The agent-STATE watch (`states` · `heldForMs` · `nagMs` · `nagCount`) ────
//
// The second event source behind the same standing subscriptions, and the whole
// of `kolu watch`'s supervision face. A settle event is an edge the DAEMON
// decides for you — "this terminal just started needing someone", with EF2's
// byte-quiet conjunct baked in. A state event answers the question the
// SUBSCRIBER asked instead: which agent buckets do I care about, how long must
// one HOLD before I hear about it, and how often should I be told AGAIN while it
// keeps holding.
//
// It reads the ADAPTER, never the bytes. `agentBucket` folds the state the
// agent's own adapter published; a quiet screen is not an idle agent — a grok
// sitting at an empty prompt repaints about once a second, which starved a
// byte-quiet gate forever (#2177). So `heldForMs` debounces the STATE, and no
// part of this feed consults output.
//
// The knobs are ONE implementation (`attention/stateWatch.ts`) served to both
// faces: `kolu watch --states/--held-for/--nag 30m/3` subscribes the
// {@link padiSurface} `watchStates` stream, an MCP orchestrator passes the same
// knobs as `watch.open` params. Neither face filters anything client-side.

/** The agent buckets a state watch may target — padi's own {@link WAIT_STATES}
 *  (the `agentBucket` fold's vocabulary minus `other`, which no real agent
 *  reaches), so this wire and `kolu wait --until` speak one word list rather
 *  than two that agree by luck. */
const WatchStateSchema = Schema.Literals(WAIT_STATES);

/** What a subscription that names NO states means — re-exported from the
 *  vocabulary leaf, where it sits beside the buckets it is drawn from and where
 *  a face's `--help` can read it without importing the wire. */
export { WATCH_DEFAULT_STATES };

/** The `nagMs` NUMERIC rule — the interval spelled as bare milliseconds,
 *  exported beside the fields table that spreads it, so the MCP face's
 *  `Number|String` union binds the same numeric arm rather than restating its
 *  three checks (a bound change then edits ONE schema, not two).
 *
 *  Zero is NOT a legal interval — a nag every 0 ms is a spin, so the schema
 *  refuses it rather than a guard downstream. */
export const PadiWatchNagMsSchema = Schema.Number.annotate({
  description:
    "RE-report a terminal every this many milliseconds for as long as it keeps holding a matching state (milliseconds). Omit to be told once. This is what makes an ignored terminal come back instead of vanishing after one line.",
}).check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(MAX_TIMER_MS),
);

/** The supervision knobs, declared ONCE and spread into both faces' inputs, so
 *  a CLI flag and an MCP param cannot mean different things.
 *
 *  Every field carries a blurb because these fields reach MCP verbatim:
 *  `kolu-mcp`'s bespoke `watch_open` tool SPREADS them rather than re-declaring
 *  them, so these annotations are the only description an agent ever sees. */
export const PadiWatchFilterFields = {
  states: Schema.optionalKey(
    Schema.Array(WatchStateSchema)
      .annotate({
        description: `Agent states to report, any-of: ${WAIT_STATES.join(", ")}. Omit for the default ${WATCH_DEFAULT_STATES.join(",")} — the two that need a person. These are the agent's OWN reported state, not a guess from its output.`,
      })
      .check(Schema.isNonEmpty()),
  ),
  heldForMs: Schema.optionalKey(
    Schema.Number.annotate({
      description:
        "Report a terminal only once it has HELD that state this long (milliseconds). Omit (or 0) to report the instant it enters. This is the debounce: an agent that ends its turn and is handed more work inside the window is never reported at all.",
      // Bounded by the shared `setTimeout` ceiling: these arm real timers in the
      // daemon, and a value past it overflows to "fire immediately, forever".
      // Zero is a legal HOLD — report the transition the instant it happens.
    }).check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(MAX_TIMER_MS),
    ),
  ),
  nagMs: Schema.optionalKey(PadiWatchNagMsSchema),
  nagCount: Schema.optionalKey(
    Schema.Number.annotate({
      description:
        "CAP the nagging: after the first report of a held state, re-report at most this many more times at the nagMs interval, then go quiet about that terminal. A state change re-arms it — a terminal that resumes and stops again is a new event with its own first report and its own count. Omit to nag forever. Never spelled alone: the faces carry it INSIDE the interval (`--nag 30m/3`), and the wire decode refuses it without nagMs — a cap on a repetition that never starts is nothing.",
    }).check(Schema.isInt(), Schema.isGreaterThan(0)),
  ),
} as const;

/** Terminals to MUTE — the fail-open complement of `ids`. Declared ONCE and
 *  spread into both faces, so a CLI `--ignore` and an MCP `ignoreIds` cannot
 *  mean different things. Not a supervision knob: naming only this does not
 *  switch the feed. An empty list is the identity (mute nobody), so unlike
 *  `ids` it is not refused when empty. */
export const PadiWatchIgnoreFields = {
  ignoreIds: Schema.optionalKey(
    Schema.Array(TerminalIdSchema).annotate({
      description:
        "Terminals to mute. Fail-open: a stale or unknown id costs nothing, and every NEW terminal is still watched. Contrast `ids`, which fails closed — a list you forget to update goes blind to a lane nobody added.",
    }),
  ),
} as const;

/** Why a subscriber is being told about a terminal — the three kinds, as an
 *  ARRAY beside the schema that spells them.
 *
 *  A literal union is unenumerable at runtime, so a face that lays the feed out
 *  in columns had to measure a hand-picked exemplar string and hope it stayed
 *  the longest. Enumerated here, the widest kind is derived, and a fourth kind
 *  added to this line reaches every reader that asks. */
export const WATCH_STATE_EVENT_KINDS = [
  "snapshot",
  "transition",
  "nag",
] as const;

/** One agent-state event on the wire.
 *
 *  Thin for the same reason {@link PadiSettleEventSchema} is: the recipient reads
 *  the terminal's screen itself, so it acts on CURRENT output rather than a copy
 *  that aged in a queue. What it adds over a settle event is the LEVEL it is
 *  reporting — which state, and since when — because "waiting for 40 minutes"
 *  and "waiting for 3 seconds" are different facts and a consumer must not have
 *  to subtract two events to tell them apart. */
export const PadiStateEventSchema = Schema.Struct({
  /** Monotonic per-daemon sequence, shared with {@link PadiSettleEventSchema} —
   *  one counter behind one queue, so a subscription's acknowledgement means the
   *  same thing whichever source filled it. */
  seq: PositiveInt,
  id: TerminalIdSchema,
  /** `snapshot` — this terminal was ALREADY matching when you (re)opened, and
   *  is reported first so a late joiner sees standing neglect instead of only
   *  future changes. `transition` — it entered a matching state and has now held
   *  it for `heldForMs`. `nag` — it is STILL holding, `nagMs` after the last
   *  time you were told. A consumer that treats all three alike is correct; the
   *  discriminator is there so one that wants to ring a bell only on `transition`
   *  can. */
  kind: Schema.Literals(WATCH_STATE_EVENT_KINDS),
  /** The bucket it is holding. */
  state: WatchStateSchema,
  /** ms epoch — when THIS daemon first observed it enter `state`. Subtract from
   *  `at` for how long it has held. It is a daemon-lifetime observation, so a
   *  padi restart re-dates every terminal's hold; the first snapshot after a
   *  restart is therefore the honest one to reconcile against. */
  since: PositiveInt,
  /** ms epoch, stamped once per emitted BATCH so every event in one frame
   *  describes the same instant. */
  at: PositiveInt,
  /** The reminder accounting — present on `kind: "nag"` events ONLY: which
   *  reminder this is, and how many follow when the subscription caps the nag.
   *  `left: 0` is the last one. On an UNCAPPED subscription `left` is absent —
   *  the sequence has no end to name. A consumer can tell the final reminder
   *  from the others without knowing the subscription's flags. */
  nag: Schema.optionalKey(
    Schema.Struct({
      /** Which reminder this is — 1 is the first re-report after the first
       *  report. */
      index: PositiveInt,
      /** How many reminders follow this one — 0 on the last. Absent when the
       *  subscription caps nothing (a bare `nagMs` repeats forever). */
      left: Schema.optionalKey(NonNegativeInt),
    }),
  ),
  /** Who spawned this terminal — lane attribution. Absent for a root terminal. */
  parentId: Schema.optionalKey(TerminalIdSchema),
  /** The terminal's freeform intent annotation, when set. */
  intent: Schema.optionalKey(Schema.String),
});
export type PadiStateEvent = typeof PadiStateEventSchema.Type;

/** Everything a standing subscription can hand over. ONE queue, discriminated by
 *  `kind`: a subscription is fed by exactly one source (the settle detector, or
 *  the state watch when it named any of the knobs), and the six `kind`
 *  literals are disjoint, so a consumer branches on that one field and never has
 *  to ask which source it opened. */
export const PadiWatchEventSchema = Schema.Union([
  PadiSettleEventSchema,
  PadiStateEventSchema,
]);
export type PadiWatchEvent = typeof PadiWatchEventSchema.Type;

/** The cap on a subscription name. */
export const WATCH_NAME_MAX_LENGTH = 128;

/** A subscription NAME — caller-chosen and stable across restarts, which is the
 *  point: re-opening the same name after the agent, the MCP process, or kaval
 *  restarted reattaches to the same queue instead of minting an empty one.
 *
 *  Exported as the CHECKED SCHEMA, which is what a face should reuse. It used
 *  to be private, with only {@link WATCH_NAME_MAX_LENGTH} exported, because an
 *  MCP arg schema had to annotate before it checked — up to effect rc.110 an
 *  annotation on a checked schema landed inside an `allOf` branch no host
 *  reads. rc.111 compacts a check onto the node it constrains, so
 *  `WatchNameSchema.annotate({description})` now emits the blurb, the
 *  `minLength` and the `maxLength` together on the property node. Reusing this
 *  object is the spelling; re-deriving `string ∧ ≥1 ∧ ≤MAX` per face is how
 *  one decision became several. */
export const WatchNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(WATCH_NAME_MAX_LENGTH),
);

/** The knob set itself, as data — DERIVED from the one declaration above so a
 *  knob is spelled once. Every "did the caller name a knob" question in the
 *  daemon and at both faces is asked of this (`namesWatchKnobs`), rather than
 *  by re-listing the fields at each site and hoping every site is found
 *  again. */
export const WATCH_FILTER_KEYS = Object.keys(
  PadiWatchFilterFields,
) as readonly (keyof typeof PadiWatchFilterFields)[];

export const PadiWatchOpenInputSchema = Schema.Struct({
  // These fields reach MCP verbatim: `kolu-mcp`'s bespoke `watch_open` tool
  // SPREADS this struct's fields rather than re-declaring them, so this
  // annotation is the only thing that tells an agent the name is ITS choice and
  // that reusing it is the point. It had no blurb at all until effect rc.111:
  // `WatchNameSchema` is already checked, and rc.110 buried an annotation on a
  // checked schema in an `allOf` branch, so the sentence would have been
  // written and never rendered.
  name: WatchNameSchema.annotate({
    description:
      "A name YOU choose for this subscription. Reuse the SAME name across restarts — re-opening an existing name reattaches to its queue with your place kept, instead of minting an empty one.",
  }),
  /** Terminals to watch. OMIT to watch every terminal on the host — the
   *  restart-proof choice, since it names no id that a respawn could invalidate.
   *  An empty array is REFUSED at the SCHEMA rather than treated as "all": a
   *  subscription that can never match would look identical to a quiet workspace,
   *  so the wire makes it unspellable instead of leaving it to a runtime guard. */
  ids: Schema.optionalKey(
    Schema.Array(TerminalIdSchema)
      .annotate({
        description:
          "Terminals to watch. OMIT to watch the WHOLE fleet — the restart-proof choice, and the one that cannot go blind to a lane nobody remembered to add.",
      })
      .check(Schema.isNonEmpty()),
  ),
  // Naming ANY of these turns this subscription into an agent-STATE watch:
  // it is fed by `stateWatch` (snapshot · transition · nag) instead of the settle
  // detector (asking · finished · gone). Naming NONE leaves it exactly as it was.
  // One decision, made by the presence of a knob, so there is no mode flag to
  // contradict the knobs.
  ...PadiWatchFilterFields,
  ...PadiWatchIgnoreFields,
});
export type PadiWatchOpenInput = typeof PadiWatchOpenInputSchema.Type;

export const PadiWatchOpenOutputSchema = Schema.Struct({
  name: Schema.String,
  /** The highest `seq` this subscription has already ACKNOWLEDGED — the daemon's
   *  current sequence for a fresh one (so it reports what happens NEXT rather
   *  than replaying history the supervisor already acted on), and the PRESERVED
   *  watermark for a re-attach (so a supervisor can see that its place really was
   *  kept). Informational: the value you echo back as a drain's `after` is the
   *  DRAIN's `ackAfter`, never this one. */
  acknowledged: NonNegativeInt,
  /** True when this name already existed and its buffer was preserved. */
  reattached: Schema.Boolean,
});

export const PadiWatchNameInputSchema = Schema.Struct({
  name: WatchNameSchema,
});

/** `watch.drain` input — the name plus the ACKNOWLEDGEMENT. */
export const PadiWatchDrainInputSchema = Schema.Struct({
  name: WatchNameSchema,
  /** The highest `seq` you have actually PROCESSED. Everything at or below it is
   *  forgotten; everything above stays queued and is handed over again. Omit on
   *  a first call. This is what makes a drain safe to lose: a reply that never
   *  reached you was never acknowledged, so the next call still carries it. */
  after: Schema.optionalKey(NonNegativeInt),
});

export const PadiWatchDrainOutputSchema = Schema.Struct({
  events: Schema.Array(PadiWatchEventSchema),
  /** Events lost to buffer overflow before this drain. NONZERO means the delta is
   *  incomplete and the caller should reconcile against the `terminals`
   *  collection — reported rather than silently truncated, because a silent
   *  truncation reads exactly like a quiet workspace. */
  dropped: NonNegativeInt,
  /** Send this back VERBATIM as the next drain's `after` — the name says where
   *  it goes, so no doc has to teach the mapping. It is the high-water mark of
   *  this batch, or the standing watermark when the batch is empty (echoing that
   *  back is then a no-op). Until you do, these events stay queued — so a reply
   *  lost in flight costs a repeat rather than an event. */
  ackAfter: NonNegativeInt,
});

/** `watchStates` — the LIVE agent-state feed, for a face that holds a socket
 *  open rather than a buffered queue (`kolu watch`).
 *
 *  The same knobs as a standing subscription, plus the CLI's one optional
 *  id. Deliberately `id` and not `ids`: supervision must never be scoped by
 *  enumeration — a watcher narrowed to two repos went blind to a third — so the
 *  fleet is the default and the single id is a debugging tail, never a list to
 *  keep in sync. (A buffered orchestrator that genuinely holds a roster still has
 *  `watch.open`'s `ids`.) */
export const PadiWatchStatesInputSchema = Schema.Struct({
  ...PadiWatchFilterFields,
  ...PadiWatchIgnoreFields,
  id: Schema.optionalKey(TerminalIdSchema),
});
export type PadiWatchStatesInput = typeof PadiWatchStatesInputSchema.Type;

/** The doorbell frame — no event data, just a distinguisher, exactly like
 *  `subscribeRepoChange`. The caller requeries with `watch.drain`. */
export const PadiWatchPulseSchema = Schema.Struct({
  seq: NonNegativeInt,
});

export const PadiSetThemeInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  themeName: Schema.String.check(Schema.isMinLength(1)),
});

export const PadiSetIntentInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  /** Empty string clears the intent; any non-empty string sets it. */
  intent: Schema.String,
});

export const PadiSetParentInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  parentId: Schema.NullOr(TerminalIdSchema),
});

export const PadiSetActiveInputSchema = Schema.Struct({
  id: Schema.NullOr(TerminalIdSchema),
});

export const PadiSetCanvasLayoutInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  layout: CanvasLayoutSchema,
});

export const PadiSetSubPanelInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  collapsed: Schema.Boolean,
  panelSize: Schema.Number,
});

export const PadiSetRightPanelInputSchema = Schema.Struct({
  ...RightPanelPerTerminalStateSchema.fields,
  id: TerminalIdSchema,
});

/** `screen.text` — the terminal's rendered buffer as plain text.
 *
 *  Two ways to bound it, and never both: an absolute `startLine`/`endLine`
 *  window, or `tail` — the last N lines, with the blank viewport below the
 *  cursor dropped first (`tailLines`, `./screenTail`, is the definition, and
 *  padi applies it before replying, so only the tail crosses the wire). A
 *  `tail` beside either line bound is REFUSED at the decode rather than
 *  resolved by a precedence: a caller that named both asked two questions,
 *  and answering one of them silently is answering the wrong one. Omit all
 *  three for the whole scrollback. */
export const PadiScreenTextInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  /** First line to capture (0-based, inclusive). Defaults to start of scrollback. */
  startLine: Schema.optionalKey(NonNegativeInt),
  /** Last line to capture (exclusive). Defaults to buffer length. */
  endLine: Schema.optionalKey(NonNegativeInt),
  /** The last N rendered lines, trailing blank rows dropped first. */
  tail: Schema.optionalKey(ScreenTextTailSchema),
}).check(
  Schema.makeFilter((input) =>
    input.tail !== undefined &&
    (input.startLine !== undefined || input.endLine !== undefined)
      ? "screen.text: `tail` cannot be combined with `startLine`/`endLine` — ask for one bound"
      : undefined,
  ),
);

/** The most rows one `screen.image` will ever render.
 *
 *  A hard ceiling, not a default: the render cost and the pixel height both
 *  grow linearly with rows, and kolu retains 50,000 lines of scrollback, so an
 *  unbounded request is a way to ask the daemon for a 900,000-pixel-tall PNG.
 *
 *  The two ways to exceed it are answered DIFFERENTLY, because the questions
 *  differ. An explicit `lines` above the cap is REJECTED at the wire rather
 *  than truncated — a caller that asked for 5,000 rows and silently got 200
 *  would be shown a picture that is not the answer to its question. A
 *  `viewport` capture of a terminal taller than the cap (a very tall window)
 *  is TRIMMED to the last `SCREEN_IMAGE_MAX_ROWS` rows, because "show me the
 *  screen" is still answerable and its bottom is the part that matters — and
 *  the reply's own `rows` says how much was captured, so the trim is stated
 *  rather than hidden.
 *
 *  ROWS ONLY, on purpose. The other axis is not a caller's to name — there is
 *  no `cols` in this input, and a terminal's width is whatever its owner
 *  resized it to — so the width of a capture is bounded where the cells are
 *  READ, by kaval's area cap (`SCREEN_CELLS_MAX_CELLS`, `rows * cols`): a
 *  terminal both very tall and very wide comes back at fewer columns, leftmost
 *  kept. The reply's `cols` states that the same way `rows` states this trim.
 *  There is nothing to refuse on that axis and so nothing to check here.
 *
 *  This is kaval's `SCREEN_CELLS_MAX_ROWS` spelled a second time, and the
 *  duplication is deliberate — the same call `vocab.ts` makes for
 *  `PtyHostIdentitySchema` and `DaemonLifetimeInfoSchema`. This module is
 *  BROWSER-SAFE and the client value-imports it (`LOCAL_LOCATION`), while
 *  kaval's only entry is a barrel that re-exports `createPtyHost` — a
 *  `node-pty` child. Importing the constant from there to save a literal
 *  would put the PTY daemon in the browser's module graph, resting on a
 *  bundler's tree-shaking to take it back out again.
 *
 *  Two spellings CAN drift, and the drift is real: it would let a padi-legal
 *  `lines` die as a kaval decode error, collapsing the refuse-vs-trim split
 *  that is deliberate above. So the equality is PINNED by a test on the node
 *  side of the seal (`screenImage.test.ts`), where importing kaval costs
 *  nothing. A pinned duplicate beats an import that crosses a layer. */
export const SCREEN_IMAGE_MAX_ROWS = 200;

/** What a legal `lines` is: a whole count of rows, at least one, at most
 *  {@link SCREEN_IMAGE_MAX_ROWS}.
 *
 *  ONE spelling, reused by every face. This was a bare CHECK ARRAY plus a
 *  module-private schema built from it, because an MCP face had to spread the
 *  checks onto its own annotated base — up to effect rc.110 an annotation on
 *  an already-checked schema landed in an `allOf` branch no host reads. rc.111
 *  compacts a check onto the node it constrains, so
 *  `ScreenImageLinesSchema.annotate({description})` emits the blurb,
 *  `exclusiveMinimum` and `maximum` together on the property node, and the
 *  array-plus-schema pair collapses back to the schema. */
export const ScreenImageLinesSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(SCREEN_IMAGE_MAX_ROWS),
);

/** The same rule for a face that parses FLAGS rather than schemas — the CLI's
 *  `Flag.filter` cannot speak Effect Schema, and must not therefore hold a
 *  second opinion about what a legal row count is. */
export const isScreenImageLines = (n: number): boolean =>
  Number.isInteger(n) && n > 0 && n <= SCREEN_IMAGE_MAX_ROWS;

/** `screen.image` — the terminal as a picture.
 *
 *  `lines` bounds the capture to the last N rendered rows; OMIT it for the
 *  viewport (the live grid's own height — what the terminal is showing right
 *  now, and the read a driving agent almost always wants). There is
 *  deliberately no whole-scrollback arm: see {@link SCREEN_IMAGE_MAX_ROWS}. */
export const PadiScreenImageInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  lines: Schema.optionalKey(ScreenImageLinesSchema),
});

/** What `screen.image` returns: the PNG as base64, with the grid it was
 *  rendered from.
 *
 *  `mimeType` is spelled rather than assumed because this value is handed
 *  straight to an MCP host as image content, which requires one — and a
 *  hardcoded string at the far end would be a second place for the format to
 *  be declared. `cols`/`rows` ride along so a caller can report what it
 *  captured without decoding the image to find out. */
export const PadiScreenImageOutputSchema = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  /** Base64-encoded PNG bytes. */
  data: Schema.String,
  cols: NonNegativeInt,
  rows: NonNegativeInt,
});

/** The decoded reply, derived from the schema rather than re-declared beside
 *  it — the convention this surface follows everywhere else. Both readers (the
 *  renderer that produces it and the MCP face that renders it) name THIS, so a
 *  field renamed in the schema is a type error rather than a runtime hole. */
export type PadiScreenImageOutput = typeof PadiScreenImageOutputSchema.Type;

/** `screen.history` — the client's scrollback-backfill read. `before` is the
 *  caller's absolute mirror-line cursor (the attach snapshot's `topLine`, then
 *  each reply's `topLine`); the host serves up to `max` older rows above it. */
export const PadiScreenHistoryInputSchema = Schema.Struct({
  id: TerminalIdSchema,
  before: Schema.optionalKey(NonNegativeInt),
  max: PositiveInt,
  // `epoch` (3.1 · additive · optional) — the reflow generation the caller's
  // `before` cursor was seeded under (the attach snapshot's `reflowEpoch`). The
  // host returns an empty `stale` reply when a width reflow has since renumbered
  // absolute rows, so a client whose shared mirror a foreign resize reflowed
  // HALTS backfill rather than splices a duplicated/skipped band (F3). Omitted
  // by an older client — fail-open.
  epoch: Schema.optionalKey(NonNegativeInt),
  // `hyperlinks` (optional · deliberately un-versioned, the `resizeTo` class) —
  // the reader asks for the chunk's hyperlinks (OSC 8), forwarded untouched to
  // kaval's `getHistory`. A reader that moves the chunk's parsed rows into
  // another terminal (the browser's backfill) must translate their link
  // numbers; a reader of the bytes (a pager, an MCP caller on either face) may
  // ask as it is. Absent, the chunk has no links. Absence is exactly the previous
  // reading in both skew directions — an older padi strips the key and serves
  // a chunk with no links, a newer padi serves an older client none — so no
  // bump, which would drain padi for a graceful improvement. "No" has one
  // spelling: absence.
  hyperlinks: Schema.optionalKey(Schema.Literal(true)),
});

/** What `screen.history` returns — mirrors kaval's `getHistory` output as a
 *  `chunk | stale` DISCRIMINATED UNION (invalid-states-unrepresentable; like this
 *  surface's own attach `snapshot|delta` frame). The `chunk` arm is VT bytes
 *  replayed at the live width with the next `topLine` cursor and an `exhausted`
 *  flag; the `stale` arm (reachable only when the caller sent `epoch`) says the
 *  mirror reflowed and the caller must HALT until re-seed (F3). */
export const PadiScreenHistoryOutputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chunk"),
    chunk: Schema.String,
    topLine: NonNegativeInt,
    exhausted: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("stale") }),
]);

/** `scratch.write` — write base64 bytes into a terminal's on-disk scratch dir
 *  (the write half the paste/upload procedures build on). Returns the on-disk
 *  path so the caller can bracketed-paste it into the PTY.
 *
 *  CHUNKED. A whole file used to ride one call, which made the request frame
 *  scale with the dropped file: a 26 MB drop became a ~35 MB frame, and the
 *  ndjson decoder answers an oversized frame by CLOSING THE SOCKET (1009),
 *  taking every other subscription on that tab's multiplexed wire with it. So
 *  the file arrives as a sequence of `FRAME_CHUNK_BYTES`-bounded calls: the
 *  first omits `appendTo` and creates the file, each subsequent one passes back
 *  the path it was given and appends. No single frame scales with user data. */
export const PadiScratchWriteInputSchema = Schema.Struct({
  terminalId: TerminalIdSchema,
  /** Filename as dropped; sanitized to its safe basename before writing. */
  name: Schema.String.check(Schema.isMinLength(1)),
  /** Base64-encoded file bytes — ONE CHUNK, not necessarily the whole file.
   *  Chunk boundaries are 4-character-aligned so each chunk decodes on its own
   *  (see `chunkBase64`). */
  data: Schema.String,
  /** Absent on the FIRST chunk: create a fresh (collision-suffixed) file.
   *  Present on every subsequent chunk: the path the first call returned,
   *  appended to. The server re-derives the terminal's scratch dir and REFUSES
   *  a path outside it, so this carries no authority the caller did not already
   *  have — it is a continuation token that happens to be readable. */
  appendTo: Schema.optionalKey(Schema.String),
});
export const PadiScratchWriteOutputSchema = Schema.Struct({
  /** The on-disk path the bytes landed at, inside the terminal's scratch dir. */
  path: Schema.String,
});

/** `preview.read` — SERVE-DIR-SHAPED byte read for the iframe binary preview,
 *  RANGE-CAPABLE from 1.0. A whole-file-blob-only shape (`{contentBase64}`)
 *  would bake a large-file regression into the contract: no `<video>` seek, and
 *  a multi-GB file forced whole through the heap. So the shape mirrors
 *  `@kolu/serve-dir`'s `ServeResult` — `{status, headers}` verbatim, the
 *  streamed body base64-encoded (`bodyBase64`) so it rides the procedure wire —
 *  with the raw HTTP `range` header moved onto the input. The client
 *  reconstitutes a `Response(atob(bodyBase64), {status, headers})`, so a 206
 *  slice / 416 unsatisfiable / 200 full read behave exactly as the retired raw
 *  `@kolu/serve-dir` HTTP bypass did. The `..`/`%2f`/symlink 403 guards are
 *  re-enforced at the backing (W1.R). */
export const PadiPreviewReadInputSchema = Schema.Struct({
  repoPath: Schema.String,
  filePath: Schema.String,
  /** Raw HTTP `Range` header value (e.g. `"bytes=0-1023"`); omitted = whole
   *  file. Parsed exactly as `@kolu/serve-dir`'s `parseByteRange`, so a
   *  satisfiable single range answers 206, an unsatisfiable one 416, and a
   *  multi-range / malformed header collapses to a full 200. */
  range: Schema.optionalKey(Schema.String),
});
/** `preview.repoRootForTerminal` — resolve a TERMINAL's git repo root from padi's
 *  OWN in-process registry (`snapshotFor(id)?.git?.repoRoot`), the single source of
 *  truth for that mapping. The re-serving binder (kolu-server's iframe preview
 *  route) calls this to turn the URL's terminal id into a repo path, then reads the
 *  bytes by binding: a LOCAL bind streams the file off THIS disk via the shared
 *  `previewFile` (bounded heap for large videos); a REMOTE bind (`KOLU_PADI_HOST`)
 *  dials `preview.read` in bounded chunks and reassembles them — either way never
 *  forced whole through a base64 procedure. So the mapping stays in padi while the
 *  byte read stays a bounded stream. Null when the terminal is unknown or has no
 *  git repo. */
export const PadiRepoRootForTerminalInputSchema = Schema.Struct({
  terminalId: TerminalIdSchema,
});
export const PadiRepoRootForTerminalOutputSchema = Schema.Struct({
  /** The terminal's git repo root, or `null` when it has none / is unknown. */
  repoRoot: Schema.NullOr(Schema.String),
});

/** `git.worktreeTerminals` — which terminals on this host stand anywhere
 *  inside a worktree: at `worktreeRoot`, in a subfolder of it, or in a
 *  repository nested in it, in every arm, compared by real path. A folder
 *  that is gone answers no ids. Its schemas live here, not in `kolu-git`:
 *  the git package knows folders, never terminal ids. */
export const PadiWorktreeTerminalsInputSchema = Schema.Struct({
  worktreeRoot: Schema.String,
});
export const PadiWorktreeTerminalsOutputSchema = Schema.Struct({
  ids: Schema.Array(TerminalIdSchema),
});

export const PadiPreviewReadOutputSchema = Schema.Struct({
  /** HTTP status — `200` | `206` (ranged) | `400` | `403` | `404` | `416` |
   *  `500`, verbatim from `serveFile`. */
  status: Schema.Int,
  /** Response headers verbatim from serve-dir (`Content-Type`, `Accept-Ranges`,
   *  `X-Content-Type-Options`, `Cache-Control`, a strong `ETag` on every 200/206,
   *  and `Content-Range` on a 206/416). The client replays them onto the
   *  reconstructed `Response`; the re-serving preview arm reads the `ETag` back to
   *  pin the file snapshot across a multi-chunk reassembly. */
  headers: Schema.Record(Schema.String, Schema.String),
  /** Base64-encoded response body — the (possibly ranged) file bytes on a
   *  200/206, the plain-text reason on a 400/403/404/416/500. */
  bodyBase64: Schema.String,
});

/** `session.restore` — restore the persisted session server-side (padi's boot
 *  reconcile + restore, replacing the client respawn loop in W1.R).
 *
 *  The wire carries INTENT, not a client-built id list: the host owns the
 *  resumable set (stamped on the saved session as `resumableIds`) and the client
 *  may only subtract from it (opt-outs). Resume yes/no + opt-outs of the
 *  host-served set — never a client-filtered membership list. */
export const PadiSessionRestoreInputSchema = Schema.Struct({
  /** When true, resume every host-resumable agent except those in `optOutIds`.
   *  Default true so import / bare restore resume all. KEY-level decoding
   *  default (PLAN #17): an omitted key means "resume all"; a caller that
   *  builds this input in-process must OMIT the key rather than pass
   *  `undefined`, which is rejected. */
  resumeAgents: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  /** Subset of the host-served resumable set the user opted out of. */
  optOutIds: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** `session.restore`'s ANSWER — the active-terminal marker as of the end of the
 *  restore (the saved marker mapped onto the freshly-spawned ids), or `null` when
 *  the host holds none.
 *
 *  The client seeds its active tile from THIS, not from the `session` cell's next
 *  snapshot. The two are not interchangeable: the restored terminals publish as
 *  they spawn, while the cell's snapshot publishes only after `saveSession` has
 *  been through padi's Conf — a synchronous DISK write — so on a loaded box the
 *  client sees the full restored set while still holding the blob it CONSUMED,
 *  whose `activeTerminalId` names pre-restore ids that no longer exist. Riding the
 *  call makes the ordering structural: the answer cannot arrive after the
 *  terminals it describes. The id is still only a MARKER — it can name a terminal
 *  whose respawn failed and re-parked — so the client re-validates membership
 *  before seeding, exactly as it does for the persisted marker. */
export const PadiSessionRestoreOutputSchema = Schema.Struct({
  activeTerminalId: Schema.NullOr(Schema.String),
});

/** `session.import` — replace the persisted session with an imported blob (the
 *  diagnostic "Import session" flow, moved host-side), then restore it. */
export const PadiSessionImportInputSchema = Schema.Struct({
  session: SavedSessionSchema,
  /** Same intent shape as {@link PadiSessionRestoreInputSchema}. */
  resumeAgents: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  optOutIds: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** One snapshot in padi's state-backup ring (#1658), with the summary the
 *  restore dialog ranks by — after a corruption incident the NEWEST snapshots
 *  are often the corrupt ones, so "14 terminals" vs `empty` is how a user spots
 *  the good one. `summary` is a union, not a nullable count: "the snapshot
 *  holds no session" and "the snapshot did not parse" are different facts, and
 *  flattening them to one `null` would hide exactly the distinction the dialog
 *  exists to show. */
export const PadiStateBackupSchema = Schema.Struct({
  /** Bare file name under the ring dir — the stable handle `backups.restore`
   *  names. */
  file: Schema.String,
  /** Snapshot mtime in epoch ms ON PADI'S OWN CLOCK — a consumer on another
   *  host reprojects through that entry's `clock.toLocal` before rendering a
   *  relative time (the `PadiIdentity.startedAt` discipline). */
  savedAtMs: Schema.Number,
  sizeBytes: Schema.Int,
  summary: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("session"),
      terminals: Schema.Int,
    }),
    /** The snapshot parsed but holds no session (fresh install / cleared). */
    Schema.Struct({ kind: Schema.Literal("empty") }),
    /** The snapshot's JSON did not parse — listed honestly, refused on restore. */
    Schema.Struct({ kind: Schema.Literal("unreadable") }),
  ]),
});
export type PadiStateBackup = typeof PadiStateBackupSchema.Type;

/** `backups.list` — enumerate the state-backup ring, newest first. */
export const PadiBackupsListOutputSchema = Schema.Struct({
  backups: Schema.Array(PadiStateBackupSchema),
});

/** `backups.restore` — restore the SESSION held by one ring snapshot, riding
 *  the same host-side machinery as `session.import` (backfill → decode →
 *  respawn), with the same host-owned resume intent. The current state file is
 *  pushed into the ring first, so a restore is itself undoable. */
export const PadiBackupsRestoreInputSchema = Schema.Struct({
  file: Schema.String,
  // The SAME resume-intent pair `session.restore` declares — composed by field
  // spread (the repo's `.merge` successor, see vocab.ts's note) rather than a
  // third hand-copy of the decoding-default policy.
  ...PadiSessionRestoreInputSchema.fields,
});

/** WHICH PULL REQUEST a `pullRequest` subscription asks about: the one of a
 *  BRANCH — found from the folder that branch is checked out in, so the
 *  forge's tool maps it to its remote counterpart — or ONE pull request by
 *  number, for a subscriber that already holds one. */
export const PullRequestAskSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("of-branch"),
    branch: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
]);
export type PullRequestAsk = typeof PullRequestAskSchema.Type;

// ── The surface ───────────────────────────────────────────────────────────

export const padiSurface = defineSurfaceWithPolicy<ClientErrorPolicy>()({
  cells: {
    /** padi's self-declared surface contract version (1.0). */
    version: { schema: PadiVersionSchema, default: DEFAULT_PADI_VERSION },
    /** padi's own honest identity — build commit / surfaceVersion / boot time, PER
     *  HOST (see {@link PadiIdentitySchema}). Read-only on the client; padi seeds it
     *  ONCE at boot, from the same source constants the control-core `hello` reads
     *  (never re-derived), so this and `hello` can't drift. */
    identity: {
      schema: PadiIdentitySchema,
      default: DEFAULT_PADI_IDENTITY,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Padi identity" } },
    },
    /** Whether the `terminals` collection is EVIDENCE yet — `settling` until
     *  this padi has finished adopting (boot: the kaval endpoint up and the
     *  saved session reconciled; a recycle: the fresh kaval connected and the
     *  captured session re-parked), `established` after, with the epoch.
     *  Read-only on the client; padi's own roster gate
     *  (`attention/fleetGate.ts`) is the sole writer, and it is the SAME fact
     *  the attention folds gate their serve-time empty seed on, so the wire and
     *  padi's own consumers cannot hold two opinions. Every reader of an
     *  ABSENCE goes through it. */
    roster: {
      schema: PadiRosterSchema,
      default: DEFAULT_PADI_ROSTER,
      verbs: ["get"],
      client: { onError: { kind: "hostToast", label: "Terminal roster" } },
    },
    /** The recency-free urgency projection — read-only on the client; a DERIVED
     *  member (dual-edged on terminals + finish-quiet generation in
     *  `servePadi.ts`), so the graph is its one writer: it recomputes whenever the
     *  `terminals` collection it reads changes OR the multi-second quiet timer
     *  expires, and `equals` is the ONE wire dedup point (declared here at the
     *  member, per the reactive bridge's law). `finishedIds` is effective quiet
     *  (waiting ∧ !finishTracker.isLive), not raw waiting. */
    urgency: {
      schema: PadiUrgencySchema,
      default: {
        awaitingIds: [],
        finishedIds: [],
        workingIds: [],
        lingerIds: [],
        programs: [],
        // Nothing has been looked at before padi's first frame.
        settled: false,
      } satisfies PadiUrgency,
      equals: urgencyEqual,
      verbs: ["get"],
      client: { onError: { kind: "hostToast", label: "urgency" } },
    },
    /** The latest program notification of each terminal that has one — a bell
     *  or an OSC 9 / 99 / 777 message, kept only when the terminal ran no
     *  agent as it arrived. Read-only on the client; padi's standing kaval
     *  subscription (`activity/programNotifications.ts`) is the one writer.
     *  The whole list per frame: a reader rings for an entry whose `at` it has
     *  not seen, so a reconnect's replay rings nothing. */
    programNotifications: {
      schema: Schema.Array(PadiProgramNotificationSchema),
      default: [] as readonly PadiProgramNotification[],
      equals: programNotificationsEqual,
      verbs: ["get"],
      client: {
        onError: { kind: "hostToast", label: "Program notifications" },
      },
    },
    /** Host-side build-currency facts — today the `expectedKaval` axis (the kaval
     *  this padi would spawn). Read-only on the client; padi seeds it once at boot
     *  (a build constant). */
    status: {
      schema: PadiStatusSchema,
      default: DEFAULT_PADI_STATUS,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Kaval status" } },
    },
    /** What theme a new terminal gets — WRITTEN by the binding kolu-server, READ
     *  by `lifecycle.create`. The value is always the RESOLVED policy, never the
     *  raw preferences (the `stateStore.ts` ruling: preferences never move here);
     *  padi holds it in memory only, because the binder re-derives and re-pushes
     *  on every bind. NOT a derived cell — the graph would be its one writer, and
     *  a derived cell carrying a write verb is a boot crash. NOT exposed through
     *  the MCP face either: an agent inherits the user's policy, it does not set
     *  it (denial by omission in kolu-mcp's expose map). */
    newTerminalPolicy: {
      schema: NewTerminalPolicySchema,
      default: DEFAULT_NEW_TERMINAL_POLICY,
      // The one bus/wire dedup point: a binder that re-sends the same resolved
      // fact (any reconnect re-primes this memory-only cell) publishes nothing.
      equals: newTerminalPolicyEqual,
      verbs: ["get", "set"],
      client: { onError: { kind: "toast", label: "New-terminal policy" } },
    },
    /** The Agents setting — WRITTEN by the binding kolu-server (the user's
     *  global preference, verbatim), READ by padi's spawn path: a terminal
     *  spawned while it is on gets agent-distro's harnesses on its PATH, and the
     *  setting's profiles — as kolu-server built and delivered them — as its
     *  `AI_PROFILE`. Memory-only for the reason `newTerminalPolicy` is (the
     *  binder re-pushes on every bind). NOT exposed through the MCP face: an
     *  agent inherits the user's choice, it does not make it. */
    agentDistro: {
      schema: AgentDistroSettingSchema,
      default: DEFAULT_AGENT_DISTRO_SETTING,
      // The one dedup point: a re-push of the same setting (every reconnect)
      // publishes nothing.
      equals: agentDistroSettingEqual,
      verbs: ["get", "set"],
      client: { onError: { kind: "toast", label: "Agents setting" } },
    },
    /** Whether the setting's set is on THIS padi's host — `ready` (with the
     *  package and the built profiles new terminals get), `downloading` (nothing serves yet;
     *  kolu-server is delivering it), `error` (the delivery failed, typed, in
     *  kolu-server's words), `off`, or `unavailable` (a padi built without
     *  agent-distro). Read-only on the
     *  client; padi's agent-distro module is the sole writer. The host tab and
     *  Settings render it. */
    agentDistroStatus: {
      schema: AgentDistroStatusSchema,
      default: DEFAULT_AGENT_DISTRO_STATUS,
      // A progress tick that moved no byte count publishes nothing.
      equals: agentDistroStatusEqual,
      verbs: ["get"],
      client: { onError: { kind: "hostToast", label: "Agents status" } },
    },
    /** What this host keeps of its agent deliveries — the serving package's
     *  versions and the profiles that landed with it, the last delivery and
     *  the last few history events, read off the files on the host. Read-only; published at boot,
     *  at every delivery report, and when the setting changes. A later delivery
     *  that fails shows here (and in the logs), never as an `error` status
     *  while a bundle serves: the agents still work. */
    agentDistroReceipt: {
      schema: AgentDistroReceiptSchema,
      default: EMPTY_AGENT_DISTRO_RECEIPT,
      equals: agentDistroReceiptEqual,
      verbs: ["get"],
      client: { onError: { kind: "hostToast", label: "Agents updates" } },
    },
    /** Every TCP listener on THIS padi's host — what the terminal-scoped `ports`
     *  on each record cannot see: a server that detached from the terminal that
     *  started it. Read-only on the client; padi's port sampler is the sole writer,
     *  from the same scan pass that feeds every terminal's `ports`. `unknown` until
     *  the first pass lands; padi's sampler arms on its first terminal and keeps
     *  reading the host after the last one closes. */
    hostListeners: {
      schema: HostListenersSchema,
      default: UNKNOWN_HOST_LISTENERS,
      // The ONE wire dedup point: a seconds-cadence sampler republishes an
      // unchanged host on every pass.
      equals: hostListenersEqual,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Host listeners" } },
    },
    /** The running kaval + padi daemons on THIS padi's host — the "Running daemons"
     *  leak diagnostic the Kaval + Padi dialogs list. Read-only on the client; padi's
     *  periodic host-inventory sampler (`hostInventory.ts`, wired into daemon boot)
     *  is the sole writer. Rides the re-served surface, so the dialog's bound-host
     *  list works identically whether kolu-server is bound locally or over ssh. */
    hostInventory: {
      schema: PadiHostInventorySchema,
      arrayKey: "socket",
      default: DEFAULT_PADI_HOST_INVENTORY,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Host inventory" } },
    },
    /** Live process-memory readout — padi's OWN RSS + its kaval daemon's, each the
     *  honest three-way {@link ProcessRssSchema}. One baked osfacts `--mem` snapshot
     *  reads both exact pids; padi's periodic sampler (wired into daemon boot) is the
     *  sole writer. Read-only on the client; kolu-server folds it into the rail's
     *  `processMemory` cell. */
    processMemory: {
      schema: PadiProcessMemorySchema,
      default: DEFAULT_PADI_PROCESS_MEMORY,
      verbs: ["get"],
      client: { onError: { kind: "toast", label: "Padi/kaval memory" } },
    },
    /** Server-derived activity feed (recent repos + recent agents) — the MRU the
     *  workspace switcher + command palette read. Read-only on the client; padi's
     *  `trackRecentRepo` / `trackRecentAgent` are the sole writers. The conf-store
     *  STORAGE is padi's OWN state-root Conf, set by padi's `daemonMain` at boot
     *  (`openPadiStateStores` → `setPadiActivityFeedStore`, see `confStores.ts`).
     *  `test__set` is the e2e-fixture reset verb. */
    activityFeed: {
      schema: ActivityFeedSchema,
      default: {
        recentRepos: [],
        recentAgents: [],
      } satisfies typeof ActivityFeedSchema.Type,
      verbs: ["get", "test__set"],
      client: {
        onError: {
          kind: "scopedSub",
          label: "Activity feed subscription error",
        },
      },
    },
    /** Last persisted snapshot of terminals + active id, or null when no session
     *  is saved — the restore card's source. Read-only on the client; padi's
     *  debounced autosave loop owns writes. The conf-store STORAGE is padi's OWN
     *  state-root Conf, set by padi's `daemonMain` at boot (`openPadiStateStores` →
     *  `setPadiSessionStore`, see `confStores.ts`). `test__set` is the e2e-fixture
     *  reset verb. */
    session: {
      schema: Schema.NullOr(SavedSessionSchema),
      arrayKey: "id",
      default: null as typeof SavedSessionSchema.Type | null,
      verbs: ["get", "test__set"],
      client: {
        onError: {
          kind: "scopedSub",
          label: "Saved-session subscription error",
        },
      },
    },
  },
  collections: {
    /** The composed terminal record — `authored ⋈ snapshot`, one writer, keyed
     *  by terminal id. Read-only on the client; padi's registry is the authority. */
    terminals: {
      keySchema: TerminalIdSchema,
      schema: PadiTerminalSchema,
      verbs: ["keys", "get"],
      client: { onError: { kind: "scopedSub", label: "Metadata error" } },
    },
    /** Per-host pty-host daemon (kaval) status — padi supervises its kaval, so
     *  the daemon-liveness cell is padi's to serve. Read-only on the client. */
    daemonStatus: {
      keySchema: Schema.String,
      schema: DaemonStatusSchema,
      verbs: ["keys", "get"],
      // 4C RULING: `hostToast` (not the old per-subscription split) — the chip gains
      // host attribution and a background host's daemon-status failure becomes a
      // host-named toast (the two srid-ruled deltas). Origin `{ key }` is guaranteed
      // for an entry member.
      client: { onError: { kind: "hostToast", label: "daemon status" } },
    },
  },
  streams: {
    /** The set of terminals producing output RIGHT NOW — snapshot-then-deltas,
     *  each frame the full current live set. DELTA/fail-through: a mid-chain
     *  disconnect terminates the downstream stream so a fresh snapshot re-seeds. */
    activity: {
      inputSchema: Schema.Struct({}),
      outputSchema: Schema.Array(TerminalIdSchema),
    },
    /** The live agent-state feed — one BATCH of {@link PadiStateEventSchema} per
     *  frame. Snapshot-then-deltas by construction: the FIRST frame is the
     *  currently-matching set (possibly empty), every later frame is the
     *  transitions and nags that happened since. A re-subscribe therefore
     *  re-delivers a fresh snapshot, which is exactly what a late joiner — or a
     *  reconnecting one — needs to see standing neglect.
     *
     *  A BATCH and not a single event because a batch is the fold's own unit: one
     *  observation of the terminals collection produces N events that describe the
     *  same instant, and splitting them would ask a consumer to reconstitute a
     *  grouping the wire threw away. It also means "nothing is currently matching"
     *  is a frame the consumer receives (an empty first batch) rather than a
     *  silence it has to time out on. DELTA/fail-through: a replayed batch would
     *  be a re-report of an event the consumer already acted on. */
    watchStates: {
      inputSchema: PadiWatchStatesInputSchema,
      outputSchema: Schema.Array(PadiStateEventSchema),
    },
    /** The standing-subscription doorbell — pulses when the named subscription
     *  gains settle events. Value-bearing pulse-then-requery, the same shape as
     *  `subscribeRepoChange`: no event data rides the pulse, the caller requeries
     *  with `watch.drain`. Losing a pulse therefore costs a wait, never an event —
     *  the buffer behind `drain` is the authority. */
    watchPulse: {
      inputSchema: PadiWatchNameInputSchema,
      outputSchema: PadiWatchPulseSchema,
    },
    /** Live change-pulses for a repo's working tree + git dir. Value-bearing
     *  pulse-then-requery: a `{seq}` distinguisher, no fs/git data on the pulse. */
    subscribeRepoChange: {
      inputSchema: Schema.Struct({ repoPath: Schema.String }),
      outputSchema: RepoChangePulseSchema,
    },
    /** Live change-pulses narrowed to one file. Value-bearing pulse-then-requery. */
    subscribeFileChange: {
      inputSchema: FsFileInputSchema,
      outputSchema: RepoChangePulseSchema,
    },
    /** WHICH PULL REQUEST a `pullRequest` subscription asks about.
     *
     *  `of-branch`: the pull request of a BRANCH in a REPOSITORY on this host —
     *  asked from the folder that branch is checked out in, so the forge's own
     *  tool maps the local branch to its remote counterpart (tracking, a push
     *  remote, a fork). A branch checked out nowhere here answers `pending`:
     *  there is no folder to ask from, so kolu does not know.
     *
     *  `number`: one pull request, from the repository, for a subscriber that
     *  already holds one — no branch name can answer for it.
     *
     *  Snapshot-then-changes either way: the first frame is the reading as it
     *  stands, every later frame a reading that CHANGED (a check that went
     *  green, a merge, a close). The same value a terminal's record carries in
     *  its `pr` field, from the same shared lookups (`anyforge`'s
     *  `createPrLookups` over the host's forge dispatch, 30 s). A reading
     *  that is not `ok` is padi saying it does not know (`pending` while a
     *  resolve is in flight or the branch is checked out nowhere,
     *  `unsupported` for a remote no adapter
     *  serves, `unavailable` with the forge's own reason), never "there is no
     *  pull request". VALUE-forwarded: each frame is the whole current reading,
     *  so a rebind replays it. */
    pullRequest: {
      inputSchema: Schema.Struct({
        repoPath: Schema.String,
        ask: PullRequestAskSchema,
      }),
      outputSchema: PrResultSchema,
    },
    /** WHERE A BRANCH IS CHECKED OUT on this host — git's answer for
     *  `branch` in the repository at `repoPath` (any path inside it):
     *  `repository` with the repository's root and the branch's folder, or
     *  none; `not-a-repository`; or `unavailable` with git's reason.
     *  Snapshot-then-changes: the first frame is the answer as it stands,
     *  every later frame an answer that CHANGED (a worktree cut or removed, a
     *  switch to or from the branch in any checkout). VALUE-forwarded: each
     *  frame is the whole answer, so a rebind replays it. */
    branchCheckout: {
      inputSchema: Schema.Struct({
        repoPath: Schema.String,
        branch: Schema.String,
      }),
      outputSchema: BranchCheckoutSchema,
    },
    /** THE SETUP FORM'S MODEL LIST, REMEMBERED AND CHECKED (7.18) — see
     *  {@link AgentModelListFrameSchema}. The list is remembered per harness,
     *  folder and agent layer; a subscription opens on the remembered one and
     *  starts a check that every asker of the key joins. A layer change moves
     *  the stream to the new key. */
    agentDistroModelList: {
      inputSchema: Schema.Struct({
        harness: Schema.String,
        cwd: Schema.String,
      }),
      outputSchema: AgentModelListFrameSchema,
    },
    /** The per-subscriber terminal byte stream — snapshot (serialized screen)
     *  as the first frame, then live output, 1:1 through each hop. DELTA/
     *  fail-through: the scrollback snapshot is ONLY ever the first frame of a
     *  fresh stream, so a mid-chain disconnect must terminate it (the client
     *  re-attaches end-to-end); the shipped overflow frame (#1591) rides it. */
    terminalAttach: {
      inputSchema: PadiTerminalAttachInputSchema,
      // A discriminated frame, not a bare string (contract) and not an optional
      // field: a `delta` is bytes to write; a `snapshot` frame (the first frame
      // and every overflow re-attach) also carries the absolute mirror-line
      // `topLine` seed for the client's scrollback-backfill cursor. Mirrors
      // kaval's own `TerminalDataMsg` union one hop up (see `TerminalAttachFrame`).
      outputSchema: PadiTerminalAttachFrameSchema,
    },
  },
  events: {
    /** Terminal process exited — fires once per terminal lifetime with the
     *  exit code. */
    terminalExit: {
      inputSchema: PadiTerminalIdInputSchema,
      outputSchema: TerminalOnExitOutputSchema,
    },
  },
  procedures: {
    /** Standing settle-event subscriptions — open · drain · close. See the
     *  schema block above for why these are instant verbs beside a pulse stream
     *  rather than one blocking `next`. */
    watch: {
      open: {
        input: PadiWatchOpenInputSchema,
        output: PadiWatchOpenOutputSchema,
      },
      /** Hand over everything queued, acknowledging `after` first. Never blocks:
       *  a caller that wants to WAIT parks on `watchPulse` and re-drains. */
      drain: {
        input: PadiWatchDrainInputSchema,
        output: PadiWatchDrainOutputSchema,
        error: WatchSubscriptionNotFound,
      },
      /** Drop a subscription and its buffer. RAISES the same declared
       *  `WatchSubscriptionNotFound` a drain does, rather than answering
       *  `{closed: false}`: "there was no such subscription" is exactly the
       *  answer that error class exists to keep distinguishable from "there was
       *  nothing to report", and a boolean handed to an agent reads as the
       *  latter. */
      close: {
        input: PadiWatchNameInputSchema,
        output: Schema.Struct({}),
        error: WatchSubscriptionNotFound,
      },
    },
    /** Terminal lifecycle — create · kill · killAll · sleep · wake · restart ·
     *  discardSleeping · resize · sendInput · recycleKaval. */
    lifecycle: {
      // Every create STATES its placement (`PadiCreateInputSchema`) — a tile of
      // its own, or a split of a named parent. The `child-of` arm's parent must
      // be a LIVE terminal, so `create` goes through the same active-terminal
      // gate the per-terminal verbs do and declares its two answers
      // ({@link TerminalGateErrorSchema}): no such parent, or a parent that is
      // asleep/parked (wake it, then split it). A create that states NO
      // placement is refused a layer earlier, by the input schema itself, and
      // never reaches this error channel.
      create: {
        input: PadiCreateInputSchema,
        output: TerminalInfoSchema,
        error: TerminalGateErrorSchema,
      },
      kill: {
        input: PadiTerminalIdInputSchema,
        output: TerminalInfoSchema,
        error: TerminalNotFound,
      },
      killAll: {},
      // `sleep` is a no-op on anything that is not a live local terminal, and
      // `resize`/`sendInput` QUIET-DROP a write that lands just after a kill
      // (#1628 — an expected race). None of the three can refuse, so none
      // declares an error: an absent error channel is a statement, not an
      // omission.
      sleep: { input: PadiTerminalIdInputSchema },
      wake: {
        input: PadiTerminalIdInputSchema,
        output: TerminalInfoSchema,
        error: TerminalNotFound,
      },
      /** Restart an active terminal IN PLACE: a fresh PTY on the same id, in
       *  its cwd, its layout / parent / theme / title policy untouched — so it
       *  picks up what a new terminal gets now (the agents' PATH layer). A live
       *  agent's conversation resumes while agents stay on; with agents off it
       *  comes back as a plain shell. Answers once the new PTY is up, with the
       *  profile it got. Refuses an id that is not an active terminal. */
      restart: {
        input: PadiTerminalIdInputSchema,
        output: PadiRestartOutputSchema,
        error: TerminalNotFound,
      },
      discardSleeping: { input: PadiTerminalIdInputSchema },
      resize: { input: PadiResizeInputSchema },
      sendInput: { input: PadiSendInputSchema },
      /** Force-recycle THIS host's kaval daemon, preserving the session — the
       *  "Restart kaval" button (B3.2). padi's INTERNAL supervisory op: capture
       *  the session → drain the terminals → recycle kaval (kill + spawn fresh) →
       *  restore the captured session by itself. Un-wedges a stuck-but-alive
       *  kaval (which `control.drain`'s adopt path would NOT recycle) as much as
       *  a dead one, and it always ends on a DIFFERENT kaval process or fails by
       *  name. PADI STAYS UP — this never restarts padi; that is the separate
       *  `control.drain` upgrade path. Takes no input, resolves once the fresh
       *  kaval is connected (or rejects, session safe on disk to retry/restore). */
      recycleKaval: {
        // The DECLARED errors (SK6) — the two failures this procedure can
        // translate, each with its facts as TYPED fields (the client narrows on
        // `_tag`; nothing re-parses prose): a proven contract skew
        // (`KavalContractSkew`, both versions), and a running kaval the restart
        // could not prove it may stop (`KavalNotReplaced`, the missing proof —
        // no daemon was stopped; `terminals` says whether the programs were
        // left alone or are coming back on it). An undeclared
        // throw stays a DEFECT — the fail-fast channel for genuinely unexpected
        // failures. `Rpc.make` takes ONE error schema, so the two tagged classes
        // ride as one union.
        error: Schema.Union([KavalContractSkew, KavalNotReplaced]),
      },
    },
    /** Terminal chrome — the client-owned per-terminal UI record. Every setter
     *  but `setActive` narrows to a MUTABLE terminal first, so every one of
     *  them declares {@link TerminalNotFound}; `setParent` additionally refuses
     *  an edge that would close a cycle. `setActive` takes a nullable id and
     *  simply records it, so it can't refuse. */
    chrome: {
      setTheme: { input: PadiSetThemeInputSchema, error: TerminalNotFound },
      setIntent: { input: PadiSetIntentInputSchema, error: TerminalNotFound },
      setParent: {
        input: PadiSetParentInputSchema,
        error: Schema.Union([TerminalNotFound, TerminalParentCycle]),
      },
      setActive: { input: PadiSetActiveInputSchema },
      setCanvasLayout: {
        input: PadiSetCanvasLayoutInputSchema,
        error: TerminalNotFound,
      },
      setSubPanel: {
        input: PadiSetSubPanelInputSchema,
        error: TerminalNotFound,
      },
      setRightPanel: {
        input: PadiSetRightPanelInputSchema,
        error: TerminalNotFound,
      },
    },
    /** Screen reads — the serialized screen + a scrollback text slice. All
     *  four narrow to an ACTIVE terminal (a dormant record has no live mirror
     *  to read), so all four declare {@link TerminalGateErrorSchema}: the id
     *  names nothing ({@link TerminalNotFound}), or it names a record that is
     *  asleep or parked ({@link TerminalNotActive} — wake it and read again). */
    screen: {
      state: {
        input: PadiTerminalIdInputSchema,
        output: Schema.String,
        error: TerminalGateErrorSchema,
      },
      text: {
        input: PadiScreenTextInputSchema,
        output: Schema.String,
        error: TerminalGateErrorSchema,
      },
      history: {
        input: PadiScreenHistoryInputSchema,
        output: PadiScreenHistoryOutputSchema,
        error: TerminalGateErrorSchema,
      },
      /** The screen as a rendered PNG — the read a face that can SHOW an
       *  image makes (the `screen_image` MCP tool, `kolu screenshot`), where
       *  `screen.text` is the read a face that can only show text makes.
       *
       *  Rendering lives on THIS side of the wire, not in kaval: the theme is
       *  a per-terminal choice padi holds, so padi is the only place that
       *  knows what colour "palette 4" is. */
      image: {
        input: PadiScreenImageInputSchema,
        output: PadiScreenImageOutputSchema,
        error: TerminalGateErrorSchema,
      },
    },
    /** Filesystem reads scoped to a repo on the serving host. Each declares
     *  {@link FsGitReadErrorSchema} — `FileGone` is the arm the Code tab's
     *  delete-while-viewing handling swallows, and it is the reason these are
     *  DECLARED rather than left to the defect channel. */
    fs: {
      listAll: {
        input: FsListAllInputSchema,
        output: FsListAllOutputSchema,
        error: FsGitReadErrorSchema,
      },
      listIgnored: {
        input: FsListIgnoredInputSchema,
        output: FsListIgnoredOutputSchema,
        error: FsGitReadErrorSchema,
      },
      listDirectory: {
        input: FsListDirectoryInputSchema,
        output: FsListDirectoryOutputSchema,
        error: FsGitReadErrorSchema,
      },
      readFile: {
        input: FsFileInputSchema,
        output: FsReadFileTextOutputSchema,
        error: FsGitReadErrorSchema,
      },
      filePreviewTag: {
        input: FsFileInputSchema,
        output: Schema.String,
        error: FsGitReadErrorSchema,
      },
    },
    /** Git reads + worktree mutations scoped to a repo on the serving host — a
     *  worktree materializing on the wrong machine is unspellable. */
    git: {
      getStatus: {
        input: GitStatusInputSchema,
        output: GitStatusOutputSchema,
        error: GitBaseReadErrorSchema,
      },
      getDiff: {
        input: GitDiffInputSchema,
        output: GitDiffOutputSchema,
        error: GitBaseReadErrorSchema,
      },
      worktreeCreate: {
        input: WorktreeCreateInputSchema,
        output: WorktreeCreateOutputSchema,
        error: WorktreeCreateErrorSchema,
      },
      /** Remove a linked worktree and its local branch, `--force`. padi
       *  resolves `worktreeRoot` once and acts on that real path: `FileGone`
       *  when it is gone (git is never asked), `WorktreeInUse` while any
       *  terminal on this host stands inside it. Given that absolute path,
       *  git itself refuses a folder that is not a worktree's top. */
      worktreeRemove: {
        input: WorktreeRemoveInputSchema,
        error: WorktreeRemoveErrorSchema,
      },
      /** Who stands in a worktree — the close dialog asks before it offers
       *  removal. See {@link PadiWorktreeTerminalsInputSchema}. */
      worktreeTerminals: {
        input: PadiWorktreeTerminalsInputSchema,
        output: PadiWorktreeTerminalsOutputSchema,
        error: GitFailed,
      },
      /** THE ONE CAREFUL ACTION A WORK'S MACHINE LEARNS, when a merged work's
       *  folder is about to go: remove the branch's worktree if nothing in it
       *  could be lost, and its local branch only while the branch still
       *  points at the commit kolu checked. The folder comes from git, never
       *  from the caller. kolu's own step, never an agent's verb. */
      worktreeRetire: {
        input: WorktreeRetireInputSchema,
        output: WorktreeRetireOutputSchema,
      },
    },
    /** Byte writes — the scratch write half of paste/upload. The AUTHORITATIVE
     *  upload gate: it needs an ACTIVE terminal to write under
     *  ({@link TerminalGateErrorSchema} — no such id, or an id whose record is
     *  asleep/parked) and re-enforces the extension allowlist +
     *  size cap ({@link ScratchWriteRejected}). */
    scratch: {
      write: {
        input: PadiScratchWriteInputSchema,
        output: PadiScratchWriteOutputSchema,
        error: Schema.Union([TerminalGateErrorSchema, ScratchWriteRejected]),
      },
    },
    /** Byte reads — the iframe binary preview (range-capable, serve-dir-shaped),
     *  repo-path-keyed. `repoRootForTerminal` resolves a terminal id to its repo
     *  root off padi's registry so the re-serving binder's HTTP preview route can
     *  stream the file itself (bounded heap) without holding the terminal→repoRoot
     *  map. */
    preview: {
      read: {
        input: PadiPreviewReadInputSchema,
        output: PadiPreviewReadOutputSchema,
        // Fail-fast, never a silent truncation: an unranged read whose body
        // would exceed the inline cap is REFUSED, and the refusal names the
        // cap so the caller can compute a range from it.
        error: PreviewTooLarge,
      },
      repoRootForTerminal: {
        input: PadiRepoRootForTerminalInputSchema,
        output: PadiRepoRootForTerminalOutputSchema,
      },
    },
    /** Transcript export — the per-agent loaders (claude JSONL, codex/opencode
     *  SQLite) run host-side. */
    transcript: {
      exportHtml: {
        input: ExportTranscriptHtmlInputSchema,
        output: ExportTranscriptHtmlOutputSchema,
        error: Schema.Union([
          TerminalGateErrorSchema,
          TranscriptNoAgent,
          TranscriptNotFound,
        ]),
      },
    },
    /** agent-distro on this host — merged onto the `agentDistro` cell's wire
     *  node, as `session` is (no verb overlap). `report` is kolu-server's word
     *  on a delivery to this host (`AgentDistroDeliveryReport`): a delivery
     *  started, a bundle landed (padi points the profile's `current` at it), or
     *  it failed (typed, in kolu-server's words). Called by the binder only —
     *  never exposed through the MCP face. Fails on a profile this padi's
     *  listing does not name, and on a landing this host cannot take (the
     *  bundle is not here). */
    agentDistro: {
      report: { input: AgentDistroDeliveryReportSchema },
      /** Which models `harness` offers on this host, run in `cwd` (the
       *  repository a role will start in, whose own `plugin.json` composes
       *  over the profiles) in the environment a new terminal there ends up
       *  with — and how a launch is given one. Read-only; the binder calls it
       *  and the browser calls it through the re-serve. */
      models: {
        input: Schema.Struct({ harness: Schema.String, cwd: Schema.String }),
        output: AgentModelsSchema,
        error: AgentModelsUnavailable,
      },
      /** How `harness`'s launch takes a model on this host — the adapter's
       *  word alone, which runs no harness. What a start reads. */
      launch: {
        input: Schema.Struct({ harness: Schema.String }),
        output: AgentLaunchSchema,
        error: AgentLaunchUnavailable,
      },
    },
    /** Session restore/import/forfeit — executes host-side (padi as one writer). */
    session: {
      restore: {
        input: PadiSessionRestoreInputSchema,
        output: PadiSessionRestoreOutputSchema,
      },
      import: { input: PadiSessionImportInputSchema },
      /** Explicitly discard the pending restore — drop the parked restore-card
       *  entries AND clear the saved session together. The deliberate "start fresh"
       *  act (the restore card's dismiss), distinct from `restore` (consumes) and
       *  `lifecycle.create` (which no longer forfeits). Takes no input. */
      forfeit: { input: Schema.Struct({}) },
    },
    /** The state-backup ring (#1658) — list this host's snapshots and restore a
     *  session from one. Executes host-side, on the padi that owns the ring
     *  (a remote host's backups live on that box; the map client is the reach). */
    backups: {
      list: { output: PadiBackupsListOutputSchema },
      // Output-less, like `session.import` and for the same reason (the 5.1
      // ledger note): the client restores a blob it just picked and seeds no
      // view from the call, so an active-marker answer would be shape nothing
      // reads.
      restore: { input: PadiBackupsRestoreInputSchema },
    },
    /** Why this host's padi is slow — children, stalls, watchers, memory and
     *  call times, measured always and assembled when asked. Read-only, and
     *  it cannot refuse, so it declares no error. */
    diagnostics: {
      read: { output: PadiDiagnosticsSchema },
    },
  },
});

export type PadiSurfaceSpec = (typeof padiSurface)["spec"];
type PadiSF = SurfaceTypes<typeof padiSurface.spec>;

/** The `terminals` collection key — a terminal id. */
export type PadiTerminalKey = PadiSF["collections"]["terminals"]["Key"];

// ── Per-member forwarding policy (W1.C declares; W2.1's helpers read) ──────

/** How a re-serve (padi↔kolu-server, W2.1) forwards a member across the hop:
 *   - `value` — HOLD-OPEN: a rebind replays the current value (cells,
 *     collections, `{seq}` pulses, request/response procedures);
 *   - `delta` — FAIL-THROUGH: a mid-chain disconnect MUST terminate the
 *     downstream browser stream, so a scrollback/liveness snapshot is only ever
 *     the first frame of a FRESH stream (never a replayed snapshot spliced into
 *     a live stream as bytes). Only `activity`, `terminalAttach` and
 *     `watchStates`. */
export type ForwardingPolicy = "value" | "delta";

/** The forwarding policy of every `padiSurface` member, keyed by its top-level
 *  surface key (a cell/collection/stream/event name, or a procedure NAMESPACE —
 *  every procedure under a namespace shares its policy). `session` is BOTH a cell
 *  (get/set/test__set) and a procedure namespace (restore/import) that `defineSurface`
 *  merges onto one wire node (`surface.padi.session.*`, no verb overlap); one entry
 *  covers the merged member (both are `value`). The contract test pins this against
 *  the built spec so no member can be added without an annotation, and W2.1's
 *  re-serve helpers read it to type each hop. */
export const PADI_FORWARDING_POLICY = {
  // cells
  version: "value",
  identity: "value",
  // A rebind replays the current roster standing — a binder that reconnects
  // mid-settle must learn it is still settling, not inherit a stale frame.
  roster: "value",
  urgency: "value",
  // The whole latest-per-terminal list every frame — a rebind's replay rings
  // nothing, because the reader compares each entry's `at`.
  programNotifications: "value",
  status: "value",
  newTerminalPolicy: "value",
  agentDistro: "value",
  agentDistroStatus: "value",
  agentDistroReceipt: "value",
  hostListeners: "value",
  hostInventory: "value",
  processMemory: "value",
  activityFeed: "value",
  // collections
  terminals: "value",
  daemonStatus: "value",
  // streams — `activity`, `terminalAttach` and `watchStates` are the delta
  // members: each one's first frame is a fresh snapshot the consumer builds on,
  // so a rebind must terminate the downstream stream rather than replay a value.
  activity: "delta",
  watchStates: "delta",
  // A doorbell carries no accumulated state — each pulse stands alone and the
  // caller requeries, so it forwards as a value like the other pulse streams.
  watchPulse: "value",
  subscribeRepoChange: "value",
  subscribeFileChange: "value",
  terminalAttach: "delta",
  // A branch's PR reading is a VALUE: every frame is the whole current reading,
  // so a rebind replaying the last one tells the truth rather than a stale half.
  pullRequest: "value",
  // ... and so is a branch's checkout: every frame is the whole answer.
  branchCheckout: "value",
  // The form's model list is a DELTA member: its first frame is the state of
  // the key the subscription asked about, so a rebind must re-run and snapshot
  // rather than replay a late frame that may belong to another key's check.
  agentDistroModelList: "delta",
  // events
  terminalExit: "value",
  // procedure namespaces
  lifecycle: "value",
  chrome: "value",
  screen: "value",
  fs: "value",
  git: "value",
  scratch: "value",
  preview: "value",
  transcript: "value",
  watch: "value",
  // `session` is a cell (get/set) AND a procedure namespace (restore/import),
  // merged onto one wire node — this single entry annotates the merged member.
  session: "value",
  backups: "value",
  // A read-only request/response answer, like `backups`.
  diagnostics: "value",
} as const satisfies Record<string, ForwardingPolicy>;

/** Every top-level member key `padiSurface` declares — the union of cell,
 *  collection, stream, event names and procedure namespaces. Derived from the
 *  spec so the contract test can prove {@link PADI_FORWARDING_POLICY} covers
 *  every member (and no orphan annotation exists). */
export function padiMemberKeys(): string[] {
  const spec = padiSurface.spec;
  return [
    ...Object.keys(spec.cells ?? {}),
    ...Object.keys(spec.collections ?? {}),
    ...Object.keys(spec.streams ?? {}),
    ...Object.keys(spec.events ?? {}),
    ...Object.keys(spec.procedures ?? {}),
  ];
}

/** The forwarding policy of the ODU SIBLING's members — its own policy object,
 *  not entries bolted onto padi's.
 *
 *  A policy answers "how does THIS surface's member survive a hop", and the two
 *  surfaces are two contracts on two clocks: padi's members are padi's to
 *  classify and odu's are odu's. One flat map covering both would leave the
 *  set-equality gate — which proves a policy names every member of its surface
 *  and no others — unable to prove either.
 *
 *  `checkout` is `value`: every frame is a FULL replacement, so a rebind
 *  replaying the current one is correct, the same rule padi's pulse streams
 *  ride. `service` is a cell, and cells are always folded as values whatever a
 *  policy says; it is named anyway, because the gate checks the whole member set
 *  and a member missing from a policy is how a future stream comes to be
 *  forwarded by a rule nobody chose. */
export const ODU_FORWARDING_POLICY = {
  service: "value",
  checkout: "value",
} as const satisfies Record<string, ForwardingPolicy>;

/** Every top-level member key the carried odu sibling declares — the twin of
 *  {@link padiMemberKeys}, so the contract test can prove
 *  {@link ODU_FORWARDING_POLICY} covers exactly them. */
export function oduMemberKeys(): string[] {
  // Read through the SHAPE every surface spec has rather than the narrowed
  // literal type of this one, so a member kind added to the sibling later is
  // counted here (and so caught by the policy gate) instead of being invisible
  // to it.
  const spec: {
    cells?: object;
    collections?: object;
    streams?: object;
    events?: object;
    procedures?: object;
  } = oduCarriedSurface.spec;
  return [
    ...Object.keys(spec.cells ?? {}),
    ...Object.keys(spec.collections ?? {}),
    ...Object.keys(spec.streams ?? {}),
    ...Object.keys(spec.events ?? {}),
    ...Object.keys(spec.procedures ?? {}),
  ];
}

// ── The frozen control core (defined W1.C; served for real W2.2) ──────────

/** The control core's wire version — FROZEN forever (never versions). padi
 *  serves it BESIDE `padiSurface` so a contract-revving deploy can still reach
 *  the daemon: a binder newer than the running padi invokes control-core `drain`
 *  (persist + exit; PTYs survive in kaval) and spawns its own newer closure, so
 *  two binders at different `padiSurface` versions converge rather than
 *  livelock, and no path ever kill-9s a padi. */
export { CONTROL_CORE_VERSION };

/** `hello` — the identity handshake a binder reads first: who this padi is and
 *  what `padiSurface` version it serves. Version-agnostic (part of the frozen
 *  core), so a skewed binder still learns the running version to decide
 *  upgrade-me vs drain-you. */
export const PadiHelloSchema = ControlCoreHelloSchema;
/** Padi's byte-identical alias of the generic frozen hello payload. */
export type PadiHello = ControlCoreHello;

/** `version` — the control core's own version probe (just the frozen core
 *  version), distinct from the surface `version` cell. */
export const PadiControlVersionSchema = Schema.Struct({
  controlCoreVersion: Schema.String,
});
export type PadiControlVersion = typeof PadiControlVersionSchema.Type;

/** `clock.now` — padi's current clock, RTT-halved by the binder to measure a
 *  once-per-bind offset (owner-clock display; deliberately NOT a served ticking
 *  cell). */
export const PadiClockNowSchema = Schema.Struct({ epochMs: Schema.Number });
export type PadiClockNow = typeof PadiClockNowSchema.Type;

/** The frozen control-core SURFACE — hello · version · drain · clock.now.
 *  Defined as pure schema shapes in W1.C; W2.2 serves them for real, BESIDE
 *  `padiSurface` (as the sibling surface key `control`), over padi's socket. A
 *  binder reaches it even when `padiSurface` is version-skewed — the schemas here
 *  NEVER change (the frozen side channel), so a newer binder can always call
 *  `control.drain` to converge the daemon onto the newest closure rather than
 *  livelock, and no path ever kill-9s a padi. `clock.now` is a frozen member
 *  kept FOREVER for cross-version skew (see its per-verb note below).
 *
 *  The frozen `version` cell (`controlCoreVersion`, always "1.0") is DISTINCT from
 *  `padiSurface`'s own `version` cell — this one is contractually immovable. */
export const padiControlSurface = defineSurface({
  cells: {
    version: {
      schema: PadiControlVersionSchema,
      default: { controlCoreVersion: CONTROL_CORE_VERSION },
      verbs: ["get"],
    },
  },
  procedures: {
    /** The frozen control verbs — the ONE namespace, never versions. Reached as
     *  `surface.control.core.<verb>` (the surface key `control` + this namespace). */
    core: {
      ...controlCoreProcedureSpec,
      /** Identity handshake — who this padi is (`stateRoot`) + which
       *  `padiSurface` version it serves. Read FIRST by a binder. */
      /** The frozen core's own version probe (just `controlCoreVersion`). */
      controlVersion: { output: PadiControlVersionSchema },
      /** padi's current clock — the binder RTT-halves it once per bind to age
       *  memory against the host's clock (deliberately NOT a ticking cell).
       *
       *  FROZEN control-core member, kept FOREVER for cross-version skew: an old
       *  binder crosses versions via `hello → clockNow → decide`, so this member
       *  never versions and never leaves the frozen core. The framework
       *  `system.clockNow` reserved member (see `@kolu/surface`, measured by
       *  `makeSession` at admit) is the NEW measurement path that lives BESIDE
       *  this one — a graduation, NOT a replacement. New kolu measures via
       *  `system.clockNow` only; this stays for the old binders. */
      clockNow: { output: PadiClockNowSchema },
    },
  },
});

// ── what padi serves, and what it implements ────────────────────────────────

/**
 * ODU, as padi carries it — the members of odu's OWN contract that cross kolu's
 * wire, assembled from odu's own declarations.
 *
 * NOT a second contract: every schema below IS `oduServiceSurface`'s, reached
 * through its spec rather than restated, so a change odu makes to the shape of a
 * checkout frame is a change here by construction. What kolu chooses is only
 * WHICH members it carries, and the two it carries are the two a reader needs:
 *
 *   - `cells.service` — who is serving, and on what origin. A link out to odu's
 *     own page has to dial where the daemon actually is, and that is a fact of
 *     the daemon's lifecycle (its environment, its flags) that no reader can
 *     derive.
 *   - `streams.checkout` — one checkout, whole: the run it stands for, that
 *     run's work, and what ran before it.
 *
 * The REST of odu's surface is deliberately not carried. Mirroring its board
 * would have every kolu host holding every run of every checkout — the per-host
 * waste this sibling exists to remove — and re-serving its procedures would put
 * `run.start` behind kolu's same-origin gate, a decision nobody has asked for. A
 * member that turns out to be wanted is one line here.
 */
export const oduCarriedSurface = defineSurface({
  cells: { service: oduServiceSurface.spec.cells.service },
  streams: { checkout: oduServiceSurface.spec.streams.checkout },
});

/** What the padi daemon IMPLEMENTS in its own process. The odu sibling is
 *  absent here on purpose: it is RE-SERVED from the odu daemon's own socket, so
 *  padi has no deps to supply for it. */
export const padiDaemonSurfaces = {
  padi: padiSurface,
  control: padiControlSurface,
} as const;

/** What the padi daemon's socket SERVES — its own two surfaces, plus the odu
 *  sibling it re-serves. The dialing side opens its link over this contract, so
 *  a caller sees odu's members at `surface/odu/*` whether or not an odu daemon
 *  is running on that machine: absence is a FRAME, not a missing tag. A tag set
 *  that changed with a neighbouring daemon's installation would make every
 *  client's contract a function of the host it happened to reach. */
export const padiServedSurfaces = {
  padi: padiSurface,
  control: padiControlSurface,
  odu: oduCarriedSurface,
} as const;

/** The combined wire the padi daemon serves — ONE flat `RpcGroup` carrying every
 *  sibling's tags (`surface/padi/*` + `surface/control/*` + `surface/odu/*`),
 *  plus the per-sibling `Surface` values a client builds its faces from.
 *
 *  Composition is the framework's SIBLING algebra (S1/D1): each surface is
 *  re-walked under its own `surface/<key>/` tag prefix, never `RpcGroup.merge`d
 *  — a bare merge is a last-writer-wins `Map.set`, and both siblings carry the
 *  same three reserved `system/*` tags, so merging would silently leave one
 *  sibling's liveness probe answering for the other's. The prefix makes that
 *  collision class unrepresentable; `composeSurfaceContracts` itself makes the
 *  absence of any OTHER collision an assertion rather than an assumption, by
 *  ending in `mergeDisjointGroups` — the framework's one counted, labelled merge
 *  (`@kolu/surface/define`). This file used to restate that proof as an
 *  import-time size assert of its own; the framework proves it now, so the
 *  restatement is gone and the tag SETS are still pinned literally below. */
export const padiDaemonContract = composeSurfaceContracts(padiServedSurfaces);
export type PadiDaemonContract = typeof padiDaemonContract;

/** The flat tag map a padi daemon serves — what `implementSurfaces` binds and
 *  what a dial's link is opened over. */
export const padiDaemonGroup = padiDaemonContract.group;

/** `padiSurface` as its SIBLING — the same members at `surface/padi/*`. This is
 *  the value a client builds the padi face from (see `dial.ts`'s
 *  `scopePadiSurface`), so the serving side and the dialing side derive the
 *  sibling's tags from ONE expression rather than two rules that can drift. */
export const padiSurfaceSibling: Surface<typeof padiSurface.spec> =
  padiDaemonContract.siblings.padi;

/** The frozen control core as its SIBLING — `surface/control/*`. A binder
 *  reaches `core.hello` / `core.drain` here even at a `padiSurface` skew. */
export const padiControlSibling: Surface<typeof padiControlSurface.spec> =
  padiDaemonContract.siblings.control;

/** The odu sibling — odu's carried members at `surface/odu/*`. The value padi
 *  RE-SERVES onto (so the re-serve's handlers land at the sibling's own tags),
 *  and the one a client builds the odu face from. */
export const oduSibling: Surface<typeof oduCarriedSurface.spec> =
  padiDaemonContract.siblings.odu;

// The composed sibling registry (`surfacesWithPadi = { ...surfaces, padi }`)
// lives in `kolu-common/surface` now, NOT here: composing the app's `surfaces`
// with padi's authored surface is an APP concern, and building it here would
// force padi to import the app's `surfaces` registry — the exact backwards
// arrow the seal forbids. `@kolu/padi` exports `padiSurface`; the app assembles
// the registry FROM it.

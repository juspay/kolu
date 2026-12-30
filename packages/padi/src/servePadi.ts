/**
 * `@kolu/padi/servePadi` — the ONE assembler of the `padiSurface` server deps.
 * Built ENTIRELY from padi's own domain modules (relative imports within `@kolu/padi`);
 * it NEVER imports from `packages/server` — the dependency arrow points OUT (a
 * helper that lives only in the server, `previewRealpathGuard`, is REPRODUCED
 * here in `./preview.ts`).
 *
 * `buildPadiSurfaceDeps` returns every read / procedure / source handler
 * `padiSurface` declares, minus `channel` (which kolu-server's shared
 * `implementSurfaces` second-arg supplies, reusing the one publisher).
 * `walkSurface` throws at boot if ANY member lacks deps, so EVERY member is
 * wired here. The reactive WRITE-path (padi's ctx + write-triggers publishing
 * deltas) is LIVE: the client reads the terminal record, urgency, daemon status,
 * session, activity feed, and the `terminalExit` event off `padiSurface`. The
 * `session` / `activityFeed` cells are backed by padi's OWN state-root Conf, set by
 * padi's `daemonMain` at boot (`openPadiStateStores` → `setPadiSessionStore` /
 * `setPadiActivityFeedStore`, see `./confStores.ts`); the wire members live here.
 */

import { realpathSync, rmSync } from "node:fs";
import {
  DEFAULT_PADI_ROSTER,
  DEFAULT_PADI_VERSION,
  FileGone,
  GitFailed,
  isPadiDeclaredError,
  KavalContractSkew,
  PADI_SURFACE_VERSION,
  type PadiIdentity,
  type PadiProgramNotification,
  type PadiStatus,
  type PadiTerminal,
  type PadiWatchStatesInput,
  type padiSurface,
  ScratchWriteRejected,
  WorktreeInUse,
} from "@kolu/padi-client/surface";
import {
  DEFAULT_AGENT_DISTRO_STATUS,
  EMPTY_AGENT_DISTRO_RECEIPT,
} from "@kolu/agent-distro/schema";
import { watchScopeOf } from "@kolu/padi-client/watchScope";
import { base64DecodedLength } from "@kolu/surface/frame-chunking";
import { derived, everyMsOr, source } from "@kolu/surface/reactor";
import {
  type ImplementSurfaceDeps,
  inMemoryStore,
  streamFromAbortableSource,
} from "@kolu/surface/server";
import type { DaemonLifetimeInfo } from "@kolu/surface-daemon";
import { isContractSkewError } from "@kolu/surface-daemon-supervisor";
import {
  DEFAULT_SCROLLBACK,
  type TerminalId,
  UNKNOWN_HOST_LISTENERS,
} from "@kolu/terminal-vocab/schema";
import { terminalCaption } from "@kolu/terminal-vocab/terminalKey";
import { Effect } from "effect";
import {
  currentPtyHostIdentity,
  DEFAULT_MIRROR_SCROLLBACK,
  SNAPSHOT_SCROLLBACK,
} from "kaval";
import { isInsideFolder, pathAbsenceOf, readProcessesInside } from "kolu-io";
import {
  worktreeCheck,
  worktreeCreate,
  worktreeRemove,
  worktreeRetire,
} from "kolu-git";
import type { Logger } from "pino";
import { createFinishQuiet } from "./activity/finishQuiet.ts";
import { createLiveActivitySource } from "./activity/liveActivity.ts";
import { EMPTY_URGENCY } from "./activity/urgency.ts";
import { startProgramNotificationFeed } from "./activity/programNotifications.ts";
import { createEdgeMemory } from "./attention/edgeMemory.ts";
import {
  agentDistroSettingStore,
  onAgentDistroReport,
  onAgentDistroSettingPush,
  onAgentDistroSettingWrite,
} from "./agentDistro/agentDistro.ts";
import { agentModelLaunch } from "./agentDistro/models.ts";
import { listAgentModels, modelListStream } from "./agentDistro/modelList.ts";
import { agentDistroBake } from "./agentDistro/bake.ts";
import { createEventSeq } from "./attention/eventSeq.ts";
import { createFleetGate, setServingFleetGate } from "./attention/fleetGate.ts";
import { createSettleEvents } from "./attention/settleEvents.ts";
import { createStateWatchHub } from "./attention/stateWatch.ts";
import { stateWatchSource } from "./attention/stateWatchStream.ts";
import { createWatchRegistry } from "./attention/watchRegistry.ts";
import { specOf, watchFilterOf, watchSpecOf } from "./attention/watchSpec.ts";
import { branchCheckoutStream } from "./branchCheckout.ts";
import { branchPrStream } from "./branchPr.ts";
import type {
  EndpointGrid,
  TerminalAttachFrame,
  TerminalEndpoint,
} from "./endpoint.ts";
import { padiFsGitDeps } from "./fsGitDeps.ts";
import {
  HOST_INVENTORY_SAMPLE_INTERVAL_MS,
  samplePadiHostInventory,
} from "./hostInventory.ts";
import {
  MEMORY_SAMPLE_INTERVAL_MS,
  samplePadiMemory,
} from "./memorySampler.ts";
import type { PadiDiagnosticsHandle } from "./diagnostics/index.ts";
import { callScoped } from "./diagnostics/calls.ts";
import {
  newTerminalPolicyStore,
  resolveNewTerminalTheme,
} from "./newTerminalTheme.ts";
import { padiSurfaceCtx } from "./padiSurfaceCtx.ts";
import { readPreview } from "./preview.ts";
import {
  onDaemonStatusChange,
  readDaemonStatus,
  readDaemonStatuses,
} from "./ptyHost/daemonStatus.ts";
import { recycleLocalKaval } from "./ptyHost/restartLocal.ts";
import { pulseSource } from "./pulseSource.ts";
import { renderScreenImage } from "./screenImage.ts";
import { readScreenTail } from "./screenTextTail.ts";
import { cancelPendingAutosave } from "./session/autosaveGate.ts";
import {
  requirePadiActivityFeedStore,
  requirePadiSessionStore,
} from "./session/confStores.ts";
import { resumableTerminalIds } from "./session/resumable.ts";
import {
  forfeitSession,
  importSession,
  restoreSession,
} from "./session/sessionRestore.ts";
import {
  listPadiStateBackups,
  restorePadiStateBackup,
} from "./session/stateBackups.ts";
import {
  getActiveTerminal,
  getTerminal,
  registryMap,
  requireActiveTerminal,
  requireMutableTerminal,
  snapshotFor,
  terminalIds,
  terminalNotFound,
} from "./terminal-registry.ts";
import {
  discardLocalSleeping,
  wakeLocalTerminal,
} from "./terminalEndpoint/local.ts";
import { composePadiTerminal } from "./terminalEndpoint/metadata.ts";
import { resolveTerminalEndpoint } from "./terminalEndpoint/resolve.ts";
import { appendTerminalFile, saveTerminalFile } from "./terminalScratch.ts";
import {
  createTerminal,
  killAllTerminals,
  killTerminal,
  setActiveTerminalId,
  setCanvasLayout,
  setRightPanelState,
  setSubPanelState,
  setTerminalIntent,
  setTerminalParent,
  setTerminalTheme,
  requireAttachableTerminal,
  restartTerminal,
  sleepTerminal,
} from "./terminals.ts";
import { unwrapGit } from "./terminalWorkspace/endpoint.ts";
import { exportTranscriptHtml } from "./transcript/transcript.ts";
import { rejectionFor } from "@kolu/padi-client/upload";

// Baked scrollback-backfill invariant, asserted at daemon startup (fail fast, no
// degrade): a client's own scrollback must hold the ENTIRE reachable history —
// the full mirror plus the bounded attach snapshot — so `prependScrollback`
// never splices past its `CircularList`'s `maxLength` and silently evicts the
// rows it just inserted (the one demonstrated corruption mode). Headroom is a
// build-time fact across three packages that can't share a constant (kaval owns
// the mirror depth, `@kolu/terminal-vocab` the client depth); padi is the one
// daemon that sees both, so it is where the three numbers meet and a violation
// crashes the boot rather than corrupting a terminal in the field.
if (DEFAULT_SCROLLBACK < DEFAULT_MIRROR_SCROLLBACK + SNAPSHOT_SCROLLBACK) {
  throw new Error(
    `scrollback-backfill headroom violated: client DEFAULT_SCROLLBACK (${DEFAULT_SCROLLBACK}) < mirror (${DEFAULT_MIRROR_SCROLLBACK}) + snapshot (${SNAPSHOT_SCROLLBACK}); the client buffer cannot hold the full reachable history`,
  );
}

type PadiDeps = ImplementSurfaceDeps<typeof padiSurface.spec>;

/**
 * Bridge a plain handler body onto the `Effect` channel S2's `ProcedureImpl`
 * requires, with padi's DECLARED errors (`./errors.ts`) routed to the FAILURE
 * channel and everything else left a DEFECT (PLAN D4).
 *
 * ONE bridge rather than thirty-five hand-written `Effect.succeed` /
 * `Effect.promise` wrappers: "which throw is declared and which is a defect" is
 * exactly the rule that rots when it is respelled per member, and this is the
 * one seam every padi procedure crosses. The body may be sync or async — the
 * same latitude the retired oRPC `ProcedureImpl` gave (`O | Promise<O>`) — and
 * it receives the AbortSignal the call's fiber owns, which is how a superseded
 * read (`fs.filePreviewTag`) still aborts mid-flight now that there is no
 * `signal` on the handler options (D10/#18).
 *
 * The body runs LATER, on the fiber, outside whatever async context built the
 * handler. `callScoped` (`diagnostics/calls.ts`) captures the call scope in
 * force NOW, runs the body inside it and marks the Effect, as one act; without
 * the capture every call would report zero time in children.
 */
function handle<A, E>(
  body: (signal: AbortSignal) => A | Promise<A>,
): Effect.Effect<A, E> {
  return callScoped(body, (attempt) =>
    Effect.catch(attempt, (err) =>
      isPadiDeclaredError(err)
        ? Effect.fail(err as E)
        : (Effect.die(err) as Effect.Effect<A, E>),
    ),
  );
}

/** {@link handle}'s twin for a body that is ALREADY an `Effect` — same declared-vs-
 *  defect rule, no Promise in the middle. A handler whose work composes (padi's
 *  own supervisory verbs, now that the endpoint kit is Effect-native) routes here
 *  instead of being flattened into a promise and re-lifted. */
function handleEffect<A, E>(
  body: Effect.Effect<A, unknown>,
): Effect.Effect<A, E> {
  return Effect.catch(body, (err) =>
    isPadiDeclaredError(err)
      ? Effect.fail(err as E)
      : (Effect.die(err) as Effect.Effect<A, E>),
  );
}

/**
 * THE reactor-poll Promise edge for padi's poll cells — one function, named, so
 * the crossing is countable.
 *
 * The reactor's poll dep is `read: () => Promise<T>` BY DESIGN: a poll source
 * owns its own cadence and seed and is deliberately not Effect code (locked
 * decision 1). padi's samplers are Effects now — they compose the supervisor's
 * Effect-native control-core reads — so this is where the two meet. Once, here,
 * rather than once per cell.
 */
function pollRead<A>(program: Effect.Effect<A, unknown>): () => Promise<A> {
  return () => Effect.runPromise(program);
}

/** One subscriber's `terminalAttach` frames: open the terminal's endpoint attach,
 *  emit the mandatory snapshot-first frame (carrying the backfill seed `topLine`
 *  and the reflow generation `reflowEpoch`), then relay its deltas — including the
 *  shipped overflow re-attach (#1591), which arrives as a further `snapshot` frame
 *  through `reattachingDeltas`.
 *
 *  Routed by the terminal's OWN location so a remote tile's attach reaches its
 *  host (a remote endpoint arrives with the cross-host work); local today. The
 *  caller's grid rides through to the host verbatim — it arrives as one
 *  composite, so there is nothing to validate or reassemble here. Note that makes
 *  the attach a WRITE: the host resizes the terminal to it before serializing
 *  (see `PadiTerminalAttachInputSchema`). */
async function* attachFrames(
  id: string,
  resizeTo: EndpointGrid | undefined,
  signal: AbortSignal,
): AsyncGenerator<TerminalAttachFrame> {
  // Restart-aware: an attach landing in the dormant middle of a restart waits
  // for the new PTY instead of being told the terminal is gone.
  const entry = await requireAttachableTerminal(id);
  const { snapshot, topLine, reflowEpoch, grid, deltas } =
    await resolveTerminalEndpoint(entry.meta.location).attach(
      id,
      signal,
      resizeTo,
    );
  // `grid === null` is the attachment that describes no screen — the consumer
  // tore the attach down before kaval answered. Emit no snapshot frame for it:
  // a snapshot states the grid its bytes are laid out at, and there are no
  // bytes. The deltas loop below then ends immediately on the same teardown.
  if (grid !== null) {
    yield { kind: "snapshot", data: snapshot, topLine, reflowEpoch, grid };
  }
  // Deltas and `resized` frames pass through in the order the endpoint produced
  // them — the ordering IS the guarantee a `resized` carries.
  for await (const frame of deltas) yield frame;
}

/** The way OUT of a never-match scope, in the WIRE's own grammar. The
 *  constructor states the invariant ("this watch can never match anything") and
 *  stops there — deliberately, so each face can say the remedy in the grammar
 *  its caller actually types. padi's own two entries are that face here, and
 *  they differ in exactly ONE word: a live stream narrows with `id`, a standing
 *  subscription with `ids`. Written out twice, the two sentences had already
 *  drifted by more than that word. */
const scopeRefused = (message: string, idField: "id" | "ids"): Error =>
  new Error(
    `${message} Omit \`${idField}\` to watch the whole fleet, or drop it from \`ignoreIds\`.`,
  );

/** WHICH TERMINALS THIS HOST HOLDS STAND IN `folder` (a real path) — at it or
 *  anywhere below it, a nested repository included. Every arm, because a
 *  terminal's folder is a fact about its record, not about whether its PTY is
 *  alive: an asleep one keeps the folder it will come back to, and a parked one
 *  (waiting for a restore) names the folder it was in when the reboot killed
 *  it. A new arm of the terminal record fails this switch's type check rather
 *  than silently counting as "not in it". The one answer both removals ask:
 *  the careful `worktreeRetire` and the human `worktreeRemove`. */
function terminalsStandingIn(folder: string): TerminalId[] {
  /** What a spelling of a folder came to, once per record — a fleet holds few
   *  distinct folders, and every arm asks the same question. */
  const seen = new Map<string, "inside" | "outside" | "unknown">();
  const ids: TerminalId[] = [];
  for (const [id, record] of registryMap<PadiTerminal>(composePadiTerminal))
    switch (record.state) {
      case "active":
      case "sleeping":
      case "parked": {
        // COMPARED BY REAL PATH. A sleeping or parked record's `cwd` is the
        // shell's own spelling — a home reached through a link,
        // `/tmp` against a Mac's `/private/tmp` — and it has no program for
        // the process read to catch it, so the record is its only guard. A
        // spelling kolu cannot resolve is counted as inside: unknown keeps
        // the folder.
        let said = seen.get(record.cwd);
        if (said === undefined) {
          const real = realPathOf(record.cwd);
          said =
            real.kind === "gone"
              ? "outside"
              : real.kind === "unknown"
                ? "unknown"
                : isInsideFolder(folder, real.path)
                  ? "inside"
                  : "outside";
          seen.set(record.cwd, said);
        }
        if (said !== "outside") ids.push(id);
        break;
      }
      default:
        record satisfies never;
    }
  return ids;
}

/** A FOLDER'S REAL PATH, or why it cannot be compared: gone (nothing is in
 *  it) or unreadable (kolu must not conclude anything; `words` is what the
 *  OS said). The meaning of the failure is kolu-io's `pathAbsenceOf`, the one
 *  statement of it. */
function realPathOf(
  path: string,
):
  | { readonly kind: "at"; readonly path: string }
  | { readonly kind: "gone" }
  | { readonly kind: "unknown"; readonly words: string } {
  try {
    return { kind: "at", path: realpathSync(path) };
  } catch (error) {
    return pathAbsenceOf(error) === "gone"
      ? { kind: "gone" }
      : {
          kind: "unknown",
          words: error instanceof Error ? error.message : String(error),
        };
  }
}

/** THE ONE RESOLVE STEP both worktree members take, so "unreadable" and "gone"
 *  mean the same thing to the read the dialog asks and to the removal: an
 *  unreadable folder is `GitFailed` with the OS's words (unknown keeps the
 *  worktree), a gone one is said as such, and otherwise the real path — the
 *  folder every later step acts on. */
function worktreeFolderOf(
  worktreeRoot: string,
): { readonly kind: "at"; readonly path: string } | { readonly kind: "gone" } {
  const real = realPathOf(worktreeRoot);
  if (real.kind === "unknown") throw new GitFailed({ detail: real.words });
  return real;
}

/** The DAEMON-LIFETIME teardown for everything `buildPadiSurfaceDeps` stands up
 *  and keeps running past its own return: the finish-quiet tracker (its kaval
 *  activity subscription) and the attention flow (the settle-event source, the
 *  standing subscription registry, and the two sinks wired between them).
 *
 *  ONE handle, because it is one lifetime — a `servePadi` rebuild in tests must
 *  dispose the prior set rather than stack a second one on the same daemon, and
 *  two singletons with two dispose functions guarding the same moment is two
 *  chances to forget one. Nothing READS the pieces through here: every consumer
 *  is a closure inside the same function body, holding the value lexically. */
let disposeStanding: (() => void) | undefined;

/** Assemble the FULL `padiSurface` server deps (minus `channel`). Every member
 *  gets a functional read/procedure/source handler AND a live write path (the padi
 *  ctx `surface.ts` registers drives the collection/cell publishes). The
 *  `previewRealpathGuard` is padi's own re-creation of the server's shipped adapter
 *  (`./preview.ts`), never imported from `packages/server`. */
export function buildPadiSurfaceDeps(deps: {
  endpoint: TerminalEndpoint;
  log: Logger;
  /** padi's boot time (ms epoch) — the SAME `PADI_STARTED_AT` constant
   *  `daemonMain.ts` also hands the control-core `hello` (`buildControlCoreDeps`),
   *  reused here (never re-derived via a fresh `Date.now()`) so the `identity` cell
   *  and `hello` can't drift. */
  startedAt: number;
  /** padi's navigable git commit (`currentPadiCommitHash()`) — the SAME value
   *  `daemonMain.ts` hands `hello`. `""` off-nix; mapped to a DECLARED `null` below
   *  (never re-derived). */
  commit: string;
  /** padi's serialized lifetime (`forever` in production; `boundToPid` under a
   *  test/smoke run) — the SAME projection `daemonMain.ts` hands `daemonMain`,
   *  seeded into the `identity` cell so the readout and the actual policy can't
   *  drift. */
  lifetime: DaemonLifetimeInfo;
  /** padi's resolved state-root — the `hostInventory` poll read resolves the
   *  held-kaval fallback address from it (`samplePadiHostInventory`). */
  stateRoot: string;
  /** padi's diagnostics (`./diagnostics/index.ts`) — times every procedure
   *  call and answers `diagnostics.read`. Started by the daemon boot, which
   *  owns its lifetime. */
  diagnostics: PadiDiagnosticsHandle;
}): PadiDeps {
  const { endpoint, log, startedAt, commit, lifetime, stateRoot, diagnostics } =
    deps;
  // Read the agent-distro bake NOW so a broken one (a half bake, a listing that
  // does not parse) crashes the daemon at boot rather than at the first spawn.
  agentDistroBake();
  const fsGit = padiFsGitDeps(endpoint, log);
  // Dispose the PRIOR daemon-lifetime set (finish tracker + attention flow) so a
  // servePadi test rebuild doesn't stack resubscribe loops or two sets of sinks.
  disposeStanding?.();
  disposeStanding = undefined;
  // EF2 — daemon-lifetime finish tracker + standing kaval activity sub. Dual-edge
  // with terminals via `finish.project` (quiet-exit re-folds without an
  // agent-state change). The same window settles an agent padi is waiting on
  // — `starting`, or `prompted` with no transcript yet: one whose screen went
  // quiet is reported back into ITS terminal's agent detector, which publishes
  // it `fresh` (`TerminalEndpoint.noteScreenSettled`). A terminal gone by then
  // has no detector left to tell.
  const finish = createFinishQuiet({
    log,
    onSettled: (id) => {
      const entry = getActiveTerminal(id);
      if (entry)
        resolveTerminalEndpoint(entry.meta.location).noteScreenSettled(id);
    },
  });

  // SETTLE EVENTS → the standing subscriptions. One event source — "a terminal
  // just started needing someone", derived from the SAME urgency level the Dock
  // and the browser's alerts read — feeding the named, buffered queues an
  // MCP-only supervisor drains. Disposed alongside the finish tracker (one
  // `disposeStanding`) so a servePadi rebuild in tests cannot stack two sets of
  // listeners on one daemon.
  //
  // ONE counter behind both sources. A standing subscription's acknowledgement
  // watermark is a single number, so a settle edge and a state nag have to be
  // stamped from the same sequence or a fresh subscription seeded from one
  // source's watermark would replay (or permanently discard) the other's.
  const watchSeq = createEventSeq();
  // ONE lane-attribution memory behind both sources too. Both fold the same
  // terminals map for the same two fields, and a departed terminal's parent is
  // knowable only from the frame that still had it — so it is remembered once,
  // by the producer below, and read by both.
  const watchEdges = createEdgeMemory();
  // HAS THIS PADI FINISHED ADOPTING, AND WHO IS HERE? The serve-time empty seed
  // is gated on the first half, once, in the `urgency` cell below — see
  // `fleetGate.ts` for what the frame would otherwise cost each consumer — and
  // both halves ride the `roster` cell as ONE value, because the consumer they
  // cost most was across a wire (the Conductor's watch, reading "not listed" as
  // "dead"; #2376) and a projection delivers two members apart. The census is
  // read from the REGISTRY at publish time, which is the authority for which
  // terminals exist. Per-serve rather than module-scoped, so a servePadi
  // rebuild in tests starts unseeded exactly as a fresh daemon does; REGISTERED
  // as the serving gate so the moments that move a roster for real — the boot's
  // endpoint reconcile, the recycle routine, and each terminal registered or
  // dropped — can reach it from the modules they live in.
  const fleetGate = createFleetGate({
    publish: (roster) => {
      padiSurfaceCtx.cells.roster.set(roster);
    },
    census: terminalIds,
  });
  setServingFleetGate(fleetGate);
  const settleEvents = createSettleEvents({
    log,
    seq: watchSeq,
    edges: watchEdges,
  });
  // The agent-STATE watch — `--states`/`--held-for`/`--nag` (a count after the
  // slash caps the last), implemented once and served to both faces: the
  // `watchStates` stream below is `kolu watch`'s subscription, and a
  // `watch.open` that names any of the knobs is an MCP orchestrator's. It
  // reads the adapter's own agent state, never output bytes.
  const stateWatch = createStateWatchHub({
    log,
    seq: watchSeq,
    edges: watchEdges,
  });
  const watchRegistry = createWatchRegistry({
    log,
    // The daemon's CURRENT watch sequence — where a fresh subscription starts
    // acknowledged, and the ceiling an acknowledgement is sanity-checked against
    // (a cursor from a previous padi generation would otherwise set a watermark
    // no future event could climb past).
    daemonSeq: () => watchSeq.last(),
    // The composition root joins the two halves the registry keeps apart: the
    // knobs the caller named, and the scope the SUBSCRIPTION owns. The
    // queue never mints a spec, so the state watch's scoping is the only
    // scoping there is for a state feed.
    subscribeStates: (filter, scope, emit, seed) =>
      stateWatch.subscribe(specOf(filter, scope), emit, seed),
  });
  const unsubscribeSettle = settleEvents.onFrame((events) =>
    watchRegistry.acceptSettle(events),
  );
  // Program notifications — a program's bell or OSC 9 / 99 / 777 message, kept
  // per terminal for the `programNotifications` cell. Daemon-lifetime kaval
  // subscriptions, stopped with the rest of the standing set.
  const stopProgramNotifications = startProgramNotificationFeed(log);
  disposeStanding = () => {
    // The serving gate goes with the serve it belongs to: a rebuilt padi
    // surface must not have a dead gate publishing through its ctx.
    setServingFleetGate(null);
    fleetGate.dispose();
    unsubscribeSettle();
    watchRegistry.dispose();
    stateWatch.dispose();
    settleEvents.dispose();
    watchEdges.dispose();
    finish.dispose();
    stopProgramNotifications();
  };

  // The padi memory / host-inventory poll cells fire on their fixed cadence AND the
  // moment a daemon's status changes — so a fresh daemon's readout reflects its
  // kaval the INSTANT it connects. A poll cell's connect fires at SERVE time, BEFORE
  // the endpoint boots + spawns the kaval, so the interval alone would leave the
  // first authoritative frame stale-but-valid (kaval `absent` / a host inventory
  // without the just-spawned kaval) standing for a full cadence. Fusing an immediate
  // re-sample onto the daemon-status change (available at serve time — unlike
  // kolu-server's late `padiSession`, which is why that sampler defers to #1831)
  // closes that startup window: the readout re-reads on connect, not one tick later.
  // The fuse itself is the reactor's `everyMsOr(ms, subscribe)` (SR8.c graduated the
  // once-duplicated app-local twins into `@kolu/surface`); here the change signal is
  // `onDaemonStatusChange`.

  // The kaval THIS padi would spawn — its OWN baked identity (a build constant,
  // read from kaval's `currentPtyHostIdentity`). Mirrors the guard the server's
  // retired surface-app buildInfo axis used: off-nix the id is "" (no baked
  // identity), so omit `expectedKaval` then and the client's currency nudge stays
  // silent. Seeded once at boot into a read-only cell — a build constant never
  // changes at runtime, so there is no write-trigger (unlike urgency).
  const identity = currentPtyHostIdentity();
  // SPREAD, never `expectedKaval: … : undefined` (#17): the field is
  // `Schema.optionalKey`, so an ABSENT key is accepted and a present-but-
  // `undefined` one is REJECTED — where zod's `.optional()` took either. The
  // off-nix case (`staleKey === ""`) is the ORDINARY one for any run outside a
  // nix build, and this value is seeded into the `status` cell, whose every
  // subscribe ENCODES it — so spelling the `undefined` broke the cell for every
  // from-source server, not an edge case.
  const status: PadiStatus = {
    ...(identity.staleKey ? { expectedKaval: identity } : {}),
  };
  // padi's OWN identity (distinct from the kaval `identity` above) — the per-host
  // `identity` cell twin of the control-core `hello`. `commit` is a DECLARED value:
  // `""` off-nix maps to `null` ("padi declares: no commit"), never left as an
  // empty string a render site would have to re-interpret. Built once, here, from
  // the SAME `startedAt`/`commit` this function's caller already reads for `hello`
  // — a build/boot constant, so no write-trigger (like `status` above).
  const padiIdentity: PadiIdentity = {
    commit: commit || null,
    surfaceVersion: PADI_SURFACE_VERSION,
    startedAt,
    lifetime,
  };

  return {
    cells: {
      // Read-only version handshake — same shape as terminalWorkspace's version
      // cell.
      version: { store: inMemoryStore(DEFAULT_PADI_VERSION) },
      // Read-only per-host identity — padi's own build commit/surfaceVersion/boot
      // time, the `hello` twin every `padiMap` entry can read directly (see
      // `PadiIdentitySchema`'s doc comment in `surface.ts`).
      identity: { store: inMemoryStore(padiIdentity) },
      // Read-only: WHETHER THE ROSTER IS EVIDENCE. Written only by the roster
      // gate above, which is the same fact the attention folds gate their
      // serve-time empty seed on — one fact, one writer, so the wire and padi's
      // own consumers cannot hold two opinions. `settling` until the boot's
      // endpoint reconcile (or a recycle's re-park) says otherwise.
      roster: { store: inMemoryStore(DEFAULT_PADI_ROSTER) },
      // Read-only build-currency axis — the expected-kaval identity, a build
      // constant seeded once at boot (the client's kaval-update nudge — the
      // amber pip + tooltip, via `kavalStale` — reads it against the connected
      // daemon's reported `daemonStatus.identity`).
      status: { store: inMemoryStore(status) },
      // The resolved new-terminal theme policy the binding kolu-server pushes.
      // The SAME module store `resolveNewTerminalTheme` reads — that identity is
      // what makes `lifecycle.create` resolve against the wire-written authority.
      newTerminalPolicy: { store: newTerminalPolicyStore },
      // The Agents setting the binding kolu-server pushes. The SAME module store
      // the spawn path resolves against (`newTerminalLayer`); `onWrite`
      // publishes the host status for it. Only for a CHANGED value — the spec's
      // `equals` drops a reconnect's identical re-push. `onMutate` hears EVERY
      // push, that one included: the fact that the binder has told this
      // process the setting at all, which a restore kolu starts by itself waits
      // for.
      agentDistro: {
        store: agentDistroSettingStore,
        onMutate: onAgentDistroSettingPush,
        onWrite: onAgentDistroSettingWrite,
      },
      // Read-only: written only by the agent-distro module. `off` until the
      // binder's first push says otherwise.
      agentDistroStatus: {
        store: inMemoryStore(DEFAULT_AGENT_DISTRO_STATUS),
      },
      // Read-only: written only by the agent-distro module, from the files on
      // the host — at boot, at every delivery report, and when the setting
      // changes.
      agentDistroReceipt: {
        store: inMemoryStore(EMPTY_AGENT_DISTRO_RECEIPT),
      },
      // Every TCP listener on THIS padi's host — written by the port sampler (the
      // same pass that feeds each terminal's `ports`), read by the printed-URL
      // card, the Ports section's "elsewhere on this host" group, and kolu-server's
      // forward reaper. In-memory: a reading is re-derived within a pass of boot.
      hostListeners: { store: inMemoryStore(UNKNOWN_HOST_LISTENERS) },
      // The latest program notification of each terminal running no agent —
      // written only by the program-notification feed above. In-memory: a
      // notification is a moment, and a restarted padi has missed none it
      // could still ring for.
      programNotifications: {
        store: inMemoryStore<readonly PadiProgramNotification[]>([]),
      },
      // The running kaval + padi daemons on THIS padi's host — the "Running daemons"
      // leak diagnostic. A DERIVED member fed by a POLL source: `samplePadiHostInventory`
      // scans the host (reading padi's serve socket from the module global set at boot),
      // and the reactor owns the T+0 seed (from the spec default until it lands), the
      // non-overlap guard, and later-read log-skip-continue that the hand-rolled
      // `startPadiHostInventorySampler` used to spell. `install` owns just the coarse
      // 10s unref'd cadence (a live diagnostic never holds the process open).
      hostInventory: derived.cell(
        source({
          label: "hostInventory",
          read: pollRead(samplePadiHostInventory(stateRoot)),
          install: everyMsOr(
            HOST_INVENTORY_SAMPLE_INTERVAL_MS,
            onDaemonStatusChange,
          ),
        }),
      ),
      // Live process-memory readout (padi's OWN RSS + its kaval's) — a DERIVED
      // member fed by a POLL source: `samplePadiMemory` is the read, and the
      // reactor owns the T+0 seed (seeded from the spec default until it lands),
      // the non-overlap guard, and later-read log-skip-continue that the
      // hand-rolled `startPadiMemorySampler` used to spell. `install` owns just the
      // cadence: a 5s `unref`'d interval (a live metric never holds the process
      // open). The graph is the one writer — no ctx `.set`, no store/equals here.
      processMemory: derived.cell(
        source({
          label: "processMemory",
          read: pollRead(samplePadiMemory),
          install: everyMsOr(MEMORY_SAMPLE_INTERVAL_MS, onDaemonStatusChange),
        }),
      ),
      // A DERIVED member — finish.project owns track + enter/leave-waiting sync +
      // pure recomputeUrgency so call sites cannot drift. Dual-edged on terminals
      // and the finish generation (quiet-exit promote re-folds without an
      // agent-state change). Spec `equals` (`urgencyEqual`) is the ONE wire
      // dedup point. No `store`/`equals` here — the graph is the one writer.
      urgency: derived.cell(($) => {
        const terminals = $.terminals();
        // THE FRAMES NOBODY HAS LOOKED AT, gated ONCE at the only thing that
        // produces them. This cell runs at serve time, BEFORE the endpoint has
        // booted and adopted kaval's terminals, so its first frame is an
        // information-free empty registry; and right after adoption it lists
        // every survivor with no agent read yet. Every consumer downstream
        // treats a frame as evidence. The gate (and the half that is easy to
        // lose — it OPENS once and stays open, so a later empty fleet is a real
        // "everything exited") is `fleetGate.ts`, where it is pinned. The frame
        // stops HERE, and everything downstream may trust what it is fed; the
        // wire is told it is not evidence (`settled: false`). `admit` also
        // reads the gate's own generation, so the fold re-runs when the last
        // survivor is read even if that read changed no record.
        if (!fleetGate.admit(terminals)) {
          return EMPTY_URGENCY;
        }
        const next = finish.project(terminals);
        // The settle EDGE, taken where the LEVEL is computed — one fold, one
        // arrival time, so a supervisor's nudge and the Dock's paint can never
        // describe different worlds. Observing from inside a derivation is the
        // latitude the reactor's DUAL EDGE note already grants this exact cell
        // (`finish.project` writes the episode map and bumps its generation
        // here), and it is safe for a second reason of its own: the transition is
        // computed against the PREVIOUS frame, so a redundant recompute yields no
        // candidates and emits nothing.
        // The lane attribution of this frame, remembered ONCE, before either
        // source reads it — including the terminals that just left, whose
        // records are already gone.
        watchEdges.observe(terminals);
        settleEvents.observe(next, terminals);
        // The agent-state LEVEL, taken from the same fold for the same reason:
        // one observation, one arrival time. It reads the terminals collection
        // rather than the urgency projection because it reports the agent's own
        // bucket (`waiting` the moment the adapter says so), not the EF2
        // byte-quiet verdict layered on top — that conjunction is what
        // `--held-for` replaces with an honest clock.
        stateWatch.observe(terminals);
        return next;
      }),
      // The saved session — backed by padi's OWN state-root Conf, set by padi's
      // daemonMain at boot (`setPadiSessionStore`, see `confStores.ts`), read here
      // via `requirePadiSessionStore`. The
      // `get` reads that store DIRECTLY and normalizes an empty-terminals blob to
      // `null` (the legacy "nothing to restore" invariant) INLINE — it must NOT
      // delegate to `getSavedSession`, which reads THIS cell (via
      // `padiSurfaceCtx.cells.session.get`): a `get: () => getSavedSession()` is
      // mutually recursive and blows the stack at boot (the first `getSavedSession`
      // is padi's boot reconcile / `parkSavedSession`). The `equals` content-dedup
      // and the `onWrite` autosave-cancel travel WITH the writer — the surface cell
      // otherwise publishes a fresh reference on every byte-identical re-save (which
      // detaches the restore button mid-frame), and every write must cancel any
      // pending `saveSession([])` autosave a stale `terminals:dirty` armed
      // (including the e2e `test__set`, which bypasses the named `setSavedSession`).
      session: {
        store: {
          get: () => {
            const s = requirePadiSessionStore().get();
            if (!s || s.terminals.length === 0) return null;
            // Host stamps the resumable set on every serve — the client renders
            // this list and may only subtract (opt-out); it never constructs it.
            return {
              ...s,
              resumableIds: resumableTerminalIds(s.terminals),
            };
          },
          set: (v) => {
            if (v === null) {
              requirePadiSessionStore().set(null);
              return;
            }
            // Stamp on the same object the cell bus will publish (applyAndPublish
            // publishes `next`, not a post-set get) so every wire push carries
            // host-owned membership. Persist only the disk shape — resumableIds
            // is wire-only and recomputed on every get.
            //
            // A DECODED value is `readonly`, and rebuilding is not an option here:
            // the cell bus publishes the very object it was handed, so a copy would
            // carry the stamp while the wire pushed the unstamped original. The
            // write is narrowed to the ONE wire-only field this seam owns.
            (v as { resumableIds?: readonly string[] }).resumableIds =
              resumableTerminalIds(v.terminals);
            requirePadiSessionStore().set({
              terminals: v.terminals,
              activeTerminalId: v.activeTerminalId,
              savedAt: v.savedAt,
            });
          },
        },
        // Compare disk shape only — `get()` always stamps `resumableIds`, while
        // writers often pass the conf blob without it. Equality must not treat
        // stamp presence as a content change (would defeat byte-identical dedup
        // and remount the restore card on every re-save).
        equals: (a, b) => {
          const disk = (s: typeof a) => {
            if (s === null) return null;
            const { resumableIds: _drop, ...rest } = s;
            return rest;
          };
          return JSON.stringify(disk(a)) === JSON.stringify(disk(b));
        },
        onWrite: () => cancelPendingAutosave(),
      },
      // The activity feed — backed by padi's OWN state-root Conf, set by padi's
      // daemonMain at boot (`setPadiActivityFeedStore`, see `confStores.ts`).
      // A thin lazy wrapper (not the bare store) because the store is injected
      // AFTER this deps object is built (padi's boot order), so calling
      // `requirePadiActivityFeedStore()` eagerly here would read before the set.
      activityFeed: {
        store: {
          get: () => requirePadiActivityFeedStore().get(),
          set: (v) => requirePadiActivityFeedStore().set(v),
        },
      },
    },

    collections: {
      // The composed terminal record — `authored ⋈ snapshot` folded SERVER-side
      // into one record (the client reads it directly, no reader-join). The registry
      // IS the store, so `upsert`/`remove` are no-ops here; the metadata seam
      // (`terminalEndpoint/metadata.ts`) drives the live fan-out through the padi
      // ctx, and this collection's keys stream is the client's terminal list.
      terminals: {
        readAll: () => registryMap<PadiTerminal>(composePadiTerminal),
        readOne: (key) => {
          const entry = getTerminal(key);
          return entry ? composePadiTerminal(entry) : undefined;
        },
        upsert: () => {},
        remove: () => {},
        // The derived `urgency` cell folds `$.terminals()` on the ~150 ms agent
        // firehose; a plain `readAll()` sibling read would re-compose ALL M
        // terminals (`registryMap(composePadiTerminal)`) per poke = O(M²)
        // composes/cycle (SR7's regression). Opt into the materialized view so
        // the fold reads a per-key cache updated by these publish seams — O(M).
        // SAFE here because EVERY terminals change flows through this collection's
        // ctx `upsert`/`remove` (metadata.ts's `publishComposedTerminal` and
        // `dropSnapshot` are the sole writers; the registry is the store, so
        // `upsert`/`remove` above are no-ops and the composed value the seams pass
        // is the view's single write path).
        materializeSiblingView: true,
      },

      // Per-host kaval status — backed by padi's own `readDaemonStatuses` /
      // `readDaemonStatus` (`./ptyHost/daemonStatus.ts`, the source of truth); the
      // store is the authority, so upsert/remove are no-ops.
      daemonStatus: {
        readAll: () => readDaemonStatuses(),
        readOne: (key) => readDaemonStatus(key),
        upsert: () => {},
        remove: () => {},
      },
    },

    streams: {
      // LIVE (W2.3) — the set of terminals producing output right now. The source
      // folds kaval's host-global, resize-excluded meaningful-output edge (kaval
      // contract 5.3) through the shared tracker's live-dot window into a live set;
      // a single kaval subscription per watcher (re-subscribed across a daemon
      // recycle), no per-terminal byte taps (see `createLiveActivitySource`). The
      // client's per-tile green dot now MIRRORS this member off
      // `padiSurface.streams.activity` — it no longer derives from its own
      // `terminalAttach` bytes. The fs/git change-pulses are pure reuse of
      // `padiFsGitDeps(...).streams`.
      activity: createLiveActivitySource(log),
      // The standing-subscription doorbell — pulse-then-requery, the same shape
      // as the fs/git change pulses. It carries only a counter: the buffer behind
      // `watch.drain` is the authority, so a pulse lost to a dropped stream costs
      // the caller a wait, never an event.
      watchPulse: {
        source: (input: { name: string }) =>
          pulseSource(
            (onEvent) => watchRegistry.onPulse(input.name, onEvent),
            log,
            `watchPulse[${input.name}]`,
          ),
      },
      // The live agent-state feed — the same engine a filtered `watch.open`
      // rides, minus the queue. A socket-holding face needs no buffer: the
      // subscription IS the delivery, and its first frame is the snapshot.
      watchStates: {
        source: (input: PadiWatchStatesInput) => {
          // The never-match scope is refused HERE, at the entry that owns the
          // sentence — `watchSpecOf` hands the refusal back as a value, so the
          // stream edge is the one place a throw happens.
          const spec = watchSpecOf(input);
          if (spec.kind === "error") throw scopeRefused(spec.message, "id");
          return stateWatchSource(stateWatch, spec.value, log);
        },
      },
      ...fsGit.streams,
      // THE PULL REQUEST OF A BRANCH (7.4) — a watcher on the same shared
      // lookups the per-terminal PR sensor uses (`./prLookups.ts`), asked
      // about a repository and a branch instead of about a terminal, or about
      // one pull request by number for a work that already holds one. A work
      // and a terminal on one branch share a line. See `./branchPr.ts` for why
      // a branch needs a door of its own.
      pullRequest: {
        source: ({ repoPath, ask }) => branchPrStream({ repoPath, ask }, log),
      },
      // WHERE A BRANCH IS CHECKED OUT (7.13) — git's answer for a repository
      // and a branch, followed as worktrees come and go and checkouts switch.
      // How a Conductor work learns its folder by its own key: see
      // `./branchCheckout.ts`.
      branchCheckout: {
        source: ({ repoPath, branch }) =>
          branchCheckoutStream({ repoPath, branch }, log),
      },
      // THE SETUP FORM'S MODEL LIST (7.18) — remembered per harness, folder
      // and layer, shown at once and checked again on every open. See
      // `./agentDistro/modelList.ts`.
      agentDistroModelList: {
        source: ({ harness, cwd }) => modelListStream({ harness, cwd }),
      },
      // The per-subscriber terminal byte stream — snapshot-first frame, then
      // live output, with the shipped overflow re-attach (#1591) riding on
      // through `reattachingDeltas`. Routed by the terminal's OWN location so a
      // remote tile's attach reaches its host (a remote endpoint arrives with the
      // cross-host work); local today.
      terminalAttach: {
        // A member `source` is Effect-native now (S2): it returns a `Stream`, and
        // interruption of the subscribing fiber is the unsubscribe. The producer
        // underneath is still AbortSignal-shaped (the endpoint's `attach` opens a
        // kaval subscription it must be told to release), so it crosses at the
        // framework's ONE producer-edge bridge rather than by threading a signal
        // back through a handler option that no longer exists (D10/#18).
        source: ({ id, resizeTo }) =>
          streamFromAbortableSource((signal) =>
            attachFrames(id, resizeTo, signal),
          ),
      },
    },

    events: {
      // Terminal process exited — single-yield-then-close, validating existence
      // at subscribe time so a stale-session re-subscribe swallows the typed
      // NOT_FOUND. The SOLE `terminalExit` generator now: koluSurface's duplicate
      // copy was deleted (W1 padi seam), so `local.ts`'s exit publish targets
      // padi's ctx and the client reads `padi.events.terminalExit`.
      //
      // `terminalNotFound` here is an UNDECLARED failure ⇒ a DEFECT: an
      // `EventSpec` carries no error channel to declare it on. Deliberate, and
      // documented in `errors.ts` — do not try to declare it.
      terminalExit: {
        source: (input, { bus }) =>
          streamFromAbortableSource((signal) =>
            (async function* exitFrames(): AsyncGenerator<number> {
              if (!getTerminal(input.id)) throw terminalNotFound(input.id);
              for await (const exitCode of bus.subscribe(signal)) {
                yield exitCode;
                return;
              }
            })(),
          ),
      },
    },

    // Every leaf is timed under its dotted path (`diagnostics/calls.ts`).
    procedures: diagnostics.timeProcedures({
      // Standing settle-event subscriptions. All three verbs are INSTANT — the
      // waiting happens on the caller's side, parked on `watchPulse`, so no
      // handler is held open for the minutes or hours a supervisor may idle
      // between a worker's turns.
      watch: {
        open: ({ input }) =>
          handle(() => {
            // `open` answers `reattached` itself — the registry is the only thing
            // that can know it without a race, and it seeds a fresh
            // subscription's watermark from the `daemonSeq` it was built with.
            // `watchFilterOf` returns a filter only when the caller named one of
            // the knobs — the presence of a knob IS the choice of source,
            // so there is no mode flag here to contradict them. A refusal it
            // hands BACK is turned into this entry's throw here — same shape
            // as the scope's below.
            const filter = watchFilterOf(input);
            if (filter.kind === "error") {
              throw new Error(
                `standing subscription "${input.name}": ${filter.message}`,
              );
            }
            const filterValue = filter.value;
            // The scope is built ONCE, by the only constructor there is, and a
            // never-match one is refused here — where the subscription's NAME is
            // in hand to say which one. The registry is a queue and never mints
            // one, so there is no second policy to disagree with this.
            const scope = watchScopeOf({
              ...(input.ids === undefined ? {} : { ids: input.ids }),
              ...(input.ignoreIds === undefined
                ? {}
                : { mute: input.ignoreIds }),
            });
            if (scope.kind === "error") {
              // The NAME is prefixed here and only here: this is the entry that
              // has one in hand, and a caller with several standing
              // subscriptions must be told which one it just refused.
              const refused = scopeRefused(scope.message, "ids");
              throw new Error(
                `standing subscription "${input.name}": ${refused.message}`,
              );
            }
            const { sub, reattached } = watchRegistry.open(input.name, {
              scope: scope.value,
              ...(filterValue === undefined ? {} : { filter: filterValue }),
            });
            log.info(
              {
                name: input.name,
                reattached,
                scope: input.ids === undefined ? "all" : input.ids.length,
                // The filter IS the knobs, so it is spread rather than
                // re-listed — a knob is logged by existing. `states` is a Set,
                // which a log serializer renders as `{}`, so that one field is
                // spelled as the array it is on the wire.
                ...(filterValue === undefined
                  ? {}
                  : { ...filterValue, states: [...filterValue.states] }),
              },
              reattached
                ? "watch subscription re-attached"
                : "watch subscription opened",
            );
            return {
              name: sub.name,
              acknowledged: sub.acknowledged,
              reattached,
            };
          }),
        drain: ({ input }) =>
          handle(() => watchRegistry.drain(input.name, input.after)),
        close: ({ input }) =>
          handle(() => {
            watchRegistry.close(input.name);
            return {};
          }),
      },
      lifecycle: {
        create: ({ input }) =>
          handle(() => {
            // The caller STATED where this terminal goes (`placement`) — the
            // schema refused the request otherwise, so there is nothing to
            // default here and no `undefined` arm to read. A sub-terminal must
            // hang off a LIVE parent (F3) — the same
            // live-PTY narrow every per-terminal handler uses. `PadiCreateInput`
            // omits the memory facts: a fresh terminal seeds `lastActivityAt: null`
            // and `promptedAt: null` (via `createAuthoredActive` → `seedMemory`), and
            // the fold stamps them later — the client can't supply them. (Only
            // `session.restore` threads saved ones through, via `respawnActive`, not
            // this path.)
            if (input.placement.kind === "child-of")
              requireActiveTerminal(input.placement.parentId);
            const info = createTerminal(input.placement, input.cwd, {
              // An explicit theme always wins; absent one, the pushed policy
              // decides — HERE, so the MCP and CLI faces obey the user's
              // new-terminal theme setting exactly as the browser does (#2045).
              // A SPLIT gets no policy theme at all: it renders inside its parent
              // tile with the PARENT's theme, so a tint picked for it would be
              // invisible — and would then pollute the shuffle peer set with a
              // colour nobody can see.
              themeName:
                input.themeName ??
                (input.placement.kind === "toplevel"
                  ? resolveNewTerminalTheme()
                  : undefined),
              canvasLayout: input.canvasLayout,
              subPanel: input.subPanel,
              rightPanel: input.rightPanel,
              intent: input.intent,
            });
            // Creating a fresh terminal DOES NOT forfeit the restore: the parked
            // entries (and the saved session on disk they stand for) survive, so the
            // restore stays offered — a user who reaches for a new terminal has not
            // decided to throw their previous session away. Forfeit is now the
            // EXPLICIT `session.forfeit` act (discard parked + clear the blob together).
            // The old create-time `discardAllLocalParked()` traded a cosmetic parked
            // leak for silent data loss: with parked records invisible to
            // `snapshotSession`, a create then a close shrank the blob to nothing (PATH
            // B). `session.restore` still takes the OTHER path — it flips each parked
            // entry to active in place, never reaching here.
            return info;
          }),
        kill: ({ input }) =>
          handle(async () => {
            const info = await killTerminal(input.id);
            if (!info) throw terminalNotFound(input.id);
            return info;
          }),
        killAll: () => handle(() => killAllTerminals()),
        sleep: ({ input }) =>
          handle(() => {
            log.info({ terminal: input.id }, "sleep");
            return sleepTerminal(input.id);
          }),
        wake: ({ input }) =>
          handle(async () => {
            log.info({ terminal: input.id }, "wake");
            // AWAITED: the family walk waits for each member's PTY before the
            // next one spawns, so one wake answers only once the family is up.
            const info = await wakeLocalTerminal(input.id);
            if (!info) throw terminalNotFound(input.id);
            return info;
          }),
        restart: ({ input }) =>
          handle(async () => {
            log.info({ terminal: input.id }, "restart");
            const restarted = await restartTerminal(input.id);
            if (!restarted) throw terminalNotFound(input.id);
            // What padi DID, off its record: the agents the new PTY got, and
            // whether the conversation was resumed on them.
            const meta = getTerminal(input.id)?.meta;
            const agents = meta?.state === "active" ? meta.agents : undefined;
            return {
              ...restarted.info,
              ...(agents === undefined ? {} : { agents }),
              resumed: restarted.resumed,
            };
          }),
        discardSleeping: ({ input }) =>
          handle(() => {
            log.info({ terminal: input.id }, "discard sleeping");
            // A REFUSAL (a mixed family — a dormant parent with a live split) is
            // a failure, never a silent success: the client's success path evicts
            // the dormant parent AND that live split locally while the server
            // keeps the split running (the F4 desync). "Nothing to do" — an
            // already-gone or already-awake id — stays the idempotent no-op a
            // repeated discard and a two-client race rely on.
            if (discardLocalSleeping(input.id) === "refused")
              throw terminalNotFound(input.id);
          }),
        // Fire-and-forget stream ops: a resize/keystroke landing just after a
        // kill is an EXPECTED race, so quiet-drop via `getActiveTerminal`
        // (#1628) rather than throwing NOT_FOUND.
        // AWAITED, unlike `sendInput` below: the quiet-drop on a killed terminal
        // stays (that race is expected), but once a live terminal HAS been
        // found, whether the host accepted the new grid is the caller's business
        // — a client told "resized" while the PTY kept its old size would render
        // against a size nothing has, silently.
        resize: ({ input }) =>
          handle(async () => {
            const entry = getActiveTerminal(input.id);
            if (!entry) return;
            await entry.handle.resize(input.cols, input.rows);
            // The resize LANDED — publish the new grid onto the record. The
            // other attached clients cannot see it any other way: a resize
            // reflows the mirror they share but sends them no frame, so
            // without this a second viewer keeps rendering deltas laid out for
            // a grid it never learned about (`TerminalEndpoint.noteGrid`).
            resolveTerminalEndpoint(entry.meta.location).noteGrid(input.id, {
              cols: input.cols,
              rows: input.rows,
            });
          }),
        sendInput: ({ input }) =>
          handle(() => {
            getActiveTerminal(input.id)?.handle.write(input.data);
          }),
        // The "Restart kaval" button — force-recycle THIS host's kaval daemon,
        // preserving the session (B3.2). padi's INTERNAL supervisory op: capture →
        // drain → recycle (kill + spawn fresh) → park, all via `recycleLocalKaval`
        // (the soul) through the endpoint's coalescing emit-guard. PADI STAYS UP —
        // this is the `adopt-or-ensure` recycle arm, never a padi restart (that is
        // the separate `control.drain` upgrade path). Resolves once the fresh kaval
        // is connected; a failure rejects with the captured session safe on disk.
        //
        // `recycleLocalKaval` is THE routine, shared verbatim with the steady-state
        // supervisor (#2101 N1) — the button is now the manual trigger of the same
        // machinery, not a second copy of it. What stays HERE is the only thing that
        // is about this being an RPC: retyping a contract skew as a declared wire
        // error.
        recycleKaval: () =>
          handleEffect(
            Effect.gen(function* () {
              yield* Effect.catch(recycleLocalKaval("Restart kaval"), (err) => {
                // A contract skew is the ONE failure this handler can translate — it
                // is the knowing endpoint (the same precedent as `unwrapGit`'s
                // `FILE_GONE` → `NOT_FOUND` mapping: the layer that knows what an
                // error means must retype it, not leave it to flatten downstream): a
                // plain rethrow would be flattened to INTERNAL_SERVER_ERROR by oRPC
                // and the user would read an opaque toast (the field failure,
                // bug-remote-kaval-contract-skew defect A). Refuse via the DECLARED
                // error constructor (SK6) — versions as typed data, `defined: true`
                // on the wire — one recycle attempt was the diagnosis; padi is not
                // the actor that can fix a skew (only the binder's reprovision is).
                if (isContractSkewError(err)) {
                  return Effect.fail(
                    new KavalContractSkew({
                      daemonVersion: err.daemonVersion,
                      requiredVersion: err.requiredVersion,
                    }),
                  );
                }
                // The restart's refusal is already the declared `KavalNotReplaced`
                // — `restartLocalDaemon` sets it where it knows what happened to
                // the terminals — so it passes through as typed data, like the
                // skew's.
                return Effect.fail(err);
              });
            }),
          ),
      },

      chrome: {
        setTheme: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            log.info(
              { terminal: input.id, theme: input.themeName },
              "set theme",
            );
            setTerminalTheme(input.id, input.themeName);
          }),
        setIntent: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            log.info(
              { terminal: input.id, intentLength: input.intent.length },
              "set intent",
            );
            setTerminalIntent(input.id, input.intent);
          }),
        setParent: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            log.info(
              { terminal: input.id, parent: input.parentId },
              "set terminal parent",
            );
            setTerminalParent(input.id, input.parentId);
          }),
        setActive: ({ input }) =>
          handle(() => {
            setActiveTerminalId(input.id);
          }),
        setCanvasLayout: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            setCanvasLayout(input.id, input.layout);
          }),
        setSubPanel: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            setSubPanelState(input.id, {
              collapsed: input.collapsed,
              panelSize: input.panelSize,
            });
          }),
        setRightPanel: ({ input }) =>
          handle(() => {
            requireMutableTerminal(input.id);
            const { id: _id, ...state } = input;
            setRightPanelState(input.id, state);
          }),
      },

      screen: {
        state: ({ input }) =>
          handle(() => requireActiveTerminal(input.id).handle.getScreenState()),
        text: ({ input }) =>
          handle(() => {
            const entry = requireActiveTerminal(input.id);
            const { tail } = input;
            if (tail === undefined) {
              return entry.handle.getScreenText(input.startLine, input.endLine);
            }
            // The window's slack is the grid's height — the most blank viewport
            // there can be below the cursor. A terminal no viewer has sized yet
            // has no grid on its record; it then starts at N and widens, which
            // costs reads, never the answer (see `readScreenTail`).
            return readScreenTail(
              (window) =>
                entry.handle.getScreenText(undefined, undefined, window),
              tail,
              entry.snapshot.grid?.rows ?? 0,
            );
          }),
        history: ({ input }) =>
          handle(() =>
            requireActiveTerminal(input.id).handle.getHistory(
              input.before,
              input.max,
              input.epoch,
              input.hyperlinks,
            ),
          ),
        image: ({ input }) =>
          handle(async () => {
            const entry = requireActiveTerminal(input.id);
            // The cells come from kaval RAW — "palette 4", not a colour. This
            // is the hop that knows which theme this terminal wears, so it is
            // the hop that resolves them.
            // The one place the wire input becomes a bound: an absent `lines`
            // means the viewport, and it is said HERE rather than carried down
            // as an absence every layer has to re-read.
            const grid = await entry.handle.getScreenCells(
              input.lines === undefined
                ? { kind: "viewport" }
                : { kind: "tail", lines: input.lines },
            );
            return renderScreenImage({
              grid,
              themeName: entry.meta.themeName,
              label: terminalCaption(entry.snapshot),
            });
          }),
      },

      // fs reads off the SAME shared endpoint `serveFsGit` wraps (its procedure
      // objects carry terminalWorkspace's ctx type, which padi's ctx can't
      // satisfy, so declare the handlers here against padi's ctx — the endpoint
      // methods are the reused source of truth). `readFile` is TEXT-only (binary
      // goes through `preview.read`).
      fs: {
        listAll: ({ input }) =>
          handle(() => endpoint.fs.listAll(input.repoPath)),
        listIgnored: ({ input }) =>
          handle(() => endpoint.fs.listIgnored(input.repoPath)),
        // Delete-while-viewing — a file deleted under an open preview, a build
        // output `just clean`ed under an open row — must reach the client as a
        // TYPED `NOT_FOUND`, because that is the one status
        // `BrowseFileDispatcher` swallows (matching the old value stream, which
        // simply stopped yielding). None of these three needs a wrapper to get
        // it: each kolu-git read returns the structural `FILE_GONE` member and
        // `unwrapGit` maps it, so the classification is already settled by the
        // time it reaches here. `endpoint.test.ts` pins that for all three.
        listDirectory: ({ input }) =>
          handle(() =>
            endpoint.fs.listDirectory(input.repoPath, input.dirPath),
          ),
        readFile: ({ input }) =>
          handle(() => endpoint.fs.readFile(input.repoPath, input.filePath)),
        // The call's own AbortSignal is threaded so a superseded preview query
        // (input changed, or a fresh file-change pulse re-fired) aborts the
        // whole-file hash mid-read instead of running to completion — the cost is
        // real on a multi-GB video where the read runs for seconds. There is no
        // `signal` handler option any more (D10/#18); the signal `handle` passes
        // is the one the call's FIBER owns, so an interrupted call — the Effect
        // successor of a cancelled request — still aborts the read.
        filePreviewTag: ({ input }) =>
          handle((signal) =>
            endpoint.fs.filePreviewTag(input.repoPath, input.filePath, signal),
          ),
      },

      // git reads off the same shared endpoint; the worktree MUTATIONS are
      // padi's own (not in serveFsGit), composed beside the reads.
      git: {
        getStatus: ({ input }) =>
          handle(() => endpoint.git.getStatus(input.repoPath, input.mode)),
        getDiff: ({ input }) =>
          handle(() =>
            endpoint.git.getDiff(
              input.repoPath,
              input.filePath,
              input.mode,
              input.oldPath,
            ),
          ),
        worktreeCreate: ({ input }) =>
          handle(async () => {
            log.info(
              { repo: input.repoPath, name: input.name },
              "worktree create",
            );
            const result = unwrapGit(
              await worktreeCreate(input.repoPath, input.name, log),
            );
            log.info(
              {
                repo: input.repoPath,
                path: result.path,
                branch: result.branch,
              },
              "worktree created",
            );
            return result;
          }),
        // THE HUMAN REMOVAL, forced — a person chose it in the close dialog.
        // The host still refuses by itself while any terminal it holds stands
        // in the worktree: the dialog's answer is a moment old, and any
        // caller can reach this. The folder is resolved ONCE and git is handed
        // exactly the real path that was checked, never the caller's spelling
        // (git matches a relative name by the tail of a worktree's path). A
        // gone folder is the host's own `FileGone`; git is never asked.
        worktreeRemove: ({ input }) =>
          handle(async () => {
            log.info({ worktree: input.worktreeRoot }, "worktree remove");
            const folder = worktreeFolderOf(input.worktreeRoot);
            if (folder.kind === "gone")
              throw new FileGone({ path: input.worktreeRoot });
            const inside = terminalsStandingIn(folder.path);
            if (inside.length > 0)
              throw new WorktreeInUse({ terminals: inside.length });
            unwrapGit(await worktreeRemove(folder.path, log));
          }),
        worktreeTerminals: ({ input }) =>
          handle(() => {
            const folder = worktreeFolderOf(input.worktreeRoot);
            return {
              ids:
                folder.kind === "gone" ? [] : terminalsStandingIn(folder.path),
            };
          }),
        // THE CAREFUL REMOVAL, in the one order that can lose nothing: git's
        // read-only check; the terminals this host holds; the programs the OS
        // says are in the folder, LAST and after every git child above has
        // exited; then the plain, unforced removal.
        worktreeRetire: ({ input }) =>
          handleEffect(
            Effect.gen(function* () {
              log.info(
                { repo: input.repoPath, branch: input.branch },
                "worktree retire",
              );
              const check = yield* Effect.promise(() =>
                worktreeCheck(input.repoPath, input.branch, input.pushed),
              );
              if (check.kind !== "clean") return check;
              // THE FOLDER KOLU SAVED FROM IS A GUARD, NEVER THE TARGET.
              // After a work ends its record stops moving, so the folder kolu
              // listed `.waterfall/` from and the folder git names now can be
              // two different places — and a `.waterfall/` nobody copied
              // would go with the wrong one.
              const saved = realPathOf(input.savedFrom);
              if (saved.kind !== "at" || saved.path !== check.path)
                return {
                  kind: "kept" as const,
                  why: { kind: "folder-moved" as const },
                };
              const terminals = terminalsStandingIn(check.path).length;
              if (terminals > 0)
                return {
                  kind: "kept" as const,
                  why: { kind: "terminals" as const, count: terminals },
                };
              // THE LAST READ BEFORE REMOVING — a shell, a build or an editor
              // with the folder as its cwd keeps it.
              const processes = yield* readProcessesInside(check.path, log);
              if (processes.kind === "unknown")
                return {
                  kind: "kept" as const,
                  why: {
                    kind: "processes-unknown" as const,
                    words: processes.words,
                  },
                };
              if (processes.count > 0)
                return {
                  kind: "kept" as const,
                  why: { kind: "processes" as const, count: processes.count },
                };
              const answer = yield* Effect.promise(() =>
                worktreeRetire(
                  input.repoPath,
                  input.branch,
                  { path: check.path, head: check.head },
                  log,
                ),
              );
              log.info(
                { repo: input.repoPath, branch: input.branch, answer },
                "worktree retired",
              );
              return answer;
            }),
          ),
      },

      scratch: {
        // AUTHORITATIVE server-side upload gate — the write half of paste/upload
        // (the client does `scratch.write` + `lifecycle.sendInput`), so this
        // procedure re-enforces the SAME policy the retired server
        // `uploadFile`/`pasteImage` handlers did before touching disk (upload.ts:
        // "the server is the authoritative gate before writing to disk"). The
        // client prechecks for a fast toast, but a direct/buggy caller must not be
        // able to write disallowed/oversized bytes, nor orphan a scratch file
        // under an absent/sleeping/parked id — hence require an ACTIVE terminal
        // and run `rejectionFor` (extension allowlist + 50 MB cap). "image.png"
        // passes the allowlist, so a clipboard paste is gated on size exactly as
        // the old `sizeRejectionFor` path was.
        write: ({ input }) =>
          handle(() => {
            requireActiveTerminal(input.terminalId);
            const bytes = base64DecodedLength(input.data);
            // FIRST chunk (or a whole small file): the extension allowlist is
            // checked here, once, before anything touches disk.
            if (input.appendTo === undefined) {
              const reason = rejectionFor(input.name, bytes);
              if (reason !== null) throw new ScratchWriteRejected({ reason });
              return {
                path: saveTerminalFile(
                  input.terminalId,
                  input.name,
                  input.data,
                ),
              };
            }
            // CONTINUATION. The size gate has to run on the file's total size
            // AFTER the append, never on the chunk: a per-chunk check would let
            // an unlimited file through as an unlimited number of legal chunks,
            // which is the whole cap defeated by arithmetic. `appendTerminalFile`
            // returns the on-disk total for exactly this reason, and it is the
            // real size — measured from the filesystem, not accumulated from
            // numbers the client supplied.
            let appended: { path: string; totalBytes: number };
            try {
              appended = appendTerminalFile(
                input.terminalId,
                input.appendTo,
                input.data,
              );
            } catch (cause) {
              throw new ScratchWriteRejected({
                reason: `Upload chunk refused: ${cause instanceof Error ? cause.message : String(cause)}`,
              });
            }
            const reason = rejectionFor(input.name, appended.totalBytes);
            if (reason !== null) {
              // Over the cap mid-stream: drop what landed rather than leaving a
              // half file the agent might read as whole.
              rmSync(appended.path, { force: true });
              throw new ScratchWriteRejected({ reason });
            }
            return { path: appended.path };
          }),
      },

      // Range-capable, serve-dir-shaped byte read — the SAME `readPreview`
      // kolu-server's re-backed preview route calls (one impl, two
      // callers), so the surface procedure and the HTTP bypass are
      // byte-identical. The streaming body is buffered whole to base64 so it
      // rides the procedure wire; the `..`/`%2f`/symlink 403 guard is
      // re-enforced inside `readPreview` by padi's own `previewRealpathGuard`.
      preview: {
        // Straight through — `readPreview` is already an Effect whose ONE
        // declared fault (`PreviewTooLarge`) is typed into its failure channel,
        // so it needs none of `handle`'s throw-sniffing to get there.
        read: ({ input }) => readPreview(input),
        // Resolve a terminal's repoRoot off padi's OWN registry (`snapshotFor`, the
        // source of truth) — the re-serving binder's iframe route turns the URL's
        // terminal id into a repo path with this, then STREAMS the file itself via
        // the shared `previewFile` (bounded heap), so kolu-server never holds the
        // terminal→repoRoot map and never forces a large video whole through base64.
        repoRootForTerminal: ({ input }) =>
          handle(() => {
            // A terminal outside a repo, or whose git has not resolved yet, has
            // no repo root to serve from — the route answers "no repo" for both.
            const git = snapshotFor(input.terminalId)?.git;
            return {
              repoRoot: git?.kind === "repo" ? git.info.repoRoot : null,
            };
          }),
      },

      transcript: {
        exportHtml: ({ input }) => handle(() => exportTranscriptHtml(input)),
      },

      // kolu-server's word on a delivery to this host — the only way agents
      // reach it: padi records the set that landed, points `current` at its
      // package, and publishes. `models` asks the serving package which models
      // a harness offers here — the setup form's model question — and
      // `launch` how a launch takes one, which is all a start reads.
      agentDistro: {
        report: ({ input }) => handle(() => onAgentDistroReport(input)),
        models: ({ input }) => handleEffect(listAgentModels(input)),
        launch: ({ input }) => handle(() => agentModelLaunch(input)),
      },
      session: {
        restore: ({ input }) => handle(() => restoreSession(input)),
        import: ({ input }) => handle(() => importSession(input)),
        // Takes the state-root because it SNAPSHOTS before it destroys — the
        // same ring `backups.*` below rings, so a stray "Start fresh" is
        // recoverable from the snapshot list. A failed snapshot throws out of
        // here (undeclared, so it lands as an error toast) and the session stands.
        forfeit: () => handle(() => forfeitSession(stateRoot)),
      },

      // The state-backup ring (#1658) — this padi's own ring, under ITS
      // state-root (a remote host's ring lives on that box; the map client is
      // how a browser reaches it). Failures are undeclared throws — defects
      // surfaced as toasts — because none of them is an expected outcome a
      // client branches on.
      backups: {
        list: () => handle(() => listPadiStateBackups(stateRoot)),
        restore: ({ input }) =>
          handle(() => restorePadiStateBackup(stateRoot, input)),
      },

      // Why this padi is slow — assembled when asked, from instruments that
      // are always on (`./diagnostics/index.ts`).
      diagnostics: {
        read: () => handle(() => diagnostics.read()),
      },
    }),
  };
}

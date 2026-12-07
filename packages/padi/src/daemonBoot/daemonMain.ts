/**
 * padi's daemon composition — the "soul" side of `@kolu/surface-daemon`'s spine
 * (the twin of `kaval/src/daemonMain.ts`). It supplies padi's choices — where its
 * gate/socket/state-root live, the served wire (`padiSurface` + the frozen
 * control core, as one flat `{ group, handlers }`), the boot orchestration that
 * adopts-or-spawns padi's OWN kaval and reconciles the saved session, the
 * `forever` lifetime — and nothing more. The mechanism (gate → serve → teardown)
 * lives in the spine.
 *
 * The boot itself is a LAYER GRAPH (PLAN D9): five `Context.Service` phases whose
 * dependency arrows prove the ordering the hand-rolled phase tokens used to prove
 * by threading a value, plus a scoped finalizer where the `finally` used to be.
 *
 * padi computes its OWN paths in-package (`./stateRoot.ts`): it does NOT import
 * kolu-server's runtime-path helpers. A standalone daemon owns its disk. This is
 * the SAME padi-domain boot kolu-server ran in-process until W2.2
 * (`packages/server/src/index.ts`) — it just moved into padi's own process, now
 * anchored to padi's persistent state-root instead of injected conf stores.
 */

import { dirname } from "node:path";
import {
  PADI_GATE_FILE,
  padiRuntimeHome,
  resolvePadiStateRoot,
} from "@kolu/padi-client/rendezvous";
import {
  encodeHostLocation,
  LOCAL_LOCATION,
  PADI_SURFACE_VERSION,
  padiDaemonGroup,
  padiDaemonSurfaces,
} from "@kolu/padi-client/surface";
import { buildCommit } from "@kolu/surface/identity";
import {
  implementSurfacesOnPublisher,
  publisherChannel,
  type SurfaceHandlers,
} from "@kolu/surface/server";
import {
  armRuntimeFaultExit,
  claimPidGate,
  daemonSweepRegimes,
  type DaemonBuildIdentity,
  type DaemonExit,
  type DaemonLifetimeInfo,
  daemonLifetimeFromEnv,
  daemonMain,
  type GateAcquisition,
  type Logger,
  lifetimeInfo,
  type ProcessIdentity,
  reapStaleDaemonHomes,
  resolveDaemonHome,
} from "@kolu/surface-daemon";
import { Context, Effect, Layer } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";
import { KAVAL_GATE_FILE, KAVAL_NS_PREFIX, PTY_HOST_SOCK_FILE } from "kaval";
import { configureNixShellEnv } from "kolu-pty";
import { processIdentityFromEnv } from "osfacts-client";
import {
  setAgentToolsLinkDirs,
  writeAgentToolsBakeRecord,
  writeAgentToolsLinks,
} from "../agentToolsBake.ts";
import { observeHeldKaval } from "../kavalObservation.ts";
import { startKavalSupervision } from "../kavalSupervision.ts";
import {
  ensureKoluRoot,
  setDaemonProcessId,
  shutdownCleanup,
} from "../koluRoot.ts";
import { configureDaemonLog, log as padiLog } from "../log.ts";
import { serveOduSibling } from "../odu.ts";
import { setPadiSurfaceCtx } from "../padiSurfaceCtx.ts";
import {
  getLocalSocketPath,
  publishDaemonStatus,
  setAutoRecovered,
  setKavalSlow,
  setLinkRestored,
  setPadiServeSocketPath,
} from "../ptyHost/daemonStatus.ts";
import {
  ensureLocalEndpoint,
  setSpawnServerVersion,
} from "../ptyHost/index.ts";
import { publisher } from "../publisher.ts";
import { buildPadiSurfaceDeps } from "../servePadi.ts";
import { startPadiDiagnostics } from "../diagnostics/index.ts";
import { installChildMeter } from "kolu-io";
import {
  captureFinalSession,
  initAutosaveGate,
} from "../session/autosaveGate.ts";
import {
  setPadiActivityFeedStore,
  setPadiLastPairedDaemonStore,
  setPadiSessionStore,
} from "../session/confStores.ts";
import { importLegacyConfigOnce } from "../session/importLegacy.ts";
import {
  orphanedParkedIds,
  saveActiveTerminalId,
  saveSession,
  setSavedSessionFromSnapshot,
} from "../session/session.ts";
import { restoreAfterOwnRestart } from "../session/sessionRestore.ts";
import {
  NewerPadiStateProjectVersionError,
  openPadiStateStores,
} from "../session/stateStore.ts";
import { padiKavalHome, writeStateRootManifest } from "../stateRoot.ts";
import { hasParkedTerminals } from "../terminal-registry.ts";
import { startInventoryReconciler } from "../terminalEndpoint/inventoryReconcile.ts";
import {
  adoptSurvivingSession,
  parkSavedSession,
  rewireSurvivingSession,
} from "../terminalEndpoint/reattach.ts";
import { resolveTerminalEndpoint } from "../terminalEndpoint/resolve.ts";
import { snapshotSession } from "../terminals.ts";
import { publishAgentDistroAtBoot } from "../agentDistro/agentDistro.ts";
import { markRosterEstablished } from "../attention/fleetGate.ts";
import { currentPadiBuildIdentity } from "./buildId.ts";
import { buildControlCoreDeps } from "./controlCore.ts";

/** Padi's immutable process boot facts, captured together exactly once. Every
 * serving projection receives this same whole value, so repeated ambient env
 * reads cannot describe different builds within one process. */
interface PadiBoot {
  readonly startedAt: number;
  readonly identity: Readonly<DaemonBuildIdentity>;
}

const PADI_BOOT: PadiBoot = Object.freeze({
  startedAt: Date.now(),
  identity: Object.freeze(currentPadiBuildIdentity()),
});

export interface PadiDaemonOptions {
  /** The state-root to anchor to — padi's identity. Resolved via
   *  {@link resolvePadiStateRoot}: explicit path or `KOLU_PADI_STATE_DIR`
   *  required (no silent default — juspay/kolu#1334). dev/e2e pass an
   *  explicit path; production wrappers set the env. */
  stateRoot?: string;
  /** Override the socket path (`--socket`); the gate sits beside it. kolu-server's
   *  binder ALWAYS sets this — the exact path it already computed with
   *  `padiSocketPath` for its own wait side — so padi's bind can never diverge from
   *  what the binder dials by independently re-reading `$XDG_RUNTIME_DIR` at spawn
   *  time (the single-source fix; see `resolvePadiLaunch`). Only a standalone padi
   *  (no binder) leaves this unset and falls back to the digest-keyed default. */
  socketOverride?: string;
  /** The env whitelist for `--allow-nix-shell-with-env-whitelist`, forwarded so
   *  PTY spawns compose the same nix-devshell env kolu-server did. */
  nixShellWhitelist?: string;
  /** The version stamped as spawned PTYs' `TERM_PROGRAM_VERSION`. Defaults to
   *  padi's own commit; kolu-server forwards the app version for byte-identity. */
  spawnVersion?: string;
  /** The LEGACY per-port kaval socket the BINDER hints (its OWN listen port's
   *  `kaval-<port>/pty-host.sock`, `--legacy-kaval-socket`) — the W2.2 upgrade bridge.
   *  On the first W2.2 boot, if the digest kaval gate is empty but a compatible
   *  pre-W2.2 kaval is alive here, this padi ADOPTS it (its PTYs survive the upgrade)
   *  instead of leaking it. Absent for a STANDALONE padi (no binder → no legacy
   *  adoption, so a dev instance's port kaval is never touched). */
  legacyKavalSocket?: string;
  log: Logger;
  /** External stop signal (tests / a parent teardown). Composed with the
   *  drain-triggered abort. */
  signal?: AbortSignal;
  /** Readiness hook — fired once the socket is listening. */
  onReady?: (info: { socketPath: string; pid: number }) => void;
}

// ── The boot Layer graph (PLAN D9) ───────────────────────────────────────────
// Each phase is a `Context.Service`, and each phase's LAYER is built by an effect
// that `yield*`s the services of the phases that must precede it. So the two
// ordering invariants once held by prose — "claim the gate FIRST" (W2.2's B1
// blocker) and "the stores are injected before anything reads them" — are now
// proved by the graph's DEPENDENCY ARROWS: a layer cannot be built before the
// layers it requires, and a boot that tried would not type-check.
//
// This is the successor of the hand-rolled phase-token pipeline, which threaded
// the same proof through by passing each phase's token to the next. Two things
// the Layer form adds that the tokens could not: teardown is a SCOPED FINALIZER
// (the surface runtime's `close` releases with the scope instead of in a
// `finally` the boot has to remember to write), and the gate's refusal arms are
// a typed FAILURE rather than an early `return` the compiler cannot see.
//
// The setter sequence WITHIN a phase (e.g. the exit-wipe hook after
// `ensureKoluRoot` in `configureDaemonIdentity`) is still a short, co-located,
// documented convention — not a graph edge; the win is unchanged, those setters
// are grouped into one phase instead of scattered across the boot.

/** Padi's HELD single-instance gate — the `acquired` arm of `claimPidGate`,
 *  narrowed past the `held` / `dir-not-private` exits. Every later layer depends
 *  on this one, so nothing in the boot can run before the claim (the loser of a
 *  state-root race can't clobber the winner's disk). */
type HeldGate = Extract<GateAcquisition, { kind: "acquired" }>;

class PadiGate extends Context.Service<PadiGate, HeldGate>()(
  "padi/boot/PadiGate",
) {}

/** Padi's gate was NOT acquired — the two arms that are an honest EXIT rather
 *  than a failure (`already-running`, `dir-not-private`). It rides the Effect
 *  FAILURE channel so the layers downstream are unreachable by construction, and
 *  the top of `runPadiDaemon` maps it straight back to the `DaemonExit` the spine
 *  expects. */
class GateRefused {
  readonly _tag = "GateRefused";
  constructor(readonly exit: DaemonExit) {}
}

/** Padi's state-root stores are OPEN, legacy-imported, and INJECTED — the
 *  precondition for anything that reads a padi cell (serve, reconcile). */
class PadiStores extends Context.Service<
  PadiStores,
  { readonly opened: true }
>()("padi/boot/PadiStores") {}

/** The per-process identity (pid, serve socket, spawn version, nix-shell env,
 *  koluRoot, the exit-wipe hook, the autosave gate) is configured — the
 *  precondition for spawning a terminal or serving. */
class PadiIdentity extends Context.Service<
  PadiIdentity,
  { readonly configured: true }
>()("padi/boot/PadiIdentity") {}

/** padiSurface + the frozen control core are served and the late-bound ctx is
 *  wired (every domain writer can now publish deltas) — the precondition for
 *  booting the kaval endpoint, whose reconcile publishes onto that ctx.
 *
 *  Carries the two fields the spine's `DaemonSpec` takes where the retired oRPC
 *  `router` was one, spelled the same way on both sides so the spine invents no
 *  vocabulary padi has to learn (surface-daemon-report §1). `Rpc.Any` is the
 *  honest erasure: a spec-walk-assembled group carries no type a caller could
 *  trust, and route-set identity is asserted by `implementSurfaces` at boot. */
class PadiSurfaces extends Context.Service<
  PadiSurfaces,
  {
    readonly group: RpcGroup.RpcGroup<Rpc.Any>;
    readonly handlers: SurfaceHandlers;
    /** The owned-fault stop signal for this served runtime — armed at serve time
     *  (so a fault during the LATER boot phases can never float unobserved) and
     *  consumed by `daemonMain` below as its `faultSignal` arm. */
    readonly faultSignal: AbortSignal;
  }
>()("padi/boot/PadiSurfaces") {}

/** The local kaval endpoint has booted (adopt-or-spawn) and the saved session is
 *  reconciled — the precondition for the samplers + manifests that read the held
 *  kaval's socket. It carries nothing: this phase neither produces nor consumes
 *  the served wire, which the program reads straight off {@link PadiSurfaces}. */
class PadiEndpoint extends Context.Service<
  PadiEndpoint,
  { readonly booted: true }
>()("padi/boot/PadiEndpoint") {}

/** Open padi's state-root stores: open the `Conf`, run the one-shot legacy import
 *  BEFORE injecting (so imported values are in place before any reader), then
 *  inject the three cells' backing stores. Runs UNDER the held gate — that is the
 *  {@link storesLayer}'s dependency on {@link PadiGate}, not a parameter here. */
function openStateStores(stateRoot: string, log: Logger): { opened: true } {
  const opened = openPadiStateStores(stateRoot);
  if (opened.kind === "newer-project-version") {
    throw new NewerPadiStateProjectVersionError(opened);
  }
  const stores = opened.stores;
  // The slow re-snapshot tick (#1658): `openPadiStateStores` took the boot
  // snapshot; a long-running daemon re-snapshots daily through the same
  // dedupe/rotate path so its newest backup never ages past a day. Armed here
  // (the daemon boot), not in `openPadiStateStores`, so test fixtures opening
  // stores don't each arm a process-lifetime timer. `unref`'d — never holds
  // the process open; disarming rides process exit.
  stores.ring.startTicker();
  // Import BEFORE the injections below — the imported values must be in place before
  // anything reads a cell. (#1658's backup, inlined per the scope note.)
  importLegacyConfigOnce(stores, log);
  setPadiSessionStore(stores.session);
  setPadiActivityFeedStore(stores.activityFeed);
  setPadiLastPairedDaemonStore(stores.lastPairedDaemon);
  return { opened: true };
}

/** The stores layer — REQUIRES {@link PadiGate}, so it cannot be built before the
 *  gate is claimed. That arrow is the compile-time successor of the old
 *  `gate: HeldGate` parameter. */
const storesLayer = (
  stateRoot: string,
  log: Logger,
): Layer.Layer<PadiStores, never, PadiGate> =>
  Layer.effect(
    PadiStores,
    // The gate is DEPENDED ON, not read: nothing downstream needs its value, only
    // the guarantee that it was claimed. A service key IS an Effect, so the
    // dependency is spelled by consuming it.
    PadiGate.useSync(() => openStateStores(stateRoot, log)),
  );

/** Configure padi's per-process identity + wire the autosave gate. Requires the stores
 *  token (its `koluRoot` + autosave observe the injected state), so it cannot run
 *  before injection. */
function configureDaemonIdentity(
  opts: PadiDaemonOptions,
  socketPath: string,
  boot: PadiBoot,
): { configured: true } {
  // padi's OWN pid (a standalone daemon owns its disk) — koluRoot + PTY spawns need it.
  setDaemonProcessId(String(process.pid));
  // Record padi's OWN serving socket so every terminal it spawns carries it as
  // `PADI_SOCKET` (the $KAVAL_SOCKET twin) — set well before `ensureLocalEndpoint` can
  // spawn a terminal.
  setPadiServeSocketPath(socketPath);
  // `||` not `??`: the baked commit is "" off-nix and the setter refuses an
  // empty value — fall through to "dev".
  setSpawnServerVersion(
    opts.spawnVersion || boot.identity.navigableCommit || "dev",
  );
  configureNixShellEnv(opts.nixShellWhitelist);
  ensureKoluRoot();
  // Register the scratch-root wipe on `exit` — only AFTER `ensureKoluRoot` created the
  // dir and `setDaemonProcessId` so `koluRoot()` resolves. A hard kill bypasses `exit`
  // (the XDG logout-wipe is the backstop).
  process.on("exit", shutdownCleanup);
  // Wire the AutosaveGate to the live terminal set + the restore-pending query (read
  // LIVE at fire — the registry is its source of truth) + the persist effect. The gate
  // owns WHEN to save; the writers only pulse `notifyDirty`.
  initAutosaveGate({
    snapshot: snapshotSession,
    isRestorePending: hasParkedTerminals,
    // The contradiction the `suppressed-parked` answer assumes away: a parked
    // entry the saved session does not name can never be consumed, so it would
    // pin the autosave forever. The gate logs those ids as an ERROR.
    orphanedParkedIds,
    persist: saveSession,
    // The shutdown edge writes through the EMPTY-PRESERVE receptacle — the same
    // one the control-core drain uses — so a stop observed mid-teardown cannot
    // null a non-empty saved blob (the W1 zest-loss class).
    persistFinal: setSavedSessionFromSnapshot,
    // The FOCUS edge (#2286): patches `activeTerminalId` on the blob already on
    // disk, never the terminal trace, so a tab switch costs one field — not a
    // re-serialisation of every terminal.
    persistActiveId: saveActiveTerminalId,
  });
  return { configured: true };
}

/** The identity layer — REQUIRES {@link PadiStores}, so the per-process identity
 *  can never be configured before the stores it observes are injected. */
const identityLayer = (
  opts: PadiDaemonOptions,
  socketPath: string,
  boot: PadiBoot,
): Layer.Layer<PadiIdentity, never, PadiStores> =>
  Layer.effect(
    PadiIdentity,
    PadiStores.useSync(() => configureDaemonIdentity(opts, socketPath, boot)),
  );

/** Serve padiSurface + the frozen control core on ONE socket and wire the late-bound
 *  ctx. Requires the identity token (spawns/serving observe it), and takes the
 *  already-built `onDrain` so a control-core drain persists + exits. */
function serveDaemonSurfaces(params: {
  stateRoot: string;
  onDrain: () => void;
  log: Logger;
  lifetime: DaemonLifetimeInfo;
  boot: PadiBoot;
}): {
  group: RpcGroup.RpcGroup<Rpc.Any>;
  handlers: SurfaceHandlers;
  close: () => Promise<void>;
  /** Aborted when the served runtime's `done` rejects — handed to the spine as
   *  `DaemonSpec.faultSignal` so the fault ends the tenure through the normal
   *  teardown, non-zero. */
  faultSignal: AbortSignal;
} {
  const { stateRoot, onDrain, log, lifetime, boot } = params;
  const localEndpoint = resolveTerminalEndpoint(LOCAL_LOCATION);
  // Always on: the stall monitor and the call table run for the daemon's
  // life, and `close` below stops them with the surfaces they serve.
  const diagnostics = startPadiDiagnostics(padiLog);
  const runtime = implementSurfacesOnPublisher(
    padiDaemonSurfaces,
    {
      channel: <T>(name: string) => publisherChannel<T>(publisher, name),
      onStreamReadError: (err, info) =>
        log.error({ err, stream: info.stream }, "padi stream read error"),
      // DECLARE padi's build identity on the `padi` sibling's reserved
      // `system.identity` — the member kolu-server's `session.identity()` reads for
      // the daemon-inventory readout (contract version · uptime · build). Same values
      // padi's control-core `hello` already echoes (the convergence axis reads THAT,
      // unchanged); this is the READOUT axis via the framework member. The commit is
      // the null-free `BuildCommit` sum (`""` off-nix → `dev`). padi always declares,
      // so its served identity is always `identified`, never `anonymous`. (S4 —
      // declared in the `SurfacesServed` phase, where the surfaces are implemented.)
      identity: {
        padi: {
          contractVersion: PADI_SURFACE_VERSION,
          buildId: boot.identity.staleKey,
          commit: buildCommit(boot.identity.navigableCommit),
        },
      },
    },
    {
      padi: buildPadiSurfaceDeps({
        endpoint: localEndpoint,
        log: padiLog,
        // The SAME `startedAt`/`commit` handed to the control-core `hello` below —
        // reused, never re-derived, so the padiSurface `identity` cell and `hello`
        // can't drift.
        startedAt: boot.startedAt,
        commit: boot.identity.navigableCommit,
        lifetime,
        // The `hostInventory` derived poll cell resolves its held-kaval fallback
        // address from this state-root.
        stateRoot,
        diagnostics,
      }),
      control: buildControlCoreDeps({
        stateRoot,
        startedAt: boot.startedAt,
        // padi's navigable git commit (`PADI_COMMIT_HASH`), echoed by `hello` so the
        // binder surfaces the RUNNING padi's build. Empty "" off-nix → honest "—".
        commit: boot.identity.navigableCommit,
        // padi's staleKey (`PADI_BUILD_ID`) — the binder's build-convergence key: a
        // same-contract build mismatch drains this padi once at binder boot (#1670).
        buildId: boot.identity.staleKey,
        onDrain,
      }),
    },
  );
  // Wire the late-bound ctx so every padi domain writer publishes deltas.
  setPadiSurfaceCtx(runtime.ctx.padi);
  // What this host's agents are before the binder's first push and delivery
  // (kolu-server delivers them; padi only reports what landed).
  publishAgentDistroAtBoot();
  // Observe the surface runtime's `done` and treat a rejection as FATAL — the
  // #2101 G2 reversal of the log-and-continue disposition #1792 gave it.
  //
  // What changed under it: after G1 a poll cell's read failure (the T+0 seed
  // included) is cell-local, so `done` no longer carries transient I/O — a
  // rejection now means structural wiring death, and the audit table on
  // `SurfaceRuntimeHandle.done` is the proof. Under the old disposition a single
  // 1500ms kaval probe timeout mid-restore-stampede left this daemon a zombie:
  // alive, gate held, socket answering, its `hostInventory` cell dead for the
  // process's life, and `done` already settled so every future fault was
  // unobservable too.
  //
  // The exit rides the SHUTDOWN MACHINERY (`armRuntimeFaultExit` → the spine's
  // `faultSignal` arm), never a bare `process.exit`: the session is captured, the
  // socket closes and the gate releases before the process ends, so the binder's
  // respawn + session-restore recovers in seconds instead of needing an operator.
  // The #1792 boundary stays exactly as it is, for UNOWNED floats — see
  // `unhandledRejectionBoundary.ts` and `@kolu/surface-daemon`'s `runtimeFault.ts`
  // for the owned-vs-float line.
  const faultSignal = armRuntimeFaultExit({
    done: runtime.done,
    log,
    subject: "padi surface runtime",
    // padi's last rites: persist the live layout through the AutosaveGate's
    // shutdown edge — the SAME receptacle the control-core drain and the SIGTERM
    // edge write through — so the respawned padi restores the workspace it died
    // holding.
    lastRites: () => captureFinalSession("surface runtime fault"),
  });
  // The odu SIBLING: odu's own surface, re-served off its own socket. Its
  // handlers are already bound at `surface/odu/*` (the re-serve's source IS the
  // sibling value), so they merge into the record below with nothing to
  // re-prefix — and the group padi serves is the COMPOSED contract, which has
  // carried odu's tags all along. Nothing here dials odu: the re-serve's demand
  // gate does that when a subscriber arrives, and lets the link go a grace after
  // the last one leaves.
  const odu = serveOduSibling({ log });
  return {
    // The flat tag map + the handlers bound to it, forwarded verbatim to the
    // spine — a tag carries its own route now, so there is nothing to re-wrap.
    group: padiDaemonGroup,
    handlers: { ...runtime.handlers, ...odu.handlers },
    close: async () => {
      await odu.close();
      await runtime.close();
      diagnostics.dispose();
    },
    faultSignal,
  };
}

/** The serve layer — REQUIRES {@link PadiIdentity} (spawns and serving observe
 *  it), and OWNS the surface runtime's shutdown as a SCOPED FINALIZER.
 *
 *  That last part is what the old `try { … } finally { await served.close() }`
 *  spelled by hand: once the daemon stops serving — or a later boot step fails —
 *  the runtime's owned sources are released deterministically rather than left to
 *  process death. Idempotent, and orthogonal to the now-FATAL `done` disposition
 *  (#2101 G2): a clean close RESOLVES `done`, so releasing here can never trip the
 *  fault arm. */
const surfacesLayer = (params: {
  stateRoot: string;
  onDrain: () => void;
  log: Logger;
  lifetime: DaemonLifetimeInfo;
  boot: PadiBoot;
}): Layer.Layer<PadiSurfaces, never, PadiIdentity> =>
  Layer.effect(
    PadiSurfaces,
    PadiIdentity.use(() =>
      Effect.acquireRelease(
        Effect.sync(() => serveDaemonSurfaces(params)),
        (served) => Effect.promise(() => served.close()),
      ),
    ),
  );

/** Boot padi's OWN kaval (adopt-or-spawn under `kaval-<digest>/`), reconcile its live
 *  PTYs against the saved session, and start the live inventory reconciler AND the
 *  steady-state kaval supervision. Requires the served surfaces — the reconcile
 *  publishes onto the wired ctx. */
function bootLocalEndpoint(params: {
  kavalHome: import("@kolu/surface-daemon").DaemonHomePaths;
  legacyKavalHome?: import("@kolu/surface-daemon").DaemonHomePaths;
  stateRoot: string;
  log: Logger;
}): Effect.Effect<{ booted: true }> {
  // THE ROSTER BECOMES EVIDENCE when this resolves — the endpoint is up and the
  // saved session has been reconciled (adopted, healed, or parked), so what the
  // registry lists is what this host HAS, empty or not. Said on the wire
  // (`padiSurface`'s `roster` cell): until this moment padi serves an
  // information-free registry, and a reader that took it as a census recorded
  // every member terminal of every work as `gone` on each redeploy (#2376).
  // Here, not in `onBootSettled` — that fires on the endpoint's FIRST STATUS,
  // which precedes the adopt/park this effect's completion proves.
  // A boot whose converge REPLACED a running kaval (a skew it could not adopt,
  // or the fail-closed recycle) ended every program in it, and kolu is why: it
  // restores the saved session by itself. One that found none running parks it
  // for the restore card, as a person's restart of the machine deserves. The
  // notice for the first is stamped once the boot completes — a stamp lands
  // only on a `connected` status, and completion is where that is known.
  let restoredAtStart = false;
  return Effect.map(
    ensureLocalEndpoint({
      home: params.kavalHome,
      // The W2.2 upgrade bridge: adopt a surviving pre-W2.2 port-keyed kaval (if the
      // binder hinted its port home and this padi has no digest kaval yet) rather than
      // leaking it. Standalone padi (no binder) passes nothing → no legacy adopt.
      legacyHome: params.legacyKavalHome,
      onStatus: publishDaemonStatus,
      onAdopted: adoptSurvivingSession,
      // #2182: a heal re-wires the taps of terminals padi already holds. It does
      // NOT run the boot's session reconcile — that verb is written for an empty
      // registry, and over a live one it rewinds chrome to the last autosave.
      onHealed: rewireSurvivingSession,
      // A heal that could not adopt PARKS — even when its converge replaced
      // the kaval — and never reaches `restoredAtStart`, which is this boot's
      // own fact (`healConvergeHooks` says why).
      onHealNotAdopted: parkSavedSession,
      onNotAdopted: (why) => {
        switch (why) {
          case "kolu-replaced-it":
            restoreAfterOwnRestart();
            restoredAtStart = true;
            return;
          case "none-was-running":
            parkSavedSession();
            return;
          default: {
            const unknownWhy: never = why;
            throw new Error(`unhandled not-adopted why: ${String(unknownWhy)}`);
          }
        }
      },
      // #2182/#2184. That padi repaired a link the user never touched is kolu's
      // soul, not something `onStatus` can know — but WHICH repair it was decides
      // which fact the client may state. An ADOPTED heal re-made the link to a
      // daemon that never stopped serving, so the terminals and agents behind it
      // are still running; the supervision arm's sentence below ("restarted it;
      // your session is ready to restore") is false of it in every clause. The
      // other verdicts landed on a fresh daemon with the session parked, which is
      // exactly what that arm proves, so they share its signal.
      // #2184's precondition, from the sensor the supervision arm below reads —
      // so "is our kaval still there?" has ONE answer on this host, and the
      // healer re-makes links while the probe arm owns daemons that died.
      stillServing: Effect.map(
        observeHeldKaval(params.stateRoot),
        (observation) => observation.kind,
      ),
      onRecovered: (verdict) =>
        verdict === "adopted"
          ? setLinkRestored(encodeHostLocation(LOCAL_LOCATION))
          : setAutoRecovered(
              encodeHostLocation(LOCAL_LOCATION),
              "lost-on-reconnect",
            ),
      onBootSettled: (signal) => {
        startInventoryReconciler(signal);
        // #2101 N1. Convergence was an event — a boot-time adopt-or-spawn — and
        // this is what makes it an invariant: from here to process death padi
        // keeps proving its kaval can SERVE, and recycles it when it cannot. It
        // starts at the same edge the inventory reconciler does (boot settled: the
        // endpoint has reported its first status, so a probe is about a daemon
        // that has had its chance) and rides the same process-lifetime signal.
        const localHost = encodeHostLocation(LOCAL_LOCATION);
        const stopSupervision = startKavalSupervision({
          stateRoot: params.stateRoot,
          log: padiLog,
          // The reason travels with the stamp: the client's notice words itself
          // from it, and "stopped answering" and "had stopped" are different
          // things to a reader.
          onRecovered: (why) => setAutoRecovered(localHost, why),
          onSlow: (since) => setKavalSlow(localHost, since),
        });
        signal.addEventListener("abort", stopSupervision, { once: true });
      },
    }),
    () => {
      markRosterEstablished();
      if (restoredAtStart)
        setAutoRecovered(
          encodeHostLocation(LOCAL_LOCATION),
          "replaced-at-start",
        );
      return { booted: true } as const;
    },
  );
}

/** The endpoint layer — REQUIRES {@link PadiSurfaces}: the boot reconcile
 *  publishes onto the ctx the serve phase wires, so it cannot run first. */
const endpointLayer = (params: {
  kavalHome: import("@kolu/surface-daemon").DaemonHomePaths;
  legacyKavalHome?: import("@kolu/surface-daemon").DaemonHomePaths;
  stateRoot: string;
  log: Logger;
}): Layer.Layer<PadiEndpoint, never, PadiSurfaces> =>
  Layer.effect(
    PadiEndpoint,
    // No `Effect.promise` bridge any more — the boot IS an effect, so the layer
    // yields it directly and an interrupted boot interrupts the converge under it.
    PadiSurfaces.use(() => bootLocalEndpoint(params)),
  );

/** The padi daemon as ONE `Effect`: own its state-root, adopt-or-spawn its kaval,
 *  reconcile the saved session, serve `padiSurface` + the control core over padi's
 *  digest-keyed socket, and stay up until drained / signalled. Succeeds with the
 *  spine's {@link DaemonExit} for the bin to map to an exit code.
 *
 *  The boot ordering is the LAYER GRAPH above (PLAN D9): this reads as the program
 *  that consumes it — the phases it `yield*`s pull their whole dependency chain in
 *  with them, and the surface runtime's release rides the scope rather than a
 *  `finally`. Its only declared failure is {@link GateRefused}, which
 *  {@link runPadiDaemon} maps back to a `DaemonExit`. */
function padiDaemonProgram(
  opts: PadiDaemonOptions,
): Effect.Effect<DaemonExit, GateRefused> {
  const { log } = opts;
  // Resolve identity FIRST — bind refuses without an explicit path (#1334). Logger
  // open and every path derivation need the resolved root; configureDaemonLog used
  // to re-resolve ambiently and would throw (or, pre-#1334, log under production).
  const stateRoot = resolvePadiStateRoot(opts.stateRoot);
  // A DAEMON boot: route padi's domain pino stream (the `@kolu/padi` `log` this module and its
  // domain code share) to the rolled-file + stderr multistream (P0). Unconditional at the ONE
  // entrypoint every spawn path runs, so no spawn path can forget it; fails loud here if the
  // state root is unwritable. The `--stdio` front never reaches this, so it keeps stdout.
  configureDaemonLog(stateRoot);
  // Home construction absorbs socketOverride — gate co-located by construction.
  const home = padiRuntimeHome(stateRoot, opts.socketOverride);
  const kavalHome = padiKavalHome(stateRoot);
  const legacyKavalHome =
    opts.legacyKavalSocket !== undefined && opts.legacyKavalSocket !== ""
      ? resolveDaemonHome({
          app: KAVAL_NS_PREFIX,
          placement: "runtime",
          socketFile: PTY_HOST_SOCK_FILE,
          socketOverride: opts.legacyKavalSocket,
        })
      : undefined;

  // ── Claim the single-instance gate FIRST, before ANY boot side effect ──
  // A second padi racing this same state-root must learn it lost the race BEFORE it
  // runs the legacy import, recycles the shared kaval (`ensureLocalEndpoint`), or
  // writes the state manifests — else the loser clobbers the winner's disk. So the
  // gate is acquired here, at the top, and HANDED to the spine's `daemonMain` (which
  // otherwise acquires it last, after all of that). A crash mid-boot (the fail-fast
  // import) leaves a gate held by a dead pid, which the next launch reclaims.
  const readProcessIdentity = (pid: number): ProcessIdentity | undefined =>
    processIdentityFromEnv("KOLU_OSFACTS_BIN", pid);
  const selfIdentity = readProcessIdentity(process.pid);
  if (selfIdentity === undefined) {
    throw new Error(
      `osfacts could not resolve this padi process (${process.pid})`,
    );
  }
  // The gate LAYER: its two refusal arms are the Effect FAILURE channel, which is
  // what makes every later layer unreachable by construction rather than by an
  // early `return` the compiler cannot see.
  const gateLayer: Layer.Layer<PadiGate, GateRefused> = Layer.effect(
    PadiGate,
    Effect.flatMap(
      Effect.promise(() =>
        claimPidGate(
          home.gatePath,
          home.socketPath,
          selfIdentity,
          readProcessIdentity,
        ),
      ),
      (claimed) => {
        if (claimed.kind === "held") {
          log.info(
            { gatePath: home.gatePath, pid: claimed.pid },
            "padi already running for this state-root; yielding to the live instance",
          );
          return Effect.fail(
            new GateRefused({ kind: "already-running", pid: claimed.pid }),
          );
        }
        if (claimed.kind === "dir-not-private") {
          log.error(
            { gatePath: home.gatePath, dir: claimed.dir },
            "padi gate directory is not private (owner-only); refusing to start",
          );
          return Effect.fail(
            new GateRefused({
              kind: "serve-failed",
              detail: "dir-not-private",
            }),
          );
        }
        return Effect.succeed(claimed);
      },
    ),
  );

  // Resolve the lifetime ONCE: `forever` in production; `boundToPid` on the run's
  // identity when a harness/smoke run set `KOLU_DAEMON_BIND_PID`. Resolving it
  // PINS the tie in this process's env (`runTieFromEnv`), so the kaval padi spawns
  // below inherits the run's exact identity, not a bare pid. Seeded into the
  // padiSurface `identity` cell (via `serveDaemonSurfaces` → `buildPadiSurfaceDeps`)
  // AND handed to `daemonMain` below — the same value, reused so the readout and
  // the actual policy can't drift.
  const lifetime = daemonLifetimeFromEnv(
    { kind: "forever" },
    readProcessIdentity,
  );

  // ── The drain trigger ── control-core `drain` persists + exits; the caller observes
  // the socket close. Built HERE (not in a layer) so `onDrain` closes over
  // `drainController` — which the spine's `daemonMain` also aborts on — and can be
  // handed to the serve layer; composed with any external stop signal.
  const drainController = new AbortController();
  if (opts.signal) {
    if (opts.signal.aborted) drainController.abort();
    else
      opts.signal.addEventListener("abort", () => drainController.abort(), {
        once: true,
      });
  }
  const onDrain = (): void => {
    // Persist the live layout so a re-spawn restores it; the PTYs stay alive in
    // kaval. Through the AutosaveGate's SHUTDOWN EDGE, which is the one owner of
    // "is it safe to persist now, and with what value?" — the same decision the
    // signal edge below takes, so the two ways padi is asked to stop cannot drift
    // in what they write.
    //
    // A control-core drain is why padi is about to exit — logged HERE (the spine
    // only logs the generic "daemon shutting down {reason: abort}", which can't be
    // told from a plain signal). This is the newer-binder convergence / "restart"
    // endpoint; the kaval + PTYs survive it, so name that so an operator reads a
    // graceful handover, not a crash.
    log.info(
      {},
      "control-core drain received — capturing session and exiting; kaval + PTYs survive",
    );
    captureFinalSession("control-core drain");
    drainController.abort();
  };

  // gate → stores → identity → surfaces → endpoint, as ONE layer whose arrows ARE
  // the ordering. `provideMerge` keeps each phase visible to the program below
  // (it reads the served wire and the held gate) while still feeding it to the
  // phase that depends on it.
  const bootLayer = endpointLayer({
    kavalHome,
    legacyKavalHome,
    stateRoot,
    log,
  }).pipe(
    Layer.provideMerge(
      surfacesLayer({
        stateRoot,
        onDrain,
        log,
        lifetime: lifetimeInfo(lifetime),
        boot: PADI_BOOT,
      }),
    ),
    Layer.provideMerge(identityLayer(opts, home.socketPath, PADI_BOOT)),
    Layer.provideMerge(storesLayer(stateRoot, log)),
    Layer.provideMerge(gateLayer),
  );

  const program = Effect.gen(function* () {
    const gate = yield* PadiGate;
    const served = yield* PadiSurfaces;
    // Depending on the endpoint phase is what orders the manifests AFTER the
    // kaval boot — they read the held kaval's socket / a connected daemon.
    yield* PadiEndpoint;

    // (padi's `processMemory` rail is now a DERIVED poll cell owned by the served
    // surface — `servePadi.ts` — so it no longer needs a boot-time sampler start.)
    // Manifests (digest → state-root) so a flag-less kaval-tui can label what it
    // discovers — written into both padi's and its kaval's runtime dirs.
    writeStateRootManifest(home.dir, stateRoot);
    // The toolchain this daemon will stamp into terminals, recorded beside the
    // manifest so a SAME-MACHINE supervisor of a newer build can see toolchain
    // drift and recycle this daemon (juspay/kolu#2146; see agentToolsBake.ts).
    writeAgentToolsBakeRecord(home.dir);
    // …and the LATE-BINDING form of that toolchain: one symlink per bake entry
    // under `<home>/tools/<i>`, which is what a terminal is actually stamped
    // with. Store paths are frozen, so a terminal stamped with them would run the
    // old `kolu` forever after an upgrade (#2305); the links flip on every boot,
    // so every surviving terminal follows this daemon's build. Recorded for the
    // spawn path here, before the serving socket opens at `daemonMain` below.
    setAgentToolsLinkDirs(writeAgentToolsLinks(home.dir));
    // Beside the kaval this padi ACTUALLY holds — `getLocalSocketPath()` is the digest
    // socket normally, but the adopted LEGACY port socket after an upgrade adoption, so
    // discovery labels the real daemon and no empty digest dir is minted.
    writeStateRootManifest(
      dirname(getLocalSocketPath() ?? kavalHome.socketPath),
      stateRoot,
    );
    // (The Kaval + Padi dialogs' "Running daemons" list — `hostInventory` — is now a
    // DERIVED poll cell owned by the served surface (`servePadi.ts`); its poll read
    // resolves the discovered kaval from the state-root, so no boot-time sampler start
    // is needed. The serving padi still reports ITSELF by construction — see
    // `withSelfPadi` — reading padi's serve socket from the module global.)

    // Sweep the dead daemon homes nobody else collects, ONCE per boot. Logind
    // wipes `$XDG_RUNTIME_DIR` at logout; nothing wipes `/tmp`, so every padi or
    // kaval that ever crashed (or ran under a harness with XDG unset) leaves its
    // home there forever — 5.4 K of them on the host that reported
    // juspay/kolu#2286, inside a `/tmp` of 209 K entries that discovery then had
    // to read. Only a home whose own gate file proves its owner is gone is
    // removed; a live holder, a gateless home (a daemon mid-boot looks exactly
    // like that) and an unreadable gate are all left alone. Run AFTER this padi
    // claimed its own gate and wrote its manifests, so our own home and the kaval
    // we just adopted or spawned are provably live and never candidates.
    const runtimeRoots = daemonSweepRegimes();
    for (const { app, gateFile } of [
      { app: "padi", gateFile: PADI_GATE_FILE },
      { app: KAVAL_NS_PREFIX, gateFile: KAVAL_GATE_FILE },
    ]) {
      const sweep = reapStaleDaemonHomes({ app, gateFile, runtimeRoots });
      if (sweep.removed.length > 0) {
        log.info(
          { app, removed: sweep.removed.length },
          "boot sweep: removed dead daemon runtime homes",
        );
      }
      for (const skip of sweep.skipped) {
        if (skip.why === "live" || skip.why === "no-gate") continue;
        log.warn(
          { app, dir: skip.dir, why: skip.why, err: skip.err },
          "boot sweep: left a daemon runtime home in place",
        );
      }
    }

    const exit = yield* Effect.promise(() =>
      daemonMain({
        // Full home — gate+socket from one resolve; override absorbed at construction.
        home,
        processIdentity: selfIdentity,
        readProcessIdentity,
        // The served wire is the serve phase's output — read straight off the
        // `PadiSurfaces` service rather than re-threaded through the endpoint
        // phase, which neither owns nor touches it.
        group: served.group,
        handlers: served.handlers,
        // The same lifetime resolved above (reused, never re-derived) — so the value
        // seeded into the padiSurface `identity` cell is provably the one governing the
        // daemon. `forever` in production; `boundToPid` under a harness/smoke run (padi
        // forwards the same var into its kaval).
        lifetime,
        // The OWNED-FAULT arm: the served runtime's `done` rejecting ends this
        // tenure as `reason: "runtime-fault"` — the same orderly teardown a drain
        // gets (socket closed, gate released), scored NON-ZERO so the supervisor
        // reads a crash. Armed at serve time, above.
        faultSignal: served.faultSignal,
        // padi's ANCHOR is its state-root — the identity it resolved as its very
        // first act (#1334), known directly, no manifest indirection (unlike its
        // kaval, which must read the root back off the manifest padi writes).
        // When the root is deleted — `git worktree remove` on a dev workspace —
        // padi reaps itself instead of leaking forever (juspay/kolu#2010: the
        // very leak class its kaval already self-collected since #1713). No
        // session persist on the way out: the place a session would persist TO
        // is exactly what is gone.
        // Override the default (`home.dir` = runtime rendezvous); state-root is
        // the durable identity, not the ephemeral runtime home.
        anchor: () => stateRoot,
        log,
        signal: drainController.signal,
        onReady: opts.onReady,
        // The gate claimed by the first layer — the spine serves under it and
        // releases it on teardown, rather than acquiring it here (too late).
        gate,
      }),
    );

    // ── The SIGNAL EDGE: padi's last act before it exits ──────────────────
    // A supervisor that stops padi by SIGTERM (the cross-epoch TAKEOVER, a
    // systemd stop, an operator) gets padi's own in-process shutdown — but until
    // now that shutdown persisted NOTHING, so the durable session trailed the live
    // one by the autosave throttle's 500 ms window. That is an unnecessary loss
    // for an ORDERLY stop, and the takeover load-bears on it not happening: the
    // successor seeds from exactly this blob.
    //
    // ONLY the `signal` reason. The other five are already answered:
    //   - `abort`       — the control-core drain already captured (`onDrain`), and
    //                     an external test/parent abort rides the same path;
    //   - `runtime-fault` — captured by the fault arm's last rites before it
    //                     triggered this shutdown (`armRuntimeFaultExit` above);
    //   - `anchor-gone` — the state-root is DELETED; the place a session would
    //                     persist to is exactly what is gone (#2010);
    //   - `pid-gone`    — the harness that bound this padi's lifetime is gone, and
    //                     with it the workspace the session describes;
    //   - `idle`        — unreachable under padi's `forever`/`boundToPid` lifetime.
    if (exit.kind === "shutdown" && exit.reason === "signal") {
      yield* Effect.sync(() => captureFinalSession("signal"));
    }
    return exit;
  });

  // `Effect.scoped` is what makes the surface runtime's release deterministic:
  // the serve layer acquired it, so the scope closing — on a clean stop OR on a
  // later phase's failure — is what runs `close()`. The old hand-written
  // `finally` is gone with the scope that replaced it.
  return Effect.scoped(Effect.provide(program, bootLayer));
}

/** Run the padi daemon to completion, resolving the spine's {@link DaemonExit}.
 *
 *  The ONE `Effect.run*` edge in padi's daemon tier (PLAN D10/#25). It stays a
 *  Promise-returning function because the process edge above it is the SHARED
 *  spine's `daemonProcessMain` — which kaval rides too, and which owns the
 *  exit-code map and the crash arm — so replacing it with `NodeRuntime.runMain`
 *  here would mint a second authority for the same fact and split the two daemons
 *  that deliberately share one. `bin.ts` keeps its `parseArgs` front unchanged. */
export function runPadiDaemon(opts: PadiDaemonOptions): Promise<DaemonExit> {
  // Before anything can start a child: every child padi starts from here on —
  // through child_process, simple-git or osfacts-client — is metered for
  // `diagnostics.read`. Once per process; a second install throws.
  installChildMeter();
  return Effect.runPromise(
    // The gate's refusal arms are honest EXITS, not faults — map them straight
    // back to the `DaemonExit` the spine expects.
    Effect.catch(padiDaemonProgram(opts), (refused) =>
      Effect.succeed(refused.exit),
    ),
  );
}

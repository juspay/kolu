/**
 * kolu-server's PADI BINDER — the composition root for the W2.2 cutover.
 *
 * Before W2.2 kolu-server served `padiSurface` IN-PROCESS (it ran the terminal
 * domain itself and dialed a kaval daemon). Now kolu-server runs NO terminal
 * domain: it SPAWNS/ADOPTS a separate `padi` PROCESS over padi's digest-keyed
 * unix socket, handshakes the FROZEN control core, and RE-SERVES `padiSurface`
 * to browsers through W2.1's {@link reServeSurface}. This module is the padi twin
 * of `@kolu/padi/ptyHost/{connect,localDriver,index}` (which supervise kaval),
 * but supervising PADI — plus the ONE piece with no kaval analog: an
 * `endpointConnector` that turns the self-converging supervisor {@link Endpoint}
 * into the `connectOnce` transport plug `makeSession` loops over (post-S9 there is
 * no wrapper class — the session is a base `Session` + the daemon members by spread).
 *
 * The DIAL itself (`connectPadi` / `dialPadiHello` — dial + control-core
 * handshake + typed skew refusal) is imported from `@kolu/padi-client/dial`: W2.3 carved
 * it into padi's package as the client-side dial kit `padi-tui` shares. And padi's
 * CONVERGENCE declaration into the shared daemon-convergence kit
 * ({@link padiConvergencePolicy} plus the framework's frozen-control-core probe
 * probe, and the drain plumbing) lives in `./padiConvergence.ts`: W4 ledger L6 carved it
 * out because it varies with daemon-lifecycle skew policy, a different volatility than the
 * binder. What stays HERE is the binder proper — the parts that spawn/supervise/re-serve:
 *   1. `localPadiDriver`      — the twin of `localKavalDriver`: how to launch padi.
 *   2. `ensurePadiBinding`    — the twin of `ensureLocalEndpoint`: build the binding
 *                               (`makeSession` over a self-converging `endpointConnector`,
 *                               daemon members by spread — the crux, no wrapper class).
 *
 * padi is NEVER kill-9'd. The boot/reconnect convergence DELEGATES to the shared
 * daemon-convergence kit (`@kolu/surface-daemon-supervisor`'s `converge`): {@link
 * ensurePadiBinding} feeds it padi's declared policy + probe (from `./padiConvergence.ts`),
 * and the kit owns the mechanism, the two-axis ordering (contract drain-newer/refuse-older;
 * build-mismatch drain-once, #1670), and the build fence — see that file's header for the
 * full two-axis behaviour. And the "restart" verb DRAINS the running padi (persist + exit;
 * the PTYs survive in kaval) via the frozen control core (`drainViaControlCore`, same
 * plumbing), then the reconnect loop re-spawns it.
 */

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  currentPadiBuildId,
  drainResidentOnAgentToolsBakeDrift,
  padiRuntimeHome,
  padiStderrLogPath,
  residentPadiSocket,
  resolvePadiStateRoot,
} from "@kolu/padi/assembly";
// The client-side dial kit — carved out of THIS module in W2.3 so `padi-tui` and
// the binder share it (`@kolu/padi-client/dial`). What stays here is SUPERVISION: the
// drivers, the reconnect-mirror session, and the re-serve — everything that mutates
// padi's lifecycle, never a mere dial. (padi's convergence policy + probe + drain
// carved out to `./padiConvergence.ts` in L6.)
import {
  connectPadi,
  type PadiConnectionMetadata,
  type PadiDaemonClient,
  type PadiHelloIdentity,
  type PadiSurfaceClient,
  scopePadiSurface,
} from "@kolu/padi-client/dial";
import {
  anchorGone,
  DAEMON_BIND_PID_ENV,
  gatePid,
  isHolderLive,
  readBakedIdentity,
} from "@kolu/surface-daemon";
import {
  buildLabel,
  type ConvergenceOutcome,
  type ConvergenceProbe,
  converge,
  createEndpoint,
  type DaemonDriver,
  isDownEndpointState,
  outcomeAnomaly,
  probeDaemonIdentity,
  scrubDaemonNodeOptions,
  survivableSpawnDriver,
} from "@kolu/surface-daemon-supervisor";
import { processStateReader } from "@kolu/surface-daemon-supervisor";
import {
  type ClosedInfo,
  ConnectError,
  type Connection,
  type Connector,
  makeSession,
  type Session,
} from "@kolu/surface-remote";
import { Effect } from "effect";
import { assertDaemonSpawnAllowed } from "kaval";
import type { PadiConvergence } from "kolu-common/surface";
import { AGENT_DISTRO_BAKE_ENVS } from "@kolu/padi/agentDistroBake";
import { AGENT_TOOLS_BAKE_ENV, composeSpawnEnv } from "kolu-pty";
import {
  bakedOsFactsBin,
  osfactsSocketHolders,
  processIdentityAsync,
} from "osfacts-client";
import { log } from "../log.ts";
// padi's convergence declaration into the shared daemon-convergence kit — the
// contract-skew POLICY, the FROZEN-control-core probe, and the drain plumbing the
// probe and the "restart" verb share. Carved out of this file in W4 ledger L6: it
// varies with daemon-lifecycle skew policy, a different volatility than the binder.
import {
  drainViaControlCore,
  PADI_DRAIN_TEARDOWN_CEILING_MS,
  PADI_SOCKET_READY_MS,
  padiConvergencePolicy,
} from "./padiConvergence.ts";
import { asPadiSession, type PadiSession } from "./padiSession.ts";

// ─────────────────────────────────────────────────────────────────────────────
// 1. localPadiDriver — the twin of localKavalDriver (…/ptyHost/localDriver.ts)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The daemon-operational env padi needs that a transient systemd unit's env reset
 * would otherwise drop. Twin of `daemonEnv` (localDriver.ts), carrying padi's
 * state-anchoring vars too:
 *   - `XDG_RUNTIME_DIR`      — decides the digest-keyed socket dir.
 *   - `KOLU_STATE_DIR`       — the LEGACY conf path; padi's one-shot import
 *                              (importLegacy.ts) migrates it into the state-root
 *                              on first boot. Forwarded so the migration finds the
 *                              old `~/.config/kolu` blob.
 *   - `KOLU_PADI_STATE_DIR`  — the RESOLVED state-root, pinned explicitly so the
 *                              digest (socket + kaval) is stable and matches what
 *                              the binder dials.
 *   - `KOLU_KAVAL_SPAWN`     — forwarded so padi's OWN kaval driver honors the
 *                              detached escape for dev/e2e.
 *   - `LOG_LEVEL`            — the effective log level, so padi's OWN pino domain
 *                              logger (`packages/padi/src/log.ts`, what the relocated
 *                              domain code logs through) honors it across the
 *                              transient unit's env reset. `--verbose` forces `debug`
 *                              — the split-process twin of the pre-cutover
 *                              `padiLog.level = "debug"`; else an operator's explicit
 *                              `LOG_LEVEL` crosses the boundary.
 *   - `NODE_OPTIONS` (scrubbed) + `KOLU_DIAG_DIR` — as kaval's driver forwards.
 *
 * The base is the shared `SPAWN_ENV_ALLOWLIST` (composed from kolu-server's own env):
 * HOME/USER/SHELL/PATH + the login-session capability vars. This is LOAD-BEARING since
 * #1872 — the survivable-spawn driver's detached branch passes `cfg.env` ALONE (no parent
 * env layered) unless `inheritParentEnv`, and we set `inheritParentEnv` ONLY for an actual
 * from-source padi (`!KOLU_PADI_BIN`). So the macOS-launchd and bare non-systemd PRODUCTION
 * path (a built binary, `inheritParentEnv` false) gets `cfg.env` alone. Without the composed
 * base padi would spawn with no HOME, and kaval's own `daemonEnv` mines HOME from *padi's*
 * env — so the loss would cascade into kaval and every PTY. The twin of kaval's
 * `localDriver.daemonEnv`; its exact key set is pinned in `padiBinding.test.ts`. (The
 * from-source dev/e2e path additionally layers the parent env via `inheritParentEnv`, so the
 * nix-shell whitelisted vars still ride there.)
 */
export function daemonEnv(
  resolvedStateRoot: string,
  verbose: boolean,
): Record<string, string> {
  const env: Record<string, string> = composeSpawnEnv(process.env);
  if (process.env.KOLU_STATE_DIR)
    env.KOLU_STATE_DIR = process.env.KOLU_STATE_DIR;
  // Pin padi's state-root explicitly so the digest (socket + kaval) is stable and
  // matches what the binder dials.
  env.KOLU_PADI_STATE_DIR = resolvedStateRoot;
  if (process.env.KOLU_KAVAL_SPAWN)
    env.KOLU_KAVAL_SPAWN = process.env.KOLU_KAVAL_SPAWN;
  // Forward the run tie so a harness/smoke-spawned padi binds its lifetime to the
  // run (dies with it, never outlives it) — and padi's OWN kaval driver forwards it
  // one hop further. The server's boot has PINNED it (`<pid>:<startUnixUs>`, see
  // `bootKoluWeb`), so a padi spawned or respawned at any later moment names the run
  // exactly, never a bare pid the kernel may have reused. UNSET in production → padi
  // stays `forever`. Forward every DEFINED value (including an empty one from a
  // broken expansion) so it propagates to padi and crashes there, never silently
  // dropped mid-hop back to `forever`. The exact twin of the KOLU_KAVAL_SPAWN
  // forward above, not a new knob class.
  if (process.env[DAEMON_BIND_PID_ENV] !== undefined)
    env[DAEMON_BIND_PID_ENV] = process.env[DAEMON_BIND_PID_ENV];
  // Carry the effective log level to padi's pino domain logger across the unit's env
  // reset — `--verbose` forces `debug` (the split-process twin of the pre-cutover
  // `padiLog.level = "debug"`), else forward an explicit operator `LOG_LEVEL`.
  const logLevel = verbose ? "debug" : process.env.LOG_LEVEL;
  if (logLevel) env.LOG_LEVEL = logLevel;
  const nodeOptions = scrubDaemonNodeOptions(process.env.NODE_OPTIONS);
  if (nodeOptions !== undefined) env.NODE_OPTIONS = nodeOptions;
  if (process.env.KOLU_DIAG_DIR) env.KOLU_DIAG_DIR = process.env.KOLU_DIAG_DIR;
  // The `gh` padi's PR sensor runs. Both wrappers bake it with `--set-default`
  // (`default.nix`), so in production the value forwarded here IS padi's own
  // bake; the e2e lane runs the nix-built `kolu` and points this at its scripted
  // `gh` (`packages/tests/support/fake-gh.ts`) — the KOLU_ACP_AGENT precedent:
  // a `--set` here would overwrite the fixture and drive the real `gh` against
  // the suite's repositories, green or red for reasons no scenario stated.
  if (process.env.KOLU_GH_BIN) env.KOLU_GH_BIN = process.env.KOLU_GH_BIN;
  // The client toolchain a terminal must be able to run (`kaval-tui`, `padi-tui`,
  // `kolu mcp`), baked onto the `kolu` wrapper by nix. A REMOTE padi gets this
  // from its own provisioned closure's wrapper — there is no env channel across
  // ssh — so this forward is what gives a LOCALLY-supervised padi the same fact,
  // and thus local and remote terminals one behaviour instead of two. Forwarded,
  // not re-derived: kolu-server and padi must name the SAME build's tools (see
  // kolu-pty's `readAgentToolsBake`).
  //
  // Forwarded UNCONDITIONALLY, and that is now safe by construction: the bake
  // name is written only by a wrapper and is never stamped into a terminal (the
  // stamp is `KOLU_TERMINAL_TOOLS_PATH`). A from-source kolu started inside a
  // kolu terminal therefore inherits no bake, forwards none, and its terminals
  // carry none — explicit absence, no discriminator needed. This used to be
  // gated on `KOLU_PADI_BIN`, an unrelated variable pressed into service as a
  // proxy for "is my own value a bake or somebody's stamp?"; splitting the two
  // names deleted the question.
  if (process.env[AGENT_TOOLS_BAKE_ENV])
    env[AGENT_TOOLS_BAKE_ENV] = process.env[AGENT_TOOLS_BAKE_ENV];
  // The agent-distro bake (the profile listing + updater configs, the local floor
  // bundle, this kolu's plugin dir) — forwarded for the same reason and in the same
  // way as the toolchain above: a remote padi carries its own from `padi-agent`, so
  // this is what gives a locally-supervised padi the same facts. All `KOLU_*`, so
  // `cleanEnv` keeps every one of them out of a terminal.
  for (const name of AGENT_DISTRO_BAKE_ENVS) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  // Forward kaval's build identity for the FROM-SOURCE / dev path ONLY: the nix-built
  // padi wrapper BAKES `KAVAL_BUILD_ID` / `KAVAL_COMMIT_HASH` (padi owns kaval — its
  // closure knows them at build time; see default.nix), so a production padi already
  // has them. But a from-source padi (e2e / dev, no wrapper) would otherwise inherit
  // nothing, leaving its kaval-currency check (`expectedKaval`, terminalEndpoint/
  // reattach.ts) reading "" so the "update available" nudge can never fire. Forward
  // kolu-server's own baked value so dev matches production.
  const kavalIdentity = readBakedIdentity("KAVAL");
  if (kavalIdentity.staleKey) {
    env.KAVAL_BUILD_ID = kavalIdentity.staleKey;
    env.KAVAL_COMMIT_HASH = kavalIdentity.navigableCommit;
  }
  // Agent-detection dir/db OVERRIDES that padi's sensors read from their own env (via
  // the `@kolu/integrations-*` agent packages — codex/claude-code/grok/opencode) to
  // LOCATE agent session state. Unset in production, where they default to `~/.codex`,
  // `~/.claude`, … — set by the e2e harness to point detection at its fixtures. They
  // used to reach padi INCIDENTALLY via the survivable-spawn driver's old
  // full-parent-env layering; now the detached branch passes `cfg.env` alone unless
  // from-source (#1872), so they must be forwarded EXPLICITLY (forward-if-set, like
  // KOLU_DIAG_DIR). Without this, agent detection silently breaks on any built,
  // forced-detached deployment (the e2e nix-build lane, and any bare/pu prod box that
  // relocates the agent dirs). NOT the #1872 identity class — these are dir paths.
  for (const key of AGENT_DIR_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** The agent-detection dir/db override env keys padi's sensors read (see `daemonEnv`).
 *  Owned by the agent registry (each agent's plugin declares its own keys);
 *  re-exported so `padiBinding.test.ts` can pin that the server→padi hop forwards them. */
import { AGENT_DIR_ENV_KEYS } from "kolu-agents";
export { AGENT_DIR_ENV_KEYS };

/** Resolve how to launch padi: the built wrapper in production (`KOLU_PADI_BIN`),
 *  or the from-source `node --import <tsx> packages/padi/src/daemonBoot/bin.ts` shape in
 *  dev/e2e. Twin of `resolveKavalLaunch`. padi is ALWAYS told its state-root via
 *  `--state-root` (so its kaval + digest follow it) AND its socket via `--socket`
 *  — the EXACT path {@link ensurePadiBinding} already computed with
 *  {@link padiSocketPath} for its own wait side (`createEndpoint`'s `socketPath`,
 *  what `dialPadiHello` dials). This is the single-source fix (the #1713 pattern):
 *  padi's OWN `padiSocketPath(stateRoot, opts.socketOverride)` call
 *  (`daemonMain.ts`) would otherwise re-read `$XDG_RUNTIME_DIR` in ITS process at
 *  spawn time — which can genuinely differ from the binder's reading (e.g. a
 *  transient `systemd-run --user` unit inherits the user manager's OWN default
 *  environment for anything not explicitly `--setenv`'d, so an unset
 *  `XDG_RUNTIME_DIR` in the binder's env does not imply unset in padi's). Passing
 *  the resolved path verbatim makes `padiSocketPath`'s override branch return it
 *  untouched, so construction (here) and expectation (padi's bind) cannot diverge
 *  under ANY env. Also carries the nix-shell whitelist via
 *  `--allow-nix-shell-with-env-whitelist` when set, and the kolu app version via
 *  `--spawn-version` — so spawned PTYs' `TERM_PROGRAM_VERSION` stays the kolu app
 *  version (byte-identical to the pre-cutover in-process spawn), not padi's own
 *  commit hash. Omit the version → padi falls back to its own commit (a standalone
 *  padi with no binder to forward the app version). */
export function resolvePadiLaunch(
  stateRoot: string,
  socketPath: string,
  nixShellWhitelist: string | undefined,
  spawnVersion: string | undefined,
  legacyKavalSocket: string | undefined,
): { binPath: string; args: string[] } {
  const baseArgs = ["--state-root", stateRoot, "--socket", socketPath];
  if (nixShellWhitelist != null)
    baseArgs.push("--allow-nix-shell-with-env-whitelist", nixShellWhitelist);
  if (spawnVersion != null) baseArgs.push("--spawn-version", spawnVersion);
  // The W2.2 upgrade bridge: hand padi the binder's OWN listen-port legacy kaval
  // socket so a first W2.2 boot ADOPTS a running pre-W2.2 kaval instead of leaking
  // it. Passed on EVERY spawn (never import-gated); padi ignores it once its own
  // digest kaval is live, so it is a harmless no-op after the migration converges.
  if (legacyKavalSocket != null)
    baseArgs.push("--legacy-kaval-socket", legacyKavalSocket);

  const wrapper = process.env.KOLU_PADI_BIN;
  if (wrapper) return { binPath: wrapper, args: baseArgs };

  // Dev/e2e: reproduce padi's launcher from source. tsx resolved via the package
  // (not a hoisted .bin), exactly as localDriver.ts does for kaval.
  const require = createRequire(import.meta.url);
  const tsxLoader = pathToFileURL(require.resolve("tsx")).href;
  // packages/server/src/padi/padiBinding.ts → packages/padi/src/daemonBoot/bin.ts
  const binTs = fileURLToPath(
    new URL("../../../padi/src/daemonBoot/bin.ts", import.meta.url),
  );
  return {
    binPath: process.execPath,
    args: ["--import", tsxLoader, binTs, ...baseArgs],
  };
}

/** The padi driver: `survivableSpawnDriver` bound to padi's values. Twin of
 *  `localKavalDriver`. Under systemd-run (`--user`, INVOCATION_ID) so padi's
 *  NESTED kaval lands in its OWN unit that outlives padi restarts; `fromSource`
 *  is the detached escape (`KOLU_PADI_SPAWN=detached` OR no `KOLU_PADI_BIN`) — the
 *  exact twin of kaval's `KOLU_KAVAL_SPAWN`, not a new knob class. It covers dev/
 *  e2e (from-source, already detached) AND a nix-built kolu on a **bare,
 *  non-systemd box** (a `pu` box, a bare container): there `KOLU_PADI_BIN` is
 *  baked so the driver would try `systemd-run --user`, but with no user session
 *  that fails — set `KOLU_PADI_SPAWN=detached` to spawn detached instead. A real
 *  systemd host (kolu under `kolu.service`) needs neither. `inheritParentEnv` is a
 *  SEPARATE decision (env, not launch mode): set only for an actual from-source padi
 *  (`!KOLU_PADI_BIN`) — a bare-box built padi forced detached leaves it false and
 *  gets `cfg.env` alone, so no ambient identity var leaks in (#1872). */
export function localPadiDriver(
  stateRoot: string,
  socketPath: string,
  nixShellWhitelist: string | undefined,
  spawnVersion: string | undefined,
  verbose: boolean,
  legacyKavalSocket: string | undefined,
): DaemonDriver {
  const { binPath, args } = resolvePadiLaunch(
    stateRoot,
    socketPath,
    nixShellWhitelist,
    spawnVersion,
    legacyKavalSocket,
  );
  const forceDetached =
    !process.env.KOLU_PADI_BIN || process.env.KOLU_PADI_SPAWN === "detached";
  const driver = survivableSpawnDriver({
    binPath,
    args,
    env: daemonEnv(stateRoot, verbose),
    unitPrefix: "padi",
    // Force the detached branch for a from-source padi OR a built one a box forces
    // detached; inherit the parent (nix-shell) env ONLY for an ACTUAL from-source padi
    // (`!KOLU_PADI_BIN`) — a built forced-detached padi carries its own wrapper env and
    // must not inherit ours (#1872). The union makes an env-inherit-on-normal-launch
    // unspellable.
    fromSource: forceDetached
      ? { inheritParentEnv: !process.env.KOLU_PADI_BIN }
      : false,
    // P0: the local padi daemon's RAW stderr (native errors / crash stacks pino can't see) →
    // its crash-catcher on the DETACHED (non-systemd) branch; its pino stream rides `padi.log`
    // via the daemon entrypoint's multistream (no flag). Under systemd, stderr → journald.
    stderrLog: padiStderrLogPath(stateRoot),
  });
  // The A8 runtime spawn leash at the REAL padi funnel (F5), twin of `localKavalDriver`:
  // a gate-off vitest worker reaching `localPadiDriver` through helper indirection is
  // refused at the driver's OWN spawn, not just in tests. A strict no-op in production
  // (no `VITEST`); the generic `survivableSpawnDriver` (odu's) stays untouched.
  return {
    // `Effect.suspend` so the leash is re-checked on every RUN of the effect (each
    // recycle), exactly as the old per-call check was — a `spawn` that is a VALUE
    // must not bake its guard in at construction.
    spawn: Effect.suspend(() => {
      assertDaemonSpawnAllowed("a real padi daemon");
      return driver.spawn;
    }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. ensurePadiBinding — the twin of ensureLocalEndpoint (…/ptyHost/index.ts)
// ─────────────────────────────────────────────────────────────────────────────

export interface EnsurePadiBindingOptions {
  /** Explicit state-root override (dev/e2e); else `resolvePadiStateRoot` reads
   *  `KOLU_PADI_STATE_DIR` (required — no silent default; juspay/kolu#1334). */
  stateRoot?: string;
  /** The nix-shell env whitelist forwarded to padi as its CLI flag. */
  nixShellWhitelist?: string;
  /** The kolu app version to stamp as spawned PTYs' `TERM_PROGRAM_VERSION`,
   *  forwarded to padi's `--spawn-version` so the terminal identity stays the kolu
   *  app version (not padi's own commit). Omitted → padi falls back to its own
   *  commit/`dev` (a standalone padi with no binder forwarding the app version). */
  spawnVersion?: string;
  /** The LEGACY per-port kaval socket to hint padi — the binder computes it from its
   *  OWN listen port (`legacyKavalSocketPath(port)`), so a first W2.2 boot ADOPTS the
   *  running pre-W2.2 kaval instead of leaking it. Forwarded to padi's
   *  `--legacy-kaval-socket` on EVERY spawn. Omitting it (a standalone padi bring-up)
   *  disables legacy adoption entirely — the binder is the ONLY hinter, and only of
   *  its own port, so a dev instance at another port is never adopted. */
  legacyKavalSocket?: string;
  /** Forward the server's `--verbose` intent to padi's process as `LOG_LEVEL=debug`
   *  so padi's OWN pino domain logger emits debug — the split-process twin of the
   *  pre-cutover `padiLog.level = "debug"`. Omitted/false → padi honors an explicit
   *  operator `LOG_LEVEL`, else its `info` default. */
  verbose?: boolean;
  /** Reconnect backoff (test hook). */
  reconnectDelayMs?: number;
  /** Invoked with the {@link PadiBindingFatalError} on EVERY dial that reaches a
   *  structurally-unresolvable verdict — a genuine 'refused' convergence outcome
   *  (#1313) or a vanished state root (#2010) — the very first boot dial AND every
   *  later RECONNECT dial alike. Both verdicts are permanent (retrying can never
   *  make an incompatible contract compatible, nor resurrect a deleted workspace),
   *  so they must fail loudly no matter which dial discovers them.
   *
   *  This exists because the composition root's boot `pin()` await only observes
   *  the FIRST dial's rejection: every dial AFTER that runs through the session's
   *  own fire-and-forget reconnect loop (`@kolu/surface-remote`'s `session.ts`,
   *  `launchAttempt`), which deliberately swallows a `connectOnce` rejection into
   *  the state cell and never rethrows it anywhere a caller could observe. Without
   *  this hook, a fatal verdict reached on a reconnect — a second binder taking
   *  over the state root, or the workspace deleted under a live dev server — would
   *  be silently retried as "network" forever, recreating the exact silent spinner
   *  the boot-time fail-fast was meant to kill (and, for a gone root, respawning a
   *  padi that recreates the deleted directory — the #2010 resurrection). The
   *  composition root wires this to the SAME `handlePadiBootFailure` the boot
   *  pin's rejection already reaches, so a first-dial and a later-dial verdict
   *  fail exactly the same way (calling it twice for a first-dial verdict — once
   *  here, once via the boot pin's own catch — is a harmless, deliberate
   *  redundancy, not a bug). */
  onFatalBindingError?: (err: PadiBindingFatalError) => void;
}

/**
 * Non-exported dependency injection for tests (W4.1). Public
 * {@link ensurePadiBinding} always supplies the canonical policy / probe /
 * driver / connect — never a public override knob.
 */
export type PadiBindingDeps = {
  probe: (
    socketPath: string,
  ) => Effect.Effect<ConvergenceProbe<"drainable"> | null, Error>;
  driver: DaemonDriver;
  connect: (socketPath: string) => ReturnType<typeof connectPadi>;
  policy: ReturnType<typeof padiConvergencePolicy>;
};

/** The single local padi host id — the endpoint's status key. Distinct from
 *  kaval's daemon-status key (padi's own `HostLocation` axis, encoded via
 *  `encodeHostLocation` — kaval now lives INSIDE padi). */
export const PADI_HOST_ID = "padi-local";

/**
 * The binder's STRUCTURALLY-UNRESOLVABLE failure class: retrying can never fix
 * it, so looping forever (fail-open's usual stance for a transient boot hiccup)
 * would just be a silent spinner behind the scenes — the ONE outcome the boot
 * acceptance bar forbids (the c9e4af3c fail-fast doctrine). The composition
 * root (`server/src/index.ts`) catches this class specifically — off the boot
 * `pin()` AND via {@link EnsurePadiBindingOptions.onFatalBindingError} on every
 * later reconnect dial — and exits non-zero with the message here, naming the
 * conflict + the remedy, instead of logging a buried error and serving a UI
 * that will never connect. Two members: an adoption refusal (#1313) and a
 * vanished state root (#2010).
 */
export class PadiBindingFatalError extends Error {}

/**
 * A resident padi owns this state root at a `padiSurface` contract this binder
 * cannot speak, and — per #1313 (never kill a running padi) — the binder REFUSED
 * to touch it (left it standing + degraded). Retrying can never make an
 * incompatible contract compatible.
 */
export class PadiAdoptionRefusedError extends PadiBindingFatalError {
  constructor(message: string) {
    super(message);
    this.name = "PadiAdoptionRefusedError";
  }
}

/**
 * The state root this binder pinned at boot no longer exists — the workspace
 * was deleted out from under a running kolu (a dev worktree removed, #2010).
 * Spawning a padi into it would RECREATE the directory (padi's boot mkdirs its
 * log home) and resurrect the very zombie the daemon's own anchor-gone
 * self-reap just collected — so a gone root is terminal for the binder, never
 * a retry. The binder itself CREATED this directory at boot
 * ({@link ensurePadiBinding}), so "missing now" is always proof of deletion,
 * never a fresh-machine first boot.
 */
export class PadiStateRootGoneError extends PadiBindingFatalError {
  constructor(stateRoot: string) {
    super(
      `padi's state root is gone: ${stateRoot} no longer exists — the workspace ` +
        "was deleted while this kolu was still running (e.g. its worktree removed). " +
        "There is nothing left to serve; exiting rather than respawning a padi " +
        "into a recreated empty directory. Restart kolu from a live workspace " +
        "(or point KOLU_PADI_STATE_DIR at one).",
    );
    this.name = "PadiStateRootGoneError";
  }
}

/** The connector's `conn === undefined` failure, classified — extracted as its own
 *  pure function (no I/O, no closures) so the ONE branch-point between "structurally
 *  unresolvable, exit" and "possibly transient, retry" is unit-testable directly off a
 *  hand-built {@link ConvergenceOutcome}, without booting a real padi.
 *
 *  Classification keys off `outcome.anomaly.kind` when present:
 *   - `skew-refused` → fatal {@link PadiAdoptionRefusedError} (#1313 contract skew)
 *   - `cross-supervisor` / `unconverged` → fatal-ish ConnectError with the anomaly
 *     detail (not mislabeled as contract skew)
 *   - everything else (no anomaly) → transient network reconnect
 */
export function padiConnectFailure(
  outcome: ConvergenceOutcome,
  stateRoot: string,
  socketPath: string,
): Error {
  if (outcome.kind === "refused") {
    // anomaly is required on refused — exhaustive fold.
    switch (outcome.anomaly.kind) {
      case "skew-refused":
        return new PadiAdoptionRefusedError(
          "a padi is already serving this workspace at a padiSurface contract this " +
            `kolu cannot speak (state dir: ${stateRoot}; its socket: ${socketPath}) — ` +
            "left standing, never touched (#1313: a binder never kills a running padi). " +
            "If a kolu is already running against it, use that one. To run a second, " +
            "independent instance here, set KOLU_STATE_DIR=<dir> (and " +
            "KOLU_PADI_STATE_DIR=<dir> for an isolated padi too).",
        );
      case "cross-supervisor":
        return new ConnectError(
          `padi cross-supervisor: ${outcome.anomaly.detail} (state dir: ${stateRoot}; socket: ${socketPath}) — ` +
            "another supervisor is respawning this workspace's padi; isolate with " +
            "KOLU_STATE_DIR / KOLU_REMOTE_PADI_STATE_DIR rather than fighting",
          "remote",
        );
      case "unconverged":
        return new ConnectError(
          `padi unconverged: ${outcome.anomaly.detail} (state dir: ${stateRoot}; socket: ${socketPath})`,
          "remote",
        );
      default: {
        // F13: refused.anomaly excludes adopted-stale — impossible arm deleted.
        const _exhaustive: never = outcome.anomaly;
        throw new Error(
          `unreachable refuse anomaly: ${JSON.stringify(_exhaustive)}`,
        );
      }
    }
  }
  // converge left padi standing + degraded (unreachable, or a raced refuse that
  // still holds no connection) — reconnect (network, retry with backoff) rather
  // than crash, matching the pre-S9 scheduleReconnect. NEVER a kill.
  return new ConnectError(
    "padi did not come up (left degraded / refused)",
    "network",
  );
}

/** Report a classified connect failure through the injected `onFatalBindingError`
 *  hook — extracted as its own pure function (no I/O) so the ONE thing that must
 *  hold on EVERY dial (first AND every later reconnect) is unit-testable directly,
 *  without a real session or daemon. Called at the connector's throw sites
 *  themselves (not left to whichever dial's promise a caller happens to await): the
 *  composition root's boot `pin()` only observes the FIRST dial's rejection, and
 *  every later dial runs through the session's own fire-and-forget reconnect loop
 *  (`@kolu/surface-remote`'s `launchAttempt`), which swallows a `connectOnce`
 *  rejection with no rethrow. Calling the hook HERE — synchronously, before the
 *  throw — means a later dial's fatal verdict is reported exactly the same way the
 *  first dial's is, closing that gap. A no-op for every other (retryable)
 *  classification. */
export function reportFatalBindingError(
  err: Error,
  onFatalBindingError: ((err: PadiBindingFatalError) => void) | undefined,
): void {
  if (err instanceof PadiBindingFatalError) onFatalBindingError?.(err);
}

/** The composition root's boot-`pin()` failure handler — extracted so it is
 *  unit-testable without booting the whole server. Distinguishes the fatal class
 *  ({@link PadiBindingFatalError}: structurally unresolvable — an adoption refusal
 *  (#1313) or a vanished state root (#2010)) from every other boot hiccup, which
 *  stays fail-open (the reconnect loop already scheduled its own retry; this only
 *  logs). `deps` are injected (never read `log`/`process.exit` off a module
 *  global) so a test observes the exact calls without a real process teardown. */
export function handlePadiBootFailure(
  err: unknown,
  deps: {
    log: { error: typeof log.error; fatal: typeof log.fatal };
    exit: (code: number) => void;
  },
): void {
  if (err instanceof PadiBindingFatalError) {
    deps.log.fatal({ err }, err.message);
    deps.exit(1);
    return;
  }
  deps.log.error({ err }, "padi endpoint failed to come up at boot");
}

/**
 * Boot the padi binding under the ADOPT-OR-SPAWN-OR-REFUSE policy and return the
 * reconnect-mirror session `reServeSurface` consumes. Twin of `ensureLocalEndpoint`,
 * but:
 *   - calls `ep.adoptOrSpawnOrRefuse()` — a proven `padiSurface` skew REFUSES
 *     (leaves padi standing + degraded), NEVER recycles a running padi (#1313);
 *   - has NO onAdopted/onNotAdopted/onBootSettled hooks — those are padi's OWN
 *     concern now (they run inside `runPadiDaemon`). The binder only establishes +
 *     re-serves the link;
 *   - the binder's own health (padi up/down) rides the re-serve's `connection`
 *     cell, NOT padi's `daemonStatus` collection (padi's own kaval publishes to
 *     THAT, and the re-serve mirrors it) — so this endpoint does not double-publish.
 *
 * Fail-open on boot error: the endpoint already reported `dead`; don't crash the
 * server boot (same stance as `ensureLocalEndpoint`).
 *
 * Public options are domain-only (W4.1) — policy/probe/driver/connect are always
 * the canonical padi values. Tests inject via {@link ensurePadiBindingWith}.
 */
export function ensurePadiBinding(opts: EnsurePadiBindingOptions): PadiSession {
  const binderBuildId = currentPadiBuildId();
  return ensurePadiBindingWith(opts, {
    policy: padiConvergencePolicy(binderBuildId),
    probe: probeDaemonIdentity({
      capability: "drainable",
      drainCeilingMs: PADI_DRAIN_TEARDOWN_CEILING_MS,
    }),
    driver: null, // resolved after home is known
    connect: (path) => connectPadi(path),
  });
}

/**
 * Package-internal entry with injectable deps (W4.1). NOT a public production
 * API — deep-import for tests only. Public {@link ensurePadiBinding} always
 * supplies canonical padi values.
 *
 * `deps.driver: null` means "build localPadiDriver after home is resolved"
 * (the public wrapper cannot know the socket path before home discovery).
 */
export function ensurePadiBindingWith(
  opts: EnsurePadiBindingOptions,
  deps: Omit<PadiBindingDeps, "driver"> & {
    driver: DaemonDriver | null;
  },
): PadiSession {
  const stateRoot = resolvePadiStateRoot(opts.stateRoot);
  // The binder OWNS the state root's creation, once per boot. This is what makes
  // the connector's gone-root check below sound on a fresh machine: after this
  // line the root exists, so a LATER dial finding it missing is always proof of
  // deletion (#2010), never a first boot that hasn't created it yet. (padi's own
  // boot also mkdirs its log home inside — this is the supervisor-side twin, not
  // a new behavior for a normal boot.)
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  // DISCOVER a resident before computing our own drawer (the #1713 adopt-path
  // sibling's fix): `residentPadiSocket` reads back the `state-root` manifest a
  // running padi wrote about ITSELF, across every drawer this host could
  // plausibly have registered one under (this process's own env, the /tmp
  // fallback, and the systemd-standard `/run/user/$UID` — the last checked even
  // when THIS process's own `$XDG_RUNTIME_DIR` is unset). A manifest match wins
  // over our own-env guess unconditionally, so an XDG-unset kolu ADOPTS a
  // resident serving at XDG instead of waiting at a drawer nobody is listening
  // in. No resident found (a genuine fresh boot) → fall back to our own-env
  // socket, unchanged from before — the single-source-of-truth path the SPAWN
  // side (`resolvePadiLaunch`'s `--socket`) already threads verbatim.
  // Discover a resident first (may live under a different XDG drawer); absorb
  // into home construction so gate/socket stay co-located — no hand-joined pair.
  const home = padiRuntimeHome(stateRoot, residentPadiSocket(stateRoot));

  // The endpoint reports degraded/dead via `onStatus`; the connector routes that to the
  // CURRENT dial's `closed`, so `makeSession`'s loop reconnects (re-runs converge). The
  // endpoint holds ONE connection and does NOT self-reconnect — the loop owns that.
  let currentClosed: ((info: ClosedInfo) => void) | null = null;
  // Standing convergence anomaly from the last converge — surfaces via
  // `convergence()` (adopted-stale when the budget is spent, etc.). Null when clean.
  let standingConvergence: PadiConvergence | null = null;
  // The #2146 toolchain-drift pre-check runs ONCE per binder boot: drift can
  // only arise when the SUPERVISOR's build changes, which is a boot. A per-dial
  // check would re-read the record on every reconnect for no possible new answer.
  let toolsBakeChecked = false;
  const driver =
    deps.driver ??
    localPadiDriver(
      stateRoot,
      home.socketPath,
      opts.nixShellWhitelist,
      opts.spawnVersion,
      opts.verbose ?? false,
      opts.legacyKavalSocket,
    );
  const osfactsBin = bakedOsFactsBin("KOLU_OSFACTS_BIN");
  const ep = createEndpoint<
    PadiDaemonClient,
    PadiHelloIdentity,
    PadiConnectionMetadata
  >({
    hostId: PADI_HOST_ID,
    home,
    // ONE axis — where this program's osfacts binary lives — resolved ONCE, at
    // composition, and bound to BOTH OS-fact injects: a missing bake is a loud
    // boot failure, never a surprise during a squatter recovery that is already
    // coping with a wedged endpoint. Two spellings of the env var and two
    // resolution timings on adjacent lines is how the two drift apart.
    readProcessIdentity: (pid) => processIdentityAsync(osfactsBin, pid),
    readSocketHolders: osfactsSocketHolders(osfactsBin),
    readProcessState: processStateReader(osfactsBin),
    // Policy stated once — baked identity + Cap-gated budget. The only boot verb is
    // `converge(ep)`; boot methods are internal.
    policy: deps.policy,
    // padi converges its kaval BEFORE it binds, so its socket can be up to one
    // silence bound and one kill later than a plain daemon's. Derived in padi.
    socketReadyMs: PADI_SOCKET_READY_MS,
    probe: (socketPath) => deps.probe(socketPath),
    driver,
    // the framework hands you the path
    connect: (path) => deps.connect(path),
    log,
    onStatus: (_hostId, status) => {
      // A down/terminal close ends the current dial → resolve its `closed` so
      // the session loop reconnects. connecting/connected/restarting are
      // transient warmth the loop's own state covers; the binder's health
      // rides the re-serve `connection` cell, so there is nothing to publish to
      // daemonStatus. The `incompatible` arm (SK4 — the refuse-policy verdict a
      // skewed padi survivor now reports instead of `degraded`) is covered
      // because the states' HOME classification (`ENDPOINT_STATE_DOWN` in
      // `@kolu/surface-daemon-supervisor`) marks it down — missing it there
      // would strand `closed` unresolved and stop the session loop reconciling,
      // which is exactly why the classification is total at the home rather
      // than hand-spelled per consumer.
      if (isDownEndpointState(status.state)) {
        const resolve = currentClosed;
        currentClosed = null;
        // `Endpoint`'s in-process daemon link died with NO child process — a
        // both-null `{kind: "exit"}` here would render as "agent exited
        // code=null", the process-exit story for a death that was never a
        // process exit. `endpoint-down` is the honest variant for exactly
        // this case (see `ClosedInfo` in `@kolu/surface-remote/session`).
        resolve?.({ kind: "endpoint-down" });
      }
    },
  });

  // SELF-CONVERGE (pre-connect): the only boot verb. Policy + budget live on the
  // endpoint (budget survives adopts across dials of this boot).
  const convergePadi = Effect.gen(function* () {
    const outcome = yield* converge(ep);
    // Framework anomaly rides the wire as-is (PadiConvergence re-derives the
    // framework shape). No converter.
    standingConvergence = outcomeAnomaly(outcome);
    // Preserve the #1670 build-change breadcrumb — the binder's OWN domain line. The
    // adoption-padi-upgrade VM arm greps `padi build change on boot: running=<hex>`.
    if (outcome.kind === "drained-replacing" && outcome.axis === "build") {
      const expectedBuild = buildLabel(deps.policy.baked.build);
      log.info(
        {
          binderBuildId: expectedBuild,
          runningBuild: buildLabel(outcome.running.build),
          running: outcome.running,
        },
        `padi build change on boot: running=${buildLabel(outcome.running.build)} expected=${expectedBuild}` +
          " — draining the survivor once (persist + exit; its kaval + PTYs survive) and " +
          "respawning this binder's own build (drain-on-build-mismatch, #1670).",
      );
    }
    return outcome;
  });

  // The LOCAL transport CONNECTOR (`endpointConnector`, a kolu-server leaf): self-
  // converge, then hand the loop the endpoint's held connection, scoped to the padi
  // sibling (the pump mirrors `/surface/padi/*`; `identity()` reads its `system.identity`).
  //
  // The BODY is an Effect — everything it composes (`converge`, the endpoint's own
  // verbs) is one — and it is run exactly once, at the plug below.
  const connectorEffect = (
    ctx: Parameters<Connector<PadiSurfaceClient>>[0],
  ): Effect.Effect<Connection<PadiSurfaceClient>, unknown> =>
    Effect.gen(function* () {
      ctx.connecting();
      // The gone-root fail-fast (#2010), checked at the top of EVERY dial — the
      // binder created the root at boot (above), so ENOENT here is proof the
      // workspace was deleted while this kolu ran. Converging would respawn a
      // padi whose boot RECREATES the directory, resurrecting the zombie its own
      // anchor-gone self-reap just collected; reported through the same hook a
      // reconnect-dial adoption refusal uses, so the composition root exits loud
      // no matter which dial discovers it. Same ENOENT-only proof as the daemon
      // side (`anchorGone`, single-sourced in `@kolu/surface-daemon`). A deletion
      // landing in the check→spawn window is a DOCUMENTED RESIDUAL, not
      // engineered around: the spawned padi
      // recreates the dir, its own anchor poll reaps it within two ticks, and the
      // reconnect dial that follows lands back here — one bounded extra cycle,
      // never a leaked class.
      if (anchorGone(stateRoot)) {
        const gone = new PadiStateRootGoneError(stateRoot);
        reportFatalBindingError(gone, opts.onFatalBindingError);
        return yield* Effect.fail(gone);
      }
      // ── Toolchain-drift pre-check (juspay/kolu#2146), once per binder boot ──
      // The kit's build axis cannot see the agent-tools bake (an env fact, not a
      // dependency edge of padi's source closure), so a padi surviving a kolu
      // upgrade keeps stamping its dead build's toolchain — the stale `kolu`
      // shadow — into every NEW terminal. The daemon records its bake beside its
      // manifest; when a resident's record names a different toolchain than this
      // build forwards (`daemonEnv`'s unconditional forward), drain it once
      // (persist + exit; its kaval + PTYs survive) so the converge below
      // respawns it with the current bake. Same-machine comparison only — the
      // ssh binder must never run this (see agentToolsBake.ts).
      if (!toolsBakeChecked) {
        toolsBakeChecked = true;
        const ownBake = process.env[AGENT_TOOLS_BAKE_ENV] ?? "";
        const drift = yield* drainResidentOnAgentToolsBakeDrift({
          runtimeDir: home.dir,
          socketPath: home.socketPath,
          ownBake,
          // Same-build residents only — a foreign build is the kit's own axis
          // (its breadcrumb below, its budget), never this pre-check's.
          ownBuildId: currentPadiBuildId(),
          probe: deps.probe,
        });
        if (drift.kind === "drained") {
          log.info(
            { recorded: drift.recorded, ownBake },
            `padi toolchain change on boot: recorded=${drift.recorded} expected=${ownBake}` +
              " — draining the survivor once (persist + exit; its kaval + PTYs survive) and " +
              "respawning with this build's toolchain (drain-on-tools-drift, #2146).",
          );
        } else if (
          drift.kind === "probe-failed" ||
          drift.kind === "drain-failed"
        ) {
          // Surfaced loudly, then fail open into the ordinary converge: an
          // unreachable or undrainable resident is exactly what the kit's own
          // probe/budget machinery is built to classify.
          log.warn(
            { recorded: drift.recorded, ownBake, error: drift.error },
            `padi toolchain drift detected but ${drift.kind === "probe-failed" ? "the probe failed" : "the drain did not take"} — proceeding to converge`,
          );
        }
      }
      const outcome = yield* convergePadi;
      const conn = ep.current();
      if (conn === undefined) {
        // Classified by the extracted, unit-testable `padiConnectFailure`: a genuine
        // `"refused"` contract skew (#1313) is FATAL (a distinguished error the
        // composition root's boot `pin()` catches specifically, to exit loudly with the
        // conflict + the remedy); everything else reconnects (network, retry with
        // backoff), matching the pre-S9 scheduleReconnect. NEVER a kill.
        const err = padiConnectFailure(outcome, stateRoot, home.socketPath);
        // Report a fatal refusal HERE, synchronously, on every dial this connector
        // ever runs — not just whichever dial a caller happens to await. Reconnect
        // dials run through the session's own fire-and-forget loop and would
        // otherwise swallow this failure silently (see `onFatalBindingError`'s doc).
        reportFatalBindingError(err, opts.onFatalBindingError);
        return yield* Effect.fail(err);
      }
      // The far-end clock offset is no longer hand-measured here: `makeSession` samples
      // it off the framework-reserved `system.clockNow` at admit and carries it on the
      // session's own `connected` state (a keyed map reads it there).
      const closed = new Promise<ClosedInfo>((resolve) => {
        currentClosed = resolve;
      });
      return {
        client: scopePadiSurface(conn.client),
        // The link's own tag-keyed dispatch, carried so a consumer can reach a
        // SECOND tag prefix over the SAME link — which is how the odu sibling is
        // reached (`index.ts`'s `entryDispatch` forwards `surface/odu/*` down
        // it): one connection, two contracts. The ssh arm has always carried it;
        // the local arm dropped it, which made the sibling reachable on a remote
        // host and dark on this one.
        dispatch: conn.client.dispatch,
        closed,
        // The FROZEN control-core hello round-trip — the liveness probe the watchdog
        // uses. `isAlive` is `@kolu/surface-remote`'s Promise-shaped plug (the session
        // layer this campaign records as its residual), and the hello is an Effect, so
        // the crossing rides the SAME sanctioned run edge as the connector itself —
        // `runAtSessionPlug` below, not a second one.
        isAlive: () =>
          runAtSessionPlug(
            Effect.asVoid(conn.client.control.surface.core.hello()),
          ),
        // The LOCAL arm's same-box life-oracle (#1776): read padi's OWN pid gate and
        // consult the process table directly (`gatePid` + `isHolderLive` = `kill(pid,0)`,
        // the canonical helpers). This is the superior authority a same-box arm has that
        // the ssh arm cannot: when the `isAlive` hello goes SILENT under CPU load, the
        // watchdog asks "is the padi process actually gone, or just slow?" — alive → don't
        // force-cycle a merely-slow link (the wedge #1776 fixes); gone → force-cycle now.
        // The ssh connector supplies no such oracle (its heartbeat stays its only signal).
        //
        // SYNC read on the serving loop is deliberate and safe here
        // (`no-sync-blocking-on-the-serving-loop` carve-out): `gatePid` reads a bytes-long
        // pid file on the local runtime tmpfs (`XDG_RUNTIME_DIR`) — a microsecond read — and
        // this oracle fires ONLY from the watchdog's `onStale`, i.e. on a heartbeat TIMEOUT
        // (a rare event: a healthy probe answers and `onStale` never runs; even a wedged
        // link only re-fires it ~once per 25s cycle), never per request. It stays
        // SYNCHRONOUS by design — the ruling's synchronous predicate — rather than promoting
        // the whole oracle path to `Promise<boolean>` for a fast local tmpfs read.
        processAlive: () => {
          const pid = gatePid(home.gatePath);
          return pid !== undefined && isHolderLive(pid);
        },
        teardown: () => conn.dispose(),
      };
    });

  /**
   * THE local arm's Promise edge — one function, one `Effect.runPromise`, named so
   * the boundary is countable (governance: `packages/tests/governance/runEdges.ts`).
   *
   * `@kolu/surface-remote`'s reconnect loop asks for `Connector<C> = (ctx) =>
   * Promise<Connection<C>>` and OWNS the connection it gets — re-invoking the plug on
   * its own schedule, tearing the result down through `teardown`. That session layer
   * is Promise-shaped by public contract and is this campaign's recorded residual, so
   * the crossing cannot be composed away from this side: kolu-server's convergence is
   * Effect-native all the way down to `converge(ep)`, and this is where it meets a
   * seam it does not own. The `isAlive` plug above rides the same function for the
   * same reason, so the boundary stays ONE site rather than two.
   */
  const runAtSessionPlug = <A>(
    program: Effect.Effect<A, unknown>,
  ): Promise<A> => Effect.runPromise(program);

  const connector: Connector<PadiSurfaceClient> = (ctx) =>
    runAtSessionPlug(connectorEffect(ctx));

  // The LOCAL endpoint arm — `Prov = never` (no provisioning phases): the local
  // daemon is already here, nothing to provision or probe, so `initialConnection` can
  // ONLY be "connecting" and this session's state can NEVER contain a provisioning
  // phase ("probing"/"provisioning"). `makeSession<_, never>` makes
  // `initialConnection: "probing"` a COMPILE error here — the illegal state is
  // unrepresentable, not merely unused (juspay/kolu#1716). The `Session<_, never>` is
  // still assignable to the pool's heterogeneous `Session` slot (a local session
  // satisfies the full contract by never emitting a provisioning phase).
  const base: Session<PadiSurfaceClient, never> = makeSession<
    PadiSurfaceClient,
    never
  >({
    connectOnce: connector,
    initialConnection: "connecting",
    reconnectDelayMs: opts.reconnectDelayMs,
    label: PADI_HOST_ID,
    // The session dispatches severity internally on the receiver (SK1) — no
    // consumer-side method extraction (the unbound-`this` pino crash class).
    log,
  });

  // NB: this builds the session but does NOT dial — the loop warms on the first `pin()`.
  // The composition root (`index.ts`) BOOT-AWAITS that pin for the LOCAL arm before it
  // serves browsers (the pre-S9 stance), so the first re-served-surface request meets a
  // live upstream. Keeping `ensurePadiBinding` side-effect-free lets the arm's unit tests
  // observe `convergence()`/`identity()`/`renew()` with no real padi spawned.
  return asPadiSession(base, {
    // Standing anomaly from the last `converge(ep)` — budget-exhausted local adopt
    // surfaces as `adopted-stale` (previously inexpressible; the fence collapsed it
    // to a silent adopt). Null when the bind is clean.
    convergence: () => standingConvergence,
    // Same parity: the local arm has no drv-resolution/skew channel (no ssh, no arch
    // probe, no baked agent source) and its OWN contract-skew refusal is FATAL at boot
    // (`PadiAdoptionRefusedError`, never a live down-session to publish a cause for)
    // — nothing here to classify.
    entryFailedDetail: () => null,
    /** DRAIN the bound padi (the "restart" verb): invoke the FROZEN control core's
     *  `drain` over the endpoint's held connection — padi persists + exits, its kaval +
     *  PTYs survive, the socket closes → the loop reconnects. NEVER a kill-9. The
     *  RPC/socket-close race is handled by the shared {@link drainViaControlCore}. */
    renew: () =>
      Effect.suspend(() => {
        const conn = ep.current();
        return conn === undefined
          ? Effect.fail(
              new Error(
                "padi is not bound — cannot drain (the daemon is down)",
              ),
            )
          : drainViaControlCore(conn);
      }),
  });
}

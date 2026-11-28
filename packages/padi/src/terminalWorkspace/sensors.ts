/** The per-terminal awareness PRODUCER — memoryless and effectful. It owns
 *  transient DERIVATION working state (the agent watchers, the last-emitted agent
 *  mirror, the recognized-agent basename, the git→PR wire, the screen-scrape poll,
 *  the adapter registry — all re-seeded empty each start) and EMITS per-field
 *  `TerminalEvent`s through `emit`. It takes NO seed and touches no host
 *  store: it cannot CONSTRUCT the memory facts (`lastActivityAt` /
 *  `promptedAt`), so however buggy / restarted / hostile its stream, it
 *  cannot overwrite a remembered fact — the fence is the EMIT TYPE (`TerminalSnapshot`),
 *  not a runtime mutator split. padi folds the stream into a `TerminalState`
 *  (`./fold.ts`, with memory on the host clock); a memoryless dashboard consumer
 *  folds the snapshot half only.
 *
 *  ## The invariant
 *
 *  **PTY output is a sensor. Nothing that executes may read a value whose
 *  provenance is PTY bytes.** The `commandRun` tap therefore emits NOTHING: it
 *  re-samples the foreground (an agent forks a beat after the mark) and its head
 *  basename feeds the adapters' shim hint. What a wake replays is the live agent
 *  process's allowlisted argv, read from the OS (`readProcessSnapshot`), which
 *  rides the `agent` event.
 *
 *  Producer:
 *
 *    cwd:<id>          ─►  git watcher           ─►  PR watcher        emit pr
 *                          emit git
 *    title:<id>        ─►  process observer                           emit foreground
 *    title/cwd/cmd     ─►  agent detector ×8                          emit agent (Known<>, argv)
 *                          (presence from the foreground alone; the
 *                          session's watcher refines it)
 *    screenSettled:<id> ─► agent detector (starting/prompted → fresh)
 *    submitted:<id>    ─►  agent detector (starting/fresh → prompted)
 *    commandRun:<id>   ─►  agent-command tracker (sensor only: hint + re-sample)
 *    programStatus:<id> ─► agent detector, for an adapter that reads it
 *                          (shown = apply(latest watcher info, latest records))
 *    ports:<id>        ─►  port sensor (dedup)                        emit ports
 *                          (fed host-wide by padi's port sampler, not by a pty tap)
 *
 *  Note on the git→PR pipe: the PR sensor chains off the `GitInfo` the git sensor
 *  emits. That channel is an internal sensor-to-sensor wire, NOT a host input —
 *  `startSensors` constructs it itself and hands it to just those two
 *  sensors, so hosts plug in only the channels they actually drive (the five pty-host taps plus the host-wide `ports` feed).
 *
 *  ## Host contract
 *
 *  `inputs.cwd` is the spawn-time cwd, read once at start and not re-read;
 *  subsequent cwd changes flow ONLY through `signals.cwd`. Hosts must publish
 *  every cwd change to that channel. Any host that satisfies the
 *  `SensorSignals` shape and publishes cwd will get correct agent / git
 *  resolution. The MRUs (recent repos / recent agents) and recency are kolu's
 *  fold-side concern now — the producer emits the raw `git` observation and the
 *  structured `agent` observation, and kolu decides what to remember.
 */

import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentInfoShape,
  AgentAdapter,
  AgentTerminalState,
  AgentWatcher,
} from "anyagent";
import { agentNameHint, matchesAgent, stableFlagTokens } from "anyagent";
import type { ForgeAdapter, PrResult } from "anyforge";
import { parseRemoteHost, subscribePr } from "anyforge";
import { AGENT_PLUGINS } from "kolu-agents";
import {
  type AgentKind,
  agentCliGrammar,
  agentPresence,
  isAgentBinaryName,
  isAgentKind,
  isAgentPresence,
} from "kolu-agents/vocab";
import {
  type ProcessSnapshot,
  readProcessSnapshot,
  runInChildScope,
} from "kolu-io";
import { subscribeGitInfo } from "kolu-git";
import type { GitInfo } from "kolu-git/schemas";
import { githubForgeAdapter } from "kolu-github";
import type { ForegroundSample } from "kaval";
import {
  NO_PROGRAM_STATUS,
  type ProgramStatusRecord,
} from "@kolu/terminal-protocol";
import { type Channel, inMemoryChannel } from "@kolu/surface/server";
import type { Logger } from "pino";
import type {
  AgentInfo,
  AgentObservation,
  TerminalEvent,
  PrUnavailableSource,
  TerminalGrid,
  TerminalId,
  TerminalPorts,
} from "@kolu/terminal-vocab/schema";
import {
  AgentInfoSchema,
  gitFactOf,
  gridsEqual,
  portsEqual,
} from "@kolu/terminal-vocab/schema";
import { Schema } from "effect";
import { agentIdentityChanged, sameArgv } from "./fold.ts";
import { askerLabel } from "../diagnostics/askers.ts";
import { claimSession, releaseTerminal } from "./sessionOwnership.ts";

/** The engine's transient agent working state — the last-emitted agent value (the
 *  mirror that replaces the old `record.meta.agent` read-back) and the recognized
 *  agent basename at the foreground right now. Re-seeded empty each start (a
 *  producer is memoryless); shared across the three adapter detectors + the
 *  agent-command tracker so they coordinate one agent field without a host store. */
interface AgentEngineState {
  /** The last agent OBSERVATION the engine emitted — info + the live process's
   *  allowlisted argv, as ONE value. It is both the publish-if-changed baseline
   *  (so a same-identity sample that finally reads flags is a NEW observation) and
   *  the cross-adapter ownership narrow (which adapter, if any, owns the tile). */
  mirror: AgentObservation | null;
  /** Basename of the agent-binary head token the last PTY command mark named
   *  (e.g. "claude"), set by the agent-command tracker and read by the
   *  detectors' `matchesAgent` shim gate. It is a HINT read off PTY bytes: it can
   *  only ever be compared against a known agent name, never executed. Null when
   *  no mark has been seen (shell idle / a line with no head token). */
  currentAgent: string | null;
  /** When the terminal's CURRENT agent run began — the fact the session-ownership
   *  arbiter anchors stickiness to (`sessionOwnership.ts`). One per TERMINAL, not
   *  one per adapter: all four detectors watch the same foreground, so four
   *  private copies would be four `Date.now()` readings of one event that could
   *  disagree about which sessions predate it. Re-seeded empty each start, like
   *  every other field here. */
  episode: AgentEpisode;
  /** The foreground process's argv + env, read AT MOST ONCE per foreground
   *  SAMPLE and shared by every one of this terminal's detectors.
   *
   *  Keyed on the sample's object identity rather than a tick counter because
   *  one `ForegroundSample` is published to every registered adapter's channel:
   *  the first reconcile to ask pays the `/proc` read and the others read the
   *  answer. A sample lasts until the foreground process or pid CHANGES, which
   *  is usually the whole agent run — and that is sound precisely because argv
   *  and environ are fixed at exec, so the sample is what names the pid in the
   *  first place.
   *
   *  Only a SUCCESSFUL read is held. A failure folds to `null` for reasons that
   *  are not facts about the process (a transient EACCES/EMFILE, a `hidepid`
   *  host), and a null cached for a whole run would blind agent detection for
   *  that run — so `value` is never null here, and a failed read simply leaves
   *  the slot as it was.
   *
   *  Before this, each adapter called `readProcessSnapshot` itself: two full
   *  `/proc/<pid>` reads (the whole environ, split into a fresh object) per
   *  adapter per terminal per reconcile, which the #2286 profile measured at
   *  16% of padi's busy time. */
  procSnapshot: {
    sample: ForegroundSample;
    value: ProcessSnapshot;
  } | null;
  /** The last thing padi SAW happen to the current foreground process's
   *  screen and input — the facts that separate the three presence states: no
   *  step for this pid is an agent `starting` (its screen still being drawn),
   *  `settled` is one that is `fresh` (up, nothing submitted since), and
   *  `submitted` is one that is `prompted` (handed something, no transcript
   *  yet). Written when the host reports a settle (`SensorSignals
   *  .screenSettled`) or a submit (`SensorSignals.submitted`), and compared
   *  with the CURRENT foreground pid, so a new agent process in the same
   *  terminal starts over without anything having to clear it. The latest
   *  wins: a submit after a settle is a prompt, a settle after a submit is a
   *  screen that went quiet again with nothing to show for it. Per TERMINAL,
   *  like `episode`: one foreground, one screen, one input. */
  presenceStep:
    | { readonly pid: number; readonly saw: "settled" | "submitted" }
    | undefined;
  /** Each agent detector's "the step moved — republish your presence if it is
   *  yours", registered while the detector runs. The step is ONE terminal-level
   *  fact recorded by ONE writer ({@link startPresenceStepSensor}); the
   *  detectors own only the mirror, so this is how the writer reaches them. */
  presenceListeners: Set<() => void>;
}

/** The terminal's current agent run, as the ownership arbiter needs to see it. */
interface AgentEpisode {
  /** Epoch-ms the run began, or null when kolu cannot honestly say. */
  since: number | null;
  /** The foreground pid the run began with — the transition this was stamped on. */
  pid: number | undefined;
  /** Has a REAL sample shown this terminal's shell idle? Only then can kolu
   *  claim to have WATCHED an agent start here. Until it has, an agent in the
   *  foreground was already running before padi looked (an adopted terminal, a
   *  padi restart), and `Date.now()` would date the OBSERVER rather than the
   *  harness — stamping the episode AFTER that harness's own session was
   *  written, marking it a leftover, and freeing the terminal to trade it away
   *  for a stranger's newer session. That is #2057's own second symptom, so the
   *  honest answer there is null. */
  watchedShellIdle: boolean;
}

/** A fresh, empty engine state — the producer is memoryless, so this is what
 *  every start begins from. Exported because the sensor tests construct one too,
 *  and a literal copied per call site is a field they each have to learn about. */
export function freshAgentEngineState(): AgentEngineState {
  return {
    mirror: null,
    currentAgent: null,
    episode: { since: null, pid: undefined, watchedShellIdle: false },
    procSnapshot: null,
    presenceStep: undefined,
    presenceListeners: new Set(),
  };
}

/** Per-terminal signals the sensors subscribe to. The host (`padi`, serving
 *  a local or remote host) creates a fresh in-memory channel of each kind
 *  per terminal and feeds them from the pty-host's tap streams; a remote
 *  pty-host serves the same taps. */
export interface SensorSignals {
  cwd: Channel<string>;
  title: Channel<string>;
  /** Preexec command marks — RAW PTY BYTES, the host replaying the last one on
   *  subscribe so a late/restarted sensor still learns it. The mark is a SENSOR:
   *  the agent-command tracker takes its head basename as a shim hint and
   *  re-samples the foreground; nothing here can become a command. */
  commandRun: Channel<string>;
  /** This terminal's Program Status records (OSC 7501), the WHOLE set per
   *  event — the host replays the current set on subscribe. RAW PTY BYTES'
   *  conclusions: an adapter's `programStatus.apply` may change the state a
   *  tile shows from them, and nothing else reads them. */
  programStatus: Channel<readonly ProgramStatusRecord[]>;
  /** Foreground samples (`{process, foregroundPid}`) from pty-host's
   *  foreground tap — the channel form of the old synchronous
   *  `ptyHandle.process` / `.foregroundPid` reads, so the sensor set works across a
   *  socket. The host pushes a current snapshot first, then changes. */
  foreground: Channel<ForegroundSample>;
  /** This terminal's listening TCP ports, re-sampled WHOLE each pass by the
   *  host's port sampler (`ports/sampler.ts`).
   *
   *  The odd tap out, and deliberately so: the other four are per-terminal streams
   *  the pty-host serves, while ports come from ONE host-wide scan the host
   *  partitions across every terminal (a single `/proc` pass, not N). The channel
   *  is how that host-wide fact re-enters the per-terminal producer, so the port
   *  sample folds through the SAME emit → fold → snapshot path as every other
   *  field instead of a second write seam into the registry. */
  ports: Channel<TerminalPorts>;
  /** This terminal's pty grid, published by padi's own resize path — not a
   *  pty-host tap. Same shape as `ports`: fed by the host rather than observed
   *  from the child, because padi performs every resize and is therefore the
   *  only thing that knows one happened. */
  grid: Channel<TerminalGrid>;
  /** The host saying this terminal's agent, while `starting` or `prompted`,
   *  has gone quiet — its screen has settled. Fed by padi's effective-finish
   *  quiet machinery (`activity/finishQuiet.ts` — the same kaval output-edge
   *  window that tells a just-stopped agent from a finished one), not by a
   *  pty-host tap and not by a timer of the producer's own: the producer has no
   *  byte-motion feed, and a second quiet clock would be a second answer to
   *  "has it gone quiet?". The agent detectors read it to move the presence to
   *  `fresh`. */
  screenSettled: Channel<void>;
  /** The host saying a write it delivered to this terminal SUBMITTED (one of
   *  the registry's submit keys, typed outside a paste — `@kolu/terminal-protocol`'s
   *  `createSubmitScanner`). Fed by padi's own input seam, which every
   *  keystroke crosses; the producer sees no input. Recorded once per terminal
   *  ({@link startPresenceStepSensor}) to move a presence to `prompted`. */
  submitted: Channel<void>;
}

/** Read the terminal's current rendered screen as VT-resolved plain text — the
 *  one optional host input the producer takes (besides the taps). Provided by
 *  padi wherever it can reach the PTY screen buffer (local or remote host,
 *  via pty-host's `getScreenText`). Async + host-supplied, so the producer keeps
 *  its zero *synchronous* dependency on the PTY host. Drives
 *  `AgentAdapter.screenScrape` promotion (Claude's `AskUserQuestion` /
 *  `ExitPlanMode` — #905); without it, screen scrape is simply inactive.
 *
 *  `tailLines` reads only the last N rendered lines: the screen-scrape detector
 *  inspects just the screen bottom, so the poll asks for exactly its tail rather
 *  than the whole (up to 50k-line) buffer. Required, not optional, on the type:
 *  the only caller always passes its detector's `tailLines` (a `number`); leaving
 *  it optional would let a host map an omitted count to a `tail`-with-no-`lines`
 *  request the pty-host wire schema rejects. */
type ReadScreenText = (tailLines: number) => Promise<string>;

// ── Foreground process observer ──────────────────────────────────────

function processBasename(proc: string): string {
  return path.basename(proc);
}

function startForegroundSensor(
  terminalId: TerminalId,
  signals: SensorSignals,
  pid: number,
  commandRooted: boolean,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  const plog = log.child({ provider: "process", terminal: terminalId });
  // Foreground `{name, title, shell}` — one concept, coherent fields, so it's one
  // value not scattered bindings. The name and `shell` are tracked from
  // `signals.foreground` (the pty-host tap) rather than read synchronously
  // off a handle — so this works when pty-host lives across a socket; `shell` is
  // `isShellIdle`'s answer, the same one the agent detectors read; the
  // title is tracked from `signals.title`. `current` is what we've snapshot;
  // `published` is what we last wrote, so `recompute` republishes only on a
  // real change.
  type FgState = { name: string | null; title: string | null; shell: boolean };
  const current: FgState = { name: null, title: null, shell: false };
  let published: FgState = { name: null, title: null, shell: false };
  plog.debug("started");

  function recompute() {
    if (
      current.name === published.name &&
      current.title === published.title &&
      current.shell === published.shell
    )
      return;
    plog.debug(
      { from: published.name, to: current.name, title: current.title },
      "foreground changed",
    );
    published = { ...current };
    emit({
      kind: "foreground",
      foreground:
        current.name === null
          ? null
          : { name: current.name, title: current.title, shell: current.shell },
    });
  }

  const cleanupForeground = signals.foreground.consume({
    onEvent: (fg) => {
      current.name = processBasename(fg.process);
      current.shell = isShellIdle(fg.foregroundPid, pid, commandRooted);
      recompute();
    },
    onError: (err) => plog.error({ err }, "foreground subscription failed"),
  });
  const cleanupTitle = signals.title.consume({
    onEvent: (title) => {
      current.title = title;
      recompute();
    },
    onError: (err) => plog.error({ err }, "title subscription failed"),
  });
  return () => {
    cleanupForeground();
    cleanupTitle();
    plog.debug("stopped");
  };
}

// ── Listening-port sensor ─────────────────────────────────────────────

/** Emit this terminal's listening ports, dropping a sample structurally equal to
 *  the last one emitted.
 *
 *  The dedup is the whole reason this is a sensor rather than a direct write from
 *  the host's sampler: a seconds-cadence scan re-derives the SAME set on almost
 *  every pass, and an undeduplicated emit would publish a fresh array — and push a
 *  fresh reference through the surface and into SolidJS — forever, for every
 *  terminal, whether or not anything changed. It lives per-terminal (rather than as
 *  one mirror in the sampler) so the baseline dies WITH the terminal: there is no
 *  map of last-known samples to prune when a terminal closes, and a re-keyed
 *  terminal cannot inherit a stale one.
 *
 *  The baseline seeds `unknown`, matching `seedSnapshot` — so the first
 *  SUCCESSFUL scan always emits, even onto an empty set, because "we looked and
 *  there is nothing" is news against "we have never looked". Repeated blind passes
 *  stay quiet, and so does a repeated identical known sample.
 *
 *  Exported for its own producer-level test (as `startAgentSensor` is): the churn
 *  guard is the whole point of the sensor, and driving it through the full
 *  `startSensors` would drag in git watchers and four agent adapters to observe one
 *  channel. */
/** Emit this terminal's pty grid, dropping a sample equal to the last emitted.
 *
 *  Same shape and same reason as {@link startPortSensor}: the feed is padi's own
 *  (every resize goes through it), and the dedup lives per-terminal so the
 *  baseline dies WITH the terminal rather than in a map somebody has to prune.
 *
 *  What it is FOR is the viewer that lost last-attach-wins. Attaching is a write
 *  on a shared pty, so a second viewer gets reflowed under the first — and the
 *  byte stream cannot say so, because a snapshot rides the initial attach and an
 *  overflow re-attach and nothing else. Publishing the grid on the RECORD gives
 *  every mirror a fact to observe, so it can re-attach and be sized honestly. */
export function startGridSensor(
  terminalId: TerminalId,
  signals: SensorSignals,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  const glog = log.child({ provider: "grid", terminal: terminalId });
  let published: TerminalGrid | undefined;
  const cleanup = signals.grid.consume({
    onEvent: (grid) => {
      if (published !== undefined && gridsEqual(published, grid)) return;
      glog.debug({ cols: grid.cols, rows: grid.rows }, "pty grid changed");
      published = grid;
      emit({ kind: "grid", grid });
    },
    onError: (err) => glog.error({ err }, "grid subscription failed"),
  });
  return cleanup;
}

export function startPortSensor(
  terminalId: TerminalId,
  signals: SensorSignals,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  const plog = log.child({ provider: "ports", terminal: terminalId });
  let published: TerminalPorts = { status: "unknown" };
  plog.debug("started");
  const cleanup = signals.ports.consume({
    onEvent: (ports) => {
      // Reference first: the sampler republishes the SAME object while the host is
      // unchanged, which is the overwhelmingly common case at a 1 Hz cadence, so the
      // steady state costs one pointer compare instead of walking every port.
      if (published === ports || portsEqual(published, ports)) return;
      plog.debug(
        ports.status === "known"
          ? { ports: ports.list.map((p) => p.port) }
          : { ports: "unknown" },
        "listening ports changed",
      );
      published = ports;
      emit({ kind: "ports", ports });
    },
    onError: (err) => plog.error({ err }, "ports subscription failed"),
  });
  return () => {
    cleanup();
    plog.debug("stopped");
  };
}

// ── Git watcher ───────────────────────────────────────────────────────

function startGitSensor(
  cwd: string,
  terminalId: TerminalId,
  signals: SensorSignals,
  gitChannel: Channel<GitInfo | null>,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  const plog = log.child({ provider: "git", terminal: terminalId });
  plog.debug({ cwd }, "started");
  const watcher = subscribeGitInfo(
    cwd,
    askerLabel.terminal(terminalId),
    (git) => {
      // Emit the `git` observation — its first answer, `none` included, moves
      // the snapshot off `unresolved`; kolu's fold owns the recent-repo MRU
      // (`trackRecentRepo`) now — a memoryless producer remembers nothing.
      emit({ kind: "git", git: gitFactOf(git) });
      gitChannel.publish(git);
      plog.debug(
        { repo: git?.repoName, branch: git?.branch },
        "git info updated",
      );
    },
    plog,
  );
  const cleanup = signals.cwd.consume({
    onEvent: (cwd) => watcher.setCwd(cwd),
    onError: (err) => plog.error({ err }, "publisher subscription failed"),
  });
  return () => {
    cleanup();
    watcher.stop();
    plog.debug("stopped");
  };
}

// ── PR watcher ────────────────────────────────────────────────────────

/** The "no adapter for this remote" arm — `detectForge`'s default (see there
 *  for the routing policy). A trivial leaf, not a forge: it hides no volatility,
 *  so it lives here next to the dispatch policy rather than in the anyforge
 *  kernel. */
const unsupportedForgeAdapter = {
  kind: "unsupported" as const,
  resolve: (): Promise<PrResult<PrUnavailableSource>> =>
    Promise.resolve({ kind: "unsupported" }),
} satisfies ForgeAdapter<PrUnavailableSource>;

/** The forges kolu can resolve a PR from, plus the `unsupported` pseudo-forge
 *  every non-`github.com` remote falls through to. A real second forge adds an
 *  arm here plus an entry in `FORGE_ADAPTERS` and a host match in `detectForge`
 *  — nothing else in the watcher path changes.
 *
 *  Each member is an adapter's own `kind` literal (not a hand-written string)
 *  so the registry key and the adapter agree by construction: a phase-1 forge
 *  that adds an adapter must add the matching `FORGE_ADAPTERS` key or the
 *  `Record<ForgeKind, …>` below stops type-checking. */
type ForgeKind =
  | (typeof githubForgeAdapter)["kind"]
  | (typeof unsupportedForgeAdapter)["kind"];

/** Forge adapter per kind. Typed at the closed `PrUnavailableSource` union:
 *  each adapter's concrete source is a member, so a `ForgeAdapter<GhUnavailable…>`
 *  assigns covariantly with no cast, and the dispatcher's result lands in the
 *  metadata `PrResult` directly. */
const FORGE_ADAPTERS: Record<ForgeKind, ForgeAdapter<PrUnavailableSource>> = {
  github: githubForgeAdapter,
  unsupported: unsupportedForgeAdapter,
};

/** Map a repo's `origin` remote URL to the forge that resolves its PRs.
 *  ONLY `github.com` is treated as GitHub — the one host we can be *certain*
 *  `gh` serves. Every other remote (another forge like Codeberg, a self-hosted
 *  Forgejo/Gitea, an unknown host, or no remote at all) routes to `unsupported`
 *  and never reaches `gh`: a non-GitHub remote can't have a GitHub PR, so asking
 *  `gh` only produces error-level log noise and a scary popover (juspay/kolu#1627).
 *
 *  We deliberately do NOT guess that an arbitrary clone URL is GitHub — claiming
 *  a host is GitHub when we can't know it is the dishonest direction, and `gh`'s
 *  own refusal is unversioned, brittle stderr we'd rather not lean on. The cost,
 *  accepted here: a **GitHub Enterprise** remote (an arbitrary corporate host
 *  `gh` may be authenticated for) no longer gets its PR pill — GHE is out of
 *  scope, to be reopened by per-host config / the real adapter work (the anyforge
 *  plan, #1240). Detection is by host, sync and pure — no network probe. A real
 *  forge adapter adds its own `case` arm pointing at its kind. */
export function detectForge(remoteUrl: string | null): ForgeKind {
  switch (parseRemoteHost(remoteUrl)) {
    case "github.com":
      return "github";
    default:
      return "unsupported";
  }
}

/** A `ForgeAdapter` that routes each resolve through `detectForge` (see there
 *  for the routing policy). Keeps `subscribePr`'s one-adapter contract intact
 *  while supporting per-resolve forge selection: the remote can change
 *  mid-session (`git remote set-url`), and consulting the registry on every
 *  resolve re-routes without tearing the watcher down — so editing a remote
 *  from `github.com` to a Codeberg URL flips the same terminal to a different
 *  adapter on the next poll, no rebuild. */
export const dispatchingForgeAdapter: ForgeAdapter<PrUnavailableSource> = {
  kind: "forge-dispatch",
  // The resolve runs inside a child-meter scope carrying its cause, so the
  // `gh` it starts is counted in `diagnostics.read` under why it ran.
  resolve: (git, cause, log) =>
    runInChildScope({ cause }, () =>
      FORGE_ADAPTERS[detectForge(git.remoteUrl)].resolve(git, cause, log),
    ),
};

function startPrSensor(
  terminalId: TerminalId,
  gitChannel: Channel<GitInfo | null>,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  const plog = log.child({ provider: "pr", terminal: terminalId });
  plog.debug("started");
  // The dispatcher routes each resolve to the forge picked from the remote:
  // `github.com` → the gh adapter, every other remote → the `unsupported` arm.
  const watcher = subscribePr(
    dispatchingForgeAdapter,
    (pr) => {
      emit({ kind: "pr", pr });
      plog.debug(
        pr.kind === "ok"
          ? {
              pr: pr.value.number,
              title: pr.value.title,
              state: pr.value.state,
              checks: pr.value.checks,
            }
          : { pr: pr.kind },
        "pr info updated",
      );
    },
    plog,
  );
  const cleanup = gitChannel.consume({
    onEvent: (git) =>
      watcher.setGit(
        git
          ? {
              repoRoot: git.repoRoot,
              branch: git.branch,
              remoteUrl: git.remoteUrl,
            }
          : null,
      ),
    onError: (err) => plog.error({ err }, "publisher subscription failed"),
  });
  return () => {
    cleanup();
    watcher.stop();
    plog.debug("stopped");
  };
}

// ── Agent-command tracker ─────────────────────────────────────────────

/**
 * @internal Producer door opened for the sensor-level tests (the forged-mark
 * fence is about what this sensor does NOT emit, cheapest to observe with the
 * sensor alone); not module API.
 */
export function startAgentCommandSensor(
  agentState: AgentEngineState,
  terminalId: TerminalId,
  signals: SensorSignals,
  emit: (o: TerminalEvent) => void,
  log: Logger,
): () => void {
  return signals.commandRun.consume({
    onEvent: (raw) => {
      // This mark is a SENSOR, never a command. It answers exactly one question —
      // which process name the shell says it just started, so an interpreter shim
      // (`node` running an npm-installed CLI) still matches its adapter. Only the
      // basename of the head token is kept, and only when it names one of kolu's
      // agent binaries; there is no normalization, no flag capture, and nothing
      // emitted to the fold.
      const hint = agentNameHint(raw);
      agentState.currentAgent =
        hint !== null && isAgentBinaryName(hint) ? hint : null;
      // The agent process forks AFTER this mark — re-sample the foreground (the
      // existing settle-window schedule in the detector) so detection sees the
      // real foreground and can read ITS argv from the OS.
      if (agentState.mirror === null && agentState.currentAgent !== null) {
        // An agent is LAUNCHING from a clean state (no agent owns the tile yet):
        // emit `unknown` so the session file landing a beat later is read as
        // "still resolving" (kolu KEEPS its value), never an ambiguous null.
        emit({ kind: "agent", agent: "unknown" });
      }
    },
    onError: (err) =>
      log.error(
        { err, terminal: terminalId, channel: "commandRun" },
        "publisher subscription failed",
      ),
  });
}

// ── Agent detectors ───────────────────────────────────────────────────

// What `foreground === root` MEANS — the single decision `commandRooted` was
// added to encapsulate, in ONE place. `pid` is the ROOT pid (constant, from
// spawn). Shell is idle when the foreground process group IS the shell itself
// (or unknown): for a shell-rooted PTY that root is the shell, so
// `foreground === root` means an idle prompt. But for a COMMAND-rooted PTY
// (#1872) the root IS the agent, so `foreground === root` means the agent is
// BUSY — the exact opposite. There is no shell to be idle at, so it is never
// shell-idle. Both the snapshot/display path and the reconcile session-end-dedup
// path read the answer from here, so they can never encode different answers.
function isShellIdle(
  foregroundPid: number | undefined,
  pid: number,
  commandRooted: boolean,
): boolean {
  return commandRooted
    ? false
    : foregroundPid === undefined || foregroundPid === pid;
}

function snapshotSignals(
  foreground: ForegroundSample,
  pid: number,
  cwd: string,
  agentState: AgentEngineState,
  commandRooted: boolean,
  log: Logger,
): { state: AgentTerminalState; shellIdle: boolean } {
  const foregroundPid = foreground.foregroundPid;
  const shellIdle = isShellIdle(foregroundPid, pid, commandRooted);
  const proc = foreground.process;
  // Return the computed `shellIdle` alongside `state` so the reconcile path
  // reads this one flip rather than re-deriving it from `state.foregroundPid`.
  return {
    state: {
      foregroundPid,
      cwd,
      readForegroundBasename: () => (proc ? path.basename(proc) : null),
      lastAgentCommandName: shellIdle ? null : agentState.currentAgent,
      // At most one read per SAMPLE, shared across every adapter — see
      // `AgentEngineState.procSnapshot`.
      readProcessSnapshot: () =>
        readForegroundSnapshot(agentState, foreground, log),
    },
    shellIdle,
  };
}

/** The foreground pid's argv + env, read at most once per foreground SAMPLE and
 *  shared by every adapter of one terminal (see `AgentEngineState.procSnapshot`).
 *
 *  A FAILED read is never cached. `readProcessSnapshot` folds every failure to
 *  `null` — an exited pid, a `hidepid` host, a transient EACCES/EMFILE — and a
 *  sample spans a whole agent run (kaval publishes one only when the foreground
 *  process or pid changes), so caching the null would blind omp's agent-dir chain
 *  and pi's store resolution for the rest of that run. Re-reading on the next
 *  reconcile costs two `/proc` reads in the one case that is already broken. */
function readForegroundSnapshot(
  agentState: AgentEngineState,
  foreground: ForegroundSample,
  log: Logger,
): ProcessSnapshot | null {
  const foregroundPid = foreground.foregroundPid;
  if (foregroundPid === undefined) return null;
  const held = agentState.procSnapshot;
  if (held !== null && held.sample === foreground) return held.value;
  const value = readProcessSnapshot(foregroundPid, log);
  if (value !== null) agentState.procSnapshot = { sample: foreground, value };
  return value;
}

interface ExternalChangesActivation {
  reconcilers: Set<() => void>;
  installed: boolean;
}

/** External-change activation registry, keyed by adapter kind. Coordinates
 *  the "install the watcher once, then fan out to every terminal's
 *  reconciler" behavior.
 *
 *  Process-scoped by contract: `AgentAdapter.externalChanges.install` is
 *  documented as fired "at most once per process… no uninstall" (anyagent),
 *  matching the underlying singletons (Codex's WAL watcher, Claude's
 *  SESSIONS_DIR watcher). So this registry — the install gate AND the
 *  reconciler set behind one process-lifetime watcher — is a module-scope
 *  singleton too. (An earlier R4b cut made it per-agent; that contradicted
 *  the no-uninstall contract — a second agent in one process would install
 *  a second permanent watcher with no way to remove it. When the agent is
 *  extracted to its own process in R4c, module scope already IS per-agent.) */
const activations = new Map<string, ExternalChangesActivation>();

function getActivation(kind: string): ExternalChangesActivation {
  let entry = activations.get(kind);
  if (!entry) {
    entry = { reconcilers: new Set(), installed: false };
    activations.set(kind, entry);
  }
  return entry;
}

/** After a command-run mark, re-run agent-session resolution across the
 *  settle window (the agent writes its session file a beat after the mark).
 *  This is the *consumer* schedule and is independent of pty-host's
 *  foreground-sample burst: the sensor set also reconciles whenever the foreground
 *  tap pushes a fresh sample, so foreground freshness rides the primitive's
 *  own settle window — these delays only re-check the agent-state files. */
const COMMAND_RUN_RECONCILE_DELAYS_MS = [0, 75, 300, 1000] as const;

/** Cadence of the screen-scrape poll (`AgentAdapter.screenScrape`). The prompt
 *  appears asynchronously after the JSONL settles to `waiting` and produces no
 *  fs event, so the scrape needs its own ~1 s clock to catch it. Runs ONLY
 *  while the agent is in a pollable (idle) state, so it's off the hot path. */
const SCREEN_SCRAPE_POLL_MS = 1000;

/** A matched session's screen-scrape poll. `firstRead` settles when its first
 *  tick has finished — whatever it found, or that the read failed — and is
 *  `null` when this adapter does not scrape or the host cannot read a screen. */
interface ScreenScrapePoll {
  readonly firstRead: Promise<void> | null;
  stop(): void;
}

/** True for the pty-host's "no PTY with id" ORPCError — the benign teardown
 *  race where the terminal vanished between a poll being scheduled and its
 *  screen read landing. Read `.code` structurally rather than via `instanceof`
 *  so it still classifies a deserialized error from a remote pty-host (the
 *  error crosses a socket in R-2 and is no longer the same class). */
function isNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === "NOT_FOUND"
  );
}

/** One sample as an OBSERVATION: the resolved info plus its allowlisted argv.
 *  `argv: null` means the OS could not be READ this time — a different fact from
 *  "the process has no allowlisted flags". For the SAME identity the mirror's
 *  flags are carried forward, so a transient EACCES/EMFILE/osfacts-spawn blip
 *  cannot overwrite a good target with `argv: []` (and stick there if the
 *  terminal sleeps inside the window). A NEW identity with an unread argv records
 *  `[]` — the identity is authoritative, the flags arrive on a later sample (the
 *  dedup key is the whole observation, so they do).
 *
 *  @internal Producer door opened for the sensor-level test; the sensor is the
 *  only caller. */
export function observationFromSample(
  next: { info: AgentInfo; argv: readonly string[] | null } | null,
  mirror: AgentObservation | null,
): AgentObservation | null {
  if (next === null) return null;
  // The SAME identity — not the same whole Info. `state`/`model`/`summary`/
  // `contextTokens` move on the firehose, so gating on `agentInfoEqual` would
  // carry the flags forward only when the observation would have deduped anyway;
  // a read failure on a thinking→waiting tick would still overwrite the target
  // with `argv: []`.
  const argv =
    next.argv ??
    (mirror !== null && !agentIdentityChanged(mirror.info, next.info)
      ? mirror.argv
      : []);
  return { info: next.info, argv };
}

/** Emit an authoritative agent OBSERVATION (info + allowlisted argv; a null
 *  observation = session ended), with the publish-if-changed dedup against the
 *  engine's last-emitted MIRROR — the one gate for "did kolu already reflect
 *  this?", so every publisher (watcher + screen-scrape poll + the session-ended
 *  branch) funnels through one equality check.
 *
 *  The dedup key is the WHOLE observation: comparing the info alone would throw
 *  away a same-identity sample that finally read the process's flags, leaving the
 *  persisted `argv` empty for the life of that session. The mirror REPLACES the
 *  old `record.meta.agent` read-back; recency (kolu's fold — an identity change
 *  always, a same-identity output tick throttled) and the agent-session ref
 *  (collapsed into the frozen agent) are no longer the producer's concern.
 *
 *  The argv is a STRUCTURED fact (the process's own tokens, filtered by the
 *  agent's stable-flag allowlist) — never PTY text. */
function emitAgentValue(
  agentState: AgentEngineState,
  emit: (o: TerminalEvent) => void,
  next: { info: AgentInfo; argv: readonly string[] | null } | null,
): void {
  const resolved = observationFromSample(next, agentState.mirror);
  if (agentObservationEqual(agentState.mirror, resolved)) return;
  agentState.mirror = resolved;
  emit({ kind: "agent", agent: { value: resolved } });
}

/** Equality over EVERY field of every agent's info, derived from the wire
 *  schema. The shared `agentInfoEqual` compares only the fields every agent
 *  has, and a field one agent adds (omp's and pi's `lastPromptId`, Claude's
 *  `workflow`) is a change this gate must publish — `agent_say` reads a steer
 *  landing off `lastPromptId` while `state` stays `thinking`. */
const sameAgentInfo = Schema.toEquivalence(AgentInfoSchema);

/** The mirror's equality: same info AND the same allowlisted argv.
 *  @internal Producer door opened for the sensor-level test (the "unread argv is
 *  not a change" pin). */
export function agentObservationEqual(
  a: AgentObservation | null,
  b: AgentObservation | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (!sameAgentInfo(a.info, b.info)) return false;
  return sameArgv(a.argv, b.argv);
}

// Exported for the producer-level regression test (`sensors.observability.test.ts`),
// which drives the resolved-null branch's CONTENT discriminant directly — the two
// absence flavors (shell-idle→authoritative-null, defined-non-shell→`unknown`) and the
// defined-non-shell→shell-idle flavor flip that must re-emit the authoritative null.
export function startAgentSensor<Session, Info extends AgentInfoShape>(
  adapter: AgentAdapter<Session, Info>,
  agentState: AgentEngineState,
  pid: number,
  spawnCwd: string,
  terminalId: TerminalId,
  signals: SensorSignals,
  readScreenText: ReadScreenText | undefined,
  emit: (o: TerminalEvent) => void,
  log: Logger,
  commandRooted: boolean,
  /** Called ONCE, after this detector's first reconcile against a REAL
   *  foreground sample — whatever it concluded: its agent found, a plain
   *  shell, or that it cannot tell. Not the install-time reconcile below,
   *  which runs against the seeded "nothing observed yet" foreground. A shell
   *  with no agent emits nothing, so this is the only way a host learns the
   *  detector has looked. */
  onFirstPass: () => void,
): () => void {
  const plog = log.child({ provider: adapter.kind, terminal: terminalId });
  let current: {
    watcher: AgentWatcher;
    key: string;
    /** The matched session's screen-scrape poll — see `startScreenScrapePoll`. */
    poll: ScreenScrapePoll;
  } | null = null;
  // When resolution is ABSENT (no session), its FLAVOR: was the foreground SHELL-IDLE
  // (the shell/no process → authoritative end) or a defined NON-SHELL process (an
  // unresolvable agent pid → keep-last `unknown`)? Tracked so the dedup below re-emits
  // when the flavor FLIPS. The load-bearing case is non-shell→shell-idle: an agent
  // whose session went unresolvable while it was still the foreground stayed as
  // `unknown`, and must clear once the shell returns — but `current` is already null by
  // then, so a session-key-only dedup would swallow the authoritative null and leave
  // the dead agent resurrectable. `null` while a session is MATCHED (reset on match) so
  // the next absence always emits.
  let lastAbsenceShellIdle: boolean | null = null;
  // The absence's OTHER flavor: was THIS adapter's agent binary the foreground?
  // Part of the same dedup for the same reason — an absence that flips from "some
  // other program" to "our agent" (or back) is a new answer even when neither the
  // session key nor the shell-idle flavor moved, and swallowing it would leave the
  // terminal without the presence its foreground plainly shows. `null` while a
  // session is matched, reset with `lastAbsenceShellIdle`.
  let lastAbsenceAgentInFront: boolean | null = null;
  // The most recent watcher-derived info for the matched session — the screen
  // scrape merges against this (not the published metadata, which it may itself
  // have promoted). Null between sessions; reset in `destroyCurrent`.
  let latestInfo: Info | null = null;
  // The last-emitted agent, but only when it's this adapter's own — i.e. the
  // `mirror?.kind === adapter.kind` narrowing, defined once and shared by both
  // writers that ask "has the emitted state diverged from this candidate?": the
  // watcher callback (to *skip* the raw emit the poll owns) and the poll tick (to
  // *do* the re-emit). Returns null when nothing is emitted yet, or when a
  // different adapter owns the tile, so a caller reads the divergence test
  // declaratively off the result. Reads the ENGINE MIRROR (not a host store).
  const publishedAgent = (): AgentInfo | null => {
    const published = agentState.mirror;
    return published?.info.kind === adapter.kind ? published.info : null;
  };
  let registeredForExternal = false;
  let stopped = false;
  let commandRunTimers: ReturnType<typeof setTimeout>[] = [];
  // CWD source-of-truth for this adapter's lifetime: seeded once from `spawnCwd`
  // (the spawn-time cwd the host passes in `inputs.cwd`) and updated only via the
  // `cwd` channel — so agent detection depends on no host store, just the taps.
  let currentCwd = spawnCwd;
  // Foreground source-of-truth for this adapter, tracked from
  // `signals.foreground` (seeded empty → "shell idle" until the first
  // sample arrives). Same rationale as `currentCwd`: read it from the
  // channel, not a synchronous handle, so the sensor set is transport-agnostic.
  let currentForeground: ForegroundSample = {
    process: "",
    foregroundPid: undefined,
  };
  // The agent's stable-flag allowlist, resolved ONCE: every argv sample this
  // adapter takes is filtered through it. `agentCliGrammar` throws for a kind the
  // registry does not know — an adapter that is not in the registry is a
  // programming error, and failing at install is louder than a silently empty
  // restore target. The same fence narrows the kind a PRESENCE is minted for.
  const grammar = agentCliGrammar(adapter.kind);
  if (!isAgentKind(adapter.kind))
    throw new Error(`unknown agent kind: ${adapter.kind}`);
  const kind: AgentKind = adapter.kind;
  // The two state readings are alternatives: each settles the shown state its
  // own way (a polled screen with a self-demote, or a pure function of two
  // latest values), and both at once would fight over the same publish.
  if (adapter.screenScrape && adapter.programStatus)
    throw new Error(
      `agent adapter ${adapter.kind} declares both screenScrape and programStatus`,
    );
  // The adapter's reading of the terminal's Program Status records, and the
  // latest set. The agent shown is `apply(latest watcher info, latest records)`
  // — derived from two latest values, so no clock and no settle rule.
  const status = adapter.programStatus;
  let latestRecords: readonly ProgramStatusRecord[] = NO_PROGRAM_STATUS;
  /** Publish the agent this adapter shows for `info`: the watcher's info,
   *  through the adapter's reading of the latest records when it declares one.
   *  The one publish of a watcher value, called on either change;
   *  `emitAgentValue`'s own equality drops a value that changes nothing. */
  function publishShown(info: Info): void {
    emitAgentValue(agentState, emit, {
      info: (status
        ? status.apply(info, latestRecords)
        : info) as unknown as AgentInfo,
      argv: liveArgv(),
    });
  }
  // The live foreground process's allowlisted flag tokens — the ONLY thing a
  // restore replays. `null` = the OS could not be read this time, which is NOT
  // "no flags": `observationFromSample` carries the mirror's flags forward for
  // the same identity, so a transient read failure cannot erase a good target.
  // Read through the host's memoised snapshot, so the several emits per
  // reconcile share one read.
  const liveArgv = (): readonly string[] | null => {
    const snapshot = readForegroundSnapshot(
      agentState,
      currentForeground,
      plog,
    );
    return snapshot === null ? null : stableFlagTokens(grammar, snapshot.argv);
  };
  plog.debug("started");

  /** May this adapter publish a PRESENCE over whatever is published now? Yes,
   *  unless what is published is THIS agent's own session-backed value: an agent
   *  whose session went unreadable while its binary is still in front is W12's
   *  can't-tell-ended-from-lost-observer case, and a presence there would clobber
   *  the very restore target `unknown` exists to keep. Anything else — nothing,
   *  our own presence, or ANOTHER agent's value (its binary is no longer in
   *  front; ours is) — gives way to the process fact. */
  const presenceMayPublish = (): boolean => {
    const published = agentState.mirror;
    return (
      published === null ||
      published.info.kind !== kind ||
      isAgentPresence(published.info)
    );
  };

  /** Publish this agent's PRESENCE: it is here, and no transcript of it has been
   *  read. Which of the three states is what padi last SAW of the CURRENT
   *  foreground process (`AgentEngineState.presenceStep`): nothing yet is
   *  `starting`, a settled screen `fresh`, a submit `prompted`. `sessionId` is
   *  the matched session's id when the agent already names one before writing
   *  its transcript (`AgentAdapter.presenceSessionId`), else `null`. Through
   *  `emitAgentValue`, so a republish that changes nothing is deduped like
   *  every other emit. */
  function publishPresence(sessionId: string | null): void {
    const fg = currentForeground.foregroundPid;
    const step = agentState.presenceStep;
    const state =
      fg === undefined || step?.pid !== fg
        ? "starting"
        : step.saw === "settled"
          ? "fresh"
          : "prompted";
    emitAgentValue(agentState, emit, {
      info: agentPresence(kind, state, sessionId),
      argv: liveArgv(),
    });
  }

  /** Republish THIS adapter's presence after the terminal's presence step
   *  moved ({@link startPresenceStepSensor} records it, once per terminal).
   *  Only the detector that owns a published presence moves it; a
   *  session-backed value is never touched — once a transcript speaks, it is
   *  the transcript's word that stands. */
  const republishPresence = (): void => {
    if (stopped) return;
    const published = agentState.mirror?.info;
    if (published?.kind === kind && isAgentPresence(published))
      publishPresence(published.sessionId);
  };
  agentState.presenceListeners.add(republishPresence);

  // `reconcile` must never throw. It is called bare from four channel
  // `onEvent` callbacks — and a throw inside `onEvent` breaks out of
  // `buildConsume`'s `for await` loop (see surface/server.ts), silently
  // freezing that subscription for the terminal's life — and synchronously
  // on the foreground snapshot fire. One try/catch here is the single place
  // that invariant lives, so the bare call sites stay honest.
  /** Track the terminal's agent episode off a REAL foreground sample.
   *
   *  Here rather than inside `reconcileInner` for two reasons. A sample is the
   *  only honest witness — the seeded `{ process: "", foregroundPid: undefined }`
   *  is "nothing observed yet", not an idle shell, and reading it as one would
   *  let an ADOPTED terminal date its episode from the moment padi looked. And
   *  the reconcile path returns early when the session store is unreadable,
   *  which is an entirely unrelated axis — the episode would have gone unstamped
   *  on a transient DB fault.
   *
   *  All four adapters run this against the ONE shared `agentState.episode`, and
   *  that repetition is deliberate rather than an oversight: hoisting the stamp
   *  to a single subscription in `startSensors` would make it a FIFTH consumer of
   *  the same channel, and nothing orders it before the four reconciles that read
   *  what it writes. Stamping inside each adapter own `onEvent` is the
   *  ordering-safe arrangement; the pid guard below makes runs 2-4 no-ops. */
  function noteEpisode(fg: ForegroundSample): void {
    const episode = agentState.episode;
    if (isShellIdle(fg.foregroundPid, pid, commandRooted)) {
      episode.watchedShellIdle = true;
      episode.since = null;
      episode.pid = undefined;
      return;
    }
    if (fg.foregroundPid === undefined || fg.foregroundPid === episode.pid)
      return;
    // Only a transition kolu WATCHED dates an episode. Everything else — an
    // adopted terminal, a padi restart, a command-rooted PTY (which never reads
    // shell-idle, #1872) — leaves it null, which the arbiter already reads as
    // "cannot judge" and answers with plain stickiness. Weaker than it could be
    // for a padi-SPAWNED command root, where padi does hold the spawn instant;
    // threading that through would need a `startedAt` on `SensorInputs` that an
    // ADOPTED entry cannot honestly fill, so it stays a follow-up rather than a
    // field that lies half the time.
    episode.pid = fg.foregroundPid;
    episode.since = episode.watchedShellIdle ? Date.now() : null;
  }

  function reconcile() {
    // The sensor is torn down synchronously, but a channel value pulled before
    // teardown delivers its `onEvent` on a LATER microtask — so a reconcile can
    // still arrive after `stop()` has already released this terminal's session
    // claim. Re-claiming there writes a hold into the process-wide books that
    // nothing will ever release, and the next terminal to run that session is
    // told it belongs to a corpse. `reconcileFromCommandRun` has always fenced
    // on this; the channel path must too.
    if (stopped) return;
    try {
      reconcileInner();
    } catch (err) {
      plog.error({ err }, "reconcile failed");
    }
  }
  function reconcileInner() {
    const { state, shellIdle } = snapshotSignals(
      currentForeground,
      pid,
      currentCwd,
      agentState,
      commandRooted,
      plog,
    );
    if (!registeredForExternal && adapter.externalChanges?.isPresent(state)) {
      const activation = getActivation(adapter.kind);
      activation.reconcilers.add(reconcile);
      registeredForExternal = true;
      if (!activation.installed) {
        activation.installed = true;
        const slog = log.child({ provider: adapter.kind });
        adapter.externalChanges.install(
          () => {
            // Every reconciler is a `reconcile` (above) and cannot throw, so
            // the fan-out needs no per-callback guard.
            for (const fn of [...activation.reconcilers]) fn();
          },
          (err) => slog.error({ err }, "external-change listener threw"),
          slog,
        );
      }
    }
    // Every session this terminal COULD be running, best first. For a
    // directory-keyed agent that list is shared with every other terminal in the
    // repository, so which one is THIS terminal's is decided by the ownership
    // arbiter — a session belongs to at most one terminal (juspay/kolu#2057).
    const offered = adapter.resolveSessions(state, plog);
    if (offered === null && current !== null) {
      // The adapter could not READ its session store — ignorance, not an
      // answer. Leave the row, the watcher and the ownership claim exactly as
      // they are and wait for the next reconcile; treating this as "offers
      // nothing" would hand a live terminal's session to a neighbour on a
      // transient read fault, which nothing afterwards undoes.
      plog.debug("session store unreadable — holding the previous match");
      return;
    }
    // With NO session held there is nothing a read fault could hand away, and
    // what is left to decide — is this agent's binary in front, is the shell
    // idle — is the PROCESS's answer, which the store has no say in. An agent
    // whose store does not exist yet (Codex and OpenCode keep SQLite databases
    // a brand-new install has not created) is still an agent in front of you.
    if (offered === null)
      plog.debug("session store unreadable — reading the process alone");
    const next = claimSession(
      adapter.kind,
      terminalId,
      (offered ?? []).map((session) => ({
        key: adapter.sessionKey(session),
        // With no episode clock the arbiter cannot judge a date, so do not pay
        // for one — this is per candidate, per terminal, per WAL write.
        createdAt:
          agentState.episode.since === null
            ? null
            : adapter.sessionStartedAt(session),
        value: session,
      })),
      agentState.episode.since,
    );
    const nextKey = next === null ? null : adapter.sessionKey(next);
    // THE PROCESS FACT: is this agent's own binary the foreground? The registry's
    // `cli` match (`matchesAgent` — the kernel's basename, or the shell's hint
    // behind one of this agent's declared shims), never a second list of names.
    const agentInFront = matchesAgent(state, grammar);
    // The absence FLAVOR is part of the resolution, so dedup on the COMPLETE state
    // (session key + the foreground's shell-idle flavor + whether our binary is in
    // front), not the key alone. A matched
    // resolution dedups on the key as before; an ABSENT one must ALSO re-emit when the
    // flavor flips — a defined-non-shell `unknown` giving way to a shell-idle `null` —
    // so a genuine quit after an ambiguous window still clears even though `current` is
    // already null by then. `shellIdle` is the SAME boolean `snapshotSignals` already
    // computed for this sample (read off its companion return, not re-derived) — so the
    // dedup and the display path can never disagree, including the #1872 command-rooted
    // flip where `foreground === root` is BUSY, never an idle-shell authoritative null.
    if (
      (current?.key ?? null) === nextKey &&
      (nextKey !== null ||
        (lastAbsenceShellIdle === shellIdle &&
          lastAbsenceAgentInFront === agentInFront))
    )
      return;
    const hadCurrent = current !== null;
    destroyCurrent();
    if (!next || !nextKey) {
      // No session for this terminal — but two DIFFERENT facts hide behind that one
      // absence, and W12 requires they persist differently. The discriminant
      // is STRUCTURAL: the triggering sample's OWN content — its `foregroundPid` vs the
      // shell pid — decided by pure data plus a local fs read, with NO cross-stream
      // ordering, so there is no race to win:
      //
      //  - SHELL-IDLE (`foregroundPid` is the shell, or none) — the foreground moved
      //    OFF this agent back to the shell: a genuine end. Emit `{ value: null }`, the
      //    fold clears `restoreTarget`, and a later restore wakes to a bare shell (never
      //    resurrecting a dead agent).
      //  - DEFINED NON-SHELL foreground with an unresolvable session — the AMBIGUOUS
      //    state: the agent's own pid is still the foreground but its session file is
      //    gone. An unclean kaval death leaves exactly this stale-but-defined foreground
      //    (the 2026-07-12 incident; the live kill-9 witness confirmed `foregroundPid`
      //    was DEFINED). We cannot tell "the agent ended" from "we lost our observer",
      //    so emit `unknown`: the fold KEEPS the last agent and its `restoreTarget`, and
      //    a pre-death buffered BURST of such samples all resolve to `unknown` REGARDLESS
      //    of count — the clobber is unspellable, not merely unlikely.
      //
      // Safety leans on ONE invariant, pinned in this file's tests: blindness never
      // presents `foregroundPid === undefined` while an agent is live — the foreground
      // tap's onError does NOT reset the last foreground sample (local.ts), so a dead
      // observer always shows the stale DEFINED agent pid here, never a false shell-idle.
      lastAbsenceShellIdle = shellIdle;
      lastAbsenceAgentInFront = agentInFront;
      if (hadCurrent)
        plog.debug(
          shellIdle
            ? "agent session ended (shell idle)"
            : "agent foreground unresolvable but defined — keeping last (unknown)",
        );
      // AN AGENT IS HERE, and nothing of its has been read: presence is a PROCESS
      // fact, so its binary in front is enough. Most agents write no transcript
      // until their first prompt, and waiting for one made a freshly launched
      // agent invisible to everything that waits for an agent before speaking to
      // it. The one thing a presence never replaces is this agent's OWN
      // session-backed value (`presenceMayPublish` — the W12 keep-last below).
      if (agentInFront && presenceMayPublish()) {
        publishPresence(null);
        return;
      }
      // ONLY when THIS adapter owns the emitted tile (the mirror narrow). When no
      // adapter owns it (a launch mid-resolution), nothing is emitted, so kolu keeps
      // its value rather than seeing an ambiguous null.
      if (agentState.mirror?.info.kind === adapter.kind) {
        if (shellIdle) emitAgentValue(agentState, emit, null);
        else emit({ kind: "agent", agent: "unknown" });
      }
      return;
    }
    // A matched resolution resets the absence flavor: the NEXT absence — whatever its
    // shell-idle-ness — is a fresh transition that must emit rather than dedup.
    lastAbsenceShellIdle = null;
    lastAbsenceAgentInFront = null;
    plog.debug({ session: nextKey }, "agent session matched");
    current = {
      key: nextKey,
      watcher: adapter.createWatcher(
        next,
        (info) => {
          // The watcher's data-source-derived info is the source of truth; the
          // screen scrape only promotes off it. Always stash it so the poll
          // merges against the latest.
          latestInfo = info;
          // The screen-scrape poll is the single writer for the promote/demote
          // state edge: it lifts a pollable working state (thinking / tool_use /
          // waiting — a pending prompt leaves the JSONL on whichever of these
          // preceded the buffered reply) to `awaiting_user`, and is the only path
          // that settles it back (the watcher's change gate silently drops a
          // structurally-equal re-publish of the underlying state). So while that
          // promotion is live — the published agent sits at `awaiting_user` over
          // this still-pollable watcher info — publishing this info raw would
          // demote it (e.g. a late `refreshSummary` resolving mid-prompt),
          // flickering the dock and double-bumping recency. Skip that one raw
          // publish and let the poll own the edge: it re-confirms the promotion
          // while the marker is on screen and self-demotes (republishing the raw
          // info) within a tick once the prompt clears, and it republishes on any
          // *structural* divergence, so a held prompt's summary update still lands
          // on the next tick rather than waiting for it to clear.
          const published = publishedAgent();
          const scrape = adapter.screenScrape;
          // Suppress only when a live promotion sits over a still-pollable state
          // AND this host can run the poll that settles it back (`readScreenText`
          // is optional; a screen-less host gets a no-op poll, so it must always
          // publish raw or the tile would freeze at `awaiting_user` forever). When
          // nothing is promoted (`published` isn't `awaiting_user`), every real
          // state transition publishes immediately.
          if (
            scrape &&
            readScreenText &&
            scrape.isPollable(info) &&
            published?.state === "awaiting_user"
          ) {
            return;
          }
          publishShown(info);
        },
        plog,
      ),
      poll: startScreenScrapePoll(),
    };
    // A MATCHED SESSION WITH NOTHING TO READ YET — its transcript has not landed
    // (omp's lazy session, Claude's session file ahead of its JSONL). The agent is
    // still here: publish its presence, carrying the session id when the agent
    // names one before writing it. The watcher's first real value replaces it.
    //
    // Unlike the no-session branch, this one may replace THIS agent's own
    // session-backed value: a NEW session was matched, which is positive
    // evidence, not W12's lost observer. The case is real — a new omp on a
    // reused tty first matches the crumb an earlier omp left there (an old,
    // finished conversation), until it writes its own `fresh` crumb a beat
    // later; keeping the old value would show the new agent as that stranger's
    // finished turn until somebody prompted it. Every watcher reads its source
    // SYNCHRONOUSLY on creation, so "no info yet" here means "nothing to read",
    // not "not read yet".
    if (latestInfo === null)
      publishPresence(adapter.presenceSessionId?.(next) ?? null);
  }

  /** Tear down the matched session's watcher + screen-scrape poll and forget its
   *  derived info, so a stale read can't leak across a session change. */
  function destroyCurrent() {
    current?.watcher.destroy();
    current?.poll.stop();
    current = null;
    latestInfo = null;
  }

  /** Arm the idle-gated screen-scrape poll, or a no-op when this adapter
   *  doesn't scrape or the host can't read the screen. While `isPollable` holds
   *  for the latest watcher info, read the rendered screen each tick and, if the
   *  scrape promotes it (e.g. `waiting → awaiting_user`), republish the promoted
   *  info. Idempotent: it republishes only when the resolved info differs
   *  structurally from the published agent, so a held prompt with no field
   *  change doesn't churn metadata, while a non-state update (e.g. a summary
   *  refreshing mid-prompt) still lands. It also self-demotes: if the screen
   *  no longer prompts but the published state is still a stale scrape-
   *  promotion, it republishes the raw watcher info, since the watcher's
   *  change gate can silently drop the settling write that would otherwise
   *  demote. Recursive
   *  `setTimeout` (not `setInterval`) so a slow screen read can't overlap. */
  function startScreenScrapePoll(): ScreenScrapePoll {
    const scrape = adapter.screenScrape;
    const readScreen = readScreenText;
    if (!scrape || !readScreen) return { stop: () => {}, firstRead: null };
    let pollStopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const info = latestInfo;
        if (!info || !scrape.isPollable(info)) return;
        const text = await readScreen(scrape.tailLines);
        if (pollStopped || latestInfo !== info) return;

        // The desired info is whatever the scrape resolves to: an
        // `awaiting_user`-promotion when the screen prompts, or the raw
        // watcher `info` when it doesn't. Republish on any *structural*
        // divergence from the published agent — not just a state edge. This
        // subsumes the promote (don't churn a held prompt), the self-demote
        // (the watcher's change gate can silently drop the JSONL write that
        // settles a stale promotion back to a structurally-equal `waiting`,
        // so it never demotes on its own), AND non-state updates the watcher
        // carried while the onChange skip path was deferring to this poll:
        // a `refreshSummary`/token update that resolves mid-prompt keeps the
        // held `awaiting_user` state, so a state-only gate would drop it for
        // the whole prompt window — comparing all fields republishes it here.
        const desired = scrape.promote(info, text);
        const published = publishedAgent();
        if (published && !isDeepStrictEqual(published, desired)) {
          emitAgentValue(agentState, emit, {
            info: desired as unknown as AgentInfo,
            argv: liveArgv(),
          });
        }
      } catch (err) {
        // A NOT_FOUND is the benign teardown race — the PTY vanished between
        // this tick being scheduled and the screen read landing (the local
        // handle / a remote pty-host throws "no PTY with id"). Keep that at
        // debug; anything else is an unexpected failure in the scrape path
        // (a broken read leaves the prompt silently un-promoted), so surface
        // it at error per the project's logging rule.
        if (isNotFoundError(err)) {
          plog.debug({ err }, "screen-scrape poll tick raced teardown");
        } else {
          plog.error({ err }, "screen-scrape poll tick failed");
        }
      } finally {
        // Re-arm from `finally` so the guard-clause early returns above still
        // reschedule the poll.
        if (!pollStopped) timer = setTimeout(tick, SCREEN_SCRAPE_POLL_MS);
      }
    };
    // The FIRST read runs at the match, not one interval later: a prompt already
    // on screen when padi looks — a survivor blocked on you, adopted after a
    // redeploy — is part of what padi first sees of this agent, and the
    // detector's first pass waits on it (`firstRead`). `tick` never rejects.
    const firstRead = tick();
    plog.info(
      { terminal: terminalId },
      "claude-code: screen-scrape poll installed",
    );
    return {
      firstRead,
      stop: () => {
        pollStopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        plog.info(
          { terminal: terminalId },
          "claude-code: screen-scrape poll retired",
        );
      },
    };
  }

  function clearCommandRunTimers() {
    for (const timer of commandRunTimers) clearTimeout(timer);
    commandRunTimers = [];
  }
  function reconcileFromCommandRun(idx: number) {
    if (stopped) return;
    reconcile();
    if (current !== null) return;
    const nextIdx = idx + 1;
    const next = COMMAND_RUN_RECONCILE_DELAYS_MS[nextIdx];
    if (next === undefined) return;
    const cur = COMMAND_RUN_RECONCILE_DELAYS_MS[idx]!;
    commandRunTimers.push(
      setTimeout(() => reconcileFromCommandRun(nextIdx), next - cur),
    );
  }
  function scheduleCommandRunReconciles() {
    clearCommandRunTimers();
    reconcileFromCommandRun(0);
  }

  const cleanupTitle = signals.title.consume({
    onEvent: () => reconcile(),
    onError: (err) => plog.error({ err }, "publisher subscription failed"),
  });
  // Has this detector started its first pass over a real sample? The report
  // itself may follow a screen read, by which time the terminal can be gone.
  let firstPassReported = false;
  const reportFirstPass = (): void => {
    if (!stopped) onFirstPass();
  };
  const cleanupForeground = signals.foreground.consume({
    onEvent: (fg) => {
      noteEpisode(fg);
      currentForeground = fg;
      reconcile();
      if (firstPassReported || stopped) return;
      firstPassReported = true;
      // `reconcile` is synchronous and every emit it makes has reached the
      // host's fold by now. What it cannot have done is read the screen, and
      // for an agent whose question lives only there (a permission prompt
      // over a `tool_use` transcript) the screen IS the reading: so the first
      // pass is said once the matched session's first screen read has
      // resolved — promoted, not, or failed — and at once when there is none.
      const screenRead = current?.poll.firstRead ?? null;
      if (screenRead === null) reportFirstPass();
      else void screenRead.then(reportFirstPass);
    },
    onError: (err) => plog.error({ err }, "foreground subscription failed"),
  });
  const cleanupCwd = signals.cwd.consume({
    onEvent: (cwd) => {
      currentCwd = cwd;
      reconcile();
    },
    onError: (err) => plog.error({ err }, "publisher subscription failed"),
  });
  const cleanupCommandRun = signals.commandRun.consume({
    onEvent: () => scheduleCommandRunReconciles(),
    onError: (err) => plog.error({ err }, "publisher subscription failed"),
  });
  // A records change re-derives the shown agent from the latest watcher info.
  // The set is kept even before a conversation is matched: `agy` reports
  // `idle` before its first prompt, and after a padi restart the held set
  // arrives before the watcher's first value. Subscribed only by an adapter
  // that reads the records.
  const cleanupProgramStatus = status
    ? signals.programStatus.consume({
        onEvent: (records) => {
          latestRecords = records;
          if (latestInfo !== null) publishShown(latestInfo);
        },
        onError: (err) => plog.error({ err }, "publisher subscription failed"),
      })
    : () => {};
  // THE PRESENCE STEP is recorded once per terminal, not here
  // (`startPresenceStepSensor`); this detector only republishes its own
  // presence when told the step moved (`republishPresence`, registered above).
  reconcile();

  return () => {
    stopped = true;
    clearCommandRunTimers();
    cleanupTitle();
    cleanupForeground();
    cleanupCwd();
    cleanupCommandRun();
    cleanupProgramStatus();
    agentState.presenceListeners.delete(republishPresence);
    if (registeredForExternal) {
      activations.get(adapter.kind)?.reconcilers.delete(reconcile);
    }
    destroyCurrent();
    // The terminal is gone, so the session it held is free for whoever runs it
    // next.
    releaseTerminal(adapter.kind, terminalId);
    plog.debug("stopped");
  };
}

/** THE PRESENCE STEP — what padi last SAW of the terminal's current foreground
 *  process: its screen settling (`screenSettled`, from the host's quiet
 *  machinery) or a write that submitted (`submitted`, from the host's input
 *  seam). One terminal-level fact, so ONE consumer records it against the
 *  foreground pid of the moment, and then tells every agent detector
 *  (`AgentEngineState.presenceListeners`) — the one owning a published
 *  presence republishes it in its new state. Nothing here decides quiet or what
 *  a submit is. */
export function startPresenceStepSensor(
  agentState: AgentEngineState,
  terminalId: TerminalId,
  signals: Pick<SensorSignals, "foreground" | "screenSettled" | "submitted">,
  log: Logger,
): () => void {
  const plog = log.child({ provider: "presence", terminal: terminalId });
  let foregroundPid: number | undefined;
  const note = (saw: "settled" | "submitted"): void => {
    if (foregroundPid === undefined) return;
    agentState.presenceStep = { pid: foregroundPid, saw };
    for (const republish of agentState.presenceListeners) republish();
  };
  const stops = [
    signals.foreground.consume({
      onEvent: (fg) => {
        foregroundPid = fg.foregroundPid;
      },
      onError: (err) => plog.error({ err }, "foreground subscription failed"),
    }),
    signals.screenSettled.consume({
      onEvent: () => note("settled"),
      onError: (err) =>
        plog.error({ err }, "screen-settled subscription failed"),
    }),
    signals.submitted.consume({
      onEvent: () => note("submitted"),
      onError: (err) => plog.error({ err }, "submitted subscription failed"),
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/** The host inputs the memoryless producer needs — the spawn-time identity (pid +
 *  cwd), the signal channels, the optional screen reader (#905), and a logger (the lone
 *  coupling injected, not imported, so this package names no host). NO seed, no
 *  store: the producer cannot remember, so a host hands it only what it observes. */
export interface SensorInputs {
  /** OS pid of the PTY's ROOT process — constant for the terminal's life, known at
   *  spawn (the shell for a shell-rooted PTY, the command for a command-rooted one).
   *  The agent detectors compare it to the foreground pid to decide "shell idle":
   *  `foreground === root` is an idle prompt for a shell root, but a BUSY agent for
   *  a command root — see `isShellIdle` / `commandRooted`. */
  pid: number;
  /** Spawn-time cwd — read once at start; later cwd changes flow via `signals.cwd`. */
  cwd: string;
  /** True when the PTY's root process IS the spawned command, not a shell
   *  (#1872). The agent detectors read it so `foreground === root` reads as a
   *  busy command-rooted agent, not an idle shell prompt. Required: the host
   *  resolves "absent = shell-rooted" once at the wire-read boundary (a padi
   *  spawn, or an adopted entry that omits it), so a concrete boolean always
   *  reaches here. */
  commandRooted: boolean;
  signals: SensorSignals;
  readScreenText?: ReadScreenText;
  log: Logger;
  /** Called ONCE, when EVERY agent detector has made its first pass over a
   *  real foreground sample (`startAgentSensor`'s `onFirstPass`) — the moment
   *  this terminal's agent, or the absence of one, is what padi holds. padi
   *  waits on it after adopting a survivor before it reports attention
   *  (`attention/fleetGate.ts`). */
  onAgentsRead: () => void;
}

/** Start the memoryless per-terminal awareness PRODUCER. It emits per-field
 *  `TerminalEvent`s through `emit`; kolu folds the stream into a
 *  `TerminalState`. Returns a stop fn. The engine owns transient working state
 *  (`AgentEngineState` — the agent mirror + recognized basename, shared across the
 *  detectors + the command tracker), re-seeded empty here each start. Sensor order
 *  matters only for the agent-command tracker — it must come first so the
 *  recognized basename is set before the detectors reconcile. */
export function startSensors(
  terminalId: TerminalId,
  inputs: SensorInputs,
  emit: (o: TerminalEvent) => void,
): () => void {
  const {
    pid,
    cwd,
    commandRooted,
    signals,
    readScreenText,
    log,
    onAgentsRead,
  } = inputs;
  // Transient working state — re-seeded empty each start (a producer is memoryless).
  const agentState: AgentEngineState = freshAgentEngineState();

  // `emit` is the host's contract and must be INFALLIBLE. The producer (and the
  // upstream git/pr/agent watchers) advance their own dedup baselines BEFORE calling
  // it, so a throw escaping `emit` would both freeze the raising sensor's `consume`
  // loop AND desync the host fold from the now-advanced baseline (a later equal value
  // deduped → lost forever). So error handling lives where the fallible work actually
  // is — the host's publish boundary (the fold's `updateMemory` and padi's
  // collection `upsert`, each fold-ACCEPT then guard their own
  // publish), NOT a funnel wrapper here that would sit at the wrong seam (after the
  // baseline advanced) and merely log a lost observation. With the publish guarded at
  // its boundary, `emit` is infallible and passed straight through to each sensor.

  // Emit each cwd CHANGE as its own observation. The spawn-time `cwd` is already in
  // kolu's seeded fold state, so only deltas need emitting; the git sensor consumes
  // the same channel to re-resolve git (channels fan out to every subscriber).
  const stopCwd = signals.cwd.consume({
    onEvent: (next) => emit({ kind: "cwd", cwd: next }),
    onError: (err) =>
      log.error(
        { err, terminal: terminalId, channel: "cwd" },
        "cwd subscription failed",
      ),
  });

  const stopAgentCommand = startAgentCommandSensor(
    agentState,
    terminalId,
    signals,
    emit,
    log,
  );
  // The git→PR pipe is an internal sensor-to-sensor wire, not a host input: the
  // git sensor emits `GitInfo` to it and the PR sensor consumes it to re-resolve
  // the PR. The engine owns it so hosts plug in only the channels they drive.
  const gitChannel = inMemoryChannel<GitInfo | null>();
  const stopGit = startGitSensor(
    cwd,
    terminalId,
    signals,
    gitChannel,
    emit,
    log,
  );
  const stopPr = startPrSensor(terminalId, gitChannel, emit, log);
  // THE FIRST PASS, over every detector. There is one detector per agent kind,
  // each on its own subscription to the foreground, so the terminal has been
  // read once only when the LAST of them has reported. Counted here, where
  // the list of detectors is.
  const plugins = Object.values(AGENT_PLUGINS);
  let unreadDetectors = plugins.length;
  const detectorRead = (): void => {
    unreadDetectors -= 1;
    if (unreadDetectors !== 0) return;
    // A throw here would escape into the last detector's `consume` loop and
    // silence it for the terminal's life, so it is caught and said.
    try {
      onAgentsRead();
    } catch (err) {
      log.error({ err, terminal: terminalId }, "agents-read report failed");
    }
  };
  // Every registered agent's detector — the list is the registry, not a
  // hand-maintained set of imports. A new agent joins by adding its plugin to
  // `kolu-agents`, with no edit here. `Info` is erased to `AgentInfoShape` at
  // this call: each plugin's concrete adapter is compatible, and the sensor
  // below is generic over the shape.
  const startAgent = (adapter: AgentAdapter<unknown, AgentInfoShape>) =>
    startAgentSensor(
      adapter,
      agentState,
      pid,
      cwd,
      terminalId,
      signals,
      readScreenText,
      emit,
      log,
      commandRooted,
      detectorRead,
    );
  const stopAgents = plugins.map((plugin) => startAgent(plugin.adapter));
  const stopProcess = startForegroundSensor(
    terminalId,
    signals,
    pid,
    commandRooted,
    emit,
    log,
  );
  const stopPorts = startPortSensor(terminalId, signals, emit, log);
  const stopGrid = startGridSensor(terminalId, signals, emit, log);
  const stopPresenceStep = startPresenceStepSensor(
    agentState,
    terminalId,
    signals,
    log,
  );
  return () => {
    stopCwd();
    stopAgentCommand();
    stopGit();
    stopPr();
    stopPresenceStep();
    for (const stop of stopAgents) stop();
    stopProcess();
    stopPorts();
    stopGrid();
  };
}

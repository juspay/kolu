/** `@kolu/surface-daemon-supervisor` — the **supervisor half** of the
 *  surface-daemon spine (Atlas: `surface-daemon`). The mechanism a process uses
 *  to spawn, watch, and recycle a surface daemon it does NOT run in — the mirror
 *  of `@kolu/surface-daemon` (the daemon half).
 *
 *  This package runs in the *client* process (kolu-server today; the odu CLI /
 *  odu-web next), never in the daemon. It is therefore deliberately NOT a
 *  staleKey hash root — a change here cannot change what a daemon restart would
 *  load. Its only workspace dependencies are the shared `@kolu/surface` transport
 *  and the `@kolu/surface-daemon` twin; `ts-pattern` provides exhaustive policy
 *  dispatch. That closure is pinned by `deps.closure.test.ts`, so the second
 *  tenant (`odu serve`, S2) reuses it without dragging an app package in.
 *  It composes the gate's file-format primitives (`readGateIdentity` /
 *  `identitiesMatch` / `isHolderLive`) from the daemon half over a
 *  one-directional edge; process identity is injected on `EndpointSpec`.
 *
 *  What's spine here (program-agnostic): the endpoint state machine, the
 *  `waitForPidGone` reap-wait, the composed `restart` sequence, and the
 *  survivable-spawn driver (host-platform volatility). What stays the caller's
 *  soul: the daemon binary + its values (`localDriver.ts` in kolu-server), the
 *  contract handshake, and what `identity` means — all arrive as parameters.
 */

export {
  type DaemonConnection,
  DaemonContractSkewError,
  DaemonNotReplacedError,
  type DaemonNotReplacedReason,
  type Endpoint,
  type EndpointSpec,
  type EndpointState,
  type EndpointStatus,
  type IncompatibleEndpointStatus,
  type ReadProcessIdentityAsync,
  ENDPOINT_STATES,
  createEndpoint,
  DEFAULT_SOCKET_READY_MS,
  isContractSkewError,
  isDaemonNotReplacedError,
  isSocketProbeIndeterminateError,
  isSocketSquatterForeignError,
  SocketProbeIndeterminateError,
  SocketSquatterForeignError,
} from "./endpoint.ts";
// EndpointSpec re-exported for consumers and for `./createEndpoint.testlib`
// (suites inject identity once via that helper).
// The socket-holder ASK. The reader that answers it (`osfactsSocketHolders`)
// and the fold behind it (`foldSocketOccupancy`) live in `osfacts-client`
// beside the parser and `processIdentityAsync`, so a composition root binds
// both OS facts to ONE resolved binary path. What this package owns is the
// shape of the ask, and the two answer types are re-exported here so a
// consumer wiring `EndpointSpec` never has to reach past it.
export type {
  ReadSocketHolders,
  SocketHolder,
  SocketOccupancy,
} from "./socketHolder.ts";
// The down/terminal classification and the restart's closed reason set live at
// the states' home (the browser-safe
// `/states` leaf, like `ENDPOINT_STATES` itself) and are re-exported here for
// Node-side supervisor consumers.
export {
  DAEMON_NOT_REPLACED_REASONS,
  ENDPOINT_STATE_DOWN,
  isDownEndpointState,
} from "./endpointStates.ts";
export { dialSocket } from "./dialSocket.ts";
export {
  type ControlCoreProbeClient,
  isNoListenerError,
  probeDaemonIdentity,
  probeDaemonIdentityFrom,
  readControlCoreHello,
  type ProbeDaemonIdentityFromOptions,
  UNSPEAKABLE_SILENCE_MS,
} from "./probeDaemonIdentity.ts";
export {
  type DaemonDriver,
  type DaemonSpawnConfig,
  scrubDaemonNodeOptions,
  type SpawnDriverDeps,
  survivableSpawnDriver,
} from "./driver.ts";
export {
  type RestartSteps,
  destructiveRecycleSteps,
  recycle,
  serializeRestart,
} from "./restart.ts";
export {
  type WaitForPidGoneOptions,
  waitForPidGone,
} from "./waitForPidGone.ts";
// The two-deadline reap every kill site shares (SIGTERM → wait → SIGKILL →
// wait). Exported beside `waitForPidGone` because a supervisor that spawns its
// own daemon out of band needs the same discipline, and because the ceilings are
// the numbers an operator reads in a takeover's journal line.
export {
  REAP_KILL_CEILING_MS,
  REAP_TERM_CEILING_MS,
  type ReapHolderOptions,
  type ReapOutcome,
  reapHolder,
} from "./reapHolder.ts";
export {
  type ProcessState,
  type ReadProcessState,
  processStateReader,
} from "./processState.ts";
// The daemon-convergence kit — policy-as-the-parameter over the endpoint (Pins 1/2/3).
export * from "./convergence/index.ts";

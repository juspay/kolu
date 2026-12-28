/**
 * **The supervisor's DIAL LEAF** — the socket dial, the contract-skew signal,
 * the shape a handshaken connection has, and the restart's not-replaced
 * refusal (the other typed failure a dial's caller narrows on). Nothing else.
 *
 * It exists because of who else needs these three. `@kolu/padi-client/dial`
 * (`connectPadi`) needs exactly `dialSocket` + `DaemonContractSkewError` +
 * `DaemonConnection` and nothing more — and it is the entry an OUT-OF-REPO
 * consumer hydrates on its own (juspay/kolu#2216), so what it reaches, that
 * consumer's `tsc` compiles. Reaching them through this package's BARREL made
 * it compile `endpoint.ts`: the drivers, the convergence probe, the osfacts
 * process-identity client — and through that last one, an `osfacts-client`
 * graft the consumer had to pin, guard with a check script, and carry a
 * `.d.ts` for a call none of its own source makes. `@kolu/padi-client`'s
 * hydrate guard recorded that barrel as a KNOWN cost with the fix named:
 * "closing this needs leaf entries on those packages". This is that leaf.
 *
 * The three belong together and belong at the bottom: a dial produces a
 * connection or raises skew, and none of the three knows anything about
 * supervision. `endpoint.ts` imports them from here and re-exports them, so the
 * barrel's surface is unchanged and every in-repo caller keeps its import.
 *
 * Its whole compile cost is `node:net` and `effect`.
 *
 * (The sibling `@kolu/surface-daemon/home` leaf is narrower than the barrel but
 * not free: it value-imports `getRuntimeSocketPath` from
 * `@kolu/surface/unix-socket`, the module that also carries the socket serve
 * stack. Splitting that constant out is a `@kolu/surface` change with its own
 * companion-repo gate, so it is named here rather than half-done — the leaf
 * drops the DAEMON tier, which is what retired the osfacts graft, not every
 * node dependency.)
 */

import {
  DAEMON_NOT_REPLACED_REASONS,
  type DaemonNotReplacedReason,
} from "./endpointStates.ts";

export { dialSocket } from "./dialSocket.ts";
export type { DaemonNotReplacedReason };

/** `metadata` is present exactly when the endpoint declares a metadata type —
 *  absent (and typed absent) when it does not, so a metadata-less endpoint
 *  cannot carry a stray field and a metadata-bearing one cannot omit it. */
export type ConnectedMetadata<M> = [M] extends [undefined]
  ? { metadata?: undefined }
  : { metadata: M };

/** A live, handshaken connection to a daemon. The injected `connect` builds it;
 *  the endpoint holds it and tears it down. */
export type DaemonConnection<C, I, M = undefined> = {
  client: C;
  identity: I;
  startedAt: number;
  /** Drop the transport. */
  dispose(): void;
  /** Subscribe to the transport dropping (the daemon exited / the socket
   *  closed). Fires at most once. The endpoint uses it to flip to `degraded`. */
  onClose(cb: () => void): void;
} & ConnectedMetadata<M>;

/**
 * The soul's `connect` throws THIS — and only this — to tell the endpoint a live
 * survivor is genuinely INCOMPATIBLE (a contract-version skew: the daemon speaks
 * a version this client cannot talk to). It is the one connect failure that
 * proves recycling is safe-and-necessary: retrying can never make an
 * incompatible daemon compatible, and the survivor must be replaced.
 *
 * The endpoint stays soul-agnostic about *what* skew means — it never parses an
 * error message or knows a contract version. It only checks this typed marker:
 * the soul (which owns the handshake) decides "this is skew" and signals it.
 * Every OTHER connect rejection (a transport dial failure, an unreadable
 * handshake read) is NON-skew — possibly transient — so `adoptOrEnsure` retries
 * it and, if it persists, refuses to kill the live survivor (F4): a daemon we
 * merely cannot reach right now is not proven incompatible, and killing it would
 * destroy the live PTYs adoption exists to preserve.
 */
export class DaemonContractSkewError extends Error {
  readonly isContractSkew = true as const;
  /** Which contract flavor skewed ("pty-host", "padiSurface") — a readable
   *  FIELD, so a consumer that logs or routes by flavor never parses prose. */
  readonly subject: string;
  /** The contract version the running daemon actually speaks. */
  readonly daemonVersion: string;
  /** The contract version this supervisor's build requires. */
  readonly requiredVersion: string;
  /** The skewed daemon's own OS pid, as it self-reported over the handshake
   *  (kaval's `system.version.pid`). ADDITIVE and optional. It rides HERE — not
   *  only on a `DaemonConnection` — because the skew path THROWS before a
   *  connection is ever built, and the gate-less-squatter recovery of an OLD,
   *  skewed orphan (the 25494 case) still needs the daemon's self-reported pid as
   *  its third identity attestation. */
  readonly pid?: number;
  /** The message is DERIVED from the fields (parse-don't-validate — no
   *  consumer ever regexes the prose back apart); `subject` names the
   *  contract's flavor for a legible journal line ("pty-host", "padiSurface")
   *  while staying a field, never free prose. */
  constructor(versions: {
    subject: string;
    daemonVersion: string;
    requiredVersion: string;
    /** The skewed daemon's self-reported OS pid, if the handshake carried one. */
    pid?: number;
  }) {
    super(
      `${versions.subject} contract skew: daemon speaks ${versions.daemonVersion}, needs ${versions.requiredVersion}`,
    );
    this.name = "DaemonContractSkewError";
    this.subject = versions.subject;
    this.daemonVersion = versions.daemonVersion;
    this.requiredVersion = versions.requiredVersion;
    this.pid = versions.pid;
  }
}

/**
 * A restart found a daemon serving its socket that answered the handshake as
 * ours, and could not PROVE which process to stop — so it stopped nothing.
 *
 * The replace verb ends on a different process or fails with this; it never
 * quietly keeps the old one. It is not the foreign-squatter refusal: the holder
 * spoke our contract. What it lacked is the kill law's proof — the daemon's own
 * pid, a fresh handshake still reporting it, and the OS naming that pid as a
 * holder of this exact socket. `reason` says which link was missing.
 */
export class DaemonNotReplacedError extends Error {
  readonly isDaemonNotReplaced = true as const;
  /** The rendezvous socket the serving daemon holds. */
  readonly socketPath: string;
  /** Which part of the proof could not be completed. */
  readonly reason: DaemonNotReplacedReason;
  /** The pid the daemon reported, when it reported one. */
  readonly pid?: number;
  constructor(fields: {
    socketPath: string;
    reason: DaemonNotReplacedReason;
    pid?: number;
  }) {
    super(
      `the daemon serving ${fields.socketPath} was not replaced — ${notReplacedClause(fields.reason, fields.pid)}; nothing was stopped`,
    );
    this.name = "DaemonNotReplacedError";
    this.socketPath = fields.socketPath;
    this.reason = fields.reason;
    this.pid = fields.pid;
  }
}

/** The plain-words clause for each reason — derived from the field, never
 *  parsed back out of the message. */
function notReplacedClause(
  reason: DaemonNotReplacedReason,
  pid: number | undefined,
): string {
  const who = pid === undefined ? "" : ` (pid ${pid})`;
  switch (reason) {
    case "no-self-report":
      return "this supervisor cannot read a compatible daemon's own pid";
    case "no-pid":
      return "the daemon did not report its own pid";
    case "pid-not-a-holder":
      return `the pid the daemon reported${who} is not a holder of the socket by the OS's own reading`;
    case "holders-unattributed":
      return `the OS would not say which process holds the socket, so the daemon's pid${who} could not be checked`;
    case "holder-is-self":
      return "the daemon is served by this very process";
  }
}

/** True iff `err` is a {@link DaemonNotReplacedError}. Brand-checked like
 *  {@link isContractSkewError}, and it attests every field the narrowed type
 *  promises — `reason` must be one of the closed set. */
export function isDaemonNotReplacedError(
  err: unknown,
): err is DaemonNotReplacedError {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    isDaemonNotReplaced?: unknown;
    socketPath?: unknown;
    reason?: unknown;
    pid?: unknown;
  };
  return (
    e.isDaemonNotReplaced === true &&
    typeof e.socketPath === "string" &&
    (DAEMON_NOT_REPLACED_REASONS as readonly unknown[]).includes(e.reason) &&
    (e.pid === undefined || (Number.isInteger(e.pid) && (e.pid as number) > 0))
  );
}

/** True iff `err` is a `DaemonContractSkewError` — a genuine contract skew the
 *  soul's `connect` raised. Brand-checked (not `instanceof`) so it holds across
 *  module-instance / realm boundaries, the same robustness oRPC errors use. */
export function isContractSkewError(
  err: unknown,
): err is DaemonContractSkewError {
  const e = err as {
    isContractSkew?: unknown;
    subject?: unknown;
    daemonVersion?: unknown;
    requiredVersion?: unknown;
  };
  return (
    typeof err === "object" &&
    err !== null &&
    e.isContractSkew === true &&
    // The narrowed type promises its FIELDS (`subject` for the flavor a
    // consumer logs/routes by; the versions for the incompatible status arm
    // and the typed rethrow) — so the brand attests them all: a foreign
    // brand-carrier without the payload must not narrow to a type whose
    // fields it cannot honor.
    typeof e.subject === "string" &&
    typeof e.daemonVersion === "string" &&
    typeof e.requiredVersion === "string"
  );
}

/**
 * The one-click "Restart kaval" action (B3.2 — supervised restart).
 *
 * A module-level singleton so the affordances that trigger it — the kaval rail
 * dialog (a running or degraded daemon), the DegradedCanvas (a dead one) and the
 * command palette — share one in-flight guard per host and one toast. EVERY call
 * names the host it restarts: the restart goes to that host's padi
 * (`padiRpcOf(host)`), never to whichever host happens to be active when the
 * call lands. The handler is deliberately thin: it fires the `padiSurface`
 * `lifecycle.recycleKaval` procedure and reports the outcome, naming the host.
 * padi does the session-preserving work host-side (snapshot → drain → recycle
 * kaval, padi itself staying up) and brings the terminals back by itself. The
 * daemon's live `restarting`→`connected` state rides the `daemonStatus` surface,
 * so the rail and canvas reflect progress without this hook tracking it.
 */

import {
  type DaemonStatus,
  kavalNotReplacedTerminals,
  kavalNotReplacedWhy,
} from "@kolu/padi-client/surface";
// The declared-error narrowing verbs come from the surface receptacle
// (`@kolu/surface/solid`, which now OWNS them — they were re-exports from
// `@orpc/client`): the transport vendor stays encapsulated behind the surface
// boundary, and there is no longer a vendor to reach for.
import { toError } from "@kolu/surface/run-stream";
import { Effect } from "effect";
import { encodeHostKey, type HostKey } from "kolu-common/hostKey";
import { createSignal } from "solid-js";
import { toast } from "solid-sonner";
import { hostLabel } from "../host/hostChipTone";
import type { UiAction } from "../runAction";
import { client, padiRpcOf } from "../wire";
import { liveWarming } from "./useDaemonStatus";

// The hosts with a restart in flight, from click until the restart RPC settles —
// closes the visible click window immediately (before the surface state flips)
// so a double-click can't fire a second recycle (the server coalesces too).
// KEYED BY HOST, like `renewingHosts` below: one host's restart must not disable
// (or swallow) another host's button. Module-private: the shared
// `restartInFlight` predicate below is the one every affordance reads.
const [restartingHosts, setRestartingHosts] = createSignal<ReadonlySet<string>>(
  new Set(),
);

/** The one "a restart is underway on THIS host, disable the button" predicate,
 *  read by every affordance that triggers `restartDaemon`. In flight while this
 *  host's local click is being serviced (`restartingHosts`) OR while `status` —
 *  the caller's status for the same host — is mid-transition
 *  ({@link liveWarming} — `restarting`/`connecting`, FLOORED on transport
 *  liveness); the latter arm catches a restart another client kicked off, which
 *  the local signal can't see. Both the kaval dialog and the DegradedCanvas
 *  disable on this, so the two buttons can't disagree on what counts as in
 *  flight.
 *
 *  `live` is THAT host's own transport liveness, from the same caller that holds
 *  its `status` — never another host's channel. The `liveWarming(status?.state,
 *  live)` arm then floors exactly as `daemonWarming()` does for the active host
 *  (both project from the shared `liveWarming`: over a dead/half-open link the
 *  warming claim reads false, and the button can't stick disabled beside the grey
 *  "unknown" dot the dot/canvas already paint). The extra leading click arm is
 *  the local signal the daemon surface can't yet see — transport-independent (it
 *  closes the click window before the state flips). */
export function restartInFlight(
  host: HostKey,
  status: DaemonStatus | undefined,
  live: boolean,
): boolean {
  return (
    restartingHosts().has(encodeHostKey(host)) ||
    liveWarming(status?.state, live)
  );
}

/** Restart `host`'s kaval daemon, preserving the session — on that host's padi,
 *  whichever host is active when the call lands. Safe to call from several
 *  affordances; a call for a host whose restart is in flight is ignored. */
export function restartDaemon(host: HostKey): UiAction {
  return Effect.suspend(() => {
    const key = encodeHostKey(host);
    if (restartingHosts().has(key)) return Effect.void;
    setRestartingHosts((s) => new Set(s).add(key));
    const where = hostLabel(host);
    const id = toast.loading(`Restarting kaval on ${where}…`);
    // The DECLARED error union rides the effect's error channel (SK6/D4), so
    // `catchTag` IS the discriminant — and the compiler matches the tag against
    // the procedure's own union, so a rename in `@kolu/padi-client/surface` is a compile
    // error here rather than a toast printing `undefined`. What `catchTag` does NOT catch
    // is the framework's `SurfaceCallFailure` half, which is exactly right: a
    // transport drop is neither declared refusal, and the residual arm below says so.
    return padiRpcOf(host)
      .lifecycle.recycleKaval()
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            toast.success(
              `kaval restarted on ${where} — your terminals are coming back`,
              { id },
            );
          }),
        ),
        Effect.catchTag("KavalContractSkew", (skew) =>
          // Surface the server's own message (the versions ride it, typed —
          // dev/skills/kolu-client/SKILL.md: never swallow `err.message`) AND the guidance the
          // typed skew lets us add: a restart can't fix a contract skew, so point at
          // the recovery the `incompatible` daemon state surfaces beside this toast
          // (the skew card / dialog's "Update & restart kaval").
          Effect.sync(() => {
            toast.error(
              `Couldn’t restart kaval on ${where}: ${skew.message} — restarting can’t fix that. Use “Update & restart kaval”.`,
              { id },
            );
          }),
        ),
        Effect.catchTag("KavalNotReplaced", (refused) =>
          // The restart stopped no daemon: the running kaval could not be proven
          // the process to stop. Say so in plain words, with the reason and what
          // happened to the terminals both read off the refusal's data.
          Effect.sync(() => {
            toast.error(
              `kaval on ${where} was not restarted — ${kavalNotReplacedWhy(refused.reason)}. The old daemon is still running; ${kavalNotReplacedTerminals(refused.terminals)}`,
              { id },
            );
          }),
        ),
        // Everything the procedure never promised — a transport drop, a keyed-map
        // rejection — normalised before its message is read.
        Effect.catch((err) =>
          Effect.sync(() => {
            toast.error(
              `Couldn’t restart kaval on ${where}: ${toError(err).message}`,
              { id },
            );
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            setRestartingHosts((s) => {
              const next = new Set(s);
              next.delete(key);
              return next;
            });
          }),
        ),
      );
  });
}

// The hosts with a renew in flight, from click until the drain RPC settles —
// the renew twin of `restartingHosts` above (same double-fire guard; a second
// drain queued behind the first is never useful). KEYED BY HOST: renew is a
// per-host, multi-second operation, so one host's in-flight renew must not
// disable (or swallow) another host's button.
const [renewingHosts, setRenewingHosts] = createSignal<ReadonlySet<string>>(
  new Set(),
);

/** The "an update-&-restart is underway on THIS host" predicate — gates the
 *  `UpdateKavalButton` the way `restartInFlight` gates the Restart button. */
export function renewInFlight(host: HostKey): boolean {
  return renewingHosts().has(encodeHostKey(host));
}

/** Update & restart a host's daemon stack — the CONTRACT-SKEW recovery (SK5,
 *  D1: the ONE action for `incompatible`, on BOTH local and remote hosts).
 *  Calls `hosts.renewDaemon`: the binder drains that host's padi (session
 *  persisted), the reconnect loop re-dials — re-realising the CURRENT closure
 *  on the host — and the fresh padi's converge policy recycles the old kaval
 *  from its new build. Re-entrant calls while one is in flight are ignored. */
export function renewDaemon(host: HostKey): UiAction {
  return Effect.suspend(() => {
    const key = encodeHostKey(host);
    if (renewingHosts().has(key)) return Effect.void;
    setRenewingHosts((s) => new Set(s).add(key));
    const id = toast.loading("Updating & restarting kaval…");
    return client.hosts.renewDaemon({ host }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          // HONEST at answer time: the RPC answers when the DRAIN takes (the old
          // padi persisted + exited) — the re-provision + fresh kaval land
          // asynchronously via the binder's reconnect loop, and the daemon-status
          // chrome (the same surface that raised the skew card) narrates that
          // convergence live. Claiming "restarted at the current build" here would
          // assert an outcome this call never waits for.
          toast.success(
            "Host daemon drained — re-provisioning the current build; kaval reconnects shortly",
            { id },
          );
        }),
      ),
      Effect.catch((err) =>
        Effect.sync(() => {
          toast.error(`Couldn’t update kaval: ${toError(err).message}`, { id });
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          setRenewingHosts((s) => {
            const next = new Set(s);
            next.delete(key);
            return next;
          });
        }),
      ),
    );
  });
}

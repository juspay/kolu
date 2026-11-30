/** The ONE kolu client-error interpreter (SR11, fork-A) — the single place kolu's
 *  app-owned {@link ClientErrorPolicy} arms are rendered. Registered at BOTH seams
 *  (`connectSurfaces` for the root app cells — origin-free; `connectSurfaceMap` for the
 *  padi map — origin `{ key }` injected per entry), so a spec-declared `client.onError`
 *  policy reaches app code on a subscription failure without any use-site `onError`. It
 *  REPLACES the hand-rolled `surfaceSubError` (createHostWire) and `onHostMembershipError`
 *  (`wire.ts`) — both folded in.
 *
 *  Arms:
 *   - `toast`     — plain `${label} error: ${msg}` (root app cells + membership);
 *   - `hostToast` — `Host ${hostLabel(origin.key)} ${label} error: ${msg}` (urgency,
 *     and — the 4C ruling — daemonStatus, whose chip now gains host attribution and
 *     whose background failure becomes a host-named toast);
 *   - `scopedSub` — the retained per-host sub split: the GROUNDED-active host toasts
 *     `${label}: ${msg}`; a background host logs (never dropped). Activeness is the
 *     GROUNDED enc-compare (the active host vs `origin.key`, both encoded — never
 *     raw `activeHost`, never ref identity), matching the retained-scope contract.
 *
 *  m6 dedup: every toast carries a deterministic `{ id }` keyed on `kind:label:host`, so
 *  daemonStatus — opened at TWO subscriptions per host (createHostWire + the chip) —
 *  collapses its identical `Host X daemon status error` to ONE (solid-sonner updates the
 *  existing toast in place) instead of stacking two.
 *
 *  Built over the active-host reading rather than importing it, because the reading
 *  lives in `wire.ts`, which opens the socket at module scope (`wire.ts` binds it to
 *  `groundedActiveHost`). */

import { encodeHostKey } from "kolu-common/hostKey";
import type { ClientErrorPolicy } from "kolu-common/surface";
import type { HostKey } from "kolu-common/surfacesWithPadi";
import { type Accessor, untrack } from "solid-js";
import { toast } from "solid-sonner";
import { match } from "ts-pattern";
import { hostLabel } from "./host/hostChipTone.ts";

export type ClientErrorInterpreter = (
  p: ClientErrorPolicy,
  err: Error,
  origin?: { key: HostKey },
) => void;

export function createClientErrorInterpreter(
  /** The GROUNDED-active host — `null` before it is grounded. */
  activeHost: Accessor<HostKey | null>,
): ClientErrorInterpreter {
  return (p, err, origin) => {
    const originEnc = origin ? encodeHostKey(origin.key) : "";
    const id = `${p.kind}:${p.label}:${originEnc}`;
    // `hostToast` and `scopedSub` ride ONLY origin-bearing (map-entry) members — a
    // root-surface member is typed to the origin-free `toast` arm (F8). So a missing
    // origin in either is an IMPOSSIBLE state (origin injection regressed): FAIL LOUD
    // rather than silently emit an unattributed toast / a `for ?` background line
    // (caught-error-must-not-collapse). `originEnc` then equals `encodeHostKey(origin.key)`.
    const requireOrigin = (): HostKey => {
      if (!origin)
        throw new Error(
          `interpretClientError: ${p.kind} "${p.label}" reached with no origin — ` +
            "it is declared on a map-entry member; origin injection must have regressed.",
        );
      return origin.key;
    };
    match(p)
      .with({ kind: "toast" }, (t) => {
        toast.error(`${t.label} error: ${err.message}`, { id });
      })
      .with({ kind: "hostToast" }, (t) => {
        toast.error(
          `Host ${hostLabel(requireOrigin())} ${t.label} error: ${err.message}`,
          { id },
        );
      })
      .with({ kind: "scopedSub" }, (t) => {
        requireOrigin();
        // SAMPLED: which host is active at the moment the error lands. The
        // interpreter runs from a subscription's error EDGE, an effect callback
        // — a strict-read window — so this read must subscribe nothing; it is
        // a fact about this one error, not a reason to re-run anything.
        const g = untrack(activeHost);
        const active = g !== null && encodeHostKey(g) === originEnc;
        if (active) toast.error(`${t.label}: ${err.message}`, { id });
        else
          console.error(
            `createHostWire: background ${t.label} for ${originEnc}: ${err.message}`,
          );
      })
      .exhaustive();
  };
}

/** The single canvas-surface precedence — which surface the workspace shows,
 *  and in what order. Collapses App.tsx's outer `<Show>` connecting-gate and
 *  the multi-arm `<Switch>` into one total, exclusive partition, so the
 *  precedence is named once.
 *
 *  The pure decision (type + arm order + payloads) lives in the dependency-free
 *  `resolveCanvasMode`; this module gathers the live facts AND owns the boot
 *  deadline (#1763): it reads the per-host episode anchor, feeds the ONE resolve the
 *  observer's `{ transportLive, exceeded }` pair, and writes the frame's tag back — all
 *  in one memo evaluation (see `bootDeadline.ts`). It reads the ACTIVE entry's connection state
 *  (`padiMap.entry(activeHost()).state()`) to pick the discriminated {@link CanvasFacts}
 *  arm — the kaval-derived facts are gathered ONLY when the entry is `connected`
 *  (off any other host they'd be stale), which the discriminated union makes
 *  structural, not a convention.
 *
 *  Lives in `kaval/` beside `useDaemonStatus` (whose accessors it composes)
 *  and takes the session/terminal facts as injected accessors — mirroring
 *  `isWarming`/`refuseIfWarming` — so the module never imports `terminal/`
 *  (no kaval→terminal cycle). */

import { encodeHostKey } from "kolu-common/hostKey";
import type { ConnectPhase } from "kolu-common/surfacesWithPadi";
import {
  type CanvasFacts,
  type CanvasMode,
  resolveCanvasMode,
} from "./canvasModeResolver";
import { isConnectPhase } from "../host/connectCanvasCopy";
import { activeHost, connectionInfo, hostKeys, padiMap } from "../wire";
import { NO_LOG_LINES } from "@kolu/solid-logtail";
import type { LogAbsence } from "./canvasModeResolver";
import {
  bootDeadlineExceeded,
  pruneBootAnchors,
  recordBootFrame,
  watchedBootIdentity,
} from "./bootDeadline";
import { getMonotonicNow } from "../time/clock";
import {
  connectTailQuiet,
  noteConnectTail,
  pruneConnectTails,
} from "./connectTailClock";
import {
  activeEntryState,
  daemonChannelLive,
  daemonStatusPending,
  daemonWarming,
  downState,
  isActiveHostLocal,
  listIsAuthoritative,
  localDaemonStatus,
} from "./useDaemonStatus";

export type { CanvasMode } from "./canvasModeResolver";

/** Resolve the canvas surface in strict precedence order. Reads the ACTIVE
 *  entry's connection state for the discriminant and the daemon accessors for
 *  the connected-arm facts; takes session-loading and terminal-count as injected
 *  accessors (a kaval module must not import `terminal/`). Gathers the live facts
 *  into the matching {@link CanvasFacts} arm, then runs the ONE boot-deadline-aware
 *  resolve and folds the frame into the per-host anchor. */
export function canvasMode(deps: {
  isLoading: () => boolean;
  terminalCount: () => number;
  recordsAwaited: () => number;
}): CanvasMode {
  // THIS browser's link to kolu-server, read ONCE. Two decisions below turn on it — the
  // #2129 observability floor and the connect-log's `link-down` reason — and they ask the
  // same question ("can we see the server?"), so they must not answer it from two
  // accessors. The source is the map's OWN watchdog liveness: the very value
  // `floorOnLiveness` is handed, so "the entry is connected" and "the link is live" cannot
  // disagree by construction. NOT `daemonTransportLive()` (`app.health().live` = transport
  // ∧ every readiness cell's `liveWhen` predicate): a future readiness cell on koluSurface
  // would drop it over a perfectly live socket and silently disable the boot deadline
  // entirely — the #1763 no-escape class, re-opened from an unrelated module.
  // `daemonChannelLive()` (transport ∧ entry-connected) cannot serve either: it is false on
  // every not-yet-connected arm by construction, so it cannot tell a host that is genuinely
  // warming from a browser that has lost the server.
  const linkLive = padiMap.live();
  // Facts every arm carries — the loading guard reads only these, before the
  // entry-state switch ever consults an arm.
  const liveness = {
    isLoading: deps.isLoading(),
    daemonPending: daemonStatusPending(),
    isLocalHost: isActiveHostLocal(),
  };
  // The ACTIVE host's OWN connection cell — the SAME channel `ConnectCanvas` narrates off, so
  // the connect-overlay routing reads it too (no cross-channel skew). ONE read yields BOTH the
  // phase and the output tail: they are two fields of one cell frame, and the boot-stalled
  // card's connector arm shows them together. Fed ONLY into the not-yet-connected arms
  // (warming/unobservable/not-a-member): the `connected` arm carries neither, so a stale/lagging cell can
  // never route the overlay over a connected host (A'). `connectionInfo()` is floored on the
  // map's transport liveness (C'), so a stale cell already demotes before it reaches here.
  // NARROW the phase to the framework's `ConnectPhase` (the narrated subset) at THIS boundary:
  // a `connected`/`disconnected`/`failed` cell phase is not a connect phase → `undefined` (no
  // overlay), so the resolver's arm can carry only a real connect phase and its routing is a
  // plain `!== undefined`.
  const info = connectionInfo();
  const phase = info?.phase;
  const connectPhase: ConnectPhase | undefined =
    phase !== undefined && isConnectPhase(phase) ? phase : undefined;
  // The tail, TOTAL, plus — separately — WHY it is empty when the cell handed us no frame
  // at all. This is the one site that holds both halves of that question: the cell read
  // above and `linkLive`, the very liveness the map's floor applies. Two different
  // situations produce a missing cell — the floor DROPPED the live word because our link
  // to the publisher is dead, or no frame has landed yet — and only the first is a link
  // problem. Deciding it here means the boot-stalled card renders a reason it was TOLD;
  // it used to infer "kolu's link to this browser went quiet" from a bare `undefined`,
  // which was true only via a four-file chain no type expressed.
  const connectLog = info?.log ?? NO_LOG_LINES;
  const connectLogAbsence: LogAbsence | undefined =
    info === undefined && !linkLive ? "link-down" : undefined;
  // The per-host key and the monotonic tick, read once for the tail clock here and the boot
  // deadline below. The tick makes this memo re-evaluate each second, so a wedged overlay's
  // elapsed crosses its ceiling (the same 1s cadence the deleted daemon ceiling rode) and the
  // tail clock's silence advances. `activeHost()` is always defined (even during the
  // membership stall where `activeScope()` is undefined).
  const hostEnc = encodeHostKey(activeHost());
  const nowMs = getMonotonicNow()();
  // How long the tail's last line has stood (`connectTailClock.ts`) — narration, like the
  // tail itself, that rides the boot tag onto the stalled card.
  noteConnectTail(hostEnc, connectLog, nowMs);
  const connectQuiet = connectTailQuiet(hostEnc, nowMs);
  // The active entry's connection state is the discriminant. A non-`connected`
  // host's re-served daemonStatus is frozen stale, so the kaval-derived facts are
  // gathered ONLY on the `connected` arm.
  const state = activeEntryState();
  let facts: CanvasFacts;
  switch (state.kind) {
    case "warming":
      facts = {
        ...liveness,
        entry: "warming",
        connectPhase,
        connectLog,
        connectLogAbsence,
        connectQuiet,
      };
      break;
    case "failed":
      // The failed arm feeds the resolver the DISCRIMINANT only — the episode itself is read
      // by `failedEpisode` at the surfaces that show it (see its doc in `useDaemonStatus.ts`).
      facts = { ...liveness, entry: "failed" };
      break;
    case "not-a-member":
      facts = {
        ...liveness,
        entry: "not-a-member",
        connectPhase,
        connectLog,
        connectLogAbsence,
        connectQuiet,
      };
      break;
    // BLIND — the map's floor moved the entry off its published arm because THIS browser
    // cannot reach the publisher (#1568/#2129). It reaches the resolver as its own fact, not
    // as a `warming` one, so the boot deadline can't mistake our outage for the host's slow
    // start. `connectPhase` is structurally `undefined` here (the arm carries no `connection`
    // for `connectionInfo()` to read), and that same absence is what makes `connectLogAbsence`
    // read `link-down` — so the overlay narrates the real reason rather than an empty tail.
    case "unobservable":
      facts = {
        ...liveness,
        entry: "unobservable",
        connectPhase,
        connectLog,
        connectLogAbsence,
        connectQuiet,
      };
      break;
    case "connected":
      facts = {
        ...liveness,
        entry: "connected",
        down: downState(),
        warming: daemonWarming(),
        daemonState: localDaemonStatus()?.state,
        terminalCount: deps.terminalCount(),
        recordsAwaited: deps.recordsAwaited(),
        listAuthoritative: listIsAuthoritative(),
        channelLive: daemonChannelLive(),
      };
      break;
  }
  // The #1763 boot deadline, in ONE memo evaluation (C1): prune departed hosts' anchors,
  // read `exceeded` off the PRIOR frame's stored anchor, run the ONE resolve, then fold this
  // frame's tag back. `activeHost()` is always defined (even during the membership stall
  // where `activeScope()` is undefined), so the anchor keyed on it fixes Hole A structurally.
  // Prune departed hosts' anchors ONLY once membership has snapshotted (non-empty). An EMPTY
  // `hostKeys()` is the pre-snapshot warming window (`wire.ts`), NOT "every host left" —
  // `LOCAL_HOST` is the unremovable seed, so a LOADED membership always contains it (the same
  // `keys.length === 0` distinction `hostReconcileTarget` draws). Pruning on empty would delete
  // the active host's OWN anchor every tick during the membership stall (Hole A), reset its
  // elapsed to 0, and the ceiling could never fire — leaving "Connecting to local…" up forever.
  const members = hostKeys();
  if (members.length > 0) {
    const memberEncs = members.map(encodeHostKey);
    pruneBootAnchors(memberEncs);
    pruneConnectTails(memberEncs);
  }
  // The #1908 R8a campaign backstop: `bootDeadlineExceeded` folds the class ceiling AND the
  // class-blind campaign cell on the one monotonic `nowMs`; `recordBootFrame` arms the campaign
  // cell off the frame's own tag (the connector-owned `provisioning` leg). Both are pure client-
  // monotonic — no server `sinceMs` (frame-stamped + wall-clock). A user Retry connection resets
  // this host's deadline explicitly via `resetBootDeadline` (in the card), not read here.
  // The observer's pair is floored on BOTH sides by the ONE `linkLive` read above (#2129):
  // here, so no verdict is REACHED across the interval between frames (a frozen tab runs
  // none), and in `resolveCanvasMode`, so no anchor ARMS or ADVANCES across frames observed
  // while blind. Neither covers the other's case — see `bootDeadlineExceeded`.
  const exceeded = bootDeadlineExceeded(hostEnc, nowMs, linkLive);
  // Both halves of the sample-and-hold travel together: the verdict, and the boot that earned
  // it. The resolver reads the second only while blind — where the demotion the outage itself
  // causes has already rewritten the live facts, so they can no longer name the boot they
  // describe. See `resolveCanvasMode`'s exempt arm.
  const { mode, tag } = resolveCanvasMode(facts, {
    transportLive: linkLive,
    exceeded,
    earnedBoot: watchedBootIdentity(hostEnc),
  });
  recordBootFrame(hostEnc, tag, nowMs);
  return mode;
}

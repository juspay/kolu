/**
 * DegradedCanvas — the honest "the terminal daemon is down" surface.
 *
 * B2's empty-canvas-lie fix: when kaval (the pty-host daemon) is `dead` (never
 * came up at boot) or `degraded` (died mid-session), the canvas must say so —
 * NOT show the same "you have no terminals" welcome that a healthy, empty kolu
 * shows. #1034's worst lie was a respawn-timeout leaving a user staring at an
 * empty canvas indistinguishable from a fresh start, their 20-terminal session
 * seemingly gone. This surface is visibly distinct: a warning-toned card naming
 * the real problem.
 *
 * B3.2 makes it self-healing: a one-click "Restart kaval" recovers the daemon
 * (recycle → fresh) and offers the preserved session for restore on the empty
 * canvas. Here we name what happened and give the user that single button.
 *
 * SK4/SK5 add the third arm: `incompatible` — a PROVEN contract skew. Its card
 * states BOTH versions from the typed status fields and offers the ONE recovery
 * that can work — "Update &amp; restart kaval" (`hosts.renewDaemon`, the binder's
 * drain → re-realise pipeline) — and deliberately NO Restart verb: by the arm's
 * construction a respawn from the host's current closure has already been tried
 * and skewed, so offering Restart would be the dead-end loop this fix removes.
 * The affordance is a total function of the state sum.
 */

import { runAction } from "../runAction";
import { type Component, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import DocLink from "../ui/DocLink";
import { WarningIcon } from "../ui/Icons";
import type { DaemonDownState } from "./daemonPresentation";
import RestartKavalButton from "./RestartKavalButton";
import UpdateKavalButton from "./UpdateKavalButton";
import { activeHost } from "../wire";
import { restartDaemon, restartInFlight } from "./useDaemonRestart";
import { daemonChannelLive, localDaemonStatus } from "./useDaemonStatus";

/** The restartable down card — `dead` (never came up) / `degraded` (died
 *  mid-session). `downState()` in useDaemonStatus.ts is the single source that
 *  narrows the full `DaemonState` to the down union (a `restarting` daemon is
 *  coming back, not down, so it never renders here). */
/** The shared danger-card shell — the identical border/icon/heading chrome
 *  both down cards wear. Only the copy and the recovery action differ per arm,
 *  so the shell lives once (the twin of the button-side `InlineConfirmButton`
 *  extraction: one frame, per-arm content). */
const DangerCard: Component<{
  heading: string;
  versions?: JSX.Element;
  children: JSX.Element;
  action: JSX.Element;
}> = (props) => (
  <div class="mx-6 max-w-md rounded-xl border border-danger/50 bg-danger/5 px-6 py-5">
    <div class="flex items-start gap-3">
      <WarningIcon class="mt-0.5 h-6 w-6 shrink-0 text-danger" />
      <div class="min-w-0">
        <h2 class="text-sm font-semibold text-fg">{props.heading}</h2>
        {props.versions}
        {props.children}
        <div class="mt-3">{props.action}</div>
      </div>
    </div>
  </div>
);

const RestartableCard: Component<{ state: "dead" | "degraded" }> = (props) => {
  const isDead = () => props.state === "dead";
  return (
    <DangerCard
      heading={
        isDead()
          ? "kaval didn’t start"
          : "kaval — your terminal daemon — stopped"
      }
      action={
        <RestartKavalButton
          host={activeHost()}
          // The active host's status and its own liveness — the canvas is the
          // active host's by definition.
          inFlight={restartInFlight(
            activeHost(),
            localDaemonStatus(),
            daemonChannelLive(),
          )}
          tone="danger"
          // The canvas is the ACTIVE host's by definition; the host is read at
          // the click, so the restart goes where the card was shown.
          onConfirm={() =>
            runAction("restart kaval", restartDaemon(activeHost()))
          }
        />
      }
    >
      <p class="mt-1.5 text-sm leading-relaxed text-fg-2">
        <span class="font-mono text-fg">kaval</span> is the process that owns
        your shells.{" "}
        <Show
          when={isDead()}
          fallback="It went away, so the terminals it was running ended."
        >
          It couldn’t be started, so no terminals can run yet.
        </Show>{" "}
        This isn’t an empty workspace — it’s a daemon that needs to come back.
      </p>
      <p class="mt-2 text-xs leading-relaxed text-fg-3">
        Your saved session is preserved. Restart kaval to bring it back — your
        terminals come back by themselves on the fresh daemon.{" "}
        <DocLink slug="kaval">Learn more →</DocLink>
      </p>
    </DangerCard>
  );
};

/** The contract-skew card (SK5) — both versions from the TYPED status fields,
 *  and the renew action. No Restart verb, by construction.
 *
 *  WHY IT PROMISES THE TERMINALS BACK. `UpdateKavalButton` → `renewDaemon` →
 *  `hosts/renewDaemon` → the binder drains this host's padi and re-dials,
 *  re-realising the current closure (`server/src/index.ts`'s
 *  `renewHostDaemon`). The fresh padi's converge then meets the OLD kaval,
 *  whose contract is the skew this card names, and kaval's policy RECYCLES a
 *  contract skew: it replaces the old daemon with its own (`recycled` over a
 *  fresh bind, in `surface-daemon-supervisor`'s converge) — which
 *  `readConvergence` reads as `kolu-replaced-it`, the arm whose boot restores
 *  the saved session by itself (`padi/src/daemonBoot/daemonMain.ts`,
 *  `onNotAdopted`). So there is no card to press afterwards, and saying the
 *  session is "offered for restore" would describe a screen that never
 *  appears. */
const IncompatibleCard: Component<{
  daemonVersion: string;
  requiredVersion: string;
}> = (props) => (
  <DangerCard
    heading="kaval is incompatible with this kolu"
    versions={
      <p
        class="mt-1.5 font-mono text-xs text-fg-2"
        data-testid="kaval-skew-versions"
      >
        this host’s kaval speaks{" "}
        <span class="font-semibold text-danger">{props.daemonVersion}</span> ·
        your kolu needs{" "}
        <span class="font-semibold text-ok">{props.requiredVersion}</span>
      </p>
    }
    action={<UpdateKavalButton host={activeHost()} tone="danger" />}
  >
    <p class="mt-2 text-sm leading-relaxed text-fg-2">
      Restarting can’t fix this — the host’s kaval binary is from an older kolu
      install, and a respawn brings back the same version. Updating
      re-provisions the current build on the host and starts a correct-version
      kaval.
    </p>
    <p class="mt-2 text-xs leading-relaxed text-fg-3">
      Your saved session is preserved. The fresh kaval replaces the one running
      here, so your terminals come back by themselves on it — no restore to
      press. <DocLink slug="kaval">Learn more →</DocLink>
    </p>
  </DangerCard>
);

const DegradedCanvas: Component<{ down: DaemonDownState }> = (props) => {
  // Discriminate ONCE — each accessor narrows the union, so neither card ever
  // needs a cast and the affordance stays a total function of the sum.
  const skew = () =>
    props.down.state === "incompatible" ? props.down : undefined;
  const restartable = () =>
    props.down.state === "incompatible" ? undefined : props.down;
  return (
    <div
      data-testid="degraded-canvas"
      data-daemon-state={props.down.state}
      class="relative flex-1 min-h-0 flex items-center justify-center canvas-grid-bg"
    >
      <Show when={restartable()}>
        {(d) => <RestartableCard state={d().state} />}
      </Show>
      <Show when={skew()}>
        {(d) => (
          <IncompatibleCard
            daemonVersion={d().daemonVersion}
            requiredVersion={d().requiredVersion}
          />
        )}
      </Show>
    </div>
  );
};

export default DegradedCanvas;

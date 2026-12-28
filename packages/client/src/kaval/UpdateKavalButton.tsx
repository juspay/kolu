/**
 * The "Update &amp; restart kaval" button — the CONTRACT-SKEW recovery verb
 * (SK5). Renders wherever the daemon state is `incompatible` (the skew canvas
 * card and the kaval dialog's incompatible banner), on BOTH local and remote
 * hosts (D1: no host split — by `incompatible`'s construction a respawn from
 * the host's current closure has already been tried and skewed, so the only
 * action offered is the one that changes the closure).
 *
 * Destructive (drains the host's padi; its terminals restart on the fresh
 * stack), so it rides the same inline-confirm shell as Restart kaval. The
 * confirmed action is `renewDaemon(props.host)` — the binder-owned drain →
 * re-realise → fresh correct-version kaval pipeline — for the host the caller
 * names, which the confirm copy names too.
 */

import type { HostKey } from "kolu-common/hostKey";
import type { Component } from "solid-js";
import { hostLabel } from "../host/hostChipTone";
import { runAction } from "../runAction";
import { RestartIcon } from "../ui/Icons";
import InlineConfirmButton from "../ui/InlineConfirmButton";
import { renewDaemon, renewInFlight } from "./useDaemonRestart";

const UpdateKavalButton: Component<{
  /** The host whose daemon stack this updates & restarts. */
  host: HostKey;
  tone: "neutral" | "danger";
  /** Runs before the confirmed renew (the dialog closes itself here). */
  onConfirm?: () => void;
}> = (props) => (
  <InlineConfirmButton
    label="Update & restart kaval"
    inFlightLabel="Updating…"
    confirmCopy={`Update & restart kaval on ${hostLabel(props.host)}? This drains the host daemon, re-provisions the current build on the host, and starts a correct-version kaval — the terminals on this host restart.`}
    tone={props.tone}
    inFlight={renewInFlight(props.host)}
    icon={<RestartIcon class="h-3.5 w-3.5" />}
    testid="update-kaval"
    onConfirm={() => {
      props.onConfirm?.();
      runAction("update kaval", renewDaemon(props.host));
    }}
  />
);

export default UpdateKavalButton;

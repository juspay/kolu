/**
 * The printed-URL card's open state — a singleton target, evaluated only while
 * a card is open (never per-render, never frozen at click).
 *
 * Named `printedUrlCardState` (not `printedUrlCard`) so it never collides with
 * `PrintedUrlCard.tsx` on case-insensitive filesystems (macOS APFS / Nix store
 * volumes): TypeScript probes `PrintedUrlCard.ts` first and would bind this
 * module instead of the component, with no `PrintedUrlCard` export.
 *
 * The JOIN itself is a reactive derivation over the ports + forwards stores in
 * the card component; this module only holds *which* URL/terminal was clicked
 * and *where* to anchor the card. The terminal a target names closes it when
 * that terminal goes (`PrintedUrlCardMount`).
 */

import { parseLoopbackUrl } from "@kolu/url-shape";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, createSignal } from "solid-js";

export type PrintedUrlCardTarget = {
  terminalId: TerminalId;
  /** The raw URI as the link provider reported it. */
  uri: string;
  port: number;
  /** Scheme from the printout — doors carry TLS bytes when this is https:. */
  protocol: "http:" | "https:";
  pathname: string;
  search: string;
  hash: string;
  /** Viewport coordinates of the click — the card anchors here. */
  x: number;
  y: number;
};

const [target, setTarget] = createRoot(() =>
  createSignal<PrintedUrlCardTarget | null>(null, {
    name: "printedUrlCardTarget",
  }),
);

/** Open the card on a printed URL. REFUSED unless the URI is a loopback one:
 *  the card is the join offer for a server on this fleet, and a target it
 *  cannot parse has nothing to offer. The target is frozen by the mount's
 *  keyed `<Show>`, so this is the only place the rule can be kept — a card
 *  already open cannot discover its target drifted. */
export function openPrintedUrlCard(next: PrintedUrlCardTarget): void {
  if (parseLoopbackUrl(next.uri) === null)
    throw new Error(
      `the printed-URL card is for loopback URLs only, not ${next.uri}`,
    );
  setTarget(next);
}

export function closePrintedUrlCard(): void {
  setTarget(null);
}

export function printedUrlCardTarget(): PrintedUrlCardTarget | null {
  return target();
}

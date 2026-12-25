/** The Right panel's FRONT door: "open this file:line in the Right panel's
 *  Code tab", which a terminal link and a deep link call from outside any
 *  view, and the door the panel's own Code view is handed. Every other Code
 *  view has a door of its own (`codeDoor.ts`).
 *
 *  `openInCodeTab(...)` encapsulates the coordinated writes (terminal focus +
 *  tab/browse-mode + visibility uncollapse + pending request) so the SolidJS
 *  effect-ordering invariant lives here, not at every call site.
 *
 *  Visibility (desktop uncollapse / mobile drawer open) is dispatched
 *  IMPERATIVELY from here, not by a subscriber over `pendingOpen`. Revealing
 *  the panel is an act, not state: the only thing that decides it is the call
 *  that was just made, and an act driven from a subscription answers the
 *  signal's notification rules instead — which is how the
 *  `file-ref-link.feature` "re-click after collapse" canary was lost once
 *  already. The `pendingOpen` signal stays for the *content* consumer, where
 *  a repeat of the same `path:line` must still re-paint: that is what its
 *  `equals: false` is for (`codeDoor.ts`'s `codeDoorCell`). */

import type { TerminalId } from "kolu-common/surface";
import type { Accessor } from "solid-js";
import { useTerminalStore } from "../terminal/useTerminalStore";
import { activeHost } from "../wire";
import {
  type CodeDoor,
  codeDoorCell,
  type CodeOpenInput,
} from "../code-view/codeDoor";
import { paneCodeOwner } from "./hostCodeTab";
import type { OpenInCodeTabRequest } from "../code-view/codeTabOpenController";
import { useRightPanel } from "./useRightPanel";

interface OpenInCodeTabInput extends CodeOpenInput {
  /** The terminal whose per-terminal selection and history this request owns —
   *  and whose repo the path resolves against. May be a split. */
  terminalId: TerminalId;
}

// The Right panel's pending request. One panel, one Code view over it: the
// request is meant for that view alone (another view has its own door), and
// that view's landing takes this cell's seat.
const cell = codeDoorCell();

export const pendingOpen = cell.pending;

/** Open the right panel's Code tab at `req.targetMode` showing `req.ref`.
 *  Four reactive writes, which share one microtask flush, so downstream
 *  effects see the changes together: the issuing terminal becomes the
 *  FOCUSED PANE (and so the panel's subject), its tab/mode changes
 *  (`openCodeAt`), workspace visibility changes (`rp.reveal()` — uncollapse
 *  desktop or open the mobile drawer), and the producer signal fires
 *  (`setPending`).
 *
 *  Every one of those writes NAMES the terminal it is about, and none of them
 *  re-reads the focus this function has just moved: a write is STAGED, so
 *  `focusedTerminalId()` / `activeId()` still answer with the pane and tile the
 *  user was on for the rest of this synchronous run. Reading them back would
 *  put the Code tab on the PREVIOUS pane and uncollapse the PREVIOUS tile — the
 *  panel would then surface, showing the wrong terminal's place.
 *
 *  The request is scoped to the issuing terminal ITSELF and its own
 *  `git.repoRoot` — no containing-tile indirection. The panel follows focus,
 *  so a `path:line` clicked in a split resolves against THAT split's repo and
 *  opens in THAT split's panel state; running it against the tile's main
 *  terminal would resolve the path in the wrong repository. (Visibility is the
 *  one tile-wide act: `reveal` is handed the same pane and resolves its tile.) */
export function openInCodeTab(req: OpenInCodeTabInput): void {
  planOpenInCodeTab(req)();
}

/** {@link openInCodeTab} in two halves, for a caller inside a Solid effect
 *  whose callback may read nothing (the deep-link router's settle gate):
 *  every read the open makes — the target's record and repo root, the active
 *  host, the pane's current tab and its merge base, the tile's posture —
 *  happens HERE, and what comes back is the four writes and the raise. */
export function planOpenInCodeTab(req: OpenInCodeTabInput): () => void {
  const rp = useRightPanel();
  const terminals = useTerminalStore();
  const target = terminals.getMetadata(req.terminalId);
  if (target === undefined)
    throw new Error(
      `openInCodeTab: no terminal metadata for ${req.terminalId}`,
    );
  if (target.git.kind !== "repo")
    throw new Error(
      `openInCodeTab: terminal ${req.terminalId} has no repo (git ${target.git.kind})`,
    );
  const repoRoot = target.git.info.repoRoot;
  const request: OpenInCodeTabRequest = {
    ref: req.ref,
    cwd: req.cwd,
    allowBasenameFallback: req.allowBasenameFallback,
    scope: {
      host: activeHost(),
      owner: paneCodeOwner(req.terminalId),
      repoRoot,
      mode: req.targetMode,
    },
  };
  const land = terminals.planFocusTerminalSilently(req.terminalId).land;
  const openCode = rp.planOpenCodeAt(req.terminalId, request.scope.mode);
  const reveal = rp.planReveal(req.terminalId);
  return () => {
    land();
    openCode();
    reveal();
    // LAST, and through the cell: the view's landing runs here, in the turn
    // the request was raised, so an open it can answer off the inventory it
    // already holds is the same frame as the four writes above.
    cell.raise(request);
  };
}

/** The Right panel's door, as its Code view is handed it — and as a reader
 *  that opens into the Right panel hands it on: the panel's one pending
 *  request, and an open that goes through {@link openInCodeTab} for
 *  `terminal()`, the pane the view shows. Opening with no pane is a defect
 *  of the caller, and throws. */
export function rightPanelCodeDoor(
  terminal: Accessor<TerminalId | null>,
): CodeDoor {
  return {
    pending: cell.pending,
    seat: cell.seat,
    open: (req) => {
      const terminalId = terminal();
      if (terminalId === null)
        throw new Error("openInCodeTab: no pane to open the file in");
      openInCodeTab({ ...req, terminalId });
    },
  };
}

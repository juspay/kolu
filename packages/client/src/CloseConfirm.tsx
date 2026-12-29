/** Confirmation dialog shown whenever a terminal is closed.
 *  Adapts its content for plain terminals, terminals with splits,
 *  and terminals that live in a git worktree. */

import Dialog from "@corvu-next/dialog";
import {
  activePr,
  sleepingArm,
  type TerminalMetadata,
} from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { type Component, createSignal, Show } from "solid-js";
import { PrMarks } from "@kolu/solid-dockrow";
import { prTooltip } from "@kolu/solid-dockrow/rowValues";
import { WorktreeIcon } from "./ui/Icons";
import ModalDialog from "./ui/ModalDialog";
import { surface } from "./ui/Surface";

/** Whether the close dialog may offer worktree removal, as the host answered
 *  (`useWorktreeOps`' `worktreeRemovalFor`). `root` is the worktree's top
 *  folder — the one the dialog names and the removal acts on. A removal is
 *  withheld while another terminal on the host stands anywhere inside the
 *  worktree, or when the host could not say (`words` is why). */
export type WorktreeRemovalEligibility =
  | { eligible: true; root: string }
  | { eligible: false; reason: "sharedWithOtherTerminals" }
  | { eligible: false; reason: "checkFailed"; words: string };

type WorktreeRemovalBlocker = Extract<
  WorktreeRemovalEligibility,
  { eligible: false }
>;

function blockerMessage(blocker: WorktreeRemovalBlocker): string {
  switch (blocker.reason) {
    case "sharedWithOtherTerminals":
      return "Another terminal is using this worktree — it will remain on disk.";
    case "checkFailed":
      return `kolu could not check whether another terminal is using this worktree (${blocker.words}) — it will remain on disk.`;
  }
}

export interface CloseConfirmTarget {
  id: TerminalId;
  meta: TerminalMetadata;
  splitCount: number;
  /** Eligibility for the "remove worktree" action. Only set when the
   *  terminal is on a worktree; `undefined` otherwise.
   *
   *  Snapshot at dialog-open time — intentionally not reactive. The dialog
   *  is an imperative confirmation; its title, body note, and buttons must
   *  not shift under the user's eyes while they decide. */
  worktreeRemoval?: WorktreeRemovalEligibility;
}

const CloseConfirm: Component<{
  target: CloseConfirmTarget | null;
  onCancel: () => void;
  onClose: () => void;
  /** Close, then remove the worktree at `worktreeRoot` — the folder the
   *  dialog showed. */
  onCloseAndRemove: (worktreeRoot: string) => void;
}> = (props) => {
  // Corvu reads `initialFocusEl` two animation frames after the open edge, so
  // the ref has to be a SIGNAL: a bare `let` is captured by value at the JSX
  // site and hands the trap `undefined`, which falls back to the first
  // focusable — the PR link, when the closing terminal has one.
  const [cancelRef, setCancelRef] = createSignal<HTMLButtonElement>();
  /** The target's repo, when git resolved to one — the dialog names no repo
   *  (and offers no worktree removal) for `none` or `unresolved`. */
  const repo = () => {
    const git = props.target?.meta.git;
    return git?.kind === "repo" ? git.info : undefined;
  };
  const isWorktree = () => repo()?.isWorktree ?? false;
  /** The folder a removal would take, when one is offered. */
  const removableRoot = (): string | undefined => {
    const e = props.target?.worktreeRemoval;
    return isWorktree() && e?.eligible ? e.root : undefined;
  };
  const canRemoveWorktree = () => removableRoot() !== undefined;
  const removalBlocker = (): WorktreeRemovalBlocker | undefined => {
    const e = props.target?.worktreeRemoval;
    return e && !e.eligible ? e : undefined;
  };
  const splitCount = () => props.target?.splitCount ?? 0;
  // A sleeping terminal has no live PTY — closing it DISCARDS the record and,
  // now that sleep freezes the whole family, its dormant splits with it (the
  // same dialog reworded, still driven off the persisted git/worktree info).
  const isDiscard = () =>
    props.target ? sleepingArm(props.target.meta) !== undefined : false;
  const closeLabel = () =>
    isDiscard()
      ? splitCount() > 0
        ? "Discard all"
        : "Discard"
      : splitCount() > 0
        ? "Close all"
        : "Close terminal";
  /** What the dialog leaves behind when this target closes: `discarded` for a
   *  dormant family (nothing is running), `closed` otherwise. */
  const verb = () => (isDiscard() ? "discarded" : "closed");
  const title = () => {
    if (canRemoveWorktree()) return "Remove worktree too?";
    if (isDiscard())
      return splitCount() === 1
        ? "Discard sleeping terminal and 1 split?"
        : splitCount() > 1
          ? `Discard sleeping terminal and ${splitCount()} splits?`
          : "Discard sleeping terminal?";
    if (splitCount() > 0) return "Close terminal and splits?";
    return "Close terminal?";
  };
  const chrome = surface({ portalled: true });

  return (
    <ModalDialog
      open={props.target !== null}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
      initialFocusEl={cancelRef()}
      size="sm"
    >
      <Dialog.Content
        class={`${chrome.class} p-5 text-sm space-y-4`}
        style={chrome.style}
        data-testid="close-confirm"
      >
        <Dialog.Label class="font-semibold text-fg">{title()}</Dialog.Label>

        <div class="space-y-2 text-fg-2">
          <Show when={isWorktree()}>
            <p>This terminal is in a git worktree.</p>
          </Show>

          <Show when={removalBlocker()}>
            {(blocker) => (
              <p
                data-testid="close-confirm-removal-blocker"
                data-blocker={blocker().reason}
              >
                {blockerMessage(blocker())}
              </p>
            )}
          </Show>

          <Show when={splitCount() > 0}>
            <p>
              {splitCount() === 1
                ? `1 split pane will also be ${verb()}.`
                : `${splitCount()} split panes will also be ${verb()}.`}
            </p>
          </Show>

          <Show when={repo()}>
            {(git) => (
              <div class="flex items-center gap-1.5 text-fg-3 text-xs bg-surface-2 rounded-lg px-2.5 py-2">
                <WorktreeIcon class="w-3.5 h-3.5 shrink-0" />
                <span class="font-medium text-fg-2 truncate">
                  {git().repoName}
                </span>
                <span class="text-fg-3">/</span>
                <span class="truncate">{git().branch}</span>
              </div>
            )}
          </Show>
          <Show when={repo()?.repoRoot}>
            {(path) => (
              <div
                class="text-xs text-fg-3 truncate"
                title={path()}
                data-testid="close-confirm-folder"
              >
                {path()}
              </div>
            )}
          </Show>

          <Show when={activePr(props.target?.meta)}>
            {(pr) => (
              <a
                href={pr().url}
                target="_blank"
                rel="noopener noreferrer"
                class="flex items-center gap-1.5 text-xs bg-surface-2 rounded-lg px-2.5 py-2 hover:bg-surface-3 transition-colors"
                data-testid="close-confirm-pr"
                title={prTooltip(pr())}
              >
                <PrMarks pr={pr()} iconClass="w-3.5 h-3.5 shrink-0" />
                <span class="text-fg-2 font-medium">#{pr().number}</span>
                <span class="text-fg-3 truncate">{pr().title}</span>
              </a>
            )}
          </Show>
        </div>

        <div class="flex flex-wrap justify-end gap-2 pt-1">
          <button
            type="button"
            ref={setCancelRef}
            class="px-3 py-1.5 text-xs rounded-lg text-fg-3 hover:text-fg-2 transition-colors cursor-pointer"
            data-testid="close-confirm-cancel"
            onClick={() => props.onCancel()}
          >
            Cancel
          </button>
          <Show
            when={removableRoot()}
            fallback={
              <button
                type="button"
                class="px-3 py-1.5 text-xs rounded-lg bg-danger text-white hover:brightness-110 transition-colors cursor-pointer"
                data-testid="close-confirm-close-all"
                onClick={() => props.onClose()}
              >
                {closeLabel()}
              </button>
            }
          >
            {(root) => (
              <>
                <button
                  type="button"
                  class="px-3 py-1.5 text-xs rounded-lg bg-surface-2 text-fg-2 hover:bg-surface-3 transition-colors cursor-pointer"
                  data-testid="close-confirm-close-only"
                  onClick={() => props.onClose()}
                >
                  {closeLabel()}
                </button>
                <button
                  type="button"
                  data-testid="close-confirm-remove"
                  class="px-3 py-1.5 text-xs rounded-lg bg-danger text-white hover:brightness-110 transition-colors cursor-pointer"
                  onClick={() => props.onCloseAndRemove(root())}
                >
                  {closeLabel()} and remove worktree
                </button>
              </>
            )}
          </Show>
        </div>
      </Dialog.Content>
    </ModalDialog>
  );
};

export default CloseConfirm;

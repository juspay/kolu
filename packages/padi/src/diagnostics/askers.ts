/**
 * WHO ASKED for a file watch — the labels padi hands kolu-git and kolu-io,
 * which know nothing about terminals or streams. The one place their format is
 * spelled, so the diagnostics answer names every asker the same way.
 *
 * A Conductor work is named by its BRANCH, or by the NUMBER of the pull
 * request it holds: padi cannot see a work id (it stops at kolu-server), and a
 * work is keyed `(host, repo, branch)`, so its branch — and the number it asks
 * when it holds one — identifies it without widening the wire.
 */

import type { PullRequestAsk } from "@kolu/padi-client/surface";

export const askerLabel = {
  /** A terminal's git sensor (HEAD, config, or `.git` appearing in its cwd). */
  terminal: (id: string): string => `terminal ${id}`,
  /** A client's Code-tab repo pulse. */
  repoChangeStream: "stream subscribeRepoChange",
  /** A client's open-file pulse. */
  fileChangeStream: (filePath: string): string =>
    `stream subscribeFileChange (${filePath})`,
  /** A work's pull-request watch — the branch it asks about, or the number of
   *  the pull request it holds. */
  pullRequestStream: (ask: PullRequestAsk): string =>
    ask.kind === "of-branch"
      ? `stream pullRequest (branch ${ask.branch})`
      : `stream pullRequest (#${ask.number})`,
  /** A branch's checkout watch — how a Conductor work follows its folder. */
  branchCheckoutStream: (branch: string): string =>
    `stream branchCheckout (branch ${branch})`,
} as const;

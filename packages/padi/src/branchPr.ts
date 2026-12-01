/**
 * `@kolu/padi/branchPr` — the backing for `padiSurface`'s `pullRequest` stream:
 * THE PULL REQUEST OF A BRANCH, watched for as long as somebody is subscribed.
 *
 * ## One implementation, two callers
 *
 * The per-terminal PR sensor (`terminalWorkspace/sensors.ts`'s `startPrSensor`)
 * already resolves a pull request from A DIRECTORY AND A BRANCH: anyforge's
 * `subscribePr` over the host's forge dispatch (`dispatchingForgeAdapter`), on
 * its 30 s poll. This module is the SECOND CALLER of that same watcher, not a
 * second watcher: it feeds it a git context built from the subscription's
 * `{repoPath, ask}` instead of from a terminal's live `GitInfo`, and hands
 * every `PrResult` it emits straight out as a frame.
 *
 * ## Two questions
 *
 * A subscription asks one of two things. The pull request OF A BRANCH, found
 * from the folder that branch is checked out in, so the forge's own tool maps
 * the local branch to its remote counterpart (tracking, a push remote, a
 * fork). Or ONE pull request BY NUMBER, from the repository, for a subscriber
 * that already holds one. A branch checked out nowhere is not asked about at
 * all — there is no folder to ask from, so the reading is "not known".
 *
 * ## Why a branch needs its own door
 *
 * A pull request belongs to a branch, not to whoever is sitting in it. kolu's
 * Conductor watches a piece of work keyed `(host, repo, branch)`, and reading
 * the PR off a member terminal's record meant the one fact that ENDS a work —
 * the merge — lost its only observer the moment the terminals were closed,
 * which is the ordinary ending of a Conductor-run waterfall (#2376). Here no
 * terminal has to exist.
 *
 * ## What a frame is
 *
 * Snapshot-then-changes: `subscribePr` emits a resolved reading and then only
 * READINGS THAT CHANGED (it dedups with `prResultEqual`), so a subscriber's
 * first frame is the pull request as it stands and each later one is news.
 * Every arm of `PrResult` is honest about what the host knows — `unsupported`
 * for a remote no adapter serves, `unavailable` with the forge's own reason —
 * and none of them means "there is no pull request" except `absent`.
 */

import { subscribePr } from "anyforge";
import {
  resolveGitInfo,
  subscribeBranchCheckout,
  subscribeRepoChange,
} from "kolu-git";
import {
  inMemoryChannel,
  streamFromAbortableSource,
} from "@kolu/surface/server";
import type { Stream } from "effect";
import type { PullRequestAsk } from "@kolu/padi-client/surface";
import type { Logger } from "pino";
import type {
  PrResult,
  PrUnavailableSource,
} from "@kolu/terminal-vocab/schema";
import { askerLabel } from "./diagnostics/askers.ts";
import { dispatchingForgeAdapter } from "./terminalWorkspace/sensors.ts";

/** A pull request in one repository, as a stream of readings: the one of a
 *  branch, or one by number.
 *
 *  The REMOTE is resolved once per subscription, from the repository itself
 *  (`resolveGitInfo`) — it is what the forge dispatch routes on, and it is a
 *  fact about the checkout rather than about this call. A directory that is no
 *  repository (or a git that would not answer) resolves to NO remote, which is
 *  exactly the `unsupported` arm the dispatcher already answers for a remote it
 *  cannot serve: nothing is invented, and the reading says kolu does not know
 *  rather than that there is no pull request.
 *
 *  WHERE THE BRANCH IS CHECKED OUT is followed for a branch question
 *  (`subscribeBranchCheckout`): the folder is what the forge is asked from, and
 *  a branch that moves between worktrees must carry its question with it. A
 *  branch checked out nowhere waits — nothing is asked, and the reading says
 *  "not known" once rather than reporting a pull request it could not check. */
export function branchPrStream(
  at: { readonly repoPath: string; readonly ask: PullRequestAsk },
  log: Logger,
): Stream.Stream<PrResult> {
  return streamFromAbortableSource<PrResult>((signal) => {
    const named =
      at.ask.kind === "of-branch" ? at.ask.branch : `#${at.ask.number}`;
    const plog = log.child({ provider: "pr", repo: at.repoPath, ask: named });
    // The channel is SUBSCRIBED before the watcher is started, so a reading
    // that resolves before the consumer's first pull is queued rather than
    // dropped — the first frame is the snapshot by construction.
    const channel = inMemoryChannel<PrResult>();
    const frames = channel.subscribe(signal);
    /** What this stream last said, so "not asked" is said once. */
    let said: PrResult | null = null;
    const say = (pr: PrResult): void => {
      said = pr;
      channel.publish(pr);
    };
    const watcher = subscribePr<PrUnavailableSource>(
      dispatchingForgeAdapter,
      say,
      plog,
    );
    // THE REPOSITORY CHANGED, so ASK AGAIN — the same watcher kolu-git's own
    // pulse streams ride (refcounted, @parcel/watcher-backed). A branch's
    // pull request moves when somebody pushes, opens or merges, and every one
    // of those touches the repository; waiting out the thirty-second poll for
    // news that is already on disk is half a minute of a card saying the old
    // thing. A re-resolve that finds the same answer emits nothing.
    const asker = askerLabel.pullRequestStream(at.ask);
    const unwatch = subscribeRepoChange(
      at.repoPath,
      asker,
      () => {
        watcher.refresh();
      },
      plog,
    );
    /** The `origin` remote, read once. */
    let remote:
      | { readonly kind: "unread" }
      | { readonly kind: "read"; readonly url: string | null } = {
      kind: "unread",
    };
    /** Where the branch is checked out, as git last answered. */
    let folder:
      | { readonly kind: "unread" }
      | { readonly kind: "nowhere" }
      | { readonly kind: "at"; readonly path: string } = { kind: "unread" };

    const feed = (): void => {
      if (signal.aborted || remote.kind === "unread") return;
      if (at.ask.kind === "number") {
        watcher.setGit({
          repoRoot: at.repoPath,
          ask: at.ask,
          remoteUrl: remote.url,
        });
        return;
      }
      switch (folder.kind) {
        case "unread":
          return;
        case "nowhere":
          // CHECKED OUT NOWHERE: there is no folder to ask the forge from,
          // so nothing is asked and the reading is "not known".
          watcher.setGit(null);
          if (said?.kind !== "pending") say({ kind: "pending" });
          return;
        case "at":
          watcher.setGit({
            repoRoot: folder.path,
            ask: { kind: "checked-out", branch: at.ask.branch },
            remoteUrl: remote.url,
          });
          return;
        default:
          folder satisfies never;
      }
    };

    const uncheckout =
      at.ask.kind === "of-branch"
        ? subscribeBranchCheckout(
            at.repoPath,
            at.ask.branch,
            asker,
            (answer) => {
              // git not answering concludes nothing: the last answer stands.
              if (answer.kind === "unavailable") return;
              folder =
                answer.kind === "repository" && answer.checkout.kind === "at"
                  ? { kind: "at", path: answer.checkout.path }
                  : { kind: "nowhere" };
              feed();
            },
            plog,
          )
        : () => {};

    signal.addEventListener(
      "abort",
      () => {
        uncheckout();
        unwatch();
        watcher.stop();
      },
      { once: true },
    );
    const read = (url: string | null): void => {
      remote = { kind: "read", url };
      feed();
    };
    void resolveGitInfo(at.repoPath, plog)
      .then((git) => read(git.ok ? git.value.remoteUrl : null))
      .catch((err: unknown) => {
        plog.warn({ err }, "padi: could not read a branch's remote");
        read(null);
      });
    return frames;
  });
}

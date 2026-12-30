/** The forge-adapter contract — a pure resolver.
 *
 *  Deliberately *not* subscribe-shaped: an adapter is a stateless
 *  `resolve(git)`, and the shared lookups (`createPrLookups`) call it once
 *  per lookup on a line, whoever is listening. One watcher lives for a
 *  terminal's whole life — no teardown/rebuild machinery, no `lastKey`, and
 *  the git channel's synchronous `onEvent` contract is never crossed by an
 *  awaited detection (see the anyforge Atlas note, decision D3). */

import type { Logger } from "@kolu/log";
import type { PrResult, PrUnavailableSourceBase } from "./schemas.ts";

/** WHICH PULL REQUEST a resolve asks about.
 *
 *  - `checked-out`: the pull request of the branch checked out in
 *    `repoRoot`. The adapter asks the forge from that folder, so the forge's
 *    own tool maps the local branch to its remote counterpart (tracking, a
 *    push remote, a fork). `branch` is what the caller saw checked out; an
 *    answer is kept only while the folder is still on it.
 *  - `number`: that pull request and nothing else — for a caller that
 *    already holds one. */
export type PrAsk =
  | { readonly kind: "checked-out"; readonly branch: string }
  | { readonly kind: "number"; readonly number: number };

/** The git state a resolve needs — handed through `PrWatcher.setGit` and
 *  passed verbatim to the adapter. */
export type PrGitContext = {
  /** The folder as git names it. Two askers share a lookup line only when
   *  folder, remote and ask are the same text — so hand git's own spelling
   *  through, not a path rewritten on the way. */
  repoRoot: string;
  ask: PrAsk;
  /** The repo's `origin` remote URL (credentials stripped), or null when the
   *  repo has no remote. Carried so an upstream dispatcher can pick the forge
   *  adapter from the host; the gh adapter ignores it (gh derives the remote
   *  from the repo itself). */
  remoteUrl: string | null;
};

/** WHY a resolve ran, as the line that ran it knows:
 *  - `context` — a line was opened (the first asker of a new repo, branch,
 *    remote or pull request);
 *  - `poll` — the 30 s re-check of a line already open;
 *  - `refresh` — a caller learned the repository changed and asked again
 *    (`PrWatcher.refresh`).
 *  An adapter may ignore it; a caller that meters its children reports it. */
export type PrResolveCause = "context" | "poll" | "refresh";

export interface ForgeAdapter<
  S extends PrUnavailableSourceBase = PrUnavailableSourceBase,
> {
  /** Discriminator for this adapter, e.g. "github" — mirrors anyagent's
   *  AgentAdapter.kind: string. The leaf enumerates no forge. */
  readonly kind: string;
  /** Resolve the PR for the given git context. Must not throw — failures
   *  are classified into the `PrResult` variants (`absent` for "no PR can
   *  exist here", `unavailable` with this adapter's typed source `S` for
   *  everything actionable). A concrete forge resolver's outcomes are thus
   *  `ok` / `absent` / `pending` / `unavailable` — a checked-out ask answers
   *  `pending` when the folder left the branch while it was asked; the
   *  `unsupported` member is reserved
   *  for the dispatch layer ("no adapter for this remote") and must never be
   *  returned by a real adapter's `resolve`. Must SETTLE: a line runs one
   *  lookup at a time, so a lookup that never ends stops its line. */
  resolve(
    git: PrGitContext,
    cause: PrResolveCause,
    log?: Logger,
  ): Promise<PrResult<S>>;
}

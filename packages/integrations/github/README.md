# kolu-github

The gh adapter for [`anyforge`](../anyforge/README.md)'s `ForgeAdapter` contract — `gh pr view` spawn, stderr classification, CI-rollup derivation. Exports `githubForgeAdapter: ForgeAdapter<GhUnavailableSource>`, the adapter padi's forge dispatch routes `github.com` remotes to, under anyforge's `createPrLookups`.

## Modules

| Module       | Exports                                                              | Purpose                                                          |
| ------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `schemas.ts` | `GhUnavailableCodeSchema`, `GhUnavailableSchema`, `reasonForGhCode`  | The **gh-specific** failure vocabulary (browser-safe: Effect Schema only) |
| `github.ts`  | `deriveCheckStatus`, `extractChecks`, `classifyGhError`             | Pure helpers — no I/O                                            |
| `resolve.ts` | `resolveGitHubPr`, `githubForgeAdapter`                             | `gh pr view` spawn (Node), failure classification + logging. A checked-out ask runs in the branch's own folder with NO branch named, so git's push configuration maps it to the remote counterpart, and it is checked against that folder's HEAD before and after; a number selector asks about that pull request alone. The adapter accepts anyforge's resolve `cause` and ignores it: why the lookup ran changes nothing about how `gh` is asked |

The **neutral** wire shapes (`PrInfoSchema`, the generic `PrResult<S>`) and the shared lookups (`createPrLookups`) live in `anyforge`; the **closed** `PrUnavailableSource` union and the wire `PrResultSchema` compose in `kolu-common` (alongside `AgentInfoSchema`). This package owns only the gh arm — its codes and reason text — mirroring how `kolu-claude-code` owns `ClaudeCodeInfoSchema`. Browser code that needs the gh codes imports `kolu-github/schemas` (Effect Schema only, no `node:` / `KOLU_GH_BIN`); nothing browser-bound should import the package root.

## Server integration

padi creates anyforge's shared lookups once (`packages/padi/src/prLookups.ts`) over a dispatching `ForgeAdapter` (`packages/padi/src/terminalWorkspace/sensors.ts`), and every terminal's `startPrSensor` and every `pullRequest` stream subscribes through them. The dispatcher routes each resolve through the `FORGE_ADAPTERS` registry keyed by `detectForge(remoteUrl)`. **Only `github.com` resolves here** — every other remote (Codeberg, a self-hosted forge, an unknown host, or none) maps to the `unsupported` arm instead, so it never reaches `gh` (a non-GitHub remote can't have a GitHub PR; asking `gh` only produces log noise, kolu#1627). `detectForge` deliberately doesn't guess that an arbitrary host is GitHub, so a **GitHub Enterprise** remote is out of scope (no PR pill) until per-host config lands. `KOLU_GH_BIN` is pinned by Nix in `nix/env.nix` and read lazily by `resolve.ts` (first call, not module load). A second forge (kolu#1240 phase 1) adds a `FORGE_ADAPTERS` entry and a `detectForge` arm; this adapter is unchanged.

## Stderr fragility

`classifyGhError` pattern-matches gh CLI stderr strings (`"not logged in"`, `"authentication"`, `"no pull requests found"`, `"point to a known github host"`). gh's error messages are not versioned — a wording change across major versions silently falls through to `"unknown"`. The parametrized table tests in `github.test.ts` pin the current strings and are the regression tripwire.

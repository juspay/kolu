# anyforge

The forge-neutral PR kernel — what stays stable while forges vary, and **nothing forge-specific**. Leaf package (deps: `kolu-shared` types + effect + ts-pattern), browser-safe via the `anyforge/schemas` subpath. It is to forges what `anyagent` is to agents: the leaf names no concrete forge (`ForgeAdapter.kind` is a bare `string`, exactly like `AgentAdapter.kind`). Plan of record: `docs/atlas/src/content/atlas/anyforge.mdx` (kolu#1240).

## Modules

| Module         | Exports                                                                          | Purpose                                                                       |
| -------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `schemas.ts`   | `PrInfoSchema`, `CheckRunSchema`, `PrStateSchema`, `ReviewDecisionSchema`, `MergeStateStatusSchema`, the generic `PrResult<S>` + `PrUnavailableSourceBase`, `prResultEqual`, `prValue`, `prLabel` | Neutral wire shapes + generic result type + display/equality helpers (browser-safe) |
| `adapter.ts`  | `ForgeAdapter<S>`, `PrGitContext`, `PrAsk`, `PrResolveCause`                                  | The adapter contract — `kind: string` + a pure `resolve(git, cause, log?)`. `PrGitContext.ask` is WHICH pull request: the branch checked out in `repoRoot` (asked there, so the forge maps it to its remote counterpart and an answer is kept only while the folder is still on it), or one pull request by number. `cause` says why the lookup ran: `context` (a line was opened), `poll` (the 30 s recheck) or `refresh` (a caller's `refresh()`, the repo changed). An adapter may ignore it; padi meters the `gh` it starts under that cause |
| `subscribe.ts` | `createPrLookups`, `PrLookups`, `PrWatcher`                                        | The shared lookups over one injected `ForgeAdapter`: one line per question (folder, remote, ask) with one lookup at a time, a 5 s floor between lookups and a 30 s recheck spread across lines; each watcher dedups, says `pending` and guards its own `onChange` |

## Design

- **The leaf enumerates no forge.** `ForgeAdapter.kind` is `string`; the failure source is the open `PrUnavailableSourceBase = { provider: string; code: string }`, and `PrResult<S>` is generic over it. The **closed** `PrUnavailableSource` union and the wire `PrResultSchema` — the part that must be exhaustively `match`-ed at every client render site — are composed in the app (`kolu-common`), exactly where `AgentInfoSchema` composes the per-agent schemas. A concrete adapter's failure codes live **in that adapter** (`GhUnavailableCodeSchema` is in `kolu-github`), not here.
- **One shared set of lines per adapter, created by the host.** `createPrLookups(adapter, log)` is called once by the host (padi's `prLookups.ts`); every watcher it hands out with `subscribe(onChange)` that asks the same question joins the same line, so ten terminals on one branch cost one lookup. No module-level state: two `createPrLookups` objects never share.
- **Adapter = pure `resolve(git)`, injected.** `createPrLookups` takes one `ForgeAdapter`, mirroring how `startAgentSensor` takes one `AgentAdapter`. No registry, no per-resolve dispatch, no detection in the kernel — with a single forge there is nothing to dispatch *to*. (Forge detection — which adapter resolves a given remote — is a host-side concern: the sensor layer already owns it via `FORGE_ADAPTERS`/`detectForge` in `@kolu/padi` (`terminalWorkspace/sensors.ts`), built on the leaf's neutral `parseRemoteHost` grammar; see the plan note, decision D2.)
- **Generic, so it stays type-safe without naming a forge.** An adapter produces `PrResult<ItsOwnSource>` (`githubForgeAdapter: ForgeAdapter<GhUnavailableSource>`); that's a member of the app's closed union, so it's assignable to the wire `PrResult` covariantly — no cast.

## Adapters

Forge adapters implement `ForgeAdapter` against these shapes and never import each other:

- `kolu-github` — `gh pr view` spawn, stderr classification, check-rollup derivation; owns `GhUnavailableCodeSchema` (`kolu-github/schemas`).
- `kolu-forgejo` — Forgejo/Codeberg REST (kolu#1240 phase 1, not yet landed).

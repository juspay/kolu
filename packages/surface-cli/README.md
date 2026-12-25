# @kolu/surface-cli

**Any `@kolu/surface`, projected as command-line verbs.**

Project any [`@kolu/surface`](../surface) as command-line verbs, so a person, a
script, or a cron job drives your surface from a shell. The argv sibling of
[`@kolu/surface-mcp`](../surface-mcp): the same surface, the same default-deny
allowlist, the same hand-authored verb table, and the same flat names — so a
verb cannot mean one thing to an agent and another to a terminal. Procedures
become **verbs**; cells, collections, streams and events become **readable
members** (`get`, `keys`, `watch`).

```ts
import { surfaceCommands } from "@kolu/surface-cli";
import { Command } from "effect/cli";

const verbs = surfaceCommands({
  // The unprefixed core — its verbs and readers sit at the top.
  core: { surface, expose: { load: "resource", "proc.kill": "tool" } },
  // A sibling's whole projection is mounted behind its key as the first argv
  // word: `example outlines ops_run`, `example outlines get entries`.
  surfaces: { outlines: { surface: outlines, expose: { entries: "resource" } } },
  endpoint: { flags, resolve },
  info: { name: "example" },
});

export const cli = Command.make("example").pipe(Command.withSubcommands(verbs));
```

## A rooted bundle, spelled in argv

This face takes the same **rooted bundle** the MCP face does — a bare core beside
a keyed set of siblings — and composes it the way argv already composes: the
sibling key is the first word. That is the MCP face's `outlines_ops_run` in
argv's own separator, exactly as `<ns>.<verb>` is already `<ns>_<verb>` on both.
`list` stays at the top and describes the whole bundle, each row tagged with the
surface it belongs to.

## What it knows nothing about

Only the generic part is this package's: the argv grammar, the output and exit
discipline, and the projection itself. **The domain stays behind the surface, the
transport stays with the app, and the run edge stays with the binary.** It knows
no domain type, no socket, no HTTP, no Node runtime and no `process.exit` — the
endpoint is a seam you fill (`{ flags?, resolve }`), so nothing here can guess or
hard-code where your surface is served, and nothing here decides which faces your
binary offers.

`surfaceCommands` is a pure function to **values** — your binary mounts them and
keeps the run edge. It claims four subcommand names beside your own (`get`,
`keys`, `watch`, `list` — exported as `READER_NAMES`), so mount it under a
parent of its own (`app surface …`) or check your names against them. stdout is data (JSON, ndjson when streamed), stderr is prose,
and the exit code says which happened: `0` done · `1` the verb's declared
refusal · `2` a usage error that never left the process · `3` nothing serving ·
`130` interrupted.

`resolve(values, request)` is told what is about to run before anything is
dialled: `request.mutates` is false for a reader and the verb's own `mutates`
otherwise. Fail with `EndpointUsage` and the resolution refuses the COMMAND — a
write that named no server — as a usage error, exit `2`. Any other failure is
exit `3`, "no endpoint to dial".

Two flags: `--input '{…}'` (or `--input -`) carries a verb's whole input where
the field flags would, and `--json` asks for the answer as JSON. Every command
takes `--json` — a verb, `list`, and the readers — so a script can pass it to
whatever it drives, and each command's own `--help` says what it replaces.
**The flag is the only thing that decides the answer's shape** — what stdout
happens to be attached to decides nothing.

## The help page

Pass `help` — a purpose line, the verbs grouped by what they do, an example each
— and `surfaceHelp(opts)` builds the page for `Command.withDescription`, while
`surfaceCommands` unlists the verbs so the page is the listing rather than one of
two. The layout is this package's; the wording is yours. A group naming a command
this surface has none of is refused when the tree is built.

## A transport that cannot push

`endpoint.streaming: false` says the far side answers questions and pushes
nothing — a request/response door. `watch` is then not mounted and `--follow` is
not declared, rather than parsing and always failing. Every other reader still
works: each takes the opening snapshot frame and interrupts the rest.

Part of the kolu monorepo — `"@kolu/surface-cli": "workspace:*"`.

## Docs

- How-to — [Expose a surface to a terminal](https://kolu.dev/surface/expose-to-cli)
- Reference — [@kolu/surface-cli](https://kolu.dev/surface/ref-surface-cli)

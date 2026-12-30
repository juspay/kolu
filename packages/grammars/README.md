# @kolu/grammars

The one list of languages kolu highlights that Shiki does not bundle. Each
grammar is a TextMate grammar file fetched by Nix from its upstream repository
at an npins pin, loaded lazily by whichever highlighter needs it.

The entries:

- `.` exports `GRAMMARS`, `Grammar` and `GrammarId`.
- `./samples` exports `SAMPLES`, one short snippet per language for tests.
- `./vite` exports `grammarsAlias()`, which every Vite and Vitest config whose
  module graph reaches this package puts in `resolve.alias`, and `grammarsDir()`,
  the Nix-built directory it reads.

Depended on by `@kolu/solid-pierre` (the Code tab and diffs),
`@kolu/solid-markdown` (fenced code in a Markdown preview) and `kolu-client`
(its Vite and Vitest configs take the alias).

## Add a language

1. `npins add` the upstream repository.
2. Add one `cp` line to the `grammars` directory in `nix/env.nix`, named
   `<id>.tmLanguage.json`.
3. Add one `grammar(...)` line in `src/index.ts` and one sample in
   `src/samples.ts`.
4. Add its licence to `THIRD_PARTY_NOTICES.md`.
5. Re-enter the dev shell.
6. Name the language on the Code tab docs page
   (`website/src/content/docs/code-tab.mdx`) and in the changelog.

The tests of both consumers pick it up alone.

## What not to break

- Every `import()` stays a literal string, so Vite keeps each grammar a lazy
  chunk.
- `id` is lowercase and equals the grammar's `name` after loading.
- A host that bundles this package must take `grammarsAlias()` in its Vite
  config.
- No grammar file is ever copied into this tree.
- kolu.dev's own build does not read this list, so a docs page cannot show a
  fenced block in one of these languages (the site build fails on it).

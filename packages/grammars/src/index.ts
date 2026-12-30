/// <reference path="./grammarFiles.d.ts" />

import type { LanguageRegistration } from "shiki";

/** A language kolu highlights that Shiki does not bundle. */
export type Grammar<Id extends string = string> = {
  /** The Shiki language name, and the word after the backticks of a fence. */
  readonly id: Id;
  readonly displayName: string;
  /** File-name endings that select it, without the dot. */
  readonly extensions: readonly string[];
  /** Lazy loader, in the one shape both Shiki's `langs` option and Pierre's
   *  `registerCustomLanguage` take. */
  readonly load: () => Promise<{ default: LanguageRegistration[] }>;
};

const grammar = <const Id extends string>(
  id: Id,
  displayName: string,
  extensions: readonly string[],
  source: () => Promise<{ default: unknown }>,
): Grammar<Id> => ({
  id,
  displayName,
  extensions,
  load: async () => {
    const { default: data } = await source();
    // The untyped boundary: a JSON file Nix fetched from the language's own
    // repository. Every entry is loaded through Shiki by the tests of both
    // consumers, on the engine each one uses.
    return {
      default: [{ ...(data as LanguageRegistration), name: id, displayName }],
    };
  },
});

export const GRAMMARS = [
  grammar(
    "blood",
    "Blood",
    ["blood"],
    // biome-ignore lint/correctness/noUndeclaredDependencies: Vite resolves this Nix-backed alias.
    () => import("kolu-grammars/blood.tmLanguage.json"),
  ),
  grammar(
    "rhai",
    "Rhai",
    ["rhai"],
    // biome-ignore lint/correctness/noUndeclaredDependencies: Vite resolves this Nix-backed alias.
    () => import("kolu-grammars/rhai.tmLanguage.json"),
  ),
] as const;

export type GrammarId = (typeof GRAMMARS)[number]["id"];

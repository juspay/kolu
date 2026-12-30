/** The `resolve.alias` entry for every Vite or Vitest config whose module
 *  graph reaches `@kolu/grammars`. Throws when the Nix-built grammar directory
 *  is absent: there is no fallback. */
export const grammarsAlias = (): Record<string, string> => {
  const dir = process.env.KOLU_GRAMMARS_DIR;
  if (!dir) {
    throw new Error(
      "KOLU_GRAMMARS_DIR is not set. Run inside the Nix dev shell.",
    );
  }
  return { "kolu-grammars": dir };
};

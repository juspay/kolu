/** The Nix-built directory of `<id>.tmLanguage.json` files. Throws when the
 *  env var holding it is absent: there is no fallback. */
export const grammarsDir = (): string => {
  const dir = process.env.KOLU_GRAMMARS_DIR;
  if (!dir) {
    throw new Error(
      "KOLU_GRAMMARS_DIR is not set. Run inside the Nix dev shell.",
    );
  }
  return dir;
};

/** The `resolve.alias` entry for every Vite or Vitest config whose module
 *  graph reaches `@kolu/grammars`. */
export const grammarsAlias = (): Record<string, string> => ({
  "kolu-grammars": grammarsDir(),
});

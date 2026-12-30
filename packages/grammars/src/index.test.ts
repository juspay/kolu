import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundledLanguages } from "shiki";
import { describe, expect, it } from "vitest";
import { GRAMMARS } from "./index";
import { grammarsDir } from "./vite";

describe("@kolu/grammars", () => {
  it("holds only languages Shiki does not bundle", () => {
    for (const { id } of GRAMMARS) {
      expect(
        Object.hasOwn(bundledLanguages, id),
        `Shiki bundles "${id}" now: load it from Shiki and drop kolu's pinned copy`,
      ).toBe(false);
    }
  });

  it("agrees with the Nix-built grammar directory both ways", () => {
    expect(readdirSync(grammarsDir()).sort()).toEqual(
      GRAMMARS.map((g) => `${g.id}.tmLanguage.json`).sort(),
    );
  });

  it.each(
    GRAMMARS,
  )("loads the file named after its id ($id)", async (grammar) => {
    const file: Record<string, unknown> = JSON.parse(
      readFileSync(`${grammarsDir()}/${grammar.id}.tmLanguage.json`, "utf8"),
    );
    expect((await grammar.load()).default).toEqual([
      { ...file, name: grammar.id, displayName: grammar.displayName },
    ]);
  });

  it("has a licence notice for every language", () => {
    const notices = readFileSync(
      fileURLToPath(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url)),
      "utf8",
    );
    for (const { displayName } of GRAMMARS) {
      expect(notices).toContain(`## ${displayName} TextMate grammar`);
    }
  });
});

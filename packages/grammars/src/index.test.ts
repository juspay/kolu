import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundledLanguages } from "shiki";
import { describe, expect, it } from "vitest";
import { GRAMMARS } from "./index";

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
    const dir = process.env.KOLU_GRAMMARS_DIR;
    if (!dir) {
      throw new Error(
        "KOLU_GRAMMARS_DIR is not set. Run inside the Nix dev shell.",
      );
    }
    expect(readdirSync(dir).sort()).toEqual(
      GRAMMARS.map((g) => `${g.id}.tmLanguage.json`).sort(),
    );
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

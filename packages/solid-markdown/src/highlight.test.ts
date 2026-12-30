import { GRAMMARS } from "@kolu/grammars";
import { SAMPLES } from "@kolu/grammars/samples";
import { describe, expect, it } from "vitest";
import { ALIAS, LANGS, highlightCode, loadHighlighter } from "./highlight";

describe("highlight — alias/grammar consistency", () => {
  // Every alias must point at a grammar we actually load. A drift (an alias
  // target missing from LANGS) would otherwise fail silently at runtime —
  // codeToHtml throws, gets caught, and the block downgrades to plain — so we
  // assert it loudly here instead.
  it("maps every alias to a language in LANGS", () => {
    const langs = new Set<string>(LANGS);
    for (const [alias, target] of Object.entries(ALIAS)) {
      expect(langs.has(target), `alias "${alias}" → "${target}"`).toBe(true);
    }
  });
});

describe("highlight — the languages kolu adds itself (@kolu/grammars)", () => {
  it.each(GRAMMARS.map((g) => g.id))("colours a %s fence", async (id) => {
    await loadHighlighter();
    const html = highlightCode(SAMPLES[id], id) ?? "";
    const dark = new Set(html.match(/--shiki-dark:#[0-9a-fA-F]+/g) ?? []);
    const light = new Set(html.match(/--shiki-light:#[0-9a-fA-F]+/g) ?? []);
    expect(dark.size).toBeGreaterThan(1);
    expect(light.size).toBeGreaterThan(1);
  }, 30_000);
});

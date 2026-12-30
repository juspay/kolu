import { GRAMMARS } from "@kolu/grammars";
import { SAMPLES } from "@kolu/grammars/samples";
import {
  DEFAULT_THEMES,
  disposeHighlighter,
  getFiletypeFromFileName,
  getSharedHighlighter,
} from "@pierre/diffs";
import { afterAll, describe, expect, it } from "vitest";
import { registerGrammars } from "./grammars";

describe("custom syntax highlighting", () => {
  afterAll(async () => {
    await disposeHighlighter();
  });

  it.each(
    GRAMMARS,
  )("takes no file ending Pierre already knows ($id)", (grammar) => {
    for (const ext of grammar.extensions) {
      expect(getFiletypeFromFileName(`src/example.${ext}`)).toBe("text");
    }
  });

  it.each(GRAMMARS)("recognises and colours $id files", async (grammar) => {
    registerGrammars();

    for (const ext of grammar.extensions) {
      expect(getFiletypeFromFileName(`src/example.${ext}`)).toBe(grammar.id);
    }

    for (const theme of [DEFAULT_THEMES.dark, DEFAULT_THEMES.light]) {
      const highlighter = await getSharedHighlighter({
        themes: Object.values(DEFAULT_THEMES),
        langs: [grammar.id],
        preferredHighlighter: "shiki-js",
      });
      const { tokens } = highlighter.codeToTokens(SAMPLES[grammar.id], {
        lang: grammar.id,
        theme,
      });
      expect(new Set(tokens.flat().map((t) => t.color)).size).toBeGreaterThan(
        1,
      );
    }
  });
});

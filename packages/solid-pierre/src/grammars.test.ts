import { GRAMMARS } from "@kolu/grammars";
import { SAMPLES } from "@kolu/grammars/samples";
import {
  EXTENSION_TO_FILE_FORMAT,
  disposeHighlighter,
  getFiletypeFromFileName,
  getSharedHighlighter,
} from "@pierre/diffs";
import { afterAll, describe, expect, it } from "vitest";
import { registerGrammars } from "./grammars";
import { HIGHLIGHTER_CONTRACT } from "./workerPool";

describe("custom syntax highlighting", () => {
  afterAll(async () => {
    await disposeHighlighter();
  });

  it.each(
    GRAMMARS,
  )("takes no file ending Pierre already knows ($id)", (grammar) => {
    for (const ext of grammar.extensions) {
      expect(
        Object.hasOwn(EXTENSION_TO_FILE_FORMAT, ext),
        `Pierre already maps .${ext}`,
      ).toBe(false);
    }
  });

  it.each(GRAMMARS)("recognises and colours $id files", async (grammar) => {
    registerGrammars();

    for (const ext of grammar.extensions) {
      expect(getFiletypeFromFileName(`src/example.${ext}`)).toBe(grammar.id);
    }

    const themes = Object.values(HIGHLIGHTER_CONTRACT.theme);
    const highlighter = await getSharedHighlighter({
      themes,
      langs: [grammar.id],
      preferredHighlighter: HIGHLIGHTER_CONTRACT.preferredHighlighter,
    });
    for (const theme of themes) {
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

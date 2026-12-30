import type { GrammarId } from "./index";

/** One short snippet per language, for the tests that prove each consumer
 *  colours it. Typed by `GrammarId`, so a language without a sample does not
 *  compile. */
export const SAMPLES: Record<GrammarId, string> = {
  blood: "fn plain(x: i32) -> i32 { x } // identity",
  rhai: 'let message = "hello";',
};

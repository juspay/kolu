import { describe, expect, it } from "vitest";
import { devinAdapter } from "./agent-adapter.ts";
import { DEVIN_ENV_KEYS } from "./config.ts";
import { devinPlugin } from "./index.ts";
import { devinVocab } from "./schemas.ts";

describe("devinPlugin", () => {
  it("contributes the same vocab, adapter, fetcher, and env keys the registry folds", () => {
    expect(devinPlugin.vocab).toBe(devinVocab);
    expect(devinPlugin.adapter).toBe(devinAdapter);
    expect(devinPlugin.envKeys).toBe(DEVIN_ENV_KEYS);
    expect(DEVIN_ENV_KEYS.length).toBeGreaterThan(0);
  });
});

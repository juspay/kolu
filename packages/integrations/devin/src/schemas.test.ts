import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { type DevinInfo, DevinInfoSchema } from "./schemas.ts";

const encode = Schema.encodeSync(DevinInfoSchema);
const decode = Schema.decodeUnknownSync(DevinInfoSchema);

describe("DevinInfoSchema", () => {
  it("encodes the exact wire JSON", () => {
    const info: DevinInfo = {
      kind: "devin",
      state: "tool_use",
      sessionId: "sudden-walnut",
      model: "swe-2-1-low",
      summary: "Run a delay command",
      taskProgress: null,
      contextTokens: 13_000,
      startedAt: 1_796_677_534_000,
    };
    expect(JSON.stringify(encode(info))).toBe(
      '{"kind":"devin","state":"tool_use","sessionId":"sudden-walnut","model":"swe-2-1-low","summary":"Run a delay command","taskProgress":null,"contextTokens":13000,"startedAt":1796677534000}',
    );
  });

  it("round-trips every state and rejects presence states", () => {
    for (const state of [
      "thinking",
      "tool_use",
      "waiting",
      "awaiting_user",
    ] as const) {
      const wire = {
        kind: "devin",
        state,
        sessionId: "sudden-walnut",
        model: null,
        summary: null,
        taskProgress: null,
        contextTokens: null,
        startedAt: null,
      };
      expect(encode(decode(wire))).toEqual(wire);
    }
    expect(() =>
      decode({
        kind: "devin",
        state: "fresh",
        sessionId: "sudden-walnut",
        model: null,
        summary: null,
        taskProgress: null,
        contextTokens: null,
        startedAt: null,
      }),
    ).toThrow();
  });
});

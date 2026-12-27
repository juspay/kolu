import { PadiScreenHistoryInputSchema } from "@kolu/padi-client/surface";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { screenHistoryInput } from "./screenHistoryInput";

const ID = "6f1c2b8e-3a4d-4c5e-9f10-1a2b3c4d5e6f";

describe("screenHistoryInput", () => {
  // Decoded by padi's own schema, the way the wire decodes it: a key the
  // schema did not know would be stripped, and a present `undefined` rejected.
  const decode = Schema.decodeUnknownSync(PadiScreenHistoryInputSchema);

  it("asks padi for the chunk's hyperlinks", () => {
    expect(
      decode(
        screenHistoryInput(ID, {
          before: 40,
          max: 500,
          epoch: 3,
          hyperlinks: true,
        }),
      ),
    ).toEqual({ id: ID, before: 40, max: 500, epoch: 3, hyperlinks: true });
  });

  it("sends no epoch key when the kit's request has none", () => {
    const input = decode(
      screenHistoryInput(ID, { before: 40, max: 500, hyperlinks: true }),
    );
    expect(Object.hasOwn(input, "epoch")).toBe(false);
    expect(input.hyperlinks).toBe(true);
  });
});

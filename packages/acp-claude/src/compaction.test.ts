import { compactionDue, type Leg } from "@kolu/acp/engine";
import { describe, expect, test } from "vitest";

import { CLAUDE, compactingAt, OPEN_SESSION_META } from "./leg.ts";

const openMetaOf = (leg: Leg) =>
  leg.rawMessages?.openMeta as {
    claudeCode: {
      options: {
        settings: { autoCompactEnabled: boolean; autoCompactWindow: number };
        settingsDelivery: string;
      };
    };
  };

describe("a leg that compacts where kolu says", () => {
  test("opens every session with its own compaction settings and nothing else, beside the raw-message subscription", () => {
    const { leg } = compactingAt(200_000);
    expect(leg.compaction).toBe(true);
    expect(leg.rawMessages?.openMeta).toEqual({
      claudeCode: {
        emitRawSDKMessages: OPEN_SESSION_META.claudeCode.emitRawSDKMessages,
        options: {
          settings: {
            autoCompactEnabled: true,
            autoCompactWindow: 233_000,
          },
          settingsDelivery: "argv",
        },
      },
    });
    expect(leg.rawMessages?.method).toBe(CLAUDE.rawMessages?.method);
    expect(leg.rawMessages?.modelIn).toBe(CLAUDE.rawMessages?.modelIn);
    expect(leg.rawMessages?.serversIn).toBe(CLAUDE.rawMessages?.serversIn);
    expect(leg.rawMessages?.activityIn).toBe(CLAUDE.rawMessages?.activityIn);
  });

  test("on Model limit opens with the widest window Claude Code takes, and names the point", () => {
    const { leg, compacts } = compactingAt("model-limit");
    expect(leg.compaction).toBe(true);
    const { settings, settingsDelivery } = openMetaOf(leg).claudeCode.options;
    expect(settings).toEqual({
      autoCompactEnabled: true,
      autoCompactWindow: Number.MAX_SAFE_INTEGER,
    });
    expect(settingsDelivery).toBe("argv");
    expect(compacts.at(1_000_000)).toBe(967_000);
    expect(compacts.at(200_000)).toBe(167_000);
  });

  test("the point and the window sent are one function of the model's size", () => {
    for (const at of [
      100_000,
      200_000,
      500_000,
      1_000_000,
      "model-limit",
    ] as const) {
      const { leg, compacts } = compactingAt(at);
      const sent =
        openMetaOf(leg).claudeCode.options.settings.autoCompactWindow;
      for (const size of [200_000, 1_000_000]) {
        expect(compacts.at(size)).toBe(Math.min(sent, size) - 33_000);
      }
    }
  });

  test("leaves the shared leg as it was", () => {
    compactingAt(200_000);
    expect(CLAUDE.compaction).toBeUndefined();
    expect(CLAUDE.rawMessages?.openMeta).toBe(OPEN_SESSION_META);
    expect(OPEN_SESSION_META).toEqual({
      claudeCode: {
        emitRawSDKMessages: [
          { type: "system", subtype: "init" },
          { type: "system", subtype: "session_state_changed" },
        ],
      },
    });
  });

  test("fires at the number on a large model", () => {
    const { compacts } = compactingAt(200_000);
    expect(compacts.at(1_000_000)).toBe(200_000);
    expect(compacts.at(200_000)).toBe(167_000);
    expect(compactionDue(compacts, { used: 199_999, size: 1_000_000 })).toBe(
      false,
    );
    expect(compactionDue(compacts, { used: 200_000, size: 1_000_000 })).toBe(
      true,
    );
  });

  test("... and sooner on a model whose own window is smaller", () => {
    const { compacts } = compactingAt(200_000);
    expect(compactionDue(compacts, { used: 166_999, size: 200_000 })).toBe(
      false,
    );
    expect(compactionDue(compacts, { used: 167_000, size: 200_000 })).toBe(
      true,
    );
  });
});

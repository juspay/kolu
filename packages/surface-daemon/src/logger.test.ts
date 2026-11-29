/**
 * `stderrLogger`'s line shape — the one place a daemon's own log is written.
 *
 * Two facts a reader of a daemon's log needs and did not get: WHEN a line
 * happened, and WHAT an error actually was (a bare `Error` used to serialize to
 * `{}`). Both are asserted on the bytes that reach stderr, not on the function's
 * return value.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { stderrLogger } from "./logger.ts";

/** Capture what `stderrLogger` writes and parse the single line it emitted. */
function captureLine(write: () => void): Record<string, unknown> {
  const lines: string[] = [];
  const spy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array): boolean => {
      lines.push(String(chunk));
      return true;
    });
  try {
    write();
  } finally {
    spy.mockRestore();
  }
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("stderrLogger", () => {
  it("stamps every line with a time, beside the level and the message", () => {
    const before = Date.now();
    const line = captureLine(() =>
      stderrLogger().info({ terminalId: "t-1" }, "terminal created"),
    );
    expect(typeof line.time).toBe("number");
    expect(line.time as number).toBeGreaterThanOrEqual(before);
    expect(line.time as number).toBeLessThanOrEqual(Date.now());
    expect(line.level).toBe("info");
    expect(line.msg).toBe("terminal created");
    expect(line.terminalId).toBe("t-1");
  });

  it("writes an Error's message and stack instead of an empty object", () => {
    const line = captureLine(() =>
      stderrLogger().error({ err: new Error("boom") }, "x"),
    );
    const err = line.err as { message?: unknown; stack?: unknown };
    expect(err.message).toBe("boom");
    expect(typeof err.stack).toBe("string");
  });
});

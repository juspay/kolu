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

  it("survives a cause chain that loops back on itself", () => {
    // A logger must never throw on what it is handed: inside the liveness loops
    // it is the one line that would have told the story.
    const a = new Error("a");
    const b = new Error("b");
    a.cause = b;
    b.cause = a;
    const line = captureLine(() => stderrLogger().error({ err: a }, "x"));
    const err = line.err as {
      message?: string;
      cause?: { message?: string; cause?: string };
    };
    expect(err.message).toBe("a");
    expect(err.cause?.message).toBe("b");
    expect(err.cause?.cause).toBe("[Circular]");
  });

  it("survives an own property that points back at its error", () => {
    const err = new Error("self") as Error & { self?: Error };
    err.self = err;
    const line = captureLine(() => stderrLogger().error({ err }, "x"));
    const written = line.err as { message?: string; self?: unknown };
    expect(written.message).toBe("self");
    expect(written.self).toBe("[Circular]");
  });

  it("leaves a value with its own serialization to JSON", () => {
    // A Date is not walked: `JSON.stringify` and its `toJSON` own it.
    const when = new Date(0);
    const line = captureLine(() => stderrLogger().info({ when }, "x"));
    expect(line.when).toBe("1970-01-01T00:00:00.000Z");
  });

  // A class instance is not a plain object, and handing one back unwalked is
  // exactly how a self-reference reaches `JSON.stringify` and throws. Each of
  // the three positions a value can sit in is covered.
  class Node {
    name = "node";
    self: Node | undefined;
  }

  const selfReferring = (): Node => {
    const node = new Node();
    node.self = node;
    return node;
  };

  it("survives a self-referring class instance in a field", () => {
    const line = captureLine(() =>
      stderrLogger().info({ node: selfReferring() }, "x"),
    );
    const written = line.node as { name?: string; self?: unknown };
    expect(written.name).toBe("node");
    expect(written.self).toBe("[Circular]");
  });

  it("survives a self-referring class instance as an error's own property", () => {
    const err = new Error("e") as Error & { node?: Node };
    err.node = selfReferring();
    const line = captureLine(() => stderrLogger().error({ err }, "x"));
    const written = line.err as { message?: string; node?: { self?: unknown } };
    expect(written.message).toBe("e");
    expect(written.node?.self).toBe("[Circular]");
  });

  it("survives a self-referring class instance as an error's cause", () => {
    const err = new Error("e", { cause: selfReferring() });
    const line = captureLine(() => stderrLogger().error({ err }, "x"));
    const written = line.err as { cause?: { self?: unknown } };
    expect(written.cause?.self).toBe("[Circular]");
  });
});

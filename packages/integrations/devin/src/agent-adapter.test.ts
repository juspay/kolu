import type { AgentTerminalState } from "anyagent";
import type { Logger } from "kolu-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isInteractiveLocalDevin } from "./agent-adapter.ts";

const mocks = vi.hoisted(() => ({
  locks: [] as Array<{
    sessionId: string;
    pid: number;
    cwd: string | null;
    live: boolean;
  }>,
  sessions: new Map<
    string,
    {
      id: string;
      directory: string;
      title: string | null;
      startedAt: number | null;
    }
  >(),
  fallback: [] as unknown[],
  lastStore: null as string | null,
}));

vi.mock("./core.ts", () => ({
  readDevinLocks: () => mocks.locks,
  getSession: (_store: string, id: string) => mocks.sessions.get(id),
  findSessionsByDirectory: (store: string) => {
    mocks.lastStore = store;
    return mocks.fallback;
  },
}));
vi.mock("./session-watcher.ts", () => ({ createDevinWatcher: vi.fn() }));

const { devinAdapter } = await import("./agent-adapter.ts");

const log: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function state(over: Partial<AgentTerminalState>): AgentTerminalState {
  return {
    foregroundPid: 100,
    cwd: "/repo",
    readForegroundBasename: () => "devin",
    lastAgentCommandName: null,
    readProcessSnapshot: () => ({ argv: ["devin"], env: {} }),
    ...over,
  };
}

describe("isInteractiveLocalDevin", () => {
  it("accepts a bare interactive TUI and rejects non-session commands", () => {
    expect(isInteractiveLocalDevin(["devin"])).toBe(true);
    expect(isInteractiveLocalDevin(["devin", "--model", "swe-2-1-low"])).toBe(
      true,
    );
    expect(isInteractiveLocalDevin(["devin", "acp"])).toBe(false);
    expect(isInteractiveLocalDevin(["devin", "daemon", "run"])).toBe(false);
    expect(isInteractiveLocalDevin(["devin", "--cloud"])).toBe(false);
    expect(isInteractiveLocalDevin(["devin", "--print"])).toBe(false);
  });

  it("parses the agents-managed sync wrapper", () => {
    expect(
      isInteractiveLocalDevin([
        "sync",
        "launch",
        "devin",
        "--",
        "--model",
        "x",
      ]),
    ).toBe(true);
    expect(
      isInteractiveLocalDevin(["sync", "launch", "devin", "--", "acp"]),
    ).toBe(false);
  });
});

describe("devinAdapter.resolveSessions", () => {
  beforeEach(() => {
    mocks.locks = [];
    mocks.sessions = new Map();
    mocks.fallback = [];
    mocks.lastStore = null;
  });

  it("resolves the live lock's session row instead of guessing by directory", () => {
    mocks.locks = [
      { sessionId: "sudden-walnut", pid: 100, cwd: "/repo", live: true },
    ];
    mocks.sessions.set("sudden-walnut", {
      id: "sudden-walnut",
      directory: "/repo",
      title: "Run a delay command",
      startedAt: 100_000,
    });
    const rows = devinAdapter.resolveSessions(state({}), log);
    expect(rows?.map((s) => s.id)).toEqual(["sudden-walnut"]);
    expect(rows?.[0]?.title).toBe("Run a delay command");
  });

  it("returns no session when the lock exists before the first DB row", () => {
    mocks.locks = [
      { sessionId: "sudden-walnut", pid: 100, cwd: "/repo", live: true },
    ];
    expect(devinAdapter.resolveSessions(state({}), log)).toEqual([]);
    expect(mocks.fallback).toEqual([]);
  });

  it("uses the daemon's fixture override when the foreground env lacks it", () => {
    const old = process.env.KOLU_DEVIN_CLI_DIR;
    process.env.KOLU_DEVIN_CLI_DIR = "/fixture-store";
    try {
      mocks.fallback = [{ id: "fallback-session" }];
      expect(devinAdapter.resolveSessions(state({}), log)).toEqual([
        { id: "fallback-session" },
      ]);
    } finally {
      if (old === undefined) delete process.env.KOLU_DEVIN_CLI_DIR;
      else process.env.KOLU_DEVIN_CLI_DIR = old;
    }
  });

  it("falls back to directory candidates only when no live lock applies", () => {
    mocks.fallback = [{ id: "fallback-session" }];
    expect(devinAdapter.resolveSessions(state({}), log)).toEqual([
      { id: "fallback-session" },
    ]);
  });

  it("does not match noninteractive devin commands", () => {
    const rows = devinAdapter.resolveSessions(
      state({
        readProcessSnapshot: () => ({ argv: ["devin", "acp"], env: {} }),
      }),
      log,
    );
    expect(rows).toEqual([]);
  });

  it("recognizes an agents-managed sync wrapper from OS argv", () => {
    mocks.fallback = [{ id: "fallback-session" }];
    const rows = devinAdapter.resolveSessions(
      state({
        readForegroundBasename: () => "sync",
        readProcessSnapshot: () => ({
          argv: ["sync", "launch", "devin", "--"],
          env: {},
        }),
      }),
      log,
    );
    expect(rows).toEqual([{ id: "fallback-session" }]);
  });
});

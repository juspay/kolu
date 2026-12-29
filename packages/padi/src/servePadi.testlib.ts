/**
 * Shared fixtures for the `buildPadiSurfaceDeps` test suites — the ONE spelling
 * of the stub logger + fake endpoint every such suite constructs the deps with
 * (`servePadi.test.ts`, `servePadi.recycleKaval.test.ts`, the worktree suites),
 * and of the three-arm terminal record the worktree suites stand in a folder
 * (`registerTerminalIn`). Extracted so a `TerminalEndpoint` / padi-deps /
 * record shape change is a one-file edit, not divergent copies (the
 * `*.testutil` convention, cf. `@kolu/log/loggerStubs.testutil`).
 */

import {
  type AuthoredActiveTerminal,
  AuthoredParkedSchema,
  type AuthoredParkedTerminal,
  AuthoredSleepingSchema,
  type AuthoredSleepingTerminal,
  LOCAL_LOCATION,
} from "@kolu/padi-client/surface";
import type { TerminalSnapshot } from "@kolu/terminal-vocab/schema";
import { Schema } from "effect";
import type { Logger } from "pino";
import { startPadiDiagnostics } from "./diagnostics/index.ts";
import type { TerminalEndpoint } from "./endpoint.ts";
import {
  type ActiveTerminalProcess,
  type ParkedTerminalProcess,
  registerTerminal,
  type SleepingTerminalProcess,
} from "./terminal-registry.ts";

/** A stub logger — constructing the deps threads it through, but the read
 *  handlers under test never call it. */
export const stubLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stubLog,
} as unknown as Logger;

/** The real diagnostics handle the deps require, started once per test file.
 *  Its stall timer is unref'd, so it never holds a test worker open. */
export const testDiagnostics = startPadiDiagnostics(stubLog);

/** A fake endpoint — the members under test read neither `fs` nor `git`, so
 *  the wrapper (`fsGitSurfaceDeps`) only needs the shape to construct. */
export const fakeEndpoint = {
  fs: {
    listAll: async () => [],
    listIgnored: async () => [],
    listDirectory: async () => [],
    readFile: async () => ({ content: "", truncated: false }),
    filePreviewTag: async () => "tag",
    subscribeRepoChange: () => () => {},
    subscribeFileChange: () => () => {},
  },
  git: {
    getStatus: async () => ({}),
    getDiff: async () => ({}),
  },
} as unknown as TerminalEndpoint;

const snapshotIn = (cwd: string): TerminalSnapshot => ({
  cwd,
  git: { kind: "none" },
  pr: { kind: "pending" },
  agent: null,
  foreground: null,
  ports: { status: "unknown" },
  program: null,
});

/** Register a terminal of the given arm standing in `cwd` — the three shapes
 *  the record has, for the suites that ask who is in a folder
 *  (`worktreeRetire.test.ts`, `worktreeRemove.test.ts`). No PTY behind it. */
export function registerTerminalIn(
  id: string,
  cwd: string,
  arm: "active" | "sleeping" | "parked",
): void {
  if (arm === "active") {
    const meta: AuthoredActiveTerminal = {
      state: "active",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      promptedAt: null,
      themeName: "rose",
      intent: "",
    };
    registerTerminal(id, {
      info: { id, pid: 1 },
      meta,
      snapshot: snapshotIn(cwd),
      handle: {} as ActiveTerminalProcess["handle"],
    });
    return;
  }
  if (arm === "sleeping") {
    const meta: AuthoredSleepingTerminal = Schema.decodeUnknownSync(
      AuthoredSleepingSchema,
    )({
      state: "sleeping",
      location: LOCAL_LOCATION,
      lastActivityAt: 1,
      sleptAt: 111,
    });
    registerTerminal(id, {
      info: { id, pid: 0 },
      meta,
      snapshot: snapshotIn(cwd),
    } as SleepingTerminalProcess);
    return;
  }
  const meta: AuthoredParkedTerminal = Schema.decodeUnknownSync(
    AuthoredParkedSchema,
  )({
    state: "parked",
    parkedAt: 999,
    location: LOCAL_LOCATION,
    lastActivityAt: 55,
    themeName: "nord",
  });
  registerTerminal(id, {
    info: { id, pid: 0 },
    meta,
    snapshot: snapshotIn(cwd),
  } as ParkedTerminalProcess);
}

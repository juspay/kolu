/**
 * Dual-edge pin: quiet-timer expiry re-folds urgency without a terminals write.
 * Uses finish.project (the production recompute shape).
 */

import {
  composeTerminalMetadata,
  LOCAL_LOCATION,
  type PadiTerminal,
  PadiTerminalSchema,
  PadiUrgencySchema,
  urgencyEqual,
} from "@kolu/padi-client/surface";
import { defineSurface } from "@kolu/surface/define";
import { derived } from "@kolu/surface/reactor";
import { implementSurface } from "@kolu/surface/server";
import type {
  AgentInfo,
  TerminalId,
  TerminalSnapshot,
} from "@kolu/terminal-vocab/schema";
import { TerminalIdSchema } from "@kolu/terminal-vocab/schema";
import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFinishQuiet } from "./finishQuiet.ts";

const QUIET = 50;
const A = "00000000-0000-4000-8000-000000000001" as TerminalId;

const silentLog = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

function makeAgent(state: AgentInfo["state"]): AgentInfo {
  return {
    kind: "claude-code",
    state,
    sessionId: "s1",
    model: null,
    summary: null,
    taskProgress: null,
    workflow: null,
    contextTokens: null,
    startedAt: null,
  };
}

function activeTerminal(agent: AgentInfo | null): PadiTerminal {
  const snapshot: TerminalSnapshot = {
    cwd: "/tmp",
    git: { kind: "none" },
    pr: { kind: "pending" },
    agent,
    foreground: null,
    ports: { status: "unknown" },
    program: null,
  };
  return composeTerminalMetadata(
    {
      state: "active",
      location: LOCAL_LOCATION,
      lastActivityAt: 0,
      promptedAt: null,
    },
    snapshot,
  );
}

describe("dual-edge urgency (finish quiet generation)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("quiet timer expiry publishes finishedIds without a terminals write", () => {
    const finish = createFinishQuiet({
      log: silentLog,
      idleAfterMs: QUIET,
      standingSub: false,
    });
    const store = new Map<TerminalId, PadiTerminal>();

    const surface = defineSurface({
      collections: {
        terminals: {
          keySchema: TerminalIdSchema,
          schema: PadiTerminalSchema,
        },
      },
      cells: {
        urgency: {
          schema: PadiUrgencySchema,
          default: { awaitingIds: [], finishedIds: [] },
          equals: urgencyEqual,
          verbs: ["get"],
        },
      },
    });

    const { ctx } = implementSurface(surface, {
      collections: {
        terminals: {
          readAll: () => store,
          readOne: (k) => store.get(k),
          upsert: (k, v) => {
            store.set(k, v);
          },
          remove: (k) => {
            store.delete(k);
          },
          materializeSiblingView: true,
        },
      },
      cells: {
        urgency: derived.cell(($) => finish.project($.terminals())),
      },
    });

    expect(ctx.cells.urgency.get()).toEqual({
      awaitingIds: [],
      finishedIds: [],
      workingIds: [],
      lingerIds: [],
      programs: [],
      settled: true,
    });

    // Arm bootstrap with non-waiting inventory (first non-empty must not be
    // waiting-only or it sticky-discovers).
    const working = activeTerminal(makeAgent("thinking"));
    store.set(A, working);
    ctx.collections.terminals.upsert(A, working);
    expect(ctx.cells.urgency.get()).toEqual({
      awaitingIds: [],
      finishedIds: [],
      workingIds: [A],
      lingerIds: [],
      programs: [],
      settled: true,
    });

    const terminal = activeTerminal(makeAgent("waiting"));
    store.set(A, terminal);
    ctx.collections.terminals.upsert(A, terminal);
    expect(ctx.cells.urgency.get()).toEqual({
      awaitingIds: [],
      finishedIds: [],
      workingIds: [],
      lingerIds: [A],
      programs: [],
      settled: true,
    });

    vi.advanceTimersByTime(QUIET);
    expect(ctx.cells.urgency.get()).toEqual({
      awaitingIds: [],
      finishedIds: [A],
      workingIds: [],
      lingerIds: [],
      programs: [],
      settled: true,
    });
    finish.dispose();
  });

  it("boot seed of already-waiting is immediately finished (no timer)", () => {
    const finish = createFinishQuiet({
      log: silentLog,
      idleAfterMs: QUIET,
      standingSub: false,
    });
    const store = new Map<TerminalId, PadiTerminal>();
    store.set(A, activeTerminal(makeAgent("waiting")));

    const surface = defineSurface({
      collections: {
        terminals: {
          keySchema: TerminalIdSchema,
          schema: PadiTerminalSchema,
        },
      },
      cells: {
        urgency: {
          schema: PadiUrgencySchema,
          default: { awaitingIds: [], finishedIds: [] },
          equals: urgencyEqual,
          verbs: ["get"],
        },
      },
    });

    const { ctx } = implementSurface(surface, {
      collections: {
        terminals: {
          readAll: () => store,
          readOne: (k) => store.get(k),
          upsert: (k, v) => {
            store.set(k, v);
          },
          remove: (k) => {
            store.delete(k);
          },
          materializeSiblingView: true,
        },
      },
      cells: {
        urgency: derived.cell(($) => finish.project($.terminals())),
      },
    });

    expect(ctx.cells.urgency.get()).toEqual({
      awaitingIds: [],
      finishedIds: [A],
      workingIds: [],
      lingerIds: [],
      programs: [],
      settled: true,
    });
    finish.dispose();
  });
});

// @vitest-environment happy-dom
/**
 * AN UPDATE IS ANNOUNCED ONCE PER LANDING.
 *
 * "Already announced" is not a plain variable the announcing effect writes and
 * its own compute reads back: the landing is a MEMO whose equality is the pair
 * (set, receipt), so a frame that re-decides the same landing is the same
 * value and the arm does not run again. A fresh receipt for the same set is a
 * new landing and announces again.
 *
 * Driven through the real cells' shape: a reconciled store per cell, the way
 * `@kolu/surface` writes a subscription's frames, with the receipt published
 * before the status — the order padi publishes them in.
 */

import type { AgentDistroStatus } from "@kolu/agent-distro/schema";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createRoot, createSignal, flush } from "solid-js";
import { beforeEach, expect, it, vi } from "vitest";

const JUSPAY = "github:juspay/skills";

const h = vi.hoisted(() => ({
  toasts: [] as string[],
  status: undefined as unknown as () => AgentDistroStatus | undefined,
  setStatus: undefined as unknown as (next: AgentDistroStatus) => void,
  receipt: undefined as unknown as () => unknown,
  setReceipt: undefined as unknown as (next: unknown) => void,
}));

vi.mock("solid-sonner", () => ({
  toast: {
    success: (title: string) => h.toasts.push(title),
    error: () => {},
  },
}));
vi.mock("../runAction", () => ({ runAction: () => {} }));
vi.mock("../useServerIdentity", () => ({
  useServerIdentity: () => ({ hostname: () => "box" }),
}));
vi.mock("../terminal/staleness", () => ({ getNowTicker: () => () => 0 }));
vi.mock("./toastMark", () => ({ agentDistroToastIcon: () => undefined }));
vi.mock("../wire", async () => {
  const { createSignal: signal } = await import("solid-js");
  const [status, setStatus] = signal<AgentDistroStatus | undefined>(undefined);
  const [receipt, setReceipt] = signal<unknown>(undefined);
  h.status = status;
  h.setStatus = setStatus;
  h.receipt = receipt;
  h.setReceipt = setReceipt;
  const cell = <T,>(read: () => T) =>
    Object.assign({ value: read, pending: () => false }, {});
  return {
    app: {
      cells: {
        agentDistroListing: { use: () => cell(() => undefined) },
        agentProfiles: { use: () => cell(() => undefined) },
      },
      procedures: {},
    },
    hostKeys: () => [{ kind: "local" }],
    preferences: () => ({ agentDistro: { enabled: true } }),
    padiMap: {
      entry: () => ({
        cells: {
          agentDistroStatus: { use: () => cell(status) },
          agentDistroReceipt: { use: () => cell(receipt) },
        },
        clock: { toLocal: (at: number) => at },
        state: () => ({ kind: "connected" }),
      }),
    },
  };
});

import { hostAgentStatusOf } from "./useAgentDistro";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

/** A ready status serving `bundle`, with `stack` as the stack it was built
 *  from — the two facts `landedFacts` copies out. */
const ready = (bundle: string): AgentDistroStatus =>
  ({
    kind: "ready",
    set: { bundle, profiles: [] },
    stack: { profiles: [JUSPAY] },
    delivering: false,
  }) as unknown as AgentDistroStatus;

/** The receipt padi publishes for the set now serving. */
const receiptFor = (bundle: string, words: string) => ({
  serving: { set: { bundle, profiles: [] } },
  lastRun: { outcome: "updated", words, profile: undefined },
});

let dispose: (() => void) | undefined;

beforeEach(() => {
  h.toasts = [];
  dispose?.();
  dispose = createRoot((d) => {
    // A real reader of the per-host entry keeps the roots alive and mounted.
    createSignal(0);
    hostAgentStatusOf({ kind: "local" } as never);
    return d;
  });
  flush();
});

it("announces a landing once, however often its frames re-decide it", () => {
  // The first delivery is not a landing: there is nothing it replaced.
  h.setReceipt(receiptFor("b1", "first"));
  h.setStatus(ready("b1"));
  flush();
  expect(h.toasts).toEqual([]);

  // An update lands: the receipt for the new set, then the status.
  h.setReceipt(receiptFor("b2", "two things"));
  h.setStatus(ready("b2"));
  flush();
  expect(h.toasts).toEqual(["Coding agents updated on box"]);

  // Three more frames that re-decide the SAME landing — a status re-publish
  // of the same set each time. The compute runs; the landing is equal, so
  // nothing is announced again.
  for (let i = 0; i < 3; i++) {
    h.setStatus(ready("b2"));
    flush();
  }
  expect(h.toasts).toHaveLength(1);

  // A real new landing announces again, once.
  h.setReceipt(receiptFor("b3", "one thing"));
  h.setStatus(ready("b3"));
  flush();
  expect(h.toasts).toHaveLength(2);
  expect(findings()).toEqual([]);
});

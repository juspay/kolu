// @vitest-environment happy-dom
/**
 * A WORK LINK'S BOUND IS A FUNCTION OF THE LINK, AND ASKS THE MIRROR.
 *
 * The router waits the membership bound for a linked work to reach the works
 * mirror, and toasts when it never does. "Already answered" is not a plain
 * variable one effect writes and two computes read: there is ONE effect, its
 * compute is the link, and the timer asks the mirror itself at expiry.
 *
 * So the behaviour pinned here: records arriving while the bound runs do not
 * restart or multiply it, a work that lands inside the bound is never
 * announced as gone, and the same work linked twice is answered twice.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { WorkId } from "kolu-work";
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const WORK = "branch:local/%2Fhome%2Fme%2Fcode%2Fk/one" as WorkId;
const OTHER = "branch:local/%2Fhome%2Fme%2Fcode%2Fk/two" as WorkId;

const log = vi.hoisted(() => ({ errors: [] as string[] }));
const mirror = vi.hoisted(() => ({
  present: undefined as unknown as () => readonly string[],
  setPresent: undefined as unknown as (ids: readonly string[]) => void,
}));

vi.mock("./wire", () => ({ activeHost: () => ({ kind: "local" }) }));
vi.mock("./host/selectHostTab", () => ({ selectHostTab: () => {} }));
vi.mock("./deepLinkFocusIntent", () => ({ setDeepLinkFocusIntent: () => {} }));
vi.mock("./kaval/useDaemonStatus", () => ({ listIsAuthoritative: () => true }));
vi.mock("./settings/useSettingsOpen", () => ({ openSettings: () => {} }));
vi.mock("./conductor/workListing", () => ({ showWork: () => {} }));
vi.mock("./conductor/useWorks", async () => {
  const { createSignal: signal } = await import("solid-js");
  const [present, setPresent] = signal<readonly string[]>([]);
  mirror.present = present;
  mirror.setPresent = setPresent;
  return {
    useWorkAt: (id: string) =>
      present().includes(id) ? { id, title: id } : undefined,
  };
});
vi.mock("solid-sonner", () => ({
  toast: { error: (message: string) => log.errors.push(message) },
}));
vi.mock("./terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    listSub: Object.assign(() => [], {
      pending: () => false,
      error: () => undefined,
    }),
    getMetadata: () => undefined,
    planFocusTerminal: () => () => {},
  }),
}));
vi.mock("./right-panel/useRightPanel", () => ({
  useRightPanel: () => ({
    planShowInspector: () => () => {},
    planReveal: () => () => {},
  }),
}));
vi.mock("./right-panel/openInCodeTab", () => ({
  planOpenInCodeTab: () => () => {},
}));

import { workLink } from "./deepLink";
import {
  MEMBERSHIP_BOUND_MS,
  requestDeepLinkNavigation,
  useDeepLinks,
} from "./useDeepLinks";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  history.replaceState(null, "", "#");
  log.errors = [];
  mirror.setPresent([]);
  dispose = createRoot((d) => {
    useDeepLinks();
    return d;
  });
  flush();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

it("announces a work that never arrives once, however busy the mirror is", () => {
  requestDeepLinkNavigation(workLink(WORK));
  flush();

  // Three records that are NOT the link's work land while the bound runs: the
  // bound is a function of the LINK, so none of them re-runs or restarts it.
  for (const batch of [["a"], ["a", "b"], ["a", "b", "c"]]) {
    mirror.setPresent(batch);
    flush();
    vi.advanceTimersByTime(1000);
    expect(log.errors).toEqual([]);
  }

  vi.advanceTimersByTime(MEMBERSHIP_BOUND_MS);
  expect(log.errors).toEqual([
    "That piece of work isn't in kolu — it may have finished and been let go.",
  ]);
  // And nothing a second time: the timer is spent, not re-armed.
  vi.advanceTimersByTime(MEMBERSHIP_BOUND_MS * 2);
  expect(log.errors).toHaveLength(1);
  expect(findings()).toEqual([]);
});

it("says nothing about a work that reached the mirror inside the bound", () => {
  requestDeepLinkNavigation(workLink(WORK));
  flush();
  mirror.setPresent([WORK]);
  flush();

  vi.advanceTimersByTime(MEMBERSHIP_BOUND_MS * 2);
  expect(log.errors).toEqual([]);
  expect(findings()).toEqual([]);
});

it("answers the same work linked twice, twice", () => {
  requestDeepLinkNavigation(workLink(WORK));
  flush();
  vi.advanceTimersByTime(MEMBERSHIP_BOUND_MS);
  expect(log.errors).toHaveLength(1);

  // A second click on the SAME link mints a fresh link, so the bound runs
  // again — and a link raised in between is SUPERSEDED: one link is in the
  // air at a time, and the effect's cleanup cancels the one it replaced.
  requestDeepLinkNavigation(workLink(OTHER));
  flush();
  requestDeepLinkNavigation(workLink(WORK));
  flush();
  vi.advanceTimersByTime(MEMBERSHIP_BOUND_MS);
  expect(log.errors).toHaveLength(2);
  expect(findings()).toEqual([]);
});

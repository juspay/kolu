/** A PROGRAM'S NOTIFICATIONS, from the wire to the ring — the per-host mirror
 *  (`useAttentionFacts`, real) over padi's `programNotifications` cell (the
 *  real subscription store, `hostScope/hostWireMirror.testlib.ts`), and the
 *  engine's per-host fold in `useAttention` that turns a frame into a chime,
 *  a popup and an unread mark.
 *
 *  Its own file because `useAttention.test.ts` stands the mirror in by hand,
 *  and the point here is the path a real frame takes. */

import type {
  PadiProgramNotification,
  PadiUrgency,
} from "@kolu/padi-client/surface";
import { settle } from "@kolu/surface/solid/testlib";
import { type HostKey, encodeHostKey } from "kolu-common/hostKey";
import type { Preferences, TerminalId } from "kolu-common/surface";
import { createRoot, createSignal, flush } from "solid-js";
import {
  afterEach,
  beforeEach,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

const held = vi.hoisted(() => ({
  entry: (() => undefined) as () => unknown,
  hosts: (() => [{ kind: "remote", target: "box-7" }]) as () => unknown[],
  popups: [] as string[],
}));

// Each mount builds its own mirror under the test's root, disposed with it,
// rather than one page-lifetime mirror shared across cases.
vi.mock("../createSharedRoot", () => ({
  createSharedRoot: (build: () => unknown) => build,
}));

vi.mock("../wire", () => ({
  padiMap: { entry: () => held.entry() },
  hostKeys: () => held.hosts(),
  interpretClientError: () => {},
  activeHost: () => ({ kind: "local" }),
  setActiveHost: () => {},
  preferencesArrived: () => true,
  preferences: () => ({ attentionAlerts: true }) as Preferences,
}));
vi.mock("../conductor/useConductorFacts", () => ({
  conductorAsks: () => undefined,
  useConductorFacts: () => () => undefined,
  useConductorBadge: () => ({ waiting: () => 0 }),
  useConductorAway: () => () => null,
}));
vi.mock("../conductor/useWorks", () => ({
  useMembership: () => () => new Map(),
  useNeedsYou: () => () => [],
  useWorkMap: () => () => new Map(),
  useWorkKeys: () => () => [],
  useWorkAt: () => undefined,
}));
vi.mock("../conductor/useConductorMode", () => ({
  conductorMode: () => false,
  enterConductorMode: () => {},
}));
vi.mock("../conductor/workListing", () => ({ showWork: () => {} }));
vi.mock("../conductor/memory/useMemory", () => ({
  memorySheet: { openDialog: () => {} },
  useMemoryNeed: () => () => null,
}));
vi.mock("../attentionNotify", () => ({
  notify: {
    requestPermission: async () => {},
    show: async (shown: { tag: string }) => {
      held.popups.push(shown.tag);
    },
    onClick: () => () => {},
  },
}));

import {
  type HostWireMirror,
  hostWireMirror,
} from "../hostScope/hostWireMirror.testlib";
import { attentionRecordOf } from "./savedAttention";
import { useAttention } from "./useAttention";

const HOST: HostKey = { kind: "remote", target: "box-7" } as HostKey;
const ENC = encodeHostKey(HOST);
const A = "11111111-1111-4111-8111-111111111111" as TerminalId;

const bellAt = (at: number): PadiProgramNotification => ({
  id: A,
  at,
  notification: { type: "bell" },
});

/** A host's urgency frame with nothing in it — the mirror's other cell. */
const EMPTY_URGENCY: PadiUrgency = {
  awaitingIds: [],
  workingIds: [],
  lingerIds: [],
  finishedIds: [],
  programs: [],
  settled: true,
};

let chimes: MockInstance;
let dispose: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  attentionRecordOf(ENC).clearAllUnread();
  held.popups.length = 0;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  chimes = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
});

/** Mount the engine with `hosts` deciding which hosts are bound. */
function mount(hosts: () => unknown[]): void {
  held.hosts = hosts;
  dispose = createRoot((disposeRoot) => {
    useAttention({
      activeId: () => null,
      focusedId: () => null,
      activate: () => {},
      activeSubject: () => ({ title: "t", description: undefined }),
      terminalIds: () => [],
      activeAgentState: () => undefined,
      activeProgramLine: () => null,
    });
    return disposeRoot;
  });
}

/** Serve one frame of the cell and let it reach the engine. */
async function serve(
  mirror: HostWireMirror,
  list: readonly PadiProgramNotification[],
): Promise<void> {
  mirror.pushProgramNotifications(list);
  await settle();
  flush();
  await settle();
  flush();
}

it("rings a new `at` once, never its replay, and takes the first frame as the baseline", async () => {
  const mirror = hostWireMirror();
  held.entry = () => mirror.entry;
  mount(() => [HOST]);
  mirror.pushUrgency(EMPTY_URGENCY);

  // The first frame already holds a notification: the baseline, never rung.
  await serve(mirror, [bellAt(5)]);
  expect(chimes).not.toHaveBeenCalled();
  expect(held.popups).toEqual([]);
  expect(attentionRecordOf(ENC).isUnread(A)).toBe(false);

  // A new `at`: one chime, one popup, and the unread mark.
  await serve(mirror, [bellAt(6)]);
  expect(chimes).toHaveBeenCalledTimes(1);
  expect(held.popups).toEqual([`${ENC}/${A}`]);
  expect(attentionRecordOf(ENC).isUnread(A)).toBe(true);

  // The identical list again, as a reconnect replays it: nothing.
  await serve(mirror, [bellAt(6)]);
  expect(chimes).toHaveBeenCalledTimes(1);
  expect(held.popups).toHaveLength(1);
});

it("a host that leaves and returns starts from a baseline", async () => {
  const first = hostWireMirror();
  held.entry = () => first.entry;
  const [bound, setBound] = createSignal<unknown[]>([HOST]);
  mount(bound);
  first.pushUrgency(EMPTY_URGENCY);
  await serve(first, [bellAt(5)]);

  // The host leaves the pool; a notification lands while it is gone.
  setBound([]);
  flush();
  await settle();

  // It comes back with a fresh subscription whose first frame carries that
  // notification: a baseline, so nothing rings for what happened away.
  const second = hostWireMirror();
  held.entry = () => second.entry;
  setBound([HOST]);
  flush();
  second.pushUrgency(EMPTY_URGENCY);
  await serve(second, [bellAt(9)]);
  expect(chimes).not.toHaveBeenCalled();
  expect(attentionRecordOf(ENC).isUnread(A)).toBe(false);

  // The next new `at` after the return rings.
  await serve(second, [bellAt(10)]);
  expect(chimes).toHaveBeenCalledTimes(1);
  expect(attentionRecordOf(ENC).isUnread(A)).toBe(true);
});

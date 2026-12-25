// @vitest-environment happy-dom
/**
 * THE `⋯` IS A MENU, AND THE MENU ASKS BEFORE IT DESTROYS ANYTHING.
 *
 * The defect these pin landed on a real conversation: the `⋯` in the header
 * started a new session on the press. A `⋯` promises *there is more here* and
 * promises nothing about what, so it is pressed to LOOK — and what came back
 * was a conversation that had moved on without being asked.
 *
 * So the first test is about what the button does NOT do, and it asserts on
 * the verbs rather than on the pixels: a menu that opened and also acted would
 * look exactly right.
 *
 * The rest are the menu's own rules — one confirm in front of the wipe, and
 * rows that exist only while they mean something (`Stop` needs a running
 * turn). Absent rather than disabled: a greyed row is still a row a person
 * reaches for. Signing in is the one door that is ALWAYS there, named for the
 * state it is in.
 *
 * The last block is the ROW'S ONE LINE-HEIGHT. There is no layout in this
 * environment — happy-dom has no boxes to measure — so what is pinned is the
 * CAUSE the measured misalignment came from: the row declares one leading and
 * no child declares a second one. (The numbers themselves were taken in a real
 * browser: every child's box centre and text centre now land on one pixel.)
 */

import {
  DEFAULT_CONDUCTOR_STATE,
  type ConductorRow,
  type ConductorState,
} from "kolu-common/conductor";
import { Effect } from "effect";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import ConductorHeader from "./ConductorHeader";
import { compactsTip } from "./compactsTip";
import { Shown } from "../ui/shown";

const verbs = vi.hoisted(() => ({
  clearSession: vi.fn(),
  newSession: vi.fn(),
  cancel: vi.fn(),
  setOption: vi.fn(),
  signIn: vi.fn(),
  setAway: vi.fn(),
}));
vi.mock("./useConductor", () => ({
  useConductor: () => verbs,
}));

/** The repo's ONE clipboard write path — the component must reach it rather
 *  than `navigator.clipboard`, which is the write that fails over plain
 *  `http://`. */
const writeTextToClipboard = vi.hoisted(() =>
  vi.fn((_text: string) => Effect.void),
);
vi.mock("@kolu/solid-logtail", () => ({ writeTextToClipboard }));

const SINCE = "2026-01-01T00:00:00.000Z";

const ROWS: readonly ConductorRow[] = [
  {
    id: "user:1",
    seq: 1,
    since: SINCE,
    kind: "user",
    text: "hello",
    attachments: [],
  },
  { id: "agent:2", seq: 2, since: SINCE, kind: "agent", text: "hello back" },
];

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
  for (const verb of Object.values(verbs)) verb.mockClear();
  writeTextToClipboard.mockClear();
});

function mount(
  over: Partial<ConductorState> = {},
  shown: () => boolean = () => true,
): {
  at: (testid: string) => HTMLElement | undefined;
} {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <Shown value={shown}>
        <ConductorHeader
          state={{ ...DEFAULT_CONDUCTOR_STATE, phase: "idle", ...over }}
          rows={ROWS}
          onSignIn={() => verbs.signIn()}
        />
      </Shown>
    ),
    root,
  );
  // The panel is PORTALLED — it lives on `document.body`, beside the mount
  // point rather than inside it, so the whole document is the search.
  return {
    at: (testid) =>
      document.querySelector<HTMLElement>(`[data-testid="${testid}"]`) ??
      undefined,
  };
}

const open = (at: (testid: string) => HTMLElement | undefined): void => {
  at("conductor-menu")?.click();
  flush();
};

describe("the header's ⋯", () => {
  it("opens a menu and PERFORMS NOTHING", () => {
    const { at } = mount();
    expect(at("conductor-menu-panel")).toBeUndefined();

    open(at);

    expect(at("conductor-menu-panel")).toBeDefined();
    // The whole defect, stated: the press moved the conversation.
    expect(verbs.clearSession).not.toHaveBeenCalled();
    expect(verbs.newSession).not.toHaveBeenCalled();
    expect(verbs.cancel).not.toHaveBeenCalled();
  });

  it("takes the menu off the page when the pane stops being the shown view", () => {
    // The pane is RETAINED behind a host tab, and this menu is PORTALLED to
    // the document — so hiding the pane hides everything except exactly this.
    // An open `⋯` panel left over a person's terminals would take their next
    // click and their next `Escape`.
    const [shown, setShown] = createSignal(true);
    const { at } = mount({}, shown);
    open(at);
    expect(at("conductor-menu-panel")).toBeDefined();

    setShown(false);
    flush();
    expect(at("conductor-menu-panel")).toBeUndefined();
  });

  it("closes BOTH popovers in the hiding's own flush, three rounds over", () => {
    // Both flags follow `shown()`: the hide is the source that resets them,
    // so one flush of the hiding write leaves neither panel on the page —
    // and re-showing the pane opens nothing by itself.
    const [shown, setShown] = createSignal(true);
    const { at } = mount({}, shown);
    for (const round of [1, 2, 3]) {
      at("conductor-menu")?.click();
      at("conductor-model")?.click();
      flush();
      expect(at("conductor-menu-panel"), `round ${round} menu`).toBeDefined();
      expect(at("conductor-settings"), `round ${round} settings`).toBeDefined();

      setShown(false);
      flush();
      expect(
        at("conductor-menu-panel"),
        `round ${round} menu gone`,
      ).toBeUndefined();
      expect(
        at("conductor-settings"),
        `round ${round} settings gone`,
      ).toBeUndefined();

      setShown(true);
      flush();
      expect(
        at("conductor-menu-panel"),
        `round ${round} stays shut`,
      ).toBeUndefined();
      expect(
        at("conductor-settings"),
        `round ${round} stays shut`,
      ).toBeUndefined();
    }
  });

  it("wipes only after the confirm step", () => {
    const { at } = mount();
    open(at);

    at("conductor-menu-new-session")?.click();
    flush();
    // The first press ARMS. Nothing is gone yet, and the pair that can undo
    // the decision is on screen.
    expect(verbs.clearSession).not.toHaveBeenCalled();
    expect(at("conductor-menu-new-session-cancel")).toBeDefined();

    at("conductor-menu-new-session-confirm")?.click();
    flush();
    expect(verbs.clearSession).toHaveBeenCalledTimes(1);
    // The WIPE, never the divider-and-carry-on verb beside it.
    expect(verbs.newSession).not.toHaveBeenCalled();
  });

  it("offers `Stop` only while a turn is running", () => {
    const idle = mount();
    open(idle.at);
    expect(idle.at("conductor-menu-stop")).toBeUndefined();
    dispose?.();
    root?.remove();

    const working = mount({ phase: "working" });
    open(working.at);
    const stop = working.at("conductor-menu-stop");
    expect(stop).toBeDefined();
    stop?.click();
    flush();
    expect(verbs.cancel).toHaveBeenCalledTimes(1);
  });

  it("always offers a sign-in, named `Sign in again…` while signed in, and asks the harness", () => {
    const out = mount({
      identity: {
        kind: "none",
        label: "not signed in",
        detail: null,
        account: null,
      },
    });
    open(out.at);
    expect(out.at("conductor-menu-signin")?.textContent).toBe("Sign in…");
    dispose?.();
    root?.remove();

    // SIGNED IN AND STILL A DOOR: an account at its limit, the wrong account
    // and a stale login are all signed in, and the agent offers nothing.
    const inside = mount({
      identity: {
        kind: "account",
        label: "srid",
        detail: null,
        account: null,
      },
    });
    open(inside.at);
    const door = inside.at("conductor-menu-signin");
    expect(door?.textContent).toBe("Sign in again…");
    door?.click();
    flush();
    expect(verbs.signIn).toHaveBeenCalledTimes(1);
  });

  it("copies the transcript through the repo's clipboard path", () => {
    const { at } = mount();
    open(at);
    at("conductor-menu-copy")?.click();
    flush();

    expect(writeTextToClipboard).toHaveBeenCalledOnce();
    const text = writeTextToClipboard.mock.calls[0]?.[0] ?? "";
    expect(text).toContain("you: hello");
    expect(text).toContain("agent: hello back");
  });

  it("holds the tool-server roster — read in here, not a strip on every screen", () => {
    // `kolu ✓ · plus the agent's own` stood above every conversation all day.
    // It answers a question a person asks now and then, so it is read behind
    // the one press that promises *there is more here* — and the tick is
    // still the AGENT'S word about the server, not kolu's.
    const { at } = mount({
      servers: [
        { name: "kolu", standing: "connected", said: null, where: null },
        {
          name: "notes",
          standing: "unattached",
          said: "the token expired",
          where: null,
        },
      ],
    });
    expect(at("conductor-server")).toBeUndefined();

    open(at);

    const panel = at("conductor-menu-panel");
    const rows = [
      ...(panel?.querySelectorAll<HTMLElement>(
        '[data-testid="conductor-server"]',
      ) ?? []),
    ];
    expect(rows.map((row) => row.dataset.server)).toEqual(["kolu", "notes"]);
    expect(rows[0]?.dataset.standing).toBe("connected");
    expect(rows[0]?.textContent).toContain("✓");
    // The agent's own sentence about why it is not on that server is the
    // whole answer to the question this section gets opened with.
    expect(rows[1]?.textContent).toContain("the token expired");
    expect(panel?.textContent).toContain("plus the agent's own");
  });
});

/** BOTH PANELS OPEN FROM THEIR OWN TRIGGER — the element, not `undefined`.
 *
 *  A trigger handed to a child as a bare `let` is compiled to a SNAPSHOT
 *  taken when the child is created, so the panel would anchor to nothing and
 *  `useAnchoredPopover` would never write a position: the panel's style would
 *  carry no `top`, no `left` and no `right`, and it would sit at the
 *  viewport's origin over the conversation. Each trigger is a signal read, so
 *  the panel is placed from that button's own box. */
describe("the header's popovers anchor to their triggers", () => {
  /** Lay a button out: happy-dom measures nothing, so the box is given. */
  const box = (el: HTMLElement, rect: { left: number; top: number }): void => {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        right: rect.left + 80,
        bottom: rect.top + 20,
        width: 80,
        height: 20,
        toJSON: () => ({}),
      }),
    });
  };

  it("places the ⋯ menu under the ⋯ button", () => {
    const { at } = mount();
    const trigger = at("conductor-menu");
    expect(trigger).toBeDefined();
    box(trigger as HTMLElement, { left: 300, top: 40 });

    open(at);

    const panel = at("conductor-menu-panel");
    expect(panel).toBeDefined();
    // `bottom-end`: under the trigger, right edges aligned.
    expect(panel?.style.top).toBe("64px");
    expect(panel?.style.right).toBe(`${window.innerWidth - 380}px`);
  });

  it("places the settings panel under the model button", () => {
    const { at } = mount();
    const trigger = at("conductor-model");
    expect(trigger).toBeDefined();
    box(trigger as HTMLElement, { left: 120, top: 40 });

    trigger?.click();
    flush();

    const panel = at("conductor-settings");
    expect(panel).toBeDefined();
    // `bottom-start`: under the trigger, left edges aligned.
    expect(panel?.style.top).toBe("64px");
    expect(panel?.style.left).toBe("120px");
  });
});

describe("the context meter's line about compaction", () => {
  it("names the point and the model's size", () => {
    expect(compactsTip("Claude Code", 200_000, 1_000_000)).toBe(
      "Claude Code compacts it at about 200k. The model holds 1M.",
    );
  });

  it("reads tokens used against the compaction point", () => {
    const { at } = mount({
      usage: { used: 148_000, size: 1_000_000 },
      compactsAt: 200_000,
    });
    expect(at("conductor-usage")?.textContent).toBe("148k/200k");
  });

  it("draws no meter without a compaction point, rather than falling back to the model's size", () => {
    const { at } = mount({
      usage: { used: 148_000, size: 1_000_000 },
      compactsAt: null,
    });
    expect(at("conductor-usage")).toBeUndefined();
  });
});

describe("the Away switch", () => {
  it("asks for a length first, and asks the server nothing until one is picked", () => {
    const off = mount({ away: null });
    const switchOff = off.at("conductor-away");
    expect(switchOff?.getAttribute("role")).toBe("switch");
    expect(switchOff?.getAttribute("aria-checked")).toBe("false");
    expect(switchOff?.getAttribute("aria-haspopup")).toBe("menu");
    expect(switchOff?.getAttribute("aria-expanded")).toBe("false");
    expect(switchOff?.textContent).toContain("Away");
    // Nothing opens before the press.
    expect(off.at("conductor-away-menu")).toBeUndefined();

    switchOff?.click();
    flush();

    expect(off.at("conductor-away-menu")).toBeDefined();
    expect(switchOff?.getAttribute("aria-expanded")).toBe("true");
    expect(off.at("conductor-away-option-1")?.textContent).toContain("1 hour");
    expect(off.at("conductor-away-option-8")?.textContent).toContain("8 hours");
    // The press itself performed nothing: only a pick asks.
    expect(verbs.setAway).not.toHaveBeenCalled();
  });

  it("turns Away on for the length that was picked", () => {
    const { at } = mount({ away: null });
    at("conductor-away")?.click();
    flush();
    at("conductor-away-option-8")?.click();
    flush();
    expect(verbs.setAway).toHaveBeenCalledWith({ kind: "away", hours: 8 });
  });

  it("takes the length menu off the page when the pane stops being the shown view", () => {
    // Portalled to the document, so hiding the pane hides everything except
    // exactly this — the same bargain the two menus above make.
    const [shown, setShown] = createSignal(true);
    const { at } = mount({ away: null }, shown);
    at("conductor-away")?.click();
    flush();
    expect(at("conductor-away-menu")).toBeDefined();
    setShown(false);
    flush();
    expect(at("conductor-away-menu")).toBeUndefined();
  });

  it("reads the time left while it is on, and the press asks for back", () => {
    const on = mount({
      away: {
        since: SINCE,
        until: new Date(Date.now() + (7 * 60 + 42) * 60_000).toISOString(),
        turnedAway: 0,
      },
    });
    const switchOn = on.at("conductor-away");
    expect(switchOn?.getAttribute("aria-checked")).toBe("true");
    expect(switchOn?.textContent).toMatch(/^Away · 7h 4[12]m$/);
    // No menu while it is on: there is nothing to pick.
    expect(switchOn?.getAttribute("aria-haspopup")).toBeNull();
    switchOn?.click();
    flush();
    expect(verbs.setAway).toHaveBeenCalledWith({ kind: "back" });
  });
});

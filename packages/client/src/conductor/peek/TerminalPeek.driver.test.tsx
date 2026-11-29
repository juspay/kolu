// @vitest-environment happy-dom
/** THE PEEK'S KEYBOARD HAND-OVER, OVER A REAL FOCUSABLE SCREEN.
 *
 *  The driver effect's whole job is one DOM act: give the screen the keyboard
 *  when the terminal becomes yours. The screen answers a focus SYNCHRONOUSLY
 *  — xterm's textarea raises `focus`, `PeekTerminal.tsx` turns it into
 *  `onFocus(true)`, and `TerminalPeek` writes `focused`. The foot folds the
 *  same `driver` the hand-over carried with `typing()` off `focused`, so it
 *  is written twice for one hand-over.
 *
 *  THAT SECOND FRAME IS THE COST OF A DOM ACT, not a deferral to be hidden:
 *  the decision is derived above the effect (`peekHandOverCount`), the arm
 *  takes no value and the handle it focuses is a plain ref, so Solid grades
 *  the tear `info` and keeps it at `info` however often it repeats. A user
 *  can take the terminal over, hand it back and take it over again inside
 *  one open peek window; this file does that three times and pins exactly
 *  one `info` naming `peekDriverKeyboard`, and nothing on the repeats.
 *
 *  The screen stand-in below is the real one's two behaviours that matter
 *  here: a real textarea that takes DOM focus, and a focus listener that
 *  reports it back on the same stack. Nothing else about xterm is needed. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import { createSignal, createStore, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import type { FleetTerminalStanding } from "../../palette/fleetTerminals";
import { Shown } from "../../ui/shown";
import { closePeek, openPeek } from "./usePeek";

const ID = "11111111-1111-4111-8111-111111111111" as TerminalId;
const HOST = "remote:nix@example";
const REF = `${HOST}/${ID}`;

interface Member {
  work: string;
  title: string;
  role: string;
  driver: "conductor" | "you" | "nobody";
}

/** THE ROOT, with the product's own store name: the membership projection the
 *  peek reads a terminal's driver off (`useWorks.ts`, `{ name: "membership"
 *  }`), so a leaf write here is reported as `membership.driver` exactly as the
 *  lane reports it. */
const [membership, setMembership] = createStore<Record<string, Member>>(
  {},
  { name: "membership" },
);

const live = (): FleetTerminalStanding => ({
  kind: "here",
  meta: {
    state: "active",
    foreground: null,
    agent: {
      kind: "claude-code",
      state: "thinking",
      summary: "writing the plan",
      taskProgress: null,
    },
  } as never,
});
const [standing] = createSignal<FleetTerminalStanding>(live());

vi.mock("./PeekTerminal", () => ({
  // THE SCREEN, as far as the keyboard is concerned: a real textarea that
  // takes DOM focus, a handle whose `focus()` focuses it (the real one calls
  // `terminal.focus()`), and the focus listeners `onReady` installs.
  default: (props: {
    onFocus: (focused: boolean) => void;
    onHandle: (handle: {
      focus: () => void;
      blur: () => void;
      held: () => boolean;
    }) => void;
  }) => {
    const textarea = (
      <textarea data-testid="peek-screen-textarea" />
    ) as HTMLTextAreaElement;
    textarea.addEventListener("focus", () => props.onFocus(true));
    textarea.addEventListener("blur", () => props.onFocus(false));
    props.onHandle({
      focus: () => textarea.focus(),
      blur: () => textarea.blur(),
      held: () => false,
    });
    return <div data-testid="peek-screen">{textarea}</div>;
  },
}));
vi.mock("../../palette/fleetTerminals", () => ({
  fleetTerminalStanding: () => standing(),
}));
vi.mock("../useOpenTile", () => ({ useOpenTile: () => () => {} }));

vi.mock("../../useMobile", () => ({
  layoutMode: () => "desktop",
  isTouch: () => false,
}));
vi.mock("../useWorks", () => ({
  useWorkMembers: () => () => new Map(),
  // The product hands the peek a Map whose VALUES are the projection's rows,
  // so `membership().get(ref)?.driver` is a store-leaf read.
  useMembership: () => () => new Map(Object.entries(membership)),
  useSeen: () => () => new Map(),
}));
vi.mock("../WorkLock", () => ({
  default: () => <div data-testid="work-lock-stub" />,
}));
vi.mock("../useConductor", () => ({
  useConductor: () => ({ takeOver: () => {}, handBack: () => {} }),
}));
vi.mock("../personInput", () => ({
  // The keyboard is allowed at this terminal, so the foot's `typing()` turns
  // on `focused()` alone — the leaf the relay writes.
  inputAllowedAt: () => true,
  personInputAt: () => false,
}));
vi.mock("../memberNames", () => ({
  useMemberName: () => (ref: string) => `name:${ref}`,
}));
vi.mock("../../ui/ModalDialog", () => ({
  default: (props: { open: boolean; children: unknown }) => (
    <div data-open={props.open ? "" : undefined}>{props.children as never}</div>
  ),
}));
vi.mock("@corvu-next/dialog", () => ({
  default: {
    Content: (props: Record<string, unknown>) => <div {...props} />,
  },
}));

import TerminalPeek from "./TerminalPeek";

// The window the real `createWindowSize` reads, seeded before the peek is
// rendered: 1440×900.
window.innerWidth = 1440;
window.innerHeight = 900;

const [shown] = createSignal(true);
const disposers: Array<() => void> = [];

const mount = () => {
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <Shown value={shown}>
        <TerminalPeek />
      </Shown>
    ),
    root,
  );
  disposers.push(() => {
    dispose();
    root.remove();
  });
};

const foot = () =>
  document.querySelector('[data-testid="peek-foot"]')?.textContent ?? null;
const screenTextarea = () =>
  document.querySelector('[data-testid="peek-screen-textarea"]');

/** The drain, as `[severity] CODE relay → victim`: every event, advisories
 *  included. */
const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map((event) =>
    event.code === "EFFECT_RELAY_TEAR"
      ? `[${event.severity}] ${event.code} ${String(event.data?.relay)} wrote ${String(event.data?.wrote)}, tearing ${String(event.data?.victim)}`
      : `[${event.severity}] ${event.code} ${event.message}`,
  );

/** The REAL reader's runs, keyed the way Solid names it: the foot's text is
 *  the one place `driver` and `focused` are folded together. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});

const setDriver = (driver: Member["driver"]) => {
  setMembership((all) => {
    const row = all[REF];
    if (row) row.driver = driver;
  });
  flush();
};

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  closePeek();
  setMembership((all) => {
    for (const key of Object.keys(all)) delete all[key];
  });
});

it("hands the keyboard over three times with no reader left torn", () => {
  setMembership((all) => {
    all[REF] = {
      work: "w",
      title: "w",
      role: "planner",
      driver: "conductor",
    };
  });
  openPeek({ host: HOST, id: ID });
  mount();
  flush();
  expect(foot()).toContain("Read-only while the Conductor drives it");
  // Everything up to the first hand-over is this fixture's setup, not its
  // subject.
  takeSolidDiagnostics();
  const drains: string[][] = [];
  const footRuns: number[] = [];
  let seen = runs.get("p.children") ?? 0;

  for (let round = 0; round < 3; round += 1) {
    // THE TAKE-OVER: one write of the driver.
    setDriver("you");
    // The screen took the keyboard, and the foot states the settled pair —
    // driving AND typing.
    expect(document.activeElement).toBe(screenTextarea());
    expect(foot()).toBe(
      `You’re driving: keys go to name:${REF}, Esc included. Close with × or a click outside.`,
    );

    // THE HAND BACK: you stop typing — a press on the foot, which the window
    // wires to `blurTerminal`, so the screen gives the keyboard up exactly as
    // it does when you click out of it to read back — and the conductor takes
    // the terminal again.
    document
      .querySelector('[data-testid="peek-foot"]')
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    flush();
    expect(document.activeElement).not.toBe(screenTextarea());
    setDriver("conductor");
    expect(foot()).toContain("Read-only while the Conductor drives it");
    drains.push([...findings()]);
    const now = runs.get("p.children") ?? 0;
    footRuns.push(now - seen);
    seen = now;
  }

  // The drain, round by round: the DOM act's one advisory on the first
  // hand-over, naming the effect that makes it, and silence afterwards. The
  // foot's second frame per hand-over is that advisory's whole content —
  // the cost of focusing a screen that answers synchronously.
  expect(drains[0]).toEqual([
    "[info] EFFECT_RELAY_TEAR peekDriverKeyboard wrote focused, tearing p.children",
  ]);
  expect(drains.slice(1)).toEqual([[], []]);
  // THE FOOT'S RUNS, round by round: the take-over, the focus the screen
  // answers it with, the blur and the hand back — four frames for a round's
  // four facts, the second of them the advisory above.
  expect(footRuns).toEqual([4, 4, 4]);
});

// @vitest-environment happy-dom
/**
 * A WRITE THAT ASKS THE PALETTE FOR WHAT IT ALREADY HOLDS.
 *
 * The highlight and the query are each one composite state — the scope the
 * highlight belongs to beside its index, the two reset edges beside the
 * typed text — published through a memo. Master held a plain number and a
 * plain string, and a plain signal drops a write equal to what it holds; a
 * composite whose setter mints a state object per write does not, so a
 * gesture that asks for the row already highlighted (`ArrowUp` on the first
 * row) or clears a query that is already clear (a drill-in from an untyped
 * palette) woke the published memo with the value it had just given out.
 * Nothing downstream moved — both memos cut the value off — but that is the
 * shape review 64 found behind the CI red: a child handed a value, reporting
 * it back, writes the state it was reading.
 *
 * So each case counts the engine's own `rerun` records for the published
 * memo across the gesture, beside what the palette shows and an empty
 * diagnostics drain.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import { installComputedAnimationName } from "@kolu/solid-test-setup/fakes";
import { afterEach, expect, it, vi } from "vitest";
import type { PaletteItem } from "./CommandPalette";

// Keep the palette's real list, its real rows and their real highlighting;
// replace the surrounding app services with inert surfaces (the same seam as
// `CommandPalette.highlight.test.tsx`).

vi.mock("./settings/useTips", () => ({
  useTips: () => ({ peekAmbientTipText: () => "" }),
}));
/** The canvas's active tile, which a case can move under an open palette. */
const activeTile = vi.hoisted(() => ({
  // Filled in below, once solid-js is importable.
  read: undefined as unknown as () => string | null,
  move: undefined as unknown as (id: string | null) => void,
}));
vi.mock("./useViewState", () => ({
  useViewState: () => ({ activeId: () => activeTile.read() }),
}));
vi.mock("./wire", () => ({
  encActiveHost: () => "local",
  activeHost: () => ({ kind: "local" }),
  padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
}));
vi.mock("./host/useHostKaval", () => ({
  useHostKavalChain: () => () => ({ kind: "serving" }),
}));
vi.mock("./attention/useAttentionFacts", () => ({
  useAttentionFacts: () => ({
    attentionOf: () => ({ klass: "idle" as const, live: false }),
  }),
}));
vi.mock("./palette/CreateIdentityPreview", () => ({ default: () => null }));
// Imported after the mocks above so the palette's module graph is built
// against them — a static import would be hoisted ahead of them.
// The real dialog's presence gate reads `animation-name` to tell a running
// exit animation from none; happy-dom computes the empty string for it.
installComputedAnimationName();

{
  const [read, move] = createSignal<string | null>(null);
  Object.assign(activeTile, { read, move });
}

const { default: CommandPalette } = await import("./CommandPalette");

/** HOW MANY TIMES A NAMED MEMO HAS RUN — the engine's own `rerun` record,
 *  the census `palette/workActions.wideDeps.test.ts` takes of `create`.
 *  Subscribed at module load, so no run is missed. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});
const ranFor = (name: string): number => runs.get(name) ?? 0;

/** Runs of every palette ROW's attribute effect — the one that sets
 *  `aria-selected`, the row's name, its class and its style. The compiler
 *  names an attribute effect after the attributes it sets, so the rows' is
 *  the one whose name leads with `div.aria-selected`. */
const rowAttributeRuns = (): number =>
  [...runs].reduce(
    (sum, [name, count]) =>
      name.startsWith("div.aria-selected") ? sum + count : sum,
    0,
  );

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

const options = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="option"]'),
];

/** The names on screen, in order, and which one is highlighted. */
const shownRows = (): ReadonlyArray<string> =>
  options().map((el) => el.getAttribute("data-palette-name") ?? "");
const highlighted = (): string | undefined =>
  options()
    .find((el) => el.getAttribute("aria-selected") === "true")
    ?.getAttribute("data-palette-name") ?? undefined;

const open = (commands: PaletteItem[]): void => {
  const [tree] = createSignal(commands);
  dispose = render(
    () => (
      <CommandPalette commands={tree} open={true} onOpenChange={() => {}} />
    ),
    document.body,
  );
  flush();
};

/** A key, as the palette hears it: its handler is a capture listener on the
 *  window, ahead of the terminal's own. */
const press = (key: string): void => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  flush();
};

const ROWS: PaletteItem[] = [
  { kind: "action", name: "first row", onSelect: () => {} },
  { kind: "action", name: "second row", onSelect: () => {} },
  { kind: "action", name: "third row", onSelect: () => {} },
];

it("wakes no reader when a key asks for the row already highlighted", () => {
  open(ROWS);
  expect(highlighted(), "the palette opens on its first row").toBe("first row");
  findings();

  const before = ranFor("paletteSelectedIndex");
  // `ArrowUp` on the FIRST row: the index is clamped at 0, which is the
  // index the highlight already holds.
  press("ArrowUp");

  expect(ranFor("paletteSelectedIndex") - before, "the index's memo").toBe(0);
  expect(highlighted(), "the same row is still highlighted").toBe("first row");
  expect(shownRows(), "the same rows are shown").toEqual([
    "first row",
    "second row",
    "third row",
  ]);
  expect(findings(), "the equal highlight write").toEqual([]);
});

it("wakes no reader when a drill-in clears a query that is already clear", () => {
  open([
    ...ROWS,
    {
      kind: "group",
      name: "a group",
      children: [
        { kind: "action", name: "child one", onSelect: () => {} },
        { kind: "action", name: "child two", onSelect: () => {} },
      ],
    },
  ]);
  const field = document.querySelector("input");
  if (!field) throw new Error("the palette rendered no search input");
  expect(field.value, "nothing is typed yet").toBe("");
  findings();

  const before = ranFor("paletteQuery");
  // A drill-in clears the filter it is leaving — and there is nothing to
  // clear, so the query is handed the empty text it already holds.
  const group = options().find(
    (el) => el.getAttribute("data-palette-name") === "a group",
  );
  if (!group) throw new Error("the palette drew no group row");
  group.click();
  flush();

  expect(ranFor("paletteQuery") - before, "the query's memo").toBe(0);
  expect(field.value, "the field is still empty").toBe("");
  expect(shownRows(), "the group's children are shown").toEqual([
    "child one",
    "child two",
  ]);
  expect(findings(), "the equal query write").toEqual([]);
});

// THE ACTIVE TILE MOVES UNDER AN OPEN PALETTE THAT LISTS NO TERMINAL. Where
// the user is feeds the ranking (the Recent band leaves the active tile out),
// so the list is ranked again — and here comes out holding the same commands
// in the same order. The ranker hands back the commands it was given, so that
// is the same list, and nothing that reads the list has anything to do. Four
// such moves in a row with the list published afresh each time is Solid's
// `UNSTABLE_MEMO_OUTPUT`, which the e2e lane failed two kaval-restart
// scenarios on.
it("republishes no list when the active tile moves and the ranking comes out the same", () => {
  open(ROWS);
  findings();

  const before = {
    filtered: ranFor("filtered"),
    displayed: ranFor("displayed"),
  };
  for (const id of ["tile-1", "tile-2", "tile-3", "tile-4"]) {
    activeTile.move(id);
    flush();
  }

  // Ranked again each time — the move did reach the list —
  expect(ranFor("filtered") - before.filtered, "the ranking").toBe(4);
  // — and what reads the list was told nothing.
  expect(ranFor("displayed") - before.displayed, "the list's reader").toBe(0);
  expect(shownRows(), "the same rows are shown").toEqual([
    "first row",
    "second row",
    "third row",
  ]);
  expect(findings(), "four equal rankings in a row").toEqual([]);
  activeTile.move(null);
  flush();
});

// A KEY THAT CHANGES NOTHING ABOUT A ROW BUT ITS BOLD LETTERS. Every row
// still matches, holds the same command at the same place, and the same row
// leads — so the only thing a row has to do is grow its highlight by a
// letter. The list used to copy every command on every key to stamp an order
// on it, so no command kept its identity and every row re-ran whole: its
// attributes, its description, its kind tag, for a command that had not
// changed.
it("wakes no row's attributes when a key keeps its command, its place and its highlight", () => {
  open([
    { kind: "action", name: "term one", onSelect: () => {} },
    { kind: "action", name: "term two", onSelect: () => {} },
    { kind: "action", name: "term three", onSelect: () => {} },
  ]);
  const field = document.querySelector("input");
  if (!field) throw new Error("the palette rendered no search input");
  const type = (text: string): void => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
  };
  const boldIn = (name: string): string | undefined =>
    options()
      .find((el) => el.getAttribute("data-palette-name") === name)
      ?.querySelector("b")?.textContent ?? undefined;

  type("t");
  expect(shownRows()).toEqual(["term one", "term two", "term three"]);
  expect(highlighted()).toBe("term one");
  expect(boldIn("term two")).toBe("t");
  findings();

  const before = rowAttributeRuns();
  type("te");

  expect(rowAttributeRuns() - before, "the rows' attribute effects").toBe(0);
  expect(shownRows(), "the same rows are shown").toEqual([
    "term one",
    "term two",
    "term three",
  ]);
  expect(highlighted(), "the same row is still highlighted").toBe("term one");
  // What the key DID change is drawn: the bold run grew by a letter.
  expect(boldIn("term two")).toBe("te");

  // And a key that DOES move a row reaches its attributes: the one row left
  // is now the first and the highlighted one. (This is also what shows the
  // count above is of effects that exist under this name.)
  type("tw");
  expect(shownRows()).toEqual(["term two"]);
  expect(highlighted()).toBe("term two");
  expect(
    rowAttributeRuns() - before,
    "the surviving row's attribute effect",
  ).toBeGreaterThan(0);
  expect(findings(), "typing one more matching letter").toEqual([]);
});

// A ROW WHOSE COMMAND IS BUILT AGAIN, THE SAME. A value input's choices come
// from a function, so every refresh of the command tree builds them anew: new
// objects carrying the same fields. That is the same command to the row that
// draws it. Four such refreshes in a row with the command handed to the row
// as a new one each time is Solid's `UNSTABLE_MEMO_OUTPUT`, which the e2e
// lane failed the worktree-name scenario on.
it("wakes no row when a refresh rebuilds its command with the same fields", () => {
  const worktree: PaletteItem = {
    kind: "value",
    name: "new worktree",
    prefill: () => "",
    onSubmit: () => {},
    children: () => [
      { kind: "label", name: "from main" },
      { kind: "label", name: "from here" },
    ],
  };
  // Each refresh is a tree that DID change — another command beside the
  // input — so the tree itself is never an equal republish.
  const refreshed = (tick: number): PaletteItem[] => [
    worktree,
    { kind: "action", name: `elsewhere ${tick}`, onSelect: () => {} },
  ];
  const [tree, setTree] = createSignal(refreshed(0));
  dispose = render(
    () => (
      <CommandPalette commands={tree} open={true} onOpenChange={() => {}} />
    ),
    document.body,
  );
  flush();
  const input = options().find(
    (el) => el.getAttribute("data-palette-name") === "new worktree",
  );
  if (!input) throw new Error("the palette drew no value-input row");
  input.click();
  flush();
  expect(shownRows(), "the input's choices").toEqual([
    "from main",
    "from here",
  ]);
  findings();

  const before = rowAttributeRuns();
  const entryReaders = ranFor("cmd") + ranFor("index");
  for (let tick = 1; tick <= 4; tick++) {
    setTree(refreshed(tick));
    flush();
  }

  expect(rowAttributeRuns() - before, "the rows' attribute effects").toBe(0);
  // And the row's ENTRY was handed on to nobody: the one answer to "is this
  // the same command" is given where the entry is narrowed, so what reads
  // the entry (the row's command and its place) is never asked.
  expect(
    ranFor("cmd") + ranFor("index") - entryReaders,
    "the readers of the rows' entries",
  ).toBe(0);
  expect(shownRows(), "the same choices are shown").toEqual([
    "from main",
    "from here",
  ]);
  expect(highlighted(), "the same choice is highlighted").toBe("from main");
  expect(findings(), "four equal rebuilds in a row").toEqual([]);
});

it("wakes no reader when a second mouse move re-arms hover", () => {
  open(ROWS);
  const list = document.querySelector<HTMLElement>(".overflow-y-auto");
  if (!list) throw new Error("the palette drew no list container");
  const move = (x: number, y: number): void => {
    list.dispatchEvent(
      new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }),
    );
    flush();
  };
  // The first move only seeds the gate; the second is the real delta that
  // arms hover, so the flag is already true before the third.
  move(10, 10);
  move(20, 20);
  expect(highlighted(), "the keyboard row still leads").toBe("first row");
  findings();

  const before = ranFor("paletteMouseActive");
  move(30, 30);

  expect(ranFor("paletteMouseActive") - before, "the flag's memo").toBe(0);
  expect(highlighted(), "the same row is still highlighted").toBe("first row");
  expect(shownRows(), "the same rows are shown").toEqual([
    "first row",
    "second row",
    "third row",
  ]);
  expect(findings(), "the equal hover write").toEqual([]);
});

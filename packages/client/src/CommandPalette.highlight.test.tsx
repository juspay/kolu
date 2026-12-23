// @vitest-environment happy-dom
/** A TYPED PALETTE HIGHLIGHTS EVERY BUILT ROW, AND NO ROW READS THE QUERY.
 *
 *  The split of a headline against the query is computed where the list is
 *  built, one tokenization for the whole list, and handed to each row as
 *  data. A row that split its own headline would be one more subscriber on
 *  the query per row built, all woken by a single keystroke.
 *
 *  Both halves are asserted here. What a row paints: its name, with the typed
 *  letter bold inside it. And who reads the query: the engine's `rerun`
 *  record names the direct cause of every re-run, so the scopes a keystroke
 *  re-ran BECAUSE the query changed are counted, for a list laid out short
 *  and for the same list laid out tall. The tall one builds more rows; the
 *  count is the same.
 *
 *  The palette builds only the rows near its view (`palette/paletteWindow.ts`),
 *  so "every row" below is every row it built for a 300-match list: the top
 *  of the list, in order. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import {
  installComputedAnimationName,
  installResizeObserver,
} from "@kolu/solid-test-setup/fakes";
import { afterEach, expect, it, vi } from "vitest";
import type { PaletteItem } from "./CommandPalette";
import { layOutPaletteList } from "./palette/paletteListLayout.testlib";
import { PALETTE_SCROLL_AHEAD } from "./palette/paletteWindow";

// Keep the palette's real list, its real rows and their real highlighting;
// replace the surrounding app services with inert surfaces.

vi.mock("./settings/useTips", () => ({
  useTips: () => ({ peekAmbientTipText: () => "" }),
}));
vi.mock("./useViewState", () => ({
  useViewState: () => ({ activeId: () => null }),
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
const layout = installResizeObserver();

const { default: CommandPalette } = await import("./CommandPalette");

const ROWS = 300;

/** Names with exactly one `w`, so one keystroke highlights one segment in
 *  every row and the split is trivially readable. */
const label = (i: number): string => `row-${String(i).padStart(3, "0")}`;

const tree = (): PaletteItem[] =>
  Array.from({ length: ROWS }, (_, i) => ({
    kind: "action" as const,
    name: label(i),
    onSelect: () => {},
  }));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

const headlines = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="palette-branch"]'),
];

/** The name of the palette's query, as the engine reports a cause
 *  (`paletteQuery` in `CommandPalette.tsx`). */
const QUERY = "paletteQuery";

/** The re-runs whose DIRECT cause is the query, by scope name. Subscribed at
 *  module load, so no run is missed; a case empties it before its keystroke. */
const queryReaders: string[] = [];
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  if (event.causes.some((cause) => cause.name === QUERY))
    queryReaders.push(`${event.nodeKind} ${event.nodeName}`);
});

/** An open palette of {@link ROWS} commands laid out `height` px tall, typed
 *  one `w` into. Answers what was built before the key (how many rows, and
 *  how many bold runs the first one held), the built rows' headlines after
 *  it, and the scopes the key re-ran because the query changed. */
function typeOneLetter(height: number): {
  before: { rows: number; firstRowBold: number | undefined };
  painted: HTMLElement[];
  readers: string[];
} {
  const [commands] = createSignal(tree());
  dispose = render(
    () => (
      <CommandPalette commands={commands} open={true} onOpenChange={() => {}} />
    ),
    document.body,
  );
  flush();
  layOutPaletteList(layout, height);
  const before = {
    rows: headlines().length,
    firstRowBold: headlines()[0]?.querySelectorAll("b").length,
  };

  const input = document.querySelector("input");
  if (!input) throw new Error("the palette rendered no search input");
  queryReaders.length = 0;
  input.value = "w";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  return { before, painted: headlines(), readers: [...queryReaders].sort() };
}

it("highlights the built rows of 300 on one keystroke", () => {
  const { before, painted } = typeOneLetter(400);
  expect(before.rows).toBeGreaterThan(PALETTE_SCROLL_AHEAD);
  expect(before.rows).toBeLessThan(ROWS);
  expect(before.firstRowBold).toBe(0);

  // Every built row paints its name, with the one `w` bold inside it. The
  // key matched all 300, so the rows built are again the top of the list (a
  // search adds a section header above them, which takes one row's place in
  // the window).
  expect(painted.length).toBeGreaterThan(PALETTE_SCROLL_AHEAD);
  expect(painted.length).toBeLessThan(ROWS);
  expect(painted.map((el) => el.textContent)).toEqual(
    Array.from({ length: painted.length }, (_, i) => label(i)),
  );
  expect(
    painted.map((el) =>
      [...el.querySelectorAll("b")].map((b) => b.textContent),
    ),
  ).toEqual(Array.from({ length: painted.length }, () => ["w"]));
  expect(takeSolidDiagnostics().map((e) => `${e.code} ${e.message}`)).toEqual(
    [],
  );
});

it("re-runs the same scopes for the query however many rows are built", () => {
  const short = typeOneLetter(200);
  dispose?.();
  document.body.replaceChildren();
  const tall = typeOneLetter(600);

  // The tall list builds more rows, and every one of them is highlighted.
  expect(tall.painted.length).toBeGreaterThan(short.painted.length + 8);
  expect(tall.painted.every((el) => el.querySelector("b") !== null)).toBe(true);
  // What re-ran because the query changed is the same list of scopes: the
  // palette's own, and no row among them.
  expect(short.readers.length).toBeGreaterThan(0);
  expect(tall.readers).toEqual(short.readers);
  expect(takeSolidDiagnostics().map((e) => `${e.code} ${e.message}`)).toEqual(
    [],
  );
});

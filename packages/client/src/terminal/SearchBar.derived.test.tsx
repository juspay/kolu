// @vitest-environment happy-dom
/**
 * THE RESULT LABEL IS A DERIVATION OF THE OPENING, not state an effect resets
 * behind it.
 *
 * The counts belong to one addon and one open. When either moves the label
 * must say "nothing found yet" in the SAME pass the move is painted in — an
 * effect that writes the reset afterwards makes the bar's first frame the
 * dead session's numbers and the correction a second run of the same reader.
 * The addon's own result events are the only other writer, and they are
 * written where the cause is: xterm's callback.
 *
 * The reader counted is the real one — the `<span class="…tabular-nums">`
 * that shows the label, through the engine's own `create`/`rerun` records.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import type {
  ISearchOptions,
  ISearchResultChangeEvent,
  SearchAddon,
} from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { createSignal, flush, OBSERVE } from "solid-js";
import { afterEach, expect, it } from "vitest";
import SearchBar from "./SearchBar";

/** The label span's reader, counted over both of the engine's records: a
 *  remount CREATES the node, a write to the counts RERUNS it, and the bar
 *  owes one of the two per change. */
let labelPasses = 0;
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  if (event.nodeName === "span.children") labelPasses += 1;
});
OBSERVE.records.subscribe("create", (event) => {
  if (event.nodeName === "span.children") labelPasses += 1;
});

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

type FakeAddon = {
  addon: SearchAddon;
  emit: (event: ISearchResultChangeEvent) => void;
  cleared: () => number;
};

function fakeAddon(): FakeAddon {
  const listeners = new Set<(event: ISearchResultChangeEvent) => unknown>();
  let cleared = 0;
  const addon: SearchAddon = {
    activate: (_terminal: Terminal) => {},
    dispose: () => {},
    findNext: (_term: string, _options?: ISearchOptions) => true,
    findPrevious: (_term: string, _options?: ISearchOptions) => true,
    clearDecorations: () => {
      cleared += 1;
    },
    clearActiveDecoration: () => {},
    onDidChangeResults: (
      listener: (event: ISearchResultChangeEvent) => unknown,
    ) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  return {
    addon,
    emit: (event) => {
      for (const listener of [...listeners]) listener(event);
    },
    cleared: () => cleared,
  };
}

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host?.remove();
  host = undefined;
});

const label = (): string =>
  host?.querySelector("[class*='tabular-nums']")?.textContent ?? "(no bar)";

it("resets the label with its opening, in one pass of the label's reader", () => {
  const first = fakeAddon();
  const second = fakeAddon();
  const [addon, setAddon] = createSignal<SearchAddon>(first.addon);
  const [open, setOpen] = createSignal(true);
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => <SearchBar searchAddon={addon()} open={open()} onClose={() => {}} />,
    host,
  );
  flush();

  const input = host.querySelector("input");
  if (!input) throw new Error("the open bar has no input");
  input.value = "needle";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  first.emit({ resultIndex: 0, resultCount: 2 });
  flush();
  expect(label(), "the addon's own count").toBe("1 / 2");

  setOpen(false);
  flush();
  // xterm's search is not cancelled by the overlay going away, so a result
  // event lands on a closed bar.
  first.emit({ resultIndex: 7, resultCount: 9 });
  flush();
  findings();

  // CHANGE 1 — the bar reopens. The previous session's numbers are not the
  // live addon's answer, and must never be painted.
  labelPasses = 0;
  setOpen(true);
  flush();
  expect(labelPasses, "the label's reader, for the reopening").toBe(1);
  expect(label(), "a reopened bar has found nothing yet").toBe("No results");
  expect(findings(), "the reopening").toEqual([]);

  // CHANGE 2 — xterm rebuilt under the open bar: a new addon, and the old
  // one's matches are not this one's.
  first.emit({ resultIndex: 0, resultCount: 2 });
  flush();
  expect(label(), "the live addon speaks again").toBe("1 / 2");
  findings();
  labelPasses = 0;
  setAddon(() => second.addon);
  flush();
  expect(labelPasses, "the label's reader, for the addon swap").toBe(1);
  expect(label(), "the replaced xterm's count is gone").toBe("No results");
  expect(second.cleared(), "the new addon's overlay was cleared").toBe(1);
  expect(findings(), "the addon swap").toEqual([]);

  // CHANGE 3 — the new addon reports: one write of the counts, one pass.
  labelPasses = 0;
  second.emit({ resultIndex: 1, resultCount: 5 });
  flush();
  expect(labelPasses, "the label's reader, for the result event").toBe(1);
  expect(label(), "the new addon's count").toBe("2 / 5");
  expect(findings(), "the result event").toEqual([]);
});

it("focuses the input its opening mounted, and lets go of it on the close", () => {
  const only = fakeAddon();
  const [open, setOpen] = createSignal(false);
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <SearchBar searchAddon={only.addon} open={open()} onClose={() => {}} />
    ),
    host,
  );
  flush();
  findings();

  setOpen(true);
  flush();
  const first = host.querySelector("input");
  expect(first, "the open bar has an input").not.toBeNull();
  expect(
    document.activeElement,
    "the opening's own flush put the keyboard in the bar",
  ).toBe(first);

  setOpen(false);
  flush();
  expect(host.querySelector("input"), "the closed bar has none").toBeNull();
  expect(
    document.activeElement,
    "the bar let go of the keyboard with its input",
  ).toBe(document.body);

  // The ref the bar now holds is the LIVE input's, not the detached one's.
  setOpen(true);
  flush();
  const second = host.querySelector("input");
  expect(second, "the reopened bar has a new input").not.toBe(first);
  expect(document.activeElement, "and the keyboard is in that one").toBe(
    second,
  );
  expect(findings(), "three openings").toEqual([]);
});

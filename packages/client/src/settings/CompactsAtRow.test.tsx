// @vitest-environment happy-dom
/**
 * THE CUSTOM COMPACTION FIELD, as Solid 2 asks an editable input to be
 * written.
 *
 * Two facts about it:
 *  - SPELL-CHECKING OFF stays off. `spellcheck` is an ENUMERATED attribute,
 *    not a boolean one: the word `"false"` turns the browser's checker off,
 *    and a MISSING attribute means "inherit". Solid 2 removes an attribute
 *    given `false`, so the word has to be written.
 *  - TYPING SURVIVES a re-run of the binding. `value={…}` writes the DOM
 *    property every time the binding re-runs, without comparing it with what
 *    is in the box, so a field bound straight to the stored value loses the
 *    half-typed entry the moment anything else in the template moves
 *    (`UNCOMMITTED_INPUT_OVERWRITTEN`). The edit lives in a draft signal
 *    written `onInput`, and the stored value seeds it.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";

const prefs = vi.hoisted(() => ({
  // A saved count that is neither the default nor the model limit: the row
  // reads itself as "custom", so the typed field is on screen.
  read: (() => ({ conductorCompactsAt: 120_000 })) as () => {
    conductorCompactsAt: number;
  },
}));

vi.mock("../wire", () => ({
  preferences: () => prefs.read(),
  updatePreferences: () => {},
}));

import CompactsAtRow from "./CompactsAtRow";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

function mount(): HTMLInputElement {
  const host = document.createElement("div");
  dispose = render(() => <CompactsAtRow />, host);
  const field = host.querySelector<HTMLInputElement>(
    '[data-testid="conductor-compacts-at-field"]',
  );
  if (field === null) throw new Error("no custom compaction field");
  return field;
}

/** Type into the field the way a person does: the box carries the text and
 *  the element raises `input`. */
function type(field: HTMLInputElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
}

it('writes spellcheck="false" on the custom compaction field', () => {
  expect(mount().getAttribute("spellcheck")).toBe("false");
});

it("keeps a half-typed entry while the preferences frame moves under it", () => {
  const [frame, setFrame] = createSignal({ conductorCompactsAt: 120_000 });
  prefs.read = frame;
  const field = mount();
  expect(field.value).toBe("120");
  expect(findings()).toEqual([]);

  type(field, "4");
  expect(field.value).toBe("4");

  // The preferences cell re-publishes — a new frame carrying the SAME
  // compaction point, as any other preference write makes.
  setFrame({ conductorCompactsAt: 120_000 });
  flush();
  expect(field.value).toBe("4");
  expect(findings()).toEqual([]);

  // A compaction point saved from somewhere else DOES re-seed the field:
  // the draft is derived from what is stored.
  setFrame({ conductorCompactsAt: 90_000 });
  flush();
  expect(field.value).toBe("90");
  expect(findings()).toEqual([]);
});

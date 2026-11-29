// @vitest-environment happy-dom
/** THE BOX OPENS ON THE INTENT, IN THE PASS IT OPENS IN.
 *
 *  The draft is a derivation of the opening: while the box is closed it is
 *  the intent as it stands, and the moment it opens that reading becomes the
 *  person's. Seeded by an effect instead, the first pass paints the PREVIOUS
 *  draft (empty, on a first open) and the seed lands behind it — two passes
 *  of the editor's own reader for one opening, and the preview under the box
 *  rebuilt twice.
 *
 *  The reader counted is the real one: the Markdown preview `MarkdownField`
 *  draws from the draft, through the DOM it writes. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import IntentEditorDialog from "./IntentEditorDialog";

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;
const watcher = new MutationObserver(() => {});
afterEach(() => {
  watcher.disconnect();
  dispose?.();
  dispose = undefined;
  host?.remove();
  host = undefined;
});

const textarea = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    '[data-testid="intent-editor-textarea"]',
  );
const preview = (): string =>
  document
    .querySelector('[data-testid="intent-editor-preview"]')
    ?.textContent?.trim() ?? "(no box)";

/** How many times since the last call the preview was PUT ON SCREEN with
 *  something in it — the whole box arriving counts once, and every later
 *  draft the preview is redrawn from counts once more. Removals are not
 *  counted: the Markdown appliance replaces its subtree, so one redraw is
 *  one removal and one insertion. */
const previewWrites = (): number =>
  watcher.takeRecords().filter((record) => {
    if (record.addedNodes.length === 0) return false;
    const target =
      record.target instanceof Element
        ? record.target
        : record.target.parentElement;
    if (target?.closest('[data-testid="intent-editor-preview"]') != null)
      return true;
    return [...record.addedNodes].some(
      (node) =>
        node instanceof Element &&
        node.querySelector('[data-testid="intent-editor-preview"]') != null,
    );
  }).length;

const type = (text: string): void => {
  const box = textarea();
  if (!box) throw new Error("the open box has no textarea");
  box.value = text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};

it("opens on the intent as it stands, in one pass of its own reader", () => {
  const [open, setOpen] = createSignal(false);
  const [value, setValue] = createSignal("first intent");
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <IntentEditorDialog
        open={open()}
        title="Intent"
        value={value()}
        onOpenChange={setOpen}
        onSave={() => {}}
      />
    ),
    host,
  );
  flush();
  findings();
  watcher.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  // CHANGE 1 — the box opens on a terminal whose intent is already written.
  setOpen(true);
  flush();
  expect(previewWrites(), "the preview, for the opening").toBe(1);
  expect(textarea()?.value, "the box opens on the intent").toBe(
    "first intent",
  );
  expect(preview(), "and so does the preview under it").toBe("first intent");
  expect(findings(), "the opening").toEqual([]);

  // CHANGE 2 — the stored intent moves under an open box: what the person is
  // looking at is theirs, and nothing touches it.
  setValue("someone else's words");
  flush();
  expect(previewWrites(), "nothing was redrawn").toBe(0);
  expect(textarea()?.value, "their box is untouched").toBe("first intent");
  expect(findings(), "the stored intent moving").toEqual([]);

  // CHANGE 3 — they type; one pass, their words.
  type("their own words");
  expect(previewWrites(), "the preview, for the keystroke").toBe(1);
  expect(preview(), "their words").toBe("their own words");
  expect(findings(), "typing").toEqual([]);

  // CHANGE 4 — closed and opened again: the box lets go of the draft they
  // abandoned on the CLOSE, so by the time it is on screen again it already
  // shows the intent as it stands. The opening itself redraws nothing.
  setOpen(false);
  flush();
  expect(previewWrites(), "the close takes the intent back").toBe(1);
  setOpen(true);
  flush();
  expect(previewWrites(), "and the opening has nothing to correct").toBe(0);
  expect(textarea()?.value, "the intent as it stands").toBe(
    "someone else's words",
  );
  expect(preview(), "and the preview says the same").toBe(
    "someone else's words",
  );
  expect(findings(), "the second opening").toEqual([]);
});

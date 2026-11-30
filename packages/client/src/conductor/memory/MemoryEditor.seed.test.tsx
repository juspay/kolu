// @vitest-environment happy-dom
/** THE BOX OPENS ON THE MEMORY, IN THE PASS IT OPENS IN.
 *
 *  The three fields are derivations of what the box is pointed at: the
 *  memory's own words the moment it is opened on one, and the person's from
 *  then on. Seeded by an effect instead, the first pass paints the PREVIOUS
 *  memory's words (empty, on a first open) and the seed lands behind it —
 *  two passes of the editor's own reader for one opening.
 *
 *  A later frame of the record is the other half of the rule: kolu-server's
 *  store reconciles an entry IN PLACE, so its leaves move under a box that
 *  is already open, and what the person has typed must survive that. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { MemoryEntry } from "kolu-common/conductorMemory";
import { render } from "@solidjs/web";
import { createStore, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";

// The REAL `ModalDialog` and the REAL corvu dialog under it: the box's
// content is mounted by the open edge, which is the pass this file counts.
vi.mock("./useMemory", () => ({
  useMemory: () => ({
    save: async () => null,
    approve: async () => null,
  }),
}));

// Imported after the mocks above so the editor's module graph is built
// against them — a static import would be hoisted ahead of them.
const { default: MemoryEditor, editMemory } = await import("./MemoryEditor");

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
  editMemory({ kind: "add" });
  flush();
});

const field = (which: "title" | "about" | "body"): string =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[data-testid="memory-editor-${which}"]`,
  )?.value ?? "(no box)";

/** How many times since the last call the preview was drawn from a draft —
 *  the box arriving counts once, and every redraw of the body counts once
 *  more. Removals are not counted: the Markdown appliance replaces its
 *  subtree, so one redraw is one removal and one insertion. */
const previewWrites = (): number =>
  watcher.takeRecords().filter((record) => {
    if (record.addedNodes.length === 0) return false;
    const target =
      record.target instanceof Element
        ? record.target
        : record.target.parentElement;
    if (target?.closest('[data-testid="memory-editor-preview"]') != null)
      return true;
    return [...record.addedNodes].some(
      (node) =>
        node instanceof Element &&
        node.querySelector('[data-testid="memory-editor-preview"]') != null,
    );
  }).length;

const type = (which: "title" | "body", text: string): void => {
  const box = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[data-testid="memory-editor-${which}"]`,
  );
  if (!box) throw new Error(`the open box has no ${which}`);
  box.value = text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};

const ENTRY = (n: number): MemoryEntry => ({
  id: `m${n}`,
  title: `title ${n}`,
  about: null,
  body: `body ${n}`,
  by: "you",
  edited: false,
  at: "2026-11-03T10:00:00.000Z",
});

it("opens on the memory's own words, in one pass of its own reader", () => {
  // THE RECORD AS THE SERVER KEEPS IT: a store, reconciled in place, so a
  // later frame moves its leaves under whoever is reading them.
  const [kept, setKept] = createStore<MemoryEntry>(ENTRY(1));
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <MemoryEditor />, host);
  flush();
  findings();
  watcher.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  // CHANGE 1 — the box is pointed at a memory.
  editMemory({ kind: "entry", entry: kept });
  flush();
  expect(previewWrites(), "the preview, for the opening").toBe(1);
  expect(
    { title: field("title"), body: field("body") },
    "the box opens on the memory's own words",
  ).toEqual({ title: "title 1", body: "body 1" });
  expect(findings(), "the opening").toEqual([]);

  // CHANGE 2 — the person rewrites the body: one redraw, their words.
  type("body", "what I actually meant");
  expect(previewWrites(), "the preview, for the keystroke").toBe(1);
  expect(field("body"), "their words").toBe("what I actually meant");
  expect(findings(), "typing").toEqual([]);

  // CHANGE 3 — a later frame of the SAME record lands while they are typing.
  // The box is still pointed at the same thing, so nothing is taken back.
  setKept((draft: { body: string }) => {
    draft.body = "the server's newer words";
  });
  flush();
  expect(previewWrites(), "nothing was redrawn").toBe(0);
  expect(field("body"), "their words still stand").toBe(
    "what I actually meant",
  );
  expect(findings(), "the record's later frame").toEqual([]);

  // CHANGE 4 — the box is pointed at ANOTHER memory: its words, at once.
  editMemory({ kind: "entry", entry: ENTRY(2) });
  flush();
  expect(previewWrites(), "the preview, for the second opening").toBe(1);
  expect(
    { title: field("title"), body: field("body") },
    "the other memory's words",
  ).toEqual({ title: "title 2", body: "body 2" });
  expect(findings(), "the second opening").toEqual([]);
});

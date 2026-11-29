// @vitest-environment happy-dom
/** THE SURFACE A HOST ASSERTS IS THE ONE THE FIRST PASS PAINTS.
 *
 *  `FileView` keeps each mode alive once it has been shown (a Markdown
 *  re-parse is expensive), so the mode its FIRST pass resolves is not just
 *  what is drawn — it is which appliance gets built at all. A `mode` prop
 *  copied into the pick by an effect lands one pass late, so a mount whose
 *  host already names a surface builds the OTHER one and keeps it.
 *
 *  Everything here is the real component: the real toggle, the real
 *  keep-alive, and renderers that count their own mounts. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { FileView } from "@kolu/solid-fileview";
import type { FileViewMode } from "@kolu/solid-fileview";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";

type Note = { path: string; source: { content: string; truncated: boolean } };

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  host?.remove();
  host = undefined;
});

const pressed = (): string | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-testid^=fileview-toggle-]"),
  ]
    .find((el) => el.getAttribute("aria-pressed") === "true")
    ?.getAttribute("data-testid")
    ?.replace("fileview-toggle-", "");

const click = (which: "source" | "rendered"): void => {
  host
    ?.querySelector<HTMLButtonElement>(`[data-testid=fileview-toggle-${which}]`)
    ?.click();
  flush();
};

it("lands on the surface its host names, without building the other one", () => {
  const mounts = { source: 0, rendered: 0 };
  const source = {
    render: (read: () => Note) => {
      mounts.source += 1;
      return <pre data-source="">{read().source.content}</pre>;
    },
  };
  const rendered = [
    {
      match: () => true,
      render: (read: () => Note) => {
        mounts.rendered += 1;
        return <article>{read().source.content}</article>;
      },
    },
  ];
  const file: Note = {
    path: "note.md",
    source: { content: "words", truncated: false },
  };
  // The host names the surface BEFORE this view is built — a tray jump that
  // remounted it.
  const [mode, setMode] = createSignal<FileViewMode | null>("rendered");
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <FileView
        file={file}
        source={source}
        rendered={rendered}
        defaultMode="source"
        mode={mode()}
      />
    ),
    host,
  );
  flush();

  // CHANGE 1 — the mount itself.
  expect(pressed(), "the host's surface, from the first pass").toBe("rendered");
  expect(mounts, "and the source appliance was never built").toEqual({
    source: 0,
    rendered: 1,
  });
  expect(findings(), "the mount").toEqual([]);

  // CHANGE 2 — the person toggles away; their click wins over the assertion.
  click("source");
  expect(pressed(), "their pick").toBe("source");
  expect(mounts, "now the source appliance exists, built once").toEqual({
    source: 1,
    rendered: 1,
  });
  expect(findings(), "the toggle").toEqual([]);

  // CHANGE 3 — the host stops asserting: a null is a no-op, so the view
  // stays self-controlled on their pick rather than snapping back to
  // `defaultMode`.
  setMode(null);
  flush();
  expect(pressed(), "their pick stands").toBe("source");
  expect(mounts, "nothing was rebuilt").toEqual({ source: 1, rendered: 1 });
  expect(findings(), "the assertion being dropped").toEqual([]);

  // CHANGE 4 — the host asserts again: a fresh jump to the rendered form.
  setMode("rendered");
  flush();
  expect(pressed(), "the assertion moves the surface again").toBe("rendered");
  expect(mounts, "and still nothing was rebuilt").toEqual({
    source: 1,
    rendered: 1,
  });
  expect(findings(), "the second assertion").toEqual([]);
});

// @vitest-environment happy-dom
/** THE FOREGROUND ROW IS DRAWN ONCE AND REWRITTEN, not redrawn per pane.
 *
 *  The Inspector follows the focused pane, so going back and forth between two
 *  terminals hands it one record and then the other. Two terminals running the
 *  same program hold foreground records that are equal and distinct, so a row
 *  gated on the RECORD is handed a new-but-equal object on every switch: its
 *  children re-run for a value that did not change, and four such switches in
 *  a row are Solid's `UNSTABLE_MEMO_OUTPUT`. Gated on whether there IS a
 *  foreground process, the row stays, and its name and title are read where
 *  they are painted. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import { LOCAL_LOCATION } from "@kolu/padi-client/surface";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";

// The sections stand in: each owns its own subscriptions, and none of them is
// what this file is about.
vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({ getMetadata: () => undefined }),
}));
vi.mock("../wire", () => ({ activeHost: () => ({ kind: "local" }) }));
vi.mock("./AgentStatusCard", () => ({ default: () => null }));
vi.mock("./ComposeSection", () => ({ default: () => null }));
vi.mock("./KavalAttachSection", () => ({ default: () => null }));
vi.mock("./PortsSection", () => ({ default: () => null }));
vi.mock("./useOduLink", () => ({ useOduLink: () => ({}) }));
vi.mock("./WorkSection", () => ({
  default: () => null,
  paneSubject: () => null,
}));

import MetadataInspector from "./MetadataInspector";

type Foreground = Extract<TerminalMetadata, { state: "active" }>["foreground"];

/** One pane's record. Every other field is shared between the records a test
 *  builds, so the foreground is the only thing a switch changes. */
const SHARED = {
  state: "active",
  cwd: "/work/site",
  git: { kind: "unresolved" },
  location: LOCAL_LOCATION,
  pr: { kind: "absent" },
  agent: null,
  ports: { status: "unknown" },
  program: null,
  lastActivityAt: null,
  promptedAt: null,
} as const;
const pane = (foreground: Foreground): TerminalMetadata => ({
  ...SHARED,
  foreground,
});

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

it("keeps the foreground row across panes running the same program", () => {
  // Equal and distinct: what two terminals each running `vim` hold.
  const one = pane({ name: "vim", title: "notes.md", shell: false });
  const other = pane({ name: "vim", title: "notes.md", shell: false });
  const [meta, setMeta] = createSignal<TerminalMetadata>(one);
  const host = document.createElement("div");
  dispose = render(
    () => <MetadataInspector meta={meta()} terminalId={null} tileId={null} />,
    host,
  );
  flush();
  const row = () =>
    host.querySelector<HTMLElement>('[data-testid="inspector-foreground"]');
  const first = row();
  expect(first?.textContent).toBe("fg vim");
  expect(first?.title).toBe("notes.md");

  for (let turn = 0; turn < 5; turn++) {
    setMeta(turn % 2 === 0 ? other : one);
    flush();
    expect(row()).toBe(first);
    expect(row()?.textContent).toBe("fg vim");
  }

  // Another program in the same row: the words move, the row does not.
  setMeta(pane({ name: "htop", title: null, shell: false }));
  flush();
  expect(row()).toBe(first);
  expect(row()?.textContent).toBe("fg htop");
  expect(row()?.hasAttribute("title")).toBe(false);

  // No foreground process: no row.
  setMeta(pane(null));
  flush();
  expect(row()).toBeNull();

  expect(
    takeSolidDiagnostics().map((event) => `${event.code} ${event.message}`),
  ).toEqual([]);
});

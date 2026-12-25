/** The row's MODEL tag — line 2's trailing "on what", beside the status words'
 *  "doing what".
 *
 *  The facts the row is fed come from `dockRowFacts` in production, but what a
 *  consumer observes is what the row RENDERS, so this drives the component with
 *  the props a row is handed. Three promises are worth pinning, and they are the
 *  three ways this could silently be wrong: the name shows up at all; the words
 *  it sits beside still render next to it; and an agent that has not named a
 *  model draws nothing rather than an "unknown".
 *
 *  Both are PRESENCE checks, and deliberately so: happy-dom lays nothing out, so
 *  the geometry the tag defends — the words' `min-w-0 truncate` yielding before
 *  the tag's capped slot, so a long pinned id cannot squeeze them out — is not
 *  assertable here. That one is the class list's job on `DockRow.tsx`'s line 2,
 *  and the e2e scenario's is the rendered tag. */

import type { TerminalId } from "@kolu/terminal-vocab/schema";
import { render } from "@solidjs/web";
import { describe, expect, it } from "vitest";
import { DockRow, type DockRowProps } from "./DockRow.tsx";

/** A working agent row as the dock wires it. `surface="desktop"` only picks the
 *  text sizes; nothing here reads them. */
function rowProps(overrides: Partial<DockRowProps> = {}): DockRowProps {
  return {
    id: "t1" as TerminalId,
    surface: "desktop",
    pip: {
      variant: "working",
      glyph: "claude-code",
      motion: "spin",
      active: true,
      asking: false,
      bytesLive: true,
      shellLive: false,
      sleeping: false,
      alert: false,
      alertLabel: "Unread",
    },
    bucket: "working",
    agentState: "thinking",
    model: "claude-opus-4-6",
    label: "main",
    labelColor: "oklch(0.7 0.05 200)",
    renderLabel: (markdown) => markdown,
    subline: { text: "Running tools", reported: true },
    pr: null,
    recency: { mode: "hidden" },
    onSelect: () => {},
    ...overrides,
  };
}

function renderRow(props: DockRowProps) {
  const host = document.createElement("div");
  const dispose = render(() => <DockRow {...props} />, host);
  return { host, dispose };
}

const modelTag = (host: HTMLElement) => host.querySelector("[data-dock-model]");
const subline = (host: HTMLElement) =>
  host.querySelector("[data-dock-subline]")?.textContent;

describe("DockRow's model tag", () => {
  it("renders the model tag alongside the status words", () => {
    const { host, dispose } = renderRow(rowProps());
    try {
      expect(modelTag(host)?.textContent).toBe("claude-opus-4-6");
      // Both are on line 2: the tag did not replace the words.
      expect(subline(host)).toBe("Running tools");
    } finally {
      dispose();
    }
  });

  it("keeps the whole name reachable when the slot ellipsises", () => {
    // The tag caps its width so a long pinned id cannot push the words out, so
    // the full name has to survive somewhere: the tooltip is that somewhere.
    const { host, dispose } = renderRow(
      rowProps({ model: "claude-sonnet-4-5-20250929" }),
    );
    try {
      expect(modelTag(host)?.getAttribute("title")).toBe(
        "claude-sonnet-4-5-20250929",
      );
    } finally {
      dispose();
    }
  });

  it("draws nothing when the agent has not pinned a model", () => {
    const { host, dispose } = renderRow(
      rowProps({
        model: undefined,
        subline: { text: "Awaiting input", reported: true },
      }),
    );
    try {
      expect(modelTag(host)).toBeNull();
      expect(subline(host)).toBe("Awaiting input");
    } finally {
      dispose();
    }
  });
});

describe("DockRow's status words", () => {
  it("renders a program's line as text, never markup, and hooks it for the needs-you wash", () => {
    const { host, dispose } = renderRow(
      rowProps({
        model: undefined,
        subline: { text: "deploy · Failed · <b>boom</b>", reported: true },
      }),
    );
    try {
      const line = host.querySelector("[data-dock-subline]");
      expect(line?.textContent).toBe("deploy · Failed · <b>boom</b>");
      expect(line?.querySelector("b")).toBeNull();
    } finally {
      dispose();
    }
  });
});

describe("DockRow's tree contract", () => {
  const rowEl = (host: HTMLElement) =>
    host.querySelector("[data-dock-row]") as HTMLElement;

  it("stamps the nest, indents the row and draws its marker on a split's row", () => {
    const { host, dispose } = renderRow(
      rowProps({ parentId: "tile-1" as TerminalId, depth: 2 }),
    );
    try {
      expect(rowEl(host).getAttribute("data-parent-id")).toBe("tile-1");
      expect(rowEl(host).getAttribute("data-depth")).toBe("2");
      // The indent is the row's own left padding — the mechanism that steps the
      // indicator, the label AND line 2 in together (a subgrid row cannot: it
      // shares the section's lines). Depth 2 is one hop past the first.
      expect(rowEl(host).style.paddingLeft).toBe("calc(0.75rem + 2rem)");
      // The DOM keeps every entry a flat sibling, so the marker IS the tree.
      expect(rowEl(host).textContent).toContain("└");
      // …and the split still renders the whole row: words, model.
      expect(subline(host)).toBe("Running tools");
      expect(modelTag(host)?.textContent).toBe("claude-opus-4-6");
    } finally {
      dispose();
    }
  });

  it("leaves a top-level row unmarked and unindented", () => {
    const { host, dispose } = renderRow(rowProps());
    try {
      expect(rowEl(host).hasAttribute("data-depth")).toBe(false);
      expect(rowEl(host).hasAttribute("data-parent-id")).toBe(false);
      expect(rowEl(host).textContent).not.toContain("└");
      expect(rowEl(host).style.paddingLeft).toBe("");
      // …and it subgrids into the section rather than declaring its own tracks.
      expect(rowEl(host).className).toContain("grid-cols-subgrid");
    } finally {
      dispose();
    }
  });

  it("paints a label with no ink in the dock's quiet ink, not the inherited default", () => {
    // `labelColor: undefined` means "this row has no display identity of its
    // own" — a split whose tile has no display row yet. Inheriting gave it the
    // app's heaviest text colour, louder than the parent it hangs under.
    const { host, dispose } = renderRow(rowProps({ labelColor: undefined }));
    try {
      const label = host.querySelector(".dock-cards-row-label") as HTMLElement;
      expect(label.style.color).toBe("");
      expect(label.className).toContain("text-fg-2");
    } finally {
      dispose();
    }
  });
});

describe("DockRow's drag sockets", () => {
  const rowEl = (host: HTMLElement) =>
    host.querySelector("[data-dock-row]") as HTMLElement;
  const gripEl = (host: HTMLElement) =>
    host.querySelector("[data-testid='dock-row-grip']") as HTMLElement | null;

  it("renders no grip without a handle, and hands the wired one the grip", () => {
    // No handle = no grip in the DOM at all (touch rows, rows whose terminal
    // is not live) — not a hidden one. The package renders the grip itself,
    // so the consumer never spells the markup; the handle ref is how its drag
    // library learns which element to bind.
    const bare = renderRow(rowProps());
    try {
      expect(gripEl(bare.host)).toBeNull();
    } finally {
      bare.dispose();
    }

    let bound: HTMLElement | undefined;
    const wired = renderRow(
      rowProps({
        handle: (el) => {
          bound = el;
        },
      }),
    );
    try {
      const grip = gripEl(wired.host);
      expect(grip).not.toBeNull();
      expect(bound).toBe(grip);
      expect(grip?.getAttribute("aria-label")).toBe(
        "Drag to nest this terminal",
      );
    } finally {
      wired.dispose();
    }
  });

  it("stamps the drop verdict, and omits the attribute with no drop", () => {
    const over = renderRow(rowProps({ drop: "over" }));
    try {
      expect(rowEl(over.host).getAttribute("data-drop")).toBe("over");
    } finally {
      over.dispose();
    }

    const invalid = renderRow(rowProps({ drop: "invalid" }));
    try {
      expect(rowEl(invalid.host).getAttribute("data-drop")).toBe("invalid");
    } finally {
      invalid.dispose();
    }

    const neither = renderRow(rowProps());
    try {
      expect(rowEl(neither.host).hasAttribute("data-drop")).toBe(false);
    } finally {
      neither.dispose();
    }
  });
});

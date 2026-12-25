// @vitest-environment happy-dom

/** A TILE'S SPLIT DIVIDER, DRAGGED BY A REAL POINTER, three gestures over,
 *  with the WHOLE diagnostics drain asserted after each one.
 *
 *  This is the corvu path that could not be settled by reading the library:
 *  `@corvu-next/resizable` reports a drag from EFFECTS of its own — the
 *  layout it computes per move, and the collapse report a panel at its floor
 *  raises (`dist/index.jsx:888`, the effect that calls this tile's
 *  `handlePanelCollapse`). A write either of them made that tore a reader's
 *  frame would land in the drain below, and nothing may be in it.
 *
 *  WHAT A DRAG CAN AND CANNOT DO HERE. The tile hands corvu CONTROLLED sizes
 *  derived from the record, so corvu only moves as far as the tile persists.
 *  `handleSizesChange` refuses a share of 2% or less, which is what a drag to
 *  the very bottom reports (`[1, 0]`) — so the floor of a drag is the last
 *  share above that epsilon, and the panel's size never reaches corvu's
 *  `collapsedSize`. A pointer drag therefore moves the divider and never
 *  collapses the split: the shut gesture is the tab strip's own button, the
 *  second case below, which is also where corvu's collapse effect actually
 *  reports into this tile.
 *
 *  Everything between the pointer and the record is real: the resizable root
 *  and its handle, the split store, `useSubPanel`'s writers. Only the WIRE is
 *  a double — and it persists what it is handed, so what a gesture writes is
 *  what the next read gives back. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { ITheme } from "@xterm/xterm";
import { Effect } from "effect";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const MAIN = "handle-main" as TerminalId;
const SUB = "handle-sub" as TerminalId;

/** The tile's height in the fake layout — corvu divides a drag's pixels by
 *  it to get the fraction the divider moved. */
const ROOT_PX = 400;
/** The split as the record holds it before any gesture. */
const OPEN_SPLIT = { collapsed: false, panelSize: 0.3 };

/** What the SERVER holds for this tile's split — a write through
 *  `chrome.setSubPanel` lands here and the record hands it back. */
const server = { subPanel: { ...OPEN_SPLIT } };

const h = vi.hoisted(() => ({ setSubPanel: vi.fn() }));

const census = createRoot(() => {
  const [record, setRecord] = createSignal<{
    subPanel?: { collapsed: boolean; panelSize: number };
  }>({ ...server });
  return { record, setRecord };
});

vi.mock("../hostScope/hostScopes", () => ({
  activeScope: () => ({
    wire: {
      terminals: { byKey: () => census.record },
      terminalKeys: () => ["handle-main"],
    },
    view: { focusedTerminalId: () => MAIN, writeFocus: vi.fn() },
  }),
}));

vi.mock("../wire", () => ({
  activePadiRpc: {
    chrome: {
      setSubPanel: (input: {
        collapsed: boolean;
        panelSize: number;
      }): Effect.Effect<void> => {
        h.setSubPanel(input);
        server.subPanel = {
          collapsed: input.collapsed,
          panelSize: input.panelSize,
        };
        census.setRecord({ subPanel: { ...server.subPanel } });
        return Effect.void;
      },
    },
  },
}));

vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));

vi.mock(import("@kolu/padi-client/surface"), async (importOriginal) => ({
  ...(await importOriginal()),
  sleepingArm: () => undefined,
}));

vi.mock("./useTerminalStore", () => ({
  useTerminalStore: () => ({
    getMetadata: (id: TerminalId) =>
      id === SUB ? { id, parentId: MAIN } : { id, parentId: null },
    getSplitPaneIds: () => [SUB],
    focusedTerminalId: () => MAIN,
    recordPhases: () => ({ awaited: 0, parked: 0, live: 2 }),
    activeMeta: () => null,
  }),
}));

vi.mock("./useTerminalCrud", () => ({
  useTerminalCrud: () => ({
    handleWake: vi.fn(),
    handleCreateSubTerminal: vi.fn(),
  }),
}));

vi.mock("./useTerminalSearch", () => ({
  useTerminalSearch: () => ({ isOpen: () => false, setOpen: vi.fn() }),
}));

vi.mock("./Terminal", () => ({
  default: (props: { isSub?: boolean }) => (
    <div data-testid={props.isSub ? "sub-terminal" : "main-terminal"} />
  ),
}));
vi.mock("./DormantTileBody", () => ({ default: () => <div /> }));
vi.mock("./SubPanelTabBar", () => ({
  default: () => <div data-testid="sub-panel-tab-bar" />,
}));

// The mocks above must be registered before these modules evaluate: each one
// reaches the wire, the host scope or the terminal store at import.
const { default: TerminalContent } = await import("./TerminalContent");
const { useSubPanel } = await import("./useSubPanel");

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

beforeEach(() => {
  server.subPanel = { ...OPEN_SPLIT };
  census.setRecord({ subPanel: { ...server.subPanel } });
  // Corvu measures the root with `offsetHeight`; happy-dom lays nothing out,
  // so the tile is given a height by hand.
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => ROOT_PX,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mountContent(): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  dispose = render(
    () => (
      <TerminalContent
        terminalId={MAIN}
        visible
        boxDecided
        viewShown
        focused
        theme={{} as ITheme}
        onCloseTerminal={() => {}}
      />
    ),
    host,
  );
  flush();
}

/** The fraction each panel's `flex-basis` holds — the divider as the user
 *  sees it. A shut split is `[1, 0]`. */
function paneFractions(): [number, number] {
  const panels = [
    ...(host?.querySelectorAll("[data-corvu-resizable-panel]") ?? []),
  ] as HTMLElement[];
  expect(panels).toHaveLength(2);
  return panels.map((p) => Number.parseFloat(p.style.flexBasis) / 100) as [
    number,
    number,
  ];
}

const handle = (): HTMLElement => {
  const element = host?.querySelector<HTMLElement>(
    '[data-testid="resize-handle"]',
  );
  if (!element) throw new Error("the split has no resize handle");
  return element;
};

function pointerEvent(type: string, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    clientX: 0,
    clientY,
  });
}

/** Drag the divider down the tile through `steps` (pixels from where it
 *  started) and let go. The press lands on the handle — where corvu takes the
 *  gesture's origin, and where the tile marks the pointer intent that lets a
 *  report persist; the moves and the release go to the window, as a browser
 *  delivers them once the handle has captured the pointer.
 *
 *  Each event is followed by a flush, which is the browser's own doing: a
 *  press, a move and a release arrive in separate tasks, so corvu reads a
 *  press's state (its `dragging` signal among it) in the task after the press
 *  — and the tile sees a report of a crossed floor while the gesture is still
 *  live, not after the release has cleared its intent. */
function dragDivider(...steps: number[]): void {
  const from = ROOT_PX * OPEN_SPLIT.panelSize;
  handle().dispatchEvent(pointerEvent("pointerdown", from));
  flush();
  for (const step of steps) {
    window.dispatchEvent(pointerEvent("pointermove", from + step));
    flush();
  }
  window.dispatchEvent(pointerEvent("pointerup", from + (steps.at(-1) ?? 0)));
  flush();
}

it("moves the divider with the pointer, and stops at the share the tile keeps", () => {
  mountContent();
  expect(paneFractions()).toEqual([0.7, 0.3]);
  expect(takeSolidDiagnostics()).toEqual([]);

  for (let gesture = 0; gesture < 3; gesture++) {
    // Down the tile: the divider follows, pixel for pixel.
    dragDivider(40, 60);
    expect(paneFractions()).toEqual([0.85, 0.15]);
    expect(server.subPanel).toEqual({ collapsed: false, panelSize: 0.15 });
    expect(takeSolidDiagnostics()).toEqual([]);

    // On to the floor. Corvu reports `[1, 0]` for the pane at the bottom and
    // the tile refuses it, so the drag ends at its last kept share, with the
    // split still open: the collapse report never fires for a drag.
    dragDivider(40, 100, 116, 120);
    expect(paneFractions()).toEqual([0.95, 0.05]);
    expect(server.subPanel).toEqual({ collapsed: false, panelSize: 0.05 });
    expect(takeSolidDiagnostics()).toEqual([]);

    // Back up to where it started, for the next gesture.
    dragDivider(40, -100);
    expect(paneFractions()).toEqual([0.7, 0.3]);
    expect(server.subPanel).toEqual({ collapsed: false, panelSize: 0.3 });
    expect(takeSolidDiagnostics()).toEqual([]);
  }
});

it("shuts and reopens the split without a word from corvu's collapse effect", () => {
  mountContent();
  const subPanel = useSubPanel();
  expect(takeSolidDiagnostics()).toEqual([]);

  for (let gesture = 0; gesture < 3; gesture++) {
    // The tab strip's shut button, which is the gesture that does collapse a
    // split: the record takes it, the controlled sizes become `[1, 0]`, and
    // corvu's collapse effect reports that transition back into the tile.
    subPanel.collapsePanel(MAIN);
    flush();
    expect(paneFractions()).toEqual([1, 0]);
    expect(server.subPanel).toEqual({ collapsed: true, panelSize: 0.3 });
    expect(takeSolidDiagnostics()).toEqual([]);

    // The report is a consequence of the tile's own write, not a second
    // gesture, so the intent gate leaves it unwritten: one record write per
    // collapse, never two.
    expect(h.setSubPanel).toHaveBeenCalledTimes(gesture * 2 + 1);

    subPanel.expandAndFocusPanel(MAIN);
    flush();
    expect(paneFractions()).toEqual([0.7, 0.3]);
    expect(server.subPanel).toEqual({ collapsed: false, panelSize: 0.3 });
    expect(h.setSubPanel).toHaveBeenCalledTimes(gesture * 2 + 2);
    expect(takeSolidDiagnostics()).toEqual([]);
  }
});

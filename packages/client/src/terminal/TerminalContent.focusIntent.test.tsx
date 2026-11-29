// @vitest-environment happy-dom

import { installResizeObserver } from "@kolu/solid-test-setup/fakes";
import type { ITheme } from "@xterm/xterm";
import type { TerminalId } from "kolu-common/surface";
import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";

const MAIN = "focus-intent-main" as TerminalId;
const SUB = "focus-intent-sub" as TerminalId;

const h = vi.hoisted(() => ({
  /** Collapses and expands the sub pane through the record the controlled
   *  `sizes` are derived from — the only way the app itself moves it. */
  setCollapsed: (() => {}) as (on: boolean) => void,
  expandPanel: vi.fn(),
  expandAndFocusPanel: vi.fn(),
  collapsePanel: vi.fn(),
  collapsePanelChrome: vi.fn(),
  focusMainPane: vi.fn(),
  focusVisibleSubPane: vi.fn(),
}));

// THE REAL `@corvu-next/resizable`, over the shared recording observer: the
// library measures its root through a `ResizeObserver` happy-dom does not
// ship. It registers each panel in `onSettled` and fires `onCollapse` /
// `onExpand` from an effect's apply arm, which a double capturing the
// callbacks in its body cannot reproduce.
installResizeObserver();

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
    activeMeta: () => null,
  }),
}));

vi.mock("./useSubPanel", async () => {
  // Hoisted factory: the import cannot be static here.
  const { createSignal } = await import("solid-js");
  const [collapsed, setCollapsed] = createSignal(false);
  h.setCollapsed = (on) => setCollapsed(on);
  return {
    useSubPanel: () => ({
      savedSplit: () => ({ collapsed: collapsed(), panelSize: 0.3 }),
      paneChrome: () => ({
        activeSubTab: SUB,
        refocusNonce: 0,
      }),
      setPanelSize: vi.fn(),
      expandPanel: h.expandPanel,
      expandAndFocusPanel: h.expandAndFocusPanel,
      collapsePanel: h.collapsePanel,
      collapsePanelChrome: h.collapsePanelChrome,
      selectSubTab: vi.fn(),
      focusMainPane: h.focusMainPane,
      focusVisibleSubPane: h.focusVisibleSubPane,
    }),
  };
});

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
  default: (props: { isSub?: boolean; onFocus?: () => void }) => (
    <button
      type="button"
      data-testid={props.isSub ? "sub-terminal" : "main-terminal"}
      onPointerDown={props.onFocus}
    />
  ),
}));
vi.mock("./DormantTileBody", () => ({ default: () => <div /> }));
vi.mock("./SubPanelTabBar", () => ({ default: () => <div /> }));

const { default: TerminalContent } = await import("./TerminalContent");

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
  h.setCollapsed(false);
  vi.clearAllMocks();
});

/** The library's own handle element, as the product labels it. */
const handle = (): HTMLElement =>
  host?.querySelector('[data-testid="resize-handle"]') as HTMLElement;

/** Collapse or expand the sub pane the way the app does: through the record
 *  the controlled `sizes` are derived from. Corvu sees the panel reach (or
 *  leave) its collapsed size and reports the transition itself. */
const setCollapsed = (on: boolean): void => {
  h.setCollapsed(on);
  flush();
};

describe("TerminalContent panel expansion intent", () => {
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
  }

  it("ignores controlled transitions but focuses after a handle gesture", () => {
    mountContent();

    // No gesture on the handle: the transition is the controlled value's own
    // consequence and must write nothing back.
    setCollapsed(true);
    setCollapsed(false);
    expect(h.expandPanel).not.toHaveBeenCalled();
    expect(h.collapsePanel).not.toHaveBeenCalled();
    expect(h.expandAndFocusPanel).not.toHaveBeenCalled();

    handle().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    setCollapsed(true);
    expect(h.collapsePanel).toHaveBeenCalledExactlyOnceWith(MAIN);
    setCollapsed(false);
    expect(h.expandAndFocusPanel).toHaveBeenCalledExactlyOnceWith(MAIN);
  });

  it("clears pointer intent when the resize gesture is cancelled", () => {
    mountContent();
    setCollapsed(true);

    handle().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    handle().dispatchEvent(
      new PointerEvent("pointercancel", { bubbles: true }),
    );
    setCollapsed(false);

    expect(h.expandPanel).not.toHaveBeenCalled();
    expect(h.expandAndFocusPanel).not.toHaveBeenCalled();

    // The same for a capture lost mid-gesture.
    setCollapsed(true);
    handle().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    handle().dispatchEvent(
      new PointerEvent("lostpointercapture", { bubbles: true }),
    );
    setCollapsed(false);

    expect(h.expandPanel).not.toHaveBeenCalled();
    expect(h.expandAndFocusPanel).not.toHaveBeenCalled();
  });

  it("does not treat keyboard navigation as resize intent", () => {
    mountContent();

    setCollapsed(true);
    handle().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    setCollapsed(false);
    expect(h.expandPanel).not.toHaveBeenCalled();
    expect(h.expandAndFocusPanel).not.toHaveBeenCalled();

    setCollapsed(true);
    handle().dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    handle().dispatchEvent(new FocusEvent("blur"));
    setCollapsed(false);
    expect(h.expandPanel).not.toHaveBeenCalled();
    expect(h.expandAndFocusPanel).not.toHaveBeenCalled();
  });

  it("treats Corvu's Enter toggle as explicit resize intent", () => {
    mountContent();
    setCollapsed(true);

    handle().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    setCollapsed(false);

    expect(h.expandAndFocusPanel).toHaveBeenCalledExactlyOnceWith(MAIN);
  });

  it("commits the exact pane entered by the pointer", () => {
    mountContent();

    const enter = (selector: string) =>
      (host?.querySelector(selector) as HTMLElement).dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );

    enter('[data-testid="main-terminal"]');
    expect(h.focusMainPane).toHaveBeenCalledExactlyOnceWith(MAIN);

    enter('[data-testid="sub-terminal"]');
    expect(h.focusVisibleSubPane).toHaveBeenCalledExactlyOnceWith(MAIN, SUB);
  });
});

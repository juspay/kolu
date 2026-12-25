// @vitest-environment happy-dom
/** THE SETTINGS PANEL OPENS FROM THE SETTINGS BUTTON.
 *
 *  The trigger is handed to `SettingsPopover` as a prop. A bare `let` there
 *  is compiled to a SNAPSHOT taken when the popover component is created, so
 *  the popover would hold `undefined`, `useAnchoredPopover` would never write
 *  a position, and the panel would sit at the viewport's origin instead of
 *  under the button. The trigger is a signal read, so the panel is placed
 *  from the button's own box.
 *
 *  Everything around the button is stood in for: this test is about ONE prop,
 *  and the chrome bar's neighbours (the host strip, the recorder, the
 *  conductor tab) each drag the whole wire layer behind them. */

import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import ChromeBar from "./ChromeBar";

vi.mock("./host/HostSelectorStrip", () => ({ default: () => null }));
vi.mock("./recorder/RecordButton", () => ({ default: () => null }));
vi.mock("./conductor/ConductorTab", () => ({ default: () => null }));
vi.mock("./conductor/ModeControl", () => ({ default: () => null }));
vi.mock("./ui/IdentityRail", () => ({ default: () => null }));
vi.mock("./conductor/useConductorMode", () => ({
  conductorMode: () => false,
}));
vi.mock("./canvas/dock/Dock", () => ({
  dockExpanded: () => false,
  toggleRailCards: () => {},
}));
vi.mock("./canvas/useViewPosture", () => ({
  useViewPosture: () => ({ layout: () => "tiled" }),
}));
vi.mock("./right-panel/useRightPanel", () => ({
  useRightPanel: () => ({
    panelOpen: () => false,
    hasTerminals: () => true,
    togglePanel: () => {},
  }),
}));

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
  document.body.replaceChildren();
});

const at = (testid: string): HTMLElement | undefined =>
  document.querySelector<HTMLElement>(`[data-testid="${testid}"]`) ?? undefined;

it("anchors the settings panel to the settings button", () => {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => <ChromeBar status={"open" as never} onOpenPalette={() => {}} />,
    root,
  );
  flush();

  const trigger = at("settings-trigger");
  expect(trigger).toBeDefined();
  // happy-dom lays nothing out, so the button's box is given.
  Object.defineProperty(trigger, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: 900,
      y: 8,
      left: 900,
      top: 8,
      right: 928,
      bottom: 36,
      width: 28,
      height: 28,
      toJSON: () => ({}),
    }),
  });

  trigger?.click();
  flush();

  const panel = at("settings-popover");
  expect(panel).toBeDefined();
  // `bottom-end`: under the trigger, right edges aligned.
  expect(panel?.style.top).toBe("40px");
  expect(panel?.style.right).toBe(`${window.innerWidth - 928}px`);
});

// @vitest-environment happy-dom
/** THE PHONE SHEET'S SETTINGS PANEL OPENS FROM ITS OWN BUTTON.
 *
 *  Same prop, same hazard as the desktop bar: a trigger handed to
 *  `SettingsPopover` as a bare `let` is compiled to a SNAPSHOT taken when the
 *  popover is created, so the popover would hold `undefined`,
 *  `useAnchoredPopover` would never write a position, and the panel would sit
 *  at the viewport's origin rather than under the button — which on a phone
 *  puts it over the sheet it was opened from. The trigger is a signal read.
 *
 *  The sheet's neighbours are stood in for: this is about ONE prop. */

import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import MobileChromeSheet from "./MobileChromeSheet";

vi.mock("./host/MobileHostRow", () => ({ default: () => null }));
// Partial: the wire layer dials through this module's other exports.
vi.mock("@kolu/surface-app/solid", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSurfaceApp: () => ({
    reload: () => {},
    updateReady: () => false,
    stale: () => false,
  }),
}));
vi.mock("./kaval/useDaemonStatus", () => ({
  daemonTransportLive: () => true,
  serverDot: () => "bg-ok",
}));
vi.mock("./conductor/useConductorFacts", () => ({
  useConductorBadge: () => ({ waiting: () => 0 }),
  useConductorAway: () => () => null,
}));
vi.mock("./conductor/useConductorMode", () => ({
  conductorMode: () => false,
  enterConductorMode: () => {},
}));
vi.mock("./right-panel/useRightPanel", () => ({
  useRightPanel: () => ({
    drawerOpen: () => false,
    setDrawerOpen: () => {},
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

it("anchors the settings panel to the sheet's settings button", () => {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <MobileChromeSheet
        status={"open" as never}
        appTitle="kolu"
        onOpenPalette={() => {}}
        onClose={() => {}}
      />
    ),
    root,
  );
  flush();

  const trigger = at("settings-trigger");
  expect(trigger).toBeDefined();
  // happy-dom lays nothing out, so the button's box is given.
  Object.defineProperty(trigger, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: 260,
      y: 120,
      left: 260,
      top: 120,
      right: 296,
      bottom: 156,
      width: 36,
      height: 36,
      toJSON: () => ({}),
    }),
  });

  trigger?.click();
  flush();

  const panel = at("settings-popover");
  expect(panel).toBeDefined();
  // `bottom-end`: under the trigger, right edges aligned.
  expect(panel?.style.top).toBe("160px");
  expect(panel?.style.right).toBe(`${window.innerWidth - 296}px`);
});

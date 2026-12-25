// @vitest-environment happy-dom
/** THE MENU TAKES THE KEYBOARD ON THE FLUSH IT OPENS ON.
 *
 *  A menu is opened to be driven with ↑/↓ and Enter, so the checked item —
 *  else the first — holds focus the moment the panel is on the page. The
 *  element arrives through a ref, and a ref runs BEFORE its element is
 *  attached: the focus is an effect over the panel element and the open fact,
 *  which Solid runs once the DOM is in place. Deferring it to a microtask
 *  would leave the first key of the frame going to whatever had focus before.
 *
 *  Reopening is tested too: the panel is rebuilt each time, so the effect has
 *  to run again on the NEW element. */

import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it } from "vitest";
import { OptionMenu } from "./OptionMenu";

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
  document.body.replaceChildren();
});

const OPTIONS = [
  { value: "one", label: "One" },
  { value: "two", label: "Two" },
  { value: "three", label: "Three" },
] as const;

function mount(value?: "one" | "two" | "three"): {
  open: () => boolean;
  setOpen: (open: boolean) => void;
} {
  const [open, setOpen] = createSignal(false);
  root = document.createElement("div");
  document.body.append(root);
  const trigger = document.createElement("button");
  root.append(trigger);
  dispose = render(
    () => (
      <OptionMenu
        triggerRef={() => trigger}
        open={open}
        onDismiss={() => setOpen(false)}
        anchor="bottom-start"
        options={[...OPTIONS]}
        value={value}
        onSelect={() => {}}
        testIdPrefix="pick"
      />
    ),
    root,
  );
  flush();
  return { open, setOpen };
}

const option = (value: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="pick-option-${value}"]`);

it("focuses the checked option as the panel lands", () => {
  const { setOpen } = mount("two");

  setOpen(true);
  flush();

  expect(option("two")).not.toBeNull();
  expect(document.activeElement).toBe(option("two"));
});

it("focuses the first option when the menu is a choice, not a setting", () => {
  const { setOpen } = mount();

  setOpen(true);
  flush();

  expect(document.activeElement).toBe(option("one"));
});

it("focuses the panel built by a REOPEN, not the one that closed", () => {
  const { setOpen } = mount("three");

  setOpen(true);
  flush();
  const first = option("three");
  setOpen(false);
  flush();
  expect(option("three")).toBeNull();

  setOpen(true);
  flush();

  const second = option("three");
  expect(second).not.toBeNull();
  expect(second).not.toBe(first);
  expect(document.activeElement).toBe(second);
});

/** CLOSING LETS THE PANEL GO. The panel lives inside the `<Show>`, so a
 *  closed menu has no panel on the page — and neither holder of it (the
 *  menu's own signal, the popover's) may keep the detached subtree for the
 *  life of the trigger. What that buys, observably, is that the NEXT opening
 *  is driven entirely by its own element: it takes focus, and a mousedown
 *  outside it dismisses while one inside it does not. */
it("drops the panel on close and drives the reopened menu off the new one", () => {
  const { open, setOpen } = mount("two");

  setOpen(true);
  flush();
  expect(document.querySelector('[data-testid="pick-menu"]')).not.toBeNull();

  setOpen(false);
  flush();
  expect(document.querySelector('[data-testid="pick-menu"]')).toBeNull();

  setOpen(true);
  flush();
  const panel = document.querySelector<HTMLElement>(
    '[data-testid="pick-menu"]',
  );
  expect(panel).not.toBeNull();
  expect(document.activeElement).toBe(option("two"));

  // Inside the live panel: not a dismissal.
  option("two")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  flush();
  expect(open()).toBe(true);

  // Outside it: dismissed.
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  flush();
  expect(open()).toBe(false);
  expect(document.querySelector('[data-testid="pick-menu"]')).toBeNull();
});

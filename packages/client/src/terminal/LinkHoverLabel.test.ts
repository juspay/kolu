/** The hover label over a hyperlink cannot outlive the pane it belongs to:
 *  xterm says `leave` only on a mouse event or a redraw, so a pane hidden
 *  from the keyboard with the pointer resting on a link never hears one. */

import { createRoot, createSignal, flush } from "solid-js";
import { expect, it } from "vitest";
import { createLinkHover } from "./LinkHoverLabel";

const point = { clientX: 10, clientY: 10 } as MouseEvent;

function hover() {
  return createRoot((dispose) => {
    const [visible, setVisible] = createSignal(true);
    const h = createLinkHover(visible);
    return { ...h, setVisible, dispose };
  });
}

it("shows the address while the pointer rests on the link", () => {
  const h = hover();
  h.seam.enter(point, "https://example.com/a");
  flush();
  expect(h.target()?.uri).toBe("https://example.com/a");
  h.seam.leave();
  flush();
  expect(h.target()).toBeNull();
  h.dispose();
});

it("hides with its pane, and does not come back when the pane is shown again", () => {
  const h = hover();
  h.seam.enter(point, "https://example.com/a");
  flush();
  h.setVisible(false);
  flush();
  expect(h.target()).toBeNull();
  h.setVisible(true);
  flush();
  // No `leave` ever came; the old hover still does not show.
  expect(h.target()).toBeNull();
  // A fresh hover on the shown pane does.
  h.seam.enter(point, "https://example.com/b");
  flush();
  expect(h.target()?.uri).toBe("https://example.com/b");
  h.dispose();
});

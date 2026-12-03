/**
 * The address behind a hyperlink, shown while the pointer rests on it.
 *
 * A program can print a link whose text is not its address (OSC 8): "the docs"
 * that opens `https://…`. The link spec asks the terminal to let the person see
 * where a link goes before they click it, so a terminal tile shows the full
 * address in a small label beside the pointer. A URL printed in full needs no
 * label — its address is already on screen — so only OSC 8 links report here
 * (see `@kolu/xterm-kit`'s `XtermLinkHover`).
 *
 * The label never takes the click: it is `pointer-events: none`, portalled out
 * of the tile, and offset from the pointer.
 */

import type { XtermLinkHover } from "@kolu/xterm-kit/solid";
import { Portal } from "@solidjs/web";
import {
  type Accessor,
  type Component,
  createMemo,
  createSignal,
  Show,
  untrack,
} from "solid-js";
import { surface } from "../ui/Surface";

/** The address and where its label sits, decided when the pointer arrives:
 *  beside the pointer, flipped to its left past the middle of the window and
 *  above it near the bottom, so a long address never runs off screen and no
 *  measurement is needed. Each axis has exactly one of its two edges set. */
export interface LinkHoverTarget {
  uri: string;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}

const OFFSET = 14;
/** Below this many pixels from the window's bottom, the label goes above. */
const BOTTOM_ROOM = 80;

const chrome = surface({ radius: "md", shadow: "light", portalled: true });

function placeLabel(event: MouseEvent, uri: string): LinkHoverTarget {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const horizontal =
    event.clientX > vw / 2
      ? { right: vw - event.clientX + OFFSET }
      : { left: event.clientX + OFFSET };
  const vertical =
    event.clientY > vh - BOTTOM_ROOM
      ? { bottom: vh - event.clientY + OFFSET }
      : { top: event.clientY + OFFSET };
  return { uri, ...horizontal, ...vertical };
}

/** One terminal's hover state and the seam `<Xterm>` reports into.
 *
 *  `visible` is the pane's own visibility. xterm reports `leave` only on a
 *  mouse event or a redraw of the link's rows, so a pane hidden from the
 *  keyboard while the pointer rests on a hyperlink would leave its label over
 *  whatever is shown next. So the label is DERIVED against visibility: a
 *  hidden pane shows none, and a hover from before the pane was last hidden
 *  never shows again — each hiding starts a new generation, and a target
 *  belongs to the generation it entered in. Nothing is written to clear it. */
export function createLinkHover(visible: Accessor<boolean>): {
  target: Accessor<LinkHoverTarget | null>;
  seam: XtermLinkHover;
} {
  const generation = createMemo(
    (prev: number = 0): number => (visible() ? prev : prev + 1),
    { name: "linkHoverGeneration" },
  );
  const [entered, setEntered] = createSignal<{
    target: LinkHoverTarget;
    generation: number;
  } | null>(null, { name: "linkHoverTarget" });
  const target = (): LinkHoverTarget | null => {
    const e = entered();
    return e !== null && visible() && e.generation === generation()
      ? e.target
      : null;
  };
  return {
    target,
    seam: {
      enter: (event, uri) =>
        setEntered({
          target: placeLabel(event, uri),
          generation: untrack(generation),
        }),
      leave: () => setEntered(null),
    },
  };
}

const px = (n: number | undefined): string | undefined =>
  n === undefined ? undefined : `${n}px`;

export const LinkHoverLabel: Component<{
  target: LinkHoverTarget | null;
}> = (props) => (
  <Show when={props.target}>
    {(t) => (
      <Portal>
        <div
          role="tooltip"
          data-testid="link-hover-label"
          class={`${chrome.class} fixed z-50 max-w-[min(32rem,calc(100vw-1rem))] break-all px-2 py-1 font-mono text-[11px] leading-snug text-fg`}
          style={{
            ...chrome.style,
            "pointer-events": "none",
            left: px(t().left),
            right: px(t().right),
            top: px(t().top),
            bottom: px(t().bottom),
          }}
        >
          {t().uri}
        </div>
      </Portal>
    )}
  </Show>
);

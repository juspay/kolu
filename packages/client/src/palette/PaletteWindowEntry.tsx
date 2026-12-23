/** ONE BUILT ENTRY OF THE PALETTE'S WINDOW (`paletteWindow.ts`): the box the
 *  window measures the entry by.
 *
 *  An entry is a header, a host header or a row, and each brings its own
 *  margins. The box is a `flow-root`, so it is as tall as what it holds
 *  whatever those are; and it is `presentation`, so the listbox still owns
 *  its options. */

import type { JSX } from "@solidjs/web";
import { onCleanup } from "solid-js";
import type { PaletteWindowEntries } from "./paletteWindow";

export function PaletteWindowEntry(props: {
  /** The window's `entries`. */
  window: PaletteWindowEntries;
  /** What the window calls this entry (its `key` for it). */
  windowKey: string;
  children: JSX.Element;
}): JSX.Element {
  let box!: HTMLDivElement;
  onCleanup(() => props.window.gone(box));
  return (
    <div
      ref={(el) => {
        box = el;
        props.window.built(el, () => props.windowKey);
      }}
      role="presentation"
      class="flow-root"
    >
      {props.children}
    </div>
  );
}

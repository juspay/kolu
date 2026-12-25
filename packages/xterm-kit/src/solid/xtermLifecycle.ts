/** Owner-correct async construction + disposal of an xterm `Terminal`.
 *
 *  Construction must await the terminal font before measuring cell dimensions —
 *  otherwise xterm measures with the fallback monospace face and every metric is
 *  wrong. But SolidJS loses its reactive owner across any `await`, so a cleanup
 *  registered after it is a silent no-op — which is exactly how kolu leaked whole
 *  xterm graphs (InputHandler + BufferLines, ~900 KB) per mode toggle
 *  (#591/#606). This owns the one safe shape:
 *
 *   1. capture the owner BEFORE the await;
 *   2. register the disposal `onCleanup` SYNCHRONOUSLY (before the async body),
 *      so a dispose during the font await still tears the terminal down;
 *   3. bail on the `disposed` flag after the await rather than build state no
 *      cleanup can reach;
 *   4. re-enter the owner with `runWithOwner` for the synchronous setup, so every
 *      primitive there (and the consumer's `onReady` wiring) registers its
 *      cleanups on the right list.
 *
 *  The consumer's policy — which addons beyond these, the stream, keybindings,
 *  the `__xterm` e2e bridge — is wired in `onReady`, inside that owner. */

import { WEB_URL_PATTERN } from "@kolu/url-shape";
import { getOwner, onCleanup, runWithOwner, untrack } from "solid-js";
import { ImageAddon } from "@xterm/addon-image";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { type ITerminalOptions, Terminal as XTerm } from "@xterm/xterm";
import { patchTransformAwareMouseCoords } from "../internals";

/** The live terminal + the addons a consumer reaches back for (SearchBar reads
 *  `search`; an export path reads `serialize`). The other addons the lifecycle
 *  loads (web-links, unicode11, image) are fire-and-forget. Sizing is NOT an
 *  addon — `<Xterm>` measures the box itself; see `solid/grid.ts`. */
export interface XtermCore {
  terminal: XTerm;
  addons: { search: SearchAddon; serialize: SerializeAddon };
}

/** What a pointer resting on a hyperlink (OSC 8) reports: `enter` with the
 *  link's address when it arrives, `leave` when it goes. Printed URLs do not
 *  report here — their address is already on screen. */
export interface XtermLinkHover {
  enter: (event: MouseEvent, uri: string) => void;
  leave: () => void;
}

/** `terminalOptions` are xterm's own constructor options; `fontFamily` is
 *  required because the lifecycle awaits that face before constructing.
 *  `linkHandler` is not among them: the lifecycle owns it (below), so a
 *  consumer has exactly one door for what a link click does.
 *
 *  `webLinkHandler` is THE activation for both kinds of web link — a URL
 *  printed in full ({@link WebLinksAddon}) and a hyperlink whose address hides
 *  behind its text (OSC 8, xterm's own `linkHandler.activate`). Required, with
 *  no default in the kit: xterm's own OSC 8 default is a browser `confirm`
 *  box, and the addon's is a bare `window.open`, so a consumer that forgot the
 *  seam would get two different behaviours for one gesture. Generic only (no
 *  app policy); the kit never imports app code.
 *
 *  OSC 8 links are http/https only: the lifecycle never sets xterm's
 *  `allowNonHttpProtocols`, so a `file:` or `javascript:` target is not a link.
 *
 *  What COUNTS as a printed web link is not a seam: it is always
 *  `@kolu/url-shape`'s `WEB_URL_PATTERN`, so a consumer that reads URLs out of
 *  the buffer with that same pattern agrees with the underline by
 *  construction, not by remembering to pass it. */
export interface XtermLifecycleOptions {
  terminalOptions: Omit<ITerminalOptions, "linkHandler"> & {
    fontFamily: string;
  };
  /** Web-link activation, both kinds. `(event, uri) => void`. */
  webLinkHandler: (event: MouseEvent, uri: string) => void;
  /** Optional hover report for OSC 8 links. */
  linkHover?: XtermLinkHover;
}

/** Construct an xterm `Terminal` into `container` once its font has loaded, then
 *  call `onReady` with the live handle — inside the captured reactive owner, so
 *  the consumer's teardown actually runs. Disposal (term + addon-slot nulling)
 *  is owned here; a `<Xterm>`-style composer layers WebGL/touch/scroll on top. */
export function createXtermLifecycle(
  /** Read lazily — the mount element is assigned by its `ref` AFTER this runs in
   *  the component body, but is present by the time the post-await body reads it
   *  (the div mounts synchronously before the font `await` resolves). */
  getContainer: () => HTMLElement,
  /** Read lazily too — first called from the component body (a strict-read
   *  window), and again after the font await — and specifically re-read AFTER
   *  that await for construction, so a reactive `theme`/`fontSize` that changed
   *  while the font was loading constructs the terminal with the LATEST value,
   *  not a snapshot taken at call time (which the deferred live-update effects
   *  would then miss, having already fired-and-bailed while `core` was still
   *  null). */
  getOptions: () => XtermLifecycleOptions,
  /** Called under the owner captured at line 1 of this function — the CALLER's
   *  owner (a component body), re-entered with `runWithOwner` once the font has
   *  loaded. Not an effect callback and not a `ref` callback: `onCleanup` and
   *  the `create*` primitives are legal here. It is an OWNED scope, though, so
   *  a signal written here must declare `ownedWrite` — dev throws
   *  REACTIVE_WRITE_IN_OWNED_SCOPE otherwise — and reads here are untracked. */
  onReady: (core: XtermCore) => void,
): void {
  const owner = getOwner();
  let terminal: XTerm | null = null;
  let disposed = false;

  // SYNCHRONOUS `onCleanup`, not `onSettled` — registered before the async body,
  // so a dispose during the font await (an <Show> tile swap) still fires.
  // `term.dispose()` disposes every
  // addon loaded below; the addons are otherwise reachable only through the
  // handle the consumer holds (and nulls in its own cleanup), so this owns no
  // separate addon slots. WebGL unload (attachWebGL's own onCleanup, registered
  // LATER in onReady) runs FIRST by SolidJS LIFO, matching the old inline
  // "unloadWebgl() before terminal.dispose()".
  onCleanup(() => {
    disposed = true;
    terminal?.dispose();
    terminal = null;
  });

  void (async () => {
    try {
      // Capture the face we AWAIT and pin it into construction below, so xterm is
      // never built with a font we didn't wait for (kolu's fontFamily is static,
      // but a mid-await change must not slip an un-awaited face past the measure).
      //
      // UNTRACKED, and specifically only this one read: this runs synchronously
      // in the consumer's component body, where reading a reactive value is a
      // STRICT_READ_UNTRACKED. The bag `getOptions()` builds carries the live
      // `theme`/`fontSize` too, and every one of those is discarded here and
      // re-read after the await (where the live effects own them) — so the only
      // thing this snapshot is allowed to depend on is the face it awaits.
      const awaitedFontFamily = untrack(
        () => getOptions().terminalOptions.fontFamily,
      );
      await document.fonts.load(`1em ${awaitedFontFamily}`);
      if (disposed) return;
      const container = getContainer();
      runWithOwner(owner, () => {
        // Re-read here (post-await) so reactive theme/fontSize are current, not
        // the value they held when the component body called us — but force the
        // awaited fontFamily, the one face document.fonts.load() actually waited
        // on, so measurement never falls back to an un-loaded face. The link
        // seams are read in the same pass, so a late-bound handler is current.
        const { terminalOptions, webLinkHandler, linkHover } = getOptions();
        const term = new XTerm({
          ...terminalOptions,
          fontFamily: awaitedFontFamily,
          // OSC 8 hyperlinks: the same activation as a printed URL, and no
          // `allowNonHttpProtocols`.
          linkHandler: {
            activate: (event, uri) => webLinkHandler(event, uri),
            ...(linkHover && {
              hover: (event: MouseEvent, uri: string) =>
                linkHover.enter(event, uri),
              leave: () => linkHover.leave(),
            }),
          },
        });
        terminal = term;

        term.loadAddon(
          new WebLinksAddon(webLinkHandler, { urlRegex: WEB_URL_PATTERN }),
        );
        const search = new SearchAddon();
        term.loadAddon(search);
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = "11";
        term.loadAddon(new ImageAddon());
        const serialize = new SerializeAddon();
        term.loadAddon(serialize);

        term.open(container);
        // Canvas tiles render xterm inside a CSS scale(zoom); teach xterm's
        // hit-testing to inverse it so selection / link hover / mouse reporting
        // land on the right cell (#1400). Must follow open() — that constructs
        // _core._mouseCoordsService. Strict no-op for untransformed terminals.
        patchTransformAwareMouseCoords(term);

        onReady({ terminal: term, addons: { search, serialize } });
      });
    } catch (err) {
      console.error("createXtermLifecycle: setup failed:", err);
    }
  })();
}

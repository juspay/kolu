# @kolu/xterm-kit

High-level machinery over [xterm.js](https://github.com/xtermjs/xterm.js) —
graduated out of kolu's client and kaval so the hazards live in one owned,
version-pinned place. It is **not** a fork of xterm: it speaks bytes, buffers,
and `Terminal` objects, and knows nothing about a PTY, a host, a wire frame, or a
keybinding. The plan of record and API design is the Atlas note
[xterm-kit](../../docs/atlas/src/content/atlas/xterm-kit.mdx).

**Four entrypoints**, each owning its own dependency so a consumer pulls only
what it can run. kaval (a Node daemon) imports the runtime-neutral root; the
client imports all four.

## `@kolu/xterm-kit` — the runtime-neutral core (the root)

Works on a browser `@xterm/xterm` `Terminal` **or** an `@xterm/headless` one.
Imports no `solid-js` and constructs no concrete terminal, so a Node daemon
imports it without vendoring a UI framework and without the static `@xterm/xterm`
named import that crashes Node's cjs-module-lexer under tsx — both pinned by
`noSolidInDaemon.test.ts`.

- `createMirrorAnchor` / `snapToWrapHead` — absolute mirror-line coordinates that
  survive scrollback eviction and a RIS buffer swap (the bookkeeping lifted from
  kaval's `ptyHost`).
- `BIRTH_GRID` — the 80×24 every terminal is born at: kaval's spawn default when
  no size is asked for, `<Xterm>`'s seed before it measures, and the floor a
  Conductor pane never asks below. One name, so the three cannot drift apart.

## `@kolu/xterm-kit/backfill` — in-place scrollback backfill (browser-only)

Split out of the root because it **constructs `@xterm/xterm` scratch terminals**
— daemon-hostile, so kaval never loads it.

- `createBackfillController` / `prependScrollback` — scroll-triggered older-history
  backfill and the fail-loud buffer surgery under it. A chunk's rows are parsed
  in a scratch terminal and spliced in, so their hyperlinks (OSC 8) carry the
  scratch's link numbers; the splice re-registers each link in the live
  terminal and gives the cells its number (a link with the same `id` and
  address joins the live one). Because it translates, this kit is the one
  reader that asks for links: the controller's `fetch` gets a `HistoryRequest`
  with `hyperlinks: true`, for the caller to forward as it is. The link
  internals this reaches are pinned for `@xterm/xterm` and `@xterm/headless`.
- `defaultScratch` / `isAltBufferActive` — the scratch-terminal factory and the
  alt-buffer read the controller leans on.

`@kolu/xterm-kit/linkInternals.testutil` is test-only: `cellLink`, the one
reader of a cell's hyperlink, and `pinLinkInternals`, the pin of the link
internals the splice reaches, typed off `/backfill`'s own declarations. It
imports only `vitest`, so kaval's tests read links through it too.

## `@kolu/xterm-kit/internals` — the fail-soft door to `_core.*`

Cosmetic reads that **degrade to `null`** when a pinned private symbol moves (a
render-service probe, a DEC-mode read, per-buffer byte counts, the
transform-aware pointer→cell mapping). It is the *null-guarded* `_core` door; the
*fail-loud* reaches — `clearWriteQueue`, `measuredCharWidth` (the character
measurement a terminal is sized from — no honest degraded answer exists, so it
throws), `createMirrorAnchor` (core) and the backfill surgery (`/backfill`) —
take the **opposite** philosophy and **throw**, because a partial buffer
mutation corrupts a terminal and an unmeasurable pane never attaches. All are
pinned by contract tests, and a `_core.buffers.normal` rename touches the
buffer ones in tandem.

## `@kolu/xterm-kit/solid` — the SolidJS browser adapter

Retained panes should keep explicit host dimensions while hidden. Revealing a
pane re-measures its geometry without resetting its scroll lock or jumping to
the bottom. Callback props are read at event time. Document pointer-release
listeners exist only while that pane holds a pointer gesture.

**One door for links.** `webLinkHandler` is REQUIRED, and it activates BOTH
kinds of web link: a URL printed in full (`WebLinksAddon`, matched by
`@kolu/url-shape`'s `WEB_URL_PATTERN`) and an OSC 8 hyperlink (xterm's own
`linkHandler.activate`). There is no kit default — xterm's OSC 8 default is a
browser `confirm` box — and `linkHandler` is not in the `terminalOptions` a
consumer passes. `allowNonHttpProtocols` is never set, so an OSC 8 link is
http/https only. The optional `linkHover` (`{ enter(event, uri), leave() }`)
reports a pointer resting on an OSC 8 link, so the consumer can show the
address hidden behind its text.

**Two grids, never one.** `<Xterm>` measures the grid its own BOX can hold —
the WANTED grid, what the consumer publishes — and does NOT resize the terminal
from it. The terminal's grid changes only when the consumer applies the size its
STREAM states, and that resize goes through the same single write door as the
bytes (`handle.write`), so it lands in stream order: never ahead of output the
unfocused coalescer is still holding, never ahead of a scroll lock's queue.
That is what keeps a pane's buffer identical to the daemon's mirror, which
resizes at the same point in the same sequence of events; a terminal that
resized when its box moved diverged for as long as the publish took, and the
program's next relative repaint erased the wrong rows in the pane only. While
the two grids differ, the terminal is drawn at ITS grid, at natural size,
clipped by the pane — no scaling. The mount box is a flex COLUMN whose item is
left to stretch: only the VERTICAL anchor moves, so the terminal keeps the
pane's full width and the scrollbar stays on the pane's edge, where
`gridForBox` reserves the pixels for it. Vertically the last row's bottom is
the pane's floor whether or not the grids agree — one anchor, so a resize
landing never jumps the text — and a box that is not a whole number of rows
tall leaves its leftover strip at the TOP.

**A pane measures only a box its OWNER has decided.** `boxDecided` is a
required prop and it gates the measurement itself, not the use of it: while it
is false `<Xterm>` does not fit at all, so `wantedGrid` cannot come to hold a
reading of a box the owner was still making up its mind about — a tile that
does not yet know whether it has a split, or one parked behind a maximized
sibling. When the owner flips it true the pane fits once, synchronously in
that same update, so the first grid a consumer can act on is a reading of the
decided box rather than a stand-in the next animation frame would correct.

**`@kolu/xterm-kit/write-door`** is that door on its own: the coalescer and the
scroll lock, without the component, the renderer or a DOM. It exists because
the door is the thing with the ORDERING CONTRACT, and a consumer that wants to
hold that contract to account should not have to load JSX to do it — kaval's
`lockstepMirror.test.ts` replays one real PTY attachment through it and compares
the result with the daemon's own mirror.

- `<Xterm>` — the whole hazard set as one JSX element: it composes lifecycle,
  WebGL, scroll-lock, render-recovery, write coalesce (via `fullRate`), and touch,
  owns their reactive lifetime, and hands the consumer a live `XtermHandle` in
  `onReady` for stream/key/PTY policy. `onReady` runs under the component's own
  owner, re-entered after the font load — not inside an effect or `ref`
  callback — so it may create effects and register `onCleanup`; a signal it
  writes there is written in an owned scope. Kolu's `Terminal.tsx` is
  consumer #1.
- `gridForBox` / `measureGridBox` — how a box becomes cols × rows, and why
  `@xterm/addon-fit` is not used: the addon divides the box by the ACTIVE
  renderer's cell width, and the two renderers round the character measurement
  differently, so a tile that changed renderer resized its PTY. `gridForBox`
  is pure arithmetic over facts both renderers share and returns `null` rather
  than a fabricated grid for a box that cannot be measured; `grid.ts` is where
  the rule is stated in full.
- `createXtermLifecycle` — owner-correct async construction + disposal: capture
  the owner before the font `await`, bail on a `disposed` flag, re-enter with
  `runWithOwner`, and dispose term + addons synchronously. The one home for the
  #591/#606 leak choreography.
- `attachWebGL` — single-owner `WebglAddon` lifetime with context-loss recovery
  and an explicit `loseContext()` on unload; the renderer gate is an
  `Accessor<boolean>` (budget policy stays the consumer's).
- `wireTouchTaps` / `wireTouchScroll` — the mobile touch surface xterm 6.0 ships
  none of: tap-vs-scroll discrimination (with the iOS soft-keyboard focus rules)
  and the touch → scrollback bridge. What a tap *means* is the consumer's `onTap`.
- `createScrollLock` / `wireScrollIntent` — the freeze-while-reading latch and its
  DOM wiring.
- `createRenderRecovery` — forced synchronous repaint when the rAF paint loop
  parks under occlusion.
- `createOutputCoalesce` — pure write-path batching (full-rate gate + timer);
  composed into `<Xterm>` so `handle.write` is the single door. Consumer policy is
  the `fullRate` accessor (focused tile). Unit-tested with injected timers.
- `enableSoftKeyboardInput` / `isCoarsePointer` — the touch soft-keyboard surface
  and its coarse-pointer gate.

## Not externally consumable yet — `effect: "catalog:"`

**If you are hydrating this package into another repo, stop here.** Its manifest
declares

```json
"effect": "catalog:"
```

`catalog:` is pnpm's **workspace-catalog protocol**. It resolves only inside
kolu's own workspace, where `pnpm-workspace.yaml` defines the catalog — so a
consumer that vendors this directory and installs its declared dependencies from
its own manifest gets a specifier its resolver cannot understand, and a
dependency guard that compares the range literally simply fails.

This is not an oversight in the kit so much as a boundary the kit has not been
brought across yet. The packages kolu ships to outside repos are declared in
`packages/tests/governance/vendorEntries.ts`, and being in that set is what puts
a manifest — and its whole dependency closure — under
`packages/tests/governance/effectPin.ts`, the gate that requires a **literal**
version everywhere `catalog:` would otherwise be convenient. `@kolu/xterm-kit`
is not in that set, so nothing has ever forced its ranges to be resolvable from
outside.

**It is a PATTERN, not one package.** `kolu-common` carries one too, and cost a
second consumer a second workaround in the same week. The rule and the full
sweep live in [`nix/README.md`](../../nix/README.md) — "a hydratable package
cannot declare `catalog:`".

**What it costs today.** The first external consumer to try (olai, 2026-08, for
a live terminal pane) chose plain `xterm.js` instead rather than carry a
hand-maintained exception in its dependency guard — which is the right call: a
per-consumer guard exception is exactly the hand-kept residue kolu spent
juspay/kolu#2217 deleting, and re-acquiring one to consume kolu is a bad trade.

**What adopting it takes** — a small, ordinary change, not a redesign:

1. add `@kolu/xterm-kit` to `vendorEntries.ts`;
2. replace `catalog:` with the literal version in this manifest and anywhere
   else in its closure that carries one (`effectPin.ts` will name them);
3. run `just emit-consumer-closure`, so `nix/consumer.nix` can hydrate it from a
   seed list.

`nix/consumer.nix` refuses a `catalog:` external by name at eval, so a consumer
that tries this before step 2 gets told which package and which dependency
rather than a resolver error several minutes later. See `nix/README.md`.

# @kolu/solid-retained

One component, for a view that is **kept while hidden** instead of unmounted
and rebuilt on the way back.

- `RetainedHost` renders one `div` and hides it in one way: `content-visibility:
  hidden` with `inert`. The host keeps its box and the subtree keeps the layout
  it last had, so nothing inside reads a zero size or a scroll position of 0
  while hidden. The subtree is still skipped: not painted, not clickable, not
  focusable, not read out.
- `RetainedHostProps` is its props type.

```tsx
import { RetainedHost } from "@kolu/solid-retained";

<RetainedHost shown={isActive()} stacked class="h-full w-full">
  <Tab />
</RetainedHost>;
```

| Prop | What it does |
| --- | --- |
| `shown` | Whether this view is the one being looked at. |
| `stacked` | One of several kept views in one slot: shown it is `position: relative` and sizes the slot, hidden it is `position: absolute; inset: 0`. |
| `inert` | Out of reach while shown too, for the caller's own reason. |
| `class` | The element's one class binding. Layout and paint are the caller's. |
| anything else | `ref`, `role`, `data-*` and handlers land on the `div`. |

The host holds no Tailwind class and no CSS, only inline style and attributes,
so a consumer needs no `@source` line for it.

## Where it sits

A leaf, in the same tier as `@kolu/html-escape`: a small bounded piece with one
right answer, not an "electricity" hiding a volatile capability. It is a
package only because views in more than one package are kept this way, and a
shared package cannot import from the client.

It depends on `solid-js` and `@solidjs/web`, and on no workspace package.
Depended on by `kolu-client` and `@kolu/solid-fileview`.

## What not to break

- **One way of hiding.** No prop chooses another, and there is no fallback for
  a browser without `content-visibility`.
- **No `aria-hidden`.** `inert` already removes the subtree from the
  accessibility tree, and the browser refuses `aria-hidden` on an ancestor of
  the focused element with a console warning. The props type forbids it.
- **No `style` pass-through.** The host's inline style is its own; a caller
  styles through `class`.
- **It does not say whether anybody is looking.** "Is this box skipped" and
  "is this view being looked at" are different facts: a view can be the shown
  one in a panel that is itself out of sight. The second stays with each
  caller.
- **The child nodes are never rebuilt by a flip of `shown`.** That is the
  reason the piece exists, and `RetainedHost.test.tsx` holds it.
- **Nothing else writes `content-visibility`.** A governance check
  (`packages/tests/governance/retainedHiding.ts`) fails any other package
  source that does.

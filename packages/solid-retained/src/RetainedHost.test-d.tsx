/**
 * TYPE-LEVEL pin: a caller cannot hand `RetainedHost` a `style` or an
 * `aria-hidden`.
 *
 * Both are the host's own. Its inline style is how it hides, so a caller's
 * `style` would be a second writer of the same attribute; and `aria-hidden`
 * is never set, because `inert` already hides the subtree from assistive
 * technology and the browser refuses `aria-hidden` on an ancestor of the
 * focused element.
 *
 * Leaving a name out of the props type refuses `style`, but not
 * `aria-hidden`: TypeScript does not check a hyphenated JSX attribute a
 * component's props do not declare. So the props declare both as `never`,
 * and this file is the proof that the refusal holds where a caller writes
 * it, in JSX. `tsc` green over this file means both hold; a props type that
 * lets either one in makes its `@ts-expect-error` line compile and fails the
 * pin (dropping the `never` on `aria-hidden` is enough to do that).
 */

import { RetainedHost } from "./RetainedHost";

// What a caller may hand it: layout through `class`, and any other
// attribute of a `div`.
void (
  <RetainedHost shown stacked class="h-full w-full" data-testid="kept">
    kept
  </RetainedHost>
);

void (
  (
    // @ts-expect-error the host's inline style is its own
    <RetainedHost shown style={{ opacity: "0.4" }}>
      kept
    </RetainedHost>
  )
);

void (
  (
    // @ts-expect-error `inert` is what hides it from assistive technology
    <RetainedHost shown aria-hidden="true">
      kept
    </RetainedHost>
  )
);

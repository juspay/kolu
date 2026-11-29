/**
 * WHERE A PAGE REACHES SOLID'S DIAGNOSTICS CHANNEL — the one name both sides
 * of the dev-diagnostics lane agree on.
 *
 * `solid-js` exports `OBSERVE` in its development runtime only, and nothing in
 * a bundle hands it to a page script. So the client assigns it to this global
 * as it boots (`packages/client/src/solidDiagnosticsExpose.ts`, dev runtimes
 * only), and the e2e harness's init script owns the property beforehand so it
 * can subscribe the moment the client writes it
 * (`packages/tests/support/solidDevBuild.ts`).
 *
 * It lives here because it is a contract between two packages that both depend
 * on `kolu-common` and on nothing of each other's. This module imports
 * nothing: the client's copy is evaluated before any app module.
 */
export const SOLID_OBSERVE_GLOBAL = "__SOLID_OBSERVE__";

/** The fields of a Solid diagnostic the predicates below read, held loosely
 *  so ONE set serves both lanes: the e2e harness's `PageDiagnostic` (a JSON
 *  round-trip of the event, every field `unknown`) and the unit setup's
 *  `DiagnosticEvent` (`code: string`, `severity?: "info" | "warn" |
 *  "error"`, `nodeName?: string`, `ownerPath?: string[]`, `data?:
 *  Record<string, unknown>`). Both carry these under these names, so neither
 *  needs a predicate of its own. */
export interface SolidDiagnosticFields {
  code?: unknown;
  severity?: unknown;
  nodeName?: unknown;
  ownerPath?: unknown;
  data?: unknown;
}

/** THE TOASTER'S OWN MEMOS, the one finding kolu allows a library to keep
 *  raising. `solid-sonner` 1.0.0 derives the toaster's lists — the visible
 *  toasts, and the per-position slices a `<For>` renders — with no `equals`
 *  option, so every toast republishes an equal-but-new array and Solid's dev
 *  build raises `UNSTABLE_MEMO_OUTPUT` on it. The repair is four `equals`
 *  options in the library's own source: wobsoriano/solid-sonner#56. THIS
 *  ALLOWANCE GOES the moment a `solid-sonner` release carries that fix —
 *  bump the dependency and delete this, with its tests and with the unit
 *  tripwire (`packages/client/src/toasterDiagnostics.test.tsx`) that fails
 *  when the warning stops coming.
 *
 *  The owner chain is what identifies them, not the code and not the file:
 *  the library's `dist/index.jsx` is where one of the two is attributed, but
 *  the other is attributed to the JSX call site that rendered the
 *  `<Toaster>`. Both are a memo named `computed` owned directly by
 *  `<Toaster>`, or by a `<For>` directly under it — so the tail of the chain
 *  is the identity, and a memo of kolu's own under the same code, or another
 *  code under the same toaster, is untouched by this. */
export const TOASTER_MEMO_OWNER_TAILS: readonly (readonly string[])[] = [
  ["<Toaster>", "computed"],
  ["<Toaster>", "<For>", "computed"],
];

/** Is this finding one of {@link TOASTER_MEMO_OWNER_TAILS}? All three of the
 *  code, the node name and the owner tail must match, so this names the
 *  library's lists and nothing else. */
export function isSonnerToasterListMemo(event: SolidDiagnosticFields): boolean {
  if (event.code !== "UNSTABLE_MEMO_OUTPUT") return false;
  if (event.nodeName !== "computed") return false;
  const path = event.ownerPath;
  if (!Array.isArray(path)) return false;
  return TOASTER_MEMO_OWNER_TAILS.some(
    (tail) =>
      path.length >= tail.length &&
      tail.every((owner, i) => path[path.length - tail.length + i] === owner),
  );
}

/** ONE MEASUREMENT EFFECT THE LANE LETS TEAR, and the whole reason it may.
 *
 *  Solid raises `EFFECT_RELAY_TEAR` when a consumer runs twice for one source
 *  write because an effect relayed that write. Grading it `info` is Solid's
 *  own "reported, not wrong" — but ONLY for the shape its repair text calls
 *  "the write reads something outside the graph (layout, time)"
 *  (`@solidjs/signals` 2.0.4 `dev.attribution.js:1222-1229`). The same grade
 *  is also what a repeated NON-derivable relay keeps, so `info` alone says
 *  nothing about whether the relay measures. This list says it, per relay. */
export interface MeasurementRelay {
  /** The RELAYING EFFECT's node name — Solid's `data.relay`
   *  (`dev.attribution.js:1240`, `nodeName(relay.node)`). The effect that
   *  took the reading, which is whose tear this is; the event's own
   *  `nodeName` is the VICTIM that ran twice, and a victim changes with
   *  whoever happens to read the reading. */
  readonly relay: string;
  /** The node the reading was written into — Solid's `data.wrote`. Named
   *  beside the relay so one effect that writes two signals can put only the
   *  measured one on this list. */
  readonly wrote: string;
  /** WHAT IS OUTSIDE THE GRAPH — the fact the relay reads that no signal
   *  holds, which is the only thing that makes a memo impossible here. */
  readonly outside: "layout" | "focus" | "time";
  /** Where the effect lives and what it measures, so a reader can check the
   *  claim at the source rather than take this list's word. */
  readonly measures: string;
}

/** THE LEDGER. Every `info` `EFFECT_RELAY_TEAR` the lanes let through is
 *  here, by name; anything else fails, at any grade.
 *
 *  This replaces an earlier blanket "any `info` `EFFECT_RELAY_TEAR` is
 *  advisory", which passed every relay Solid declined to escalate —
 *  including the deferred writes that only LOOK like measurements because
 *  their apply arm ignores its argument (`dev.attribution.js:1203-1207`
 *  grades by the arm's arity, not by what it reads). A relay earns a row
 *  here by reading layout, focus or time; a relay whose value is a pure
 *  function of what the effect tracks is a defect, and the lane says so.
 *
 *  ADDING A ROW IS A DECISION, not a default: name the relay, name what it
 *  writes, and say which outside-the-graph fact it reads. */
export const MEASUREMENT_RELAY_TEARS: readonly MeasurementRelay[] = [
  {
    relay: "xtermFitDecidedBox",
    wrote: "wantedGrid",
    outside: "layout",
    measures:
      "packages/xterm-kit/src/solid/Xterm.tsx — the pane's box the moment its " +
      "owner says the layout decided it: `measureGridBox` reads the container's " +
      "`clientWidth`/`clientHeight` and `getComputedStyle`, forcing layout, and " +
      "the grid that reading yields leaves through `wantedGrid`. A consumer " +
      "whose gate reads the posture beside `wantedGrid()` runs twice per decided " +
      "box, which is the cost of measuring in the same flush the box was decided " +
      "in rather than a frame later.",
  },
  {
    relay: "peekDriverKeyboard",
    wrote: "focused",
    outside: "focus",
    measures:
      "packages/client/src/conductor/peek/TerminalPeek.tsx — the hand-over " +
      "takes the keyboard: the effect calls the screen handle's `focus()`, and " +
      "the browser answers on the same stack through the textarea's own " +
      "`focus` listener (`PeekTerminal.tsx`), which writes `focused`. Whether " +
      "the keyboard actually landed is the DOM's answer, not a value the graph " +
      "holds, so the peek foot — which reads the driver beside `focused` — " +
      "paints once with the new driver and the old focus and once after.",
  },
  {
    relay: "peekReadOnlyFocus",
    wrote: "focused",
    outside: "focus",
    measures:
      "packages/client/src/conductor/peek/TerminalPeek.tsx — the same DOM " +
      "answer on the other side of the hand-over: giving the terminal back " +
      "blurs it, and the report that it is no longer focused comes from the " +
      "element. Entered apart from `peekDriverKeyboard` because the two " +
      "effects are two decisions; a row covers the relay it names.",
  },
  {
    relay: "createPresence.exit",
    wrote: "createPresence.presentState",
    outside: "layout",
    measures:
      "@corvu-next/presence — whether a closing element has an exit " +
      "animation to play. The animation is declared for the state the " +
      "element MOVES to (`[data-closed]`, a closed class), so the effect " +
      "reads the element's computed `animation-name` and `display` after " +
      "the flush's DOM writes have landed and writes `hidden` when there " +
      "is nothing to wait for; with an animation it writes nothing and the " +
      "element's own `animationend` ends the hiding. Nothing in the graph " +
      "holds the style the element is about to carry, so a reader that " +
      "folds `open` with the presence runs once on the close and once on " +
      "the measurement. Opening is derived and costs nothing — a tear on " +
      "an OPEN is not this row.",
  },
];

/** Is this finding a measurement relay the ledger names — Solid's own grade,
 *  the code, and a {@link MEASUREMENT_RELAY_TEARS} row for the relay AND the
 *  node it wrote? All four must hold: an `info` grade alone is not a pass,
 *  and a row matches only the write it was entered for. */
export function isLedgeredMeasurementTear(
  event: SolidDiagnosticFields,
): boolean {
  if (event.severity !== "info") return false;
  if (event.code !== "EFFECT_RELAY_TEAR") return false;
  const data = event.data;
  if (typeof data !== "object" || data === null) return false;
  if (!("relay" in data) || !("wrote" in data)) return false;
  const { relay, wrote } = data;
  return MEASUREMENT_RELAY_TEARS.some(
    (entry) => entry.relay === relay && entry.wrote === wrote,
  );
}

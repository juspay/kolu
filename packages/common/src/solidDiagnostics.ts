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

/** IS THIS FINDING ADVISORY? Exactly one shape is, and this is the question
 *  BOTH lanes ask — the unit judge (`@kolu/solid-test-setup/setup`) and the
 *  e2e one (`packages/tests/support/solidDevBuild.ts`) call this function
 *  itself, so they cannot drift: an `EFFECT_RELAY_TEAR` graded `info` whose
 *  relay AND written node are named by one {@link MEASUREMENT_RELAY_TEARS}
 *  row. All four must hold, and a row matches only the write it was entered
 *  for.
 *
 *  A measurement reads layout, focus or time — facts no signal holds — so its
 *  reading cannot become a memo, and "the tear is the cost of measuring" is
 *  Solid's own repair text for that shape (`@solidjs/signals` 2.0.4
 *  `dev.attribution.js:1222-1229`).
 *
 *  `info` IS NOT A BLANKET PASS, and an `info` relay tear is not one either —
 *  that is what the ledger replaced. Solid grades a relay `info` whenever it
 *  declines to escalate: a copy into a signal with other writers, an apply
 *  arm that ignores its argument (`dev.attribution.js:1203-1207` reads the
 *  arm's ARITY, not what it reads), a tear seen fewer than three times. A
 *  write deferred out of the flush therefore buys exactly the grade a real
 *  measurement earns, which is how a deferral used to pass for one. An
 *  unlisted relay fails, and listing one is a decision taken in
 *  {@link MEASUREMENT_RELAY_TEARS} with the outside-the-graph fact it reads
 *  named.
 *
 *  EVERY OTHER CODE FAILS AT ANY GRADE. Solid grades
 *  `EFFECT_WRITES_OWN_SOURCE` by cycle length (`links.length === 1 ? "warn" :
 *  "info"`, `dev.attribution.js:1054`), so a cycle relayed through two
 *  effects is `info` while Solid's own repair text says to derive them in
 *  memos and drop the writes; `FALLBACK_FLASH` and `OPTIMISTIC_REVERTED` are
 *  always `info`. `error` and `warn` fail too, and so does an event carrying
 *  NO grade: a shape this module does not know is a finding it must not wave
 *  through. None of that is a softer gate — a derivable relay is `warn` from
 *  its first sighting, and a repeated one escalates to `warn` at three
 *  (`dev.attribution.js:1205-1217`).
 *
 *  WHAT THE LANES DO NOT SHARE is the sonner allowance, and the headers that
 *  once claimed otherwise were wrong: the e2e lane waves the toaster's
 *  library memo through ({@link isSonnerToasterListMemo}, composed into that
 *  lane's `isAllowedDiagnostic`), while the unit lane fails it unless a test
 *  pins it per-test through `takeSolidDiagnostics`. */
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

/**
 * THE ONE JUDGED SET: the options every kolu lane installs Solid's attribution
 * engine with.
 *
 * `attribution.enable()` is what turns the engine's 19 codes on at all, and
 * each lane has its own caller — `@kolu/solid-test-setup/setup` under vitest,
 * `packages/client/src/solidDiagnosticsExpose.ts` in the `solid-dev` build
 * that `ci::e2e-solid-dev` serves. They must judge the SAME set, or a finding
 * is a red unit test on one machine and a silent pass in the browser, so the
 * options live here, in the module both sides already share, rather than in
 * either caller's package. This is also the ONE place the judged set is
 * enumerated: the lanes point here rather than restating it.
 *
 * WHAT IS FOLDED OFF, AND WHY ONLY THESE. Every check named off here judges
 * the CLOCK of the machine that ran it; every check left on judges the code.
 *
 *   - The three that read the clock as a cost are named one by one, because
 *     `checks: false` would take six at once (`resolveHold`,
 *     `dev.attribution.js:3163-3170`) and each key is independent
 *     (`types/core/attribution.d.ts:413-483`). `hotRuns: false` (120 runs in
 *     1000ms) kills TWO codes, `HOT_SCOPE_RERUNS` and `HOT_SCOPE_FANOUT`,
 *     which is emitted from the same window (`:568,631`). `hotTime: false`
 *     is `HOT_SCOPE_TIME` (8ms of self-time in 1000ms) and
 *     `wastedRecompute: false` is `WASTED_RECOMPUTE` (5 runs, 80% unchanged,
 *     2ms of compute).
 *   - `holds: false` turns off FOUR codes, not one. Two are its own:
 *     `SILENT_HOLD` (a write held ≥100ms, `dev.attribution.js:1725`) and
 *     `UNTRACKED_ASYNC_HANDLER`, whose guard is `options.holds` as well
 *     (`:2800-2802`). Two more go with them because they are verdicts ON a
 *     recorded hold, and no hold is recorded: `trackHoldStart` returns before
 *     it opens a state (`:1725`), so the end path takes its "hold tracking is
 *     off" exit (`:1750-1756`) and reaches neither `checkStackedHolds`
 *     (`:1832`, `STACKED_HOLDS`) nor the long-hold verdict. `waterfalls`
 *     (`ASYNC_WATERFALL`, ≥50ms a flight) and `longHolds` (`LONG_HOLD`) are
 *     named anyway, because each is a key a reader can check against the
 *     engine. Every one of these times a REAL WAIT — a daemon answering, a
 *     fixture's timer, a loaded CI box — so they would fail an e2e scenario
 *     or a test for the latency of the machine it ran on, not for anything in
 *     the code.
 *
 * THE THREE COUNT CHECKS STAY ON, which is why `checks: false` is not used:
 * `wideDeps` is a dependency COUNT (200 sources on one scope), `unstableMemos`
 * a number of CONSECUTIVE equal-but-new memo outputs (four) and `fanOut` a
 * subscriber COUNT (250), gating the RUNTIME's `HUGE_FAN_OUT` at a threshold
 * below the core's always-on 2000 (`:430-439`). None of them reads a clock, so
 * each fires on the graph a diff built and not on how fast the box ran it.
 * `UNSTABLE_MEMO_OUTPUT` in particular names the memo whose equality gate
 * never closes — the class this migration kept hitting by hand.
 *
 * `graphGrowth` and `abandonedFlights` are LEFT AT THEIR DEFAULTS, on. Neither
 * times a wait. `GRAPH_GROWTH` compares owner, computation, signal and edge
 * counts over three consecutive visits to the same ROUTE and fires only when
 * every series climbs to 1.25× (`:2165-2240`); kolu has no router and no
 * `withOrigin`, so no navigation ever carries a route and the check is inert.
 * `ABANDONED_FLIGHTS` fires when ONE async source supersedes three flights
 * inside 1000ms (`:2256-2290`) — the request-per-keystroke shape, which a
 * fast machine makes more likely, not less: it judges the code, not the clock.
 *
 * WHAT STAYS ON is everything a diff can cause: the runtime's own codes (of
 * which `fanOut` lowers one threshold, `HUGE_FAN_OUT`, to 250 subscribers)
 * plus TEN of the engine's nineteen — `EFFECT_WRITES_OWN_SOURCE`,
 * `EFFECT_RELAY_TEAR`, `IMMUTABLE_UPDATE_IN_STORE`, `UNSTABLE_LIST_IDENTITY`,
 * `FALLBACK_FLASH`, `OPTIMISTIC_REVERTED`, `GRAPH_GROWTH`,
 * `ABANDONED_FLIGHTS`, `WIDE_SCOPE_DEPS` and `UNSTABLE_MEMO_OUTPUT`. Off are
 * the other nine: `HOT_SCOPE_RERUNS`, `HOT_SCOPE_FANOUT`, `HOT_SCOPE_TIME`,
 * `WASTED_RECOMPUTE`, `SILENT_HOLD`, `UNTRACKED_ASYNC_HANDLER`, `LONG_HOLD`,
 * `ASYNC_WATERFALL` and `STACKED_HOLDS`. `fallbackFlashes` is left at its
 * default on purpose: its 150ms window judges a fallback that was shown and
 * taken away, which is a boundary's shape rather than the machine's speed, and
 * it found eight real sites in this repository. DECIDED: it therefore fails
 * both judges — `FALLBACK_FLASH` is always graded `info`, and `info` is
 * advisory only for `EFFECT_RELAY_TEAR`, so a flash fails the unit lane's
 * `afterEach` and the `solid-dev` e2e lane alike. That is intended: a flashed
 * fallback is a defect to fix, not a note to print.
 *
 * `log: false` turns off the per-re-run console print only. Every finding
 * still reaches `OBSERVE.diagnostics`, which is what both lanes read.
 *
 * THE KEYS ARE HELD TO THE ENGINE in two places, neither of them a type in
 * this module: `default.nix`'s `mkClientDist` fails the build unless
 * `wastedRecompute` is still an option of the installed `dev.attribution.js`
 * (it is also the string that proves this `enable()` call never reached a
 * shipped bundle), and `@kolu/solid-test-setup/setup` — the lane that has
 * `solid-js` — pins every key against Solid's own `AttributionOptions`.
 */
export const SOLID_ATTRIBUTION_OPTIONS = {
  log: false,
  hotRuns: false,
  hotTime: false,
  wastedRecompute: false,
  holds: false,
  longHolds: false,
  waterfalls: false,
} as const;

/**
 * The deferred-apply ban — an effect's second function does the work itself.
 *
 * Solid 2 grades what an effect does. A write made from an effect's apply arm
 * whose value came out of that effect's own compute is a TEAR: the frame
 * between the compute and the write is one nobody asked for, and the engine
 * says so (`EFFECT_RELAY_TEAR`, `reactivity-diagnostics/SKILL.md`). Its repair
 * is one of three: DERIVE the value (`createMemo`, the function form of
 * `createSignal`, `createStore(fn, seed)`), WRITE IT WHERE THE CAUSE IS
 * WRITTEN (the handler, setter or stream callback that moved the source), or —
 * when the value really comes from outside the graph — MEASURE IT INLINE and
 * accept the `info` the engine grades a measurement with.
 *
 * What it is NOT is a scheduling problem. Wrapping the same write in
 * `onSettled`, `onFlush`, `queueMicrotask`, a timer or `requestAnimationFrame`
 * moves it past the frame the diagnostic was pointing at, so the drain comes
 * back empty and the graph is exactly as torn as it was — with the tear now
 * landing a task later, where no diagnostic and no test can name it. The same
 * goes for `runWithOwner(null, …)` around the write: it buys an unowned scope
 * in which `REACTIVE_WRITE_IN_OWNED_SCOPE` cannot fire, which is silence, not
 * repair. `CHEATSHEET.md` § Advanced gives `runWithOwner(null, …)` exactly one
 * use — "Detach a root from its parent (module singletons, external
 * integrations only)" — and that use is spelled `createRoot`.
 *
 * Sixteen deferred writes and nine scheduled callbacks shipped in the Solid 2
 * port before this scan existed, each with a comment explaining why its frame
 * was now clean. Nothing in the toolchain could see them: a `queueMicrotask`
 * inside an effect callback is ordinary TypeScript, biome has no opinion on
 * it, and the diagnostics gate the dev lane runs is precisely the thing the
 * deferral satisfies. So the rule is enforced the way the other whole-repo
 * claims are: by scanning.
 *
 * **The position.** The SECOND argument of `createEffect` and
 * `createRenderEffect` — the apply arm — in full, nested callbacks included.
 * A deferral two closures deep inside the arm is the same deferral; it is the
 * arm that owns the frame. The compute arm is not a position: a read there is
 * the sanctioned way to take a value into the apply phase, and an `onSettled`
 * at a component's body level is Solid's own setup/teardown primitive.
 *
 * **The names.** `queueMicrotask`, `setTimeout`, `setInterval` and
 * `requestAnimationFrame` as plain globals or through `window.` /
 * `globalThis.` / `self.`; `onSettled` and `onFlush` matched by IMPORT, as the
 * sibling scans match theirs, because both are ordinary words this repo
 * already uses as parameter and property names.
 *
 * **`runWithOwner(null, …)`.** A hit wherever it appears — not only inside an
 * effect — unless its callback is a `createRoot(…)` call, with or without the
 * `return` of a block body. That one shape is the detached-root idiom
 * `detachedRoot.ts` is built from; every other shape is an owner escape hatch.
 * A `runWithOwner(owner, …)` with a captured owner is not a position at all:
 * re-entering an owner you hold is how the kit returns from an `await`.
 *
 * **The ledger** (`DEFERRAL_ALLOWLIST`). A timer is not always a hiding
 * place: a grace period, a flash's duration, a membership bound, the frame a
 * CSS transition needs, the frame the layout needs before a camera can pan,
 * the microtask the browser's MutationObserver checkpoint ends on — each of
 * those waits on something the graph does not contain, exactly as a
 * measurement reads something the graph does not contain. Those cannot be
 * derived away, so they are not defects; what they owe is the same thing the
 * review asks of the M effects (item 6): to be NAMED, with what the wait is
 * on. The ledger is that list, and a deferral is a hit until a row says what
 * it waits for. Among its rows is the one the review itself
 * granted: `Terminal.tsx`'s refocus takes all four reactive facts in its
 * compute and leaves "only the DOM `focus()` in the microtask" — the ban is
 * on a deferral "used to move a reactive read or write out of an effect's
 * second function", and that one moves neither.
 *
 * A row is a STANDING JUDGEMENT about ONE CALL SITE: its file, its kind of
 * deferral and, PINNED, the exact body it defers. A row that named only the
 * file and the kind would keep speaking after the body it was written about
 * was rewritten into the very defect this scan exists for, and would license
 * every later timer or frame a neighbour drops into the same file — the
 * judgement a reviewer made is about what THIS callback does and waits on,
 * and nothing else. Edit the body and the row stops speaking for it; add a
 * second timer beside it and the gate asks for its own sentence. A deferral
 * in a file with no row, of a kind no row covers, or with a body no row
 * quotes, fails; so does every `runWithOwner(null, …)`, which has one
 * sanctioned shape and no row.
 *
 * **Residual risk.** A body is matched as text, one-lined, so reformatting a
 * blessed callback — or renaming anything inside it — costs the row an edit
 * the reviewer must re-make. An apply arm passed as a named
 * reference (`createEffect(dep, applyIt)`) is not inspected, the same hole
 * the effect-cleanup scan documents — the body is somewhere else. A deferral
 * reached through a helper of the repo's own (`defer(() => write())`) is a
 * hit only where that helper's own `setTimeout` is written. A namespace
 * import (`solid.createEffect(…)`) reads as a method call on an object of its
 * own. And an arm wrapped in parentheses or an `as` cast is still an arm, but
 * the deferral inside it is found all the same: this scan reads the whole
 * argument span rather than the arrow's body, so only the span's boundaries
 * have to be right.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { blankComments, blankNonCode } from "./runEdges";

/** The effect factories whose second argument is the apply arm. */
const EFFECTS: ReadonlySet<string> = new Set([
  "createEffect",
  "createRenderEffect",
]);

/** The deferrals that are platform globals. A timer is a timer whichever of
 *  the two it is, so `setInterval` joins `setTimeout`. */
const GLOBAL_DEFERRALS: readonly string[] = [
  "queueMicrotask",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
];

/** The deferrals that are Solid's own exports, matched by import. */
const SOLID_DEFERRALS: readonly string[] = ["onSettled", "onFlush"];

/** The Solid names this scan resolves through the import clause. */
const TRACKED: ReadonlySet<string> = new Set([
  ...EFFECTS,
  ...SOLID_DEFERRALS,
  "runWithOwner",
  "createRoot",
]);

/** The modules whose exports are Solid's own. `solid-js` re-exports the
 *  signals package, and a few files reach for it directly. */
const SOLID_MODULE = /^(?:solid-js|@solidjs\/signals)$/;

/** `import { a, b as c } from "solid-js"` — the clause and the specifier. */
const IMPORT_CLAUSE =
  /import\s*(?:type\s+)?\{([^{}]*)\}\s*from\s*["']([^"']+)["']/g;

/** `const { onSettled } = await import("solid-js")` — the dynamic spelling. */
const DYNAMIC_IMPORT =
  /\{([^{}]*)\}\s*=\s*(?:await\s+)?import\(\s*["']([^"']+)["']\s*\)/g;

/** Why a site offends: `deferred`, a scheduling call inside an apply arm;
 *  `detached`, a `runWithOwner(null, …)` that does not build a root. */
export type DeferredApplyReason = "deferred" | "detached";

export interface DeferredApplyHit {
  /** Repo-relative path, POSIX separators. Empty from the source-only scan. */
  readonly path: string;
  /** 1-based line number of the offending call. */
  readonly line: number;
  /** The enclosing effect's `name` option, or `""` for a `runWithOwner` hit
   *  and for an effect that carries no name. */
  readonly effect: string;
  /** The offending call: `queueMicrotask`, `onSettled`, `runWithOwner`, … */
  readonly deferral: string;
  /** The deferred callback — the offending call's first argument — trimmed
   *  and collapsed onto one line. */
  readonly body: string;
  /** Which rule it broke. */
  readonly reason: DeferredApplyReason;
}

/** One call site's standing judgement: THIS deferred body, of THIS kind, in
 *  THIS file, is a wait on something outside the graph. One row speaks for
 *  one body — see the header. */
export interface DeferralAllowance {
  readonly path: string;
  readonly deferral: string;
  /** The exact deferred body this row speaks for, one-lined. REQUIRED of
   *  every row: the judgement a reviewer made is about what this callback
   *  does, and a row that named only the file and the kind would go on
   *  speaking for the next timer somebody adds beside it. Edit the body and
   *  the row stops speaking for it. */
  readonly body: string;
  /** What the wait is on, and why it cannot be derived. */
  readonly why: string;
}

export const DEFERRAL_ALLOWLIST: readonly DeferralAllowance[] = [
  {
    path: "packages/client/src/terminal/Terminal.tsx",
    deferral: "queueMicrotask",
    body: "() => focusOnSelection(touch)",
    why: "the DOM act alone. The refocus effect takes all four reactive facts — the focus claim, the nonce, visibility and the pointer kind — in its compute, and `focusOnSelection` reads a plain reference and calls `terminal.focus()`: no reactive read, no write, nothing to tear. The microtask exists so the focus lands after the browser's own focus-after-removal default (review Fable-1, item 1b: leave only the DOM `focus()` in the microtask). The body is pinned: the same site, a month earlier, re-read `props.focused`, `props.visible` and `isTouch()` in here, and that is the defect this scan exists for.",
  },
  {
    path: "packages/client/src/comments/highlightOverlay.ts",
    deferral: "queueMicrotask",
    body: "() => { queued = false; if (disposed) return; applyCurrentHighlights(host, opts.comments()); if (scroll.request()) setDomTick((n) => n + 1); }",
    why: "the MutationObserver checkpoint. The microtask is inside the observer's own callback, not in the effect's frame — the reads it makes are already outside the window, and what it waits for is the browser finishing this batch of observers, which is a boundary the graph does not have.",
  },
  {
    path: "packages/client/src/comments/highlightOverlay.ts",
    deferral: "requestAnimationFrame",
    body: '() => { const fresh = match ? rangeFromOffsets(root, match.start, match.end) : null; if (fresh) { const startContainer = fresh.startContainer; const el = startContainer.nodeType === Node.ELEMENT_NODE ? (startContainer as Element) : startContainer.parentElement; el?.scrollIntoView({ block: "center", behavior: "smooth" }); } scroll.clear(); }',
    why: "the virtualizer's layout. The jump re-resolves its Range after Pierre's virtualizer has settled into the new file; scrolling on the render tick lands on a stale node. The arm hands back the cleanup that cancels the frame, and the request is released by the act that serves it — a frame that never runs leaves it standing for whoever serves it next.",
  },
  {
    path: "packages/client/src/CommandPalette.tsx",
    deferral: "requestAnimationFrame",
    body: '() => { frame = undefined; const el = inputRef(); if (!el) return; if (leaf.kind === "value") el.select(); else el.focus(); }',
    why: "the browser's own focus default, and corvu's focus trap, both of which land a frame after the open. A resolved deep link is the sole focus owner, and it claims the input after them or not at all. The frame does nothing else: it reads the input ref signal and calls `select()` or `focus()` on the element, writing no reactive state. The arm hands back the cleanup that cancels it.",
  },
  {
    path: "packages/client/src/CommandPalette.tsx",
    deferral: "requestAnimationFrame",
    body: "() => { frame = requestAnimationFrame(() => { frame = undefined; inputRef()?.focus(); }); }",
    why: "the same two landings, one frame further out: corvu's trap takes the input at every open edge, so the root list's own claim waits out both the browser default and the trap before it lands. The outer frame only arms the inner one and keeps the handle, so a palette torn down inside the window takes its claim with it.",
  },
  {
    path: "packages/client/src/CommandPalette.tsx",
    deferral: "requestAnimationFrame",
    body: "() => { frame = undefined; inputRef()?.focus(); }",
    why: "the inner half of that same double frame — the act itself, once corvu's trap has had its edge. It reads the input ref signal and calls `focus()` on the element, and writes no reactive state; the handle it clears is the one the arm's cleanup cancels.",
  },
  {
    path: "packages/client/src/canvas/TerminalCanvas.tsx",
    deferral: "requestAnimationFrame",
    body: "() => viewport.centerOnTile(layout)",
    why: "the canvas's layout. The camera pans to a newly requested tile once the tiles have been laid out at their new size: `centerOnTile` is measured against the viewport's OWN size, which does not exist before the frame, so what the frame writes is not the compute's value relayed. The arm hands back the cleanup that cancels the frame.",
  },
  {
    path: "packages/client/src/canvas/TerminalCanvas.tsx",
    deferral: "requestAnimationFrame",
    body: '() => { if (target.kind === "tile") viewport.centerOnTile(target.layout); else viewport.panTo(target.x, target.y); }',
    why: "the same layout, at first mount: the restored tile or the bounding box of the restored canvas is panned to only once the canvas has laid out at its new size, because both pans are measured against the viewport's own size. The arm hands back the cleanup that cancels the frame.",
  },
  {
    path: "packages/client/src/canvas/tileSeen.ts",
    deferral: "setTimeout",
    body: "() => { timer = undefined; released = true; setLetGo(true); }",
    why: "the grace period itself (`SEEN_HOLD_MS`). The let-go is caused by the passage of time, not by the compute that armed it: a tile seen again inside the window cancels the timer, and the primitive's `onCleanup` cancels a pending one with its owner.",
  },
  {
    path: "packages/client/src/conductor/WorkCard.tsx",
    deferral: "requestAnimationFrame",
    body: '() => { frame = undefined; const question = want.ask === null ? undefined : askBoxes.get(want.ask); (question ?? card).scrollIntoView({ block: "nearest" }); if (card.hasAttribute("data-flash")) { card.removeAttribute("data-flash"); void card.offsetWidth; } card.setAttribute("data-flash", ""); }',
    why: "the frame that lays the card out — a card the listing has just opened has no box to scroll to until then. What the frame does is DOM end to end: it measures the box to scroll to and sets the `data-flash` attribute the stylesheet animates once (`index.css`), so no reactive state is written there and the ring ends with the animation rather than with a timer.",
  },
  {
    path: "packages/client/src/conductor/WorkColumn.tsx",
    deferral: "setTimeout",
    body: "unpickWork",
    why: "the membership bound (`MEMBERSHIP_BOUND_MS`): a picked work that is still absent when the wait runs out is let go. The wait is the claim, and the arm hands back the cleanup that clears it, so a work that comes back inside the bound is never let go.",
  },
  {
    path: "packages/client/src/host/dragClickGuard.ts",
    deferral: "requestAnimationFrame",
    body: "() => { frame = undefined; armed = false; }",
    why: "the one frame in which the browser delivers the click that ends a drag. The guard disarms when that frame has passed — a microtask would come before that click, a timer would outlast it. Nothing reactive is written in the frame: the latch is a plain flag, and `onCleanup` disarms it with its owner.",
  },
  {
    path: "packages/client/src/settings/useTips.ts",
    deferral: "setTimeout",
    body: "() => setOpeningSecondPassed(true)",
    why: "the app's opening second over a new workspace (`STARTUP_TIP_DELAY_MS`). The startup tip waits out one second of wall-clock time after the FIRST TERMINAL appears, so the first thing a new workspace shows is the workspace; a duration the product states is not a value any compute can hold, and the arm that arms it writes nothing itself. It is armed once — the plain handle refuses a second arming — and `onCleanup` clears a pending one with the triggers, so a disposed root never fires into a gone view.",
  },
  {
    path: "packages/client/src/terminal/useSessionRestore.ts",
    deferral: "setTimeout",
    body: `() => { disarmDeadline(); plan.latch.expireRestoredActive(); toast.error( \`Restore reported terminal \${answered} as active, but it never appeared on this host — seeding the view without it\`, ); noteExpiration((n) => n + 1); }`,
    why: "the restore deadline (`ANSWERED_TILE_DEADLINE_MS`). A stale answer that never arrives is turned into a conservative seed and a loud report when the bound runs out; an answer that does arrive disarms it, as does `onCleanup`.",
  },
  {
    path: "packages/client/src/useDeepLinks.ts",
    deferral: "setTimeout",
    body: '() => { if (useWorkAt(link.work) !== undefined) return; toast.error( "That piece of work isn\'t in kolu — it may have finished and been let go.", ); }',
    why: "the membership bound: a deep link whose work never lands is given up on, loudly, at a stated time. The question is answered AT expiry by asking the works mirror itself — a work that is there returns silently — so no plain copy of \"already answered\" exists, and the arm hands back the cleanup that clears the timer when the link is superseded.",
  },
  {
    path: "packages/client/src/useDeepLinks.ts",
    deferral: "setTimeout",
    body: "() => { if (armedRoute !== route) return; disarmResolved(); const target = store.getMetadata(route.terminalId); if (target && codeRouteAwaitingRepo(route, target.git.kind)) { toast.error( \"Couldn't open that file — that terminal's git repository never resolved.\", ); } else if (!listIsAuthoritative()) { toast.error( `Couldn't open that link — that host's daemon isn't running.`, ); } else { toast.error(\"Couldn't reach the host for that link in time.\"); } }",
    why: "the same bound for a route: a deep link whose host or git sensor never settles is given up on at a stated time, with the message chosen from what is true WHEN THE WAIT RUNS OUT rather than when it started. A route that resolves inside the bound disarms the timer, as does the arm's cleanup.",
  },
  {
    path: "packages/surface/src/solid/gracedDown.ts",
    deferral: "setTimeout",
    body: "() => setElapsed(now)",
    why: "the grace window this primitive exists to impose: when the window ends it records WHICH down spell outlived it (`now`, that spell's identity), which is a fact about elapsed time and nothing else; whether the spell is still the current one is derived (`spell() === elapsed()`). The arm's cleanup cancels the window when the spell ends or the owner goes.",
  },
];

const lineOf = (code: string, index: number): number =>
  code.slice(0, index).split("\n").length;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Local name → the Solid export it stands for, for every Solid import in
 *  `code`. `import { createEffect as fx }` binds `fx` to `createEffect`. */
function solidLocals(code: string): Map<string, string> {
  const locals = new Map<string, string>();
  const take = (clause: string, specifier: string): void => {
    if (!SOLID_MODULE.test(specifier)) return;
    for (const part of clause.split(",")) {
      const [imported, local] = part.split(" as ").map((s) => s.trim());
      const exported = (imported ?? "").replace(/^type\s+/, "").trim();
      if (!TRACKED.has(exported)) continue;
      locals.set(
        local !== undefined && local !== "" ? local : exported,
        exported,
      );
    }
  };
  for (const match of code.matchAll(IMPORT_CLAUSE))
    take(match[1] ?? "", match[2] ?? "");
  for (const match of code.matchAll(DYNAMIC_IMPORT))
    take(match[1] ?? "", match[2] ?? "");
  return locals;
}

/** The top-level, comma-separated members of the bracketed group opening at
 *  `open` — a call's arguments, or an object literal's properties — as
 *  `[start, end)` spans into `code`. `null` when the bracket never closes. */
function argumentSpans(
  code: string,
  open: number,
): readonly (readonly [number, number])[] | null {
  const spans: (readonly [number, number])[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) {
        if (code.slice(start, i).trim() !== "") spans.push([start, i]);
        return spans;
      }
    } else if (ch === "," && depth === 1) {
      spans.push([start, i]);
      start = i + 1;
    }
  }
  return null;
}

/** The index of the `(` that calls the name ending at `after`, or `null` when
 *  the name is not called there. An explicit type-argument list
 *  (`createEffect<number>(…)`) is stepped over; a statement boundary abandons
 *  the search, so a bare `a < b` cannot be taken for a call. */
function callOpenParen(code: string, after: number): number | null {
  let i = after;
  while (/\s/.test(code[i] ?? "")) i += 1;
  if (code[i] === "<") {
    let depth = 0;
    for (; i < code.length; i += 1) {
      const ch = code[i] ?? "";
      if (ch === "<") depth += 1;
      else if (ch === ">" && code[i - 1] !== "=") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      } else if (ch === ";" || ch === "{" || ch === "}") return null;
    }
    if (depth !== 0) return null;
    while (/\s/.test(code[i] ?? "")) i += 1;
  }
  return code[i] === "(" ? i : null;
}

/** Every call of `local` in `code` that is a call, as
 *  `[name index, first argument span]`. The optional `window.` /
 *  `globalThis.` / `self.` prefix is part of the match, so the global
 *  deferrals are found under both spellings. */
function callsOf(
  code: string,
  local: string,
): readonly (readonly [number, readonly [number, number] | null])[] {
  const pattern = new RegExp(
    `(^|[^.\\w$])(?:(?:window|globalThis|self)\\s*\\.\\s*)?${local}(?![\\w$])`,
    "g",
  );
  const out: (readonly [number, readonly [number, number] | null])[] = [];
  for (const match of code.matchAll(pattern)) {
    const head = match.index + (match[1] ?? "").length;
    const open = callOpenParen(code, match.index + match[0].length);
    if (open === null) continue;
    out.push([head, argumentSpans(code, open)?.[0] ?? null]);
  }
  return out;
}

/** The `name` option of the effect whose argument spans are `spans`, read
 *  from the view that kept its string literals. The options bag is the THIRD
 *  argument: a two-argument effect carries no name, and reading its apply arm
 *  for one would find any `name:` property the body happens to build. */
function effectName(
  text: string,
  spans: readonly (readonly [number, number])[],
): string {
  const options = spans[2];
  if (options === undefined) return "";
  const match = /\bname\s*:\s*["']([^"']*)["']/.exec(
    text.slice(options[0], options[1]),
  );
  return match?.[1] ?? "";
}

/** Whether `callback` — the second argument of a `runWithOwner(null, …)` — is
 *  the one sanctioned shape: an inline function whose WHOLE body is a single
 *  `createRoot(…)` call, returned or not. A body that builds a root and then
 *  does something else is not that shape: the something else is what the
 *  detach is buying. */
function buildsRoot(callback: string, createRoot: string): boolean {
  let body = callback.trim();
  const arrow = body.indexOf("=>");
  if (arrow === -1) return false;
  body = body.slice(arrow + 2).trim();
  if (body.startsWith("{")) {
    if (!body.endsWith("}")) return false;
    body = body
      .slice(1, -1)
      .trim()
      .replace(/^return\b/, "")
      .trim();
  }
  body = body.replace(/;$/, "").trim();
  if (!body.startsWith(createRoot)) return false;
  const open = callOpenParen(body, createRoot.length);
  if (open === null) return false;
  // The call's own closing parenthesis must be the body's last character.
  let depth = 0;
  for (let i = open; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return i === body.length - 1;
    }
  }
  return false;
}

/** Every deferred apply and every detached owner in `source`, with 1-based
 *  line numbers. Comments and string literals are blanked for the structural
 *  reading — this ban is NAMED in prose in several files, including this one
 *  and its test — while the names and bodies reported come from the view that
 *  kept the literals. Both views share offsets. */
export function findDeferredApplyHits(source: string): DeferredApplyHit[] {
  const code = blankNonCode(source);
  const text = blankComments(source);
  const locals = solidLocals(text);
  const hits: DeferredApplyHit[] = [];

  const deferrals = new Map<string, string>();
  for (const name of GLOBAL_DEFERRALS) deferrals.set(name, name);
  for (const [local, exported] of locals)
    if ((SOLID_DEFERRALS as readonly string[]).includes(exported))
      deferrals.set(local, exported);

  // Every deferral in the file, once, then attributed to the apply arms that
  // lexically contain it. An arm nested in another arm hits twice — which is
  // what it is: two effects, one deferral each to answer for.
  const scheduled: {
    index: number;
    deferral: string;
    body: string;
  }[] = [];
  for (const [local, canonical] of deferrals)
    for (const [head, first] of callsOf(code, local))
      scheduled.push({
        index: head,
        deferral: canonical,
        body: first === null ? "" : oneLine(text.slice(first[0], first[1])),
      });

  for (const [local, exported] of locals) {
    if (!EFFECTS.has(exported)) continue;
    for (const match of code.matchAll(
      new RegExp(`(^|[^.\\w$])${local}(?![\\w$])`, "g"),
    )) {
      const open = callOpenParen(code, match.index + match[0].length);
      if (open === null) continue;
      const spans = argumentSpans(code, open);
      if (spans === null) continue;
      const apply = spans[1];
      if (apply === undefined) continue;
      const name = effectName(text, spans);
      for (const call of scheduled) {
        if (call.index < apply[0] || call.index >= apply[1]) continue;
        hits.push({
          path: "",
          line: lineOf(code, call.index),
          effect: name,
          deferral: call.deferral,
          body: call.body,
          reason: "deferred",
        });
      }
    }
  }

  const detach = [...locals].find(
    ([, exported]) => exported === "runWithOwner",
  );
  if (detach !== undefined) {
    const createRoot =
      [...locals].find(([, exported]) => exported === "createRoot")?.[0] ??
      "createRoot";
    for (const match of code.matchAll(
      new RegExp(`(^|[^.\\w$])${detach[0]}(?![\\w$])`, "g"),
    )) {
      const head = match.index + (match[1] ?? "").length;
      const open = callOpenParen(code, match.index + match[0].length);
      if (open === null) continue;
      const spans = argumentSpans(code, open);
      const owner = spans?.[0];
      const callback = spans?.[1];
      if (owner === undefined) continue;
      const ownerText = code.slice(owner[0], owner[1]).trim();
      if (ownerText !== "null" && ownerText !== "undefined") continue;
      const body =
        callback === undefined
          ? ""
          : oneLine(text.slice(callback[0], callback[1]));
      if (buildsRoot(body, createRoot)) continue;
      hits.push({
        path: "",
        line: lineOf(code, head),
        effect: "",
        deferral: "runWithOwner",
        body,
        reason: "detached",
      });
    }
  }

  return hits.sort((a, b) => a.line - b.line);
}

/** Directories with nothing to police — the same shortlist the sibling scans
 *  use. */
const SKIPPED = new Set(["node_modules", "dist", ".astro"]);

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIPPED.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
}

/** Whether the ledger carries a standing judgement for this file, this kind
 *  of deferral AND this exact body. It can speak for a `runWithOwner` too,
 *  the mechanism being one, and today it says nothing about one: detaching
 *  has a sanctioned shape, and a site that wants another owes a reviewer's
 *  sentence here. */
export function isAllowedDeferral(hit: DeferredApplyHit): boolean {
  return DEFERRAL_ALLOWLIST.some(
    (allowed) =>
      allowed.path === hit.path &&
      allowed.deferral === hit.deferral &&
      allowed.body === hit.body,
  );
}

/** Scan every TypeScript file under `packages/` and `website/` — production,
 *  tests and testlibs alike. A test that defers the write it is checking
 *  proves the deferral, not the repair. */
export function collectDeferredApplyHits(repoRoot: string): DeferredApplyHit[] {
  const files: string[] = [];
  for (const root of ["packages", "website"]) {
    const dir = path.join(repoRoot, root);
    if (statSync(dir).isDirectory()) walk(dir, files);
  }
  const out: DeferredApplyHit[] = [];
  for (const full of files.sort()) {
    const file = path.relative(repoRoot, full).split(path.sep).join("/");
    for (const hit of findDeferredApplyHits(readFileSync(full, "utf8"))) {
      const placed = { ...hit, path: file };
      if (!isAllowedDeferral(placed)) out.push(placed);
    }
  }
  return out;
}

/** Throw unless every apply arm does its own work and every detached owner
 *  builds a root. */
export function validateDeferredApplyHits(
  hits: readonly DeferredApplyHit[],
): void {
  if (hits.length === 0) return;
  const listing = (reason: DeferredApplyReason): string =>
    hits
      .filter((h) => h.reason === reason)
      .map(
        (h) =>
          `  ${h.path}:${h.line}  ${h.deferral}  ${h.effect === "" ? "" : `${h.effect}  `}${h.body}`,
      )
      .join("\n");
  const deferred = listing("deferred");
  const detached = listing("detached");
  const parts: string[] = [];
  if (deferred !== "")
    parts.push(
      "a scheduled callback inside an effect's apply arm — the write still " +
        "happens a frame late, the graph is as torn as it was, and the drain is " +
        "empty because the diagnostic was outrun rather than answered:\n" +
        `${deferred}\n` +
        "Repair it where it is: DERIVE the value (`createMemo`, " +
        "`createSignal(prev => …)`, `createStore(fn, seed)`), WRITE IT IN THE " +
        "HANDLER, SETTER OR STREAM CALLBACK that writes the cause, or — when the " +
        "value comes from outside the graph — MEASURE IT INLINE in the apply arm " +
        "and let Solid grade the tear `info` (`reactivity-diagnostics/SKILL.md`, " +
        "§ `EFFECT_RELAY_TEAR`, § `EFFECT_WRITES_OWN_SOURCE`). If the wait is on " +
        "something outside the graph — a duration the product states, a frame the " +
        "browser owes — say so in `DEFERRAL_ALLOWLIST` and say what it waits on.",
    );
  if (detached !== "")
    parts.push(
      "`runWithOwner(null, …)` around something other than a `createRoot(…)` — " +
        "an unowned scope is where `REACTIVE_WRITE_IN_OWNED_SCOPE` cannot fire, " +
        "so the guard is silenced rather than satisfied:\n" +
        `${detached}\n` +
        "Move the write to the handler or the effect phase that owns it, or " +
        "register it from `onSettled` under the owner that should hold it " +
        "(`reactivity-diagnostics/SKILL.md`, § `REACTIVE_WRITE_IN_OWNED_SCOPE`). " +
        "Detaching is for roots: `runWithOwner(null, () => createRoot(fn))` " +
        "(`CHEATSHEET.md` § Advanced, `detachedRoot.ts`).",
    );
  throw new Error(parts.join("\n\n"));
}

/**
 * The element-target ban's own gate. Both directions again: the shape that
 * shipped on master and in this PR (`createResizeObserver(() => containerRef,
 * …)` over a plain `let`) must fail, and every spelling the rule asks for — a
 * signal accessor, a store read, an `Accessor` parameter, a plain value under
 * the eager `makeEventListener` — must pass. The fixtures are the real text:
 * master's `Xterm.tsx:432`, `HostSelectorStrip.tsx:725` and `TileTip.tsx:307`
 * are all one `let` away from the defect the owner hit.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  collectElementTargetHits,
  type ElementTargetHit,
  findElementTargetHits,
  validateElementTargetHits,
} from "./elementTargets";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const hits = (src: string): ElementTargetHit[] => findElementTargetHits(src);

const withObserver = (body: string): string =>
  [
    'import { createElementSize, createResizeObserver } from "@solid-primitives/resize-observer";',
    body,
  ].join("\n");

const withListener = (body: string): string =>
  [
    'import { createEventListener, makeEventListener } from "@solid-primitives/event-listener";',
    body,
  ].join("\n");

test("catches master's shape: an arrow over a plain `let`", () => {
  // `d03ff332f:packages/xterm-kit/src/solid/Xterm.tsx:432`, which this PR's
  // `:513` replaced with a signal — and `HostSelectorStrip.tsx:725` and
  // `TileTip.tsx:307` in the same words.
  const found = hits(
    withObserver(
      [
        "let containerRef: HTMLDivElement | undefined;",
        "createResizeObserver(() => containerRef, refit);",
      ].join("\n"),
    ),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.line, 3);
  assert.equal(found[0]?.call, "createResizeObserver");
  assert.equal(found[0]?.binding, "containerRef");
  assert.equal(found[0]?.reason, "accessor-over-let");
});

test("catches the `let` under each of the four names", () => {
  const observers = hits(
    withObserver(
      [
        "let el;",
        "createResizeObserver(() => el, cb);",
        "const size = createElementSize(() => el);",
      ].join("\n"),
    ),
  );
  const listeners = hits(
    withListener(
      [
        "let el;",
        "createEventListener(() => el, 'click', cb);",
        "makeEventListener(() => el, 'click', cb);",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    [...observers, ...listeners].map((h) => h.call),
    [
      "createResizeObserver",
      "createElementSize",
      "createEventListener",
      "makeEventListener",
    ],
  );
});

test("a plain `let` handed STRAIGHT to a reactive primitive is the same bug", () => {
  const found = hits(
    withObserver(["let el;", "createResizeObserver(el, cb);"].join("\n")),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.reason, "mutable-target");
});

test("…but a plain value under the eager `makeEventListener` is its own API", () => {
  const found = hits(
    withListener(
      [
        "let container;",
        "// after the await the element is in hand; this attaches once, to it",
        "makeEventListener(container, 'click', cb);",
        "makeEventListener(window, 'keydown', cb);",
        "makeEventListener(document, 'visibilitychange', cb);",
      ].join("\n"),
    ),
  );
  assert.deepEqual(found, []);
});

test("a signal accessor, a store read, a prop and an `Accessor` parameter pass", () => {
  const found = hits(
    withObserver(
      [
        "const [row, setRow] = createSignal<HTMLDivElement>();",
        "const [refs, setRefs] = createStore<{ panel?: HTMLElement }>({});",
        "let unrelated;",
        "createResizeObserver(row, (rect) => setRowWidth(rect.width));",
        "createResizeObserver(() => [...twins()], onSize);",
        "createResizeObserver(() => refs.panel, onSize);",
        "createResizeObserver(() => props.el, onSize);",
        "const measure = (target: Accessor<HTMLElement>) => createElementSize(target);",
      ].join("\n"),
    ),
  );
  assert.deepEqual(found, []);
});

test("matches the MODULE, not the name", () => {
  const found = hits(
    [
      'import { createResizeObserver } from "./ownObserver";',
      "let el;",
      "createResizeObserver(() => el, cb);",
    ].join("\n"),
  );
  assert.deepEqual(found, []);
});

test("follows a renamed import", () => {
  const found = hits(
    [
      'import { createResizeObserver as observe } from "@solid-primitives/resize-observer";',
      "let el;",
      "observe(() => el, cb);",
    ].join("\n"),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.call, "createResizeObserver");
});

test("does NOT flag the ban NAMED in prose or quoted in a message", () => {
  const found = hits(
    withObserver(
      [
        "let el;",
        "// never createResizeObserver(() => el, cb) — the target is a signal",
        'const why = "createResizeObserver(() => el, cb) reads `undefined` once";',
        "createResizeObserver(elSignal, cb);",
      ].join("\n"),
    ),
  );
  assert.deepEqual(found, []);
});

test("there is no exception for a test file or a constant stub", () => {
  // Review 75's item 4, as this review tightened it: with the recording fake
  // in `@kolu/solid-test-setup` no constant stub is needed, so none is
  // excused. A `.test.tsx` path is scanned like any other.
  const found = hits(
    withObserver(["let box;", "createElementSize(() => box);"].join("\n")),
  );
  assert.equal(found.length, 1);
});

test("names the element, the binding and the repair in the failure", () => {
  assert.throws(
    () =>
      validateElementTargetHits([
        {
          path: "packages/xterm-kit/src/solid/Xterm.tsx",
          line: 498,
          call: "createResizeObserver",
          binding: "container",
          text: "() => container",
          reason: "accessor-over-let",
        },
      ]),
    (error: Error) => {
      assert.match(error.message, /Xterm\.tsx:498/);
      assert.match(error.message, /container/);
      assert.match(error.message, /createSignal/);
      assert.match(error.message, /ref=\{setEl\}/);
      return true;
    },
  );
});

test("the real tree is clean", () => {
  validateElementTargetHits(collectElementTargetHits(repoRoot));
});

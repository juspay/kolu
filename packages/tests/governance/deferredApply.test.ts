/**
 * The deferred-apply ban's own gate. A scan is worth having only if it is
 * honest in BOTH directions, so each test here is a way this one could lie: a
 * deferral it might miss, and a legitimate spelling it might condemn. The
 * fixtures are the REAL pre-fix text of the shapes the ban was written for —
 * `hostRecency`'s `runWithOwner(null, () => onSettled(() => write()))`,
 * `Terminal.tsx`'s microtask that re-read three props, and `detachedRoot`'s
 * sanctioned detach — because a rule that does not catch the defects it was
 * written for catches nothing.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  collectDeferredApplyHits,
  DEFERRAL_ALLOWLIST,
  type DeferredApplyHit,
  findDeferredApplyHits,
  isAllowedDeferral,
  validateDeferredApplyHits,
} from "./deferredApply";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const hits = (src: string): DeferredApplyHit[] => findDeferredApplyHits(src);

const withImport = (body: string): string =>
  `import { createEffect, createRenderEffect, createRoot, onSettled, runWithOwner } from "solid-js";\n${body}`;

test("catches the old shape: a settle, detached, inside an apply arm", () => {
  // `8e0e2929d`'s `hostRecency.ts:166` and fourteen siblings, in one line.
  const found = hits(
    withImport(
      "createEffect(() => x(), () => { runWithOwner(null, () => onSettled(() => write())); });",
    ),
  );
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map((h) => `${h.reason}:${h.deferral}`),
    ["deferred:onSettled", "detached:runWithOwner"],
  );
  assert.equal(found[0]?.line, 2);
});

test("catches each named deferral in an apply arm, global or imported", () => {
  const found = hits(
    withImport(
      [
        "createEffect(dep, () => { queueMicrotask(() => write()); });",
        "createEffect(dep, () => { setTimeout(() => write(), 0); });",
        "createEffect(dep, () => { window.requestAnimationFrame(() => write()); });",
        "createRenderEffect(dep, () => { onSettled(() => { write(); }); });",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    found.map((h) => `${h.line}:${h.deferral}`),
    [
      "2:queueMicrotask",
      "3:setTimeout",
      "4:requestAnimationFrame",
      "5:onSettled",
    ],
  );
});

test("catches a deferral nested two callbacks deep in the arm", () => {
  const found = hits(
    withImport(
      [
        "createEffect(dep, (el) => {",
        "  el.addEventListener('click', () => {",
        "    queueMicrotask(() => setOpen(false));",
        "  });",
        "});",
      ].join("\n"),
    ),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.line, 4);
});

test("the COMPUTE arm is not a position, and neither is a body-level settle", () => {
  const found = hits(
    withImport(
      [
        "onSettled(() => { subscribe(); return unsubscribe; });",
        "createEffect(() => { queueMicrotask(ping); return dep(); }, (v) => { use(v); });",
      ].join("\n"),
    ),
  );
  assert.deepEqual(found, []);
});

test("reads the effect's `name` option, and only from an options argument", () => {
  const found = hits(
    withImport(
      [
        "createEffect(dep, () => { setTimeout(fire, 20); }, { name: 'refocusOnNonce' });",
        "createEffect(dep, () => { setTimeout(() => emit({ name: 'nope' }), 20); });",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    found.map((h) => h.effect),
    ["refocusOnNonce", ""],
  );
});

test("matches the IMPORT, not the name — a parameter called `onSettled` is untouched", () => {
  // `terminal/splitPanelState.ts` takes a callback of that name.
  const found = hits(
    [
      'import { createEffect } from "solid-js";',
      "createEffect(dep, () => { onSettled(() => write()); });",
    ].join("\n"),
  );
  assert.deepEqual(found, []);
});

test("follows a renamed import and a destructured dynamic one", () => {
  const renamed = hits(
    [
      'import { createEffect as fx, onSettled as settle } from "@solidjs/signals";',
      "fx(dep, () => { settle(() => write()); });",
    ].join("\n"),
  );
  assert.equal(renamed.length, 1);
  assert.equal(renamed[0]?.deferral, "onSettled");
  const dynamic = hits(
    [
      'import { createEffect } from "solid-js";',
      'const { onSettled } = await import("solid-js");',
      "createEffect(dep, () => { onSettled(() => write()); });",
    ].join("\n"),
  );
  assert.equal(dynamic.length, 1);
});

test("does NOT read a method call on an object that merely shares the name", () => {
  const found = hits(
    withImport("createEffect(dep, () => { scheduler.queueMicrotask(run); });"),
  );
  assert.deepEqual(found, []);
});

test("does NOT flag the ban NAMED in prose or quoted in a message", () => {
  const found = hits(
    withImport(
      [
        "// createEffect(dep, () => { queueMicrotask(write); });",
        "createEffect(dep, () => {",
        '  report("never queueMicrotask(() => write()) in an apply arm");',
        "});",
      ].join("\n"),
    ),
  );
  assert.deepEqual(found, []);
});

test("`runWithOwner(null, () => createRoot(…))` is the one allowed detach", () => {
  // `detachedRoot.ts`'s `moduleHome` and `appCell`, and the block-bodied
  // spelling of the same thing.
  assert.deepEqual(
    hits(withImport("runWithOwner(null, () => createRoot(fn));")),
    [],
  );
  assert.deepEqual(
    hits(
      withImport("runWithOwner(null, () => { return createRoot(build); });"),
    ),
    [],
  );
  assert.deepEqual(
    hits(
      withImport(
        "runWithOwner(null, () => createRoot<Fold>((d) => build(d)));",
      ),
    ),
    [],
  );
});

test("every other `runWithOwner(null, …)` is a hit, effect or no effect", () => {
  const found = hits(
    withImport(
      [
        "runWithOwner(null, () => setStore((s) => { s.open = true; }));",
        "runWithOwner(null, apply);",
        "runWithOwner(null, () => { createRoot(fn); report(); });",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    found.map((h) => h.line),
    [2, 3, 4],
  );
  assert.equal(found[0]?.reason, "detached");
});

test("a CAPTURED owner is not a position", () => {
  assert.deepEqual(
    hits(withImport("runWithOwner(owner, () => { setReady(true); });")),
    [],
  );
});

test("names the repair — derive, write at the cause, measure inline — in the failure", () => {
  assert.throws(
    () =>
      validateDeferredApplyHits([
        {
          path: "packages/client/src/host/hostRecency.ts",
          line: 167,
          effect: "hostTrail",
          deferral: "onSettled",
          body: "() => { setMru(promote); }",
          reason: "deferred",
        },
        {
          path: "packages/client/src/host/hostRecency.ts",
          line: 166,
          effect: "",
          deferral: "runWithOwner",
          body: "() => onSettled(() => { setMru(promote); })",
          reason: "detached",
        },
      ]),
    (error: Error) => {
      assert.match(error.message, /hostRecency\.ts:167/);
      assert.match(error.message, /DERIVE/);
      assert.match(error.message, /HANDLER, SETTER OR STREAM CALLBACK/);
      assert.match(error.message, /MEASURE IT INLINE/);
      assert.match(error.message, /EFFECT_RELAY_TEAR/);
      assert.match(error.message, /DEFERRAL_ALLOWLIST/);
      assert.match(error.message, /REACTIVE_WRITE_IN_OWNED_SCOPE/);
      assert.match(error.message, /createRoot/);
      return true;
    },
  );
});

test("the ledger speaks for one file, one deferral, one body", () => {
  const terminal = DEFERRAL_ALLOWLIST.find(
    (row) =>
      row.deferral === "queueMicrotask" && row.path.endsWith("Terminal.tsx"),
  );
  assert.equal(terminal?.body, "() => focusOnSelection(touch)");
  const hit = {
    path: "packages/client/src/terminal/Terminal.tsx",
    line: 1338,
    effect: "refocusOnNonce",
    deferral: "queueMicrotask",
    body: "() => focusOnSelection(touch)",
    reason: "deferred",
  } as const;
  assert.equal(isAllowedDeferral(hit), true);
  // The pre-fix body at the SAME site — three props re-read outside the
  // window — is not what the row speaks for.
  assert.equal(
    isAllowedDeferral({
      ...hit,
      body: "() => { if (props.focused && props.visible) focusOnSelection(isTouch()); }",
    }),
    false,
  );
  // Nor is the same microtask in another file.
  assert.equal(
    isAllowedDeferral({ ...hit, path: "packages/client/src/Other.tsx" }),
    false,
  );
  // Nor another kind of deferral in a file the ledger speaks for.
  assert.equal(isAllowedDeferral({ ...hit, deferral: "onSettled" }), false);
});

test("a SECOND deferral of a blessed kind, in a blessed file, is a hit", () => {
  // The row below blesses this file's grace-period timer by its body. A
  // neighbouring timer dropped into the same file is a different judgement,
  // and nobody has made it.
  const blessed = DEFERRAL_ALLOWLIST.find(
    (row) =>
      row.deferral === "setTimeout" && row.path.endsWith("canvas/tileSeen.ts"),
  );
  assert.ok(blessed, "the tileSeen row is the fixture's premise");
  const hit = {
    path: "packages/client/src/canvas/tileSeen.ts",
    line: 212,
    effect: "secondThought",
    deferral: "setTimeout",
    body: "() => setReady(true)",
    reason: "deferred",
  } as const;
  assert.equal(isAllowedDeferral(hit), false);
  assert.equal(isAllowedDeferral({ ...hit, body: blessed.body }), true);
});

test("every ledgered row pins a body and says what it waits on", () => {
  for (const row of DEFERRAL_ALLOWLIST) {
    assert.ok(row.why.length > 40, `${row.path} ${row.deferral}: no reason`);
    assert.ok(
      row.body.length > 0,
      `${row.path} ${row.deferral}: a row must pin its body`,
    );
  }
});

test("the real tree holds no deferred apply the ledger has not judged", () => {
  validateDeferredApplyHits(collectDeferredApplyHits(repoRoot));
});

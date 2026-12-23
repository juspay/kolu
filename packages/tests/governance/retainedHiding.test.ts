/**
 * The retained-hiding law's own gate, both directions: a hand-written copy of
 * the hiding lines must fail in each spelling a style can take, and a comment
 * that explains why a view is kept must pass. The copy fixture is what a
 * call site writes when it hides a kept view itself instead of drawing it in
 * `RetainedHost`.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  collectRetainedHidingHits,
  findRetainedHidingHits,
  isRetainedHidingScope,
  validateRetainedHidingHits,
} from "./retainedHiding";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

test("catches a hand-written copy of the hiding lines", () => {
  const found = findRetainedHidingHits(
    [
      "<div",
      '  class="h-full w-full"',
      "  style={{",
      '    position: isActive() ? "relative" : "absolute",',
      '    inset: "0",',
      '    "content-visibility": isActive() ? "visible" : "hidden",',
      "  }}",
      "  inert={!isActive()}",
      ">",
    ].join("\n"),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.line, 6);
  assert.match(found[0]?.text ?? "", /"content-visibility": isActive\(\)/);
});

test("catches the other spellings a style can take", () => {
  for (const line of [
    'el.style.contentVisibility = "hidden";',
    'el.style.setProperty("content-visibility", "hidden");',
    '<div class="[content-visibility:hidden]" />',
    '<div style="content-visibility: hidden" />',
    ".kept { content-visibility: hidden; }",
  ])
    assert.equal(findRetainedHidingHits(line).length, 1, line);
});

test("passes a comment that says why a view is kept", () => {
  const found = findRetainedHidingHits(
    [
      "// `content-visibility: hidden` rather than `display: none`: the host",
      "// keeps its geometry.",
      "/** The pane is retained (contentVisibility is RetainedHost's). */",
      "{/* content-visibility does not hide a host's own background */}",
      "<RetainedHost shown={conductorMode()} />",
    ].join("\n"),
  );
  assert.deepEqual(found, []);
});

test("reads a package's stylesheet wherever it sits", () => {
  // The client imports this one, and it is not under a `src`.
  assert.equal(isRetainedHidingScope("packages/theme/theme.css"), true);
  assert.equal(isRetainedHidingScope("packages/client/src/index.css"), true);
  assert.equal(
    isRetainedHidingScope("packages/solid-retained/src/all.css"),
    false,
  );
});

test("reads package sources, and leaves the owner alone", () => {
  assert.equal(isRetainedHidingScope("packages/client/src/App.tsx"), true);
  assert.equal(
    isRetainedHidingScope("packages/solid-fileview/src/FileView.tsx"),
    true,
  );
  assert.equal(
    isRetainedHidingScope("packages/integrations/git/src/index.ts"),
    true,
  );
  assert.equal(
    isRetainedHidingScope("packages/solid-retained/src/RetainedHost.tsx"),
    false,
  );
  assert.equal(isRetainedHidingScope("packages/client/vite.config.ts"), false);
});

test("names the file, the line and the repair in the failure", () => {
  assert.throws(
    () =>
      validateRetainedHidingHits([
        {
          path: "packages/client/src/right-panel/RightPanel.tsx",
          line: 241,
          text: '"content-visibility": isActive() ? "visible" : "hidden",',
        },
      ]),
    (error: Error) => {
      assert.match(error.message, /RightPanel\.tsx:241/);
      assert.match(error.message, /RetainedHost/);
      assert.match(error.message, /stacked/);
      return true;
    },
  );
});

test("the real tree is clean", () => {
  validateRetainedHidingHits(collectRetainedHidingHits(repoRoot));
});

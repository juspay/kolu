// @vitest-environment happy-dom
//
// THE REFOCUS EFFECT TAKES ITS FACTS IN THE COMPUTE.
//
// `refocusOnNonce` re-asserts this pane's keyboard focus when the host bumps
// `refocusNonce` (a sibling sub-tab close steals focus to its about-to-be-
// removed close button without changing this pane's `focused`). It needs three
// facts: the focus claim, whether the pane is on screen, and the pointer kind.
// All three are reactive, so all three are read in the COMPUTE — the effect
// callback is a strict-read window, and a `queueMicrotask` that re-read them
// would be reading reactive state outside that window instead of taking it in,
// which also leaves `props.visible` out of the effect's sources altogether: a
// pane that is told to refocus while off screen never refocuses when it comes
// back.
//
// What this pins, against the REAL `<Terminal>` and the REAL `@xterm/xterm`:
//
//  - the effect re-runs for each of the three facts (counted by name through
//    `OBSERVE.records.subscribe("rerun")`), `visible` included;
//  - the DOM act still happens: after a nonce bump the terminal's helper
//    textarea holds focus, and it is the MICROTASK that puts it there (nothing
//    is focused in the turn the effect ran), which is what lets the browser's
//    own focus default land first.
//
// The surrounding app services are stood in for exactly as
// `Terminal.onReady.test.tsx` does; every link between `<Terminal>` and the
// xterm it drives is the production one.

import type { ITheme } from "@xterm/xterm";
import type { TerminalId } from "kolu-common/surface";
import {
  installDocumentFonts,
  installResizeObserver,
} from "@kolu/solid-test-setup/fakes";
import { render } from "@solidjs/web";
import { createSignal, flush, OBSERVE } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ID = "refocus-main" as TerminalId;

vi.mock("../wire", () => ({
  activeHost: () => "local",
  padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
  activePadiRpc: {
    lifecycle: { sendInput: vi.fn(), resize: vi.fn() },
    scratch: { write: vi.fn() },
  },
  activePadiStreams: { terminalAttach: { unenrolled: vi.fn() } },
  preferences: () => ({ scrollLock: true, terminalRenderer: "dom" }),
}));

vi.mock("./useTerminalStore", () => ({
  useTerminalStore: () => ({
    holdsWebgl: () => false,
    getMetadata: () => undefined,
  }),
}));

vi.mock("../conductor/personInput", () => ({
  personInput: () => true,
  activeTerminalRef: () => undefined,
}));
vi.mock("../conductor/WorkLock", () => ({ default: () => <div /> }));
vi.mock("./PrintedUrlCard", () => ({ PrintedUrlCardMount: () => <div /> }));
vi.mock("solid-sonner", () => ({ toast: { error: vi.fn() } }));
// `vi.mock` factories are hoisted above this file's imports, so the component
// under test is imported after them (the idiom its sibling terminal specs
// use); a static import would bind before the mocks exist.
const { default: Terminal } = await import("./Terminal");

/** Every compute re-run, keyed by the computation's name. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});
const ranFor = (name: string): number => runs.get(name) ?? 0;

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

const tick = (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  installDocumentFonts();
  // xterm's width cache takes a 2d context unconditionally and throws on a
  // null one; happy-dom paints nothing. The cache only sets `font` and reads
  // `measureText(...).width`.
  const fakeCtx = () =>
    ({
      font: "",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }) as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    fakeCtx,
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return fakeCtx();
      }
    },
  );
  installResizeObserver();
});

afterEach(() => {
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const focusedTextarea = (): boolean =>
  document.activeElement?.classList.contains("xterm-helper-textarea") ?? false;

it("re-runs for the nonce, the focus claim and the visibility, and focuses from the microtask", async () => {
  const [visible, setVisible] = createSignal(true);
  const [focused, setFocused] = createSignal(true);
  const [nonce, setNonce] = createSignal(0);

  host = document.createElement("div");
  document.body.appendChild(host);
  dispose = render(
    () => (
      <Terminal
        terminalId={ID}
        visible={visible()}
        boxDecided={true}
        viewShown={true}
        focused={focused()}
        refocusNonce={nonce()}
        theme={{} as ITheme}
        searchOpen={false}
        onSearchOpenChange={() => {}}
      />
    ),
    host,
  );
  // One turn for `document.fonts.load`, one for the microtasks construction
  // chains behind it — `onReady` focuses the pane itself.
  await Promise.resolve();
  await tick();

  // THE NONCE, with the pane shown and claiming focus. The effect runs, and
  // the DOM act is still the microtask's: nothing is focused in the turn the
  // effect ran.
  (document.activeElement as HTMLElement | null)?.blur();
  expect(focusedTextarea()).toBe(false);
  let before = ranFor("refocusOnNonce");
  setNonce(1);
  flush();
  expect(ranFor("refocusOnNonce")).toBe(before + 1);
  expect(focusedTextarea()).toBe(false);
  await Promise.resolve();
  expect(focusedTextarea()).toBe(true);

  // VISIBILITY is one of the effect's own sources: a pane told to refocus
  // while off screen refocuses when it comes back.
  before = ranFor("refocusOnNonce");
  setVisible(false);
  flush();
  expect(ranFor("refocusOnNonce")).toBe(before + 1);
  (document.activeElement as HTMLElement | null)?.blur();
  setNonce(2);
  flush();
  await Promise.resolve();
  expect(focusedTextarea()).toBe(false);

  before = ranFor("refocusOnNonce");
  setVisible(true);
  flush();
  expect(ranFor("refocusOnNonce")).toBe(before + 1);
  await Promise.resolve();
  expect(focusedTextarea()).toBe(true);

  // THE FOCUS CLAIM: dropping it re-runs the effect too, and the pane does not
  // take focus back on the next nonce.
  before = ranFor("refocusOnNonce");
  setFocused(false);
  flush();
  expect(ranFor("refocusOnNonce")).toBe(before + 1);
  (document.activeElement as HTMLElement | null)?.blur();
  setNonce(3);
  flush();
  await Promise.resolve();
  expect(focusedTextarea()).toBe(false);
});

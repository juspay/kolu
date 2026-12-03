/**
 * THE DECIDED-BOX MEASUREMENT, AND WHAT IT COSTS ITS CONSUMER.
 *
 * `xtermFitDecidedBox` measures the moment the owner says the box is decided —
 * synchronously, in that same update, which is the promise the gate exists
 * for. Its reading leaves through `wantedGrid`, and the product's consumer
 * (`Terminal.tsx`'s `observeShownPane`) is an effect that reads that signal
 * BESIDE the same posture fact the fit effect runs on. That coupling makes a
 * measurement a relay, and for a measuring effect — decision derived upstream,
 * apply arm taking no value, a plain ref read, the write inline — Solid grades
 * the report `info`: the cost of measuring.
 *
 * This test COUNTS the consumer's runs over five posture changes and takes the
 * whole drain, advisories included:
 *
 *  - the first decided box: ONE consumer run — the fit lands before the
 *    consumer's compute in that flush — and nothing said;
 *  - the box going undecided: one run, nothing said;
 *  - every decided box after the first: TWO runs, the first of them pairing
 *    the new posture with the previous box's grid, and Solid reports that
 *    once: an `info` `EFFECT_RELAY_TEAR` naming `xtermFitDecidedBox`. The
 *    repeats are the same two runs and say nothing more.
 *
 * A deferral (`onSettled` from the apply arm) leaves every one of those counts
 * exactly as it is and only strips the origin Solid names the relay by — so
 * the counts are the pin, and the single advisory is the report the ledger
 * carries rather than something to hide.
 *
 * The platform happy-dom does not have is the shared fake's
 * (`@kolu/solid-test-setup/fakes`): the font loader, and a recording
 * `ResizeObserver` with a layout table the kit's own no-box gate reads.
 */

import {
  installDocumentFonts,
  installResizeObserver,
} from "@kolu/solid-test-setup/fakes";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { type JSX, render } from "@solidjs/web";
import { createEffect, createSignal, flush, OBSERVE } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { type GridBox, gridForBox, type TerminalGrid } from "./grid";
import { Xterm, type XtermHandle } from "./Xterm";

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss(): void {}
    activate(): void {}
    dispose(): void {}
    clearTextureAtlas(): void {}
  },
}));

/** happy-dom has no layout: `getComputedStyle` reports no width, so the real
 *  `measureGridBox` returns `null` and `wantedGrid` could never move — there
 *  would be no measurement to relay, and the counts below would be met
 *  vacuously. The BOX is the browser's to provide; the kit's own arithmetic
 *  (`gridForBox`), its equality gate and its reactive wiring all run for real
 *  against it. The box changes per decided flip, the way a re-layout does. */
const box = vi.hoisted(() => {
  const size = { width: 800 };
  const read = (): GridBox => ({
    parentWidth: size.width,
    parentHeight: 600,
    paddingHorizontal: 0,
    paddingVertical: 0,
    scrollbarWidth: 14,
    charWidth: 8,
    letterSpacing: 0,
    deviceCellHeight: 17,
    devicePixelRatio: 1,
  });
  return { size, read };
});
vi.mock("./measureBox", () => ({ measureGridBox: () => box.read() }));

const world = installResizeObserver();
installDocumentFonts();

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
});

const canvasContext2d = new Proxy(
  { measureText: () => ({ width: 8 }) } as Record<string, unknown>,
  {
    get: (target, key) =>
      key in target ? target[key as string] : () => undefined,
    set: (target, key, value) => {
      target[key as string] = value;
      return true;
    },
  },
);
HTMLCanvasElement.prototype.getContext = ((type: string) =>
  type === "2d" ? canvasContext2d : null) as HTMLCanvasElement["getContext"];
(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
  getContext(type: string): unknown {
    return type === "2d" ? canvasContext2d : null;
  }
};

/** Every compute re-run, keyed by the computation's name — the counting seam
 *  `CommandPalette.equalWrite.test.tsx` uses. */
const runs = new Map<string, number>();
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  runs.set(event.nodeName, (runs.get(event.nodeName) ?? 0) + 1);
});
const ranFor = (name: string): number => runs.get(name) ?? 0;

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

/** One macrotask turn. */
function tick(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

async function mount(view: () => JSX.Element): Promise<void> {
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(view, host);
  await tick();
  await tick();
  flush();
}

it("measures the decided box in the open: the consumer runs twice, once reported", async () => {
  // ONE root, as the product has it: a tile's posture decides BOTH whether
  // this pane's box is the one its layout decided and whether the pane is
  // visible — and the consumer's gate reads the visibility beside the
  // measurement. That coupling is what makes the fit a relay.
  const [posture, setPosture] = createSignal(false);
  /** What the consumer's gate saw, in order. */
  const seen: { shown: boolean; wanted: TerminalGrid | null }[] = [];

  await mount(() => (
    <Xterm
      theme={{}}
      fontSize={12}
      visible={posture()}
      boxDecided={posture()}
      webgl={() => false}
      scrollLockEnabled={() => false}
      fullRate={() => true}
      fontFamily="monospace"
      terminalOptions={{ allowProposedApi: true }}
      onData={() => {}}
      webLinkHandler={() => {}}
      onTap={() => false}
      onReady={(handle: XtermHandle) => {
        // The consumer's gate, in the product's shape (`Terminal.tsx`'s
        // `observeShownPane`): the facts travel from the COMPUTE as values,
        // and "shown" is the measurement AND the visibility together.
        createEffect(
          () => ({
            shown: handle.wantedGrid() !== null && posture(),
            wanted: handle.wantedGrid(),
          }),
          (facts) => {
            seen.push(facts);
          },
          { name: "fitDecidedConsumer" },
        );
      }}
    />
  ));
  // The kit's mount div, laid out through the shared fake — the kit's no-box
  // gate reads `clientWidth`/`clientHeight` off this element.
  const container = host?.firstElementChild;
  if (!container) throw new Error("the kit's mount element never rendered");
  world.setSize(container, { width: 800, height: 600 });
  // The observer holds the mount element: the signal-backed ref reached the
  // primitive, which is what makes a later re-layout a re-fit.
  expect(world.isObserved(container)).toBe(true);
  // The mount's own frame is not what this pins.
  expect(findings()).toEqual([]);

  const drive = (next: boolean, width: number) => {
    const before = ranFor("fitDecidedConsumer");
    box.size.width = width;
    setPosture(next);
    flush();
    return ranFor("fitDecidedConsumer") - before;
  };

  // THE FIRST DECIDED BOX: the measurement reaches the consumer's compute
  // before it runs, so one posture change is one run and there is nothing to
  // report.
  expect(drive(true, 880)).toBe(1);
  expect(findings()).toEqual([]);

  // UNDECIDED: no box to measure, so nothing is published and the consumer
  // runs once, for the posture alone.
  expect(drive(false, 960)).toBe(1);
  expect(findings()).toEqual([]);

  // DECIDED AGAIN, on a wider box: the consumer runs twice — the new posture
  // with the previous grid, then the grid this box measures — and Solid
  // reports that relay exactly once, as the measurement it is.
  expect(drive(true, 1040)).toBe(2);
  const reported = findings();
  expect(reported).toHaveLength(1);
  expect(reported[0]).toMatch(/^\[info\] EFFECT_RELAY_TEAR /);
  expect(reported[0]).toContain("xtermFitDecidedBox");
  // The torn pass is a FACT, not a frame to hide: it carries the posture with
  // the box's previous grid.
  expect(seen.at(-2)).toEqual({ shown: true, wanted: seen.at(-3)?.wanted });

  // THE REPEATS: the same two runs per decided box, and nothing more said.
  expect(drive(false, 1120)).toBe(1);
  expect(drive(true, 1200)).toBe(2);
  expect(findings()).toEqual([]);

  // AND THE VALUE THE PUBLICATION CARRIES: what the consumer holds at the end
  // is the grid for the box as it stands NOW, with the pane shown.
  expect(seen.at(-1)?.shown).toBe(true);
  expect(seen.at(-1)?.wanted).toEqual(gridForBox(box.read()));
  const grids = seen
    .map((facts) => facts.wanted)
    .filter((grid): grid is TerminalGrid => grid !== null);
  expect(grids).not.toEqual([]);
  expect(grids[0]).not.toEqual(grids.at(-1));
});

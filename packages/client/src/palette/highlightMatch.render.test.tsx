// @vitest-environment happy-dom
/** A HIGHLIGHTED LABEL HOLDS ITS SEGMENT NODES while the palette republishes
 *  the row that carries it, and while a key moves a boundary inside it.
 *  `highlightSegments` mints fresh segment objects on every call, and the
 *  list hands each row a NEW split on every refresh. A segment has no
 *  identity but its position, so the `<For>` is by position: a republish
 *  rewrites segments where they stand and rebuilds none. The equality gate in
 *  front of the list stops an equal republish sooner, before any segment is
 *  rewritten. The nodes cannot witness that gate — by position they stay
 *  either way — so the first case COUNTS what ran: the gate, and nothing
 *  past it. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { createSignal, flush, OBSERVE } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it } from "vitest";
import HighlightedText, {
  highlightSegments,
  type Segment,
  segmentsForTokens,
} from "./highlightMatch";

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host?.remove();
  host = undefined;
});

/** A palette row's split as the list publishes it: a fresh list, equal in
 *  content. */
const freshSegments = (): Segment[] => highlightSegments("watch-edge", "edge");

/** EVERY RE-RUN SO FAR — the engine's own `rerun` records: which scope ran,
 *  and whether it answered what it already had. Subscribed at module load, so
 *  no run is missed. */
const reruns: { node: number; changed: boolean }[] = [];
if (OBSERVE === undefined)
  throw new Error("this file needs Solid's development build");
OBSERVE.records.subscribe("rerun", (event) => {
  reruns.push({ node: event.nodeId, changed: event.changed });
});

it("stops four equal republishes of its row at the gate, and keeps its segment nodes", () => {
  const [segments, setSegments] = createSignal(freshSegments());
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <HighlightedText segments={segments()} />, host);
  flush();
  const bold = host.querySelector("b");
  expect(bold?.textContent).toBe("edge");

  const mounted = reruns.length;
  for (let i = 0; i < 4; i++) {
    setSegments(freshSegments());
    flush();
  }

  // ONE scope ran, once per republish, and answered "the same split" every
  // time: the gate. Without it each republish also re-runs the list and
  // every segment's readers, for text that did not change — and a row is
  // republished with an equal split whenever only its command or its place
  // in the list moved.
  expect(reruns.slice(mounted)).toEqual(
    Array.from({ length: 4 }, () => ({
      node: reruns[mounted]?.node,
      changed: false,
    })),
  );
  // The same node, never rebuilt, still showing the same split.
  expect(host.querySelector("b")).toBe(bold);
  expect(host.textContent).toBe("watch-edge");
});

const findings = (): string[] =>
  takeSolidDiagnostics().map((event) => `${event.code} ${event.message}`);

// A KEY THAT MOVES ONE BOUNDARY. Typing a query grows the bold run by one
// character per key, so each key's split differs from the last and the
// equality gate above cannot close. A segment has no identity but its
// position, so the unmoved text before the hit keeps its node and the bold
// run is rewritten where it stands — a list keyed by segment object throws
// every segment's scope away per key and builds the `<b>` again.
//
// The text node alone does not tell the two apart (the DOM layer reuses an
// equal text node at the same position whichever way the list is keyed), so
// the bold ELEMENT is the witness here.
it("keeps the text a key did not move and rewrites the rest in place", () => {
  const split = (query: string): Segment[] =>
    segmentsForTokens("new terminal", [query]);
  const [segments, setSegments] = createSignal(split("t"));
  const mounted = document.createElement("div");
  host = mounted;
  document.body.append(mounted);
  dispose = render(() => <HighlightedText segments={segments()} />, mounted);
  flush();
  const leadText = (): ChildNode | undefined =>
    [...mounted.childNodes].find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent === "new ",
    );
  const lead = leadText();
  const bold = mounted.querySelector("b");
  expect(lead).toBeDefined();
  expect(mounted.textContent).toBe("new terminal");
  expect(bold?.textContent).toBe("t");

  for (const query of ["te", "ter", "term"]) {
    setSegments(split(query));
    flush();
    expect(mounted.textContent).toBe("new terminal");
    expect(
      [...mounted.querySelectorAll("b")].map((b) => b.textContent),
    ).toEqual([query]);
  }

  expect(leadText()).toBe(lead);
  expect(mounted.querySelector("b")).toBe(bold);
  expect(findings()).toEqual([]);
});

// A ROW SLOT HANDED ANOTHER COMMAND'S SPLIT. The palette's rows are slots:
// a key that changes which command sits in a slot hands this component that
// command's split, and two commands that match on the same word share a
// segment. One of two segments equal, both rebuilt, is exactly the update
// Solid judges `UNSTABLE_LIST_IDENTITY` on a list keyed by segment object.
it("rewrites a slot's split for another command without rebuilding it", () => {
  const [segments, setSegments] = createSignal(
    segmentsForTokens("dock left", ["dock"]),
  );
  const mounted = document.createElement("div");
  host = mounted;
  document.body.append(mounted);
  dispose = render(() => <HighlightedText segments={segments()} />, mounted);
  flush();
  const bold = mounted.querySelector("b");
  expect(bold?.textContent).toBe("dock");
  expect(mounted.textContent).toBe("dock left");

  setSegments(segmentsForTokens("dock right", ["dock"]));
  flush();

  expect(mounted.textContent).toBe("dock right");
  expect(mounted.querySelector("b")).toBe(bold);
  expect(findings()).toEqual([]);
});

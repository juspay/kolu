// @vitest-environment happy-dom
/** THE CARD'S TARGET IS REFUSED AT THE OPENER, not corrected under it.
 *
 *  The mount's `<Show>` is KEYED, so the target a card is drawn from is the
 *  value it entered on and can never drift. An effect inside the card
 *  re-reading that frozen value and writing back into the signal it came
 *  from answered a question nobody can ask; the rule belongs where the
 *  target is written, and the only writer is the link click.
 *
 *  Driven three times against the real mount and the real state module. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../wire", () => ({
  activeHost: () => ({ kind: "local" as const }),
}));
vi.mock("../useServerIdentity", () => ({
  useServerIdentity: () => ({ hostname: () => "box" }),
}));
vi.mock("./useTerminalStore", () => ({
  useTerminalStore: () => ({
    getTilePaneIds: () => [],
    getMetadata: () => undefined,
    terminalIds: () => [],
    activate: () => {},
  }),
}));
vi.mock("../forwards/useForwards", () => ({
  forwardsForHost: () => [],
  viewerHost: () => null,
}));
vi.mock("../forwards/useHostListeners", () => ({
  useHostListeners: () => () => ({ status: "unknown" as const }),
}));
vi.mock("../kaval/useDaemonStatus", () => ({ isActiveHostLocal: () => true }));
vi.mock("../forwards/openPort", () => ({
  urlForPort: () => ({ kind: "none" as const }),
  ensureDoor: () => Promise.resolve(0),
}));
vi.mock("./handleWebLink", () => ({ openRawUrl: vi.fn() }));
vi.mock(import("@kolu/padi-client/surface"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, activeArm: () => undefined };
});

// Imported after the mocks above so the card's module graph is built against
// them — a static import would be hoisted ahead of them.
const { PrintedUrlCardMount } = await import("./PrintedUrlCard");
const { openPrintedUrlCard, closePrintedUrlCard, printedUrlCardTarget } =
  await import("./printedUrlCardState");

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  closePrintedUrlCard();
  flush();
  dispose?.();
  host?.remove();
  dispose = undefined;
  host = undefined;
});

const TERMINAL = "t-1" as never;

const at = (uri: string, port: number) => ({
  terminalId: TERMINAL,
  uri,
  port,
  protocol: "http:" as const,
  pathname: "/",
  search: "",
  hash: "",
  x: 40,
  y: 40,
});

/** Every port a card has been drawn for, in order. */
const drawn = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-testid=printed-url-card]"),
  ].map((el) => el.getAttribute("data-port") ?? "");

it("draws the card for a loopback URL and refuses anything else", () => {
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <PrintedUrlCardMount terminalId={TERMINAL} />, host);
  flush();
  findings();

  // CHANGE 1 — a printed loopback URL.
  openPrintedUrlCard(at("http://localhost:5173/", 5173));
  flush();
  expect(drawn(), "the card is on that port").toEqual(["5173"]);
  expect(findings(), "the open").toEqual([]);

  // CHANGE 2 — a URL that is not this fleet's: refused where it is written,
  // and the card already open is untouched.
  expect(() =>
    openPrintedUrlCard(at("https://example.com/thing", 443)),
  ).toThrow(/loopback/);
  flush();
  expect(drawn(), "the open card is untouched").toEqual(["5173"]);
  expect(printedUrlCardTarget()?.port, "and so is the target").toBe(5173);
  expect(findings(), "the refusal").toEqual([]);

  // CHANGE 3 — another printed URL in the SAME terminal, with no dismiss in
  // between: the keyed mount re-creates the card, and the outgoing card's
  // teardown must leave the target the click just wrote alone.
  openPrintedUrlCard(at("http://127.0.0.1:8080/app", 8080));
  flush();
  expect(drawn(), "the card follows the click").toEqual(["8080"]);
  expect(printedUrlCardTarget()?.port, "the new target survives").toBe(8080);
  expect(findings(), "the second open").toEqual([]);

  // CHANGE 4 — and a third, still without a dismiss.
  openPrintedUrlCard(at("http://localhost:9000/", 9000));
  flush();
  expect(drawn(), "the third card").toEqual(["9000"]);
  expect(printedUrlCardTarget()?.port, "the third target").toBe(9000);
  expect(findings(), "the third open").toEqual([]);

  // The card the terminal owns still goes when the terminal does.
  dispose?.();
  dispose = undefined;
  flush();
  expect(drawn(), "unmounted").toEqual([]);
  expect(printedUrlCardTarget(), "and the singleton with it").toBe(null);
});

it("the terminal a target names is the one that closes it when it goes", () => {
  host = document.createElement("div");
  document.body.append(host);
  const OTHER = "t-2" as never;
  const first = document.createElement("div");
  const second = document.createElement("div");
  host.append(first, second);
  const disposeFirst = render(
    () => <PrintedUrlCardMount terminalId={TERMINAL} />,
    first,
  );
  const disposeSecond = render(
    () => <PrintedUrlCardMount terminalId={OTHER} />,
    second,
  );
  dispose = () => {
    disposeFirst();
    disposeSecond();
  };
  flush();

  openPrintedUrlCard(at("http://localhost:5173/", 5173));
  flush();
  expect(printedUrlCardTarget()?.terminalId).toBe(TERMINAL);

  disposeSecond();
  flush();
  expect(printedUrlCardTarget()?.port, "another terminal going").toBe(5173);

  disposeFirst();
  dispose = undefined;
  flush();
  expect(printedUrlCardTarget(), "its own terminal going").toBe(null);
  expect(findings()).toEqual([]);
});

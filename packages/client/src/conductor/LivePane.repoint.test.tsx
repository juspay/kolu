// @vitest-environment happy-dom
/** A LIVE PANE THAT IS RE-POINTED AT ANOTHER TERMINAL FOLLOWS IT.
 *
 *  The pane builds one grid publisher for its lifetime, and the publisher is
 *  told WHICH terminal it speaks for. Handed the id as a value read in the
 *  component body, a pane re-pointed at another terminal keeps the first id —
 *  and the read itself is a `STRICT_READ_UNTRACKED` on `props.id`. Handed an
 *  accessor, the id is read where it is spoken.
 *
 *  Observed through the publisher's own voice: the pane's host here is
 *  `ready`, never `connected`, so every publish is suppressed and says which
 *  terminal it was suppressed for. */

import { installResizeObserver } from "@kolu/solid-test-setup/fakes";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { TerminalId } from "kolu-common/surface";
import type { WorkRole } from "kolu-work";
import { createSignal, createStore, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FleetTerminalStanding } from "../palette/fleetTerminals";
import { Shown } from "../ui/shown";

const ID_A = "11111111-1111-4111-8111-111111111111" as TerminalId;
const ID_B = "22222222-2222-4222-8222-222222222222" as TerminalId;
const HOST = "remote:nix@example";

interface Member {
  work: string;
  title: string;
  role: string;
  driver: "conductor" | "you" | "nobody";
}

const [membership] = createStore<Record<string, Member>>(
  {},
  { name: "membership" },
);

const live = (): FleetTerminalStanding => ({
  kind: "here",
  meta: {
    state: "active",
    foreground: null,
    grid: { cols: 80, rows: 24 },
    agent: {
      kind: "claude-code",
      state: "thinking",
      summary: "writing the plan",
      taskProgress: null,
    },
  } as never,
});
const [standing] = createSignal<FleetTerminalStanding>(live());

vi.mock("./peek/PeekTerminal", () => ({
  default: (props: {
    onHandle: (handle: {
      focus: () => void;
      blur: () => void;
      held: () => boolean;
    }) => void;
  }) => {
    props.onHandle({
      focus: () => {},
      blur: () => {},
      held: () => false,
    });
    return <div data-testid="live-screen" />;
  },
}));
vi.mock("../palette/fleetTerminals", () => ({
  fleetTerminalStanding: () => standing(),
}));
vi.mock("./useOpenTile", () => ({ useOpenTile: () => () => {} }));
vi.mock("./workListing", () => ({ inspectMember: () => {} }));
vi.mock("../useMobile", () => ({
  isDesktop: () => true,
  isTouch: () => false,
}));
vi.mock("../wire", () => ({
  // NOT connected: every publish is suppressed, and the suppression names the
  // terminal — which is the id under test.
  padiMap: { entry: () => ({ state: () => ({ kind: "ready" }) }) },
  padiRpcOf: () => ({ lifecycle: { resize: () => undefined } }),
  hostKeys: () => [],
  interpretClientError: () => undefined,
}));
vi.mock("./useWorks", () => ({
  useMembership: () => () => new Map(Object.entries(membership)),
  useSeen: () => () => new Map(),
}));
vi.mock("./WorkLock", () => ({
  default: () => <div data-testid="work-lock-stub" />,
}));
vi.mock("../MobileKeyBar", () => ({
  default: () => <div data-testid="mobile-key-bar-stub" />,
}));
vi.mock("./useConductor", () => ({
  useConductor: () => ({ takeOver: () => {}, handBack: () => {} }),
}));
vi.mock("./personInput", () => ({
  inputAllowedAt: () => true,
  personInputAt: () => false,
}));
vi.mock("./memberNames", () => ({
  useMemberName: () => (ref: string) => `name:${ref}`,
}));

import LivePane from "./LivePane";

const world = installResizeObserver();
const [shown] = createSignal(true);
const ROLE: WorkRole = "planner";

const [paneId, setPaneId] = createSignal<TerminalId>(ID_A);
const disposers: Array<() => void> = [];

/** Lay the pane's body out and deliver it, as a browser does after render. */
const layOutBody = (width: number): void => {
  flush();
  for (const el of world.observed()) world.setSize(el, { width, height: 600 });
  world.deliver();
  flush();
};

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  setPaneId(ID_A);
  flush();
});

/** Solid's own verdict on this pane, as `[severity] CODE message`. */
const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

it("follows a re-point instead of pinning the id it mounted on", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <Shown value={shown}>
        <LivePane
          host={HOST}
          id={paneId()}
          role={ROLE}
          connected
          height="400px"
        />
      </Shown>
    ),
    root,
  );
  disposers.push(() => {
    dispose();
    root.remove();
  });
  layOutBody(800);
  expect(findings(), "the mount").toEqual([]);

  // Three re-points of the SAME pane: the publisher is built once, and the id
  // it speaks for is read where it is spoken — so none of these is a
  // `STRICT_READ_UNTRACKED` on `props.id`, and the pane keeps drawing.
  for (const id of [ID_B, ID_A, ID_B]) {
    setPaneId(id);
    layOutBody(800);
    expect(
      document.querySelector('[data-testid="live-pane"]'),
      "the pane is still drawn",
    ).not.toBeNull();
    expect(findings(), `the re-point to ${id}`).toEqual([]);
  }
});

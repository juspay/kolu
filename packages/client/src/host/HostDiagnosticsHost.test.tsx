// @vitest-environment happy-dom
/** A PANEL IS NEVER OPEN ON A MACHINE THAT HAS LEFT THE POOL.
 *
 *  The shell's one mount keys the panel on the host. Which host is a
 *  DERIVATION of the opener's request and the pool: a key whose machine is
 *  gone is not a panel, said in the same pass the departure is painted in,
 *  and said for good — a machine that is added back does not reopen the
 *  panel its departure closed.
 *
 *  The popover itself is replaced by a recorder: the subject here is WHICH
 *  key is mounted and in how many passes, not what the panel draws. Nothing
 *  about the recorder's timing differs from the real one — it is a plain
 *  component the keyed `<Show>` builds in the same place. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { HostKey } from "kolu-common/hostKey";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";

const pool = vi.hoisted(() => {
  const held: { read: () => unknown[] } = { read: () => [] };
  return held;
});

vi.mock("../wire", () => ({ hostKeys: () => pool.read() }));

/** Every key a panel was ever built for, in order. */
const mounted = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("./HostDiagnosticsPopover", () => ({
  HostDiagnosticsPopover: (props: { host: HostKey }) => {
    mounted.keys.push(
      props.host.kind === "local" ? "local" : `remote:${props.host.target}`,
    );
    return <div data-testid="host-diagnostics-popover" />;
  },
}));
// Imported after the mocks above so the shell's module graph is built
// against them — a static import would be hoisted ahead of them.

const { default: HostDiagnosticsHost } = await import("./HostDiagnosticsHost");
const { openHostDiagnostics, closeHostDiagnostics, openHostDiagnosticsKey } =
  await import("./useHostDiagnosticsOpen");

const findings = (): ReadonlyArray<string> =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity ?? "none"}] ${event.code} ${event.message}`,
  );

const REMOTE = (target: string): HostKey => ({ kind: "remote", target });

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
  closeHostDiagnostics();
  flush();
});

const shown = (): number =>
  document.querySelectorAll('[data-testid="host-diagnostics-popover"]').length;

it("drops a departed host's panel, and never reopens it on a re-add", () => {
  const [hosts, setHosts] = createSignal<HostKey[]>([
    { kind: "local" },
    REMOTE("zest"),
  ]);
  pool.read = hosts;
  const anchor = document.createElement("button");
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <HostDiagnosticsHost />, root);
  flush();
  findings();

  openHostDiagnostics("remote:zest", anchor);
  flush();
  expect(shown(), "the opener's machine has a panel").toBe(1);
  expect(mounted.keys, "built once, for the host asked for").toEqual([
    "remote:zest",
  ]);
  expect(findings(), "the opening").toEqual([]);

  // CHANGE 1 — the machine leaves the pool.
  mounted.keys.length = 0;
  setHosts([{ kind: "local" }]);
  flush();
  expect(shown(), "a gone machine has no panel").toBe(0);
  expect(mounted.keys, "and nothing was built for it").toEqual([]);
  expect(findings(), "the departure").toEqual([]);

  // CHANGE 2 — it is added back. The panel its departure closed is closed.
  setHosts([{ kind: "local" }, REMOTE("zest")]);
  flush();
  expect(shown(), "a re-added machine does not reopen a stale panel").toBe(0);
  expect(mounted.keys, "nothing was built").toEqual([]);
  expect(findings(), "the re-add").toEqual([]);

  // CHANGE 3 — asked for again, it opens: the drop was the pool's answer,
  // not a refusal to ever open this machine again.
  openHostDiagnostics("remote:zest", anchor);
  flush();
  expect(shown(), "the opener's request is honoured").toBe(1);
  expect(mounted.keys, "built once").toEqual(["remote:zest"]);
  expect(findings(), "the second opening").toEqual([]);

  // CHANGE 4 — it leaves while open, and the request is let go of with the
  // element its opener owned.
  mounted.keys.length = 0;
  setHosts([{ kind: "local" }]);
  flush();
  expect(shown(), "gone again").toBe(0);
  closeHostDiagnostics();
  flush();
  expect(openHostDiagnosticsKey(), "nothing is asked for").toBeNull();
  expect(findings(), "the second departure").toEqual([]);
});

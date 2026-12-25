import {
  createMemo,
  createRenderEffect,
  createSignal,
  createStore,
  Errored,
  flush,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { expect, it } from "vitest";
import { type ShellPlacement, WorkspaceTerminals } from "./WorkspaceTerminals";

/** A shell's placement that is seen and in front. */
const ALWAYS = { seen: () => true, viewShown: () => true };

/** What `WorkspaceTerminals` hands its shells. */
type Outlet = (id: string, placement: ShellPlacement) => JSX.Element;

it("moves the same terminal DOM between desktop and touch shells", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const [desktop, setDesktop] = createSignal(true);
  let mounts = 0;
  const dispose = render(
    () => (
      <WorkspaceTerminals
        ids={["tile"]}
        renderBody={() => {
          mounts++;
          return <textarea data-terminal="" />;
        }}
      >
        {(outlet) => (
          <Show
            when={desktop()}
            fallback={<section data-touch="">{outlet("tile", ALWAYS)}</section>}
          >
            <main data-desktop="">{outlet("tile", ALWAYS)}</main>
          </Show>
        )}
      </WorkspaceTerminals>
    ),
    host,
  );
  try {
    const terminal = host.querySelector("textarea")!;
    terminal.value = "retained selection";
    terminal.setSelectionRange(2, 8);
    setDesktop(false);
    // The shell swap is a staged write: the DOM moves on the flush that
    // follows, which is where a real consumer sees it.
    flush();
    expect(host.querySelector("[data-touch] textarea")).toBe(terminal);
    setDesktop(true);
    flush();
    expect(host.querySelector("[data-desktop] textarea")).toBe(terminal);
    expect(terminal.selectionStart).toBe(2);
    expect(mounts).toBe(1);
  } finally {
    dispose();
    host.remove();
  }
});

it("switches hosts when each pane appears after its id", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  // The desktop canvas gates every tile behind async per-host facts (tile
  // content + display info), so a pane can mount AFTER its id is listed. A
  // host switch swaps the ids wholesale while the old bodies are live.
  const [ids, setIds] = createSignal(["a1", "a2"]);
  const [ready, setReady] = createStore<Record<string, boolean>>({
    a1: true,
    a2: true,
  });
  const mountedWithoutPane: string[] = [];
  const dispose = render(
    () => (
      <WorkspaceTerminals
        ids={ids()}
        renderBody={(id) => {
          if (!ready[id]) mountedWithoutPane.push(id);
          return <textarea data-body={id} />;
        }}
      >
        {(outlet) => (
          <For each={ids()}>
            {(id) => (
              <Show when={ready[id]}>
                <section data-pane={id}>{outlet(id, ALWAYS)}</section>
              </Show>
            )}
          </For>
        )}
      </WorkspaceTerminals>
    ),
    host,
  );
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const bodyInPane = (id: string) =>
    host.querySelector(`[data-pane="${id}"] [data-body="${id}"]`);
  try {
    setIds(["b1", "b2"]);
    await settle();
    // B's records arrive a beat after the switch.
    setReady((ready) => {
      Object.assign(ready, { b1: true, b2: true });
    });
    await settle();
    expect(bodyInPane("b1")).not.toBeNull();
    expect(bodyInPane("b2")).not.toBeNull();
    expect(host.querySelector('[data-body="a1"]')).toBeNull();
    setIds(["a1", "a2"]);
    await settle();
    expect(bodyInPane("a1")).not.toBeNull();
    expect(bodyInPane("a2")).not.toBeNull();
    // A body never starts life outside a real pane (it would measure a bogus
    // grid and re-attach once moved).
    expect(mountedWithoutPane).toEqual([]);
  } finally {
    dispose();
    host.remove();
  }
});

it("asks the shell that is placing the body whether it can be seen", () => {
  const host = document.createElement("div");
  document.body.append(host);
  // Each shell answers for itself: the canvas from its camera, the touch pane
  // from its active tile. The body reads whichever shell is placing it now —
  // and a swap re-points that without rebuilding the body.
  const [desktop, setDesktop] = createSignal(true);
  const [onCanvas, setOnCanvas] = createSignal(false);
  let mounts = 0;
  const dispose = render(
    () => (
      <WorkspaceTerminals
        ids={["tile"]}
        renderBody={(_id, { seen }) => {
          mounts++;
          return <output data-seen={seen() ? "" : undefined} />;
        }}
      >
        {(outlet) => (
          <Show
            when={desktop()}
            fallback={<section data-touch="">{outlet("tile", ALWAYS)}</section>}
          >
            <main data-desktop="">
              {outlet("tile", { seen: onCanvas, viewShown: () => true })}
            </main>
          </Show>
        )}
      </WorkspaceTerminals>
    ),
    host,
  );
  const seen = () => host.querySelector("output")?.hasAttribute("data-seen");
  try {
    expect(seen()).toBe(false);
    setOnCanvas(true);
    flush();
    expect(seen()).toBe(true);
    // The touch shell shows its one tile unconditionally, so the canvas's
    // answer stops being the body's the moment the shell swaps.
    setDesktop(false);
    setOnCanvas(false);
    flush();
    expect(seen()).toBe(true);
    setDesktop(true);
    flush();
    expect(seen()).toBe(false);
    expect(mounts).toBe(1);
  } finally {
    dispose();
    host.remove();
  }
});

for (const touchFirst of [true, false]) {
  it(`keeps the body when the old shell's slot leaves before the new shell's joins (${touchFirst ? "touch" : "desktop"} <Show> first)`, () => {
    const host = document.createElement("div");
    document.body.append(host);
    // The two shells are siblings. In one update the departing shell's branch
    // is disposed at the commit, and the arriving shell settles after it, so
    // the departing slot leaves BEFORE the arriving slot joins. Both writes
    // land before the next round computes: the body must neither remount nor
    // see a moment with no shell placing it.
    const [desktop, setDesktop] = createSignal(true);
    const order: string[] = [];
    const seenLog: boolean[] = [];
    let mounts = 0;
    let bodyCleanups = 0;
    const Shell = (shell: { name: string; outlet: Outlet }) => {
      onCleanup(() => order.push(`${shell.name} out`));
      onSettled(() => {
        order.push(`${shell.name} settled`);
      });
      return (
        <section data-shell={shell.name}>
          {shell.outlet("tile", ALWAYS)}
        </section>
      );
    };
    const dispose = render(
      () => (
        <WorkspaceTerminals
          ids={["tile"]}
          renderBody={(_id, { seen }) => {
            mounts++;
            onCleanup(() => bodyCleanups++);
            createRenderEffect(
              () => {
                const now = seen();
                seenLog.push(now);
                return now;
              },
              () => {},
            );
            return <textarea data-terminal="" />;
          }}
        >
          {(outlet) => {
            const touchShow = (
              <Show when={!desktop()}>
                <Shell name="touch" outlet={outlet} />
              </Show>
            );
            const desktopShow = (
              <Show when={desktop()}>
                <Shell name="desktop" outlet={outlet} />
              </Show>
            );
            return touchFirst ? (
              <>
                {touchShow}
                {desktopShow}
              </>
            ) : (
              <>
                {desktopShow}
                {touchShow}
              </>
            );
          }}
        </WorkspaceTerminals>
      ),
      host,
    );
    try {
      flush();
      const terminal = host.querySelector("textarea")!;
      expect(host.querySelector('[data-shell="desktop"] textarea')).toBe(
        terminal,
      );
      order.length = 0;
      setDesktop(false);
      flush();
      expect(order).toEqual(["desktop out", "touch settled"]);
      expect(host.querySelector('[data-shell="touch"] textarea')).toBe(
        terminal,
      );
      expect(mounts).toBe(1);
      expect(bodyCleanups).toBe(0);
      expect(seenLog.length).toBeGreaterThan(0);
      expect(seenLog).not.toContain(false);
    } finally {
      dispose();
      host.remove();
    }
  });
}

it("ends the body when its pane goes with no successor, and makes a new one when it returns", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const [paneOpen, setPaneOpen] = createSignal(true);
  let mounts = 0;
  let bodyCleanups = 0;
  const dispose = render(
    () => (
      <WorkspaceTerminals
        ids={["tile"]}
        renderBody={() => {
          mounts++;
          onCleanup(() => bodyCleanups++);
          return <textarea data-terminal="" />;
        }}
      >
        {(outlet) => (
          <Show when={paneOpen()}>
            <section data-pane="">{outlet("tile", ALWAYS)}</section>
          </Show>
        )}
      </WorkspaceTerminals>
    ),
    host,
  );
  try {
    flush();
    expect(host.querySelector("[data-pane] textarea")).not.toBeNull();
    setPaneOpen(false);
    flush();
    expect(host.querySelector("textarea")).toBeNull();
    expect(bodyCleanups).toBe(1);
    setPaneOpen(true);
    flush();
    expect(host.querySelector("[data-pane] textarea")).not.toBeNull();
    expect(mounts).toBe(2);
  } finally {
    dispose();
    host.remove();
  }
});

/** `WorkspaceTerminals` inside an `Errored` beside a thrower that throws
 *  while `bad` is true, with one pane behind a `<Show>`. */
function mountBehindBoundary() {
  const host = document.createElement("div");
  document.body.append(host);
  const [bad, setBad] = createSignal(false);
  const [paneOpen, setPaneOpen] = createSignal(false);
  let mounts = 0;
  const Thrower = () => {
    const value = createMemo(() => {
      if (bad()) throw new Error("thrower: down");
      return "up";
    });
    return <span>{value()}</span>;
  };
  const dispose = render(
    () => (
      <Errored fallback={(_why) => <p>fault</p>}>
        <Thrower />
        <WorkspaceTerminals
          ids={["tile"]}
          renderBody={() => {
            mounts++;
            return <textarea data-terminal="" />;
          }}
        >
          {(outlet) => (
            <Show when={paneOpen()}>
              <section data-pane="">{outlet("tile", ALWAYS)}</section>
            </Show>
          )}
        </WorkspaceTerminals>
      </Errored>
    ),
    host,
  );
  flush();
  return {
    host,
    setBad,
    setPaneOpen,
    mounts: () => mounts,
    done: () => {
      dispose();
      host.remove();
    },
  };
}

it("makes no body for a pane opened and closed behind a fallback", () => {
  const m = mountBehindBoundary();
  try {
    m.setBad(true);
    flush();
    expect(m.host.textContent).toBe("fault");
    m.setPaneOpen(true);
    flush();
    expect(m.mounts()).toBe(0);
    m.setPaneOpen(false);
    flush();
    m.setBad(false);
    flush();
    expect(m.host.textContent).toBe("up");
    expect(m.mounts()).toBe(0);
    expect(m.host.querySelector("textarea")).toBeNull();
  } finally {
    m.done();
  }
});

it("makes one body for a pane opened behind a fallback once the content returns", () => {
  const m = mountBehindBoundary();
  try {
    m.setBad(true);
    flush();
    m.setPaneOpen(true);
    flush();
    expect(m.mounts()).toBe(0);
    m.setBad(false);
    flush();
    expect(m.mounts()).toBe(1);
    expect(m.host.querySelector("[data-pane] textarea")).not.toBeNull();
  } finally {
    m.done();
  }
});

it("keeps the body when a newer shell joins in a later flush and the older one leaves after", () => {
  const host = document.createElement("div");
  document.body.append(host);
  // Two shells place the same id across rounds: the second opens in a later
  // flush while the first is still up, so it has already entered when the
  // first leaves. The first's leave must see the destination is no longer its
  // own element and leave it alone.
  const [firstOpen, setFirstOpen] = createSignal(true);
  const [secondOpen, setSecondOpen] = createSignal(false);
  const seenLog: boolean[] = [];
  let mounts = 0;
  let bodyCleanups = 0;
  const dispose = render(
    () => (
      <WorkspaceTerminals
        ids={["tile"]}
        renderBody={(_id, { seen }) => {
          mounts++;
          onCleanup(() => bodyCleanups++);
          createRenderEffect(
            () => {
              const now = seen();
              seenLog.push(now);
              return now;
            },
            () => {},
          );
          return <textarea data-terminal="" />;
        }}
      >
        {(outlet) => (
          <>
            <Show when={firstOpen()}>
              <section data-shell="first">{outlet("tile", ALWAYS)}</section>
            </Show>
            <Show when={secondOpen()}>
              <section data-shell="second">{outlet("tile", ALWAYS)}</section>
            </Show>
          </>
        )}
      </WorkspaceTerminals>
    ),
    host,
  );
  try {
    flush();
    const terminal = host.querySelector("textarea")!;
    expect(host.querySelector('[data-shell="first"] textarea')).toBe(terminal);
    setSecondOpen(true);
    flush();
    expect(host.querySelector('[data-shell="second"] textarea')).toBe(terminal);
    setFirstOpen(false);
    flush();
    expect(host.querySelector('[data-shell="second"] textarea')).toBe(terminal);
    expect(mounts).toBe(1);
    expect(bodyCleanups).toBe(0);
    expect(seenLog.length).toBeGreaterThan(0);
    expect(seenLog).not.toContain(false);
  } finally {
    dispose();
    host.remove();
  }
});

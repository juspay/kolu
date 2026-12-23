/**
 * What `RetainedHost` writes on its element, and that it keeps what is in it.
 *
 * Every case flushes before it reads: Solid stages a write until the next
 * flush. Nothing here drains Solid's diagnostics by hand, because the setup
 * file's `afterEach` fails a case on any that are left
 * (`@kolu/solid-test-setup/setup`).
 */
import { createSignal, flush } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { RetainedHost } from "./RetainedHost";

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
});

function mount(view: () => JSX.Element): HTMLElement {
  root = document.createElement("div");
  document.body.append(root);
  dispose = render(view, root);
  flush();
  const host = root.firstElementChild;
  if (!(host instanceof HTMLElement)) throw new Error("no host was rendered");
  return host;
}

describe("RetainedHost", () => {
  it("skips its contents and takes no input while hidden, and neither while shown", () => {
    const [shown, setShown] = createSignal(false);
    const host = mount(() => <RetainedHost shown={shown()}>kept</RetainedHost>);
    expect(host.style.getPropertyValue("content-visibility")).toBe("hidden");
    expect(host.hasAttribute("inert")).toBe(true);

    setShown(true);
    flush();
    expect(host.style.getPropertyValue("content-visibility")).toBe("visible");
    expect(host.hasAttribute("inert")).toBe(false);

    setShown(false);
    flush();
    expect(host.style.getPropertyValue("content-visibility")).toBe("hidden");
    expect(host.hasAttribute("inert")).toBe(true);
  });

  it("stays out of reach while shown when the caller says so", () => {
    const [busy, setBusy] = createSignal(true);
    const host = mount(() => (
      <RetainedHost shown inert={busy()}>
        kept
      </RetainedHost>
    ));
    expect(host.style.getPropertyValue("content-visibility")).toBe("visible");
    expect(host.hasAttribute("inert")).toBe(true);

    setBusy(false);
    flush();
    expect(host.hasAttribute("inert")).toBe(false);
  });

  it("sizes a shared slot while shown and leaves the flow while hidden, when stacked", () => {
    const [shown, setShown] = createSignal(true);
    const host = mount(() => (
      <RetainedHost shown={shown()} stacked>
        kept
      </RetainedHost>
    ));
    expect(host.style.position).toBe("relative");
    expect(host.style.inset).toBe("0");

    setShown(false);
    flush();
    expect(host.style.position).toBe("absolute");
    expect(host.style.inset).toBe("0");
  });

  it("writes no position and no inset when it is not stacked", () => {
    const [shown, setShown] = createSignal(true);
    const host = mount(() => <RetainedHost shown={shown()}>kept</RetainedHost>);
    expect(host.style.position).toBe("");
    expect(host.style.inset).toBe("");

    setShown(false);
    flush();
    expect(host.style.position).toBe("");
    expect(host.style.inset).toBe("");
  });

  it("carries the caller's attributes, ref and class, and keeps the class across a flip", () => {
    const [shown, setShown] = createSignal(true);
    let handed: HTMLDivElement | undefined;
    const host = mount(() => (
      <RetainedHost
        shown={shown()}
        ref={(el) => {
          handed = el;
        }}
        role="complementary"
        data-testid="kept-view"
        class={["absolute inset-0", { "w-0": !shown() }]}
      >
        kept
      </RetainedHost>
    ));
    expect(handed).toBe(host);
    expect(host.getAttribute("role")).toBe("complementary");
    expect(host.getAttribute("data-testid")).toBe("kept-view");
    expect([...host.classList]).toEqual(["absolute", "inset-0"]);

    setShown(false);
    flush();
    expect([...host.classList].sort()).toEqual(["absolute", "inset-0", "w-0"]);

    setShown(true);
    flush();
    expect([...host.classList]).toEqual(["absolute", "inset-0"]);
    expect(host.getAttribute("role")).toBe("complementary");
    expect(host.getAttribute("data-testid")).toBe("kept-view");
  });

  it("never sets aria-hidden", () => {
    const [shown, setShown] = createSignal(false);
    const host = mount(() => <RetainedHost shown={shown()}>kept</RetainedHost>);
    expect(host.hasAttribute("aria-hidden")).toBe(false);
    setShown(true);
    flush();
    expect(host.hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps the same child node through hidden, shown, hidden", () => {
    const [shown, setShown] = createSignal(false);
    const host = mount(() => (
      <RetainedHost shown={shown()}>
        <input data-testid="kept-input" />
      </RetainedHost>
    ));
    const child = host.firstElementChild;
    expect(child?.getAttribute("data-testid")).toBe("kept-input");

    setShown(true);
    flush();
    expect(host.firstElementChild).toBe(child);

    setShown(false);
    flush();
    expect(host.firstElementChild).toBe(child);
    expect(child?.isConnected).toBe(true);
  });

  it("refuses a style and an aria-hidden at the type", () => {
    mount(() => (
      <>
        {/* @ts-expect-error the host's inline style is its own */}
        <RetainedHost shown style={{ opacity: "0.4" }}>
          kept
        </RetainedHost>
        {/* @ts-expect-error `inert` is what hides it from assistive technology */}
        <RetainedHost shown aria-hidden="true">
          kept
        </RetainedHost>
      </>
    ));
  });
});

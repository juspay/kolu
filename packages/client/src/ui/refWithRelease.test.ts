// @vitest-environment happy-dom
/** The two ref helpers under the normal test setup, which fails a test on any
 *  Solid diagnostic: a leave that writes a signal and a store must not raise
 *  `REACTIVE_WRITE_IN_OWNED_SCOPE`. Each ref is made in its owner's body and
 *  called from outside it, as a ref callback is (Solid counts a ref callback
 *  as imperative work, not the body's). */

import { createRoot, createSignal, createStore, flush } from "solid-js";
import { expect, it } from "vitest";
import { refWithLeave, refWithRelease } from "./refWithRelease";

it("refWithLeave joins the element when the ref is called, before any flush", () => {
  const joined: Element[] = [];
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refWithLeave<HTMLDivElement>(
      (at) => joined.push(at),
      () => {},
    );
    return [made, d] as const;
  });
  ref(el);
  expect(joined).toEqual([el]);
  flush();
  dispose();
});

it("refWithLeave leaves once, with that element, when its settled owner is disposed", () => {
  const [held, setHeld] = createSignal<readonly Element[]>([]);
  const [byId, setById] = createStore<Record<string, Element | undefined>>({});
  const left: Element[] = [];
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refWithLeave<HTMLDivElement>(
      (at) => {
        setHeld((els) => [...els, at]);
        setById((all) => {
          all.a = at;
        });
      },
      (at) => {
        left.push(at);
        setHeld((els) => els.filter((x) => x !== at));
        setById((all) => {
          delete all.a;
        });
      },
    );
    return [made, d] as const;
  });
  ref(el);
  flush();
  expect(held()).toEqual([el]);
  expect(byId.a).toBe(el);

  dispose();
  flush();
  expect(left).toEqual([el]);
  expect(held()).toEqual([]);
  expect(byId.a).toBeUndefined();
});

it("refWithRelease releases once, with the element, when its owner is disposed", () => {
  const released: Element[] = [];
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refWithRelease<HTMLDivElement>(
      () => {},
      (at) => released.push(at),
    );
    return [made, d] as const;
  });
  ref(el);
  flush();
  dispose();
  expect(released).toEqual([el]);
});

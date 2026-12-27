// @vitest-environment happy-dom
/** The two ref helpers under the normal test setup, which fails a test on any
 *  Solid diagnostic: an `enter` and its undo that write a signal and a store
 *  must not raise `REACTIVE_WRITE_IN_OWNED_SCOPE`. A ref made with
 *  `createRoot` is called from outside its owner, as a ref callback is. The
 *  boundary cases render through `render`, so the element is really attached
 *  or not. */

import {
  createMemo,
  createRoot,
  createSignal,
  createStore,
  Errored,
  flush,
  Show,
} from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { afterEach, expect, it } from "vitest";
import { refOnSettled, refWithRelease } from "./refWithRelease";

let disposeRender: (() => void) | undefined;
afterEach(() => {
  disposeRender?.();
  disposeRender = undefined;
  flush();
  document.body.innerHTML = "";
});

it("refOnSettled enters nothing when the ref is called, and enters once with that element after a flush", () => {
  const entered: Element[] = [];
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refOnSettled<HTMLDivElement>((at) => {
      entered.push(at);
      return () => {};
    });
    return [made, d] as const;
  });
  ref(el);
  expect(entered).toEqual([]);
  flush();
  expect(entered).toEqual([el]);
  dispose();
});

it("refOnSettled's enter and undo may write a signal and a store; disposing the owner undoes once", () => {
  const [held, setHeld] = createSignal<readonly Element[]>([]);
  const [byId, setById] = createStore<Record<string, Element | undefined>>({});
  const left: Element[] = [];
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refOnSettled<HTMLDivElement>((at) => {
      setHeld((els) => [...els, at]);
      setById((all) => {
        all.a = at;
      });
      return () => {
        left.push(at);
        setHeld((els) => els.filter((x) => x !== at));
        setById((all) => {
          delete all.a;
        });
      };
    });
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

it("refOnSettled: an owner disposed before any flush neither enters nor undoes", () => {
  let entered = 0;
  let left = 0;
  const el = document.createElement("div");
  const [ref, dispose] = createRoot((d) => {
    const made = refOnSettled<HTMLDivElement>(() => {
      entered++;
      return () => {
        left++;
      };
    });
    return [made, d] as const;
  });
  ref(el);
  dispose();
  flush();
  expect(entered).toBe(0);
  expect(left).toBe(0);
});

it("refOnSettled enters an element that is on the page", () => {
  const connected: boolean[] = [];
  const Part = () => {
    const ref = refOnSettled<HTMLDivElement>((el) => {
      connected.push(el.isConnected);
      return () => {};
    });
    return <div ref={ref} />;
  };
  disposeRender = render(() => <Part />, document.body);
  flush();
  expect(connected).toEqual([true]);
});

/** A boundary whose content holds a thrower (it throws while `bad` is true)
 *  and, beside it, a `<Show>` of an element carrying a `refOnSettled`. */
function mountBehindBoundary() {
  const [bad, setBad] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const log = {
    entered: [] as boolean[],
    left: 0,
    built: [] as HTMLDivElement[],
  };
  const Thrower = (): JSX.Element => {
    const value = createMemo(() => {
      if (bad()) throw new Error("thrower: down");
      return "up";
    });
    return <span>{value()}</span>;
  };
  const Part = () => {
    const ref = refOnSettled<HTMLDivElement>((el) => {
      log.entered.push(el.isConnected);
      return () => {
        log.left++;
      };
    });
    return (
      <div
        ref={(el) => {
          log.built.push(el);
          ref(el);
        }}
      />
    );
  };
  disposeRender = render(
    () => (
      <Errored fallback={(_why) => <p>fault</p>}>
        <Thrower />
        <Show when={open()}>
          <Part />
        </Show>
      </Errored>
    ),
    document.body,
  );
  flush();
  return { setBad, setOpen, log };
}

it("refOnSettled: a part opened and closed behind a fallback enters nothing and undoes nothing", () => {
  const { setBad, setOpen, log } = mountBehindBoundary();
  setBad(true);
  flush();
  expect(document.body.textContent).toBe("fault");

  setOpen(true);
  flush();
  expect(log.entered).toEqual([]);
  for (const el of log.built) expect(el.isConnected).toBe(false);

  setOpen(false);
  flush();
  expect(log.left).toBe(0);

  setBad(false);
  flush();
  expect(document.body.textContent).toBe("up");
  expect(log.entered).toEqual([]);
  expect(log.left).toBe(0);
});

it("refOnSettled: a part opened behind a fallback enters once, on the page, when the content returns", () => {
  const { setBad, setOpen, log } = mountBehindBoundary();
  setBad(true);
  flush();
  setOpen(true);
  flush();
  expect(log.entered).toEqual([]);

  setBad(false);
  flush();
  expect(document.body.textContent).toBe("up");
  expect(log.entered).toEqual([true]);
  expect(log.left).toBe(0);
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

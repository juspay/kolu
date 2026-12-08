// @vitest-environment happy-dom
/**
 * THE CHECKS BAR DRAWS THE LIVE TALLY IT IS GIVEN — one segment per count,
 * each as wide as its share of the whole, and the counts in its tooltip. A
 * bar of nothing is not drawn at all (`WorkCard` asks for a tally first).
 */

import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import ChecksBar from "./ChecksBar";

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  root?.remove();
  dispose = undefined;
  root = undefined;
});

describe("a pull request's checks bar", () => {
  it("draws passed, failed and running as shares of the whole", () => {
    root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => <ChecksBar tally={{ pass: 4, fail: 1, pending: 3, total: 8 }} />,
      root,
    );
    const bar = root.querySelector<HTMLElement>(
      '[data-testid="work-checks-bar"]',
    );
    expect(bar).not.toBeNull();
    expect(bar?.dataset.pass).toBe("4");
    expect(bar?.dataset.fail).toBe("1");
    expect(bar?.dataset.pending).toBe("3");
    expect(bar?.title).toBe("4 passed · 1 failed · 3 running");
    const segments = [...(bar?.children ?? [])].map(
      (one) => (one as HTMLElement).style.width,
    );
    expect(segments).toEqual(["50%", "12.5%", "37.5%"]);
  });
});

// @vitest-environment happy-dom
/** THE PALETTE'S TERMINAL ROWS AT FLEET SIZE — 300 terminals whose metadata
 *  are reactive store leaves.
 *
 *  The rows are built whether or not the palette is open. Reading the fleet
 *  in ONE computation subscribes it to a field of every terminal, so a few
 *  hundred terminals cross Solid's development-build wide-scope judgement
 *  (200 sources) and the browser-test lane fails on the objection. The rows
 *  are therefore built one terminal at a time, joined in chunks, and the
 *  cross-terminal work — collision keys, hues, host grouping — runs on those
 *  plain facts. This test fails if that shape is undone: the same 300 store
 *  terminals in one scope raise `WIDE_SCOPE_DEPS`. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { TerminalId } from "kolu-common/surface";
import { createRoot, createStore, flush } from "solid-js";
import { expect, it, vi } from "vitest";

vi.mock("../wire", () => ({
  padiMap: { entry: () => ({ state: () => ({ kind: "connected" }) }) },
  hostKeys: () => [LOCAL_HOST],
  interpretClientError: () => {},
}));

import { terminalPalette } from "./fleetActions";

const TERMINALS = 300;

/** Every field `terminalKey` and `workspaceSearchText` read, so a row's own
 *  computation is real and the one-scope spelling would pay for all of them. */
const metaAt = (n: number) =>
  ({
    cwd: `/w/repo-${n}`,
    git: { kind: "none" },
    state: {
      kind: "active",
      foreground: null,
      agent: null,
      pr: { kind: "absent" },
    },
    restoreTarget: null,
    intent: null,
  }) as never;

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

it("builds 300 terminals' palette rows with no wide memo", () => {
  const rows = Array.from({ length: TERMINALS }, (_, n) => ({
    host: LOCAL_HOST,
    id: `t${n}` as TerminalId,
    recencyAt: n,
    meta: metaAt(n),
  }));
  const [store] = createStore({ terminals: rows });
  const fleet = () => store.terminals;

  let actions: ReturnType<ReturnType<typeof terminalPalette>["rows"]> = [];
  const dispose = createRoot((disposeRoot) => {
    const palette = terminalPalette(
      fleet,
      () => [LOCAL_HOST],
      () => LOCAL_HOST,
      () => {},
      () => {},
    );
    actions = palette.rows();
    flush();
    actions = palette.rows();
    return disposeRoot;
  });
  try {
    expect(diagnostics()).toEqual([]);
    expect(actions).toHaveLength(TERMINALS);
    const ids = actions.map((one) =>
      one.row?.kind === "terminal" ? one.row.terminalId : null,
    );
    expect(new Set(ids).size).toBe(TERMINALS);
    // The cross-terminal pass ran on the plain facts: every row has its hues
    // and its own label, and the labels are unique per terminal here.
    for (const one of actions) {
      expect(one.row?.kind).toBe("terminal");
      if (one.row?.kind === "terminal") {
        expect(one.row.repoColor).toBeTruthy();
        expect(one.row.annotationColor).toBeTruthy();
        expect(one.row.branchLabel).not.toBe("");
      }
    }
    expect(new Set(actions.map((one) => one.name)).size).toBe(TERMINALS);
  } finally {
    dispose();
  }
});

/** A SUBSCRIPTION'S ERROR, INTERPRETED WHERE IT LANDS.
 *
 *  A failing subscription hands its error to the interpreter from its error
 *  EDGE — an effect callback, where Solid refuses a reactive read. The
 *  per-host arm still has to know which host is active, so it asks once, as a
 *  sample: the active host toasts, a background host logs, and Solid reports
 *  nothing. A tracked read there was the dev lane's `STRICT_READ_UNTRACKED` on
 *  `groundedActiveHost`, seven times over a deploy. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { LOCAL_HOST } from "kolu-common/hostKey";
import type { HostKey } from "kolu-common/surfacesWithPadi";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("solid-sonner", () => ({ toast: { error: toastError } }));

import { createClientErrorInterpreter } from "./clientErrorPolicy";

const REMOTE: HostKey = { kind: "remote", target: "build-box" } as HostKey;

const drained = (): string[] =>
  takeSolidDiagnostics().map((e) => `[${e.severity}] ${e.code} ${e.message}`);

it("toasts for the active host and logs for a background one, from an error edge", () => {
  drained();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const [active] = createSignal<HostKey | null>(LOCAL_HOST);
  const interpret = createClientErrorInterpreter(active);
  const [failure, setFailure] = createSignal<
    { error: Error; key: HostKey } | undefined
  >(undefined);
  const dispose = createRoot((disposeRoot) => {
    createEffect(failure, (landed) => {
      if (landed === undefined) return;
      interpret({ kind: "scopedSub", label: "terminals" }, landed.error, {
        key: landed.key,
      });
    });
    return disposeRoot;
  });
  try {
    flush();
    setFailure({ error: new Error("boom"), key: LOCAL_HOST });
    flush();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("terminals: boom", {
      id: "scopedSub:terminals:local",
    });

    setFailure({ error: new Error("far away"), key: REMOTE });
    flush();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledOnce();
    expect(drained()).toEqual([]);
  } finally {
    logged.mockRestore();
    dispose();
  }
});

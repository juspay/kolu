/** The "Restart kaval" action names the host it restarts.
 *
 *  The press for a remote host used to ride whichever host was ACTIVE when the
 *  call landed (`activePadiRpc`), trusting that the dialog only shows while its
 *  host is active. These pins hold the host-explicit contract instead: the call
 *  goes to the named host's padi, the in-flight guard is that host's, and every
 *  toast says which host it is about. */

import { KavalContractSkew, KavalNotReplaced } from "@kolu/padi-client/surface";
import { Effect, Fiber } from "effect";
import type { HostKey } from "kolu-common/hostKey";
import { flush } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { restartDaemon, restartInFlight } from "./useDaemonRestart";

const LOCAL: HostKey = { kind: "local" };
const ZEST: HostKey = { kind: "remote", target: "zest" };

// What each host's padi was asked, and what it answers next. The active host is
// LOCAL throughout, and the active-host face is LOCAL's — so a restart that
// still rode the active host would land on LOCAL and be seen doing it.
const bag = vi.hoisted(() => ({
  calls: [] as string[],
  answer: new Map<string, () => Effect.Effect<void, unknown>>(),
  toasts: [] as Array<{ kind: string; message: string }>,
}));

vi.mock("../wire", () => {
  const face = (name: string) => ({
    lifecycle: {
      recycleKaval: () =>
        Effect.suspend(() => {
          bag.calls.push(name);
          return bag.answer.get(name)?.() ?? Effect.void;
        }),
    },
  });
  const nameOf = (h: HostKey) => (h.kind === "local" ? "local" : h.target);
  return {
    activeHost: () => ({ kind: "local" }),
    activePadiRpc: face("local"),
    padiRpcOf: (h: HostKey) => face(nameOf(h)),
    client: {},
  };
});

// The daemon-status module reaches the whole wire; the restart reads only the
// warming fold from it, and no status is ever warming here.
vi.mock("./useDaemonStatus", () => ({
  daemonChannelLive: () => true,
  liveWarming: () => false,
}));

vi.mock("solid-sonner", () => {
  const at =
    (kind: string) =>
    (message: string): string => {
      bag.toasts.push({ kind, message });
      return `toast-${bag.toasts.length}`;
    };
  return {
    toast: {
      loading: at("loading"),
      success: at("success"),
      error: at("error"),
    },
  };
});

beforeEach(() => {
  bag.calls.length = 0;
  bag.answer.clear();
  bag.toasts.length = 0;
});

const lastToast = () => bag.toasts.at(-1);

describe("restartDaemon(host)", () => {
  it("restarts the NAMED host's kaval, never the active one's", async () => {
    await Effect.runPromise(restartDaemon(ZEST));

    expect(bag.calls).toEqual(["zest"]);
    expect(bag.toasts[0]).toEqual({
      kind: "loading",
      message: "Restarting kaval on zest…",
    });
    expect(lastToast()).toEqual({
      kind: "success",
      message: "kaval restarted on zest — your terminals are coming back",
    });
  });

  it("a restart in flight on one host does not gate another host's", async () => {
    let release!: () => void;
    bag.answer.set("zest", () =>
      Effect.callback<void>((resume) => {
        release = () => resume(Effect.void);
      }),
    );

    const zest = Effect.runFork(restartDaemon(ZEST));
    await Effect.runPromise(Effect.yieldNow);
    flush();
    expect(restartInFlight(ZEST, undefined)).toBe(true);
    expect(restartInFlight(LOCAL, undefined)).toBe(false);

    // A second press for the in-flight host is swallowed; the other host's is not.
    await Effect.runPromise(restartDaemon(ZEST));
    await Effect.runPromise(restartDaemon(LOCAL));
    expect(bag.calls).toEqual(["zest", "local"]);

    release();
    await Effect.runPromise(Fiber.join(zest));
    flush();
    expect(restartInFlight(ZEST, undefined)).toBe(false);
  });

  it("a refused restart names the host, says why in plain words, and that the terminals are back", async () => {
    bag.answer.set("zest", () =>
      Effect.fail(
        new KavalNotReplaced({ reason: "pid-not-a-holder", pid: 42 }),
      ),
    );

    await Effect.runPromise(restartDaemon(ZEST));

    expect(lastToast()).toEqual({
      kind: "error",
      message:
        "kaval on zest was not restarted — the process the daemon named is not the one holding its socket. The old daemon is still running; your terminals are back.",
    });
  });

  it("a contract skew keeps its guidance and names the host", async () => {
    bag.answer.set("zest", () =>
      Effect.fail(
        new KavalContractSkew({ daemonVersion: "8.0", requiredVersion: "9.0" }),
      ),
    );

    await Effect.runPromise(restartDaemon(ZEST));

    const toast = lastToast();
    expect(toast?.kind).toBe("error");
    expect(toast?.message).toMatch(/^Couldn’t restart kaval on zest: /);
    expect(toast?.message).toContain("Use “Update & restart kaval”.");
  });

  it("any other failure names the host and carries its message", async () => {
    bag.answer.set("zest", () => Effect.fail(new Error("the link went away")));

    await Effect.runPromise(restartDaemon(ZEST));

    expect(lastToast()).toEqual({
      kind: "error",
      message: "Couldn’t restart kaval on zest: the link went away",
    });
  });
});

/** The "Restart kaval" action names the host it restarts.
 *
 *  The press for a remote host used to ride whichever host was ACTIVE when the
 *  call landed (`activePadiRpc`), trusting that the dialog only shows while its
 *  host is active. These pins hold the host-explicit contract instead: the call
 *  goes to the named host's padi, the in-flight guard is that host's, and every
 *  toast says which host it is about. */

import {
  type DaemonStatus,
  KavalContractSkew,
  KavalNotReplaced,
} from "@kolu/padi-client/surface";
import { Effect, Fiber } from "effect";
import type { HostKey } from "kolu-common/hostKey";
import { flush } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { restartDaemon, restartInFlight } from "./useDaemonRestart";

const LOCAL: HostKey = { kind: "local" };
const REMOTE: HostKey = { kind: "remote", target: "example-host" };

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
// warming fold from it — the real one, from its side-effect-free home.
vi.mock("./useDaemonStatus", async () => ({
  liveWarming: (await import("./daemonPresentation")).liveWarming,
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
    await Effect.runPromise(restartDaemon(REMOTE));

    expect(bag.calls).toEqual(["example-host"]);
    expect(bag.toasts[0]).toEqual({
      kind: "loading",
      message: "Restarting kaval on example-host…",
    });
    expect(lastToast()).toEqual({
      kind: "success",
      message:
        "kaval restarted on example-host — your terminals are coming back",
    });
  });

  it("a restart in flight on one host does not gate another host's", async () => {
    let release!: () => void;
    bag.answer.set("example-host", () =>
      Effect.callback<void>((resume) => {
        release = () => resume(Effect.void);
      }),
    );

    const remote = Effect.runFork(restartDaemon(REMOTE));
    await Effect.runPromise(Effect.yieldNow);
    flush();
    expect(restartInFlight(REMOTE, undefined, true)).toBe(true);
    expect(restartInFlight(LOCAL, undefined, true)).toBe(false);

    // A second press for the in-flight host is swallowed; the other host's is not.
    await Effect.runPromise(restartDaemon(REMOTE));
    await Effect.runPromise(restartDaemon(LOCAL));
    expect(bag.calls).toEqual(["example-host", "local"]);

    release();
    await Effect.runPromise(Fiber.join(remote));
    flush();
    expect(restartInFlight(REMOTE, undefined, true)).toBe(false);
  });

  it("a restart another client began counts as in flight only over THIS host's own live link", () => {
    const warming = { state: "restarting" } as DaemonStatus;
    // The caller passes the host's own liveness: a warming status over a dead
    // link is stale, whatever the active host's channel says.
    expect(restartInFlight(REMOTE, warming, true)).toBe(true);
    expect(restartInFlight(REMOTE, warming, false)).toBe(false);
  });

  it("a restart refused before anything was touched names the host, says why, and that the terminals are untouched", async () => {
    bag.answer.set("example-host", () =>
      Effect.fail(
        new KavalNotReplaced({
          reason: "pid-not-a-holder",
          pid: 42,
          terminals: "untouched",
        }),
      ),
    );

    await Effect.runPromise(restartDaemon(REMOTE));

    expect(lastToast()).toEqual({
      kind: "error",
      message:
        "kaval on example-host was not restarted — the process the daemon named is not the one holding its socket. The old daemon is still running; nothing was stopped, and your terminals are untouched.",
    });
  });

  it("a restart refused after the drain says the terminals are coming back on the old daemon", async () => {
    bag.answer.set("example-host", () =>
      Effect.fail(
        new KavalNotReplaced({ reason: "no-pid", terminals: "coming-back" }),
      ),
    );

    await Effect.runPromise(restartDaemon(REMOTE));

    expect(lastToast()).toEqual({
      kind: "error",
      message:
        "kaval on example-host was not restarted — the running daemon did not say which process it is. The old daemon is still running; your terminals are coming back on it.",
    });
  });

  it("a contract skew keeps its guidance and names the host", async () => {
    bag.answer.set("example-host", () =>
      Effect.fail(
        new KavalContractSkew({ daemonVersion: "8.0", requiredVersion: "9.0" }),
      ),
    );

    await Effect.runPromise(restartDaemon(REMOTE));

    const toast = lastToast();
    expect(toast?.kind).toBe("error");
    expect(toast?.message).toMatch(/^Couldn’t restart kaval on example-host: /);
    expect(toast?.message).toContain("Use “Update & restart kaval”.");
  });

  it("any other failure names the host and carries its message", async () => {
    bag.answer.set("example-host", () =>
      Effect.fail(new Error("the link went away")),
    );

    await Effect.runPromise(restartDaemon(REMOTE));

    expect(lastToast()).toEqual({
      kind: "error",
      message: "Couldn’t restart kaval on example-host: the link went away",
    });
  });
});

/**
 * The socket, against real children.
 *
 * Two claims used to be false in the copies this package replaces, and they
 * are the ones a mock cannot hold: an exec that fails arrives as an event
 * after spawn has returned (an unhandled one is an uncaught exception), and
 * a close listener attached after the kill misses a child that is already
 * gone. Both are asserted here, against processes this host actually starts.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { expect, test, vi } from "vitest";

import { Hung, run, start } from "./child.ts";

test("a child that never ran answers with the system's own reason, and takes nothing down with it", async () => {
  const child = start("/nonexistent/olai-test/not-a-program");

  expect(await child.unstartable).toContain("ENOENT");
  expect(child.failed()?.includes("ENOENT")).toBe(true);
});

test("a child that started never settles unstartable", async () => {
  const child = start(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"]);
  try {
    const settled = await Promise.race([
      child.unstartable.then(() => "settled"),
      new Promise((resolve) => setTimeout(() => resolve("still waiting"), 250)),
    ]);
    expect(settled).toBe("still waiting");
    expect(child.failed()).toBeUndefined();
  } finally {
    child.kill("SIGKILL");
    await child.closed;
  }
});

test("stderr is drained by default, so a pipe nobody reads cannot block", async () => {
  const child = start(process.execPath, [
    "-e",
    "process.stderr.write('from stderr\\n')",
  ]);
  const close = await child.wait(5_000, "stderr writer");
  expect(close.code).toBe(0);
  expect(child.err()).toContain("from stderr");
  expect(child.said()).toContain("from stderr");
});

test("stdout is not drained by default: it is often a protocol", async () => {
  const child = start(
    process.execPath,
    ["-e", "process.stdout.write('from stdout\\n')"],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const chunks: Array<string> = [];
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => chunks.push(chunk));
  await child.wait(5_000, "stdout writer");
  expect(chunks.join("")).toContain("from stdout");
  expect(child.out()).toBe("");
  expect(child.said()).toBe("");
});

test("opting into draining stdout fills the box", async () => {
  const child = start(
    process.execPath,
    ["-e", "process.stdout.write('hello\\n')"],
    {
      drain: { stdout: true },
    },
  );
  await child.wait(5_000, "drained stdout");
  expect(child.out()).toContain("hello");
});

test("wait throws Hung with what the child said, rather than answering false", async () => {
  const child = start(process.execPath, [
    "-e",
    "process.stderr.write('still here\\n'); setTimeout(() => {}, 10_000)",
  ]);
  try {
    // The chunk is the event; 200ms is only the hang detector after it.
    // Under CI load the write can land after 200ms, and a clock-first
    // wait then throws Hung with an empty box — the flake the wait
    // discipline exists to not have.
    await new Promise<void>((resolve, reject) => {
      const look = () => {
        if (child.err().includes("still here")) resolve();
      };
      child.stderr?.on("data", look);
      look();
      void child.closed.then(() =>
        reject(
          new Error(
            `the sleeper exited before it said anything:\n${child.said()}`,
          ),
        ),
      );
    });
    try {
      await child.wait(200, "the sleeper");
      throw new Error("wait should have hung");
    } catch (cause) {
      expect(cause).toBeInstanceOf(Hung);
      if (!(cause instanceof Hung)) return;
      expect(cause.said).toContain("still here");
      expect(cause.message).toContain("the sleeper");
    }
  } finally {
    child.kill("SIGKILL");
    await child.closed;
  }
});

test("wait resolves from the listener attached at spawn, even when the child is already gone", async () => {
  const child = start(process.execPath, ["-e", "process.exit(7)"]);
  // The close may already have happened. The listener was attached at spawn,
  // so this is a read of a settled promise, not a wait for an event that
  // will never come again.
  const close = await child.wait(5_000, "already gone");
  expect(close.code).toBe(7);
});

test("kill of a gone child is ESRCH, and ESRCH is success", async () => {
  const child = start(process.execPath, ["-e", "process.exit(0)"]);
  await child.closed;
  expect(() => child.kill("SIGTERM")).not.toThrow();
});

test("stop escalates from SIGTERM to SIGKILL when the child ignores the first", async () => {
  // A shell that traps SIGTERM, not a JS process: a JS process that listens
  // for SIGTERM would exit on it and make this a SIGTERM success, never
  // exercising the escalation. Echo first so
  // the trap is installed before we signal — a spawn-then-kill race
  // would otherwise SIGTERM a shell that had not trapped yet.
  const child = start(
    "sh",
    ["-c", 'trap "" TERM; echo ready; while true; do :; done'],
    {
      drain: { stdout: true },
    },
  );
  await new Promise<void>((resolve, reject) => {
    const look = () => {
      if (child.out().includes("ready")) resolve();
    };
    child.stdout?.on("data", look);
    look();
    void child.closed.then(() =>
      reject(
        new Error(`the trapper exited before it was ready:\n${child.said()}`),
      ),
    );
  });
  const close = await child.stop({ graceMs: 200 });
  expect(close.signal).toBe("SIGKILL");
});

test("run answers ok for a child that printed and exited 0", async () => {
  const result = await run(process.execPath, [
    "-e",
    "process.stdout.write('hi\\n')",
  ]);
  expect(result.ok).toBe(true);
  expect(result.code).toBe(0);
  expect(result.out).toContain("hi");
  expect(result.said).toContain("hi");
});

test("run answers with stderr when the child exits non-zero", async () => {
  const result = await run(process.execPath, [
    "-e",
    "process.stderr.write('nope\\n'); process.exit(3)",
  ]);
  expect(result.ok).toBe(false);
  expect(result.code).toBe(3);
  expect(result.said).toContain("nope");
});

test("run answers the exec failure rather than throwing it", async () => {
  const result = await run("/nonexistent/olai-test/not-a-program");
  expect(result.ok).toBe(false);
  expect(result.said).toContain("ENOENT");
});

test("run refuses when the child said more than maxBuffer, quoting the tail", async () => {
  // The contract execFile had and this socket inverted: a cap is a loud
  // refusal, never a silent truncate. Probe shape from #367's review: a
  // 100 KB child against a 64 KB cap used to answer ok:true with 65536
  // bytes of tail; a parser of that output would drop the head and still
  // say the listing was complete.
  const cap = 64 * 1024;
  const result = await run(
    process.execPath,
    ["-e", "process.stdout.write('H'.repeat(100 * 1024))"],
    { maxBuffer: cap },
  );
  expect(result.ok).toBe(false);
  expect(result.said).toContain("said more than");
  expect(result.said).toContain(`${cap} bytes`);
  expect(result.said).toContain("tail quoted");
  expect(result.out.length).toBe(cap);
  expect(result.out).toBe("H".repeat(cap));
});

test("run throws Hung on a hang, with what the child said", async () => {
  // 3s is a hang detector, not a wait: the child sleeps 10s. 200ms
  // lost to spawn under CI load and quoted an empty box.
  try {
    await run(
      process.execPath,
      [
        "-e",
        "process.stderr.write('working\\n'); setTimeout(() => {}, 10_000)",
      ],
      { timeout: 3_000 },
    );
    throw new Error("run should have hung");
  } catch (cause) {
    expect(cause).toBeInstanceOf(Hung);
    if (!(cause instanceof Hung)) return;
    expect(cause.said).toContain("working");
    expect(cause.message).toContain("did not finish");
  }
});

test("a process group ends when the process that started it is killed outright", async () => {
  // A spawner — standing in for a test worker or a server — starts a group
  // whose member writes into the very pipe the spawner's own stdout is. This
  // test holds the read end, so the pipe ends only once EVERY writer is gone:
  // the spawner, and the member it left behind.
  const childTs = new URL("./child.ts", import.meta.url).href;
  const spawner = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { start } from ${JSON.stringify(childTs)};
       const member = start(process.execPath, ["-e", "setInterval(() => {}, 1000)"],
         { processGroup: true, stdio: ["ignore", "inherit", "ignore"] });
       process.stdout.write(member.pid + "\\n");
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const ended = once(spawner.stdout!, "end");
  const [line] = (await once(
    createInterface({ input: spawner.stdout! }),
    "line",
  )) as [string];
  const member = Number(line);
  expect(Number.isInteger(member)).toBe(true);

  // SIGKILL: no handler, no `exit` listener, no clean-up of its own runs.
  spawner.kill("SIGKILL");
  // The awaited signal is the pipe's end. The clock is only a hang detector,
  // so a broken tie fails here — and ends the member it left — instead of
  // timing the whole test out with a stray process behind it.
  const verdict = await Promise.race([
    ended.then(() => "member gone" as const),
    new Promise<"member still running">((resolve) =>
      setTimeout(() => resolve("member still running"), 10_000).unref(),
    ),
  ]);
  // Still running means still alive, so its pid is still its own to end.
  if (verdict === "member still running") process.kill(member, "SIGKILL");
  expect(verdict).toBe("member gone");
});

test("process groups stop descendants that ignore SIGTERM", async () => {
  const script = `const {spawn}=require('node:child_process');
    spawn(process.execPath,['-e','process.on("SIGTERM",()=>{}); process.stdout.write("ready"); setInterval(()=>{},1000)'],{stdio:['ignore',1,2]});
    setInterval(()=>{},1000);`;
  const child = start(process.execPath, ["-e", script], { processGroup: true });
  try {
    await new Promise<void>((resolve) =>
      child.stdout!.once("data", () => resolve()),
    );
    const close = await child.stop({ graceMs: 50 });
    expect(close.signal).toBe("SIGTERM");
  } finally {
    child.kill("SIGKILL");
  }
});

/** DARWIN'S ANSWER to a group signal that reaches nobody: `killpg` skips
 *  zombies and, having signalled no member, says EPERM — not ESRCH (XNU
 *  `killpg1`: `nfound ? 0 : EPERM`). That is a leader that has exited but is
 *  not reaped yet, or only exited members left. Linux signals the zombie and
 *  succeeds, so this host stands in for Darwin by answering a group signal
 *  the way it would. */
const darwinGroupSignal = () => {
  const real = process.kill.bind(process);
  return vi
    .spyOn(process, "kill")
    .mockImplementation((pid: number, signal?: string | number) => {
      if (pid < 0)
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      return real(pid, signal);
    });
};

test("stopping a group whose leader has exited is done, though Darwin answers EPERM", async () => {
  const child = start(process.execPath, ["-e", ""], { processGroup: true });
  await child.closed;
  const spy = darwinGroupSignal();
  try {
    expect((await child.stop({ graceMs: 50 })).code).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

test("a group EPERM before the leader's exit is seen asks the leader itself", async () => {
  const child = start(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)"],
    { processGroup: true },
  );
  await new Promise<void>((resolve) =>
    child.stdout!.once("data", () => resolve()),
  );
  const spy = darwinGroupSignal();
  try {
    // The leader takes the signal by pid, and the stop ends with it.
    expect((await child.stop({ graceMs: 2_000 })).signal).toBe("SIGTERM");
  } finally {
    spy.mockRestore();
    child.kill("SIGKILL");
  }
});

test("a leader that refuses the signal too is an EPERM that surfaces", async () => {
  const child = start(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)"],
    { processGroup: true },
  );
  await new Promise<void>((resolve) =>
    child.stdout!.once("data", () => resolve()),
  );
  const real = process.kill.bind(process);
  const spy = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });
  try {
    expect(() => child.kill("SIGTERM")).toThrow("EPERM");
  } finally {
    spy.mockRestore();
    if (child.pid !== undefined) real(-child.pid, "SIGKILL");
  }
});

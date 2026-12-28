/**
 * The pid-gate mechanism, unit-level — acquire / held / stale-reap / release /
 * read, with real OS pids for the liveness probe (a live child for "held", a
 * reaped child for "stale"). Pins the pid-first tolerant-reader law, the ±2 s
 * start-time tolerance, and the #2011 one-field recycle path.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { type createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertDaemonSpawnAllowed,
  describeDaemon,
} from "@kolu/daemon-test-gate";
import { afterEach, expect, it } from "vitest";
import {
  acquirePidGate,
  claimPidGate,
  confirmHeldGate,
  gateIdentity,
  gatePid,
  identitiesMatch,
  isHolderLive,
  liveHolderPid,
  type ProcessIdentity,
  type ReadProcessIdentity,
  readGateIdentity,
  socketServeState,
  START_TIME_TOLERANCE_US,
  startTimesMatch,
} from "./pidGate.ts";
import { setSocketProbeDepsForTests } from "./pidGate.testlib.ts";

const SELF: ProcessIdentity = { pid: process.pid, startUnixUs: 1_000_000 };
const identities = new Map<number, ProcessIdentity>([[process.pid, SELF]]);
const readIdentity = (pid: number): ProcessIdentity | undefined =>
  identities.get(pid);

/** The supervisor's read for two-field-aware live holders. */
function liveHolder(gatePath: string): number | undefined {
  return liveHolderPid(gatePath, readIdentity);
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
});

/** A live child process whose pid we can plant in a gate. */
function liveChild(): number {
  assertDaemonSpawnAllowed("a short-lived liveness-probe child");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  children.push(child);
  if (child.pid === undefined) throw new Error("child failed to start");
  identities.set(child.pid, { pid: child.pid, startUnixUs: child.pid * 1_000 });
  return child.pid;
}

/** A pid that is definitely dead — spawn a child, kill it, await its exit. */
async function deadPid(): Promise<number> {
  assertDaemonSpawnAllowed("a short-lived liveness-probe child");
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid;
  if (pid === undefined) throw new Error("child failed to start");
  await new Promise<void>((resolve) => {
    child.on("exit", () => resolve());
    child.kill("SIGKILL");
  });
  return pid;
}

function gateIn(): string {
  return join(mkdtempSync(join(tmpdir(), "kaval-gate-")), "daemon.pid");
}

describeDaemon("acquirePidGate", () => {
  it("acquires a free gate, records two-field identity, and release removes it", () => {
    const path = gateIn();
    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate.kind).toBe("acquired");
    expect(liveHolder(path)).toBe(process.pid);
    expect(readFileSync(path, "utf8").trim()).toBe(
      `${process.pid}\t${SELF.startUnixUs}`,
    );

    if (gate.kind === "acquired") gate.release();
    expect(existsSync(path)).toBe(false);
    expect(liveHolder(path)).toBeUndefined();
  });

  it("reports `held` (not acquired) when a live process owns the two-field gate", () => {
    const path = gateIn();
    const otherPid = liveChild();
    const other = identities.get(otherPid)!;
    writeFileSync(path, `${other.pid}\t${other.startUnixUs}\n`);

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate).toEqual({ kind: "held", pid: otherPid });
    expect(readFileSync(path, "utf8").trim()).toBe(
      `${other.pid}\t${other.startUnixUs}`,
    );
  });

  it("holds a legacy one-field gate when the pid is live (#2011 path)", () => {
    const path = gateIn();
    const otherPid = liveChild();
    writeFileSync(path, `${otherPid}\n`);

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate).toEqual({ kind: "held", pid: otherPid });
    // gatePid still yields the pid so recycle can SIGTERM (the #2011 fix).
    expect(gatePid(path)).toBe(otherPid);
  });

  it("reaps a stale two-field gate (dead holder) and acquires it", async () => {
    const path = gateIn();
    const dead = await deadPid();
    writeFileSync(path, `${dead}\t1\n`);

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate.kind).toBe("acquired");
    expect(liveHolder(path)).toBe(process.pid);
  });

  it("reaps a stale one-field gate (dead holder) and acquires it", async () => {
    const path = gateIn();
    writeFileSync(path, `${await deadPid()}\n`);

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate.kind).toBe("acquired");
    expect(liveHolder(path)).toBe(process.pid);
  });

  it("reaps a malformed gate (garbage content) and acquires it", () => {
    const path = gateIn();
    writeFileSync(path, "not-a-pid\n");

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate.kind).toBe("acquired");
    expect(liveHolder(path)).toBe(process.pid);
  });

  it("unreadable gate (mode 000) throws — never unlinks (A1-1 three-way law)", () => {
    // Auditor executed probe: mode-000 → unreadable → old code acquired over a
    // live holder. Unreadable is not free and not stale — throw, leave file.
    const path = gateIn();
    const holderPid = liveChild();
    const holder = identities.get(holderPid)!;
    writeFileSync(path, `${holder.pid}\t${holder.startUnixUs}\n`);
    chmodSync(path, 0o000);
    try {
      expect(() => acquirePidGate(path, SELF, readIdentity)).toThrow(
        /unreadable/,
      );
      // Gate file still present (never unlinked).
      chmodSync(path, 0o600);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, "utf8").trim()).toBe(
        `${holder.pid}\t${holder.startUnixUs}`,
      );
    } finally {
      try {
        chmodSync(path, 0o600);
      } catch {
        // best-effort restore for tmp cleanup
      }
    }
  });

  it("refuses (dir-not-private) when the gate dir is group/other-accessible", () => {
    const path = gateIn();
    const dir = dirname(path);
    const holderPid = liveChild();
    const holder = identities.get(holderPid)!;
    writeFileSync(path, `${holder.pid}\t${holder.startUnixUs}\n`);
    chmodSync(dir, 0o755);

    const gate = acquirePidGate(path, SELF, readIdentity);
    if (process.getuid === undefined) {
      expect(gate.kind).toBe("held");
      return;
    }
    expect(gate).toEqual({ kind: "dir-not-private", dir });
  });

  it("release does not remove a gate that a successor now owns", () => {
    const path = gateIn();
    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate.kind).toBe("acquired");

    const successor = liveChild();
    const successorIdentity = identities.get(successor)!;
    writeFileSync(
      path,
      `${successorIdentity.pid}\t${successorIdentity.startUnixUs}\n`,
    );

    if (gate.kind === "acquired") gate.release();
    expect(readFileSync(path, "utf8").trim()).toBe(
      `${successorIdentity.pid}\t${successorIdentity.startUnixUs}`,
    );
  });

  it("never reaps a live pid whose start time no longer matches on its own — that needs the socket's word", () => {
    const path = gateIn();
    const pid = liveChild();
    const current = identities.get(pid)!;
    // Plant a start time far outside tolerance — pid reuse, OR a clock step
    // under a daemon that is still serving. The gate alone cannot tell which.
    const body = `${pid}\t${current.startUnixUs - START_TIME_TOLERANCE_US - 1}\n`;
    writeFileSync(path, body);

    const gate = acquirePidGate(path, SELF, readIdentity);
    expect(gate).toEqual({ kind: "held", pid });
    expect(readFileSync(path, "utf8")).toBe(body);
  });
});

describeDaemon(
  "claimPidGate — a live pid whose start instant no longer matches",
  () => {
    /** Plant a gate naming a live child with a start time no reading of it can
     *  match — the record a wall-clock step leaves under a running daemon. */
    function mismatchedGate(): { path: string; pid: number; body: string } {
      const path = gateIn();
      const pid = liveChild();
      const body = `${pid}\t1\n`;
      writeFileSync(path, body);
      return { path, pid, body };
    }

    /** A real listening unix socket beside the gate; closed by the caller. */
    async function servingSocket(path: string) {
      const socketPath = join(dirname(path), "daemon.sock");
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return {
        socketPath,
        close: () =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      };
    }

    it("serving socket → held, the gate file untouched (the claimer yields)", async () => {
      const { path, pid, body } = mismatchedGate();
      const sock = await servingSocket(path);
      try {
        const gate = await claimPidGate(
          path,
          sock.socketPath,
          SELF,
          readIdentity,
        );
        expect(gate).toEqual({ kind: "held", pid });
        expect(readFileSync(path, "utf8")).toBe(body);
      } finally {
        await sock.close();
      }
    });

    it("dead socket → reaped and acquired (a reused pid)", async () => {
      const { path } = mismatchedGate();
      const deadSocket = join(dirname(path), "stale.sock");
      writeFileSync(deadSocket, "not-a-socket");
      const gate = await claimPidGate(path, deadSocket, SELF, readIdentity);
      expect(gate.kind).toBe("acquired");
      expect(readFileSync(path, "utf8")).toBe(
        `${SELF.pid}\t${SELF.startUnixUs}\n`,
      );
      if (gate.kind === "acquired") gate.release();
    });

    it("indeterminate socket → held (a probe that timed out is not proof of death)", async () => {
      const { path, pid, body } = mismatchedGate();
      const sock = await servingSocket(path);
      const hangConnect = (() => {
        const fake = new EventEmitter() as Socket;
        fake.destroy = () => {
          fake.removeAllListeners();
          return fake;
        };
        return fake;
      }) as typeof createConnection;
      setSocketProbeDepsForTests({ connect: hangConnect, probeMs: 30 });
      try {
        const gate = await claimPidGate(
          path,
          sock.socketPath,
          SELF,
          readIdentity,
        );
        expect(gate).toEqual({ kind: "held", pid });
        expect(readFileSync(path, "utf8")).toBe(body);
      } finally {
        setSocketProbeDepsForTests();
        await sock.close();
      }
    });
  },
);

describeDaemon("pid-first tolerant reader", () => {
  it("yields the pid from a two-field write through the legacy parseInt path (rollback contract)", () => {
    const path = gateIn();
    const body = `${4242}\t${9_001_000}\n`;
    writeFileSync(path, body);
    // The previous-release reader: Number.parseInt stops at the tab.
    expect(Number.parseInt(readFileSync(path, "utf8").trim(), 10)).toBe(4242);
    expect(gatePid(path)).toBe(4242);
    expect(gateIdentity(path)).toEqual({ pid: 4242, startUnixUs: 9_001_000 });
  });

  it("yields the pid from a legacy one-field gate (the #2011 incident)", () => {
    const path = gateIn();
    writeFileSync(path, "772500\n");
    expect(readGateIdentity(path)).toEqual({ kind: "ok", pid: 772500 });
    expect(gatePid(path)).toBe(772500);
    expect(gateIdentity(path)).toBeUndefined(); // start unknown
  });

  it("ignores a third field — first token is still the pid", () => {
    const path = gateIn();
    writeFileSync(path, "99\t1000\textra\n");
    expect(gatePid(path)).toBe(99);
    expect(gateIdentity(path)).toEqual({ pid: 99, startUnixUs: 1000 });
  });

  it("treats a non-numeric second field as one-field (pid still usable)", () => {
    const path = gateIn();
    writeFileSync(path, "55\tnot-a-start\n");
    expect(readGateIdentity(path)).toEqual({ kind: "ok", pid: 55 });
    expect(gatePid(path)).toBe(55);
  });

  it("parseInt residue: space after pid is one-field (pid 123)", () => {
    const path = gateIn();
    writeFileSync(path, "123 456\n");
    expect(readGateIdentity(path)).toEqual({ kind: "ok", pid: 123 });
    expect(gatePid(path)).toBe(123);
    expect(gateIdentity(path)).toBeUndefined();
  });

  it("parseInt residue: hyphen after pid is one-field (pid 123)", () => {
    const path = gateIn();
    writeFileSync(path, "123-garbage\n");
    expect(readGateIdentity(path)).toEqual({ kind: "ok", pid: 123 });
    expect(gatePid(path)).toBe(123);
  });

  it("wholly non-digit-leading content is malformed", () => {
    const path = gateIn();
    writeFileSync(path, "garbage\n");
    expect(readGateIdentity(path)).toEqual({ kind: "malformed" });
    expect(gatePid(path)).toBeUndefined();
  });
});

describeDaemon("claimPidGate mid-boot (F1)", () => {
  it("two-field match + no socket (absent) → held (never reap)", async () => {
    const path = gateIn();
    const otherPid = liveChild();
    const other = identities.get(otherPid)!;
    writeFileSync(path, `${other.pid}\t${other.startUnixUs}\n`);
    // No co-located socket file at all (mid-boot / absent).
    const absentSocket = join(dirname(path), "missing.sock");
    const gate = await claimPidGate(path, absentSocket, SELF, readIdentity);
    expect(gate).toEqual({ kind: "held", pid: otherPid });
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8").trim()).toBe(
      `${other.pid}\t${other.startUnixUs}`,
    );
  });

  it("two-field match + dead socket inode → held (identity is truth, not socket)", async () => {
    // Distinguishes the two-field early-return from one-field: a non-socket
    // path is socketServeState "dead". One-field would reclaim; two-field must not.
    const path = gateIn();
    const otherPid = liveChild();
    const other = identities.get(otherPid)!;
    writeFileSync(path, `${other.pid}\t${other.startUnixUs}\n`);
    const deadSocket = join(dirname(path), "stale.sock");
    writeFileSync(deadSocket, "not-a-socket");
    const gate = await claimPidGate(path, deadSocket, SELF, readIdentity);
    expect(gate).toEqual({ kind: "held", pid: otherPid });
    expect(existsSync(path)).toBe(true);
  });

  it("one-field live + absent socket → confirmHeldGate keeps held (F12 fence)", async () => {
    const path = gateIn();
    const otherPid = liveChild();
    writeFileSync(path, `${otherPid}\n`);
    const absentSocket = join(dirname(path), "missing.sock");
    const held = acquirePidGate(path, SELF, readIdentity);
    expect(held.kind).toBe("held");
    if (held.kind !== "held") throw new Error("unreachable");
    const confirmed = await confirmHeldGate(
      held,
      path,
      absentSocket,
      SELF,
      readIdentity,
    );
    expect(confirmed).toEqual({ kind: "held", pid: otherPid });
    expect(existsSync(path)).toBe(true);
  });

  it("one observation: rewrite two-field→one-field during identity does not reclaim (R3-1)", async () => {
    // Dual-read bug: liveHolderPid sees two-field A (match), then gateIdentity
    // re-reads one-field + dead socket and reclaims. One observation holds.
    const path = gateIn();
    const otherPid = liveChild();
    const other = identities.get(otherPid)!;
    writeFileSync(path, `${other.pid}\t${other.startUnixUs}\n`);
    const deadSocket = join(dirname(path), "stale.sock");
    writeFileSync(deadSocket, "not-a-socket");

    let identityCalls = 0;
    const rewritingReader: ReadProcessIdentity = (pid) => {
      const result = readIdentity(pid);
      if (pid === otherPid && identityCalls++ === 0) {
        // Mid-identity rewrite: one-field same pid — a second gate read would
        // lose two-field status and dead-socket would reclaim.
        writeFileSync(path, `${otherPid}\n`);
      }
      return result;
    };

    const held = acquirePidGate(path, SELF, rewritingReader);
    expect(held.kind).toBe("held");
    if (held.kind !== "held") throw new Error("unreachable");
    // Re-plant two-field for confirm's first read (acquire already observed).
    writeFileSync(path, `${other.pid}\t${other.startUnixUs}\n`);
    identityCalls = 0;
    const confirmed = await confirmHeldGate(
      held,
      path,
      deadSocket,
      SELF,
      rewritingReader,
    );
    expect(confirmed).toEqual({ kind: "held", pid: otherPid });
    expect(existsSync(path)).toBe(true);
  });

  it("one-field live + probe timeout → confirmHeldGate keeps held (R3-2)", async () => {
    const path = gateIn();
    const otherPid = liveChild();
    writeFileSync(path, `${otherPid}\n`);
    // Real listening socket so lstat isSocket; hanging connect drives the timeout arm.
    const hangSocket = join(dirname(path), "hang.sock");
    const hangConnect = (() => {
      const fake = new EventEmitter() as Socket;
      fake.destroy = () => {
        fake.removeAllListeners();
        return fake;
      };
      return fake;
    }) as typeof import("node:net").createConnection;
    setSocketProbeDepsForTests({ connect: hangConnect, probeMs: 30 });
    try {
      const { createServer } = await import("node:net");
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(hangSocket, () => {
          server.off("error", reject);
          resolve();
        });
      });
      try {
        await expect(socketServeState(hangSocket)).resolves.toBe(
          "indeterminate",
        );

        const held = acquirePidGate(path, SELF, readIdentity);
        expect(held.kind).toBe("held");
        if (held.kind !== "held") throw new Error("unreachable");
        const confirmed = await confirmHeldGate(
          held,
          path,
          hangSocket,
          SELF,
          readIdentity,
        );
        expect(confirmed).toEqual({ kind: "held", pid: otherPid });
        expect(existsSync(path)).toBe(true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      setSocketProbeDepsForTests();
    }
  });

  it("socketServeState: ENOENT → absent; non-ENOENT lstat throws (R3-3)", async () => {
    const path = gateIn();
    const missing = join(dirname(path), "no-such.sock");
    await expect(socketServeState(missing)).resolves.toBe("absent");

    // /proc/1/mem is a regular file; /proc/1/mem/child is ENOTDIR on Linux.
    if (process.platform === "linux") {
      await expect(socketServeState("/proc/1/mem/child")).rejects.toMatchObject(
        {
          code: "ENOTDIR",
        },
      );
    }
  });
});

describeDaemon("start-time tolerance (±2 s)", () => {
  it("matches within tolerance (holder not lost to clock skew)", () => {
    const recorded = { pid: 1, startUnixUs: 10_000_000 };
    const skewed = {
      pid: 1,
      startUnixUs: 10_000_000 + START_TIME_TOLERANCE_US,
    };
    expect(startTimesMatch(recorded.startUnixUs, skewed.startUnixUs)).toBe(
      true,
    );
    expect(identitiesMatch(recorded, skewed)).toBe(true);
  });

  it("rejects beyond tolerance (pid-reuse)", () => {
    const recorded = { pid: 1, startUnixUs: 10_000_000 };
    const reused = {
      pid: 1,
      startUnixUs: 10_000_000 + START_TIME_TOLERANCE_US + 1,
    };
    expect(startTimesMatch(recorded.startUnixUs, reused.startUnixUs)).toBe(
      false,
    );
    expect(identitiesMatch(recorded, reused)).toBe(false);
  });

  it("liveHolderPid keeps a holder whose start time is within tolerance", () => {
    const path = gateIn();
    const pid = liveChild();
    const current = identities.get(pid)!;
    writeFileSync(
      path,
      `${pid}\t${current.startUnixUs - START_TIME_TOLERANCE_US}\n`,
    );
    expect(liveHolder(path)).toBe(pid);
  });

  it("liveHolderPid drops a holder whose start time is beyond tolerance", () => {
    const path = gateIn();
    const pid = liveChild();
    const current = identities.get(pid)!;
    writeFileSync(
      path,
      `${pid}\t${current.startUnixUs - START_TIME_TOLERANCE_US - 1}\n`,
    );
    expect(liveHolder(path)).toBeUndefined();
  });
});

describeDaemon("liveHolder (supervisor read)", () => {
  it("returns undefined for an absent gate", () => {
    expect(liveHolder(gateIn())).toBeUndefined();
  });

  it("returns the live holder's pid (two-field)", () => {
    const path = gateIn();
    const pid = liveChild();
    const identity = identities.get(pid)!;
    writeFileSync(path, `${identity.pid}\t${identity.startUnixUs}\n`);
    expect(liveHolder(path)).toBe(pid);
  });

  it("returns the live holder's pid (one-field, kill-0)", () => {
    const path = gateIn();
    const pid = liveChild();
    writeFileSync(path, `${pid}\n`);
    expect(liveHolder(path)).toBe(pid);
    expect(isHolderLive(pid)).toBe(true);
  });

  it("returns undefined for a stale gate", async () => {
    const path = gateIn();
    writeFileSync(path, `${await deadPid()}\t1\n`);
    expect(liveHolder(path)).toBeUndefined();
  });
});

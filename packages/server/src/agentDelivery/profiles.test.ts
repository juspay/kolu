/** A profile's lock, for the references that need no Nix — a path is used as
 *  it is, a relative one or a bare word is refused — which seat its build goes
 *  in (this machine's, or a host's own store) and how a failed Nix run reads:
 *  the cause on one line, Nix's output under it. The commands are faked at
 *  `execFile`, so the seat's own argv, env and host read are what a test sees;
 *  fetching a flake reference for real is the delivery's e2e. */

import type { ExecFileException } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SSH_KEEPALIVE } from "@kolu/surface-remote";
import { failureWords } from "@kolu/agent-distro/failure";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { buildProfile, lockProfile, nixFailure, nixWords } from "./profiles.ts";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

describe("lockProfile — paths", () => {
  it("an absolute path is its own tree, with no revision", async () => {
    await expect(lockProfile("/home/me/profile")).resolves.toEqual({
      reference: "/home/me/profile",
      tree: "/home/me/profile",
    });
  });

  it("a ~/ path is under this machine's home", async () => {
    await expect(lockProfile("~/profiles/mine")).resolves.toEqual({
      reference: "~/profiles/mine",
      tree: join(homedir(), "profiles/mine"),
    });
  });

  it("a relative path names nothing here, and says what to use instead", async () => {
    for (const reference of ["./mine", "../mine", "."])
      await expect(lockProfile(reference)).rejects.toThrow(
        `${reference}: a relative path names no profile here — use an absolute path, or one under ~/`,
      );
  });

  it("a bare word is no reference at all — upstream's rule, as a launch reads it", async () => {
    await expect(lockProfile("juspay")).rejects.toThrow(
      "juspay: not a profile reference — a flake reference (github:owner/repo), an absolute path, or one under ~/",
    );
  });
});

describe("nixWords", () => {
  it("is Nix's error and what follows, on one line", () => {
    expect(
      nixWords(
        "fetching github:me/p\nerror:\n       … while fetching\n       cannot find flake",
        "exit 1",
      ),
    ).toBe("error: … while fetching cannot find flake");
  });

  it("is the last line when Nix said no error:", () => {
    expect(nixWords("one\ntwo\nthree\n", "exit 1")).toBe("three");
  });

  it("takes the thrown message, not an `error:` frame the trace above it prints", () => {
    // What `builtins.throw` in agent-distro's `mkProfile` prints for a
    // repository that still carries an `agent-distro.nix`: the trace frames
    // come first, and one of them carries `error:` too.
    expect(
      nixWords(
        [
          "error: … while evaluating the 'name' attribute of a derivation",
          "",
          "       … while evaluating a branch condition",
          "",
          "error: /home/me/repo/agent-distro.nix: agent-distro.nix is no longer read — a profile is a plugin.json.",
          'Move its fields into `extensions."asia.nixos.agent-distro"` (see https://agent-distro.kolu.dev/#profiles)',
        ].join("\n"),
        "exit 1",
      ),
    ).toBe(
      "error: /home/me/repo/agent-distro.nix: agent-distro.nix is no longer read — a profile is a plugin.json. " +
        'Move its fields into `extensions."asia.nixos.agent-distro"` (see https://agent-distro.kolu.dev/#profiles)',
    );
  });

  it("is the fallback when Nix said nothing", () => {
    expect(nixWords("  \n", "exit 1")).toBe("exit 1");
  });
});

describe("nixFailure — a failed Nix run as one failure message", () => {
  const TIMEOUT = 15 * 60_000;
  /** `execFile`'s error for a run that ended as `fields` say (its shape
   *  confirmed against Node: a timeout kill sets `killed`, an overflow sets
   *  `code`). */
  const ended = (fields: Partial<ExecFileException>): ExecFileException =>
    Object.assign(new Error("Command failed: nix build"), fields);
  const read = (stderr: string, error: ExecFileException) =>
    failureWords(
      nixFailure("cannot build x for x86_64-linux", { stderr, error }, TIMEOUT),
    );

  it("a failed build: the cause on the first line, the builder's own lines under it", () => {
    const stderr = [
      "error: builder for '/nix/store/aaa-profile-x.drv' failed with exit code 1;",
      "       last 2 log lines:",
      "       > reading plugin.json",
      "       > no plugin.json in /nix/store/bbb-src",
      "error: 1 dependencies of derivation '/nix/store/ccc-x.drv' failed to build",
    ].join("\n");
    const { headline, detail } = read(
      stderr,
      ended({ code: 1, killed: false }),
    );
    expect(headline).toBe(
      "cannot build x for x86_64-linux: error: 1 dependencies of derivation '/nix/store/ccc-x.drv' failed to build",
    );
    expect(detail).toContain("       > no plugin.json in /nix/store/bbb-src");
    expect(detail[0]).toBe(
      "error: builder for '/nix/store/aaa-profile-x.drv' failed with exit code 1;",
    );
  });

  it("the timeout's kill says so, with what Nix last printed under it", () => {
    const { headline, detail } = read(
      "copying path '/nix/store/ddd-nixpkgs' from 'https://cache.nixos.org'...",
      ended({ killed: true, signal: "SIGTERM", code: undefined }),
    );
    expect(headline).toBe(
      "cannot build x for x86_64-linux: nix did not finish in 15 minutes and was stopped",
    );
    expect(detail).toEqual([
      "copying path '/nix/store/ddd-nixpkgs' from 'https://cache.nixos.org'...",
    ]);
  });

  it("a kill from elsewhere (the OOM killer) names the signal, with what Nix last printed under it", () => {
    const { headline, detail } = read(
      "evaluating derivation 'github:nixos/nixpkgs#legacyPackages.x86_64-linux'",
      ended({ killed: false, signal: "SIGKILL", code: null }),
    );
    expect(headline).toBe(
      "cannot build x for x86_64-linux: nix was killed by SIGKILL",
    );
    expect(detail).toEqual([
      "evaluating derivation 'github:nixos/nixpkgs#legacyPackages.x86_64-linux'",
    ]);
  });

  it("more output than kolu reads says so", () => {
    expect(
      read("evaluating…", ended({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }))
        .headline,
    ).toBe("cannot build x for x86_64-linux: nix printed more than kolu reads");
  });

  it("Nix said nothing: the process's own words, and no detail", () => {
    expect(
      read(
        "",
        Object.assign(new Error("spawn nix ENOENT"), { code: "ENOENT" }),
      ),
    ).toEqual({
      headline: "cannot build x for x86_64-linux: spawn nix ENOENT",
      detail: [],
    });
  });

  it("a one-line Nix error is said once", () => {
    expect(
      read(
        "error: flake 'github:me/p' does not provide attribute 'lib'\n",
        ended({ code: 1 }),
      ),
    ).toEqual({
      headline:
        "cannot build x for x86_64-linux: error: flake 'github:me/p' does not provide attribute 'lib'",
      detail: [],
    });
  });
});

describe("buildProfile — which seat the build goes in", () => {
  const REV = "d".repeat(40);
  const LOCKED = {
    reference: "github:juspay/skills",
    tree: "/nix/store/src-skills",
    rev: REV,
  };
  /** One run of a command: what was spawned, and how it is to answer. */
  const calls: {
    command: string;
    args: readonly string[];
    env: Record<string, string> | undefined;
  }[] = [];

  /** Answer the next runs with `answers`, in order: a string is stdout, and a
   *  failure answers its own error. Records every spawn. */
  const answers = (
    ...values: readonly (
      | string
      | { error: ExecFileException; stderr: string }
    )[]
  ) => {
    let next = 0;
    vi.mocked(execFile).mockImplementation(((
      command: string,
      args: readonly string[],
      opts: { env?: Record<string, string> },
      callback: (
        error: ExecFileException | null,
        stdout: string,
        stderr: string,
      ) => void,
    ) => {
      calls.push({ command, args, env: opts.env });
      const value = values[next++];
      if (value === undefined)
        throw new Error(`unexpected run: ${command} ${args.join(" ")}`);
      if (typeof value === "string") callback(null, value, "");
      else callback(value.error, "", value.stderr);
    }) as never);
  };

  beforeEach(() => {
    calls.length = 0;
    vi.mocked(execFile).mockReset();
  });

  it("a profile for THIS machine's system is built here, for this machine, and read from here", async () => {
    // A store path of this machine's, laid out as `mkProfile` leaves one.
    const here = mkdtempSync(join(tmpdir(), "kolu-profile-"));
    onTestFinished(() => rmSync(here, { recursive: true, force: true }));
    mkdirSync(join(here, "share/agent-distro"), { recursive: true });
    writeFileSync(
      join(here, "share/agent-distro/profile.json"),
      JSON.stringify({ name: "skills", description: "Juspay's skills" }),
    );
    answers(`${here}\n`);
    await expect(
      buildProfile({
        flake: "github:juspay/agent-distro",
        rev: REV,
        locked: LOCKED,
        hostSystem: "x86_64-linux",
      }),
    ).resolves.toEqual({
      path: here,
      name: "skills",
      description: "Juspay's skills",
    });
    const [build] = calls;
    expect(build?.command).toBe("nix");
    expect(build?.args.join(" ")).toContain("system = builtins.currentSystem");
    // The argv `master` ran: no store split, so no ssh, and no ssh env.
    expect(build?.args).not.toContain("--store");
    expect(build?.env).toBeUndefined();
    // Read off this machine's store, not over ssh.
    expect(calls).toHaveLength(1);
  });

  it("a profile for ANOTHER system is built for that system in the host's store, and its profile.json read from there", async () => {
    const onHost = "/nix/store/host-built-skills";
    answers(
      `${onHost}\n`,
      JSON.stringify({ name: "skills", description: "Juspay's skills" }),
    );
    await expect(
      buildProfile({
        flake: "github:juspay/agent-distro",
        rev: REV,
        locked: LOCKED,
        hostSystem: "aarch64-darwin",
        host: { ssh: "ci@mac", label: "mac", keepalive: DEFAULT_SSH_KEEPALIVE },
      }),
    ).resolves.toEqual({
      path: onHost,
      name: "skills",
      description: "Juspay's skills",
    });
    const [build, read] = calls;
    // Built for the HOST — `mkProfile`'s `system` is the machine that builds —
    // in the host's own store, evaluated here, over the dial's ssh.
    expect(build?.command).toBe("nix");
    expect(build?.args.join(" ")).toContain(
      'system = "aarch64-darwin"; hostSystem = "aarch64-darwin"',
    );
    expect(build?.args).toEqual(
      expect.arrayContaining([
        "--eval-store",
        "auto",
        "--store",
        "ssh-ng://ci@mac",
      ]),
    );
    expect(build?.env?.NIX_SSHOPTS).toContain("BatchMode=yes");
    // The name and description are the host's to give: read there, not here.
    expect(read?.command).toBe("ssh");
    expect(read?.args).toEqual(
      expect.arrayContaining([
        "ci@mac",
        "cat",
        `${onHost}/share/agent-distro/profile.json`,
      ]),
    );
  });

  it("a host that will not answer the read is worded as the ssh read it was, not as a Nix run", async () => {
    answers(`${"/nix/store/host-built-skills"}\n`, {
      error: Object.assign(new Error("Command failed: ssh"), { killed: true }),
      stderr: "",
    });
    await expect(
      buildProfile({
        flake: "github:juspay/agent-distro",
        rev: REV,
        locked: LOCKED,
        hostSystem: "aarch64-darwin",
        host: { ssh: "ci@mac", label: "mac", keepalive: DEFAULT_SSH_KEEPALIVE },
      }),
    ).rejects.toThrow(
      "the profile built on mac could not be read (/nix/store/host-built-skills): no answer in 60 seconds, and the read was stopped",
    );
  });
});

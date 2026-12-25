/**
 * THE SIGN-IN THE PINNED ADAPTER ADVERTISES CAN RUN WHERE IT LANDS.
 *
 * `initialize` hands a client its paste-a-code logins as
 * `_meta["terminal-auth"]`: a whole command line, `command: process.execPath`
 * and no environment. The client runs that line as a child of ITS OWN process,
 * not of the adapter, so the wrapper that started the adapter never runs for
 * the sign-in and every variable it set is absent there. kolu pairs the
 * adapter with a `claude` outside the SDK's bundled optional deps (`driving`),
 * so the login child found no native binary and both buttons on the signed-out
 * panel died asking a person to reinstall an npm package ([#2475](https://github.com/juspay/kolu/issues/2475)).
 *
 * NO FIXTURE COULD SEE IT: a fixture writes the command line it advertises, so
 * it writes an environment that works for itself. This case spawns the REAL,
 * PACKAGED adapter — `KOLU_ACP_ADAPTER`, the bare derivation `driving` wraps —
 * and asks the same question a panel asks, then runs what came back.
 *
 * THE CLI IS A STAND-IN that records its argv: it answers the adapter's
 * identity probe with `{"loggedIn":false}` and does nothing for a login. So
 * nothing is signed in and nothing is reached, the scratch `$HOME` and
 * `CLAUDE_CONFIG_DIR` are this case's own, and no credential store is read,
 * copied or written.
 *
 * NO CONVERSATION IS OPENED, deliberately: opening one makes the adapter spawn
 * the SDK's query, which a recording stand-in cannot answer. The handshake is
 * where the sign-in advertisement lives, and where the defect lived.
 *
 * `driving` is deliberately not the spawn, though it is what production runs:
 * it fixes the `claude` at build time with `--set`, so a stand-in cannot be put
 * behind it. What `driving` does is set `CLAUDE_CODE_EXECUTABLE` and exec the
 * adapter, and this case sets that variable by hand for the adapter — and then
 * runs the login line with the environment the advertisement carries, through
 * the same `childEnvOf` a client's spawn uses.
 *
 * SKIPPED where `KOLU_ACP_ADAPTER` is not baked (a bare `vitest` with no nix
 * env).
 */

import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { COMPACTION_OVERRIDES, REMOTE_SIGNALS } from "@kolu/acp-claude";
import { type Child, childEnvOf, start } from "@kolu/child";

/** The packaged adapter `driving` wraps, or empty where the nix env is not
 *  there (a bare `vitest`). */
const ADAPTER = process.env["KOLU_ACP_ADAPTER"] ?? "";

/** What the seat strips from the adapter on every host: the five variables it
 *  reads as "this person is somewhere else", and the four that would override
 *  the compaction a session is opened with. Without the first five a host
 *  reached over ssh is offered a full-screen TUI login instead of these. */
const UNSET: ReadonlyArray<string> = [
  ...REMOTE_SIGNALS,
  ...COMPACTION_OVERRIDES,
];

/** The argument line each terminal method must reach the CLI with. */
const LOGINS: ReadonlyArray<readonly [string, string]> = [
  ["claude-ai-login", "auth login --claudeai"],
  ["console-login", "auth login --console"],
];

/** One `_meta["terminal-auth"]` corner, as the adapter wrote it. */
interface Corner {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Absent on an adapter that advertises a command line and no environment,
   *  which is the shape this pin shipped before the patch. */
  readonly env?: Readonly<Record<string, string>>;
}

/** The first message the child writes that `holds` accepts. No timer: the
 *  subprocess is the signal, and a hang fails this case's own deadline. */
const heard = (
  child: Child,
  holds: (message: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> => {
  const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>();
  let pending = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      if (holds(message)) resolve(message);
    }
  });
  return promise;
};

describe.skipIf(ADAPTER === "")(
  "the login the packaged adapter advertises",
  () => {
    let home = "";
    let fake = "";
    let record = "";

    beforeAll(() => {
      home = mkdtempSync(path.join(tmpdir(), "kolu-adapter-sign-in-"));
      fake = path.join(home, "claude");
      record = path.join(home, "argv");
      // A STAND-IN CLI: it answers the identity probe the adapter fires at
      // `initialize`, and otherwise records the argument line it was handed and
      // exits 0. It knows no account and writes nothing but `record`.
      writeFileSync(
        fake,
        [
          "#!/bin/sh",
          `printf '%s\\n' "$*" >> '${record}'`,
          'case "$1 $2" in',
          "  \"auth status\") printf '%s\\n' '{\"loggedIn\":false}' ;;",
          "esac",
          "exit 0",
          "",
        ].join("\n"),
      );
      chmodSync(fake, 0o755);
    });

    afterAll(() => {
      rmSync(home, { recursive: true, force: true });
    });

    /** What the stand-in CLI has been asked to do so far, one argument line per
     *  run — the adapter's identity probe included. */
    const asked = (): ReadonlyArray<string> => {
      try {
        return readFileSync(record, "utf8")
          .split("\n")
          .filter((line) => line !== "");
      } catch {
        return [];
      }
    };

    test("carries the CLI that runs it, and runs it", async () => {
      const adapter = start(ADAPTER, [], {
        cwd: home,
        // WHAT `driving` SETS, with a `claude` that signs nobody in.
        env: childEnvOf(
          process.env,
          { HOME: home, CLAUDE_CODE_EXECUTABLE: fake },
          UNSET,
        ),
        stdio: ["pipe", "pipe", "pipe"],
        processGroup: true,
      });
      try {
        // THE HANDSHAKE, asking for exactly the two things a panel asks for:
        // `auth.terminal` is the protocol's spelling, and
        // `_meta["terminal-auth"]` the pinned adapter's.
        adapter.stdin?.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: 1,
              clientCapabilities: {
                auth: { terminal: true },
                terminal: true,
                _meta: { "terminal-auth": true },
              },
            },
          })}\n`,
        );
        const reply = await heard(adapter, (message) => message["id"] === 1);
        const result = reply["result"] as {
          readonly authMethods: ReadonlyArray<{
            readonly id: string;
            readonly _meta?: {
              readonly "terminal-auth"?: Corner;
            };
          }>;
        };
        const offered = new Map(
          result.authMethods.map((method) => [
            method.id,
            method._meta?.["terminal-auth"],
          ]),
        );

        for (const [method, reaches] of LOGINS) {
          const corner = offered.get(method);
          if (corner === undefined)
            throw new Error(`the adapter advertised no \`${method}\``);
          // THE FIX'S OWN CLAIM: the corner names the CLI this adapter drives,
          // so the child that runs it does not have to have been started by
          // the same wrapper.
          expect(corner.env?.["CLAUDE_CODE_EXECUTABLE"]).toBe(fake);

          // THE RUN, with the environment a client builds for it: this
          // process's own, `BROWSER=true` over it (there is no browser on a
          // server), the corner's own last, and the seat's names stripped.
          const login = start(corner.command, corner.args, {
            cwd: home,
            env: childEnvOf(
              process.env,
              { BROWSER: "true", ...corner.env },
              UNSET,
            ),
            stdio: ["pipe", "pipe", "pipe"],
            processGroup: true,
          });
          // THE CLOSE THE PROCESS MADE ON ITS OWN. The stand-in exits at
          // once, so exit 0 is the login having run to the end — the same
          // "it worked" a panel reads, and the thing a lost
          // `CLAUDE_CODE_EXECUTABLE` cannot do.
          expect((await login.closed).code).toBe(0);
          expect(asked(), `\`${method}\` never reached the CLI`).toContain(
            reaches,
          );
        }
      } finally {
        await adapter.stop();
      }
    }, 60_000);
  },
);

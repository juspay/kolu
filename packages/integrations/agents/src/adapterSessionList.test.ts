/**
 * WHAT THE PINNED ADAPTER'S `session/list` SAYS BESIDE THE PROTOCOL — the two
 * stamps kolu's `session-list-info` patch adds, read off the REAL, PACKAGED
 * adapter (`KOLU_ACP_ADAPTER`, the bare derivation `driving` wraps) over two
 * hand-written transcripts.
 *
 * WHY IT IS NOT A FIXTURE: two things the patch rests on are not hunk context,
 * so `patch -F0` cannot see them go. The SDK's `getSessionMessages` must still
 * pass each message's `timestamp` through (undocumented: without it a `/clear`
 * opening is undated and no supersession link is ever made), and
 * `listSessions({ includeProgrammatic: false })` must still exist. A row
 * stamped `supersededBy` is both of them holding.
 *
 * THE TRANSCRIPTS: one ordinary conversation, last written a second before a
 * second conversation that OPENS with Claude Code's `/clear` local-command
 * marker. Listed, the ordinary one must say it was superseded by the cleared
 * one, and both must carry their message counts.
 *
 * NOTHING IS SIGNED IN AND NOTHING IS REACHED: listing reads the transcripts
 * on disk and opens no conversation, so the CLI is a stand-in that only
 * answers the adapter's identity probe. The scratch `$HOME` and
 * `CLAUDE_CONFIG_DIR` are this case's own.
 *
 * SKIPPED where `KOLU_ACP_ADAPTER` is not baked (a bare `vitest` with no nix
 * env).
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { COMPACTION_OVERRIDES, REMOTE_SIGNALS } from "@kolu/acp-claude";
import { childEnvOf, start } from "@kolu/child";

const ADAPTER = process.env["KOLU_ACP_ADAPTER"] ?? "";

const ORDINARY = "aaaaaaaa-0000-4000-8000-000000000001";
const CLEARED = "bbbbbbbb-0000-4000-8000-000000000002";
/** When the `/clear` was typed. */
const CLEARED_AT = Date.parse("2026-12-15T10:00:00.000Z");

/** One transcript line in Claude Code's own shape. */
const entry = (
  sessionId: string,
  cwd: string,
  uuid: string,
  parentUuid: string | null,
  at: number,
  role: "user" | "assistant",
  text: string,
): string =>
  JSON.stringify({
    type: role,
    uuid,
    parentUuid,
    sessionId,
    timestamp: new Date(at).toISOString(),
    cwd,
    isSidechain: false,
    userType: "external",
    entrypoint: "cli",
    message:
      role === "user"
        ? { role, content: text }
        : { role, content: [{ type: "text", text }] },
  });

describe.skipIf(ADAPTER === "")(
  "the stored conversations the packaged adapter lists",
  () => {
    let home = "";

    beforeAll(() => {
      home = mkdtempSync(path.join(tmpdir(), "kolu-adapter-session-list-"));
    });

    afterAll(() => {
      rmSync(home, { recursive: true, force: true });
    });

    test("stamps each row's message count, and the older of a /clear pair with what superseded it", async () => {
      const config = path.join(home, ".claude");
      const cwd = path.join(home, "project");
      mkdirSync(cwd, { recursive: true });
      // Claude Code's project directory: the working directory with every
      // character that is not a letter or a digit turned into `-`.
      const store = path.join(
        config,
        "projects",
        cwd.replace(/[^a-zA-Z0-9]/g, "-"),
      );
      mkdirSync(store, { recursive: true });

      const ordinary = path.join(store, `${ORDINARY}.jsonl`);
      writeFileSync(
        ordinary,
        `${[
          entry(
            ORDINARY,
            cwd,
            "a1",
            null,
            CLEARED_AT - 60_000,
            "user",
            "the ordinary conversation",
          ),
          entry(
            ORDINARY,
            cwd,
            "a2",
            "a1",
            CLEARED_AT - 59_000,
            "assistant",
            "a reply",
          ),
          entry(
            ORDINARY,
            cwd,
            "a3",
            "a2",
            CLEARED_AT - 2_000,
            "user",
            "one more",
          ),
          entry(
            ORDINARY,
            cwd,
            "a4",
            "a3",
            CLEARED_AT - 1_500,
            "assistant",
            "another reply",
          ),
        ].join("\n")}\n`,
      );
      // Last written a second before the `/clear`: the pairing's candidate.
      const before = new Date(CLEARED_AT - 1_000);
      utimesSync(ordinary, before, before);

      const cleared = path.join(store, `${CLEARED}.jsonl`);
      writeFileSync(
        cleared,
        `${[
          entry(
            CLEARED,
            cwd,
            "b1",
            null,
            CLEARED_AT,
            "user",
            "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>",
          ),
          entry(
            CLEARED,
            cwd,
            "b2",
            "b1",
            CLEARED_AT + 5_000,
            "user",
            "a fresh start",
          ),
          entry(
            CLEARED,
            cwd,
            "b3",
            "b2",
            CLEARED_AT + 6_000,
            "assistant",
            "ok",
          ),
        ].join("\n")}\n`,
      );
      const after = new Date(CLEARED_AT + 7_000);
      utimesSync(cleared, after, after);

      // A STAND-IN CLI that answers the identity probe and nothing else.
      const fake = path.join(home, "claude");
      writeFileSync(
        fake,
        [
          "#!/bin/sh",
          'case "$1 $2" in',
          "  \"auth status\") printf '%s\\n' '{\"loggedIn\":false}' ;;",
          "esac",
          "exit 0",
          "",
        ].join("\n"),
      );
      chmodSync(fake, 0o755);

      const adapter = start(ADAPTER, [], {
        cwd,
        env: childEnvOf(
          process.env,
          {
            HOME: home,
            CLAUDE_CONFIG_DIR: config,
            CLAUDE_CODE_EXECUTABLE: fake,
          },
          [...REMOTE_SIGNALS, ...COMPACTION_OVERRIDES],
        ),
        stdio: ["pipe", "pipe", "pipe"],
        processGroup: true,
      });
      try {
        // No timer: the subprocess is the signal, and a hang fails this case's
        // own deadline.
        const listed = Promise.withResolvers<Record<string, unknown>>();
        let pending = "";
        adapter.stdout?.setEncoding("utf8");
        adapter.stdout?.on("data", (chunk: string) => {
          pending += chunk;
          const lines = pending.split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim() === "") continue;
            const message = JSON.parse(line) as Record<string, unknown>;
            if (message["id"] === 1) {
              adapter.stdin?.write(
                `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/list", params: { cwd } })}\n`,
              );
            }
            if (message["id"] === 2) listed.resolve(message);
          }
        });
        adapter.stdin?.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`,
        );
        const reply = await listed.promise;
        const { sessions } = reply["result"] as {
          readonly sessions: ReadonlyArray<{
            readonly sessionId: string;
            readonly _meta?: unknown;
          }>;
        };
        const stamps = new Map(
          sessions.map((one) => [one.sessionId, one._meta]),
        );
        expect(stamps.get(ORDINARY)).toEqual({
          claudeCode: { messageCount: 4, supersededBy: CLEARED },
        });
        expect(stamps.get(CLEARED)).toEqual({
          claudeCode: { messageCount: 3 },
        });
      } finally {
        await adapter.stop();
      }
    }, 60_000);
  },
);

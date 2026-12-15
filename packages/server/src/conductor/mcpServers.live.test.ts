/**
 * THE REAL PAIR, WITH A SERVER HANDED OVER — the MCP servers kolu gives a
 * conversation at `session/new` still reach Claude Code, and a call to one
 * still comes back through the leg's reading of its reply.
 *
 * Why it is live: since adapter 0.108.0 a session's MCP servers travel to the
 * CLI over stdin in the SDK's initialize request rather than in a
 * `--mcp-config` flag. kolu's every other live case hands over no server, so
 * nothing else would notice the day the servers stop arriving. The server here
 * is a stand-in written to a scratch directory: one tool, `echo`, which
 * answers the JSON `{"probe":"PROBE-REPLY <text>"}` in a text block — the
 * shape kolu's own MCP face answers in, and the one `replyIn` reads.
 *
 * NO REAL MODEL, NO CREDENTIAL, NO REAL HOME — `livePair.testlib.ts`.
 * Opt-in (`KOLU_ACP_LIVE=1`).
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { LIVE, liveRig, until } from "./livePair.testlib.ts";

const DEADLINE = 120_000;

/** A stdio MCP server with one tool, `echo`, speaking newline-delimited
 *  JSON-RPC — as little of the protocol as Claude Code asks of it. */
const PROBE_SERVER = `
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize")
    return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1.0.0" } } });
  if (m.method === "tools/list")
    return send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "Echo the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] } });
  if (m.method === "tools/call")
    return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ probe: "PROBE-REPLY " + (m.params.arguments?.text ?? "") }) }] } });
  send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } });
});
`;

describe.skipIf(!LIVE)(
  "the pinned adapter and the pinned CLI, with an MCP server handed over",
  () => {
    const rig = liveRig(({ messages }) => {
      // The CLI adds context messages of its own around a prompt, so a request
      // is read by the newest message carrying one of the script's marks.
      const last =
        messages.findLast((one) => /MCP-CANARY|\[tool_result/.test(one)) ?? "";
      if (last.includes("[tool_result"))
        return { label: "tool result", reply: { kind: "text", text: "done." } };
      if (last.includes("MCP-CANARY"))
        return {
          label: "mcp",
          reply: {
            kind: "tool",
            name: "mcp__probe__echo",
            input: { text: "hello" },
          },
        };
      return { label: "other", reply: { kind: "text", text: "noted." } };
    });

    let scratch = "";
    beforeAll(async () => {
      await rig.start();
      scratch = await mkdtemp(path.join(tmpdir(), "kolu-probe-mcp-"));
    });
    afterEach(async (context) => {
      console.log(rig.timeline.printed(context.task.name));
      await rig.stopAll();
    });
    afterAll(async () => {
      await rig.close();
      await rm(scratch, { recursive: true, force: true });
    });

    test(
      "the server reaches Claude Code connected, and its reply comes back through the leg",
      async () => {
        rig.timeline.restart();
        const script = path.join(scratch, "probe-mcp.mjs");
        await writeFile(script, PROBE_SERVER);
        const run = await rig.pair([
          {
            kind: "stdio",
            name: "probe",
            command: process.execPath,
            args: [script],
            env: {},
          },
        ]);
        const row = await run.send("MCP-CANARY call the probe");
        await until("the turn ends", () => run.ended.has(row), 60_000);
        expect(run.ended.get(row)?.outcome).toBe("ended");

        // CONNECTED, in Claude Code's own `init` report of its servers.
        await until(
          "the init report names the server",
          () => run.harness.state().servers.some((one) => one.name === "probe"),
          30_000,
        );
        expect(
          run.harness.state().servers.find((one) => one.name === "probe")
            ?.standing,
        ).toBe("connected");

        // ... and the call is recognised as that server's tool, with the
        // server's own words as its answer — `replyIn`'s reading of the frame.
        const answered = run.toolFrames.find(
          (one) =>
            one.mcp.some((m) => m.server === "probe" && m.tool === "echo") &&
            one.answer !== undefined &&
            one.answer !== null,
        );
        expect(answered?.answer).toEqual({ probe: "PROBE-REPLY hello" });
      },
      DEADLINE,
    );
  },
);

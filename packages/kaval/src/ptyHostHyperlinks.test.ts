/** Hyperlinks (OSC 8) survive every way kaval hands a terminal's screen to a
 *  client: the bounded attach snapshot, the full state and a history chunk.
 *  Each is painted into a fresh terminal, the way a pane paints it, and the
 *  painted cells must carry the link the program printed. And a program that
 *  prints a wall of long links cannot grow a snapshot past the per-row cap.
 *
 *  Real PTYs inside this process, so the daemon gate. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeDaemon } from "@kolu/daemon-test-gate";
import { silentLogger as silentLog } from "@kolu/log/loggerStubs.testutil";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { afterEach, expect, it } from "vitest";
import { linksOfText } from "./linkCells.testutil.ts";
import {
  createPtyHost,
  type PtyHistoryChunk,
  type PtyHost,
  type PtyId,
  SNAPSHOT_HYPERLINK_LIMIT,
} from "./ptyHost.ts";
import { runScopedSync } from "./streamFrame.testlib.ts";

const require = createRequire(import.meta.url);
const { Terminal } =
  require("@xterm/headless") as typeof import("@xterm/headless");

const COLS = 100;
const ROWS = 30;
const URI = "https://example.com";
const TEXT = "the docs";

/** The report's line: a link reading "the docs". */
const REPORT_LINE = `\\033]8;;${URI}\\033\\\\${TEXT}\\033]8;;\\033\\\\\\n`;

const shellEnv = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  TERM: "xterm-256color",
};

async function waitFor(fn: () => boolean, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    const tick = Promise.withResolvers<void>();
    setTimeout(() => tick.resolve(), 20);
    await tick.promise;
  }
}

/** A fresh terminal at the PTY's size with `data` painted into it, as a pane
 *  paints a snapshot. */
async function painted(data: string): Promise<HeadlessTerminal> {
  const term = new Terminal({
    cols: COLS,
    rows: ROWS,
    scrollback: 5_000,
    allowProposedApi: true,
  });
  const done = Promise.withResolvers<void>();
  term.write(data, () => done.resolve());
  await done.promise;
  return term;
}

function asChunk(
  r: PtyHistoryChunk,
): Extract<PtyHistoryChunk, { kind: "chunk" }> {
  if (r.kind !== "chunk")
    throw new Error(`expected a chunk reply, got ${r.kind}`);
  return r;
}

describeDaemon("hyperlinks survive kaval's snapshots", () => {
  let host: PtyHost | undefined;
  let scriptDir: string | undefined;
  afterEach(() => {
    host?.dispose();
    host = undefined;
    if (scriptDir) rmSync(scriptDir, { recursive: true, force: true });
    scriptDir = undefined;
  });

  function spawnShell(script: string): { host: PtyHost; id: PtyId } {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", `${script}; sleep 30`],
      env: shellEnv,
      cwd: "/tmp",
      cols: COLS,
      rows: ROWS,
    });
    return { host, id };
  }

  async function reportLinePrinted(): Promise<{ host: PtyHost; id: PtyId }> {
    const spawned = spawnShell(`printf '${REPORT_LINE}'`);
    await waitFor(() => spawned.host.getScreenText(spawned.id).includes(TEXT));
    return spawned;
  }

  const linked = Array.from(TEXT, () => URI);

  it("the attach snapshot carries the report's link", async () => {
    const { host, id } = await reportLinePrinted();
    const { snapshot } = runScopedSync(host.attach(id));
    expect(linksOfText(await painted(snapshot), TEXT)).toEqual(linked);
  });

  it("the full state carries the report's link", async () => {
    const { host, id } = await reportLinePrinted();
    const state = host.getScreenState(id);
    expect(linksOfText(await painted(state), TEXT)).toEqual(linked);
  });

  it("a history chunk carries the report's link", async () => {
    // The link on the first row, then enough lines that a pager reads it as
    // history rather than screen.
    const { host, id } = spawnShell(
      `printf '${REPORT_LINE}'; i=0; while [ $i -lt 100 ]; do echo line$i; i=$((i+1)); done`,
    );
    await waitFor(() => host.getScreenText(id).includes("line99"));
    const chunk = asChunk(host.getHistory(id, 3, 10));
    expect(chunk.topLine).toBe(0);
    expect(linksOfText(await painted(chunk.chunk), TEXT)).toEqual(linked);
  });

  it("a wall of long links cannot push a snapshot past the per-row cap", async () => {
    // Every other cell of every row is a link with its own 1,000-character
    // address: unbounded, each row would write about 50 KB of link sequences.
    const address = (row: number, col: number) =>
      `https://example.com/${"x".repeat(1_000)}/${row}/${col}`;
    const rowsWritten = ROWS - 2;
    scriptDir = mkdtempSync(join(tmpdir(), "kolu-hyperlinks-"));
    const script = join(scriptDir, "wall.cjs");
    writeFileSync(
      script,
      `"use strict";
let out = "";
for (let row = 0; row < ${rowsWritten}; row++) {
  for (let col = 0; col < ${COLS}; col++) {
    out += col % 2 === 0
      ? "\\u001b]8;;" + ${JSON.stringify("https://example.com/")} + "x".repeat(1000) + "/" + row + "/" + col + "\\u001b\\\\L\\u001b]8;;\\u001b\\\\"
      : "u";
  }
  if (row < ${rowsWritten - 1}) out += "\\r\\n";
}
process.stdout.write(out + "\\r\\nWALL-DONE");
setInterval(() => {}, 1000);
`,
    );
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: process.execPath,
      args: [script],
      env: shellEnv,
      cwd: "/tmp",
      cols: COLS,
      rows: ROWS,
    });
    const live = host;
    await waitFor(() => live.getScreenText(id).includes("WALL-DONE"), 15_000);

    // The wall really is that heavy: what one unbounded row would write.
    const unboundedRow = (COLS / 2) * (address(0, 0).length + 12);
    expect(unboundedRow).toBeGreaterThan(SNAPSHOT_HYPERLINK_LIMIT * 10);

    // Every row's links fit the cap, plus a little for its text, colours and
    // cursor moves.
    const bound = ROWS * (SNAPSHOT_HYPERLINK_LIMIT + 64) + ROWS * COLS;
    const { snapshot } = runScopedSync(live.attach(id));
    expect(snapshot.length).toBeLessThan(bound);
    expect(live.getScreenState(id).length).toBeLessThan(bound);

    // The cap trims links, never text, and keeps each row's first ones.
    const term = await painted(snapshot);
    const first = term.buffer.active.getLine(0)?.translateToString(true);
    expect(first).toBe("Lu".repeat(COLS / 2));
    const firstCell = linksOfText(term, "Lu")[0];
    expect(firstCell).toBe(address(0, 0));
  });
});

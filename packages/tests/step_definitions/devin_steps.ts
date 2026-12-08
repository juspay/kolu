/** Devin status detection step definitions. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { After, Then, When } from "@cucumber/cucumber";
import type { AgentLifecycleState } from "../support/agent-lifecycle.ts";
import { writeDevinFixture } from "../support/agent-mock-devin.ts";
import { waitForBufferContains } from "../support/buffer.ts";
import { nudgeWal } from "../support/nudge.ts";
import { pollFor } from "../support/poll.ts";
import { type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";

const getDevinCliDir = () => process.env.KOLU_DEVIN_CLI_DIR;
let mockCwd: string | null = null;

function cleanup() {
  if (mockCwd && fs.existsSync(mockCwd))
    fs.rmSync(mockCwd, { recursive: true, force: true });
  mockCwd = null;
}

After({ tags: "@devin-mock" }, cleanup);

async function cdTerminalInto(world: KoluWorld, cwd: string): Promise<void> {
  const marker = `DEVIN_CWD_READY_${Date.now()}`;
  await world.page.keyboard.type(`cd ${cwd} && echo ${marker}`);
  await world.page.keyboard.press("Enter");
  await waitForBufferContains(world.page, marker);
}

async function startFakeAgent(world: KoluWorld): Promise<void> {
  const bin = process.env.KOLU_FAKE_DEVIN_BIN;
  if (!bin) throw new Error("KOLU_FAKE_DEVIN_BIN must be set");
  // A renamed interactive bash keeps comm="devin" with argv containing no
  // positional management command, unlike `bash -c …` would.
  await world.page.keyboard.type(`${bin} -i`);
  await world.page.keyboard.press("Enter");
}

async function mockDevinSession(
  world: KoluWorld,
  opts: { state: AgentLifecycleState; contextTokens?: number },
): Promise<void> {
  const cliDir = getDevinCliDir();
  if (!cliDir) throw new Error("KOLU_DEVIN_CLI_DIR must be set");
  cleanup();
  mockCwd = fs.mkdtempSync(
    path.join(os.tmpdir(), `kolu-devin-${process.pid}-`),
  );
  writeDevinFixture({ cliDir, cwd: mockCwd, ...opts });
  await cdTerminalInto(world, mockCwd);
  await startFakeAgent(world);
}

When(
  "a Devin session is mocked with state {string}",
  async function (this: KoluWorld, state: string) {
    await mockDevinSession(this, { state: state as AgentLifecycleState });
  },
);

When(
  "a Devin session is mocked with state {string} and context tokens {int}",
  async function (this: KoluWorld, state: string, contextTokens: number) {
    await mockDevinSession(this, {
      state: state as AgentLifecycleState,
      contextTokens,
    });
  },
);

When(
  "the Devin session state changes to {string}",
  async function (this: KoluWorld, state: string) {
    const cliDir = getDevinCliDir();
    if (!cliDir) throw new Error("KOLU_DEVIN_CLI_DIR must be set");
    if (!mockCwd) throw new Error("mockCwd not set — call mock step first");
    writeDevinFixture({
      cliDir,
      cwd: mockCwd,
      state: state as AgentLifecycleState,
    });
  },
);

const DEVIN_NUDGE_SQL = `BEGIN; UPDATE sessions SET last_activity_at = last_activity_at + 1; COMMIT;`;
const nudgeDevin = () => {
  const cliDir = getDevinCliDir();
  if (cliDir) nudgeWal(path.join(cliDir, "sessions.db"), DEVIN_NUDGE_SQL);
};

Then(
  "the tile chrome should show a Devin indicator with state {string}",
  async function (this: KoluWorld, expectedState: string) {
    await pollFor({
      observe: () =>
        this.page.evaluate(() => {
          const el = document.querySelector(
            '[data-testid="canvas-tile"] [data-testid="agent-indicator"], [data-testid="mobile-tile-titlebar"] [data-testid="agent-indicator"]',
          );
          return {
            state: el?.getAttribute("data-agent-state") ?? null,
            kind: el?.getAttribute("data-agent-kind") ?? null,
          };
        }),
      isDone: (o) => o.state === expectedState && o.kind === "devin",
      onTick: nudgeDevin,
      onTimeout: (last, ms) =>
        new Error(
          `Expected Devin indicator state "${expectedState}" (kind=devin), got state="${last?.state ?? null}" kind="${last?.kind ?? null}" after ${ms}ms`,
        ),
      timeoutMs: POLL_TIMEOUT,
    });
  },
);

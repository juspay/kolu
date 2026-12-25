/**
 * Steps for program notifications — a program in a terminal rings the bell or
 * sends an OSC 9 message, and kolu reaches you when you are not looking at it.
 *
 * Each arm step types a launch line whose markers are built at runtime
 * (`$((40+2))`), so the shell's echo cannot satisfy a wait: `armed-42` proves
 * the line started, and `rang-42`, printed right after the bell or message,
 * proves the program spoke — the anchor every "nothing happened" check waits
 * for before it looks.
 */

import * as assert from "node:assert";
import { Then, When } from "@cucumber/cucumber";
import {
  ACTIVE_TERMINAL,
  readBufferText,
  waitForBufferContains,
} from "../support/buffer.ts";
import {
  DOCK_ROW_SELECTOR,
  type KoluWorld,
  POLL_TIMEOUT,
} from "../support/world.ts";

const ARMED = "armed-42";
const RANG = "rang-42";
/** After the program spoke, how long its notification is given to cross
 *  kaval, padi and the page before a check that nothing rang. The marker and
 *  the notification travel side by side, so this is generous. */
const SETTLE_MS = 1_500;

/** The terminal a scenario armed, by id. */
const ringing = new WeakMap<KoluWorld, string>();

function ringingId(world: KoluWorld): string {
  const id = ringing.get(world);
  assert.ok(id, "no terminal was armed — call an arm step first");
  return id;
}

/** Type `sleep N; <speak>` into the focused terminal and wait until it runs. */
async function arm(
  world: KoluWorld,
  seconds: number,
  speak: string,
): Promise<void> {
  const id = await world.page
    .locator(ACTIVE_TERMINAL)
    .first()
    .getAttribute("data-terminal-id");
  assert.ok(id, "no focused terminal to arm");
  ringing.set(world, id);
  await world.terminalRun(
    `printf 'armed-%s\\n' $((40+2)); sleep ${seconds}; ${speak}; printf 'rang-%s\\n' $((40+2))`,
  );
  try {
    await waitForBufferContains(world.page, ARMED);
  } catch {
    const shown = await readBufferText(world.page);
    throw new Error(
      `The armed line never ran. The terminal last showed:\n${shown.trimEnd().split("\n").slice(-12).join("\n")}`,
    );
  }
}

When(
  "this terminal rings the bell in {int} seconds",
  async function (this: KoluWorld, seconds: number) {
    await arm(this, seconds, "printf '\\a'");
  },
);

When(
  "this terminal sends the notification {string} in {int} seconds",
  async function (this: KoluWorld, words: string, seconds: number) {
    await arm(this, seconds, `printf '\\033]9;%s\\033\\\\' '${words}'`);
  },
);

Then("the armed terminal should have spoken", async function (this: KoluWorld) {
  await waitForBufferContains(this.page, RANG, {
    selector: `[data-terminal-id="${ringingId(this)}"][data-font-size]`,
  });
  await this.page.waitForTimeout(SETTLE_MS);
});

Then(
  "the armed terminal's dock row should be unread",
  async function (this: KoluWorld) {
    await this.page
      .locator(
        `${DOCK_ROW_SELECTOR}[data-terminal-id="${ringingId(this)}"][data-unread]`,
      )
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the armed terminal's dock row should not be unread",
  async function (this: KoluWorld) {
    const row = this.page.locator(
      `${DOCK_ROW_SELECTOR}[data-terminal-id="${ringingId(this)}"]`,
    );
    await row.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.strictEqual(
      await row.getAttribute("data-unread"),
      null,
      "the armed terminal's dock row is unread",
    );
  },
);

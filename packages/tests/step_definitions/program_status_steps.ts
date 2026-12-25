/**
 * Steps for a PROGRAM that is not an agent reporting its status (OSC 7501):
 * a stand-in `bash` program that answers to report names.
 *
 * The stand-in reads its orders from a named pipe in its own scratch folder,
 * not from the keyboard, so a step can tell it to report while another
 * terminal holds the focus — the case an alert exists for. Every report is an
 * event the step fires; nothing waits on a clock.
 */

import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { After, Then, When } from "@cucumber/cucumber";
import { ACTIVE_TERMINAL } from "../support/buffer.ts";
import { pollFor } from "../support/poll.ts";
import {
  checkStatus,
  expectStatusCheckAnswered,
  statusReports,
} from "../support/programStatus.ts";
import {
  DOCK_ROW_SELECTOR,
  type KoluWorld,
  POLL_TIMEOUT,
} from "../support/world.ts";

const b64 = (text: string): string =>
  Buffer.from(text, "utf8").toString("base64");

/** The reports the stand-in sends, by the name a scenario uses. The blocked
 *  report's line carries a zero-width space and a direction override, which
 *  kolu must clean away before anyone reads it. */
const DEPLOY_REPORTS = statusReports({
  blocked: `state=blocked:app=deploy:kind=permission:progress=60:msg=${b64("Apply\u200B 3 to add?\u202E")}`,
  working: `state=working:app=deploy:progress=40:msg=${b64("Pushing image")}`,
  done: `state=done:app=deploy:msg=${b64("3 deployed")}`,
  failed: `state=error:app=deploy:msg=${b64("exit 1")}`,
});
type ReportName = Parameters<typeof DEPLOY_REPORTS.line>[0];

interface StandIn {
  /** The terminal the stand-in runs in. */
  readonly id: string;
  readonly scratch: string;
  readonly orders: string;
}

const standIns = new WeakMap<KoluWorld, StandIn>();

function standInOf(world: KoluWorld): StandIn {
  const s = standIns.get(world);
  assert.ok(s, "no stand-in program is running — start one first");
  return s;
}

After(function (this: KoluWorld) {
  const s = standIns.get(this);
  if (s) fs.rmSync(s.scratch, { recursive: true, force: true });
  standIns.delete(this);
});

When(
  "a program that reports its status is running in this terminal",
  async function (this: KoluWorld) {
    const id = await this.page
      .locator(ACTIVE_TERMINAL)
      .first()
      .getAttribute("data-terminal-id");
    assert.ok(id, "no focused terminal to run the program in");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kolu-program-"));
    const orders = path.join(scratch, "orders");
    execFileSync("mkfifo", [orders]);
    const program = path.join(scratch, "deploy.sh");
    fs.writeFileSync(
      program,
      [
        ...checkStatus("deploy"),
        `while :; do IFS= read -r order < ${orders} || continue; case "$order" in ${DEPLOY_REPORTS.verbs.join(" ")} quit) break ;; esac; done`,
      ].join("\n"),
    );
    standIns.set(this, { id, scratch, orders });
    // By absolute path: whether the terminal's PATH holds `bash` is not this
    // scenario's question.
    const bash = execFileSync("bash", ["-c", 'printf %s "$BASH"'], {
      encoding: "utf8",
    });
    await this.terminalRun(`${bash} ${program}`);
    await expectStatusCheckAnswered(this.page, "deploy");
  },
);

/** Hand the stand-in one order through its pipe. Opening the pipe waits for
 *  the stand-in to be reading it, off the page's event loop. */
async function order(world: KoluWorld, line: string): Promise<void> {
  await fs.promises.writeFile(standInOf(world).orders, `${line}\n`);
}

When(
  "the program reports {string}",
  async function (this: KoluWorld, name: string) {
    await order(this, DEPLOY_REPORTS.line(name as ReportName));
  },
);

When("the program exits", async function (this: KoluWorld) {
  await order(this, "quit");
});

const rowOf = (world: KoluWorld) =>
  `${DOCK_ROW_SELECTOR}[data-terminal-id="${standInOf(world).id}"]`;

Then(
  "the program's dock row should need you",
  async function (this: KoluWorld) {
    await this.page
      .locator(`${rowOf(this)}[data-asking]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the program's tile border should say it needs you",
  async function (this: KoluWorld) {
    // The canvas tile's aura tier — painted from the same fold as the row.
    await this.page
      .locator(
        `[data-terminal-id="${standInOf(this).id}"][data-aura="waiting-fresh"]`,
      )
      .waitFor({ state: "attached", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the program's dock row should not need you",
  async function (this: KoluWorld) {
    await this.page.waitForFunction(
      (sel: string) => {
        const row = document.querySelector(sel);
        return row !== null && !row.hasAttribute("data-asking");
      },
      rowOf(this),
      { timeout: POLL_TIMEOUT },
    );
  },
);

Then(
  "the program's dock row should say {string}",
  async function (this: KoluWorld, words: string) {
    // The row's second line, on the hook only REPORTED words carry — a
    // foreground title would not satisfy it.
    await this.page.waitForFunction(
      ({ sel, want }: { sel: string; want: string }) =>
        document.querySelector(sel)?.textContent?.trim() === want,
      { sel: `${rowOf(this)} [data-dock-subline]`, want: words },
      { timeout: POLL_TIMEOUT },
    );
  },
);

Then(
  "the program's dock row should be unread",
  async function (this: KoluWorld) {
    await this.page
      .locator(`${rowOf(this)}[data-unread]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the program's dock row should not be unread",
  async function (this: KoluWorld) {
    const row = this.page.locator(rowOf(this));
    await row.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.strictEqual(
      await row.getAttribute("data-unread"),
      null,
      "the program's dock row is unread",
    );
  },
);

Then(
  "the repo header should count {int} needing you",
  async function (this: KoluWorld, expected: number) {
    // The needs-you capsule on the header of the section that holds the
    // program's row: 0 when the header shows none, `undefined` while the row
    // is in no section yet.
    await pollFor({
      observe: () =>
        this.page.evaluate((rowSel: string) => {
          const section = document
            .querySelector(rowSel)
            ?.closest('[data-testid="dock-section"]');
          if (!section) return undefined;
          const capsule = section.querySelector(
            '[data-testid="dock-section-header"] [data-testid="attention-asking"]',
          );
          return capsule ? Number(capsule.textContent?.trim()) : 0;
        }, rowOf(this)),
      isDone: (count) => count === expected,
      onTimeout: (count, ms) =>
        new Error(
          `after ${ms}ms the program's repo header counted ${String(count)} needing you, wanted ${expected}`,
        ),
      timeoutMs: POLL_TIMEOUT,
    });
  },
);

/** EVIDENCE CAPTURE — the step a PR's screenshot is taken by
 *  (`dev/skills/evidence`).
 *
 *  The harness already records a video per scenario under `KOLU_EVIDENCE=1`
 *  (`support/hooks.ts`), and a still can be pulled out of that clip — but
 *  only at a timestamp somebody guesses. A step says WHEN instead: the shot
 *  is taken at the moment the scenario has just asserted the state is on
 *  screen, which is the moment the evidence is about.
 *
 *  It writes only under `KOLU_EVIDENCE`, so an everyday run and CI pay
 *  nothing and leave nothing behind. The file is named by the scenario, under
 *  `reports/evidence/` beside the videos — the name is the asset name the
 *  release carries, so a slug here is the slug in the PR comment.
 *
 *  A PART OF THE SCREEN, NOT THE WINDOW. The app's chrome bar carries the
 *  machine's own name, and an artifact that leaves this repository should
 *  carry nothing about the machine that made it; and half an image of a
 *  column that is empty in this scenario reads as a mistake rather than as
 *  evidence. So a shot names the region it is about ({@link REGION}) and the
 *  pane is the default. */

import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { When } from "@cucumber/cucumber";
import type { KoluWorld } from "../support/world.ts";

const evidenceDir = path.resolve(
  import.meta.dirname,
  "..",
  "reports",
  "evidence",
);

/** The regions a shot can be of, by the words a scenario names them with. */
const REGION: Record<string, string> = {
  conductor: '[data-testid="conductor-pane"]',
  chat: '[data-testid="conductor-chat"]',
  "work column": '[data-testid="work-column"]',
  "decided for you": '[data-testid="decided-for-you"]',
  "conductor tab": '[data-testid="conductor-tab"]',
  "work card": '[data-testid="works-picked"] [data-testid="work-card"]',
};

async function shoot(
  world: KoluWorld,
  region: string,
  slug: string,
): Promise<void> {
  if (!process.env.KOLU_EVIDENCE) return;
  const selector = REGION[region];
  assert.ok(selector, `no evidence region is called ${JSON.stringify(region)}`);
  // THE TIP BANNER floats over the top of whatever is under it, and a still
  // of something up there would carry the tip instead of the change. Put it
  // away as part of the shot, under the same switch, so an everyday run pays
  // nothing and no scenario has to remember it.
  const dismiss = world.page.locator('[data-testid="tip-banner-dismiss"]');
  if ((await dismiss.count()) > 0) await dismiss.click();
  fs.mkdirSync(evidenceDir, { recursive: true });
  await world.page
    .locator(selector)
    .screenshot({ path: path.join(evidenceDir, `${slug}.png`) });
}

When(
  "I capture the screen as {string}",
  async function (this: KoluWorld, slug: string) {
    await shoot(this, "conductor", slug);
  },
);

When(
  "I capture the conductor's {string} as {string}",
  async function (this: KoluWorld, region: string, slug: string) {
    await shoot(this, region, slug);
  },
);

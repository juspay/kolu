/** A WORK WHOSE FOLDER KOLU HAS NOT READ — step definitions.
 *
 *  The state is reached the way a person reaches it, with no seeding: a watch
 *  of a terminal standing in the e2e's throwaway home, which is no git
 *  repository, so the watch's own reading never names a worktree and the
 *  work's folder stays unread for as long as it is open.
 *
 *  The sentence is written out here rather than imported: the test package
 *  does not reach into client source (see `support/world.ts`), so a change to
 *  the words fails HERE, naming the string both sides are supposed to
 *  agree on (`client/src/conductor/workFile.ts`'s `WORKTREE_UNREAD`). */

import assert from "node:assert";
import { Then } from "@cucumber/cucumber";
import { type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";
import { openWorkDetails } from "./conductor_steps.ts";

const WORK_COLUMN = '[data-testid="work-column"]';
const READER = '[data-testid="conductor-reader"]';

/** `WORKTREE_UNREAD`, the one line the card and the reader both say. */
const UNREAD = "kolu has not read where this work is working yet.";

Then(
  "the work card should say kolu has not read the work's folder, once",
  async function (this: KoluWorld) {
    await openWorkDetails(this);
    const line = this.page.locator(
      `${WORK_COLUMN} [data-testid="work-worktree-unread"]`,
    );
    await line.first().waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.equal(
      await line.count(),
      1,
      "the card says the unread folder more than once",
    );
    assert.equal((await line.first().textContent())?.trim(), UNREAD);
  },
);

/** NO FILES PART AT ALL — not an empty one. "Nothing written yet" of a folder
 *  kolu has not looked in is a claim about what is in it. */
Then(
  "the work card should draw no Files part",
  async function (this: KoluWorld) {
    await openWorkDetails(this);
    assert.equal(
      await this.page
        .locator(`${WORK_COLUMN} [data-testid="work-files"]`)
        .count(),
      0,
      "the card drew a Files part for a folder kolu has not read",
    );
  },
);

/** ... and the reader says it over the document, where the error face used to
 *  be: the same words, so the card and the reader cannot drift. */
Then(
  "the reader should say kolu has not read the work's folder",
  async function (this: KoluWorld) {
    const line = this.page.locator(`${READER} [data-testid="reader-nowhere"]`);
    await line.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.equal((await line.textContent())?.trim(), UNREAD);
  },
);

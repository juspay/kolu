/** THE AGENT'S OWN TURN — step definitions.
 *
 *  A turn NOBODY prompted exists only because the agent says so: the scripted
 *  adapter forwards `session_state_changed` the way the pinned Claude adapter
 *  forwards its wrapped CLI's (`support/acp-fixture-agent.ts`'s
 *  `work on your own`), and kolu's Claude leg is what reads it. So these
 *  steps assert on the panel, with nothing in between stubbed: the phase the
 *  status line draws, and the line the chat writes when the agent has gone
 *  idle over a message nobody answered.
 *
 *  THE MINUTE IS REAL. The guard's clock is the server's
 *  (`@kolu/acp-harness`'s `UNANSWERED_AFTER_MS`, 60 s), so the step that
 *  waits for it carries a budget of its own rather than the suite's
 *  interaction one — which is the whole reason this is not a `waitFor`. */

import { Then } from "@cucumber/cucumber";
import { pollFor } from "../support/poll.ts";
import { type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";

const STATUS = '[data-testid="conductor-status"]';
const PHASE = '[data-testid="conductor-phase"]';
const TRANSCRIPT = '[data-testid="conductor-transcript"]';
const ROW = '[data-testid="conductor-row"]';

/** How long the unanswered-prompt line is waited for: the server's own
 *  minute, plus room for the turn that preceded it and a loaded runner. */
const UNANSWERED_BUDGET_MS = 100_000;

/** The sentence the conversation writes about a prompt the agent has gone
 *  idle over, as `@kolu/acp-harness`'s `watchUnanswered` writes it. The
 *  seconds are the clock's own reading, so they are matched as digits. */
const IDLE_OVER =
  /the agent says it is idle, and has not answered this message in \d+s — sending another message releases it/;

/** THE PHASE THE PANEL DRAWS — `working` while the agent is in a turn of its
 *  own, which is the one reading that does not come from a prompt this end
 *  sent. */
Then(
  "the conductor status should say the agent is working",
  async function (this: KoluWorld) {
    await this.page
      .locator(`${STATUS} ${PHASE}[data-phase="working"]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the conductor should say the agent is idle over my unanswered message",
  { timeout: UNANSWERED_BUDGET_MS + 30_000 },
  async function (this: KoluWorld) {
    await pollFor({
      observe: () =>
        this.page
          .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="notice"]`)
          .allTextContents(),
      isDone: (rows) => rows.some((text) => IDLE_OVER.test(text)),
      timeoutMs: UNANSWERED_BUDGET_MS,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `no notice said the agent was idle over the message after ${elapsedMs}ms; the notices say: ${JSON.stringify(last ?? [])}`,
        ),
      intervalMs: 500,
    });
  },
);

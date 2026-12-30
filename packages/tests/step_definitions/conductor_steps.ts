/** The Conductor — step definitions.
 *
 *  Every step drives the real chain: the browser writes through
 *  `conductor.prompt` on the KOLU surface, kolu-server's one conversation
 *  writes a `session/prompt` down a pipe to the scripted adapter
 *  (`support/acp-fixture-agent.ts`), and the frames come back the same way.
 *  Nothing here stubs a store, so a step that passes is evidence about the
 *  wire and not about a value somebody put in a signal.
 *
 *  The conversation is reached from its own tab — the `◆ Conductor` tab, first
 *  in the chrome bar's tab row — never from the view-mode control, which
 *  carries `▦ canvas · ▢ maximized` for host tabs and nothing else.
 */

import assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { After, Given, Then, When } from "@cucumber/cucumber";
import type { Locator } from "playwright";
import {
  ompMockPayload,
  mintOmpTranscriptPath,
  appendOmpTodoList,
  stageOmpPrompt,
  updateOmpFixture,
} from "../support/agent-mock-omp.ts";
import {
  FIXTURE_LIST_FAILS,
  fixtureClaudeRelay,
} from "../support/agentDistroFixture.ts";
import { readBufferText } from "../support/buffer.ts";
import {
  PR_FIXTURE_FILE,
  type PrFixture,
  statePullRequest,
} from "../support/fake-gh.ts";
import { workBranchOf } from "../support/workBranch.ts";
import {
  expectNoDiagramError,
  waitForPaintedDiagram,
} from "../support/diagram.ts";
import { restartKoluServer } from "../support/hooks.ts";
import { pollFor } from "../support/poll.ts";
import { surfaceCall, surfaceFirstFrame } from "../support/rpcWire.ts";
import { type KoluWorld, MOD_KEY, POLL_TIMEOUT } from "../support/world.ts";
import { turnAgentsOnReady } from "./agents_steps.ts";

/** How long a scenario leaves a landed wake alone before claiming it rang ONCE.
 *  Wider than the server's own re-report cadence, so a second ring has time to
 *  arrive and be counted rather than merely not having happened yet. */
const REPEAT_WAKE_WINDOW_MS = 4_000;

/** The scratch dir behind an agent the CONDUCTOR started (`I ask the conductor
 *  to run an agent in a new terminal`) — the session bytes it stages for its
 *  first prompt live inside it. The terminal itself is padi's to reap; this is
 *  the fixture's own leavings. */
let conductorAgentCwd: string | null = null;

After(() => {
  if (conductorAgentCwd && fs.existsSync(conductorAgentCwd)) {
    fs.rmSync(conductorAgentCwd, { recursive: true, force: true });
  }
  conductorAgentCwd = null;
  // A stand-in left in the floor's relay is SPENT by the `claude` that runs
  // it — but a scenario that died before kolu typed anything would leave one
  // behind, and the next scenario's `claude` (an Agents one, say) would run
  // it instead of printing its line. The relay belongs to the scenario that
  // wrote it.
  fs.rmSync(fixtureClaudeRelay(), { force: true });
});

const PANE = '[data-testid="conductor-pane"]';
/** The conversation's OWN tab, first in the tab row — not a host tab, and not
 *  a segment of the mode control (which no longer has one). */
const TAB = '[data-testid="conductor-tab"]';
/** The phone's pull handle — the way into its chrome sheet, the phone's tab
 *  row. */
const MOBILE_HANDLE = '[data-testid="mobile-pull-handle"]';
const MOBILE_SHEET = '[data-testid="mobile-chrome-sheet"]';
const BADGE = `${TAB} [data-testid="conductor-badge"]`;
/** The phase word on the status line above the composer. */
const PHASE = '[data-testid="conductor-phase"]';
const TRANSCRIPT = '[data-testid="conductor-transcript"]';
const ROW = '[data-testid="conductor-row"]';
const TOOL_CARD = '[data-testid="conductor-tool-card"]';
const INPUT = '[data-testid="conductor-input"]';
const SEND = '[data-testid="conductor-send"]';
const ASK = '[data-testid="conductor-ask"]';
/** The `⋯` menu button, its portalled panel, and the two-press `New session`
 *  inside it: the button ARMS and the confirm commits. The old one-press
 *  `conductor-new-session` is gone — a wipe is not something a stray click
 *  should be able to do. */
const MENU = '[data-testid="conductor-menu"]';
const MENU_PANEL = '[data-testid="conductor-menu-panel"]';
const MENU_NEW_SESSION = '[data-testid="conductor-menu-new-session"]';
const MENU_NEW_SESSION_CONFIRM =
  '[data-testid="conductor-menu-new-session-confirm"]';
const USER_MARK = '[data-testid="conductor-user-mark"]';
const CHIP_ATTACHMENT = '[data-testid="conductor-attachment-chip"]';
const ROW_ATTACHMENT = '[data-testid="conductor-row-attachment"]';
const CHROME_BAR = '[data-testid="chrome-bar"]';
/** The REAL host tabs. `host-chip` also matches the hidden measuring twin the
 *  strip keeps for its overflow computation, so every count of "the hosts"
 *  scopes under the visible row. */
const HOST_TAB = '[data-testid="host-chip-row"] [data-testid="host-chip"]';
const CANVAS_TILE = '[data-testid="canvas-tile"]';

/** The mode's own chord, as `input/actions.ts` spells it: `modifier: "app"`,
 *  which is Meta on every platform — `cmdOrCtrl` would resolve to
 *  `Ctrl+Shift+O`, a chord `prohibitedKeybinds.ts` reserves for the agent
 *  running inside a PTY. Typing the reserved form here would pass against a
 *  build that had made exactly that mistake. */
const CONDUCTOR_CHORD = "Meta+Shift+O";

/** One waiting shape for every assertion in this file, so a failure says what
 *  was expected, what was actually there, and how long it waited — rather than
 *  Playwright's bare "locator not found". */
async function waitForValue(
  what: string,
  observe: () => Promise<string>,
  want: string,
): Promise<void> {
  await pollFor({
    observe,
    isDone: (seen) => seen === want,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (last, elapsedMs) =>
      new Error(
        `${what}: expected ${JSON.stringify(want)}, last saw ${JSON.stringify(last)} after ${elapsedMs}ms`,
      ),
  });
}

async function waitForCount(
  world: KoluWorld,
  selector: string,
  want: number,
): Promise<void> {
  await waitForValue(
    `${selector} count`,
    async () => String(await world.page.locator(selector).count()),
    String(want),
  );
}

async function waitForAtLeastOne(
  world: KoluWorld,
  selector: string,
): Promise<void> {
  await pollFor({
    observe: () => world.page.locator(selector).count(),
    isDone: (seen) => seen > 0,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (_last, elapsedMs) =>
      new Error(`nothing matched ${selector} after ${elapsedMs}ms`),
  });
}

/** IDEMPOTENT, because the selected tab is persisted per device: a reload comes
 *  back in the conversation, and a step that pressed the entry unconditionally
 *  would LEAVE it exactly in the scenario that reloads.
 *
 *  On a PHONE the tab lives in the pull-down chrome sheet, so the handle is
 *  pulled first — the same two taps a person makes. */
export async function enterConductor(world: KoluWorld): Promise<void> {
  const pane = world.page.locator(PANE);
  if (await pane.isVisible()) return;
  const handle = world.page.locator(MOBILE_HANDLE);
  if (await handle.isVisible()) await handle.click();
  const tab = world.page.locator(TAB);
  await tab.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  if ((await tab.getAttribute("data-active")) === null) await tab.click();
  await pane.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
}

/** ON A PHONE, THE CHAT IS ONE OF TWO TABS: a step that talks to the
 *  Conductor, or reads what it said, does it where a person would — on the
 *  Chat tab. A desktop has no tabs and shows the chat always. */
export async function showChat(world: KoluWorld): Promise<void> {
  const chat = world.page.locator(
    '[data-testid="conductor-phone-tab"][data-tab="chat"]',
  );
  if ((await chat.count()) === 0) return;
  if ((await chat.getAttribute("aria-selected")) !== "true") await chat.click();
}

export async function sendPrompt(
  world: KoluWorld,
  text: string,
): Promise<void> {
  await showChat(world);
  const input = world.page.locator(INPUT);
  await input.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  await input.click();
  await input.fill(text);
  await world.page.locator(SEND).click();
}

/** WHAT THE TRANSCRIPT ACTUALLY HOLDS, for a failure message. Row kind, the
 *  mark if it wears one, and how many attachments it carries — the three facts
 *  that tell "no row was minted at all" apart from "a row is there and it
 *  carries nothing". */
async function transcriptInventory(world: KoluWorld): Promise<string> {
  const rows = await world.page.locator(ROW).evaluateAll((all) =>
    all.map((row) => {
      const kind = row.getAttribute("data-row-kind");
      const mark = row.querySelector('[data-testid="conductor-user-mark"]');
      const files = row.querySelectorAll(
        '[data-testid="conductor-row-attachment"]',
      );
      const text = (row.textContent ?? "").replace(/\s+/g, " ").trim();
      return `${kind}${mark === null ? "" : `(${mark.getAttribute("data-mark")})`}[${files.length} attached] ${JSON.stringify(text.slice(0, 60))}`;
    }),
  );
  return rows.length === 0 ? "(no rows)" : rows.join(" | ");
}

/** Every toast on screen. A prompt refused BEFORE a row exists — an attachment
 *  this agent was never told it could take, a message over the cap — has no row
 *  to land on, and the toast is its only face. So a missing user row is only
 *  half an observation without this. */
async function toastInventory(world: KoluWorld): Promise<string[]> {
  return world.page
    .locator("[data-sonner-toaster] li")
    .evaluateAll((all) =>
      all.map((toast) => (toast.textContent ?? "").replace(/\s+/g, " ").trim()),
    );
}

When("I press the conductor shortcut", async function (this: KoluWorld) {
  await this.page.keyboard.press(CONDUCTOR_CHORD);
});

When("I enter conductor mode", async function (this: KoluWorld) {
  await enterConductor(this);
});

/** THE GESTURE, as the product spells it: the `⋯` menu, `New session`, and a
 *  second press to confirm — a wipe is not something a stray click may do. It
 *  wipes the CONVERSATION and nothing else, which is what the work-record
 *  scenario below is about, so the arrangement and the act are one function. */
async function pressNewSession(world: KoluWorld): Promise<void> {
  await enterConductor(world);
  await world.page.locator(MENU).click();
  // The panel is PORTALLED, so it is waited for rather than assumed: a click
  // on an arming row that has not mounted yet is a click on nothing, and the
  // confirm below would then time out three lines away from the cause.
  await waitForAtLeastOne(world, MENU_PANEL);
  await world.page.locator(MENU_NEW_SESSION).click();
  await world.page.locator(MENU_NEW_SESSION_CONFIRM).click();
}

/** How long one wipe is given to land before it is made again. */
const WIPE_SETTLE_MS = 5_000;

async function newConductorSession(world: KoluWorld): Promise<void> {
  // AGAIN, IF THE FIRST ONE IS LANDED ON. A wipe ends the turn that was in
  // flight, and an agent whose call was cancelled says so — a row that
  // arrives AFTER the transcript was emptied, which is the conversation
  // behaving correctly and an arrangement that is no longer fresh. kolu's own
  // news does the same: a work stopped a moment ago wakes the conversation,
  // and that wake can land on the fresh session rather than the old one —
  // which is a transcript with a row in it and a phase of `working`. So the
  // settle is BOTH facts, and a gesture that is landed on is simply made
  // again; a conversation that still cannot be left quiet fails on the full
  // wait below, saying what the transcript holds.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await pressNewSession(world);
    const quiet = await pollFor({
      observe: async () =>
        (await world.page.locator(`${TRANSCRIPT} ${ROW}`).count()) === 0 &&
        (await world.page.locator(PANE).getAttribute("data-phase")) === "idle",
      isDone: (still) => still,
      timeoutMs: WIPE_SETTLE_MS,
      onTimeout: () => new Error("the conversation is not quiet yet"),
    }).catch(() => false);
    if (quiet) break;
  }
  await waitForCount(world, `${TRANSCRIPT} ${ROW}`, 0);
  await waitForValue(
    "conductor phase after a new session",
    async () =>
      (await world.page.locator(PANE).getAttribute("data-phase")) ?? "absent",
    "idle",
  );
}
/** Back to the machine you came from — the other half of ⌘⇧O's round trip.
 *  A terminal is SET UP there, where you can see it. A terminal made from
 *  behind the conversation is never shown at all (kolu#2362: a tile nobody
 *  has seen has nothing to hold), so keystrokes meant for it go to the
 *  composer — or, worse, into whichever tile is still inside its grace
 *  period, which is a real terminal and the wrong one. What the Conductor is
 *  watching for — a session file appearing, an agent's state changing —
 *  still happens while you sit in the conversation, which is the thing these
 *  scenarios are about. */
When(
  "I leave the conductor for the host tab",
  async function (this: KoluWorld) {
    const pane = this.page.locator(PANE);
    if (!(await pane.isVisible())) return;
    await this.page.keyboard.press(CONDUCTOR_CHORD);
    await pane.waitFor({ state: "hidden", timeout: POLL_TIMEOUT });
  },
);

/** THE WORKS A PREVIOUS SCENARIO LEFT OPEN, stopped over the real wire.
 *
 *  A work no longer ends when its terminals go: only the forge and Stop end
 *  one, which is the product's whole point — so the worker's kolu, which one
 *  server serves to every scenario in turn, would otherwise carry every work
 *  the file has opened so far, and "1 piece of work" would read 7. The
 *  conversation is already reset per scenario; the record needs the same, and
 *  `conductor.stopWork` is the person's own way to end one (it never goes
 *  through the agent, so it works with the conversation down).
 *
 *  Each pass stops what it found and the next pass re-reads, so the loop ends
 *  only on a record with nothing open — the stop is a write, and the claim is
 *  about what the next scenario will see. ENDED works are left where they are:
 *  they are what the Finished section is for, nothing counts them as in
 *  progress, and no verb on the wire deletes a record. */
async function stopEveryOpenWork(): Promise<void> {
  await pollFor({
    observe: async () => {
      const ids = (await surfaceFirstFrame(
        "surface/kolu/works/keys",
      )) as readonly string[];
      let open = 0;
      for (const id of ids) {
        const work = (await surfaceFirstFrame("surface/kolu/works/get", {
          key: id,
        })) as { state: { kind: string } };
        if (work.state.kind !== "open") continue;
        open += 1;
        await surfaceCall("surface/kolu/conductor/stopWork", { work: id });
      }
      return open;
    },
    isDone: (open) => open === 0,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (open, ms) =>
      new Error(
        `${open ?? "?"} piece(s) of work were still open after ${ms}ms of stopping them — this scenario would have counted another one's work`,
      ),
  });
}

/** A decision the Conductor made for the human while they were away, as the
 *  work record keeps it on the wire — the rule `isOwnDecision` (kolu-work)
 *  reads, plus the human's read mark. */
interface WireDecision {
  readonly id: string;
  readonly topic: string;
  readonly kind: string;
  readonly answer?: {
    readonly how?: string;
    readonly from?: string;
    readonly read?: { readonly kind: string };
  };
}

/** THE DECISIONS-FOR-YOU A PREVIOUS SCENARIO LEFT UNREAD, marked read over
 *  the real wire. Stopping a work ends it, but what the Conductor decided on
 *  it while you were away stays on the board to read back — so without this
 *  a scenario that counts "to read", or waits for "nothing to read", counts
 *  an earlier scenario's decision too, and passes or fails on which ones its
 *  worker happened to run first. Marked through `markDecisions`, the human's
 *  own verb, so the record says what a person who read them would. */
async function readEveryDecisionForYou(): Promise<void> {
  const ids = (await surfaceFirstFrame(
    "surface/kolu/works/keys",
  )) as readonly string[];
  for (const id of ids) {
    const work = (await surfaceFirstFrame("surface/kolu/works/get", {
      key: id,
    })) as { decisions: readonly WireDecision[] };
    const unread = work.decisions
      .filter(
        (one) =>
          one.topic === "work" &&
          one.kind === "settled" &&
          one.answer?.how === "answered" &&
          one.answer.from === "away" &&
          one.answer.read?.kind === "unread",
      )
      .map((one) => one.id);
    if (unread.length > 0)
      await surfaceCall("surface/kolu/conductor/markDecisions", {
        work: id,
        decisions: unread,
        to: "read",
      });
  }
}

/** How long the transcript must hold still before the news a stop queued
 *  counts as landed, and how long that is waited for at most. */
const NEWS_SETTLE_MS = 1_500;
const NEWS_DRAIN_MS = 10_000;

Given(
  "the conductor is on a fresh conversation",
  async function (this: KoluWorld) {
    // THE RECORD FIRST, THEN THE CHAT. Stopping a work is news, and kolu wakes
    // the conversation with it — so the stop is made, the news is let LAND (a
    // turn that arrives after the wipe is a row in a transcript this step
    // promised was empty), and only then is the conversation wiped.
    //
    // Landing is read off the TRANSCRIPT alone: a conversation answering wakes
    // passes through phases of its own, and what this needs to know is only
    // whether rows are still arriving. Best-effort by design — if news is
    // still coming after the drain, the wipe below simply repeats, and it is
    // ITS assertions (an empty transcript, an idle phase) that decide whether
    // this scenario may start.
    //
    // AND THE AGENTS ON, before anything is opened: a piece of work names the
    // harness its planner and implementor run, and kolu refuses to ask that
    // of a host whose coding agents are off — `agents-not-ready`, before the
    // work exists. The suite starts every scenario with Agents explicitly
    // off, so this is where the conductor's machine gets them. The helper
    // proves padi is serving the floor, not merely that a switch moved.
    await turnAgentsOnReady(this);
    await stopEveryOpenWork();
    // ... AND THEIR DECISIONS-FOR-YOU READ: an ended work still lists what
    // the Conductor decided on it while you were away, unread until a
    // person reads it back, and this scenario must not count those.
    await readEveryDecisionForYou();
    // ... AND AWAY OFF. It is the person's, kept across New session by
    // design, so on the one server a worker serves every scenario, a scenario
    // that turned it on left every later one away: their own questions
    // declined, their plan approvals decided. Turning it off writes its
    // summary into the chat, which the wipe below takes with the rest.
    await surfaceCall("surface/kolu/conductor/setAway", { kind: "back" });
    // The conversation has to be ON SCREEN to be read — the wipe below opens
    // it anyway, and this step is where a scenario asks for it.
    await enterConductor(this);
    const rows = async (): Promise<number> =>
      this.page.locator(`${TRANSCRIPT} ${ROW}`).count();
    let last = await rows();
    const deadline = Date.now() + NEWS_DRAIN_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, NEWS_SETTLE_MS));
      const now = await rows();
      if (now === last) break;
      last = now;
    }
    await newConductorSession(this);
  },
);

When("I start a new conductor session", async function (this: KoluWorld) {
  await newConductorSession(this);
});

Then(
  "the conductor transcript should be empty",
  async function (this: KoluWorld) {
    await waitForCount(this, `${TRANSCRIPT} ${ROW}`, 0);
  },
);

When(
  "I send the conductor the prompt {string}",
  async function (this: KoluWorld, text: string) {
    await sendPrompt(this, text);
  },
);

/** ONE SHORT LINE IN THE BOX — a typed message, not a sent one. */
When(
  "I type {string} into the conductor's box",
  async function (this: KoluWorld, text: string) {
    await this.page.locator(INPUT).fill(text);
  },
);

/** A MESSAGE LONGER THAN THE BOX'S MAXIMUM — the state that must scroll. */
When(
  "I paste a long message into the conductor's box",
  async function (this: KoluWorld) {
    const lines = Array.from(
      { length: 40 },
      (_, i) => `line ${i + 1} of a message the box cannot show whole`,
    );
    await this.page.locator(INPUT).fill(lines.join("\n"));
  },
);

/** The box's three numbers, as the browser lays them out. */
async function composerBox(world: KoluWorld) {
  return await world.page.locator(INPUT).evaluate((el) => {
    const box = el as HTMLTextAreaElement;
    return {
      scroll: box.scrollHeight,
      client: box.clientHeight,
      value: box.value,
    };
  });
}

Then("the conductor's box should not scroll", async function (this: KoluWorld) {
  await pollFor({
    observe: () => composerBox(this),
    isDone: (box) => box.scroll <= box.client + 1,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (box, ms) =>
      new Error(
        `the composer's box scrolls (scrollHeight ${box.scroll}, clientHeight ${box.client}) after ${ms}ms of holding one short line — a box taller than its text`,
      ),
  });
});

Then("I note the conductor's box height", async function (this: KoluWorld) {
  this.notedComposerHeight = (await composerBox(this)).client;
});

Then(
  "the conductor's box should be taller than I noted",
  async function (this: KoluWorld) {
    const noted = this.notedComposerHeight;
    assert.ok(noted !== undefined, "no box height was noted first");
    const now = (await composerBox(this)).client;
    assert.ok(
      now > noted,
      `the composer's box is ${now}px tall after a long message, the same as the ${noted}px of one short line — it did not grow`,
    );
  },
);

Then("the conductor's box should scroll", async function (this: KoluWorld) {
  await pollFor({
    observe: () => composerBox(this),
    isDone: (box) => box.scroll > box.client + 1,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (box, ms) =>
      new Error(
        `the composer's box holds ${box.scroll}px of text in ${box.client}px after ${ms}ms and does not scroll — the rest is unreachable`,
      ),
  });
});

When(
  "I ask the conductor to adopt the terminal",
  async function (this: KoluWorld) {
    // The fixture answers its `lifecycle_create` with the id it was given —
    // qualified by the host, as the fleet grammar requires — so the card names
    // a terminal that really exists in padi's registry and "open tile" lands on
    // a tile that is really there. A made-up id would prove nothing about the
    // join.
    const ids = await this.terminalIds();
    assert.ok(
      ids[0],
      "a terminal must exist before the conductor can adopt one",
    );
    this.adoptedTerminalId = ids[0];
    await sendPrompt(this, `adopt ${ids[0]}`);
  },
);

When(
  "I ask the conductor to adopt the terminal I am in",
  async function (this: KoluWorld) {
    // THE FOCUSED tile, read before the conversation covers the canvas — not
    // the first id in the DOM, which is whichever terminal happens to be drawn
    // first. A Look at the wrong terminal shows a real screen that is simply
    // not the one the scenario typed into.
    const id = await this.page
      .locator(`${CANVAS_TILE}[data-active]`)
      .getAttribute("data-terminal-id", { timeout: POLL_TIMEOUT });
    assert.ok(id, "no tile is focused, so there is nothing to adopt");
    this.adoptedTerminalId = id;
    await enterConductor(this);
    await sendPrompt(this, `adopt ${id}`);
  },
);

When(
  "I ask the conductor to join the terminal I am in to the work as its {word}",
  async function (this: KoluWorld, role: string) {
    const id = await this.page
      .locator(`${CANVAS_TILE}[data-active]`)
      .getAttribute("data-terminal-id", { timeout: POLL_TIMEOUT });
    assert.ok(
      id,
      "no tile is focused, so there is nothing to join to the work",
    );
    await enterConductor(this);
    // THIS join's answer: a scenario that joins two terminals holds the first
    // join's answer too, so the answer read is the first one after those
    // already in the transcript.
    const joins = () =>
      this.page
        .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
        .evaluateAll((all) =>
          all
            .map((row) => row.textContent ?? "")
            .filter((text) => text.includes("joined:")),
        );
    const before = (await joins()).length;
    await sendPrompt(this, `join ${id} as ${role}`);
    let inventoryAtTimeout = "(not observed)";
    const said = await pollFor({
      observe: async () => (await joins())[before] ?? null,
      isDone: (text) => text !== null,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
      onTimeout: (_last, ms) =>
        new Error(
          `the conductor never answered the join of ${id} after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
    });
    assert.ok(
      said !== null &&
        !said.includes("refused") &&
        said.includes(`local/${id}`),
      `the work did not take ${id} as its ${role}: ${JSON.stringify(said)}`,
    );
  },
);

When(
  "I answer the conductor's question with {string}",
  async function (this: KoluWorld, value: string) {
    const ask = this.page.locator(ASK).last();
    await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${value}"]`)
      .click();
    await ask.locator('[data-testid="conductor-ask-submit"]').click();
  },
);

Then(
  "the answered question should read {string}",
  async function (this: KoluWorld, line: string) {
    // THE RECORD, read off the settled card: the question and the answer, on
    // one line. The form is gone by now, so this is the only place either of
    // them can still be read — a card that collapsed to `answered` fails here.
    const ask = this.page.locator(ASK).last();
    await pollFor({
      observe: async () =>
        (
          await ask
            .locator('[data-testid="conductor-ask-answer"]')
            .allTextContents()
        ).map((one) => one.replace(/\s+/g, " ").trim()),
      isDone: (read) => read.includes(line),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (read, elapsedMs) =>
        new Error(
          `after ${elapsedMs}ms the settled question reads ${JSON.stringify(read)}, not ${JSON.stringify(line)}`,
        ),
    });
  },
);

/** The waiting question's chip for one option. */
const askOption = (world: KoluWorld, value: string): Locator =>
  world.page
    .locator(ASK)
    .last()
    .locator(`[data-testid="conductor-ask-option"][data-value="${value}"]`);

/** The waiting question's preview box. */
const askPreviewBox = (world: KoluWorld): Locator =>
  world.page
    .locator(ASK)
    .last()
    .locator('[data-testid="conductor-ask-preview"]');

When(
  "I pick {string} in the conductor's question",
  async function (this: KoluWorld, value: string) {
    await askOption(this, value).click();
  },
);

When(
  "I move keyboard focus to {string} in the conductor's question",
  async function (this: KoluWorld, value: string) {
    // Focus WITHOUT a press: what a person tabbing through the options is
    // looking at before they pick.
    await askOption(this, value).focus();
  },
);

Then(
  "the conductor's question should preview {string} as:",
  async function (this: KoluWorld, value: string, text: string) {
    // The text EXACTLY as the agent wrote it — leading spaces, aligned
    // columns, line breaks — read off the box's own text, not its layout.
    const box = askPreviewBox(this);
    await pollFor({
      observe: async () =>
        (await box.count()) === 0
          ? null
          : {
              value: await box.getAttribute("data-value"),
              text: await box.locator("pre").textContent(),
            },
      isDone: (read) => read?.value === value && read.text === text,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (read, elapsedMs) =>
        new Error(
          `after ${elapsedMs}ms the question previews ${JSON.stringify(read)}, not ${JSON.stringify({ value, text })}`,
        ),
    });
  },
);

Then(
  "the conductor's question should show no preview",
  async function (this: KoluWorld) {
    // The form must be ON SCREEN first, or "no box" is true of a card that
    // has not drawn yet.
    const ask = this.page.locator(ASK).last();
    await ask
      .locator('[data-testid="conductor-ask-option"]')
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await pollFor({
      observe: () => askPreviewBox(this).count(),
      isDone: (count) => count === 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (count, elapsedMs) =>
        new Error(
          `after ${elapsedMs}ms the question still shows ${count} preview box(es)`,
        ),
    });
  },
);

Then(
  "the Other box {string} should be drawn inside its question",
  async function (this: KoluWorld, key: string) {
    // Inside: the question's own "Other" box. Not a question of its own: no
    // free-text field of that key drawn beside the others.
    const ask = this.page.locator(ASK).last();
    await ask
      .locator(`[data-testid="conductor-ask-other"][data-field="${key}"]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.equal(
      await ask
        .locator(`[data-testid="conductor-ask-input"][data-field="${key}"]`)
        .count(),
      0,
      `"${key}" is drawn as a question of its own`,
    );
  },
);

Then(
  "the conductor's question should say {string}",
  async function (this: KoluWorld, sentence: string) {
    // The question's OWN sentence, on the waiting form: a form that leads
    // with a one-word header and a row of options has asked nothing.
    const said = this.page
      .locator(ASK)
      .last()
      .locator('[data-testid="conductor-ask-text"]');
    await waitForValue(
      "the waiting question's sentence",
      async () =>
        (await said.count()) === 0
          ? "(no sentence drawn)"
          : ((await said.first().textContent()) ?? "").trim(),
      sentence,
    );
  },
);

/** The description drawn inside one option of the waiting question. */
const askOptionDescription = (world: KoluWorld, value: string): Locator =>
  askOption(world, value).locator(
    '[data-testid="conductor-ask-option-description"]',
  );

Then(
  "the option {string} of the conductor's question should be described as {string}",
  async function (this: KoluWorld, value: string, description: string) {
    // ON THE OPTION, readable without hovering: the words are read off the
    // element the option draws them in, and that element has to be visible.
    const drawn = askOptionDescription(this, value);
    await waitForValue(
      `the description drawn on the option "${value}"`,
      async () =>
        (await drawn.count()) === 0 || !(await drawn.first().isVisible())
          ? "(no description drawn)"
          : ((await drawn.first().textContent()) ?? "").trim(),
      description,
    );
  },
);

Then(
  "the option {string} of the conductor's question should show no description",
  async function (this: KoluWorld, value: string) {
    // The option must be ON SCREEN first, or "no description" is true of a
    // form that has not drawn yet.
    await askOption(this, value).waitFor({
      state: "visible",
      timeout: POLL_TIMEOUT,
    });
    await waitForValue(
      `the descriptions drawn on the option "${value}"`,
      async () => String(await askOptionDescription(this, value).count()),
      "0",
    );
  },
);

Then(
  "the conductor's reply {string} should be drawn above its question, in the chat's visible area",
  async function (this: KoluWorld, text: string) {
    // WHAT A PERSON SEES WHILE THE FORM WAITS: the reply that explains the
    // question is the row above the form, and the chat has not scrolled it
    // out of view to show the form. Read off the boxes the browser laid out,
    // against the chat's own scrolling box.
    const reply = agentRowSaying(this, text);
    const ask = this.page.locator(ASK).last();
    await reply.waitFor({ state: "attached", timeout: POLL_TIMEOUT });
    await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const observe = async () => {
      const [row, form, chat] = await Promise.all([
        reply.boundingBox(),
        ask.boundingBox(),
        this.page.locator(TRANSCRIPT).boundingBox(),
      ]);
      if (row === null || form === null || chat === null) return null;
      return {
        above: row.y + row.height <= form.y + 0.5,
        inView:
          row.y >= chat.y - 0.5 &&
          row.y + row.height <= chat.y + chat.height + 0.5,
        row,
        form,
        chat,
      };
    };
    let rowsAtTimeout = "(not observed)";
    await pollFor({
      observe,
      isDone: (seen) => seen?.above === true && seen.inView,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        rowsAtTimeout = await this.page
          .locator(`${TRANSCRIPT} ${ROW}`)
          .evaluateAll((rows) =>
            rows
              .map((row) => row.getAttribute("data-row-kind") ?? "?")
              .join(", "),
          );
      },
      onTimeout: (seen, elapsedMs) =>
        new Error(
          `after ${elapsedMs}ms the reply is not above its question and in view: ${JSON.stringify(seen)}; the rows are ${rowsAtTimeout}`,
        ),
    });
  },
);

Then("the conductor pane should be visible", async function (this: KoluWorld) {
  await this.page
    .locator(PANE)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

Then(
  "the conductor pane should not be visible",
  async function (this: KoluWorld) {
    await this.page
      .locator(PANE)
      .waitFor({ state: "hidden", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the conductor pane should fill the workspace",
  async function (this: KoluWorld) {
    // CHAT ONLY, measured rather than asserted by the absence of a testid: the
    // pane spans the full width and runs from the chrome bar to the bottom of
    // the window. A dock column, a fleet list or a peek pane beside it would
    // take width from this box, and this step would say by how much.
    const pane = await this.page.locator(PANE).boundingBox();
    const bar = await this.page.locator(CHROME_BAR).boundingBox();
    const viewport = this.page.viewportSize();
    assert.ok(pane, "the conductor pane has no box");
    assert.ok(bar, "the chrome bar has no box");
    assert.ok(viewport, "the page has no viewport size");
    // HOW it is laid out, not only how big it came out: a pane that covers the
    // workspace does it by being taken out of the flow, so a box that came up
    // short says whether it is an overlay that was squeezed or an element that
    // is in the flow beside the canvas — two different bugs with one symptom.
    const laidOut = await this.page.locator(PANE).evaluate((el) => {
      const style = getComputedStyle(el);
      const parent = el.parentElement;
      return `position: ${style.position}, parent ${parent?.className ?? "(none)"} is ${parent === null ? "?" : Math.round(parent.getBoundingClientRect().width)}px wide`;
    });
    // A pixel of slack, because a fractional device-pixel ratio can land a
    // full-bleed box a hair off an integer viewport.
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1;
    assert.ok(
      near(pane.width, viewport.width),
      `the conductor pane is ${pane.width}px wide in a ${viewport.width}px window — something is beside it (${laidOut})`,
    );
    assert.ok(
      near(pane.y, bar.y + bar.height),
      `the conductor pane starts at y=${pane.y}, the chrome bar ends at y=${bar.y + bar.height} (${laidOut})`,
    );
    assert.ok(
      near(pane.y + pane.height, viewport.height),
      `the conductor pane ends at y=${pane.y + pane.height} in a ${viewport.height}px window (${laidOut})`,
    );
  },
);

Then("the conductor tab should be active", async function (this: KoluWorld) {
  await waitForValue(
    "conductor tab active attribute",
    async () =>
      (await this.page.locator(TAB).getAttribute("data-active")) ?? "absent",
    "",
  );
});

When("I note the active host tab", async function (this: KoluWorld) {
  const key = await this.page
    .locator(`${HOST_TAB}[data-active]`)
    .getAttribute("data-host");
  assert.ok(key, "no host tab is active");
  this.notedHostKey = key;
});

Then(
  "the active host tab should be the one I noted",
  async function (this: KoluWorld) {
    const noted = this.notedHostKey;
    assert.ok(noted, "no host tab was noted");
    await waitForValue(
      "active host tab after the round trip",
      async () =>
        (await this.page
          .locator(`${HOST_TAB}[data-active]`)
          .getAttribute("data-host")) ?? "absent",
      noted,
    );
  },
);

Then("no host tab should be the conductor", async function (this: KoluWorld) {
  // The conversation is NOT a host: it has no host key and no entry in the
  // host map, so it must appear nowhere the UI enumerates hosts — not as a
  // chip in the tab row, not as a row in the switcher the narrow layout
  // mounts, not inside the host strip at all.
  const hosts = await this.page
    .locator(HOST_TAB)
    .evaluateAll((all) =>
      all.map(
        (chip) =>
          `${chip.getAttribute("data-host")}=${(chip.textContent ?? "").replace(/\s+/g, " ").trim()}`,
      ),
    );
  assert.ok(hosts.length > 0, "the host tab row is empty");
  for (const host of hosts) {
    assert.ok(!/conductor/i.test(host), `a host tab is the conductor: ${host}`);
  }
  // The entry lives BESIDE the strip, never inside it — the one structural
  // fact a hue or a label change cannot quietly undo.
  assert.equal(
    await this.page
      .locator(`[data-testid="host-selector-strip"] ${TAB}`)
      .count(),
    0,
    "the conductor entry is mounted inside the host selector strip",
  );
  for (const prefix of ["host-select", "host-dropdown-switcher"]) {
    const options = await this.page
      .locator(`[data-testid="${prefix}"]`)
      .evaluateAll((all) =>
        all.map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()),
      );
    for (const option of options) {
      assert.ok(
        !/conductor/i.test(option),
        `${prefix} offers the conductor as a host: ${option}`,
      );
    }
  }
});

/** How many host tabs are drawn as the CURRENT one — the lit class and the
 *  `aria-selected` a tab list reads out — across both layouts the strip can
 *  mount (the chip row, and the narrow range's one-tab switcher). The two must
 *  agree, so both are counted and the step fails if they do not. The strip's
 *  hidden measuring twins are `visibility: hidden`, which the visibility check
 *  is told to honour. */
async function currentHostTabs(world: KoluWorld): Promise<number> {
  // One query per fact, each its own browser-side evaluation: a NAMED helper
  // inside the callback is rewritten by the step loader into a `__name` call
  // the page has never heard of.
  const shown = (selector: string) =>
    world.page
      .locator(`[data-testid="host-selector-strip"] ${selector}`)
      .evaluateAll(
        (all) =>
          all.filter((el) => el.checkVisibility({ visibilityProperty: true }))
            .length,
      );
  const counts = {
    lit: await shown(".host-tab-active"),
    selected: await shown('[role="tab"][aria-selected="true"]'),
  };
  assert.ok(
    counts.lit === counts.selected,
    `host tabs disagree about which is current: ${JSON.stringify(counts)}`,
  );
  return counts.lit;
}

Then("no host tab should look current", async function (this: KoluWorld) {
  await waitForValue(
    "host tabs drawn as current",
    async () => String(await currentHostTabs(this)),
    "0",
  );
});

Then(
  "exactly one host tab should look current",
  async function (this: KoluWorld) {
    await waitForValue(
      "host tabs drawn as current",
      async () => String(await currentHostTabs(this)),
      "1",
    );
  },
);

Then(
  "the conductor tab should come first in the tab row",
  async function (this: KoluWorld) {
    // By where it is DRAWN, not by markup order: the claim a person checks is
    // that the tab sits before the hosts, on the same floor as them.
    const tab = await this.page.locator(TAB).boundingBox();
    const first = await this.page.locator(HOST_TAB).first().boundingBox();
    assert.ok(tab !== null && first !== null, "a tab is not on screen");
    assert.ok(
      tab.x + tab.width <= first.x,
      `the conductor tab ends at x=${tab.x + tab.width}, after the first host tab starts at x=${first.x}`,
    );
    assert.ok(
      Math.abs(tab.y + tab.height - (first.y + first.height)) <= 1,
      `the conductor tab's floor (y=${tab.y + tab.height}) is not the host tabs' (y=${first.y + first.height})`,
    );
  },
);

/** The chrome-bar controls that describe a HOST's canvas. */
const HOST_VIEW_CONTROLS = ["mode-control", "dock-toggle", "inspector-toggle"];

async function shownHostViewControls(world: KoluWorld): Promise<string[]> {
  const shown: string[] = [];
  for (const id of HOST_VIEW_CONTROLS) {
    if (
      await world.page
        .locator(`${CHROME_BAR} [data-testid="${id}"]`)
        .isVisible()
    )
      shown.push(id);
  }
  return shown;
}

Then(
  "the host view controls should be shown",
  async function (this: KoluWorld) {
    await waitForValue(
      "host view controls shown",
      async () => (await shownHostViewControls(this)).join(","),
      HOST_VIEW_CONTROLS.join(","),
    );
  },
);

Then(
  "the host view controls should not be shown",
  async function (this: KoluWorld) {
    await waitForValue(
      "host view controls shown",
      async () => (await shownHostViewControls(this)).join(","),
      "",
    );
  },
);

Then(
  "the conductor tab should show a badge of {int}",
  async function (this: KoluWorld, count: number) {
    await waitForValue(
      "conductor badge",
      async () => (await this.page.locator(BADGE).textContent()) ?? "absent",
      String(count),
    );
  },
);

Then(
  "the conductor tab should show no badge",
  async function (this: KoluWorld) {
    // ABSENT, not "0": a badge element that renders an empty count cannot be
    // told from one that renders the wrong one.
    await waitForCount(this, BADGE, 0);
  },
);

/** The badge's COLOUR, read as the fact that drives it (`data-asking`) and
 *  never as a class name: what the tab promises is "this is the needs-you
 *  badge", and pinning a utility class would pin the paint instead — a
 *  rename of the token would fail here while the product was fine, and a
 *  badge that stopped turning violet would pass. */
Then(
  "the conductor tab badge should be the needs-you one",
  async function (this: KoluWorld) {
    await waitForValue(
      "conductor badge data-asking",
      async () =>
        (await this.page.locator(BADGE).getAttribute("data-asking")) ??
        "absent",
      "",
    );
  },
);

Then(
  "the conductor tab badge should not be the needs-you one",
  async function (this: KoluWorld) {
    await waitForValue(
      "conductor badge data-asking",
      async () =>
        (await this.page.locator(BADGE).getAttribute("data-asking")) ??
        "absent",
      "absent",
    );
  },
);

Then(
  "the conductor transcript should show a row of kind {string} saying {string}",
  async function (this: KoluWorld, kind: string, text: string) {
    // PRESENCE, not a count: a turn can repeat a sentence within one
    // conversation (a retry, a queued prompt answered twice), so a scenario
    // asserting "exactly one agent row ever said this" would be asserting
    // something about the shape of the turn rather than about the answer.
    await waitForAtLeastOne(
      this,
      `${TRANSCRIPT} ${ROW}[data-row-kind="${kind}"]:has-text(${JSON.stringify(text)})`,
    );
  },
);

/** The latest agent row whose text includes `text`. */
const agentRowSaying = (world: KoluWorld, text: string) =>
  world.page
    .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
    .filter({ hasText: text })
    .last();

Then(
  "the conductor agent row saying {string} should show a painted diagram",
  async function (this: KoluWorld, text: string) {
    await waitForPaintedDiagram(
      agentRowSaying(this, text),
      `the agent row saying "${text}"`,
    );
  },
);

Then(
  "the conductor agent row saying {string} should show no diagram error",
  async function (this: KoluWorld, text: string) {
    await expectNoDiagramError(
      agentRowSaying(this, text),
      `the agent row saying "${text}"`,
    );
  },
);

// The fold is a DOM pass over the prose, and a diagram landing rewrites that
// DOM with the text unchanged — so a fold re-applied only on new text would be
// silently gone here, every item on show and no control offering the rest.
Then(
  "the conductor agent row saying {string} should still fold its long list",
  async function (this: KoluWorld, text: string) {
    const row = agentRowSaying(this, text);
    const fold = await row.evaluate((el) => ({
      control: el
        .querySelector('[data-testid="conductor-prose-more"]')
        ?.getAttribute("aria-expanded"),
      hidden: el.querySelectorAll("li[hidden]").length,
    }));
    assert.deepStrictEqual(
      fold,
      { control: "false", hidden: 3 },
      `the six-item list is not folded: ${JSON.stringify(fold)}`,
    );
  },
);

// ── A table in an answer ──
//
// Every write of a reply's prose is seen: a MutationObserver's callback runs
// after each task that changed the DOM, and each streamed piece is drawn in
// a task of its own. What it records is a paragraph or heading in an agent
// row holding a pipe — a table's lines shown as text, the way they read
// before the delimiter row makes them a table.

/** Where the watch keeps what it saw, on the page's own window. */
type TableWatch = { tableAsText: string[] };

When(
  "I watch the conductor's replies for a table shown as text",
  async function (this: KoluWorld) {
    await this.page.evaluate((prose) => {
      const seen: string[] = [];
      (window as unknown as TableWatch).tableAsText = seen;
      new MutationObserver(() => {
        for (const el of document.querySelectorAll(prose)) {
          const text = el.textContent ?? "";
          if (text.includes("|"))
            seen.push(`${el.tagName.toLowerCase()}: ${text}`);
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }, `${TRANSCRIPT} ${ROW}[data-row-kind="agent"] :is(p, h1, h2, h3, h4, h5, h6)`);
  },
);

Then(
  "the conductor's replies should never have shown a table as text",
  async function (this: KoluWorld) {
    const seen = await this.page.evaluate(
      () => (window as unknown as TableWatch).tableAsText,
    );
    assert.deepStrictEqual(seen, [], "a reply showed a table's lines as text");
  },
);

Then(
  "the conductor agent row saying {string} should show a table aligned {string}",
  async function (this: KoluWorld, text: string, aligned: string) {
    // Every row, header included, carries its column's alignment, and the
    // cell is laid out that way — a cell that lost it would read out of line
    // with the header above it. A column with none set says "none", and
    // reads from the start, its header too, so a header over a column wider
    // than the chat is never centred out of view.
    const table = await agentRowSaying(this, text).evaluate((el) => {
      const rows = Array.from(el.querySelectorAll("table tr"), (tr) =>
        Array.from(tr.querySelectorAll("th, td"), (cell) => {
          const align = cell.getAttribute("align");
          const want = align ?? "start";
          const laid = getComputedStyle(cell).textAlign;
          return laid === want ? (align ?? "none") : `${want} laid out ${laid}`;
        }).join(" "),
      );
      return { rows: rows.length, aligns: [...new Set(rows)] };
    });
    assert.deepStrictEqual(
      table,
      { rows: 3, aligns: [aligned] },
      `the table is not aligned "${aligned}" in every row`,
    );
  },
);

Then(
  "the conductor agent row saying {string} should keep the formatting in its table cells",
  async function (this: KoluWorld, text: string) {
    const marks = await agentRowSaying(this, text).evaluate((el) =>
      Array.from(el.querySelectorAll("td :is(code, strong, em, a)"), (mark) =>
        mark.tagName.toLowerCase(),
      ),
    );
    assert.deepStrictEqual(
      marks,
      ["code", "strong", "code", "em", "a"],
      "the table's cells lost their inline formatting",
    );
  },
);

Then(
  "the conductor agent row saying {string} should scroll its table sideways inside the chat",
  async function (this: KoluWorld, text: string) {
    const fit = await agentRowSaying(this, text).evaluate((row) => {
      const table = row.querySelector("table");
      const transcript = row.closest('[data-testid="conductor-transcript"]');
      if (table === null || transcript === null) return null;
      return {
        tableScrolls: table.scrollWidth > table.clientWidth,
        tableInsideRow:
          table.getBoundingClientRect().right <=
          row.getBoundingClientRect().right + 0.5,
        chatScrolls: transcript.scrollWidth > transcript.clientWidth,
      };
    });
    assert.deepStrictEqual(
      fit,
      { tableScrolls: true, tableInsideRow: true, chatScrolls: false },
      "the wide table does not scroll inside the chat",
    );
  },
);

Then(
  "the conductor transcript should show a {string} tool card",
  async function (this: KoluWorld, toolKind: string) {
    await waitForAtLeastOne(this, `${TOOL_CARD}[data-tool-kind="${toolKind}"]`);
  },
);

Then(
  "that tool card should name the terminal {string}",
  async function (this: KoluWorld, name: string) {
    await waitForAtLeastOne(
      this,
      `${TOOL_CARD}:has-text(${JSON.stringify(name)})`,
    );
  },
);

Then(
  "that tool card should name the host {string}",
  async function (this: KoluWorld, host: string) {
    // The card's own host mark, not the card's text: the terminal's name, its
    // cwd and the folded JSON all pass a text match, and the point of this
    // assertion is the column that says WHICH MACHINE.
    await waitForValue(
      "the create card's host mark",
      async () =>
        (
          await this.page
            .locator(`${TOOL_CARD}[data-tool-kind="create"]`)
            .last()
            .locator('[data-testid="conductor-tool-host"]')
            .textContent()
        )?.trim() ?? "absent",
      host,
    );
  },
);

Then(
  "that tool card should offer to open its tile",
  async function (this: KoluWorld) {
    await waitForAtLeastOne(
      this,
      `${TOOL_CARD} [data-testid="conductor-tool-open-tile"]`,
    );
  },
);

When("I open that tool card's tile", async function (this: KoluWorld) {
  await this.page
    .locator(`${TOOL_CARD}[data-tool-kind="create"]`)
    .last()
    .locator('[data-testid="conductor-tool-open-tile"]')
    .click();
});

Then(
  "the adopted terminal should be the focused tile",
  async function (this: KoluWorld) {
    const adopted = this.adoptedTerminalId;
    assert.ok(adopted, "no terminal was adopted in this scenario");
    await waitForValue(
      "the active canvas tile after opening the card's tile",
      async () =>
        (await this.page
          .locator(`${CANVAS_TILE}[data-active]`)
          .getAttribute("data-terminal-id")) ?? "absent",
      adopted,
    );
  },
);

When(
  "I paste an image into the conductor composer",
  async function (this: KoluWorld) {
    // Keep what the browser says from here on. A send that is refused before a
    // row exists leaves nothing in the transcript to read, and the console is
    // where the refusal's own sentence turns up — so the assertion downstream
    // can say WHY nothing was minted rather than only that nothing was.
    const said: string[] = [];
    this.conductorConsole = said;
    this.page.on("console", (message) => {
      said.push(`${message.type()}: ${message.text()}`);
    });

    const input = this.page.locator(INPUT);
    await input.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await input.click();
    // A REAL clipboard image, written with the page's own permissions, so the
    // paste the composer handles is a browser paste carrying a `File` — the
    // same event a person's ⌘V produces. Only clipboard-write is needed: the
    // paste event hands the data over without a read.
    await this.page.evaluate(async () => {
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("OffscreenCanvas getContext('2d') unavailable");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 1, 1);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      await navigator.clipboard.write([
        new ClipboardItem({ [blob.type]: blob }),
      ]);
    });
    await this.page.keyboard.press(`${MOD_KEY}+v`);
  },
);

Then(
  "the conductor composer should show a settled attachment chip",
  async function (this: KoluWorld) {
    // SETTLED, not merely present: `data-uploading` comes off only when the
    // bytes are on kolu-server under this attachment's own id. A chip that
    // looks ready with nothing behind it is the failure this waits past.
    await waitForAtLeastOne(this, `${CHIP_ATTACHMENT}:not([data-uploading])`);
  },
);

Then(
  "the conductor transcript should show a user row carrying an image attachment",
  async function (this: KoluWorld) {
    const want = `${TRANSCRIPT} ${ROW}[data-row-kind="user"] ${ROW_ATTACHMENT}[data-mime="image/png"]`;
    let rows = "(not observed)";
    // Toasts are ACCUMULATED, not snapshotted. A refusal's toast lives about
    // four seconds and the deadline here is twenty, so the last tick's reading
    // would be an empty screen in exactly the failure this message exists to
    // explain — "no toast" has to mean no toast ever, not none at the end.
    const toasts = new Set<string>();
    await pollFor({
      observe: () => this.page.locator(want).count(),
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        rows = await transcriptInventory(this);
        for (const said of await toastInventory(this)) toasts.add(said);
      },
      onTimeout: (_last, elapsedMs) =>
        new Error(
          `no user row carried an image after ${elapsedMs}ms.\n` +
            `  transcript: ${rows}\n` +
            `  toasts: ${toasts.size === 0 ? "(none, ever)" : [...toasts].join(" | ")}\n` +
            `  console: ${(this.conductorConsole ?? []).slice(-20).join("\n            ") || "(nothing)"}`,
        ),
    });
  },
);

Then(
  "the conductor status should read {string}",
  async function (this: KoluWorld, phase: string) {
    // The phase word on the ONE status line above the composer — the header's
    // chip that used to carry it is gone, so the state lives in one place.
    await waitForValue(
      "the conductor status line's phase",
      async () => (await this.page.locator(PHASE).textContent())?.trim() ?? "",
      phase,
    );
  },
);

Then("the conductor should be asking", async function (this: KoluWorld) {
  await waitForValue(
    "conductor phase",
    async () =>
      (await this.page.locator(PANE).getAttribute("data-phase")) ?? "absent",
    "asking",
  );
});

Then("the conductor should not be asking", async function (this: KoluWorld) {
  await pollFor({
    observe: async () =>
      (await this.page.locator(PANE).getAttribute("data-phase")) ?? "absent",
    isDone: (phase) => phase !== "asking",
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (last, elapsedMs) =>
      new Error(
        `conductor phase stayed ${JSON.stringify(last)} after ${elapsedMs}ms`,
      ),
  });
});

Then(
  "the conductor transcript should mark a user row {string}",
  async function (this: KoluWorld, mark: string) {
    let inventoryAtTimeout = "(not observed)";
    // On timeout, quote what the transcript ACTUALLY holds — the row kinds and
    // the marks that are there. "No row was marked refused" names a symptom;
    // "the rows are user, notice and nothing is marked" names the cause.
    await pollFor({
      observe: () =>
        this.page.locator(`${USER_MARK}[data-mark="${mark}"]`).count(),
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, elapsedMs) =>
        new Error(
          `no user row was marked ${JSON.stringify(mark)} after ${elapsedMs}ms; the transcript holds: ${inventoryAtTimeout}`,
        ),
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
    });
  },
);

Then(
  "the conductor transcript should mark no user row {string}",
  async function (this: KoluWorld, mark: string) {
    await waitForCount(this, `${USER_MARK}[data-mark="${mark}"]`, 0);
  },
);

Then(
  "the conductor roster should show {string} as connected",
  async function (this: KoluWorld, server: string) {
    // THE WHOLE FEATURE IN ONE ASSERTION. The conductor's hands are kolu's
    // own MCP server — the FLEET face now, every terminal on every host — and
    // the only way to know the agent actually has hold of them is the agent's
    // own word about it, which arrives at the START OF A TURN, so this must
    // follow one and never a bare bring-up. Before anything has been said the
    // row reads `handed`, which is the honest "kolu gave this over and nobody
    // has reported either way", and a conductor that silently fell back to
    // running shell commands itself would sit at exactly that.
    //
    // THE ROSTER IS IN THE `⋯` NOW, not a strip above every conversation, so
    // this opens the menu the way a person asking the question does. The
    // panel is portalled and stays up while the poll runs; the second press
    // puts it away so the scenario's next step meets the conversation and not
    // a panel over it.
    const row = `${MENU_PANEL} [data-testid="conductor-server"][data-server="${server}"]`;
    await this.page.locator(MENU).click();
    await this.page
      .locator(MENU_PANEL)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await waitForValue(
      `${row} standing`,
      async () =>
        (await this.page.locator(row).getAttribute("data-standing")) ??
        "absent",
      "connected",
    );
    await this.page.locator(MENU).click();
    await waitForCount(this, MENU_PANEL, 0);
  },
);

/** The folded body of a generic card — the `<pre>` the minified payload lands
 *  in. It is inside a `<details>`, so it has no layout at all until somebody
 *  opens it: a measurement taken while it is shut measures `display: none`
 *  and would pass against the very bug this file is here to catch. */
const TOOL_DETAIL = '[data-testid="conductor-tool-detail"]';

/** Every box from the payload up to the document, with its own width beside
 *  the width of what is inside it. A box whose `scrollWidth` exceeds its
 *  `clientWidth` is one that failed to contain its content; the FIRST such box
 *  walking up is the link that let the line out, and every box above it is a
 *  consequence. Reported on pass as well as on failure — the numbers are the
 *  evidence, not the verdict. */
async function widthChain(world: KoluWorld): Promise<string> {
  return await world.page
    .locator(TOOL_DETAIL)
    .last()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      const rows: string[] = [
        `payload: ${el.textContent?.length ?? 0} chars, white-space=${style.whiteSpace} overflow-wrap=${style.overflowWrap} overflow-x=${style.overflowX}`,
      ];
      for (
        let node: HTMLElement | null = el;
        node !== null;
        node = node.parentElement
      ) {
        const id = node.dataset.testid ?? node.tagName.toLowerCase();
        rows.push(
          `${id}: client=${node.clientWidth} scroll=${node.scrollWidth} offset=${node.offsetWidth}`,
        );
      }
      return rows.join("\n");
    });
}

When(
  "I open that tool card's folded payload",
  async function (this: KoluWorld) {
    const card = this.page.locator(TOOL_CARD).last();
    // A settled call sits in its turn's Details: open that first, the way a
    // reader does, so the card is measured where they meet it — in the fold.
    const fold = this.page.locator(FOLD).filter({ has: card });
    if ((await fold.count()) > 0) await fold.locator("> summary").click();
    await card.locator("summary").last().click();
    await this.page
      .locator(TOOL_DETAIL)
      .last()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "that tool card's payload should hold {string} and then {string}",
  async function (this: KoluWorld, asked: string, answered: string) {
    const body =
      (await this.page.locator(TOOL_DETAIL).last().textContent()) ?? "";
    const at = body.indexOf(asked);
    assert.ok(at >= 0, `the payload does not hold ${asked}:\n${body}`);
    assert.ok(
      body.indexOf(answered, at + asked.length) > at,
      `the payload does not hold ${answered} after ${asked}:\n${body}`,
    );
  },
);

Then(
  "that tool card should keep the payload inside it",
  async function (this: KoluWorld) {
    const chain = await widthChain(this);
    this.log(`width chain (payload → document):\n${chain}`);
    const box = await this.page
      .locator(TOOL_CARD)
      .last()
      .evaluate((el) => {
        const column = el.parentElement?.parentElement ?? null;
        return {
          client: el.clientWidth,
          scroll: el.scrollWidth,
          offset: el.offsetWidth,
          column: column === null ? -1 : column.clientWidth,
        };
      });
    // A pixel of slack for sub-pixel rounding on a fractional device ratio;
    // the bug this guards is thousands of pixels wide, not one.
    assert.ok(
      box.scroll <= box.client + 1,
      `the card's content is ${box.scroll}px wide inside a ${box.client}px card — the payload escaped it\n${chain}`,
    );
    // AND the card itself did not simply GROW to hold the line: a card as wide
    // as its payload contains it perfectly and still pushes the transcript,
    // the pane and the document — the failure the assertion above cannot see.
    assert.ok(
      box.column > 0 && box.offset <= box.column + 1,
      `the card is ${box.offset}px wide in a ${box.column}px transcript — the payload widened the card itself\n${chain}`,
    );
  },
);

Then(
  "that tool card's payload should be readable without scrolling sideways",
  async function (this: KoluWorld) {
    // CONTAINED IS NOT ENOUGH. A block with `overflow-x: auto` holds a 5 KB
    // unbroken line perfectly — 25 000 px of it, reachable only by dragging a
    // scrollbar inside a 970 px card — and a block with `overflow: hidden`
    // simply CUTS it, which loses what the agent read. Both pass the
    // containment assertions above and neither is a readable payload, so this
    // pins the third thing: the line WRAPPED, so every character is on screen.
    const blocks = await this.page
      .locator(`${TOOL_CARD} pre`)
      .evaluateAll((all) =>
        all.map((el) => ({
          id: (el as HTMLElement).dataset.testid ?? "progress",
          client: el.clientWidth,
          scroll: el.scrollWidth,
        })),
      );
    assert.ok(blocks.length > 0, "the card has no payload block at all");
    for (const block of blocks) {
      assert.ok(
        block.scroll <= block.client + 1,
        `${block.id} is ${block.scroll}px wide inside a ${block.client}px block — it did not wrap, so it is readable only by scrolling the block sideways (or, with a hidden overflow, not at all)`,
      );
    }
  },
);

/** WHAT IS STICKING OUT, by name. A document that scrolls sideways says only
 *  that something does; the fix needs the element, so this walks every box and
 *  reports the ones whose right edge is past the window — innermost first,
 *  which is where the line actually escaped. */
async function pastTheWindow(world: KoluWorld): Promise<string> {
  return await world.page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const right = el.getBoundingClientRect().right;
      if (right <= width + 1) continue;
      const id = el.dataset.testid ?? el.tagName.toLowerCase();
      out.push(
        `${id} (${(el.getAttribute("class") ?? "").slice(0, 80)}): right=${Math.round(right)} offset=${el.offsetWidth}`,
      );
    }
    return out.length === 0
      ? "(nothing)"
      : out.reverse().slice(0, 12).join("\n");
  });
}

Then(
  "the page should be no wider than the window",
  async function (this: KoluWorld) {
    const doc = await this.page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    this.log(`past the window (${doc.scroll} vs ${doc.client})`);
    assert.equal(
      doc.scroll,
      doc.client,
      `the document scrolls to ${doc.scroll}px in a ${doc.client}px window — something inside the pane is pushing it wider\n${await pastTheWindow(this)}\n${await widthChain(this)}`,
    );
  },
);

/** THE CHROME BAR'S OWN ARITHMETIC, measured. The row is a flex line whose
 *  only shrinkable member is the host strip; everything else — the identity
 *  rail, the `◆ Conductor alpha` tab ahead of the strip, the control cluster —
 *  is `shrink-0`. So two facts matter and this step pins both: the row FITS the
 *  window, and the strip's own measured width (the budget `computeVisibleHosts`
 *  folds tabs against) is exactly what is LEFT once the others have taken
 *  theirs. The second is the premise the fold rests on — a member that stopped
 *  being counted would make the strip claim room it does not have and the
 *  tabs would run into it instead of folding. */
Then("the chrome bar should fit the window", async function (this: KoluWorld) {
  const bar = await this.page.locator(CHROME_BAR).evaluate((el) => {
    const style = getComputedStyle(el);
    const kids = [...el.children].map((child) => child as HTMLElement);
    return {
      client: el.clientWidth,
      scroll: el.scrollWidth,
      // The row's own geometry, read off the element rather than copied
      // from the markup: padding and the flex gap are what separate the
      // members, and a step that assumed them would pass through a restyle.
      chrome:
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight) +
        Number.parseFloat(style.columnGap) * (kids.length - 1),
      parts: kids.map((kid) => ({
        id:
          kid.dataset.testid ??
          (kid.querySelector("[data-testid]") as HTMLElement | null)?.dataset
            .testid ??
          kid.tagName.toLowerCase(),
        width: kid.getBoundingClientRect().width,
      })),
    };
  });
  const seated = bar.parts.reduce((sum, part) => sum + part.width, 0);
  const report = `chrome bar: client=${bar.client} scroll=${bar.scroll} chrome=${bar.chrome} parts=${bar.parts
    .map((part) => `${part.id}=${Math.round(part.width)}`)
    .join(" ")}`;
  // A host tab's own rendered width, logged beside the budget: it is the
  // number the fold arithmetic is fed, and the one a unit test asserting the
  // five-host fold has to use if it is to mean anything.
  const chip = await this.page
    .locator(HOST_TAB)
    .first()
    .evaluate((el) => Math.round(el.getBoundingClientRect().width))
    .catch(() => -1);
  this.log(`${report} chip=${chip}`);
  assert.ok(
    bar.scroll <= bar.client + 1,
    `the chrome bar's content is ${bar.scroll}px wide in a ${bar.client}px row — ${report}`,
  );
  assert.ok(
    Math.abs(seated + bar.chrome - bar.client) <= 1,
    `the chrome bar's members and its own padding come to ${Math.round(seated + bar.chrome)}px in a ${bar.client}px row — the host strip's budget is not the row's leftover, so the tab fold is computing against room something else is using\n${report}`,
  );
});

/** The terminal's own pill, reused by the conversation: "you are not
 *  following, here is the way back". Scoped under the pane — the same testid
 *  belongs to the scrollback's copy on a host tab. */
const TO_BOTTOM = `${PANE} [data-testid="scroll-to-bottom"]`;

/** The client's own `FOLLOW_SLACK_PX`, which is the number the rule under test
 *  uses. A transcript within a couple of lines of the end IS following; the
 *  failure this file is about leaves it hundreds of pixels short. */
const FOLLOW_SLACK_PX = 48;

/** How far the transcript's last pixel is below the bottom of its view. Zero
 *  (or a line or two) means it is following the conversation. */
async function transcriptGap(world: KoluWorld): Promise<number> {
  return await world.page
    .locator(TRANSCRIPT)
    .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
}

Then(
  "the conductor transcript should be scrolled to the bottom",
  async function (this: KoluWorld) {
    await pollFor({
      observe: () => transcriptGap(this),
      isDone: (gap) => gap <= FOLLOW_SLACK_PX + 1,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `the transcript is ${last}px below its view after ${elapsedMs}ms — it stopped following the conversation, so the agent is talking off the bottom of the pane`,
        ),
    });
  },
);

When("I scroll the conductor transcript up", async function (this: KoluWorld) {
  const transcript = this.page.locator(TRANSCRIPT);
  const box = await transcript.boundingBox();
  assert.ok(box !== null, "the transcript has no box to scroll over");
  const scrollTop = () => transcript.evaluate((el) => el.scrollTop);
  const from = await scrollTop();
  // A REAL WHEEL over the column, not an assignment to `scrollTop`: the
  // client reads the notch itself (to decide intent before the browser has
  // moved anything), and a scripted scroll would skip that half.
  await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await this.page.mouse.wheel(0, -600);
  // Chromium animates the notch, so the view has not arrived when `wheel`
  // resolves. Wait for THIS notch to land: the view is above where it was,
  // has stopped moving, and is off the end. "Off the end" alone is not enough
  // — a view already short of its end satisfies it before the notch moves
  // anything, and the next step then reads the notch landing as the view
  // moving on its own.
  let previous = from;
  await pollFor({
    observe: async () => {
      const top = await scrollTop();
      const still = top === previous;
      previous = top;
      return { top, still, gap: await transcriptGap(this) };
    },
    isDone: ({ top, still, gap }) =>
      top < from && still && gap > FOLLOW_SLACK_PX + 1,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (last, elapsedMs) =>
      new Error(
        `the wheel left the transcript at ${last?.top} (from ${from}, ${last?.gap}px from its end) after ${elapsedMs}ms — it never came to rest above where it was`,
      ),
  });
});

Then(
  "the conductor transcript should stay where the reader left it",
  async function (this: KoluWorld) {
    const top = async () =>
      await this.page.locator(TRANSCRIPT).evaluate((el) => el.scrollTop);
    const before = await top();
    const settled = Promise.withResolvers<void>();
    setTimeout(settled.resolve, 750);
    await settled.promise;
    const after = await top();
    assert.equal(
      after,
      before,
      `the transcript moved from ${before} to ${after} on its own — a reader who scrolled up to read something was dragged back`,
    );
  },
);

/** WHERE THE CHAT WAS, before the works side is touched — the numbers a pick
 *  and an unpick must leave exactly alone. */
Then(
  "I note where the conductor transcript is scrolled",
  async function (this: KoluWorld) {
    // Chromium ANIMATES a wheel notch: the two steps above can both return
    // while the view is still gliding. Note where it actually came to rest,
    // not where it happened to be when the last event was dispatched.
    const settled = Promise.withResolvers<void>();
    setTimeout(settled.resolve, 750);
    await settled.promise;
    this.notedTranscriptTop = await this.page
      .locator(TRANSCRIPT)
      .evaluate((el) => el.scrollTop);
    assert.ok(
      this.notedTranscriptTop > 0,
      "the transcript is at the top — the scenario asked for a place in the middle of a long conversation, and a note of 0 cannot fail later",
    );
  },
);

Then(
  "the conductor transcript should be scrolled where I noted",
  async function (this: KoluWorld) {
    const noted = this.notedTranscriptTop;
    assert.ok(noted !== undefined, "no scroll position was noted first");
    // Give any settled layout a beat to land — a pick on the works side must
    // not move the chat at any point, including the frame after it.
    const settled = Promise.withResolvers<void>();
    setTimeout(settled.resolve, 750);
    await settled.promise;
    const now = await this.page
      .locator(TRANSCRIPT)
      .evaluate((el) => el.scrollTop);
    assert.ok(
      Math.abs(now - noted) <= 2,
      `the transcript moved from ${noted} to ${now} when a work was picked on the works side — the works and the chat are separate things`,
    );
  },
);

Then(
  "the conductor should offer the way back to the bottom",
  async function (this: KoluWorld) {
    await this.page
      .locator(TO_BOTTOM)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the conductor should not offer the way back to the bottom",
  async function (this: KoluWorld) {
    await waitForCount(this, TO_BOTTOM, 0);
  },
);

When("I take the way back to the bottom", async function (this: KoluWorld) {
  await this.page.locator(TO_BOTTOM).click();
});

// ── Look: the agent line on a create card ──

/** The newest create card's agent line — the status, the toggle and the tail
 *  all live under it. */
const LOOK = `${TOOL_CARD}[data-tool-kind="create"] [data-testid="conductor-look"]`;

Then(
  "that tool card should say how its terminal is doing",
  async function (this: KoluWorld) {
    // `here` is the roster's own word: the terminal was found in the host's
    // mirrored list, with its record — which is what the status line reads.
    await waitForValue(
      "the agent line's standing",
      async () =>
        (await this.page.locator(LOOK).last().getAttribute("data-standing")) ??
        "absent",
      "here",
    );
    const status =
      (await this.page
        .locator(LOOK)
        .last()
        .locator('[data-testid="conductor-look-status"]')
        .textContent()) ?? "";
    assert.ok(
      status.trim() !== "",
      "the agent line says nothing about its terminal",
    );
  },
);

When("I look at that tool card's terminal", async function (this: KoluWorld) {
  await this.page
    .locator(LOOK)
    .last()
    .locator('[data-testid="conductor-look-toggle"]')
    .click();
});

Then(
  "the look should show {string}",
  async function (this: KoluWorld, text: string) {
    // What the tail ACTUALLY says on timeout — "reading the screen…", a
    // failed read's sentence, or lines without the marker are three different
    // bugs, and a bare "nothing matched" names none of them.
    await pollFor({
      observe: async () =>
        (await readBufferText(this.page, '[data-testid="peek-screen"]'))
          .replace(/\s+/g, " ")
          .trim(),
      isDone: (seen) => seen.includes(text),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `the peek never showed ${JSON.stringify(text)}; after ${elapsedMs}ms it said ${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "that tool card should say its terminal is gone",
  async function (this: KoluWorld) {
    await waitForValue(
      "the agent line's status",
      async () =>
        (
          await this.page
            .locator(LOOK)
            .last()
            .locator('[data-testid="conductor-look-status"]')
            .textContent()
        )?.trim() ?? "absent",
      "terminal gone",
    );
    // Nothing to look at: the toggle, and with it every read, is gone too.
    await waitForCount(
      this,
      `${LOOK} [data-testid="conductor-look-toggle"]`,
      0,
    );
  },
);

// ── The Details fold ──

const FOLD = `${TRANSCRIPT} [data-testid="conductor-fold"]`;

/** How many of the matches are actually on screen — a closed `<details>`
 *  keeps its rows in the DOM, so a count alone cannot tell folded from shown. */
async function visibleCount(
  world: KoluWorld,
  selector: string,
): Promise<number> {
  return world.page
    .locator(selector)
    .evaluateAll((all) => all.filter((el) => el.checkVisibility()).length);
}

Then(
  "the conductor transcript should fold {int} tool calls into one closed Details",
  async function (this: KoluWorld, count: number) {
    // Waited for, not read once: the fold grows as calls settle, so it can be
    // on screen at a smaller count first.
    await waitForCount(this, FOLD, 1);
    const fold = this.page.locator(FOLD);
    await waitForValue(
      "the Details fold's count",
      async () => (await fold.getAttribute("data-count")) ?? "absent",
      String(count),
    );
    assert.strictEqual(
      await fold.evaluate((el) => (el as HTMLDetailsElement).open),
      false,
      "the Details fold should start closed",
    );
    assert.strictEqual(await visibleCount(this, `${FOLD} ${TOOL_CARD}`), 0);
  },
);

/** The card status each phrase names — a failure is news, a running call keeps
 *  its clock in view; neither is ever folded away. */
const IN_FLOW_STATUS: Record<string, string> = {
  failed: "failed",
  running: "in_progress",
};

Then(
  "the {word} tool call should stay in the flow",
  async function (this: KoluWorld, which: string) {
    const status = IN_FLOW_STATUS[which];
    assert.ok(status !== undefined, `no tool-call status is named "${which}"`);
    // A row of the transcript that is NOT inside the Details fold: a reader
    // must not have to open anything to see it. Asked by ancestry, not by
    // being a direct child — the transcript wraps each item to fold a turn.
    await waitForValue(
      `${which} tool cards outside the fold`,
      async () =>
        String(
          await visibleCount(
            this,
            `${TRANSCRIPT} ${ROW} ${TOOL_CARD}[data-status="${status}"]:not(${FOLD} *)`,
          ),
        ),
      "1",
    );
  },
);

When("I open the Details fold", async function (this: KoluWorld) {
  await this.page.locator(`${FOLD} > summary`).click();
});

Then(
  "the Details fold should show its {int} tool calls",
  async function (this: KoluWorld, count: number) {
    await waitForValue(
      "tool cards shown inside the open fold",
      async () => String(await visibleCount(this, `${FOLD} ${TOOL_CARD}`)),
      String(count),
    );
  },
);

Then(
  "the Details fold should still be open, holding {int} tool calls",
  async function (this: KoluWorld, count: number) {
    // The same `<details>` element, not a fresh one: a fold re-created when a
    // call joined it or prose closed it would be back to closed.
    const fold = this.page.locator(FOLD);
    await waitForValue(
      "the Details fold's count",
      async () => (await fold.getAttribute("data-count")) ?? "absent",
      String(count),
    );
    assert.strictEqual(
      await fold.evaluate((el) => (el as HTMLDetailsElement).open),
      true,
      "the Details fold a person opened should still be open",
    );
  },
);

// ── The Conductor on a phone ──

Then(
  "the mobile chrome sheet should put the conductor first, lit, and no host lit",
  async function (this: KoluWorld) {
    // The sheet IS the phone's tab row, so it keeps the row's rules: the
    // conversation first, and exactly one place lit — the one you are in.
    const tab = this.page.locator(`${MOBILE_SHEET} ${TAB}`);
    await waitForValue(
      "the sheet's conductor entry lit",
      async () => (await tab.getAttribute("data-active")) ?? "absent",
      "",
    );
    const hosts = this.page.locator(
      `${MOBILE_SHEET} [data-testid="mobile-host-chip"]`,
    );
    const entry = await tab.boundingBox();
    const firstHost = await hosts.first().boundingBox();
    assert.ok(entry !== null && firstHost !== null, "the sheet is not drawn");
    assert.ok(
      entry.y + entry.height <= firstHost.y,
      `the conductor entry (y=${entry.y}) is not above the host chips (y=${firstHost.y})`,
    );
    assert.equal(
      await this.page
        .locator(
          `${MOBILE_SHEET} [data-testid="mobile-host-chip"][data-active]`,
        )
        .count(),
      0,
      "a host chip is lit while the conversation is the current place",
    );
  },
);

Then(
  "nothing on screen should reach past the window's right edge",
  async function (this: KoluWorld) {
    // Stricter than "the page is no wider than the window": a span clipped by
    // an `overflow: hidden` ancestor keeps the document narrow while its own
    // box runs off the screen — exactly how a phone's agent line used to cut
    // its title. Every element with a box is measured — except what is not
    // on screen to begin with. While the Conductor is shown its layer covers
    // the host's canvas, whose tiles sit wherever the canvas was panned, and
    // a covered tile is not on screen. And a box built to pan sideways —
    // the live pane's and the peek's scrollers, where a terminal wider than
    // its pane pans, and the Code view's toolbar, which pans on a screen too
    // narrow for all its controls — holds what lies past its edge scrolled
    // out of view, not cut: the scroller itself is what is measured.
    // Nothing else is forgiven: a box that only scrolls up and down computes
    // to `overflow-x: auto` too, and a line too wide for it must still fail.
    const offenders = await this.page.evaluate(() => {
      const pane = document.querySelector('[data-testid="conductor-pane"]');
      const layer =
        pane?.checkVisibility() === true ? pane.parentElement : null;
      const covered = layer?.parentElement ?? null;
      return [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((el) => {
          if (layer !== null && covered?.contains(el) && !layer.contains(el))
            return false;
          const box = el.getBoundingClientRect();
          if (
            box.width <= 0 ||
            box.height <= 0 ||
            box.right <= window.innerWidth + 0.5
          )
            return false;
          const pans = el.closest<HTMLElement>(
            '[data-testid="live-scroller"], [data-testid="peek-scroller"], [data-testid="code-tab-toolbar"]',
          );
          if (
            pans !== null &&
            pans !== el &&
            pans.getBoundingClientRect().right <= window.innerWidth + 0.5
          )
            return false;
          return true;
        })
        .slice(0, 5)
        .map(
          (el) =>
            `${el.tagName.toLowerCase()}${el.dataset.testid ? `[data-testid="${el.dataset.testid}"]` : ""} right=${Math.round(el.getBoundingClientRect().right)} "${(el.textContent ?? "").trim().slice(0, 40)}"`,
        );
    });
    assert.deepEqual(
      offenders,
      [],
      `elements reach past the ${await this.page.evaluate(() => window.innerWidth)}px window:\n${offenders.join("\n")}`,
    );
  },
);

// ── The Conductor never blocks: wakes, the work column, the status line ──
//
// A member terminal's agent state comes from the same mocked Claude Code
// session files the agent-detection scenarios write, so a wake here travels
// padi's urgency fold, kolu-server's watcher and the ACP wire to the scripted
// adapter — nothing in the browser is told about it except by the cells and
// the transcript, which is exactly what a person reads.

const STATUS = '[data-testid="conductor-status"]';
/** The status line's one readout about the work: `data-work` pieces of work in
 *  progress, `data-waiting` things waiting on you. Each attribute is ABSENT at
 *  zero and the whole element is absent when both are — nothing here reads 0.
 *  Below the two-column width it is also the control that opens the column. */
const WORK_COUNT = '[data-testid="conductor-work-count"]';
const HELD = '[data-testid="conductor-held"]';
/** The column of work — the same component in both placements (the pane's
 *  second track on a wide window, the band the status line's control opens
 *  below that width). */
const WORK_COLUMN = '[data-testid="work-column"]';
const WORK_CARD = '[data-testid="work-card"]';
const WORK_MEMBER = '[data-testid="work-member"]';
const WAKE_ROW = `${ROW}[data-row-kind="wake"]`;
const STEER_HINT = '[data-testid="conductor-steer-hint"]';

/** The number in an element's text — `2 waiting` — or `absent` when the
 *  element is not on screen, so a failure says which. */
async function countIn(world: KoluWorld, selector: string): Promise<string> {
  const node = world.page.locator(selector);
  if ((await node.count()) === 0) return "absent";
  const text = (await node.first().textContent()) ?? "";
  return text.match(/\d+/)?.[0] ?? `no number in ${JSON.stringify(text)}`;
}

/** The terminal this scenario put into a work, or a failure saying it never
 *  did — every step below is about THAT terminal. */
function watchedId(world: KoluWorld): string {
  const id = world.watchedTerminalId;
  assert.ok(id, "no terminal was joined to a work in this scenario");
  return id;
}

/** That terminal's member row on the column: a member's ref is `<host>/<id>`,
 *  and the id half is the one this scenario knows. */
function memberRow(world: KoluWorld) {
  return world.page.locator(
    `${WORK_COLUMN} ${WORK_MEMBER}[data-ref$="/${watchedId(world)}"]`,
  );
}

/** A PLAIN WATCH the human asked for opens a piece of work of its own, titled
 *  `watch <id>` by the fixture. Noting that title is what keeps a scenario
 *  about ITS card: the suite's worker shares one server, and a work another
 *  scenario opened is still in the column. */
function noteWatchWork(world: KoluWorld, id: string): void {
  world.watchedTerminalId = id;
  world.workTitle = `watch ${id}`;
}

When(
  "I ask the conductor to watch the terminal",
  async function (this: KoluWorld) {
    // THE FOCUSED tile, read before the conversation covers the canvas — the
    // same reading `adopt the terminal I am in` makes, for the same reason.
    const id = await this.page
      .locator(`${CANVAS_TILE}[data-active]`)
      .getAttribute("data-terminal-id", { timeout: POLL_TIMEOUT });
    assert.ok(id, "no tile is focused, so there is nothing to watch");
    noteWatchWork(this, id);
    await enterConductor(this);
    // The fixture answers `watch <id>` with a REAL work opened in `watch` mode
    // and a `work_adopt` of that terminal — so the column moves because the
    // tools moved it.
    await sendPrompt(this, `watch ${id}`);
  },
);

When(
  "I ask the conductor to watch the first terminal",
  async function (this: KoluWorld) {
    // The PHONE's spelling: no canvas tile is focused there, so the terminal
    // is read off the roster the same way `adopt the terminal` reads it.
    const ids = await this.terminalIds();
    const id = ids[0];
    assert.ok(id, "a terminal must exist before the conductor can watch one");
    noteWatchWork(this, id);
    await enterConductor(this);
    await sendPrompt(this, `watch ${id}`);
  },
);

When(
  "I ask the conductor to watch the terminal I just created",
  async function (this: KoluWorld) {
    // The id the CREATE answered with, not whichever tile the canvas has
    // focused: a scenario that watches two terminals in a row is asking for
    // two particular ones, and the focus is a different fact.
    const id = this.createdTerminalIds.at(-1);
    assert.ok(id, "no terminal was created in this scenario");
    noteWatchWork(this, id);
    await enterConductor(this);
    await sendPrompt(this, `watch ${id}`);
  },
);

/** THE ONE READOUT the status line keeps about the work, read off its own
 *  data rather than out of its sentence: `data-work` is how many pieces of
 *  work are in progress, `data-waiting` how many things wait on you. Both are
 *  ABSENT at zero (nothing here reads `0`), and so is the element itself when
 *  neither has anything to say — which is why each reading answers `absent`
 *  rather than throwing on a missing node. */
async function workReadout(
  world: KoluWorld,
  attribute: "data-work" | "data-waiting",
): Promise<string> {
  const node = world.page.locator(`${STATUS} ${WORK_COUNT}`);
  if ((await node.count()) === 0) return "absent";
  return (await node.getAttribute(attribute)) ?? "absent";
}

Then(
  "the conductor status should say {int} piece(s) of work",
  async function (this: KoluWorld, count: number) {
    await waitForValue(
      "the status line's pieces of work",
      () => workReadout(this, "data-work"),
      String(count),
    );
  },
);

Then(
  "the conductor status should say {int} waiting on you",
  async function (this: KoluWorld, count: number) {
    await waitForValue(
      "the status line's waiting-on-you count",
      () => workReadout(this, "data-waiting"),
      String(count),
    );
  },
);

Then(
  "the conductor status should say nothing is waiting on you",
  async function (this: KoluWorld) {
    // ABSENT, never `0`: a part of the line that would read a quantity of
    // nothing is not drawn at all.
    await waitForValue(
      "the status line's waiting-on-you count",
      () => workReadout(this, "data-waiting"),
      "absent",
    );
  },
);

Then(
  "the conductor status should say nothing is in progress",
  async function (this: KoluWorld) {
    await waitForCount(this, `${STATUS} ${WORK_COUNT}`, 0);
  },
);

Then(
  "the conductor status should say {int} waiting",
  async function (this: KoluWorld, count: number) {
    await waitForValue(
      "the status line's waiting count",
      () => countIn(this, `${STATUS} ${HELD}`),
      String(count),
    );
  },
);

Then(
  "the conductor status should say nothing is waiting",
  async function (this: KoluWorld) {
    await waitForCount(this, `${STATUS} ${HELD}`, 0);
  },
);

Then(
  "the conductor transcript should show no wake",
  async function (this: KoluWorld) {
    // AN INSTANT, not a wait: the claim is about NOW — the turn is running and
    // the wake is held — and a poll for zero would pass the moment before one
    // was wrongly injected.
    assert.equal(
      await this.page.locator(WAKE_ROW).count(),
      0,
      `a wake landed while the turn ran: ${await transcriptInventory(this)}`,
    );
  },
);

Then(
  "the conductor transcript should show a wake about the watched terminal",
  async function (this: KoluWorld) {
    const id = watchedId(this);
    // The ACCOUNT names the terminal by its fleet ref; it is in the DOM even
    // folded (the disclosure hides it, it does not withhold it) — so the
    // wake is matched on the terminal it is about, not merely on existing.
    let inventoryAtTimeout = "(not observed)";
    await pollFor({
      observe: () =>
        this.page
          .locator(WAKE_ROW)
          .evaluateAll(
            (rows, want) =>
              rows.filter((row) => (row.textContent ?? "").includes(want))
                .length,
            `/${id}`,
          ),
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, elapsedMs) =>
        new Error(
          `no wake about ${id} after ${elapsedMs}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
    });
  },
);

/** THE WAKE NAMES ITS WORK — a chip on the line under it, for the work the
 *  watched terminal belongs to (`watch <id>`, the fixture's title for a plain
 *  watch), found by the work it says it is for rather than by its words. */
function wakeChip(world: KoluWorld) {
  const title = world.workTitle;
  assert.ok(title, "this scenario never named the work it opened");
  return world.page
    .locator(
      `${WAKE_ROW} [data-testid="conductor-wake-works"] [data-testid="work-chip"]`,
    )
    .filter({ hasText: title })
    .last();
}

Then(
  "the wake should name the watched work with a chip",
  async function (this: KoluWorld) {
    await wakeChip(this).waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

When("I press the wake's work chip", async function (this: KoluWorld) {
  await wakeChip(this).click();
});

/** A TURN'S CHIP for this scenario's work, pressed where the chat drew it. */
When(
  "I press the work's chip in the conversation",
  async function (this: KoluWorld) {
    const title = this.workTitle;
    assert.ok(title, "this scenario never named the work it opened");
    await showChat(this);
    const chip = this.page
      .locator(
        '[data-testid="conductor-chat"] [data-testid="conductor-turn-works"] [data-testid="work-chip"]',
      )
      .filter({ hasText: title })
      .last();
    await chip.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await chip.click();
  },
);

/** ... and the press lands on that work's card: open, and on screen. */
Then(
  "the watched work's card should be open",
  async function (this: KoluWorld) {
    const card = workCard(this);
    await card.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await pollFor({
      observe: () =>
        card.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            open: el.hasAttribute("data-open"),
            onScreen: box.bottom > 0 && box.top < window.innerHeight,
          };
        }),
      isDone: (seen) => seen.open && seen.onScreen,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `${ms}ms after the chip the work's card was ${last?.open ? "open" : "shut"} and ${last?.onScreen ? "on" : "off"} screen`,
        ),
    });
  },
);

Then(
  "the conductor transcript should show a {string} wake about the watched terminal",
  async function (this: KoluWorld, level: string) {
    const id = watchedId(this);
    let inventoryAtTimeout = "(not observed)";
    // The LEVEL is read off the wake's own `data-levels`, not its wording:
    // which words the line uses is the panel's business, which fact rang is
    // the server's.
    await pollFor({
      observe: () =>
        this.page
          .locator(`${WAKE_ROW} [data-testid="conductor-wake"]`)
          .evaluateAll(
            (wakes, want) =>
              wakes.filter(
                (wake) =>
                  (wake.getAttribute("data-levels") ?? "")
                    .split(" ")
                    .includes(want.level) &&
                  (wake.textContent ?? "").includes(want.ref),
              ).length,
            { level, ref: `/${id}` },
          ),
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, elapsedMs) =>
        new Error(
          `no ${JSON.stringify(level)} wake about ${id} after ${elapsedMs}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
    });
  },
);

Then("the wake should be one line from kolu", async function (this: KoluWorld) {
  const wake = this.page.locator(WAKE_ROW).last();
  const headline = wake.locator('[data-testid="conductor-wake-headline"]');
  await headline.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  assert.match((await wake.textContent()) ?? "", /kolu/);
  assert.equal(
    await wake.locator('[data-testid="conductor-wake-text"]').isVisible(),
    false,
    "the wake's whole account was open before anybody opened it",
  );
  // The machine's line is NOT the human's bubble — a user mark (and the
  // send-again that rides it) belongs to words a person typed.
  assert.equal(await wake.locator(USER_MARK).count(), 0);
});

/** THE CONVERSATION STARTS AN AGENT. The fixture's `run an agent in <dir>`
 *  opens a piece of work and makes a real `lifecycle_create` on the fleet
 *  face — and the tool watches what it created, so this one step produces a
 *  watched terminal whose agent comes up on its own.
 *
 *  KOLU TYPES THE COMMAND now (`claude --model …`, built from the work's
 *  setup), so the stand-in cannot travel in the prompt. It travels in the
 *  floor's RELAY instead: this step writes the command there, and the floor's
 *  `claude` execs it (once) in the terminal kolu made. The relay is where the
 *  command must be built because only the test process knows the stand-in's
 *  absolute path (the harness seeds a renamed bash per worker as
 *  `KOLU_FAKE_OMP_BIN`, so `/proc/<pid>/comm` reads `omp`), and the stand-in
 *  must be the LAZY one: it writes its breadcrumb at launch and its session
 *  file only when something prompts it. Between those two moments the
 *  terminal is an agent with no transcript, which is the whole subject of the
 *  scenario.
 *
 *  The terminal it answers with becomes this scenario's watched terminal, so
 *  every `… about the watched terminal` assertion below is about the one the
 *  conversation itself started. */
When(
  "I ask the conductor to run an agent in a new terminal",
  async function (this: KoluWorld) {
    const bin = process.env.KOLU_FAKE_OMP_BIN;
    if (!bin) throw new Error("KOLU_FAKE_OMP_BIN must be set");
    const ompDir = process.env.KOLU_OMP_DIR;
    if (!ompDir) throw new Error("KOLU_OMP_DIR must be set");
    conductorAgentCwd = fs.mkdtempSync(
      path.join(os.tmpdir(), `kolu-conductor-omp-${process.pid}-`),
    );
    // The directory is the work's repository too: the harness makes it one,
    // and the fixture conductor opens what it is given.
    run("git", ["init", "-q", "-b", "main"], conductorAgentCwd);
    const fixture = mintOmpTranscriptPath({ ompDir, cwd: conductorAgentCwd });
    const stagePath = path.join(conductorAgentCwd, "omp-session-pending.jsonl");
    // What its FIRST prompt writes: a session already thinking, which is what
    // a real omp's first prompt leaves on disk — so `agent_say`'s "did it
    // take" question has a true answer to find.
    stageOmpPrompt(stagePath, "thinking");
    const program = path.join(conductorAgentCwd, "omp-stand-in.sh");
    fs.writeFileSync(
      program,
      ompMockPayload({
        breadcrumbDir: path.join(ompDir, "terminal-sessions"),
        transcriptPath: fixture.transcriptPath,
        stagePath,
      }),
    );
    // THE STAND-IN, LEFT WHERE KOLU'S `claude` WILL FIND IT — one run, then
    // the relay is spent.
    fs.writeFileSync(fixtureClaudeRelay(), `${bin} ${program}`);
    await enterConductor(this);
    await sendPrompt(this, `run an agent in ${conductorAgentCwd}`);
    // The create's own answer names the terminal — read off the row the agent
    // said it in, so the scenario watches the terminal that really was made
    // rather than whichever id the canvas happens to show.
    let inventoryAtTimeout = "(not observed)";
    const said = await pollFor({
      observe: async () => {
        const rows = await this.page
          .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
          .evaluateAll((all) => all.map((row) => row.textContent ?? ""));
        for (const text of rows) {
          const ref = /ran:[\s\S]*?\blocal\/([0-9a-f-]{36})\b/.exec(text);
          if (ref?.[1]) return ref[1];
        }
        return null;
      },
      isDone: (ref) => ref !== null,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
      onTimeout: (_last, ms) =>
        new Error(
          `the conductor never answered with a terminal it ran an agent in after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
    });
    if (said === null) throw new Error("no terminal ref was answered");
    this.watchedTerminalId = said;
  },
);

/** RINGS ONCE. The claim is about repetition, so it is read after the wake has
 *  landed AND the conversation has been left alone long enough for a second
 *  one to arrive: a bare count taken the instant the first lands would pass
 *  against a server that rings every tick. */
Then(
  "the conductor transcript should show exactly one {string} wake about the watched terminal",
  async function (this: KoluWorld, level: string) {
    const id = watchedId(this);
    const count = async (): Promise<number> =>
      this.page
        .locator(`${WAKE_ROW} [data-testid="conductor-wake"]`)
        .evaluateAll(
          (wakes, want) =>
            wakes.filter(
              (wake) =>
                (wake.getAttribute("data-levels") ?? "")
                  .split(" ")
                  .includes(want.level) &&
                (wake.textContent ?? "").includes(want.ref),
            ).length,
          { level, ref: `/${id}` },
        );
    let inventoryAtTimeout = "(not observed)";
    await pollFor({
      observe: count,
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
      onTimeout: (_last, ms) =>
        new Error(
          `no ${JSON.stringify(level)} wake about ${id} after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
    });
    // Then LEAVE IT ALONE. A wake that repeats does so on the server's own
    // re-report cadence, which is seconds wide, so a count taken the instant
    // the first one lands would pass against a server that rings every tick.
    const quiet = Promise.withResolvers<void>();
    setTimeout(quiet.resolve, REPEAT_WAKE_WINDOW_MS);
    await quiet.promise;
    assert.equal(
      await count(),
      1,
      `the agent that came up rang ${JSON.stringify(level)} more than once`,
    );
  },
);

/** SPEAK TO IT — the fixture's `tell it <words>`, which is a real `agent_say`
 *  on the fleet face against the terminal the conversation started. */
When(
  "I ask the conductor to tell the agent {string}",
  async function (this: KoluWorld, words: string) {
    await enterConductor(this);
    await sendPrompt(this, `tell it ${words}`);
  },
);

/** OPEN THE WAKE by its headline — the summary's own text, which opens the
 *  disclosure wherever the line wraps. */
When("I open the wake", async function (this: KoluWorld) {
  await this.page
    .locator(WAKE_ROW)
    .last()
    .locator('[data-testid="conductor-wake-headline"]')
    .click();
});

Then(
  "the wake should give the whole account of the watched terminal",
  async function (this: KoluWorld) {
    const text = this.page
      .locator(WAKE_ROW)
      .last()
      .locator('[data-testid="conductor-wake-text"]');
    await text.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.match(
      (await text.textContent()) ?? "",
      new RegExp(`local/${watchedId(this)}`),
    );
  },
);

/** PUT THE COLUMN ON SCREEN, however this window holds it. On a window wide
 *  enough for two columns it is already beside the conversation and there is
 *  nothing to press — the status line carries a readout there, not a control.
 *  Below that width it is the band the control opens. Either way the step
 *  means the same thing: the work is readable now. */
export async function showWorkColumn(world: KoluWorld): Promise<void> {
  if ((await world.page.locator(WORK_COLUMN).count()) === 0) {
    await world.page.locator(`${STATUS} ${WORK_COUNT}`).click();
  }
  await world.page
    .locator(WORK_COLUMN)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
}

/** THE CARD THIS SCENARIO IS ABOUT, by the narrowest thing it knows: the id
 *  it read off the card when it opened the work, else the title it gave it,
 *  else the column's one card.
 *
 *  The title fallback is not politeness. A WORK OUTLIVES THE CONVERSATION
 *  (that is the feature), and the suite's worker shares one server across
 *  every scenario in a file — so the column a later scenario meets can hold
 *  a card an earlier one opened, and `first()` would quietly be about that
 *  one instead. */
export function workCard(world: KoluWorld) {
  const id = world.workId;
  if (id !== undefined)
    return world.page.locator(`${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`);
  const cards = world.page.locator(`${WORK_COLUMN} ${WORK_CARD}`);
  const title = world.workTitle;
  return title === undefined
    ? cards.first()
    : cards.filter({ hasText: title }).first();
}

/** The way back to all the works, while one is picked. */
const ALL_WORK = '[data-testid="works-all"]';

/** A CARD'S HEAD IS AN OVERLAY UNDER ITS CONTENT, and the content lets its
 *  buttons through — the map's stage boxes among them. A box carries a label
 *  and a time, so a centre press can land on a box instead of the head:
 *  press where the title is, clear of the map. */
const pressCardHead = async (card: Locator): Promise<void> => {
  await card
    .locator('[data-testid="work-card-head"]')
    .click({ position: { x: 12, y: 12 } });
};

/** Open that card, idempotently — a work already picked is left alone,
 *  because pressing its head would unpick it and every later step would read
 *  an empty card and blame the product.
 *
 *  Opening a work PICKS it, from the board: while another work is picked,
 *  All work brings the board back first. A work that has ENDED is below the
 *  line in the collapsed `Finished` section: the SAME card, one disclosure
 *  further, so the step that opens a card means the same thing before and
 *  after the work finished. */
export async function openWorkCard(world: KoluWorld): Promise<void> {
  const card = await showWorkCard(world);
  if ((await card.getAttribute("data-open")) === null) {
    await pressCardHead(card);
  }
  await waitForValue(
    "the work card's open state",
    async () => (await card.getAttribute("data-open")) ?? "absent",
    "",
  );
}

/** PUT THE WORK'S CARD ON SCREEN WITHOUT PICKING IT — its face is where its
 *  question, its stage line and its terminals are. While another work is
 *  picked this one is a line of the rail, and All work brings the board
 *  back; a finished work is behind the collapsed Finished section. */
export async function showWorkCard(world: KoluWorld) {
  await showWorkColumn(world);
  const card = workCard(world);
  if (!(await card.isVisible().catch(() => false))) {
    const back = world.page.locator(`${WORK_COLUMN} ${ALL_WORK}`);
    if ((await back.count()) > 0) await back.click();
    const finished = world.page.locator(
      `${WORK_COLUMN} [data-testid="work-finished"]`,
    );
    if (
      !(await card.isVisible().catch(() => false)) &&
      (await finished.count()) > 0
    )
      await openFinished(world);
  }
  await card.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  return card;
}

/** THE PICKED WORK'S SWITCH, pressed to `view` — or nothing, when the work
 *  is not picked or is over (an ended work has only its details). */
export async function showPickedView(
  world: KoluWorld,
  view: "terminals" | "code" | "details",
): Promise<void> {
  const press = world.page.locator(
    `${WORK_COLUMN} [data-testid="work-view"][data-view="${view}"]`,
  );
  if ((await press.count()) === 0) return;
  if ((await press.getAttribute("aria-pressed")) !== "true")
    await press.click();
}

/** THE DETAILS IN FRONT, when the work is picked: its terminals' rows, its
 *  files, pull request, decisions and timeline are in its Details view, and
 *  a work with a terminal up opens on its Terminals. */
export async function showDetails(world: KoluWorld): Promise<void> {
  await showPickedView(world, "details");
}

/** Pick the work and put its details in front — what a step that acts on a
 *  file, the timeline, Stop or Reopen needs. */
export async function openWorkDetails(world: KoluWorld): Promise<void> {
  await openWorkCard(world);
  await showDetails(world);
}

/** READ WHAT ONLY A PICKED WORK SHOWS, AND PUT THE SCREEN BACK. Its files,
 *  pull request, decisions and timeline are in a picked work's details, and
 *  picking narrows the chat to it — so a step that only LOOKS picks the work
 *  and puts its details in front to read them, then puts back what it moved:
 *  all the works when nothing was picked before, the Terminals view when
 *  that was in front. The answer is that way back. */
export async function pickToRead(
  world: KoluWorld,
): Promise<() => Promise<void>> {
  const pickedBefore =
    (await world.page.locator(`${WORK_COLUMN} ${ALL_WORK}`).count()) > 0;
  const viewBefore = pickedBefore
    ? await world.page
        .locator(`${WORK_COLUMN} [data-testid="work-card"][data-view]`)
        .first()
        .getAttribute("data-view", { timeout: 1_000 })
        .catch(() => null)
    : null;
  await openWorkDetails(world);
  return async () => {
    if (pickedBefore) {
      if (viewBefore === "terminals") await showPickedView(world, "terminals");
      return;
    }
    const back = world.page.locator(`${WORK_COLUMN} ${ALL_WORK}`);
    if ((await back.count()) > 0) await back.click();
  };
}

When("I open the work column", async function (this: KoluWorld) {
  await showWorkColumn(this);
});

When("I open the work card", async function (this: KoluWorld) {
  await openWorkCard(this);
});

Then("the work column should show the work", async function (this: KoluWorld) {
  // WHEREVER the column is standing — beside the conversation on a wide
  // window, behind the status line's control below that width — the work is
  // in it.
  await showWorkColumn(this);
  await workCard(this).waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

Then(
  "the work column should list the terminal as a member",
  async function (this: KoluWorld) {
    // THE ROWS ARE THE OPENED WORK'S: the card's face names one icon per
    // terminal, and the table with roles and names is in the details. A
    // read-only step picks the work, looks, and puts the screen back.
    const putBack = await pickToRead(this);
    await showWorkCard(this);
    await showDetails(this);
    const id = watchedId(this);
    // WHAT THE CARD ACTUALLY HOLDS when it does not hold this terminal: the
    // refs it does list and its last events. A member leaves by being
    // REMOVED, so its absence and the `left` that explains it are two halves
    // of one reading — a failure that quoted neither would send the reader to
    // the column's rendering when the record is what moved.
    let held = "(not observed)";
    await pollFor({
      observe: () => memberRow(this).count(),
      isDone: (rows) => rows > 0,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        const refs = await this.page
          .locator(`${WORK_COLUMN} ${WORK_MEMBER}`)
          .evaluateAll((all) =>
            all.map((row) => row.getAttribute("data-ref") ?? "?"),
          );
        // AND WHICH TERMINALS ARE EVEN THERE. A member can be missing because
        // the record dropped it, or because the terminal came back under a
        // different id — two different stories, and only the second one is
        // about identity.
        const terminals = await this.terminalIds();
        held = `${refs.length === 0 ? "no members" : refs.join(", ")}; terminals on screen ${terminals.length === 0 ? "none" : terminals.join(", ")}; timeline ${await timelineInventory(this)}`;
      },
      onTimeout: (_last, ms) =>
        new Error(
          `the card never listed ${id} as a member after ${ms}ms; it holds ${held}`,
        ),
    });
    await memberRow(this).waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await putBack();
  },
);

When("I look at the member terminal", async function (this: KoluWorld) {
  await openWorkDetails(this);
  await memberRow(this).locator('[data-testid="work-member-look"]').click();
});

When("I press the member terminal's name", async function (this: KoluWorld) {
  // THE MEMBER'S NAME IS THE WAY TO THE TERMINAL — the same journey the create
  // card's *open tile* makes, which is why the assertion below is the one that
  // step's scenario makes about the tile it lands on.
  await showDetails(this);
  await memberRow(this).locator('[data-testid="work-member-name"]').click();
});

Then(
  "the work column should be taller than its window",
  async function (this: KoluWorld) {
    await pollFor({
      observe: () =>
        this.page.evaluate(() => {
          // The works' own scrolling box, beside the sidebar.
          const side = document.querySelector(
            '[data-testid="conductor-side"] [data-works-scroll]',
          );
          if (side === null) return null;
          return side.scrollHeight - side.clientHeight;
        }),
      isDone: (seen) => seen !== null && seen > 50,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `the work column overflowed by ${JSON.stringify(last)}px after ${ms}ms, so this scenario proves nothing`,
        ),
    });
  },
);

Then("only the work column should scroll", async function (this: KoluWorld) {
  const readings = await this.page.evaluate(() => {
    const pane = document.querySelector('[data-testid="conductor-pane"]');
    const composer = document.querySelector(
      '[data-testid="conductor-composer"]',
    );
    return {
      paneScroll: pane?.scrollHeight ?? null,
      paneClient: pane?.clientHeight ?? null,
      docScroll: document.documentElement.scrollHeight,
      docClient: window.innerHeight,
      composerBottom: composer?.getBoundingClientRect().bottom ?? null,
    };
  });
  assert.strictEqual(
    readings.paneScroll,
    readings.paneClient,
    `the pane scrolls: scrollHeight ${readings.paneScroll}, clientHeight ${readings.paneClient}`,
  );
  assert.ok(
    readings.docScroll <= readings.docClient,
    `the document scrolls: scrollHeight ${readings.docScroll}, innerHeight ${readings.docClient}`,
  );
  assert.ok(
    readings.composerBottom !== null &&
      Math.abs(readings.composerBottom - readings.docClient) <= 1,
    `the composer's bottom is ${readings.composerBottom}, the window is ${readings.docClient} tall`,
  );
});

Then(
  "the member terminal should be the focused tile",
  async function (this: KoluWorld) {
    const id = watchedId(this);
    await waitForValue(
      "the active canvas tile after pressing the member's name",
      async () =>
        (await this.page
          .locator(`${CANVAS_TILE}[data-active]`)
          .getAttribute("data-terminal-id")) ?? "absent",
      id,
    );
  },
);

Then(
  "the member terminal's look should show {string}",
  async function (this: KoluWorld, text: string) {
    await pollFor({
      observe: async () =>
        (await readBufferText(this.page, '[data-testid="peek-screen"]'))
          .replace(/\s+/g, " ")
          .trim(),
      isDone: (seen) => seen.includes(text),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `the member's peek never showed ${JSON.stringify(text)}; after ${elapsedMs}ms it said ${JSON.stringify(last)}`,
        ),
    });
  },
);

// ── The works and the conversation beside them ──
//
// On a desktop the works take the wide side and the conversation is a panel
// on the right; on a phone they are two tabs, one on screen at a time. These
// steps read what is on screen by its boxes, because the layout IS the claim.

/** The works area on a desktop — the frame's wide track. */
const SIDE = '[data-testid="conductor-side"]';
const CHAT_PANEL = '[data-testid="conductor-chat"]';
const PHONE_TAB = '[data-testid="conductor-phone-tab"]';

interface Box {
  readonly left: number;
  readonly right: number;
  readonly width: number;
}

/** Where the works, the conversation and the pane are, and how wide the
 *  window is — one read, so the four agree. */
async function frameBoxes(world: KoluWorld): Promise<{
  works: Box | null;
  chat: Box | null;
  pane: Box | null;
  window: number;
}> {
  // No named function inside the page callback: the harness's transform
  // names them with a helper the page does not have.
  const [boxes, width] = await world.page.evaluate(
    (selectors) =>
      [
        selectors.map((selector) => {
          const el = document.querySelector(selector);
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width };
        }),
        window.innerWidth,
      ] as const,
    [SIDE, CHAT_PANEL, '[data-testid="conductor-pane"]'],
  );
  return {
    works: boxes[0] ?? null,
    chat: boxes[1] ?? null,
    pane: boxes[2] ?? null,
    window: width,
  };
}

Then(
  "the conversation should be a panel on the right of the works",
  async function (this: KoluWorld) {
    await pollFor({
      observe: () => frameBoxes(this),
      isDone: ({ works, chat, window }) =>
        works !== null &&
        chat !== null &&
        chat.width > 0 &&
        works.width > chat.width &&
        chat.left >= works.right - 1 &&
        Math.abs(chat.right - window) <= 1,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the works and the conversation stand ${JSON.stringify(last)}, not the works wide and the conversation a panel at the right edge`,
        ),
    });
  },
);

Then(
  "the works and the conversation should fill the window's width",
  async function (this: KoluWorld) {
    await pollFor({
      observe: () => frameBoxes(this),
      isDone: ({ works, chat, pane, window }) =>
        works !== null &&
        chat !== null &&
        pane !== null &&
        Math.abs(pane.right - window) <= 1 &&
        Math.abs(works.left - pane.left) <= 1 &&
        Math.abs(chat.right - pane.right) <= 1 &&
        Math.abs(works.width + chat.width - pane.width) <= 2,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the works and the conversation stand ${JSON.stringify(last)}, which leaves part of the window unused`,
        ),
    });
  },
);

/** Which of a phone's two tabs is chosen, and what is on screen. */
async function phoneShowing(world: KoluWorld): Promise<string> {
  const chosen = await world.page
    .locator(`${PHONE_TAB}[aria-selected="true"]`)
    .getAttribute("data-tab", { timeout: 1_000 })
    .catch(() => "no tab chosen");
  const { chat } = await frameBoxes(world);
  const works = await world.page.locator(WORK_COLUMN).count();
  return `${chosen}: chat ${chat === null ? "absent" : `${Math.round(chat.width)}px`}, ${works} works lists`;
}

Then(
  "the phone should be showing the conversation",
  async function (this: KoluWorld) {
    await pollFor({
      observe: () => phoneShowing(this),
      isDone: (seen) => /^chat: chat [1-9]\d*px, 0 works lists$/.test(seen),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the phone shows ${JSON.stringify(last)}, not the conversation alone`,
        ),
    });
  },
);

Then("the phone should be showing the works", async function (this: KoluWorld) {
  await pollFor({
    observe: () => phoneShowing(this),
    isDone: (seen) => seen === "work: chat 0px, 1 works lists",
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (last, ms) =>
      new Error(
        `after ${ms}ms the phone shows ${JSON.stringify(last)}, not the works alone`,
      ),
  });
  await this.page
    .locator(WORK_COLUMN)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

When("I tap the phone's Chat tab", async function (this: KoluWorld) {
  await this.page.locator(`${PHONE_TAB}[data-tab="chat"]`).tap();
});

Then(
  "the conductor should have no side column",
  async function (this: KoluWorld) {
    await waitForCount(this, SIDE, 0);
  },
);

Then(
  "the work column should be behind the status line's control",
  async function (this: KoluWorld) {
    // The narrow window's bargain: the work is not standing beside the
    // conversation, and the way to it is the count on the status line.
    await waitForCount(this, WORK_COLUMN, 0);
    await this.page
      .locator(`${STATUS} ${WORK_COUNT}`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the work column should say nothing is in progress",
  async function (this: KoluWorld) {
    await this.page
      .locator(`${SIDE} [data-testid="work-column-empty"]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

/** THE PANEL WITH NOTHING IN IT teaches: its heading, a sentence saying what
 *  the Conductor is for, and three requests to start from. */
Then(
  "the work column should welcome a newcomer",
  async function (this: KoluWorld) {
    const welcome = this.page.locator(
      `${SIDE} [data-testid="work-column-empty"]`,
    );
    await welcome.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await welcome
      .getByRole("heading", { name: "Nothing in progress" })
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await welcome
      .getByText("The Conductor runs coding agents for you.", { exact: false })
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await this.page
      .locator(`${SIDE} [data-testid="work-welcome-example"]`)
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await waitForCount(this, `${SIDE} [data-testid="work-welcome-example"]`, 3);
  },
);

When(
  "I press the welcome's example ask {string}",
  async function (this: KoluWorld, text: string) {
    await this.page
      .locator(
        `${SIDE} [data-testid="work-welcome-example"]:has-text(${JSON.stringify(text)})`,
      )
      .click();
  },
);

Then(
  "the conductor's box should hold {string}",
  async function (this: KoluWorld, text: string) {
    await waitForValue(
      "the composer's text",
      async () => (await this.page.locator(INPUT).inputValue()).trim(),
      text,
    );
  },
);

Then("no count on screen should read zero", async function (this: KoluWorld) {
  // Every readout the conversation keeps about its own work — the status
  // line and the side column — read whole, and none of them may say `0`.
  // A zero here is not a small cosmetic thing: it is the conversation
  // reporting a quantity of nothing, which a reader has to parse before
  // they can ignore it.
  const zeros = await this.page.evaluate(
    ([status, side]) =>
      [...document.querySelectorAll<HTMLElement>(`${status}, ${side}`)]
        .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter((text) => /\b0\b/.test(text)),
    [STATUS, SIDE],
  );
  assert.deepEqual(zeros, [], `a readout says zero: ${zeros.join(" / ")}`);
});

Then("the conductor should offer to steer", async function (this: KoluWorld) {
  await this.page
    .locator(STEER_HINT)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

When(
  "I steer the conductor with {string}",
  async function (this: KoluWorld, text: string) {
    const input = this.page.locator(INPUT);
    await input.click();
    await input.fill(text);
    await this.page.keyboard.press("Alt+Enter");
  },
);

Then(
  "the conductor status should count how long it has been working",
  async function (this: KoluWorld) {
    await pollFor({
      observe: async () =>
        (
          (await this.page
            .locator(`${STATUS} [data-testid="conductor-status-since"]`)
            .textContent({ timeout: 1_000 })
            .catch(() => null)) ?? "(absent)"
        ).trim(),
      isDone: (seen) => /\d+\s*(s|m|h)/.test(seen),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `the status line never counted the turn; after ${elapsedMs}ms it said ${JSON.stringify(last)}`,
        ),
    });
  },
);

Then(
  "the conductor header should carry no state chip",
  async function (this: KoluWorld) {
    // The state lives in ONE place — the status line above the composer — so
    // the only `conductor-phase` on screen is the status line's.
    const phases = this.page.locator(PHASE);
    assert.equal(await phases.count(), 1);
    assert.equal(await this.page.locator(`${STATUS} ${PHASE}`).count(), 1);
  },
);

When("I mark the conductor pane", async function (this: KoluWorld) {
  // A JS EXPANDO, not a `data-` attribute: an attribute is markup, and a pane
  // rebuilt from the same JSX would come back wearing it. A property set on
  // the node by hand exists only on THAT object, so finding it again is proof
  // the element itself survived — the identity check `/solidjs` asks for.
  //
  // The value is built here, at run time, so it cannot be anything the page's
  // own source could have put there.
  const marker = `kolu-pane-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  this.conductorPaneMarker = marker;
  const pane = this.page.locator(PANE);
  await pane.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  await pane.evaluate((el, value) => {
    (el as HTMLElement & { koluPaneMarker?: string }).koluPaneMarker = value;
  }, marker);
});

Then(
  "the conductor pane should be the one I marked",
  async function (this: KoluWorld) {
    const marker = this.conductorPaneMarker;
    assert.ok(marker, "no conductor pane was marked");
    const pane = this.page.locator(PANE);
    await pane.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const found = await pane.evaluate(
      (el) => (el as HTMLElement & { koluPaneMarker?: string }).koluPaneMarker,
    );
    assert.equal(
      found,
      marker,
      found === undefined
        ? "the conductor pane came back as a NEW element — it was rebuilt rather than retained, so everything that was open in it was thrown away"
        : `the conductor pane carries ${JSON.stringify(found)}, not the marker ${JSON.stringify(marker)}`,
    );
  },
);

Then(
  "the conductor composer should still hold {string}",
  async function (this: KoluWorld, text: string) {
    await waitForValue(
      "the conductor composer's text after the round trip",
      () => this.page.locator(INPUT).inputValue(),
      text,
    );
  },
);

When(
  "I type {string} into the conductor without sending",
  async function (this: KoluWorld, text: string) {
    const input = this.page.locator(INPUT);
    await input.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await input.click();
    await input.fill(text);
  },
);

// ── The help: a sheet behind the header's `?` and the menu's How to use ──
//
// One set of words in one frame (`helpContent.ts`). These steps never read
// the sentences themselves — a help text is meant to be reworded — they read
// the SECTIONS it promises and the frame they arrived in, so a rewrite passes
// and a section quietly dropped does not.

const HELP_OPEN = '[data-testid="conductor-help-open"]';
const HELP_CONTENT = '[data-testid="conductor-help-content"]';
const HELP_SECTION = '[data-testid="conductor-help-section"]';
const HELP_SHEET = '[data-testid="conductor-help-sheet"]';
const HELP_BODY = '[data-testid="conductor-help-body"]';
const MENU_HELP = '[data-testid="conductor-menu-help"]';

/** The sections the sheet promises, in order — the id each section rides as
 *  data, not its heading, so rewording a heading is not a broken test. */
const HELP_SECTIONS = [
  "ask",
  "waterfall",
  "the-card",
  "terminals",
  "the-lock",
  "asks",
  "memory",
];

/** What the help is showing, as `id,id,…` — or why it is not readable, so a
 *  failure says which. */
async function helpSectionsIn(
  world: KoluWorld,
  placement: "sheet",
): Promise<string> {
  const copy = `${HELP_CONTENT}[data-placement="${placement}"]`;
  if ((await world.page.locator(copy).count()) === 0) {
    return `no ${placement} copy of the help is on screen`;
  }
  return (
    await world.page
      .locator(`${copy} ${HELP_SECTION}`)
      .evaluateAll((els) =>
        els.map((el) => (el as HTMLElement).dataset.section ?? "unnamed"),
      )
  ).join(",");
}

/** The header's `?` — the help one press away, at every desktop width. */
When("I open the conductor help", async function (this: KoluWorld) {
  await this.page.locator(HELP_OPEN).click();
});

When(
  "I open How to use from the conductor menu",
  async function (this: KoluWorld) {
    await this.page.locator(MENU).click();
    await waitForAtLeastOne(this, MENU_PANEL);
    await this.page.locator(MENU_HELP).click();
  },
);

Then(
  "the help {word} should teach the conversation, docs and all",
  async function (this: KoluWorld, placement: string) {
    assert.ok(placement === "sheet", `the help has no ${placement} placement`);
    await waitForValue(
      `the sections of the help's ${placement}`,
      () => helpSectionsIn(this, placement),
      HELP_SECTIONS.join(","),
    );
    const docs = this.page.locator(
      `${HELP_CONTENT}[data-placement="${placement}"] [data-testid="conductor-help-docs"]`,
    );
    await docs.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.match(
      (await docs.getAttribute("href")) ?? "",
      /\/conductor\/$/,
      "the help's Full docs link does not point at the Conductor's own page",
    );
  },
);

/** THE WHOLE HELP AT ONCE: the sheet's body holds every word without a
 *  scrollbar — the point of making it short. */
Then(
  "the help sheet should fit without scrolling",
  async function (this: KoluWorld) {
    await waitForValue(
      "the help sheet's overflow",
      () =>
        this.page.locator(`${HELP_SHEET} ${HELP_BODY}`).evaluate((body) => {
          const over = body.scrollHeight - body.clientHeight;
          return over <= 0 ? "fits" : `${over}px past the bottom`;
        }),
      "fits",
    );
  },
);

Then("the help sheet should be open", async function (this: KoluWorld) {
  await this.page
    .locator(HELP_SHEET)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

Then("the help sheet should not be open", async function (this: KoluWorld) {
  await this.page
    .locator(HELP_SHEET)
    .waitFor({ state: "hidden", timeout: POLL_TIMEOUT });
});

// ── A piece of work: the repo it is done in, its members, its files, its PR ──
//
// Everything a scenario below states, it states WHERE KOLU READS IT: a file in
// the worktree, the transcript the member's agent session really has, a pull
// request the repo's own `gh` answers with. Nothing here writes to the work
// record — the whole claim of these scenarios is that the timeline grows from
// what kolu observed, so a step that poked the record would be asserting its
// own write.

/** The scratch repos this scenario made, and the session file of the agent in
 *  each member terminal it ran, by role — as the test Conductor keeps its
 *  terminals. Module state rather than world state because the After hook
 *  that reaps them has no scenario-shaped work to do. */
const workRepos: string[] = [];
type AgentRole = "planner" | "implementor";
const agentSessions = new Map<
  AgentRole,
  { transcriptPath: string; sessionId: string }
>();
/** The pull request the scenario has stated so far, so a step that changes one
 *  thing about it (its checks, its state) restates the rest unchanged. */
let statedPr: PrFixture | null = null;
/** The terminal the scenario's planner runs in, as the Conductor answered it. */
let plannerTerminalId: string | null = null;

After(() => {
  for (const dir of workRepos) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  workRepos.length = 0;
  agentSessions.clear();
  otherRepoDir = null;
  statedPr = null;
  plannerTerminalId = null;
});

export function workRepo(world: KoluWorld): string {
  const dir = world.workRepoDir;
  assert.ok(dir, "this scenario never made a repo for its work");
  return dir;
}

/** WHAT THE PERSON TYPES TO OPEN A WORK — and the repository it is in. A
 *  work is a branch in a repository and kolu asks THAT repository about the
 *  branch's pull request and where the branch is checked out, so every open
 *  names one ({@link workRepoFor}). */
function openWords(world: KoluWorld, title: string): string {
  return `open ${title} in ${workRepoFor(world)}`;
}

/** THE WORK'S REPOSITORY, made here when the scenario has not made one: a
 *  real repository of this scenario's own, reaped by the After hook above. The
 *  harness chooses the work's folder; the fixture conductor opens what it is
 *  given, and never makes a repository of its own. */
function workRepoFor(world: KoluWorld): string {
  world.workRepoDir ??= makeRepo("work");
  return world.workRepoDir;
}

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: "ignore" });
}

/** A REAL REPOSITORY: a commit to be at, and an `origin` on `github.com` —
 *  which is the fact `detectForge` routes on, so the PR sensor reaches the gh
 *  adapter at all. The remote is never dialled: the suite's `gh` answers from
 *  the repo's own fixture file. */
function makeRepo(name: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `kolu-work-repo-${process.pid}-`),
  );
  workRepos.push(dir);
  run("git", ["init", "-b", "main", "."], dir);
  run(
    "git",
    ["remote", "add", "origin", `https://github.com/kolu-e2e/${name}.git`],
    dir,
  );
  fs.writeFileSync(
    path.join(dir, "README.md"),
    "a repo for one piece of work\n",
  );
  run("git", ["add", "-A"], dir);
  run("git", ["commit", "-m", "init"], dir);
  return dir;
}

/** THE WORK'S REPOSITORY. The work's branch is checked out in it when the
 *  work is opened ({@link openWorkSaying}), as a person's checkout would be:
 *  kolu asks git where the work's branch is checked out, and that folder —
 *  this repository — is the work's. */
Given("a repo for the work", async function (this: KoluWorld) {
  this.workRepoDir = makeRepo("parser");
});

/** ANOTHER REPOSITORY, on a branch of its own, whose pull request has
 *  merged — somewhere a terminal can stand that is not the work's. */
let otherRepoDir: string | null = null;
Given(
  "another repo whose pull request is merged #{int} {string}",
  async function (this: KoluWorld, number: number, title: string) {
    const dir = makeRepo("elsewhere");
    run("git", ["checkout", "-b", "someone-elses-change"], dir);
    statePullRequest(dir, { number, title, state: "merged", checks: [] });
    otherRepoDir = dir;
  },
);

/** THE WORK'S BRANCH MOVES TO A LINKED WORKTREE, and a COMMITTED file marks
 *  the folder. Moving it is what makes a work's folder a worktree kolu may
 *  retire; the marker is how the Code view proves kolu is reading THAT folder
 *  rather than the repository it shares with every other work.
 *
 *  The main checkout is put back on `main` first — git refuses to check the
 *  same branch out twice — and the scenario reaps the folder with the repo. */
When(
  "the work's branch moves to a linked worktree",
  async function (this: KoluWorld) {
    const repo = workRepo(this);
    assert.ok(this.workTitle, "this scenario never opened a work");
    const branch = workBranchOf(this.workTitle);
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), `kolu-work-worktree-${process.pid}-`),
    );
    workRepos.push(dir);
    // `git worktree add` wants to create the folder itself.
    fs.rmdirSync(dir);
    run("git", ["checkout", "main"], repo);
    run("git", ["worktree", "add", dir, branch], repo);
    fs.writeFileSync(
      path.join(dir, "worktree-marker.md"),
      "# the linked worktree\n",
    );
    run("git", ["add", "-A"], dir);
    run("git", ["commit", "-m", "a marker the Code view can see"], dir);
    // THE HARNESS'S OWN PULL-REQUEST FIXTURE IS NOT THE WORK'S CHANGE. The
    // fake `gh` reads it from gh's cwd, which is now this folder, so the
    // scenario states it here — and excludes it, so a kept-worktree assertion
    // is about what the scenario left, not about kolu's plumbing.
    const exclude = path.resolve(
      dir,
      execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], {
        cwd: dir,
        encoding: "utf-8",
      }).trim(),
    );
    fs.appendFileSync(exclude, `${PR_FIXTURE_FILE}\n`);
    this.workWorktreeDir = dir;
  },
);

/** WHAT A PUSH WRITES HERE: the work's branch's remote-tracking ref, moved to
 *  the commit checked out in `checkout`. kolu never dials the remote, so this
 *  is the whole of a push as kolu can see it. */
function pushWorkBranch(world: KoluWorld, checkout: string): void {
  assert.ok(world.workTitle, "this scenario never opened a work");
  run(
    "git",
    [
      "update-ref",
      `refs/remotes/origin/${workBranchOf(world.workTitle)}`,
      "HEAD",
    ],
    checkout,
  );
}

/** THE BRANCH IS ON THE REMOTE, as a pushed branch is — the remote-tracking
 *  ref the merge's removal reads. The fixture's head is a commit this clone
 *  has, and `git rev-list --count HEAD --not --remotes` then answers zero. */
When("the work's branch is pushed", async function (this: KoluWorld) {
  const dir = this.workWorktreeDir;
  assert.ok(dir, "this scenario never moved the work's branch to a worktree");
  pushWorkBranch(this, dir);
});

/** SOMETHING LEFT IN THE FOLDER that git counts as a change — the file a
 *  person forgets, and the only reason this scenario's worktree is kept. */
When(
  "an untracked file is left in the work's worktree",
  async function (this: KoluWorld) {
    const dir = this.workWorktreeDir;
    assert.ok(dir, "this scenario never moved the work's branch to a worktree");
    fs.writeFileSync(path.join(dir, "left-behind.txt"), "still here\n");
  },
);

/** THE CARD'S OWN VERDICT, in Details — what became of the worktree, in the
 *  words the timeline uses too. */
Then(
  "the work card should say its worktree is {string}",
  async function (this: KoluWorld, said: string) {
    const putBack = await pickToRead(this);
    let seen = "(no worktree line on the card)";
    await pollFor({
      observe: async () => {
        const line = workCard(this)
          .locator('[data-testid="work-worktree-verdict"]')
          .first();
        return (await line.textContent({ timeout: 1_000 }).catch(() => null))
          ?.replace(/\s+/g, " ")
          .trim();
      },
      isDone: (words) => words === said,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        seen =
          (await workCard(this)
            .locator('[data-testid="work-worktree-verdict"]')
            .first()
            .textContent({ timeout: 500 })
            .catch(() => null)) ?? "(no worktree line on the card)";
      },
      onTimeout: (_last, ms) =>
        new Error(
          `the card said ${JSON.stringify(seen)} after ${ms}ms, not ${JSON.stringify(said)}`,
        ),
    });
    await putBack();
  },
);

Then(
  "the work's worktree folder should be gone",
  async function (this: KoluWorld) {
    const dir = this.workWorktreeDir;
    assert.ok(dir, "this scenario never moved the work's branch to a worktree");
    assert.equal(
      fs.existsSync(dir),
      false,
      `the worktree is still there at ${dir}, so kolu kept it`,
    );
  },
);

Then(
  "the work's worktree folder should still be there",
  async function (this: KoluWorld) {
    const dir = this.workWorktreeDir;
    assert.ok(dir, "this scenario never moved the work's branch to a worktree");
    assert.equal(
      fs.existsSync(dir),
      true,
      `the worktree at ${dir} is gone, so kolu did not keep it`,
    );
  },
);

/** OPEN THE WORK. The fixture's `open <title>` is a real `work_open` on the
 *  fleet face with the setup all given except what to do on green — so the
 *  card and its one open question appear at once, and the turn stays in flight
 *  until that question is answered (which is a step, here or on the card).
 *
 *  The id is read off the CARD rather than parsed out of the agent's prose:
 *  the card's `data-work` is the client's own reading of the record, so every
 *  later step is about the same work the person is looking at. */
When(
  "I ask the conductor to open the work {string}",
  async function (this: KoluWorld, title: string) {
    await openWorkSaying(this, title, openWords(this, title));
  },
);

/** ... and only SEND it, in the scenario's own repository, waiting for no
 *  card: for a scenario in which nothing opens. */
When(
  "I send the conductor an open for the work {string}",
  async function (this: KoluWorld, title: string) {
    await sendPrompt(this, openWords(this, title));
  },
);

/** ... a TRIVIAL one, nothing asked, so an implementor can run in it at once —
 *  in the scenario's own repo, which is where its pull request is read. */
When(
  "I ask the conductor to open the trivial work {string}",
  async function (this: KoluWorld, title: string) {
    await openWorkSaying(
      this,
      title,
      `open trivially ${title} in ${workRepo(this)}`,
    );
  },
);

/** ... with the IMPLEMENTOR'S MODEL LEFT TO THE HUMAN: a trivial work whose
 *  every other answer the request gave, so the form is the one model
 *  question. */
When(
  "I ask the conductor to open the work {string} with its model left to me",
  async function (this: KoluWorld, title: string) {
    await openWorkSaying(
      this,
      title,
      `open the model by hand ${title} in ${workRepoFor(this)}`,
    );
  },
);

/** Send the fixture conductor `prompt`, and wait for the card titled `title`
 *  — the work every later step in the scenario is about. */
async function openWorkSaying(
  world: KoluWorld,
  title: string,
  prompt: string,
): Promise<void> {
  // THE WORK'S BRANCH, CHECKED OUT in the scenario's repo — the folder git
  // names for the work's key.
  run("git", ["checkout", "-B", workBranchOf(title)], workRepoFor(world));
  await enterConductor(world);
  world.workTitle = title;
  await sendPrompt(world, prompt);
  await showWorkColumn(world);
  let inventoryAtTimeout = "(not observed)";
  const id = await pollFor({
    // The new work is a card or row of the board — or, while another work
    // is picked, a line of the rail, which names it in its title.
    observe: () =>
      world.page
        .locator(
          `${WORK_COLUMN} ${WORK_CARD}, ${WORK_COLUMN} [data-testid="works-rail-line"]`,
        )
        .evaluateAll((found, want) => {
          for (const one of found) {
            const words = `${one.textContent ?? ""} ${one.getAttribute("title") ?? ""}`;
            if (words.includes(want))
              return (
                one.getAttribute("data-work") ??
                one.getAttribute("data-rail-work")
              );
          }
          return null;
        }, title),
    isDone: (found) => found !== null,
    timeoutMs: POLL_TIMEOUT,
    onTick: async () => {
      inventoryAtTimeout = await transcriptInventory(world);
    },
    onTimeout: (_last, ms) =>
      new Error(
        `no card for ${JSON.stringify(title)} after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
      ),
  });
  if (id === null) throw new Error("the work card carries no id");
  world.workId = id;
}

/** THE WORK'S MODEL QUESTION, on the work's face — the form a person
 *  answers it in, without picking the work. */
async function modelQuestion(world: KoluWorld) {
  await showWorkCard(world);
  const ask = workCard(world).locator('[data-testid="work-question"]');
  await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  return ask;
}

/** THE HOST'S OWN WORDS, on the question: it could not list, and says why. */
Then(
  "the work's model question should say the host could not list its models",
  async function (this: KoluWorld) {
    const ask = await modelQuestion(this);
    const said = ask.locator('[data-testid="conductor-ask-failed"]');
    await said.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.ok(
      (await said.innerText()).includes(FIXTURE_LIST_FAILS),
      `the question says ${JSON.stringify(await said.innerText())}, not the host's words`,
    );
  },
);

/** ... and beside them, what a harness with no list gets: a model run before,
 *  already the answer, and a box to type another. */
Then(
  "the work's model question should offer {string} from before, and a box",
  async function (this: KoluWorld, model: string) {
    const ask = await modelQuestion(this);
    const chip = ask.locator(
      `[data-testid="conductor-ask-option"][data-value="${model}"]`,
    );
    await chip.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.notEqual(
      await chip.getAttribute("data-active"),
      null,
      `${model}, the model run before, is not already the answer`,
    );
    await ask
      .locator('[data-testid="conductor-ask-other"]')
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

When(
  "I answer the work's model question by typing {string} on the card",
  async function (this: KoluWorld, model: string) {
    const ask = await modelQuestion(this);
    await ask.locator('[data-testid="conductor-ask-other"]').fill(model);
    await ask.locator('[data-testid="conductor-ask-submit"]').click();
  },
);

/** A LONG LIST AT REST: exactly these models drawn, in this order, the first
 *  one already the answer, and one line saying how many more there are. */
Then(
  "the work's model question should show only {string}, and {int} more",
  async function (this: KoluWorld, models: string, more: number) {
    const want = models.split(",").map((one) => one.trim());
    const ask = await modelQuestion(this);
    let last = { drawn: [] as string[], active: [] as string[], more: "" };
    await pollFor({
      observe: async () => {
        last = {
          drawn: await ask
            .locator('[data-testid="conductor-ask-option"]')
            .evaluateAll((all) =>
              all.map((one) => one.getAttribute("data-value") ?? ""),
            ),
          active: await ask
            .locator('[data-testid="conductor-ask-option"][data-active]')
            .evaluateAll((all) =>
              all.map((one) => one.getAttribute("data-value") ?? ""),
            ),
          more:
            (await ask
              .locator('[data-testid="conductor-ask-more"]')
              .getAttribute("data-hidden", { timeout: 1_000 })
              .catch(() => null)) ?? "",
        };
        return last;
      },
      isDone: (now) =>
        JSON.stringify(now.drawn) === JSON.stringify(want) &&
        now.active.length === 1 &&
        want.includes(now.active[0] ?? "") &&
        now.more === String(more),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, ms) =>
        new Error(
          `the model question never drew only ${JSON.stringify(want)} with ${more} more after ${ms}ms; it drew ${JSON.stringify(last)}`,
        ),
    });
  },
);

When(
  "I search the work's model question for {string}",
  async function (this: KoluWorld, text: string) {
    const ask = await modelQuestion(this);
    await ask.locator('[data-testid="conductor-ask-search"]').fill(text);
  },
);

Then(
  "the work's model question should find {string}",
  async function (this: KoluWorld, model: string) {
    const ask = await modelQuestion(this);
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${model}"]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

/** A MODEL THE REST STATE DID NOT DRAW, reached through the search and
 *  picked; then the box is cleared, as a person does once they have it. */
When(
  "I pick {string} from the search of the work's model question",
  async function (this: KoluWorld, model: string) {
    const ask = await modelQuestion(this);
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${model}"]`)
      .click({ timeout: POLL_TIMEOUT });
    await ask.locator('[data-testid="conductor-ask-search"]').fill("");
  },
);

When("I send the work's model question", async function (this: KoluWorld) {
  const ask = await modelQuestion(this);
  await ask.locator('[data-testid="conductor-ask-submit"]').click();
});

/** WHAT KOLU TYPED to start the member — the `ran` its `lifecycle_create`
 *  answered with, as the conversation was told it. */
Then(
  "the conductor should say it ran {string}",
  async function (this: KoluWorld, command: string) {
    let inventoryAtTimeout = "(not observed)";
    await pollFor({
      observe: () =>
        this.page
          .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
          .evaluateAll((rows) => rows.map((row) => row.textContent ?? "")),
      isDone: (rows) =>
        rows.some((text) => text.includes("ran:") && text.includes(command)),
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        inventoryAtTimeout = await transcriptInventory(this);
      },
      onTimeout: (_last, ms) =>
        new Error(
          `the conductor never said it ran ${JSON.stringify(command)} after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
        ),
    });
  },
);

/** THE SAME QUESTION, from the two places the human may answer it. Both faces
 *  draw the WORK'S OWN DECISION — one record, several faces — so these two
 *  steps differ only in which one they press. */
When(
  "I answer the work's question with {string} on the card",
  async function (this: KoluWorld, value: string) {
    // The question is on the work's face — a person answers it where the
    // work stands, without picking it.
    await showWorkCard(this);
    const ask = workCard(this).locator('[data-testid="work-question"]');
    await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${value}"]`)
      .click();
    await ask.locator('[data-testid="conductor-ask-submit"]').click();
  },
);

When(
  "I answer the work's question with {string} in the chat",
  async function (this: KoluWorld, value: string) {
    // The chat's copy is the question drawn where it was asked: a row of the
    // transcript, answering the same decision the card does.
    await showChat(this);
    const ask = this.page
      .locator(`${TRANSCRIPT} [data-testid="work-question"][data-from="chat"]`)
      .last();
    await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${value}"]`)
      .click();
    await ask.locator('[data-testid="conductor-ask-submit"]').click();
  },
);

Then("the work should have no open question", async function (this: KoluWorld) {
  await waitForCount(this, `${WORK_COLUMN} [data-testid="work-question"]`, 0);
});

/** The card is SHUT — no press on its head has opened it — and the work's
 *  question is on it, as the form a person answers. */
async function shutCardQuestion(world: KoluWorld) {
  await showWorkColumn(world);
  const card = workCard(world);
  await card.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  assert.equal(
    await card.getAttribute("data-open"),
    null,
    "the work's card is open, so this is not the shut card's question",
  );
  const ask = card.locator('[data-testid="work-question"][data-from="card"]');
  await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  return ask;
}

Then(
  "the shut work card should show the work's question",
  async function (this: KoluWorld) {
    await shutCardQuestion(this);
  },
);

Then(
  "the work's card should describe the option {string} as {string}",
  async function (this: KoluWorld, value: string, description: string) {
    // WHAT THE OPTION MEANS, on the card's own copy of the question — read
    // off the element the option draws it in, which has to be visible. The
    // option is found by what it sends: the card may draw other questions.
    const drawn = workCard(this).locator(
      `[data-testid="work-question"][data-from="card"] [data-testid="conductor-ask-option"][data-value="${value}"] [data-testid="conductor-ask-option-description"]`,
    );
    await waitForValue(
      `the description the work's card draws on the option "${value}"`,
      async () =>
        (await drawn.count()) === 0 || !(await drawn.first().isVisible())
          ? "(no description drawn)"
          : ((await drawn.first().textContent()) ?? "").trim(),
      description,
    );
  },
);

/** ANSWERED WHERE IT STANDS: the shut card's own form, pressed without
 *  opening the card first — which is the whole of what this step adds over
 *  "on the card". */
When(
  "I answer the work's question with {string} on the shut card",
  async function (this: KoluWorld, value: string) {
    const ask = await shutCardQuestion(this);
    await ask
      .locator(`[data-testid="conductor-ask-option"][data-value="${value}"]`)
      .click();
    await ask.locator('[data-testid="conductor-ask-submit"]').click();
  },
);

/** THE WORK GETS AN IMPLEMENTOR — a real `lifecycle_create` on the fleet face
 *  carrying the work and the role, in the work's own repo, running the lazy
 *  omp stand-in: an agent that is UP with no transcript at all, which is the
 *  `ready` kolu records for a member coming up.
 *
 *  kolu builds the implementor's command itself (`claude --model …`, from the
 *  work's setup) and types it, so the stand-in is left in the floor's RELAY
 *  for that `claude` to exec — built here because only the test process knows
 *  its absolute path (the harness seeds a renamed bash per worker). */
When(
  "I ask the conductor to run the implementor in the work's repo",
  async function (this: KoluWorld) {
    const bin = process.env.KOLU_FAKE_OMP_BIN;
    if (!bin) throw new Error("KOLU_FAKE_OMP_BIN must be set");
    const ompDir = process.env.KOLU_OMP_DIR;
    if (!ompDir) throw new Error("KOLU_OMP_DIR must be set");
    const repo = workRepo(this);
    const fixture = mintOmpTranscriptPath({ ompDir, cwd: repo });
    agentSessions.set("implementor", fixture);
    // The program only has to be somewhere the repo is not, so the worktree
    // stays the work's own files: beside the relay, in the fixture's own
    // private temp directory.
    const program = path.join(
      path.dirname(fixtureClaudeRelay()),
      "omp-stand-in.sh",
    );
    fs.writeFileSync(
      program,
      ompMockPayload({
        breadcrumbDir: path.join(ompDir, "terminal-sessions"),
        transcriptPath: fixture.transcriptPath,
        // Never staged: this scenario moves the session itself, the way a
        // session kolu merely FINDS moves. The path only has to be somewhere
        // the repo is not.
        stagePath: path.join(os.tmpdir(), `kolu-work-stage-${process.pid}`),
      }),
    );
    await runImplementor(this, `${bin} ${program}`);
  },
);

/** THE PLANNER, the same way: a real `lifecycle_create` with the planner's
 *  role, running its own omp stand-in with a session file of its own beside
 *  the implementor's — two agents in one worktree are two omp sessions —
 *  started in `repo`. */
async function runPlannerIn(world: KoluWorld, repo: string): Promise<void> {
  const bin = process.env.KOLU_FAKE_OMP_BIN;
  if (!bin) throw new Error("KOLU_FAKE_OMP_BIN must be set");
  const ompDir = process.env.KOLU_OMP_DIR;
  if (!ompDir) throw new Error("KOLU_OMP_DIR must be set");
  const beside = mintOmpTranscriptPath({ ompDir, cwd: repo });
  // ITS OWN SESSION FILE, and its own id in the name: a worktree can hold a
  // planner and an implementor, and one scenario several of each.
  const fixture = {
    transcriptPath: path.join(
      path.dirname(beside.transcriptPath),
      `2026-09-14T17-07-13-000Z_${beside.sessionId}.jsonl`,
    ),
    sessionId: beside.sessionId,
  };
  agentSessions.set("planner", fixture);
  const program = path.join(
    path.dirname(fixtureClaudeRelay()),
    "omp-planner-stand-in.sh",
  );
  fs.writeFileSync(
    program,
    ompMockPayload({
      breadcrumbDir: path.join(ompDir, "terminal-sessions"),
      transcriptPath: fixture.transcriptPath,
      stagePath: path.join(
        os.tmpdir(),
        `kolu-work-stage-planner-${process.pid}`,
      ),
    }),
  );
  plannerTerminalId = await runMember(
    world,
    "planner",
    `${bin} ${program}`,
    repo,
  );
}

When(
  "I ask the conductor to run the planner in the work's repo",
  async function (this: KoluWorld) {
    await runPlannerIn(this, workRepo(this));
  },
);

/** ... or in ANOTHER repository: a member may stand anywhere, and lends the
 *  work nothing from there. */
When(
  "I ask the conductor to run the planner in the other repo",
  async function (this: KoluWorld) {
    assert.ok(otherRepoDir, "this scenario never made another repo");
    await runPlannerIn(this, otherRepoDir);
  },
);

/** THE PLANNER'S OWN TERMINAL CARRIES ITS OWN BRANCH'S PR — a true fact about
 *  that terminal, read off its tile's title, where kolu draws the PR of the
 *  branch the terminal stands on. A scenario that says the card takes nothing
 *  from it shows first that there was something to take. */
Then(
  "the planner's own terminal should show its pull request {string}",
  async function (this: KoluWorld, number: string) {
    const id = plannerTerminalId;
    assert.ok(id, "this scenario never ran a planner");
    const pr = this.page.locator(
      `[data-testid="canvas-tile"][data-terminal-id="${id}"] :is([data-testid="terminal-meta-pr"], [data-testid="terminal-meta-pr-compact"])`,
    );
    await pollFor({
      observe: async () =>
        (await pr.allTextContents()).map((text) => text.trim()).join(" | "),
      isDone: (said) => said.includes(number),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (said, ms) =>
        new Error(
          `the planner's tile never showed pull request ${number} after ${ms}ms; its title's PR reads ${JSON.stringify(said)}`,
        ),
    });
  },
);

/** THE CONDUCTOR RUNS THE WORK'S IMPLEMENTOR, and kolu types its command —
 *  whose stand-in `claude` execs `relay` (`agentDistroFixture.ts`). Answers
 *  the new terminal's id, as the Conductor's reply names it, and makes it the
 *  member every `… the member terminal` assertion is about. */
export async function runImplementor(
  world: KoluWorld,
  relay: string,
): Promise<string> {
  const said = await runMember(world, "implementor", relay);
  world.memberTerminalId = said;
  // Every `… the member terminal` assertion below is about this one.
  world.watchedTerminalId = said;
  return said;
}

/** THE CONDUCTOR RUNS ONE OF THE WORK'S MEMBERS, in `repo` (the work's own,
 *  unless a scenario says), and answers the terminal it made — the `ran:`
 *  this prompt was answered with, not an earlier one's. */
async function runMember(
  world: KoluWorld,
  role: AgentRole,
  relay: string,
  repo: string = workRepo(world),
): Promise<string> {
  fs.writeFileSync(fixtureClaudeRelay(), relay);
  await enterConductor(world);
  const ran = async (): Promise<ReadonlyArray<string>> => {
    const rows = await world.page
      .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
      .evaluateAll((all) => all.map((row) => row.textContent ?? ""));
    return rows.flatMap((text) => {
      const ref = /ran:[\s\S]*?\blocal\/([0-9a-f-]{36})\b/.exec(text);
      return ref?.[1] ? [ref[1]] : [];
    });
  };
  const before = (await ran()).length;
  await sendPrompt(world, `run the ${role} in ${repo}`);
  let inventoryAtTimeout = "(not observed)";
  const said = await pollFor({
    observe: async () => {
      const all = await ran();
      return all.length > before ? (all.at(-1) ?? null) : null;
    },
    isDone: (ref) => ref !== null,
    timeoutMs: POLL_TIMEOUT,
    onTick: async () => {
      inventoryAtTimeout = await transcriptInventory(world);
    },
    onTimeout: (_last, ms) =>
      new Error(
        `the conductor never answered with the ${role} it made for the work after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
      ),
  });
  if (said === null) throw new Error("no terminal ref was answered");
  return said;
}

function sessionOf(role: AgentRole): {
  transcriptPath: string;
  sessionId: string;
} {
  const session = agentSessions.get(role);
  assert.ok(session, `no ${role} was started in this scenario`);
  return session;
}

/** THE AGENT TAKES A PROMPT. The session file appears with the entries a real
 *  omp materializes for a session already thinking — the same bytes the
 *  stand-in would append had a person typed into it, written here because the
 *  keyboard belongs to the conversation by now (the `found session` case the
 *  Claude scenarios write the same way). */
const startsWorking = (role: AgentRole) => () => {
  stageOmpPrompt(sessionOf(role).transcriptPath, "thinking");
};

/** ... and STOPS, by appending the entries that end a turn — the honest
 *  production channel: an append to the live transcript, no rewrite. */
const stops = (role: AgentRole) => () => {
  updateOmpFixture(sessionOf(role), "waiting");
};

When("the implementor's agent starts working", startsWorking("implementor"));
When("the implementor's agent stops", stops("implementor"));
When("the planner's agent starts working", startsWorking("planner"));
When("the planner's agent stops", stops("planner"));
/** THE AGENT'S OWN TASK LIST, appended to the live transcript the agent
 *  materialized — the count the card draws (`Building · 7/12`). */
When(
  "the implementor's agent reports {int} tasks with {int} done",
  (total: number, done: number) => {
    appendOmpTodoList(sessionOf("implementor"), total, done);
  },
);

/** THE CONDUCTOR HANDS THE WORK TO A MEMBER, by speaking to it — the
 *  fixture's `tell the <role> <words>`, a real `agent_say` that kolu records
 *  as `told` when that member was not holding the work. */
When(
  "I ask the conductor to tell the planner {string}",
  async function (this: KoluWorld, words: string) {
    await enterConductor(this);
    await sendPrompt(this, `tell the planner ${words}`);
  },
);
When(
  "I ask the conductor to tell the implementor {string}",
  async function (this: KoluWorld, words: string) {
    await enterConductor(this);
    await sendPrompt(this, `tell the implementor ${words}`);
  },
);

/** A FILE IN THE WORKTREE. `.waterfall/` is where a waterfall's plan lands,
 *  and kolu lists that directory after a member's state changes — so this is
 *  the whole of the arrangement: the file exists, and the next change rings. */
When(
  "the implementor writes {string} into the work's repo",
  async function (this: KoluWorld, file: string) {
    const full = path.join(workRepo(this), file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(
      full,
      "# The plan\n\n1. Read the parser\n2. Rewrite it\n3. Open the PR\n",
    );
  },
);

/** STATE THE PULL REQUEST, and hurry the sensor honestly: with a PUSH. padi
 *  asks again about a work's PR on a 30-second recheck OR the moment its
 *  repository's remote side moves (a push, a fetch, a remote edit). A file
 *  save or a commit alone asks nothing, because neither can move a pull
 *  request. Waiting out the recheck would cost half a minute per step, so
 *  each statement commits on the work's branch and pushes it: the branch's
 *  remote-tracking ref moves, gh is asked again, and it answers what the
 *  scenario just wrote.
 *
 *  EVERY statement pushes, the first included. A terminal already on the
 *  branch holds the answer gh gave before, and a work joining that branch is
 *  handed it rather than asking again. Back-to-back statements land about
 *  5 s apart, the least gap kolu leaves between two asks about one branch. */
function restatePullRequest(world: KoluWorld, pr: PrFixture): void {
  const repo = workRepo(world);
  statedPr = pr;
  statePullRequest(repo, pr);
  // GH IS ASKED FROM THE BRANCH'S CHECKOUT, which a scenario may have moved
  // into a linked worktree — so the fixture is stated where gh will read it,
  // and the commit is made on the branch there.
  const at = world.workWorktreeDir;
  if (at !== undefined) statePullRequest(at, pr);
  const checkout = at ?? repo;
  run(
    "git",
    ["commit", "--allow-empty", "-q", "-m", "restate the PR"],
    checkout,
  );
  pushWorkBranch(world, checkout);
}

function statedPullRequest(): PrFixture {
  assert.ok(statedPr, "this scenario has not opened a pull request yet");
  return statedPr;
}

When(
  "the work's pull request opens as #{int} {string}",
  async function (this: KoluWorld, number: number, title: string) {
    restatePullRequest(this, { number, title, state: "open", checks: [] });
  },
);

/** ... as a DRAFT: still being built, so not up for review. GitHub's merge
 *  state for it is the fixture's default `CLEAN`, which is what GitHub says
 *  for a draft nothing is in the way of. */
When(
  "the work's pull request opens as draft #{int} {string}",
  async function (this: KoluWorld, number: number, title: string) {
    restatePullRequest(this, {
      number,
      title,
      state: "open",
      checks: [],
      draft: true,
    });
  },
);

/** Every check passes, and GitHub says nothing is in the way (`CLEAN`). */
When(
  "the work's pull request passes its checks",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      checks: [
        { name: "build", outcome: "pass" },
        { name: "tests", outcome: "pass" },
      ],
      mergeState: "CLEAN",
    });
  },
);

/** A check fails: the run is over and red, and the work is back with
 *  whoever holds it. */
When(
  "the work's pull request fails its checks",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      checks: [
        { name: "build", outcome: "fail" },
        { name: "tests", outcome: "pass" },
      ],
    });
  },
);

/** The author marks the draft ready for review — the one thing that moves. */
When(
  "the work's pull request is marked ready for review",
  async function (this: KoluWorld) {
    restatePullRequest(this, { ...statedPullRequest(), draft: false });
  },
);

When(
  "the work's pull request starts its checks",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      checks: [
        { name: "build", outcome: "pending" },
        { name: "tests", outcome: "pending" },
      ],
    });
  },
);

/** GREEN CHECKS ARE NOT GREEN while GitHub would still refuse the merge —
 *  here because the branch's rules want a review nobody has given. */
When(
  "the work's pull request goes green but GitHub still wants a review",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      checks: [
        { name: "build", outcome: "pass" },
        { name: "tests", outcome: "pass" },
      ],
      mergeState: "BLOCKED",
      review: "REVIEW_REQUIRED",
    });
  },
);

/** ... and the review lands: GitHub would merge it now. */
When(
  "GitHub lets the work's pull request merge",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      mergeState: "CLEAN",
      review: "APPROVED",
    });
  },
);

/** A PUSH — a new head commit, with its checks starting over. The one thing
 *  that makes a second `checks-running` real news rather than the same
 *  reading again: a work's timeline holds one check event per kind per
 *  commit, so without the new oid this would be silent. */
When(
  "the work's pull request is pushed to a new commit",
  async function (this: KoluWorld) {
    restatePullRequest(this, {
      ...statedPullRequest(),
      head: "9b7e3d1aa5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5",
      checks: [
        { name: "build", outcome: "pending" },
        { name: "tests", outcome: "pending" },
      ],
    });
  },
);

When("the work's pull request is merged", async function (this: KoluWorld) {
  restatePullRequest(this, { ...statedPullRequest(), state: "merged" });
});

/** THE CARD SAYS DRAFT in both places it names the PR: the line under its
 *  title and its Pull request section. */
Then(
  "the work card should say its pull request is a draft",
  async function (this: KoluWorld) {
    const putBack = await pickToRead(this);
    const pr = statedPullRequest();
    const card = workCard(this);
    const read = async () => ({
      subtitle: (
        (await card
          .locator('[data-testid="work-subtitle"]')
          .textContent({ timeout: 1_000 })
          .catch(() => null)) ?? ""
      )
        .replace(/\s+/g, " ")
        .trim(),
      state: await card
        .locator('[data-testid="work-pr-state"]')
        .evaluate(
          (el) => ({
            draft: el.getAttribute("data-draft"),
            text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
          }),
          undefined,
          { timeout: 1_000 },
        )
        .catch(() => null),
    });
    await pollFor({
      observe: read,
      isDone: (seen) =>
        seen.subtitle.includes(`draft PR #${pr.number}`) &&
        seen.state?.draft === "true" &&
        seen.state.text.includes("draft"),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the card did not say #${pr.number} is a draft: ${JSON.stringify(last)}`,
        ),
    });
    await putBack();
  },
);

/** Gives a reading a few frames to reach the bell before a sound count is
 *  read. */
export async function letTheBellDecide(world: KoluWorld): Promise<void> {
  for (let frame = 0; frame < 6; frame += 1) await world.waitForFrame();
}

Then(
  "the Conductor's bell should have had its frames to decide",
  async function (this: KoluWorld) {
    await letTheBellDecide(this);
  },
);

/** THE TIMELINE AS DRAWN on this scenario's card — every event's kind, who
 *  it is by, and its words. Quoted on a failure, because "no `merged` event"
 *  names a symptom while the list names the cause (nothing observed at all,
 *  or the wrong thing). Read off `workCard`, never the whole column: the
 *  worker's one server keeps every earlier scenario's works, and two of them
 *  can have written the same file. */
async function timelineInventory(world: KoluWorld): Promise<string> {
  const events = await workCard(world)
    .locator('[data-testid="work-event"]')
    .evaluateAll((all) =>
      all.map(
        (event) =>
          `${event.getAttribute("data-kind")}/${event.getAttribute("data-by")} ${JSON.stringify(
            (event.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
          )}`,
      ),
    );
  if (events.length > 0) return events.join(" | ");
  // NO EVENTS AT ALL is a statement about the card, not the record: say how
  // the card stood — its shape, whether it is picked, which view is in front
  // and what its timeline is showing — so the failure names where to look.
  const card = await workCard(world)
    .evaluate(
      (el) => {
        const timeline = el.querySelector('[data-testid="work-timeline"]');
        const whole = el.querySelector('[data-testid="work-timeline-whole"]');
        return [
          `shape=${el.getAttribute("data-shape")}`,
          `open=${el.hasAttribute("data-open")}`,
          `view=${el.getAttribute("data-view")}`,
          `timeline=${timeline === null ? "none" : `${timeline.getAttribute("data-view")}/${timeline.getAttribute("data-stage")}`}`,
          `whole=${whole === null ? "none" : `${whole.getAttribute("aria-expanded")} ${JSON.stringify((whole.textContent ?? "").trim())}`}`,
        ].join(" ");
      },
      undefined,
      { timeout: 1_000 },
    )
    .catch(() => "no card on screen");
  return `(no events; ${card})`;
}

/** Events of one kind on this scenario's card whose text holds `contains`
 *  (empty matches them all). */
function timelineEvents(
  world: KoluWorld,
  kind: string,
  contains: string,
): Promise<number> {
  return workCard(world)
    .locator(`[data-testid="work-event"][data-kind="${kind}"]`)
    .evaluateAll(
      (all, want) =>
        all.filter((event) => (event.textContent ?? "").includes(want)).length,
      contains,
    );
}

/** KEEP THE CARD OPEN, ITS WHOLE TIMELINE OUT, while something is waited
 *  for. A work that ENDS while a poll runs is re-drawn below the line, in the
 *  collapsed `Finished` section — so a card that was open a moment ago has no
 *  timeline on screen at all, and the wait would time out saying the event
 *  never arrived when what moved was the card. And an open card shows ONE
 *  stage of its timeline, so a step about the timeline unfolds the whole of
 *  it.
 *
 *  NOTHING HERE WAITS LONGER THAN {@link NUDGE}: every look and every press
 *  gives up after it, and a press that gives up is tried again on the poll's
 *  next tick. These elements come and go under the poll — a picked work whose
 *  terminal comes up turns from Details to Terminals and takes the
 *  whole-timeline button out of the page, and a work that ends takes its
 *  card below the line — so a look or a press left on the default limit
 *  waited the step's whole timeout for an element that was not coming back,
 *  and the poll calling this ran out after one tick. The presses stay
 *  locator clicks, so a covered or hidden button is still not pressed. */
export async function keepWorkCardOpen(world: KoluWorld): Promise<void> {
  const card = workCard(world);
  /** Press `button` unless it is not on the page, or its `attribute` already
   *  says "true" — and not at all when the look itself gave up. `count()`
   *  first, which does not wait: a button that is not there answers at once
   *  rather than after the look's whole second. */
  const pressUnlessOn = async (button: Locator, attribute: string) => {
    if ((await button.count()) === 0) return;
    const state = await button
      .getAttribute(attribute, NUDGE)
      .catch(() => "gone");
    if (state !== "true" && state !== "gone")
      await button.click(NUDGE).catch(() => {});
  };
  if (await card.isVisible().catch(() => false)) {
    const open = await card
      .getAttribute("data-open", NUDGE)
      .catch(() => "gone");
    if (open === null)
      await card
        .locator('[data-testid="work-card-head"]')
        .click({ ...NUDGE, position: { x: 12, y: 12 } })
        .catch(() => {});
    // The view switch is the picked work's, in the column; the whole timeline
    // is this card's.
    await pressUnlessOn(
      world.page.locator(
        `${WORK_COLUMN} [data-testid="work-view"][data-view="details"]`,
      ),
      "aria-pressed",
    );
    await pressUnlessOn(
      card.locator('[data-testid="work-timeline-whole"]'),
      "aria-expanded",
    );
    return;
  }
  await pressUnlessOn(
    world.page.locator(`${WORK_COLUMN} [data-testid="work-finished-toggle"]`),
    "aria-expanded",
  );
}

/** How long one look or one press in {@link keepWorkCardOpen} may wait: one
 *  second, against a poll that ticks every quarter of one. */
const NUDGE = { timeout: 1_000 } as const;

async function waitForTimelineEvent(
  world: KoluWorld,
  kind: string,
  contains: string,
): Promise<void> {
  const putBack = await pickToRead(world);
  await keepWorkCardOpen(world);
  let inventoryAtTimeout = "(not observed)";
  await pollFor({
    observe: () => timelineEvents(world, kind, contains),
    isDone: (seen) => seen > 0,
    timeoutMs: POLL_TIMEOUT,
    onTick: async () => {
      await keepWorkCardOpen(world);
      inventoryAtTimeout = await timelineInventory(world);
    },
    onTimeout: (_last, ms) =>
      new Error(
        `no ${JSON.stringify(kind)} event${contains === "" ? "" : ` about ${JSON.stringify(contains)}`} after ${ms}ms; the timeline holds ${inventoryAtTimeout}`,
      ),
  });
  await putBack();
}

Then(
  "the work's timeline should show a/an {string} event",
  async function (this: KoluWorld, kind: string) {
    await waitForTimelineEvent(this, kind, "");
  },
);

Then(
  "the work's timeline should show a {string} event saying {string}",
  async function (this: KoluWorld, kind: string, says: string) {
    await waitForTimelineEvent(this, kind, says);
  },
);

/** NOTHING BUT WHAT WAS OBSERVED. An instant, not a wait: the claim is that
 *  the event is not there NOW, before the thing it would report has happened. */
Then(
  "the work's timeline should show no {string} event",
  async function (this: KoluWorld, kind: string) {
    const putBack = await pickToRead(this);
    await keepWorkCardOpen(this);
    assert.equal(
      await timelineEvents(this, kind, ""),
      0,
      `the timeline already holds a ${JSON.stringify(kind)} event before anything could have observed one: ${await timelineInventory(this)}`,
    );
    await putBack();
  },
);

/** HOW MANY, which is the whole question a check event answers badly when
 *  two members read one pull request: the count must follow what HAPPENED
 *  (one run per commit), not how often kolu looked. */
Then(
  "the work's timeline should show {int} {string} events",
  async function (this: KoluWorld, many: number, kind: string) {
    const putBack = await pickToRead(this);
    await keepWorkCardOpen(this);
    let inventoryAtTimeout = "(not observed)";
    await pollFor({
      observe: () => timelineEvents(this, kind, ""),
      isDone: (seen) => seen >= many,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        await keepWorkCardOpen(this);
        inventoryAtTimeout = await timelineInventory(this);
      },
      onTimeout: (last, ms) =>
        new Error(
          `${last} ${JSON.stringify(kind)} events after ${ms}ms, wanted ${many}; the timeline holds ${inventoryAtTimeout}`,
        ),
    });
    assert.equal(
      await timelineEvents(this, kind, ""),
      many,
      `the timeline holds more ${JSON.stringify(kind)} events than the ${many} things that happened: ${await timelineInventory(this)}`,
    );
    await putBack();
  },
);

Then(
  "the work card should name the pull request {string}",
  async function (this: KoluWorld, pr: string) {
    const putBack = await pickToRead(this);
    await pollFor({
      observe: async () =>
        (
          (await workCard(this)
            .locator('[data-testid="work-pr"]')
            .textContent({ timeout: 1_000 })
            .catch(() => null)) ?? "(no pull request on the card)"
        )
          .replace(/\s+/g, " ")
          .trim(),
      isDone: (seen) => seen.includes(pr),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `the card never named ${JSON.stringify(pr)}; after ${ms}ms it said ${JSON.stringify(last)}`,
        ),
    });
    await putBack();
  },
);

/** GITHUB'S MERGE ANSWER, as the Pull request section carries it: the
 *  reason word on the line (`can`, `review`, `behind`, `unsettled`, …), never
 *  the sentence. */
Then(
  "the work's pull request section should give GitHub's merge answer as {string}",
  async function (this: KoluWorld, reason: string) {
    const putBack = await pickToRead(this);
    await pollFor({
      observe: async () =>
        (await workCard(this)
          .locator('[data-testid="work-pr"] [data-testid="work-pr-merge"]')
          .getAttribute("data-merge", { timeout: 1_000 })
          .catch(() => null)) ?? "(no merge answer on the card)",
      isDone: (seen) => seen === reason,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `the pull request section never gave ${JSON.stringify(reason)}; after ${ms}ms it gave ${JSON.stringify(last)}`,
        ),
    });
    await putBack();
  },
);

/** ... and the timeline row for it, by the same reason word. */
Then(
  "the work's timeline should show GitHub's merge answer as {string}",
  async function (this: KoluWorld, reason: string) {
    const putBack = await pickToRead(this);
    let inventoryAtTimeout = "(not observed)";
    await pollFor({
      observe: async () => {
        await keepWorkCardOpen(this);
        return workCard(this)
          .locator(
            `[data-testid="work-event"][data-kind="merge-state"][data-merge="${reason}"]`,
          )
          .count();
      },
      isDone: (seen) => seen > 0,
      timeoutMs: POLL_TIMEOUT,
      onTick: async () => {
        inventoryAtTimeout = await timelineInventory(this);
      },
      onTimeout: (_last, ms) =>
        new Error(
          `no merge answer ${JSON.stringify(reason)} after ${ms}ms; the timeline holds ${inventoryAtTimeout}`,
        ),
    });
    await putBack();
  },
);

/** THE MAP SAYS WHERE THE WORK IS: the stage ringed as `now`. */
Then(
  "the work's stage map should be at {string}",
  async function (this: KoluWorld, stage: string) {
    // THE MAP IS THE PICKED WORK'S: the board card says its column, and the
    // map lives on the work that is opened.
    const putBack = await pickToRead(this);
    const map = workCard(this).locator('[data-testid="stage-map"]');
    await pollFor({
      observe: () =>
        map
          .locator('[data-testid="stage"][data-state="now"]')
          .getAttribute("data-stage", { timeout: 1_000 })
          .catch(() => null),
      isDone: (seen) => seen === stage,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `the map was at ${JSON.stringify(last)} after ${ms}ms, not ${JSON.stringify(stage)}`,
        ),
    });
    await putBack();
  },
);

/** EVERY STAGE IS NAMED ON THE MAP, and exactly one is emphasised: the
 *  stage the work is in. */
Then(
  "the work's stage map should name every stage and emphasise {string}",
  async function (this: KoluWorld, label: string) {
    const putBack = await pickToRead(this);
    const map = workCard(this).locator('[data-testid="stage-map"]');
    const LABELS = ["Plan", "Approve", "Build", "Review", "Checks", "Merge"];
    await pollFor({
      observe: () =>
        map.evaluate((el) => ({
          labels: Array.from(
            el.querySelectorAll('[data-testid="stage-label"]'),
          ).map((one) => (one.textContent ?? "").trim()),
          emphasised: Array.from(
            el.querySelectorAll('[data-testid="stage-label"][data-emphasis]'),
          ).map((one) => (one.textContent ?? "").trim()),
        })),
      isDone: (seen) =>
        LABELS.every((one) => seen.labels.includes(one)) &&
        seen.emphasised.length === 1 &&
        seen.emphasised[0] === label,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (seen, ms) =>
        new Error(
          `after ${ms}ms the stage map reads ${JSON.stringify(seen)}, not every stage named with only ${JSON.stringify(label)} emphasised`,
        ),
    });
    await putBack();
  },
);

/** THE MAP'S TEXT IS WHOLE, not cut: every stage name and every duration
 *  drawn in its box — the time in hand inside the ring too — fits
 *  (`scrollWidth` against `clientWidth`, which is the browser's layout, not
 *  a class name). Each is a block in a box of fixed width, which is what
 *  makes the two widths comparable. */
Then(
  "every stage label and time should be whole",
  async function (this: KoluWorld) {
    const putBack = await pickToRead(this);
    const map = workCard(this).locator('[data-testid="stage-map"]');
    await pollFor({
      observe: () =>
        map.evaluate((el) =>
          Array.from(
            el.querySelectorAll(
              '[data-testid="stage-label"], [data-testid="stage-time"], [data-testid="stage-now"]',
            ),
          ).map((one) => ({
            text: (one.textContent ?? "").trim(),
            scroll: one.scrollWidth,
            client: one.clientWidth,
          })),
        ),
      isDone: (all) =>
        all.length > 0 && all.every((one) => one.scroll <= one.client + 1),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (all, ms) =>
        new Error(
          `after ${ms}ms a stage label or time is cut: ${all
            .map(
              (one) =>
                `${JSON.stringify(one.text)} ${one.scroll}>${one.client}`,
            )
            .join(" / ")}`,
        ),
    });
    await putBack();
  },
);

/** THE LINE IS ONE LINE, drawn by each row from its own top to its own
 *  bottom — so a row whose list is unfolded, and the gap after a long wait,
 *  are both covered. The browser's boxes decide it, not a class name. */
Then(
  "the timeline's line should run unbroken",
  async function (this: KoluWorld) {
    await showWorkColumn(this);
    const boxes = await workCard(this)
      .locator('[data-testid="work-timeline"] > ul > li')
      .evaluateAll((rows) =>
        rows.map((row) => {
          const rail = row.querySelector(
            ':scope > [data-testid="timeline-rail"]',
          );
          const own = row.getBoundingClientRect();
          const line = rail?.getBoundingClientRect();
          return {
            top: own.top,
            bottom: own.bottom,
            railTop: line?.top ?? null,
            railBottom: line?.bottom ?? null,
          };
        }),
      );
    assert.ok(boxes.length > 1, "the timeline has no two rows to join");
    for (let i = 0; i < boxes.length - 1; i += 1) {
      const row = boxes[i];
      const next = boxes[i + 1];
      assert.ok(
        row !== undefined && next !== undefined,
        "a row box is missing",
      );
      assert.ok(
        row.railBottom === null || row.railBottom >= next.top - 1,
        `the line stops at ${row.railBottom} but the next row starts at ${next.top} — a gap in the timeline`,
      );
    }
  },
);

/** THE MAP IS THE TIMELINE'S INDEX: a press on a stage shows that stage. */
When(
  "I press the {string} stage on the work's map",
  async function (this: KoluWorld, stage: string) {
    await openWorkCard(this);
    await workCard(this)
      .locator(
        `[data-testid="stage-map"] [data-testid="stage"][data-stage="${stage}"] [data-testid="stage-cell"]`,
      )
      .click();
  },
);

/** ... and the open card shows that stage's events and no other's: fewer
 *  than the whole timeline, and the stage pressed. */
Then(
  "the work card should show only its {string} events",
  async function (this: KoluWorld, stage: string) {
    const card = workCard(this);
    const timeline = card.locator(
      `[data-testid="work-timeline"][data-view="stage"][data-stage="${stage}"]`,
    );
    await timeline.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const shown = await timeline.locator('[data-testid="work-event"]').count();
    assert.ok(shown > 0, `the ${stage} stage shows no events`);
    const whole = (
      (await timeline
        .locator('[data-testid="work-timeline-whole"]')
        .textContent()) ?? ""
    ).match(/(\d+) events/);
    assert.ok(
      whole !== null && shown < Number(whole[1]),
      `the ${stage} stage shows ${shown} events, not fewer than the whole timeline`,
    );
    assert.equal(
      await card
        .locator(
          `[data-testid="stage-map"] [data-testid="stage"][data-stage="${stage}"] [data-testid="stage-cell"]`,
        )
        .getAttribute("aria-pressed"),
      "true",
    );
  },
);

/** HOW MANY REVIEW ROUNDS the map counts on its Review loop — read off the
 *  arrow's own count, which the trail gives it. */
Then(
  "the work's stage map should count {int} review rounds",
  async function (this: KoluWorld, rounds: number) {
    const putBack = await pickToRead(this);
    const loop = workCard(this).locator(
      '[data-testid="stage-map"] [data-testid="stage-arrow-build-review"]',
    );
    await pollFor({
      observe: () =>
        loop.getAttribute("data-rounds", { timeout: 1_000 }).catch(() => null),
      isDone: (seen) => seen === String(rounds),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the map counts ${JSON.stringify(last)} review rounds, not ${rounds}`,
        ),
    });
    await putBack();
  },
);

/** THE CARD'S PR MARK — the pip beside the work's subtitle — is the work's
 *  own pull request: its link goes to that number, whatever any member
 *  terminal's own branch has. */
Then(
  "the work card's pull request mark should link {string}",
  async function (this: KoluWorld, pr: string) {
    const want = `/pull/${pr.replace("#", "")}`;
    const putBack = await pickToRead(this);
    const pip = workCard(this)
      .locator('[data-testid="work-subtitle"] [data-testid="dock-row-pr-pip"]')
      .first();
    await pollFor({
      observe: () =>
        pip.getAttribute("href", { timeout: 500 }).catch(() => null),
      isDone: (href) => href?.endsWith(want) === true,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the card's PR mark links ${JSON.stringify(last)}, not ${want}`,
        ),
    });
    await putBack();
  },
);

/** A MEMBER STANDING ELSEWHERE says so on its row — where it stands is
 *  about the terminal, and lends the work nothing. */
Then(
  "the work's {word} row should say it stands elsewhere",
  async function (this: KoluWorld, role: string) {
    const putBack = await pickToRead(this);
    await workCard(this)
      .locator(
        `[data-testid="work-member"][data-role="${role}"] [data-testid="work-member-elsewhere"]`,
      )
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await putBack();
  },
);

/** THE TRAIL, visit by visit, on the picked work's Details — and the last
 *  visit is the one the work is in now. */
Then(
  "the work's trail should read {string}",
  async function (this: KoluWorld, places: string) {
    const want = places.split(",").map((one) => one.trim());
    const putBack = await pickToRead(this);
    const trail = workCard(this).locator('[data-testid="stage-trail"]');
    await pollFor({
      observe: () =>
        trail
          .evaluate((el) =>
            Array.from(
              el.querySelectorAll<HTMLElement>('[data-testid="trail-visit"]'),
            ).map((one) => ({
              stage: one.dataset.stage ?? "",
              now: one.dataset.now !== undefined,
            })),
          )
          .catch(() => []),
      isDone: (seen) =>
        seen.map((one) => one.stage).join(",") === want.join(",") &&
        seen.at(-1)?.now === true &&
        seen.filter((one) => one.now).length === 1,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, ms) =>
        new Error(
          `after ${ms}ms the trail reads ${JSON.stringify(last)}, not ${JSON.stringify(want)} ending in the visit it is in now`,
        ),
    });
    await putBack();
  },
);

/** THE PR NUMBER IS A LINK — to the URL kolu recorded when the PR opened. */
Then(
  "the work card should link the pull request {string}",
  async function (this: KoluWorld, pr: string) {
    const putBack = await pickToRead(this);
    const link = workCard(this)
      .locator('[data-testid="work-pr"] [data-testid="work-pr-link"]')
      .filter({ hasText: pr })
      .first();
    await link.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const href = (await link.getAttribute("href")) ?? "";
    assert.ok(
      href.endsWith(`/pull/${pr.replace("#", "")}`),
      `the link goes to ${JSON.stringify(href)}`,
    );
    await putBack();
  },
);

/** WHICH GROUP A WORK SITS IN — `waiting`, `in-progress`, `watching` or
 *  `finished` — read off the board, or, while a work is picked, off the
 *  rail, which is grouped as the board is. A work in progress is in one of
 *  the board's four columns, so any column's group counts as `in-progress`.
 *  `none` when it is in neither. */
async function groupOf(world: KoluWorld, id: string): Promise<string> {
  for (const key of ["waiting", "in-progress", "watching", "finished"]) {
    const onBoard = world.page.locator(
      `${WORK_COLUMN} [data-testid="work-${key}"] ${WORK_CARD}[data-work="${id}"]`,
    );
    if ((await onBoard.count()) > 0) return key;
  }
  const onRail = await world.page
    .locator(`${WORK_COLUMN} [data-testid="works-rail-group"]`)
    .evaluateAll(
      (groups, want) =>
        groups
          .filter(
            (group) =>
              group.querySelector(`[data-rail-work="${want}"]`) !== null,
          )
          .map((group) => group.getAttribute("data-group") ?? "")
          .filter((group) => group !== "")
          .map((group) =>
            ["plan", "build", "review", "checks"].includes(group)
              ? "in-progress"
              : group,
          ),
      id,
    );
  return onRail[0] ?? "none";
}

/** WHICH COLUMN OF THE BOARD A WORK IS IN, by its key: the card's own
 *  `data-stage` on the board, or the rail's group while a work is picked —
 *  one reading, whichever face is on screen. */
async function columnOf(world: KoluWorld, id: string): Promise<string> {
  const onBoard = await world.page
    .locator(`${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`)
    .getAttribute("data-stage", { timeout: 500 })
    .catch(() => null);
  if (onBoard !== null) return onBoard;
  const onRail = await world.page
    .locator(`${WORK_COLUMN} [data-testid="works-rail-group"]`)
    .evaluateAll(
      (groups, want) =>
        groups
          .filter(
            (group) =>
              group.querySelector(`[data-rail-work="${want}"]`) !== null,
          )
          .map((group) => group.getAttribute("data-group") ?? "")
          .filter((group) => group !== ""),
      id,
    );
  return onRail[0] ?? "none";
}

/** WHERE A WORK IS ON THE BOARD, BY ITS COLUMN — `plan`, `build`, `review`
 *  or `checks`, the last of which the board names "Checks & merge". */
Then(
  "the work should be in the {string} column",
  async function (this: KoluWorld, column: string) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    const want = column.toLowerCase().replace(/\s*&\s*merge$/, "");
    await pollFor({
      observe: () => columnOf(this, id),
      isDone: (seen) => seen === want,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (seen, ms) =>
        new Error(
          `after ${ms}ms the work is in ${JSON.stringify(seen)}, not ${JSON.stringify(want)}`,
        ),
    });
  },
);

/** THE WORK'S STATUS LINE, on whichever face is on screen — its card's or
 *  its sidebar entry's — says these words. */
Then(
  "the work's status line should say {string}",
  async function (this: KoluWorld, words: string) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    const card = workCard(this);
    await pollFor({
      observe: async () =>
        (await card
          .locator(
            '[data-testid="work-card-standing"], [data-testid="work-standing"]',
          )
          .first()
          .textContent({ timeout: 1_000 })
          .catch(() => null)) ??
        (await this.page
          .locator(
            `${WORK_COLUMN} [data-testid="works-rail-group"] [data-rail-work="${id}"] [data-testid="works-rail-standing"]`,
          )
          .first()
          .textContent({ timeout: 1_000 })
          .catch(() => null)) ??
        "(no status line)",
      // THE FACE'S OWN SPACING is a flex gap, which is no character in the
      // text: read the words, not the DOM's whitespace.
      isDone: (seen) =>
        (seen ?? "")
          .replace(/\s*·\s*/g, " · ")
          .replace(/\s+/g, " ")
          .includes(words),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (seen, ms) =>
        new Error(
          `after ${ms}ms the work's status line says ${JSON.stringify(seen)}, not words holding ${JSON.stringify(words)}`,
        ),
    });
  },
);

/** WHO THE WORK WAITS ON, as the card says it — its edge and its group —
 *  read off this scenario's card alone, never the column-wide count. */
async function waitsOnYouNow(
  world: KoluWorld,
): Promise<{ who: string; inWaiting: boolean }> {
  const card = workCard(world);
  const who = (await card.getAttribute("data-who").catch(() => null)) ?? "";
  const id = (await card.getAttribute("data-work").catch(() => null)) ?? "";
  const inWaiting = id !== "" && (await groupOf(world, id)) === "waiting";
  return { who, inWaiting };
}

Then("the work should be waiting on you", async function (this: KoluWorld) {
  await showWorkColumn(this);
  await pollFor({
    observe: () => waitsOnYouNow(this),
    isDone: (seen) => seen.who === "you" && seen.inWaiting,
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (last, ms) =>
      new Error(
        `after ${ms}ms the card waited on ${JSON.stringify(last?.who)}, ${last?.inWaiting ? "in" : "outside"} the Waiting on you group`,
      ),
  });
});

/** An instant, not a wait: the claim is about what the card says NOW. */
Then("the work should not be waiting on you", async function (this: KoluWorld) {
  await showWorkColumn(this);
  const seen = await waitsOnYouNow(this);
  assert.ok(
    seen.who !== "you" && !seen.inWaiting,
    `the card waits on ${JSON.stringify(seen.who)}, ${seen.inWaiting ? "in" : "outside"} the Waiting on you group`,
  );
});

/** FINISHED work is below the line, collapsed: the card is reached by opening
 *  that section, and it carries the outcome kolu read off the PR. */
async function openFinished(world: KoluWorld): Promise<void> {
  // On the board, or on the sidebar while a work is picked: the two fold on
  // one switch, so either toggle opens both.
  await showWorkColumn(world);
  const toggle = world.page
    .locator(
      `${WORK_COLUMN} [data-testid="work-finished-toggle"], ${WORK_COLUMN} [data-testid="works-rail-finished-toggle"]`,
    )
    .first();
  await toggle.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
}

Then(
  "the work should be finished as {string}",
  async function (this: KoluWorld, outcome: string) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await openFinished(this);
    await waitForValue(
      "the finished work's outcome",
      async () => {
        if ((await groupOf(this, id)) !== "finished")
          return "not among the finished";
        const card = this.page.locator(
          `${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`,
        );
        if ((await card.count()) === 0) return "no card drawn";
        return (await card.getAttribute("data-outcome")) ?? "no outcome";
      },
      outcome,
    );
  },
);

/** IN PROGRESS — the other half of the state, and the one a restart must not
 *  change. Read off the card's own `data-state`, which is the client's
 *  reading of the record's state sum, and from WHERE the card is: a work in
 *  progress is above the line, not inside the collapsed `Finished` list. */
Then("the work should be in progress", async function (this: KoluWorld) {
  const id = this.workId;
  assert.ok(id, "this scenario never opened a work");
  await showWorkColumn(this);
  await waitForValue(
    "the work's state",
    async () => {
      const card = this.page.locator(
        `${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`,
      );
      if ((await card.count()) === 0) return "no card at all";
      return (await card.getAttribute("data-state")) ?? "no state";
    },
    "open",
  );
  assert.equal(
    await this.page
      .locator(
        `${WORK_COLUMN} [data-testid="work-finished"] ${WORK_CARD}[data-work="${id}"]`,
      )
      .count(),
    0,
    "the work in progress is drawn below the Finished line",
  );
});

/** ONE LINE IN THE FINISHED LIST — on the board, so all the works are put
 *  back first when one is picked: the work is drawn as a line (`data-shape`)
 *  and is no taller than one line of its text and its padding. */
Then("the finished work should be one line", async function (this: KoluWorld) {
  const back = this.page.locator(`${WORK_COLUMN} ${ALL_WORK}`);
  if ((await back.count()) > 0) await back.click();
  const card = await showWorkCard(this);
  await waitForValue(
    "the finished work's shape",
    async () => (await card.getAttribute("data-shape")) ?? "no shape",
    "line",
  );
  const lines = await card.evaluate((el) => {
    const style = getComputedStyle(el);
    const line =
      Number.parseFloat(style.lineHeight) ||
      Number.parseFloat(style.fontSize) * 1.5;
    return el.getBoundingClientRect().height / line;
  });
  assert.ok(
    lines < 2.5,
    `the finished work is ${lines.toFixed(1)} lines tall, not one`,
  );
});

/** STOP, WITH THE CONFIRM IN FRONT OF IT — the repo's one inline-confirm
 *  shell, so the first press opens the step and the second acts. */
When("I stop the work from the card", async function (this: KoluWorld) {
  await openWorkDetails(this);
  const card = workCard(this);
  await card.locator('[data-testid="work-stop"]').click();
  const confirm = card.locator('[data-testid="work-stop-confirm"]');
  await confirm.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  await confirm.click();
});

Then(
  "the work card should say it was stopped by you",
  async function (this: KoluWorld) {
    const putBack = await pickToRead(this);
    await waitForValue(
      "the stopped card's outcome",
      async () =>
        (
          (await workCard(this)
            .locator('[data-testid="work-outcome"]')
            .textContent({ timeout: 1_000 })
            .catch(() => null)) ?? "(no outcome on the card)"
        )
          .replace(/\s+/g, " ")
          .includes("Stopped by you")
          ? "stopped by you"
          : "something else",
      "stopped by you",
    );
    await putBack();
  },
);

/** A FINISHED CARD HAS NOWHERE TO PUT TERMINALS — ending removes a work's
 *  members in the same step, and the ended arm of the state carries none, so
 *  the card says "no terminals" rather than drawing a Hand back control on a
 *  work that is over (#2376: the human's screenshot had exactly that). */
Then(
  "the work card should show no terminals",
  async function (this: KoluWorld) {
    const putBack = await pickToRead(this);
    const card = workCard(this);
    await waitForValue(
      "the terminals section of a finished card",
      async () =>
        (await card.locator('[data-testid="work-terminals"]').count()) === 0
          ? "none"
          : "a terminals section",
      "none",
    );
    assert.equal(
      await card.locator('[data-testid="work-question"]').count(),
      0,
      "a finished card is drawing an open question",
    );
    await putBack();
  },
);

When("I reopen the work from the card", async function (this: KoluWorld) {
  await openWorkDetails(this);
  await workCard(this).locator('[data-testid="work-reopen"]').click();
});

/** ASK FOR THE SAME WORK AGAIN. The fixture's `open <title>` is a real
 *  `work_open` whose branch is the title's own slug, so the second call names
 *  the SAME key — which is the whole claim: opening is idempotent, and the id
 *  it answers with is the id it answered the first time. */
When(
  "I ask the conductor to open the work {string} again",
  async function (this: KoluWorld, title: string) {
    const opened = (): Promise<string[]> =>
      this.page
        .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="agent"]`)
        .evaluateAll((rows) =>
          rows
            .map((row) => /opened:\s*(\S+)/.exec(row.textContent ?? "")?.[1])
            .filter((one): one is string => one !== undefined),
        );
    const before = (await opened()).length;
    await enterConductor(this);
    await sendPrompt(this, openWords(this, title));
    const said = await pollFor({
      observe: opened,
      isDone: (all) => all.length > before,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (all, ms) =>
        new Error(
          `the conductor never said what the second open answered after ${ms}ms; it has said ${JSON.stringify(all)}`,
        ),
    });
    this.workIdAgain = said.at(-1);
  },
);

Then(
  "the conductor should have answered with the same work",
  function (this: KoluWorld) {
    assert.ok(this.workId, "this scenario never opened a work");
    assert.equal(
      this.workIdAgain,
      this.workId,
      "opening the same branch twice answered two different works",
    );
  },
);

/** ONE CARD PER BRANCH, counted on screen: the id is the key, so a second
 *  work for one branch would be a second card — which is what the human saw
 *  three of. */
Then(
  "the work column should hold exactly one card for the work",
  async function (this: KoluWorld) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    await waitForValue(
      "how many cards the column holds for this work",
      async () =>
        String(
          await this.page
            .locator(`${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`)
            .count(),
        ),
      "1",
    );
    const title = this.workTitle;
    if (title !== undefined)
      assert.equal(
        await this.page
          .locator(`${WORK_COLUMN} ${WORK_CARD}`)
          .filter({ hasText: title })
          .count(),
        1,
        "the column holds a second card titled like this work",
      );
  },
);

/** "I'D RATHER NOT SAY" to the setup, on the card — the decline the record
 *  keeps, which for a work nothing has happened in is a decision not to start
 *  it at all. */
When(
  "I decline the work's question on the card",
  async function (this: KoluWorld) {
    // The question is on the work's face: answered without picking it.
    await showWorkCard(this);
    const ask = workCard(this).locator('[data-testid="work-question"]');
    await ask.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await ask.locator('[data-testid="conductor-ask-dismiss"]').click();
  },
);

/** ...AND THE WORK IS GONE. Not finished, not "Abandoned · 1m": a work that
 *  never had a member and never had a pull request leaves no card behind. */
Then(
  "the work column should not show the work",
  async function (this: KoluWorld) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    await waitForCount(
      this,
      `${WORK_COLUMN} ${WORK_CARD}[data-work="${id}"]`,
      0,
    );
  },
);

/** THE DECISIONS, with where each answer came from — the card or the chat —
 *  which is the half of the record the brief's addendum is about. */
Then(
  "the work's decisions should include {string} answered from the {word}",
  async function (this: KoluWorld, text: string, from: string) {
    await waitForDecision(
      this,
      text,
      `[data-from="${from}"]`,
      `from the ${from}`,
    );
  },
);

/** ... and one by its recorded answer alone: a role's harness and model are
 *  ONE line, and the line's source is the whole line's, not the model's. */
Then(
  "the work's decisions should include {string}",
  async function (this: KoluWorld, text: string) {
    await waitForDecision(this, text, "", "");
  },
);

async function waitForDecision(
  world: KoluWorld,
  text: string,
  narrowed: string,
  said: string,
): Promise<void> {
  const putBack = await pickToRead(world);
  await pollFor({
    observe: async () => {
      // A card shows its latest three decisions; the one asked about may be
      // older, so the list is unfolded first.
      const unfold = workCard(world).locator(
        '[data-testid="work-decisions-all"][aria-expanded="false"]',
      );
      if ((await unfold.count()) > 0) await unfold.click().catch(() => {});
      return (
        world.page
          // The setup's parts and the other decisions, each with what was
          // recorded and where it came from.
          .locator(
            `${WORK_COLUMN} [data-testid="work-setup-part"]${narrowed}, ${WORK_COLUMN} [data-testid="work-decision"]${narrowed}`,
          )
          .evaluateAll((all) =>
            all.map(
              (one) =>
                // THE ANSWER AS RECORDED, beside the row's own words: the row
                // reads "On green — hand over" where the human answered
                // "hand-over", and it is the answer this step is about.
                `${one.getAttribute("data-answer") ?? ""} ${(one.textContent ?? "").replace(/\s+/g, " ").trim()}`,
            ),
          )
      );
    },
    isDone: (read) => read.some((one) => one.includes(text)),
    timeoutMs: POLL_TIMEOUT,
    onTimeout: (read, ms) =>
      new Error(
        `no decision ${said === "" ? "" : `answered ${said} `}reads ${JSON.stringify(text)} after ${ms}ms; the card holds ${JSON.stringify(read)}`,
      ),
  });
  await putBack();
}

/** ONE LINE EACH. The setup the human answered at the start is ONE line on
 *  the card, and no other decision is drawn as the paragraph its question
 *  was written in: a line that wrapped is a line whose label came from
 *  prose. */
Then(
  "the work's decisions should be one line each",
  async function (this: KoluWorld) {
    const putBack = await pickToRead(this);
    const setup = workCard(this).locator('[data-testid="work-setup"]');
    await setup.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const wrapped = await workCard(this)
      .locator('[data-testid="work-setup"], [data-testid="work-decision-row"]')
      .evaluateAll((all) =>
        all
          .map((one) => {
            const style = getComputedStyle(one);
            const line =
              Number.parseFloat(style.lineHeight) ||
              Number.parseFloat(style.fontSize) * 1.5;
            return one.getBoundingClientRect().height > line * 1.5
              ? (one.textContent ?? "").replace(/\s+/g, " ").trim()
              : "";
          })
          .filter((one) => one !== ""),
      );
    if (wrapped.length > 0)
      throw new Error(
        `these decision lines take more than one line: ${JSON.stringify(wrapped)}`,
      );
    await putBack();
  },
);

/** EVERY PART OF EVERY TERMINAL ROW STAYS INSIDE IT, and the rows line up:
 *  each of a row's cells and named parts lies within the row's box, the row
 *  does not overflow, every row lies within the card, and down the card the
 *  roles share one left edge and so do the Look buttons. */
Then(
  "the work's terminal rows should keep every part inside the card",
  async function (this: KoluWorld) {
    // The rows are the OPENED work's table, so this step opens the work.
    await openWorkDetails(this);
    const card = workCard(this);
    await card
      .locator(WORK_MEMBER)
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    let problems: string[] = [];
    await pollFor({
      observe: async () => {
        // No named function inside the page callback: the harness's
        // transform names them with a helper the page does not have.
        problems = await card.evaluate((el) => {
          const found: string[] = [];
          const cardBox = el.getBoundingClientRect();
          const rows = Array.from(
            el.querySelectorAll<HTMLElement>('[data-testid="work-member"]'),
          );
          for (const row of rows) {
            const ref = row.getAttribute("data-ref") ?? "?";
            const box = row.getBoundingClientRect();
            if (
              box.left < cardBox.left - 1 ||
              box.right > cardBox.right + 1 ||
              box.top < cardBox.top - 1 ||
              box.bottom > cardBox.bottom + 1
            )
              found.push(`${ref}: row leaves the card`);
            if (row.scrollWidth > row.clientWidth + 1)
              found.push(`${ref}: row overflows`);
            const parts = [
              ...Array.from(row.children),
              ...Array.from(
                row.querySelectorAll('[data-testid^="work-member-"]'),
              ),
            ];
            for (const part of parts) {
              const at = part.getBoundingClientRect();
              if (at.width === 0 || at.height === 0) continue;
              if (
                at.left < box.left - 1 ||
                at.right > box.right + 1 ||
                at.top < box.top - 1 ||
                at.bottom > box.bottom + 1
              )
                found.push(
                  `${ref}: ${
                    part.getAttribute("data-testid") ??
                    (part.textContent ?? "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .slice(0, 30)
                  } reaches outside the row`,
                );
            }
          }
          for (const testid of ["work-member-role", "work-member-look"]) {
            const edges = rows
              .map((row) => row.querySelector(`[data-testid="${testid}"]`))
              .filter((one): one is Element => one !== null)
              .map((one) => Math.round(one.getBoundingClientRect().left));
            if (edges.some((edge) => Math.abs(edge - (edges[0] ?? 0)) > 1))
              found.push(`${testid} edges differ: ${edges.join(", ")}`);
          }
          return found;
        });
        return problems;
      },
      isDone: (seen) => seen.length === 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, ms) =>
        new Error(
          `after ${ms}ms the terminal rows do not keep inside the card: ${JSON.stringify(problems)}`,
        ),
    });
  },
);

/** EVERY PART OF A BOARD CARD STAYS INSIDE IT: the card does not overflow,
 *  and each named part — its title, its status line, its time, each
 *  terminal's icon, the pull request and its checks bar — lies within the
 *  card's box. The browser's boxes decide it, not a class name, so the same
 *  claim holds at every width the card is drawn at. */
Then(
  "the work card's parts should keep inside it",
  async function (this: KoluWorld) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    const card = workCard(this);
    await card.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    let problems: string[] = [];
    await pollFor({
      observe: async () => {
        // No named function inside the page callback: the harness's
        // transform names them with a helper the page does not have.
        problems = await card.evaluate((el) => {
          const found: string[] = [];
          const box = el.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth + 1)
            found.push(
              `the card's content is ${el.scrollWidth}px in a ${el.clientWidth}px box`,
            );
          const parts = el.querySelectorAll<HTMLElement>(
            '[data-testid="work-card-title"], [data-testid="work-card-standing"], [data-testid="work-card-since"], [data-testid="work-member-icon"], [data-testid="work-checks-bar"]',
          );
          for (const part of parts) {
            const at = part.getBoundingClientRect();
            if (at.width === 0 || at.height === 0) continue;
            if (
              at.left < box.left - 1 ||
              at.right > box.right + 1 ||
              at.top < box.top - 1 ||
              at.bottom > box.bottom + 1
            )
              found.push(
                `${
                  part.getAttribute("data-testid") ??
                  (part.textContent ?? "").trim().slice(0, 30)
                } reaches outside the card`,
              );
          }
          return found;
        });
        return problems;
      },
      isDone: (seen) => seen.length === 0,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (_last, ms) =>
        new Error(
          `after ${ms}ms the card's parts do not keep inside it: ${JSON.stringify(problems)}`,
        ),
    });
  },
);

/** THE BOARD IS ONE LIST when the works' own width is too narrow for four
 *  columns.
 *
 *  IT MEASURES THE COLUMNS THAT ARE DRAWN, not every column element: an empty
 *  column is deliberately not drawn when the board is stacked, and a
 *  `display: none` box measures at 0, which is what made the old left-edge
 *  test read "0, 16, 0, 0". And it checks a fact only a stacked board has:
 *  the grid has ONE track and each drawn column fills it. Four columns side
 *  by side have four tracks and columns a quarter as wide, so one drawn
 *  column cannot pass this by default. */
Then("the board should stack into one list", async function (this: KoluWorld) {
  await showWorkColumn(this);
  // The board itself is visible; an empty column is not, so wait for the
  // region and pick the drawn column inside it.
  const region = this.page.locator(
    `${WORK_COLUMN} [data-testid="work-in-progress"]`,
  );
  await region.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  const board = await region.evaluate((el) => {
    const drawnOne = Array.from(
      el.querySelectorAll<HTMLElement>('[data-testid="board-column"]'),
    ).find((one) => one.getBoundingClientRect().width > 0);
    if (drawnOne === undefined)
      throw new Error("the board drew no column to measure");
    const grid = drawnOne.parentElement;
    if (grid === null) throw new Error("a board column has no grid around it");
    const box = grid.getBoundingClientRect();
    const columns = Array.from(
      grid.querySelectorAll<HTMLElement>('[data-testid="board-column"]'),
    )
      .map((column) => {
        const rect = column.getBoundingClientRect();
        return { width: Math.round(rect.width), left: Math.round(rect.left) };
      })
      // A column the board did not draw has no box at all.
      .filter((column) => column.width > 0);
    return {
      width: Math.round(box.width),
      tracks: getComputedStyle(grid)
        .gridTemplateColumns.split(/\s+/)
        .filter((track) => track !== "").length,
      columns,
    };
  });
  assert.ok(
    board.columns.length > 0,
    "the board drew no columns, and the works have nowhere to stand",
  );
  assert.equal(
    board.tracks,
    1,
    `the board's grid has ${board.tracks} column tracks, so it is not stacked`,
  );
  const spread = board.columns
    .filter((column) => Math.abs(column.width - board.width) > 2)
    .map((column) => `${column.width}px`);
  assert.equal(
    spread.length,
    0,
    `drawn columns do not fill the stacked board (${board.width}px): ${spread.join(", ")}`,
  );
});

/** THE SIDEBAR SHOWS THE WORK'S TITLE UNCLIPPED. The entry gives a title two
 *  lines and clamps what does not fit; this reads the clamp itself — the
 *  content it hid — not a line count that is true of a title cut after one. */
Then(
  "the works rail should show {string} unclipped",
  async function (this: KoluWorld, title: string) {
    const line = this.page
      .locator(`${WORK_COLUMN} [data-testid="works-rail-title"]`)
      .filter({ hasText: title })
      .first();
    await line.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const clipped = await line.evaluate((el) => {
      const room = el.getBoundingClientRect();
      return {
        tall: el.scrollHeight > Math.ceil(room.height) + 1,
        wide: el.scrollWidth > Math.ceil(room.width) + 1,
        scrollHeight: el.scrollHeight,
        scrollWidth: el.scrollWidth,
        height: room.height,
        width: room.width,
      };
    });
    assert.ok(
      !clipped.tall && !clipped.wide,
      `the sidebar clips the title for ${JSON.stringify(title)}: content ${clipped.scrollWidth}x${clipped.scrollHeight} in ${clipped.width}x${clipped.height}`,
    );
  },
);

/** THE CARD'S CLOCK COUNTS FROM THE LAST AGENT'S STOP, not from whenever the
 *  card happened to be read (a restart or a sleep would move that). The stop
 *  just made leaves a live duration in seconds, and the face says which
 *  moment it counts from. */
Then(
  "the work's clock should count from the last agent's stop",
  async function (this: KoluWorld) {
    const id = this.workId;
    assert.ok(id, "this scenario never opened a work");
    await showWorkColumn(this);
    const clock = workCard(this)
      .locator('[data-testid="work-card-since"]')
      .first();
    await clock.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    assert.equal(
      await clock.getAttribute("title"),
      "Since the last agent stopped",
    );
    const text = (await clock.textContent())?.trim() ?? "";
    assert.match(
      text,
      /^(now|\d+s( \d+s)?|\d+m \d+s)$/,
      `the work's clock reads ${JSON.stringify(text)}, not a count from the stop just made`,
    );
  },
);

When("I go back to all the works", async function (this: KoluWorld) {
  await this.page.locator(`${WORK_COLUMN} [data-testid="works-all"]`).click();
});

/** WHERE THE SIDEBAR'S ENTRIES STAND: the top edge of every group (its
 *  heading is its first line) and of every work's entry, by what it is. */
async function railTops(world: KoluWorld): Promise<Map<string, number>> {
  const tops = await world.page
    .locator(`${WORK_COLUMN} [data-testid="works-rail"]`)
    .evaluate((rail) => {
      const out: Array<[string, number]> = [];
      for (const el of rail.querySelectorAll(
        '[data-testid="works-rail-group"]',
      ))
        out.push([
          `group ${el.getAttribute("data-group")}`,
          el.getBoundingClientRect().top,
        ]);
      for (const el of rail.querySelectorAll('[data-testid="works-rail-line"]'))
        out.push([
          `work ${el.getAttribute("data-rail-work")}`,
          el.getBoundingClientRect().top,
        ]);
      return out;
    });
  return new Map(tops);
}

/** The edges noted, per scenario. */
const notedRailTops = new WeakMap<KoluWorld, Map<string, number>>();

When(
  "I note where the sidebar's {int} works stand",
  async function (this: KoluWorld, count: number) {
    await waitForCount(
      this,
      `${WORK_COLUMN} [data-testid="works-rail-line"]`,
      count,
    );
    notedRailTops.set(this, await railTops(this));
  },
);

/** NOTHING MOVED: every group and every entry is where it was noted, to
 *  within half a pixel — the sidebar's top row is one box in both views. */
Then(
  "the sidebar's works should stand where I noted",
  async function (this: KoluWorld) {
    const noted = notedRailTops.get(this);
    assert.ok(noted, "nothing was noted about the sidebar");
    const moved = (now: Map<string, number>): string[] =>
      [...noted].flatMap(([what, was]) => {
        const is = now.get(what);
        return is !== undefined && Math.abs(is - was) <= 0.5
          ? []
          : [`${what}: was ${was}, is ${is ?? "gone"}`];
      });
    await pollFor({
      observe: async () => moved(await railTops(this)),
      isDone: (off) => off.length === 0,
      onTimeout: (off) =>
        new Error(`the sidebar moved: ${(off ?? []).join("; ")}`),
      timeoutMs: 5_000,
    });
  },
);

/** NOTHING PICKED: no work is open, there is no way back to all of them, and
 *  the board is back. The sidebar stays. */
Then("no work should be picked", async function (this: KoluWorld) {
  await waitForCount(this, `${WORK_COLUMN} ${WORK_CARD}[data-open]`, 0);
  await waitForCount(this, `${WORK_COLUMN} [data-testid="works-all"]`, 0);
  await this.page
    .locator(`${WORK_COLUMN} [data-testid="works-board"]`)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
});

/** SHUT IT AGAIN — a press on an open card's head, idempotently. */
When("I shut the work card", async function (this: KoluWorld) {
  await showWorkColumn(this);
  const card = workCard(this);
  await card.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  if ((await card.getAttribute("data-open")) !== null)
    await pressCardHead(card);
  await waitForValue(
    "the work card's open state",
    async () =>
      (await card.getAttribute("data-open")) === null ? "shut" : "open",
    "shut",
  );
});

/** THE TERMINAL IS ON THE SHUT CARD as its icon, read without opening
 *  anything. */
Then(
  "the shut work card should list the terminal",
  async function (this: KoluWorld) {
    await showWorkColumn(this);
    const card = workCard(this);
    assert.equal(
      await card.getAttribute("data-open"),
      null,
      "the work's card is open, so this is not the shut card",
    );
    await card
      .locator(
        `[data-testid="work-member-icon"][data-ref$="/${watchedId(this)}"]`,
      )
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

/** LOOK FROM THE SHUT CARD: a terminal's icon is a press that opens its live
 *  window, the same window its row's Look opens in the picked work. */
When(
  "I look at the terminal from the work's card",
  async function (this: KoluWorld) {
    await showWorkCard(this);
    await workCard(this)
      .locator(
        `[data-testid="work-member-icon"][data-ref$="/${watchedId(this)}"]`,
      )
      .click();
  },
);

/** A FILE ON THE CARD OPENS THE READER. The list is the live `.waterfall/` of
 *  the member's worktree (or, for finished work, what kolu kept) and pressing
 *  one row takes the large side of the screen with it — the card is a list,
 *  not a viewer (`reader/WorkReader.tsx`). */
When(
  "I open the work's file {string}",
  async function (this: KoluWorld, file: string) {
    await openWorkDetails(this);
    const row = this.page.locator(
      `${WORK_COLUMN} [data-testid="work-file"][data-path="${file}"]`,
    );
    await row.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await row.click();
  },
);

Then(
  "the work card should list the file {string}",
  async function (this: KoluWorld, file: string) {
    const putBack = await pickToRead(this);
    await this.page
      .locator(`${WORK_COLUMN} [data-testid="work-file"][data-path="${file}"]`)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await putBack();
  },
);

Then(
  "the work card should keep the file {string}",
  async function (this: KoluWorld, file: string) {
    // KEPT, not merely listed: a finished work's worktree may be gone, so the
    // row that is still there is a copy kolu took when the work ended.
    const putBack = await pickToRead(this);
    await this.page
      .locator(
        `${WORK_COLUMN} [data-testid="work-file"][data-path="${file}"][data-kept]`,
      )
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await putBack();
  },
);

/** A FOLDER IS ONE CHIP, carrying how many files are beneath it at any depth
 *  — the count is the `data-count` the chip draws beside its name. */
Then(
  "the work card should show the folder {string} holding {int} files",
  async function (this: KoluWorld, folder: string, count: number) {
    const putBack = await pickToRead(this);
    await this.page
      .locator(
        `${WORK_COLUMN} [data-testid="work-folder"][data-path="${folder}"][data-count="${count}"]`,
      )
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await putBack();
  },
);

/** UNFOLD ONE LEVEL — and only if it is not unfolded already: the press is a
 *  toggle, and a step that folds an open folder would hide the very chip the
 *  next step looks for. */
When(
  "I unfold the work's folder {string}",
  async function (this: KoluWorld, folder: string) {
    await openWorkDetails(this);
    const chip = this.page.locator(
      `${WORK_COLUMN} [data-testid="work-folder"][data-path="${folder}"]`,
    );
    await chip.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    if ((await chip.getAttribute("aria-expanded")) !== "true")
      await chip.click();
    await this.page
      .locator(
        `${WORK_COLUMN} [data-testid="work-folder"][data-path="${folder}"][aria-expanded="true"]`,
      )
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

/** THE TIMELINE SAYS A FOLDER ONCE: a run of files written into it is one
 *  row, `Wrote mockup/ · N files`, and never one row per file. */
Then(
  "the work's timeline should show one row for the folder {string} with {int} files",
  async function (this: KoluWorld, folder: string, count: number) {
    const putBack = await pickToRead(this);
    await keepWorkCardOpen(this);
    const rows = workCard(this).locator(
      `[data-testid="work-event-folder"][data-path="${folder}"]`,
    );
    await waitForValue(
      "the timeline's rows for the folder",
      async () =>
        (await rows.allTextContents())
          .map((text) => (text.includes(`${count} files`) ? "match" : text))
          .join("|"),
      "match",
    );
    await putBack();
  },
);

/** THE FOLDER ROW'S **more**, pressed — its own open state, not a file
 *  row's: what unfolds is the run of per-file rows under it. */
When(
  "I unfold the work's timeline row for the folder {string}",
  async function (this: KoluWorld, folder: string) {
    await showWorkColumn(this);
    await openWorkDetails(this);
    await keepWorkCardOpen(this);
    // The row's OWN control — a file row unfolded under it carries a "more"
    // of its own, one level deeper.
    const more = workCard(this).locator(
      `[data-testid="work-event-folder"][data-path="${folder}"] > div > [data-testid="work-event-more"]`,
    );
    await more.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    if ((await more.getAttribute("aria-expanded")) !== "true")
      await more.click();
  },
);

Then(
  "the folder row {string} should list {int} file rows",
  async function (this: KoluWorld, folder: string, count: number) {
    await waitForCount(
      this,
      `${WORK_COLUMN} [data-testid="work-event-folder"][data-path="${folder}"] [data-testid="work-event"][data-kind="file"]`,
      count,
    );
  },
);

/** RENDERED, IN THE READER. The heading has to be a real heading — markdown
 *  shown as its own source passes a text match and is not what was promised. */
Then(
  "the reader should render {string} as a heading",
  async function (this: KoluWorld, heading: string) {
    const view = this.page.locator('[data-testid="reader-doc"]');
    await view.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await waitForValue(
      "the headings the opened file renders",
      async () =>
        (
          await view.evaluateAll((views) =>
            views.flatMap((one) =>
              [...one.querySelectorAll("h1, h2, h3")].map((h) =>
                (h.textContent ?? "").trim(),
              ),
            ),
          )
        )
          .filter((text) => text === heading)
          .join(","),
      heading,
    );
  },
);

/** THE MARK EVERYWHERE ELSE. A terminal that belongs to a work carries the
 *  Conductor's mark and the part it plays beside its name in the dock — the
 *  cheapest place to prove the derivation reaches outside the pane.
 *
 *  The mark's FACE is "◆ <Role>" and nothing more: a work's title is a
 *  sentence, and a row whose name was pushed off by it is the bug the mark
 *  was shrunk to fix (#2376 review). The title is in its tooltip, which is
 *  where this reads it. */
Then(
  "the dock row for the member terminal should carry the work's mark as the {string}",
  async function (this: KoluWorld, role: string) {
    const id = this.memberTerminalId;
    assert.ok(id, "this scenario never put a terminal into a work");
    const title = this.workTitle;
    assert.ok(title, "this scenario never named its work");
    const mark = this.page.locator(
      `[data-testid="dock-row"][data-terminal-id="${id}"] [data-testid="work-mark"]`,
    );
    await mark.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await waitForValue(
      "the dock row's mark",
      async () => (await mark.getAttribute("data-role")) ?? "absent",
      role,
    );
    const reads = ((await mark.getAttribute("title")) ?? "")
      .replace(/\s+/g, " ")
      .trim();
    assert.ok(
      reads.includes(title),
      `the dock row's mark is titled ${JSON.stringify(reads)}, which does not name the work ${JSON.stringify(title)}`,
    );
  },
);

/** THE SERVER GOES AWAY AND COMES BACK. Not a reload — the process itself is
 *  replaced, on a fresh port, with the same state directory — so what is on
 *  screen afterwards is what was WRITTEN, not what a tab happened to hold. */
When(
  "the kolu server is restarted",
  { timeout: 180_000 },
  async function (this: KoluWorld) {
    const url = await restartKoluServer();
    await this.page.goto(url);
    await this.page
      .locator(
        '[data-visible] .xterm-screen, [data-testid="dormant-tile-body"], [data-testid="empty-state"]',
      )
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

/** ...AND IT COMES BACK OVER A STORE IT CANNOT READ. The `works` key is
 *  rewritten while the server is DOWN — the one window in which the file has
 *  no writer — into the shape a rolled-back binary or a rung that never ran
 *  leaves behind: a work whose title is a number.
 *
 *  This is the accident the whole recovery exists for, and the only way to
 *  stage it honestly is to put the bytes there before a boot reads them. */
When(
  "the kolu server is restarted over works this build cannot read",
  { timeout: 180_000 },
  async function (this: KoluWorld) {
    const url = await restartKoluServer((stateFile) => {
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Record<
        string,
        unknown
      >;
      state.works = [{ id: "work:unreadable", title: 7 }];
      fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
    });
    await this.page.goto(url);
  },
);

/** The panel a person actually meets: the sentence, and what is offered under
 *  it. Both halves are asserted — the plain words, and the ABSENCE of the
 *  instruction the old sentence ended on. */
Then(
  "the conductor should say it could not read the saved works",
  async function (this: KoluWorld) {
    const refusal = this.page.locator('[data-testid="conductor-refusal"]');
    await refusal.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const said = (await refusal.innerText()).replace(/\s+/g, " ");
    assert.ok(
      said.includes("kolu could not read the Conductor's saved works"),
      `the refusal reads ${JSON.stringify(said)}`,
    );
    assert.ok(
      !/fix the .works. key/i.test(said),
      `the refusal still asks for a hand-edit: ${JSON.stringify(said)}`,
    );
    // There is no composer under a Conductor that never came up.
    assert.equal(await this.page.locator(INPUT).count(), 0);
  },
);

/** The first button: walk the ring newest first and take the newest snapshot
 *  that decodes. The newest one here is the corrupt store's own boot snapshot,
 *  so a recovery that merely took the top of the ring would come back with the
 *  same unreadable value. */
When(
  "I restore the newest backup that reads",
  async function (this: KoluWorld) {
    const button = this.page.locator(
      '[data-testid="conductor-recover-backup"]',
    );
    await button.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await button.click();
    await this.page
      .locator('[data-testid="conductor-refusal"]')
      .waitFor({ state: "detached", timeout: POLL_TIMEOUT });
  },
);

// ── signing in AGAIN ─────────────────────────────────────────────────────

const IDENTITY = '[data-testid="conductor-identity"]';
const SIGN_IN_ROW = '[data-testid="conductor-signin"]';

/** The account the Conductor's agent says it is signed in as, off the
 *  header's chip — the agent's own `_auth/status_update`, read where a person
 *  reads it. */
const accountShown = async (world: KoluWorld): Promise<string> =>
  ((await world.page.locator(IDENTITY).textContent()) ?? "").trim();

When("I note the conductor's account", async function (this: KoluWorld) {
  await enterConductor(this);
  await this.page
    .locator(IDENTITY)
    .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  this.notedAccount = await accountShown(this);
  assert.notEqual(this.notedAccount, "", "the account chip says nothing");
});

When(
  "I ask to sign in again from the conductor menu",
  async function (this: KoluWorld) {
    await enterConductor(this);
    await this.page.locator(MENU).click();
    await waitForAtLeastOne(this, MENU_PANEL);
    const door = this.page.locator('[data-testid="conductor-menu-signin"]');
    // SIGNED IN AND STILL A DOOR, named for it.
    assert.equal((await door.textContent())?.trim(), "Sign in again…");
    await door.click();
  },
);

Then(
  "the sign-in row I asked for should offer {string}",
  async function (this: KoluWorld, name: string) {
    const row = this.page.locator(`${SIGN_IN_ROW}[data-cause="person"]`);
    await row.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await row
      .locator('[data-testid="conductor-signin-method"]', { hasText: name })
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

When("I sign in with {string}", async function (this: KoluWorld, name: string) {
  await this.page
    .locator(`${SIGN_IN_ROW} [data-testid="conductor-signin-method"]`, {
      hasText: name,
    })
    .click();
});

When("I close the sign-in row", async function (this: KoluWorld) {
  await this.page.locator('[data-testid="conductor-signin-close"]').click();
});

Then("there should be no sign-in row", async function (this: KoluWorld) {
  await waitForCount(this, SIGN_IN_ROW, 0);
});

Then(
  "the conductor's account should have moved on",
  async function (this: KoluWorld) {
    const was = this.notedAccount;
    assert.ok(was, "no account was noted before the sign-in");
    await pollFor({
      observe: () => accountShown(this),
      isDone: (now) => now !== "" && now !== was,
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (now, ms) =>
        new Error(
          `after ${ms}ms the account chip still reads ${JSON.stringify(now)} (it read ${JSON.stringify(was)} before the sign-in)`,
        ),
    });
  },
);

Then(
  "the conductor's account should be the one I noted",
  async function (this: KoluWorld) {
    assert.equal(await accountShown(this), this.notedAccount);
  },
);

Then(
  "the conductor should answer as the account it shows",
  async function (this: KoluWorld) {
    const shown = await accountShown(this);
    await waitForAtLeastOne(
      this,
      `${TRANSCRIPT} ${ROW}[data-row-kind="agent"]:has-text(${JSON.stringify(`you are ${shown}`)})`,
    );
  },
);

Then(
  "the refused message should offer to sign in again",
  async function (this: KoluWorld) {
    await this.page
      .locator(
        '[data-testid="conductor-user-mark"][data-mark="refused"][data-sign-in="account"]',
      )
      .last()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await this.page
      .locator('[data-testid="conductor-mark-signin"]')
      .last()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

When(
  "I press sign in again beside the refused message",
  async function (this: KoluWorld) {
    await this.page
      .locator('[data-testid="conductor-mark-signin"]')
      .last()
      .click();
  },
);

/* ── Away ──────────────────────────────────────────────────────────────── */

/** The switch in the conversation's header — `role="switch"` with its state
 *  in `aria-checked`, which is what a person's screen reader reads and what
 *  these steps read too. It is inside the pane, so a step cannot pass off
 *  some other page's switch as this one. */
const AWAY_CONTROL = '[data-testid="conductor-away"]';
const AWAY = `${PANE} ${AWAY_CONTROL}`;
/** The lengths menu and its rows. Both are PORTALLED to the document, beside
 *  the mount point rather than inside the pane, so they are matched on the
 *  whole page. */
const AWAY_MENU = '[data-testid="conductor-away-menu"]';
const awayOption = (hours: number): string =>
  `[data-testid="conductor-away-option-${hours}"]`;

When("I turn Away {word}", async function (this: KoluWorld, to: string) {
  assert.ok(to === "on" || to === "off", `Away is turned on or off, not ${to}`);
  await enterConductor(this);
  const away = this.page.locator(AWAY);
  await away.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  // ONE PRESS EACH WAY, and only when it would change something: the
  // procedure is idempotent, but a step that pressed regardless would read
  // as "turn it on" while actually turning it off. Turning it ON is a choice
  // of how long, so the press opens the menu and a pick ends the step.
  const checked = (await away.getAttribute("aria-checked")) === "true";
  if (to === "on" && !checked) {
    await away.click();
    const menu = this.page.locator(AWAY_MENU);
    await menu.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await this.page.locator(awayOption(8)).click();
  } else if (to === "off" && checked) {
    await away.click();
  }
  await waitForValue(
    "the Away switch's aria-checked",
    async () => (await away.getAttribute("aria-checked")) ?? "absent",
    to === "on" ? "true" : "false",
  );
});

When("I press the Away switch", async function (this: KoluWorld) {
  await enterConductor(this);
  const away = this.page.locator(AWAY);
  await away.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  await away.click();
});

Then(
  "the Away menu should offer each length",
  async function (this: KoluWorld) {
    await this.page
      .locator(AWAY_MENU)
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    for (const hours of [1, 2, 4, 8, 12]) {
      const option = this.page.locator(awayOption(hours));
      await option.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
      const label = ((await option.textContent()) ?? "").trim();
      assert.equal(label, hours === 1 ? "1 hour" : `${hours} hours`);
    }
  },
);

When(
  "I pick {int} hours from the Away menu",
  async function (this: KoluWorld, hours: number) {
    const option = this.page.locator(awayOption(hours));
    await option.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    await option.click();
  },
);

Then(
  "the Away switch should show the time left",
  async function (this: KoluWorld) {
    // THE FORM, never a number: the server stamps the end from its own clock
    // at the moment of the press, so the exact minutes are not the page's to
    // know. `8h 0m` is a real answer in the first seconds of an Away.
    await pollFor({
      observe: async () =>
        ((await this.page.locator(AWAY).textContent()) ?? "").trim(),
      isDone: (seen) => /^Away · \d+h \d+m$/.test(seen),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (last, elapsedMs) =>
        new Error(
          `the Away switch's time left: last saw ${JSON.stringify(last)} after ${elapsedMs}ms`,
        ),
    });
  },
);

Then(
  "the Away switch should be {word}",
  async function (this: KoluWorld, state: string) {
    assert.ok(
      state === "on" || state === "off",
      `the switch is on or off, not ${state}`,
    );
    await enterConductor(this);
    await waitForValue(
      "the Away switch's aria-checked",
      async () =>
        (await this.page.locator(AWAY).getAttribute("aria-checked")) ??
        "absent",
      state === "on" ? "true" : "false",
    );
    await waitForValue(
      "the Away control's role",
      async () =>
        (await this.page.locator(AWAY).getAttribute("role")) ?? "absent",
      "switch",
    );
  },
);

/** THE MARK ON THE HOST TAB. A mode that changes who answers a question has
 *  to be visible from a host tab, so the Conductor's own tab carries
 *  `data-away` wherever the chrome bar is drawn. */
Then(
  "the conductor tab should be marked away",
  async function (this: KoluWorld) {
    await waitForCount(this, `${TAB}[data-away]`, 1);
  },
);

Then(
  "the conductor tab should not be marked away",
  async function (this: KoluWorld) {
    await waitForCount(this, `${TAB}[data-away]`, 0);
  },
);

/** NO FORM WAS PUT TO ANYBODY for this question. A question the Conductor
 *  decided for itself leaves no row to answer in the chat — the decision is
 *  on the work instead. Named by its words, because the work's setup form,
 *  answered earlier in the same chat, is still a question row there. */
Then(
  "the chat should show no question {string} about a work",
  async function (this: KoluWorld, words: string) {
    await showChat(this);
    await waitForCount(
      this,
      `${TRANSCRIPT} [data-testid="work-question"]:has-text(${JSON.stringify(words)})`,
      0,
    );
  },
);

/** WHAT WAS DECIDED FOR YOU, on the works board — the unread row, named by
 *  its words. The list is the one reading every face takes, and nothing is
 *  graded or cut, so a decision made while away is a row to read back. */
Then(
  "the Decided-for-you list should show {string} to read",
  async function (this: KoluWorld, text: string) {
    await waitForAtLeastOne(
      this,
      `${WORK_COLUMN} [data-testid="decided-for-you"] [data-testid="decided-row"][data-unread="true"]:has-text(${JSON.stringify(text)})`,
    );
  },
);

/** NOTHING UNREAD, NOTHING DRAWN: the board's group is not on the page at
 *  all — neither an empty list, nor a fold of the decisions already read. A
 *  read decision is still on its work's own card. */
Then(
  "the Decided-for-you section should be gone",
  async function (this: KoluWorld) {
    await waitForCount(
      this,
      `${WORK_COLUMN} [data-testid="decided-for-you"]`,
      0,
    );
    await waitForCount(this, `${WORK_COLUMN} [data-testid="decided-row"]`, 0);
  },
);

/** THE DECIDED ROW THAT SAYS `text` — on the board's group or the work's own
 *  card, whichever is in front. */
const decidedRow = (world: KoluWorld, text: string) =>
  world.page
    .locator(
      `${WORK_COLUMN} [data-testid="decided-row"]:has-text(${JSON.stringify(text)})`,
    )
    .first();

/** THE HUMAN'S MARK — pressed on the row that says `text`, and nothing is
 *  sent to the agent: the mark moves the work's own record. The board keeps
 *  the mark in the record beside its index, so the row is selected first and
 *  the pane's button pressed; a card's row still carries its own. */
When("I mark {string} read", async function (this: KoluWorld, text: string) {
  const row = decidedRow(this, text);
  const own = row.locator('[data-testid="decided-read"]');
  if ((await own.count()) > 0) {
    await own.click();
    return;
  }
  await row.click();
  await this.page
    .locator(
      `${WORK_COLUMN} [data-testid="decided-pane"] [data-testid="decided-read"]`,
    )
    .click();
});

/** A ROW OPENED — the whole question, the options, and the hand-over it
 *  caused. On the board the record already stands beside the index, so the
 *  row is selected; on a card the row's own record opens under it. */
When(
  "I open the decided row {string}",
  async function (this: KoluWorld, text: string) {
    const row = decidedRow(this, text);
    const expander = row.locator("button[aria-expanded]");
    if ((await expander.count()) > 0) await expander.click();
    else await row.click();
  },
);

/** BACK TO THE BOARD — the works column's own way back while a work is
 *  picked. */
When("I go back to all work", async function (this: KoluWorld) {
  const back = this.page.locator(`${WORK_COLUMN} ${ALL_WORK}`);
  if ((await back.count()) > 0) await back.click();
});

When("I open the work's details", async function (this: KoluWorld) {
  await openWorkDetails(this);
});

/** THE QUIET COUNT on the Conductor's tab — outlined and neutral, never the
 *  needs-you violet: nothing waits on you, there is something to read. */
Then(
  "the conductor tab should say {int} to read",
  async function (this: KoluWorld, count: number) {
    await waitForAtLeastOne(
      this,
      `${TAB} [data-testid="conductor-to-read"]:has-text("${count} to read")`,
    );
  },
);

Then(
  "the conductor tab should show no to-read mark",
  async function (this: KoluWorld) {
    await waitForCount(this, `${TAB} [data-testid="conductor-to-read"]`, 0);
  },
);

/** A HELD QUESTION REACHES YOU EXACTLY AS ONE DOES TODAY: the form stands in
 *  the chat where it was asked, headed by the words the Conductor used. */
Then(
  "the chat should show the question {string} about a work",
  async function (this: KoluWorld, header: string) {
    await showChat(this);
    await waitForAtLeastOne(
      this,
      `${TRANSCRIPT} [data-testid="work-question"]:has-text(${JSON.stringify(header)})`,
    );
  },
);

/** A DECISION THE CONDUCTOR MADE ITSELF: recorded like any other, but
 *  sourced `away`, so it is drawn in the card's own “Decided for you”
 *  section — every one, unread first, never cut to the latest three. A person
 *  reading the card months later knows nobody was asked. */
Then(
  "the work's decisions should include {string} decided while away",
  async function (this: KoluWorld, text: string) {
    const putBack = await pickToRead(this);
    await pollFor({
      observe: async () =>
        this.page
          .locator(`${WORK_COLUMN} [data-testid="decided-row"]`)
          .evaluateAll((all) =>
            all.map((one) =>
              (one.textContent ?? "").replace(/\s+/g, " ").trim(),
            ),
          ),
      isDone: (read) => read.some((one) => one.includes(text)),
      timeoutMs: POLL_TIMEOUT,
      onTimeout: (read, ms) =>
        new Error(
          `no decision made for you reads ${JSON.stringify(text)} after ${ms}ms; the card holds ${JSON.stringify(read)}`,
        ),
    });
    await putBack();
  },
);

/** THE SUMMARY kolu writes when Away goes off: ONE notice, several lines.
 *  Read whitespace-collapsed, so a step says what the line SAYS and not how
 *  the paragraph happens to wrap. */
async function awaySummary(world: KoluWorld): Promise<string> {
  await showChat(world);
  let inventoryAtTimeout = "(not observed)";
  return pollFor({
    observe: async () =>
      (
        await world.page
          .locator(`${TRANSCRIPT} ${ROW}[data-row-kind="notice"]`)
          .evaluateAll((all) =>
            all
              .map((one) => (one.textContent ?? "").replace(/\s+/g, " ").trim())
              .filter((one) => one.includes("While you were away")),
          )
      ).at(-1) ?? "",
    isDone: (seen) => seen !== "",
    timeoutMs: POLL_TIMEOUT,
    onTick: async () => {
      inventoryAtTimeout = await transcriptInventory(world);
    },
    onTimeout: (_last, ms) =>
      new Error(
        `no notice said what happened while you were away after ${ms}ms; the transcript holds ${inventoryAtTimeout}`,
      ),
  });
}

Then(
  "the away summary should say {string}",
  async function (this: KoluWorld, text: string) {
    const said = await awaySummary(this);
    assert.ok(
      said.includes(text),
      `the summary does not say ${JSON.stringify(text)}; it reads ${JSON.stringify(said)}`,
    );
  },
);

/** ONE OF KOLU'S OWN LINES in the chat — a notice row — saying this. */
Then(
  "the chat should show kolu's notice saying {string}",
  async function (this: KoluWorld, text: string) {
    await showChat(this);
    await waitForAtLeastOne(
      this,
      `${TRANSCRIPT} ${ROW}[data-row-kind="notice"]:has-text(${JSON.stringify(text)})`,
    );
  },
);

/** THE SETUP LINE AFTER A DECISION MADE WHILE AWAY: on green reads hand
 *  over, sourced `away`, and the card says beneath it that kolu set it and
 *  why — a person who chose merge must not read it as their own answer. */
Then(
  "the work's Setup line should say kolu set on green to hand over",
  async function (this: KoluWorld) {
    await waitForDecision(
      this,
      "hand-over",
      '[data-key="on-green"][data-from="away"]',
      "by kolu",
    );
    const putBack = await pickToRead(this);
    await waitForAtLeastOne(
      this,
      `${WORK_COLUMN} [data-testid="work-setup-set-by-kolu"]:has-text("set by kolu")`,
    );
    await putBack();
  },
);

/** ON A PHONE the switch is where it is on a desktop — in the header, which
 *  both of the phone's tabs carry — and the header's row holds it: a control
 *  hanging out of its own row is how a crowded header fails first. */
Then(
  "the Away switch should be in the conductor's header",
  async function (this: KoluWorld) {
    await enterConductor(this);
    const away = this.page.locator(`${PANE} header ${AWAY_CONTROL}`);
    await away.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    const row = await this.page.locator(`${PANE} header`).first().boundingBox();
    const box = await away.boundingBox();
    assert.ok(
      row !== null && box !== null,
      "the header or the switch is not drawn",
    );
    assert.ok(
      box.x >= row.x - 1 && box.x + box.width <= row.x + row.width + 1,
      `the Away switch (x=${box.x}..${box.x + box.width}) hangs out of the header row (x=${row.x}..${row.x + row.width})`,
    );
  },
);

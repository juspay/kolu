/**
 * Steps for the kaval daemon lifecycle (B2 — the door).
 *
 * "Killing kaval mid-session" SIGKILLs the daemon the worker's server spawned
 * (via the gate it wrote), simulating a `pkill kaval`. The server's supervisor
 * endpoint sees the socket close, flips to `degraded`, and publishes it on the
 * `daemonStatus` surface — which drives the client's DegradedCanvas. The test
 * asserts that honest surface appears, not the empty-state welcome.
 */

import * as assert from "node:assert";
import * as fs from "node:fs";
import { Then, When } from "@cucumber/cucumber";
import {
  isPidLive,
  kavalGate,
  killKavalDaemon,
  readPadiLogRecords,
  readKavalGatePid,
  readPadiGatePid,
} from "../support/hooks.ts";
import {
  identityChipSelector,
  openActiveHostDiagnostics,
} from "../support/hostChip.ts";
import { APP_KEY, type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";

/** What the page showed since the restart was confirmed, latched in the page as
 *  `window.__kavalRestart`: `warming` once the restart screen
 *  (`daemon-warming`) was in the DOM, `card` once the restore card
 *  (`session-restore`) was. */
interface RestartRecord {
  warming: boolean;
  card: boolean;
}

// A restart's end state equals its start state: the same terminals come back
// under the same ids, and the daemon mark reads `connected` both before and
// after. So no check after a restart means anything unless the page is first
// seen to have SHOWN the restart — the confirm click resolves ~40 ms in, and
// the page shows the restart only ~60 ms in. This recorder is armed just
// before the confirm click and stays connected, so every later step can ask
// both "did the restart show?" and "did the restore card ever show?".
async function armRestartRecorder(world: KoluWorld): Promise<void> {
  // No named function bindings inside evaluate (esbuild keepNames — see the
  // toast recorder below); the observer callback is passed inline.
  await world.page.evaluate(() => {
    const state = window as unknown as {
      __kavalRestart?: { warming: boolean; card: boolean };
      __kavalRestartObserver?: MutationObserver;
    };
    state.__kavalRestartObserver?.disconnect();
    const record = {
      warming:
        document.querySelector('[data-testid="daemon-warming"]') !== null,
      card: document.querySelector('[data-testid="session-restore"]') !== null,
    };
    state.__kavalRestart = record;
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="daemon-warming"]')) {
        record.warming = true;
      }
      if (document.querySelector('[data-testid="session-restore"]')) {
        record.card = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    state.__kavalRestartObserver = observer;
  });
}

/** The recorder's latches, or `null` when no restart step armed it. */
async function readRestartRecord(
  world: KoluWorld,
): Promise<RestartRecord | null> {
  return world.page.evaluate(
    () =>
      (window as unknown as { __kavalRestart?: RestartRecord })
        .__kavalRestart ?? null,
  );
}

/** Confirm the Restart kaval guard, then wait until the page has SHOWN the
 *  restart (the warming screen mounted). Shared by both restart steps, so no
 *  check after either can run against the state from before the restart. */
async function confirmRestartAndSeeIt(world: KoluWorld): Promise<void> {
  await armRestartRecorder(world);
  await world.page.locator('[data-testid="restart-kaval-confirm"]').click();
  try {
    await world.page.waitForFunction(
      () =>
        (window as unknown as { __kavalRestart?: RestartRecord }).__kavalRestart
          ?.warming === true,
      undefined,
      { timeout: POLL_TIMEOUT },
    );
  } catch (cause) {
    const shown = await world.page.evaluate(() => ({
      daemonStates: [...document.querySelectorAll("[data-daemon-state]")].map(
        (el) => el.getAttribute("data-daemon-state"),
      ),
      toasts: [...document.querySelectorAll("[data-sonner-toaster] li")].map(
        (li) => li.textContent?.trim() ?? "",
      ),
    }));
    throw new Error(
      `the restart never showed on the page within ${POLL_TIMEOUT}ms (no daemon-warming screen); ` +
        `the page shows daemon states ${JSON.stringify(shown.daemonStates)} ` +
        `and toasts ${JSON.stringify(shown.toasts)}`,
      { cause },
    );
  }
}

// Install a durable toast recorder BEFORE the recycle. solid-sonner toasts
// auto-dismiss (~4s), so the "Failed to set parent" toast the reconcile pops
// during the drain window can vanish before the daemon finishes warming — a
// point-in-time query would race it. A MutationObserver captures every toast's
// text into `window.__errorToasts` so the later assertion sees it even after it
// has been dismissed.
When("I start recording error toasts", async function (this: KoluWorld) {
  // No named function bindings inside evaluate: esbuild's keepNames wraps a
  // `const fn = () => {}` in a `__name(...)` helper that isn't defined in the
  // page context (ReferenceError). Anonymous callbacks passed directly are safe.
  await this.page.evaluate(() => {
    (window as unknown as { __errorToasts: string[] }).__errorToasts = [];
    new MutationObserver(() => {
      const seen = (window as unknown as { __errorToasts: string[] })
        .__errorToasts;
      for (const li of document.querySelectorAll("[data-sonner-toaster] li")) {
        const text = li.textContent?.trim() ?? "";
        if (text && !seen.includes(text)) seen.push(text);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
});

Then(
  "no {string} error toast should have been shown",
  async function (this: KoluWorld, forbidden: string) {
    const seen = await this.page.evaluate(
      () =>
        (window as unknown as { __errorToasts?: string[] }).__errorToasts ?? [],
    );
    const offending = seen.filter((t) => t.includes(forbidden));
    assert.deepStrictEqual(
      offending,
      [],
      `Expected no toast containing "${forbidden}", but saw: ${JSON.stringify(
        offending,
      )} (all toasts: ${JSON.stringify(seen)})`,
    );
  },
);

// Symptom 2 (the split comes back HIDDEN after a recycle+restore). STRONGER than
// "the sub-panel should be visible": that step only waits for the tab bar, which
// renders on `isExpanded()` = `hasSubs() && !collapsed`, and `collapsed` defaults
// to false — so the tab bar shows even while the split content stays hidden. The
// sub PANE is `visible` only when `activeSubTab === subId`
// (TerminalContent.tsx), and the one place that seeds a restored parent's active
// sub-tab — `hydrateFromTerminals` in useSessionRestore — is short-circuited by
// the view-seed latch (set true on the first live load) unless the restore
// re-arms it. The restore keeps each terminal's OWN id, so this is not about an
// id changing: it is about whether the client's view state was seeded from the
// restored tree at all. Wait for the sub-terminal CONTENT to actually be
// visible, not merely the surrounding chrome.
Then(
  "the restored split sub-terminal should be visible",
  async function (this: KoluWorld) {
    await this.page
      .locator("[data-sub-terminal][data-visible]")
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
  },
);

// The slow-daemon notice: SIGSTOP the worker's kaval so every supervision probe
// goes unanswered, then SIGCONT from a timer so the scenario can watch the
// notice appear and go away while it is stopped (the notice shows about five
// seconds in, and nothing is restarted). The step must NOT block for the pause —
// the assertions run while the daemon is still stopped.
When(
  "I pause the kaval daemon for {int} seconds",
  async function (this: KoluWorld, seconds: number) {
    const pid = readKavalGatePid();
    if (pid === undefined) {
      throw new Error(
        "no kaval daemon to pause — the server should have spawned one at boot",
      );
    }
    this.capturedKavalPid = pid;
    process.kill(pid, "SIGSTOP");
    setTimeout(() => {
      // Best-effort: a scenario that tore the world down first must not fail
      // here — the assertion below reports the outcome.
      try {
        process.kill(pid, "SIGCONT");
      } catch {
        // Already gone.
      }
    }, seconds * 1_000).unref();
  },
);

const SLOW_NOTICE = "The terminal daemon is answering slowly";

Then(
  "the slow-daemon notice should be visible",
  async function (this: KoluWorld) {
    await this.page
      .locator("[data-sonner-toaster] li")
      .filter({ hasText: SLOW_NOTICE })
      .first()
      .waitFor({ state: "visible", timeout: 25_000 });
  },
);

Then("the slow-daemon notice should go away", async function (this: KoluWorld) {
  // It goes when the daemon answers on time again — after the SIGCONT timer,
  // plus one probe. Nothing dismissed it: the notice has no timeout.
  await this.page
    .locator("[data-sonner-toaster] li")
    .filter({ hasText: SLOW_NOTICE })
    .first()
    .waitFor({ state: "detached", timeout: 30_000 });
});

Then(
  "the kaval daemon still has the same pid",
  async function (this: KoluWorld) {
    if (this.capturedKavalPid === undefined) {
      throw new Error(
        "no captured kaval pid — run 'I pause the kaval daemon for …' first",
      );
    }
    assert.strictEqual(
      readKavalGatePid(),
      this.capturedKavalPid,
      "a slow daemon must not be replaced — the gate pid changed",
    );
  },
);

When("the kaval daemon is killed", async function (this: KoluWorld) {
  const pid = killKavalDaemon();
  if (pid === undefined) {
    throw new Error(
      "no kaval daemon to kill — the server should have spawned one at boot",
    );
  }
});

// The "recycles kaval, not padi" proof. Capture BOTH gate pids before the
// restart; the arms below assert the kaval pid CHANGED (recycled) while the padi
// pid stayed put (padi never restarts — `recycleKaval` is its internal
// supervisory op, distinct from the `control.drain` padi-upgrade path).
When(
  "I capture the padi and kaval daemon pids",
  async function (this: KoluWorld) {
    this.capturedPadiPid = readPadiGatePid();
    this.capturedKavalPid = readKavalGatePid();
    if (this.capturedPadiPid === undefined) {
      throw new Error(
        "no padi gate pid to capture — the server should have spawned padi at boot",
      );
    }
  },
);

// Open the kaval mark's info dialog (via the host diagnostics popover — quiet
// strip), where the "Restart kaval" button lives for a RUNNING (not degraded)
// daemon — the live-but-stuck arm's entry point.
When("I open the kaval rail dialog", async function (this: KoluWorld) {
  await openActiveHostDiagnostics(this.page);
  await this.page.locator(identityChipSelector("kaval-identity-chip")).click();
  await this.page.waitForSelector('[data-testid="restart-kaval"]', {
    timeout: POLL_TIMEOUT,
  });
});

// W3.2 — under a LOCAL binding the "Running daemons" list shows exactly ONE group (the
// bound host, which IS this machine): the bound-host kaval list, with the live daemon
// badged "in use by kolu", and NO separate "this machine, not the bound host" group (a
// second group would show two lists for one truth). The remote-binding split (two labeled
// groups) rides the ssh lane — `remotePadiSsh.test.ts` proves the member answers over the
// hop; the local dialog is the no-duplication half.
Then(
  "the running-daemons list shows one group with the live kaval, no duplicate local group",
  async function (this: KoluWorld) {
    const boundHost = this.page.locator(
      '[data-testid="kaval-bound-host-daemons"]',
    );
    await boundHost.waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    // Local mode → the plain "Running kaval daemons" heading (no "Kaval daemons on <host>").
    await boundHost
      .getByRole("heading", { name: "Running kaval daemons" })
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    // The live local kaval is badged the active one.
    await boundHost
      .getByText("in use by kolu")
      .first()
      .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    // No second, duplicate local-scan group under a local binding.
    assert.strictEqual(
      await this.page
        .locator('[data-testid="kaval-local-scan-daemons"]')
        .count(),
      0,
      "a local binding must show ONE daemon group, not a duplicate 'this machine' group",
    );
  },
);

// The same session-preserving Restart the degraded canvas fires, reached from the
// rail dialog for a live daemon: click the button, then confirm through the
// inline destructive-action guard.
When("I restart kaval from the rail dialog", async function (this: KoluWorld) {
  await this.page.locator('[data-testid="restart-kaval"]').click();
  await confirmRestartAndSeeIt(this);
});

Then(
  "the kaval daemon has been recycled with a fresh pid",
  async function (this: KoluWorld) {
    if (this.capturedKavalPid === undefined) {
      throw new Error(
        "no captured kaval pid — run 'I capture the padi and kaval daemon pids' first",
      );
    }
    // The gate reads the fresh kaval's pid once it has claimed it; the recycle
    // rewrites it, so poll until it differs from the captured one (or timeout).
    let current: number | undefined;
    const deadline = Date.now() + POLL_TIMEOUT;
    do {
      current = readKavalGatePid();
      if (current !== undefined && current !== this.capturedKavalPid) break;
      await new Promise((r) => setTimeout(r, 100));
    } while (Date.now() < deadline);
    if (current === undefined || current === this.capturedKavalPid) {
      throw new Error(
        `kaval was NOT recycled — gate pid is still ${String(current)} ` +
          `(captured ${this.capturedKavalPid}); a stuck-but-alive kaval must be ` +
          "killed + respawned, not adopted",
      );
    }
    if (!isPidLive(current)) {
      throw new Error(
        `the recycled kaval's gate pid ${current} names no live process`,
      );
    }
  },
);

/** The captured kaval pid, or a loud failure naming the step that captures it. */
function capturedKaval(world: KoluWorld): number {
  if (world.capturedKavalPid === undefined) {
    throw new Error(
      "no captured kaval pid — run 'I capture the padi and kaval daemon pids' first",
    );
  }
  return world.capturedKavalPid;
}

/** Damage THIS worker's kaval gate, after asserting it still names `pid` —
 *  every record-damage step below damages the record of the daemon it captured,
 *  never a gate some other process wrote in between. The record is opened `r+`
 *  (no create): a record that vanished fails the step instead of being made.
 *  The owner-only mode changes nothing without `O_CREAT`; it is there because
 *  CodeQL's temp-file query reads any open without one as a loose creation. */
function damageRecordOf(pid: number, damage: (fd: number) => void): void {
  const fd = fs.openSync(kavalGate(), "r+", 0o600);
  try {
    const body = fs.readFileSync(fd, "utf8");
    assert.strictEqual(
      Number.parseInt(body, 10),
      pid,
      `the kaval gate names ${JSON.stringify(body)}, not the captured pid ${pid}`,
    );
    damage(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// The record a clock step leaves: the pid is right, the start instant can no
// longer match any reading of the live process.
When(
  "the kaval daemon's pid record is given a start time that cannot match",
  async function (this: KoluWorld) {
    const pid = capturedKaval(this);
    damageRecordOf(pid, (fd) => {
      fs.ftruncateSync(fd, 0);
      fs.writeSync(fd, `${pid}\t1\n`, 0);
    });
  },
);

// A present record with nothing usable in it — the reader answers `malformed`,
// and the daemon leaves a PRESENT file alone, so the restart meets a serving
// daemon no record names.
When(
  "the kaval daemon's pid record is emptied",
  async function (this: KoluWorld) {
    damageRecordOf(capturedKaval(this), (fd) => fs.ftruncateSync(fd, 0));
  },
);

// What an age-based temp cleaner does: the regular file goes, the socket stays.
When(
  "the kaval daemon's pid record is removed",
  async function (this: KoluWorld) {
    damageRecordOf(capturedKaval(this), () => fs.unlinkSync(kavalGate()));
  },
);

/** Poll padi's own log until a record satisfies `want`, or fail naming `what`. */
async function padiLogShows(
  what: string,
  want: (record: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>[]> {
  const deadline = Date.now() + POLL_TIMEOUT;
  let records: Record<string, unknown>[] = [];
  do {
    records = readPadiLogRecords();
    if (records.some(want)) return records;
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < deadline);
  throw new Error(`padi's log never showed ${what}`);
}

const msgOf = (r: Record<string, unknown>): string =>
  typeof r.msg === "string" ? r.msg : "";

// The witness for the "no usable record" path: the gate-less recovery's kill
// line, naming the captured daemon and what the record read.
Then(
  "padi stopped the captured kaval as a daemon no pid record named, its record read as malformed",
  async function (this: KoluWorld) {
    const pid = capturedKaval(this);
    await padiLogShows(
      `the gate-less recovery stopping kaval ${pid} with gateRecord "malformed"`,
      (r) =>
        msgOf(r).startsWith("recovered a gate-less daemon") &&
        r.holderPid === pid &&
        r.gateRecord === "malformed",
    );
  },
);

// The witness for the "record no longer matches" path: the gate reader named the
// captured daemon through the kernel, so the ordinary recycle stopped it — and the
// gate-less recovery never ran for it.
Then(
  "padi named the captured kaval through the kernel, not the gate-less recovery",
  async function (this: KoluWorld) {
    const pid = capturedKaval(this);
    const records = await padiLogShows(
      `the clock-moved line naming kaval ${pid}`,
      (r) =>
        msgOf(r).includes(
          "clock moved; the kernel shows this pid holding the socket",
        ) && r.holderPid === pid,
    );
    const names = (r: Record<string, unknown>): boolean =>
      r.holderPid === pid ||
      r.reportedPid === pid ||
      (Array.isArray(r.holders) && r.holders.includes(pid));
    const gateless = records.filter(
      (r) => msgOf(r).includes("gate-less") && names(r),
    );
    assert.deepStrictEqual(
      gateless.map(msgOf),
      [],
      `the gate-less recovery ran for kaval ${pid}`,
    );
  },
);

Then("the captured kaval process is gone", async function (this: KoluWorld) {
  const pid = capturedKaval(this);
  const deadline = Date.now() + POLL_TIMEOUT;
  while (isPidLive(pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (isPidLive(pid)) {
    throw new Error(
      `the captured kaval process ${pid} is still running — the restart kept the old daemon instead of replacing it`,
    );
  }
});

Then(
  "the kaval daemon's pid record comes back naming the same pid",
  async function (this: KoluWorld) {
    const pid = capturedKaval(this);
    let current: number | undefined;
    const deadline = Date.now() + POLL_TIMEOUT;
    do {
      current = readKavalGatePid();
      if (current === pid) return;
      await new Promise((r) => setTimeout(r, 100));
    } while (Date.now() < deadline);
    throw new Error(
      `the kaval gate was not restored — it reads ${String(current)}, expected the serving daemon ${pid}`,
    );
  },
);

Then("the padi daemon pid is unchanged", async function (this: KoluWorld) {
  if (this.capturedPadiPid === undefined) {
    throw new Error(
      "no captured padi pid — run 'I capture the padi and kaval daemon pids' first",
    );
  }
  const current = readPadiGatePid();
  if (current !== this.capturedPadiPid) {
    throw new Error(
      `padi was restarted (gate pid ${String(current)} != captured ` +
        `${this.capturedPadiPid}) — recycleKaval must recycle KAVAL, not padi`,
    );
  }
  if (!isPidLive(this.capturedPadiPid)) {
    throw new Error(
      `padi gate pid ${this.capturedPadiPid} names no live process — padi ` +
        "must stay up across a kaval recycle",
    );
  }
});

Then("the degraded canvas is shown", async function (this: KoluWorld) {
  // The socket close → endpoint `degraded` → daemonStatus collection →
  // DegradedCanvas. Distinct from the empty-state `canvas-container`.
  await this.page.waitForSelector('[data-testid="degraded-canvas"]', {
    timeout: POLL_TIMEOUT,
  });
});

// W2.2 — the supervised restart. The degraded canvas' "Restart kaval" button
// fires padi's `lifecycle.recycleKaval` procedure: capture the session, drain,
// recycle (spawn fresh + connect) — padi itself stays up. The same button lives
// in the kaval rail dialog for a running daemon. Restart is destructive (kills
// the daemon + every terminal), so the button opens an inline confirm first —
// click through both.
When(
  "I restart kaval from the degraded canvas",
  async function (this: KoluWorld) {
    await this.page.locator('[data-testid="restart-kaval"]').click();
    await confirmRestartAndSeeIt(this);
  },
);

// B3.2 / F3 — while the recycle is in flight the supervisor holds `restarting`,
// and the drain empties the terminal list. The canvas must render the neutral
// warming surface, NOT the empty-state welcome with its enabled Restore +
// new-terminal affordances (which would let a click spawn/restore terminals into
// the daemon the recycle is about to kill). Read off the restart recorder's
// `warming` latch, which the restart step itself already waited for.
Then(
  "the warming canvas is shown while kaval restarts",
  async function (this: KoluWorld) {
    const record = await readRestartRecord(this);
    assert.ok(
      record?.warming === true,
      record === null
        ? "no restart recorder on this page — this step only follows a restart step"
        : "the warming canvas was never shown while kaval restarted",
    );
  },
);

Then(
  "the restore card is not offered until kaval is connected",
  async function (this: KoluWorld) {
    // The gate's invariant: while the warming surface is up (the daemon is not
    // yet `connected`), the empty-state restore card is absent — terminal
    // creation/restore must wait for `connected`. Read both in ONE DOM snapshot
    // so a flip-to-connected between two reads can't make this flake: the assert
    // only fires when warming is STILL present, and the restore card is too.
    const leaked = await this.page.evaluate(() => {
      const warming = document.querySelector('[data-testid="daemon-warming"]');
      const restore = document.querySelector('[data-testid="restore-session"]');
      return Boolean(warming && restore);
    });
    if (leaked) {
      throw new Error(
        "restore card was reachable while kaval was still warming — it must " +
          "be gated until the daemon is connected (F3)",
      );
    }
  },
);

// B3.2 / F3 — the warming gate must cover the keyboard/palette create path, not
// just the EmptyState/Dock affordances the canvas hides. The create shortcut
// (`Cmd+T` / `Cmd+Enter`) stays live over the neutral warming surface, so without
// the `useTerminalCrud.handleCreate` guard a keypress would call
// `client.terminal.create` against the daemon the recycle is about to kill. Press
// the shortcut, then assert in ONE DOM snapshot: if the warming surface is STILL
// up (so `daemonWarming()` was true) no `canvas-tile` may have appeared — the
// shared create chokepoint must have refused.
When(
  "I press the create terminal shortcut while kaval restarts",
  async function (this: KoluWorld) {
    await this.page.keyboard.press(`${APP_KEY}+t`);
  },
);

Then(
  "no terminal is created while kaval is warming",
  async function (this: KoluWorld) {
    const leaked = await this.page.evaluate(() => {
      const warming = document.querySelector('[data-testid="daemon-warming"]');
      const tile = document.querySelector('[data-testid="canvas-tile"]');
      return Boolean(warming && tile);
    });
    if (leaked) {
      throw new Error(
        "a terminal was created via the keyboard shortcut while kaval was " +
          "still warming — the create chokepoint must refuse until the " +
          "daemon is connected (F3)",
      );
    }
  },
);

Then("the daemon returns to running", async function (this: KoluWorld) {
  // The mark reads `connected` before the restart too, so this step means
  // nothing unless the page first showed the restart — the restart step
  // waited for that; refuse to run without it.
  const record = await readRestartRecord(this);
  if (record === null || !record.warming) {
    throw new Error(
      "no restart was seen on this page — this step only follows a restart step",
    );
  }
  // Quiet strip: the connected-state attribute lives on the Kaval mark inside
  // the diagnostics popover (not on every chip). Open that panel idempotently,
  // then wait in ONE page-side read for all three: the restart screen gone, no
  // degraded canvas, and the mark `connected`. The canvas and the popover mark
  // read the daemon status through two subscriptions that disagree for ~5 ms,
  // so reading only the mark can resolve while the canvas still shows the
  // restart; reading both closes that gap. A fresh spawn under CI load can be
  // slow.
  await openActiveHostDiagnostics(this.page);
  await this.page.waitForFunction(
    () =>
      document.querySelector('[data-testid="daemon-warming"]') === null &&
      document.querySelector('[data-testid="degraded-canvas"]') === null &&
      document.querySelector(
        '[data-testid="host-diagnostics-popover"] [data-daemon-state="connected"]',
      ) !== null,
    undefined,
    { timeout: 45_000 },
  );
});

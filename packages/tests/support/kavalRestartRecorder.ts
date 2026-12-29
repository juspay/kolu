/**
 * The in-page record of one Restart kaval, owned here and nowhere else.
 *
 * A restart's end state equals its start state: the same terminals come back
 * under the same ids, and the daemon mark reads `connected` both before and
 * after. So no check after a restart means anything unless the page is first
 * seen to have SHOWN the restart — the confirm click resolves ~40 ms in, and
 * the page shows the restart only ~60 ms in. The recorder is armed just before
 * the confirm click and stays connected, latching two facts:
 *
 * - `warming` once the restart screen (`daemon-warming`) was in the DOM;
 * - `card` once the restore card (`session-restore`) was.
 *
 * The observer stays connected and its callbacks run before any later
 * `evaluate`, so a card in the DOM at read time is already latched: `card`
 * alone answers both "did it flash?" and "is it there now?".
 */

import type { Page } from "playwright";

/** What the page showed since the recorder was armed. */
export interface RestartRecord {
  warming: boolean;
  card: boolean;
}

/** The window slot, named and typed once. */
type RecorderSlot = {
  __kavalRestart?: RestartRecord;
  __kavalRestartObserver?: MutationObserver;
};

/** Arm (or re-arm) the recorder: both latches start from the DOM as it is now,
 *  and arming again disconnects the previous observer. */
export async function armRestartRecorder(page: Page): Promise<void> {
  // No named function bindings inside evaluate: esbuild's keepNames wraps a
  // `const fn = () => {}` in a `__name(...)` helper that isn't defined in the
  // page context. The observer callback is passed inline.
  await page.evaluate(() => {
    const slot = window as unknown as RecorderSlot;
    slot.__kavalRestartObserver?.disconnect();
    const record: RestartRecord = {
      warming:
        document.querySelector('[data-testid="daemon-warming"]') !== null,
      card: document.querySelector('[data-testid="session-restore"]') !== null,
    };
    slot.__kavalRestart = record;
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="daemon-warming"]')) {
        record.warming = true;
      }
      if (document.querySelector('[data-testid="session-restore"]')) {
        record.card = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    slot.__kavalRestartObserver = observer;
  });
}

/** Resolve once the recorder has latched `warming`; rejects with Playwright's
 *  timeout error after `timeoutMs`. */
export async function waitForRestartShown(
  page: Page,
  timeoutMs: number,
): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as RecorderSlot).__kavalRestart?.warming === true,
    undefined,
    { timeout: timeoutMs },
  );
}

/** The recorder's latches. Throws when no restart step armed it on this page —
 *  every reader follows a restart step, so a missing recorder is a wiring fault. */
export async function restartRecord(page: Page): Promise<RestartRecord> {
  const record = await page.evaluate(
    () => (window as unknown as RecorderSlot).__kavalRestart ?? null,
  );
  if (record === null) {
    throw new Error(
      "no restart recorder on this page — this step only follows a restart step",
    );
  }
  return record;
}

/**
 * Desktop host chip row — the seating of pool hosts at a wide viewport.
 *
 * The strip's two reactive inputs are measurements: each chip's natural
 * width (a hidden twin row) and the row's OWN available width, both read
 * through `createResizeObserver` (`client/src/host/HostSelectorStrip.tsx`).
 * When the row's observer never attaches, `containerWidth` stays 0, the
 * chips' budget goes negative and every host but the mandatory active one
 * folds into the "⋯ +N" trigger — at any window size. One pool host hides
 * that completely (the active chip is seated unconditionally by
 * `computeVisibleHosts`), which is why these steps put a SECOND host in the
 * pool before looking at the row.
 */

import assert from "node:assert/strict";
import { After, Then, When } from "@cucumber/cucumber";
import { encodeHostKey, LOCAL_HOST } from "kolu-common/hostKey";
import type { HostKey } from "kolu-common/hostKey";
import { surfaceCall } from "../support/rpcWire.ts";
import { type KoluWorld, POLL_TIMEOUT } from "../support/world.ts";

/** The guest pool member this feature adds.
 *
 *  `.invalid` is RFC 2606's permanently-unresolvable TLD, so the session's
 *  reconnect loop can never reach anything and no login is ever attempted —
 *  the harness provisions nothing and touches no other machine. That is
 *  sufficient here because the strip renders MEMBERSHIP, not reachability:
 *  the pool's `buildEntry` is synchronous and defers the dial into the
 *  session's own loop, so an unreachable host is a full member (its entry
 *  simply reports a failed/connecting link) and gets a chip, a measured
 *  width and a seat exactly like a live one. */
const GUEST_HOST: HostKey = {
  kind: "remote",
  target: "kolu-e2e-guest.invalid",
};
const GUEST_KEY = encodeHostKey(GUEST_HOST);
const LOCAL_KEY = encodeHostKey(LOCAL_HOST);

const CHIP_ROW = '[data-testid="host-chip-row"]';
/** Scoped to the row ON PURPOSE: the strip also mounts a hidden measuring
 *  twin per host, so a bare `host-chip` query matches every host twice. */
const seatedChip = (key: string): string =>
  `${CHIP_ROW} [data-testid="host-chip"][data-host="${key}"]`;
/** The hidden measuring row's per-host element. It mounts one node per
 *  POOL MEMBER regardless of the fit decision, so it is the honest proof
 *  that membership reached the browser — a wait on a SEATED chip would be
 *  waiting on the very outcome under test. */
const measuredHost = (key: string): string => `[data-host-key="${key}"]`;

When(
  "an unreachable guest host joins the pool",
  async function (this: KoluWorld) {
    // The product's own root procedure — the one `client/src/host/addHost.ts`
    // calls behind the strip's "+" popover. Driving it from the harness
    // rather than through the popover keeps the ACTIVE host local (the UI
    // path also requests an activate-on-join jump), so the row under test
    // holds the resting arrangement: local active, guest beside it.
    await surfaceCall("hosts/add", { host: GUEST_HOST });
    // Prove the add LANDED in the browser's host list before asserting
    // anything about seating: the hidden measuring row carries every pool
    // member, seated or overflowed, so this wait is true in both outcomes
    // and cannot pass the scenario by itself.
    await this.page
      .locator(measuredHost(GUEST_KEY))
      .waitFor({ state: "attached", timeout: POLL_TIMEOUT });
  },
);

Then(
  "the host chip row should seat the local host and the guest host",
  async function (this: KoluWorld) {
    for (const key of [LOCAL_KEY, GUEST_KEY]) {
      await this.page
        .locator(seatedChip(key))
        .waitFor({ state: "visible", timeout: POLL_TIMEOUT });
    }
    // Both are seated — and nothing else is, so a future third member can't
    // make this scenario quietly assert less than it says.
    const seated = await this.page
      .locator(`${CHIP_ROW} [data-testid="host-chip"]`)
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-host")));
    assert.deepEqual(seated, [LOCAL_KEY, GUEST_KEY]);
  },
);

Then(
  "there should be no host overflow trigger",
  async function (this: KoluWorld) {
    // `waitFor({ state: "detached" })` rather than a bare count: the first
    // frame renders against guessed chip widths and a not-yet-measured row,
    // so a trigger may exist for a frame or two before the observers deliver.
    // What this pins is the SETTLED row — at 1920px both chips fit, so the
    // trigger must be gone and stay gone.
    await this.page
      .locator('[data-testid="host-overflow-trigger"]')
      .waitFor({ state: "detached", timeout: POLL_TIMEOUT });
    const triggers = await this.page
      .locator('[data-testid="host-overflow-trigger"]')
      .count();
    assert.equal(triggers, 0);
  },
);

/** Pool membership is a SERVER fact persisted in the conf store
 *  (`server/src/hostPersistence.ts`), and the per-scenario `Before` hook
 *  resets preferences and padi — not the pool. Without this the guest would
 *  ride along into every later scenario this worker runs. Tolerant of a
 *  scenario that failed before the add: removing an unknown host throws,
 *  and that must not mask the real failure. */
After({ tags: "@guest-host" }, async () => {
  await surfaceCall("hosts/remove", { host: GUEST_HOST }).catch(
    () => undefined,
  );
});

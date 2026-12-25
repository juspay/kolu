# E2E Tests

End-to-end tests using [Cucumber.js](https://github.com/cucumber/cucumber-js) with [Playwright](https://playwright.dev/) for browser automation.

## E2E governance and timing

E2E graduation is auditable before any scenario is deleted:

- `scenario-inventory.json` is an append-only history of executable scenario
  revisions. A revision fingerprints backgrounds, steps, tags, expanded
  Examples values, data tables, and doc strings—not merely a scenario title or
  row count.
- `coverage-ledger.yaml` must contain a landed row for every revision that
  disappears. Every row names its real defect surface, retained user journey,
  and destination lane. A `replace` action also requires collected replacement
  evidence and the human review note that accepted it as equivalent at the
  declared defect surface; a `retain-smoke` action is covered by its strictly
  stronger retained browser journey.
- `just test-e2e-governance` compares inventory records with every committed
  version of the inventory reachable from `HEAD`, so deleting or editing
  history in a later commit fails even in detached CI.
  New or intentionally
  revised scenarios are appended with `cd packages/tests && pnpm
  inventory:update` and then reviewed.
- Every Cucumber run writes `reports/messages.ndjson` and reduces it to
  `reports/e2e-timing.json`. The report keeps every attempt, retry, wall-clock
  duration, final-attempt duration, hook time apart from step time, and
  per-feature totals; reports remain gitignored run artifacts. Because the
  report stays on the machine that ran the suite, the run also prints where
  its time went: `e2e timing: hooks=<s>s steps=<s>s` (worker seconds, so
  parallel workers add up), an `e2e slow: <ms> <feature> :: <scenario>` line
  for each of the 20 slowest final attempts, and an
  `e2e feature: <ms> <feature> (<n> scenarios)` line for each of the 10
  features with the largest total. The recipes around it print
  `e2e: dev-build=<s>s` (`ci::e2e`'s two dev-mode builds), `e2e: build=<s>s`
  (`just test`'s own two), `e2e-lock: waited <s>s` and
  `e2e: cucumber-start epoch=<unix seconds>`.
- `baseline-census.json` records Wave 0's starting census. Collect at least five
  independently leased runs per platform in a `baseline-samples.json`, then run
  `pnpm baseline:report baseline-samples.json baseline-summary.json`; the
  reducer refuses fewer samples and reports medians and IQRs for E2E, unit,
  daemon, whole-pipeline critical path, attempts, and retries.

The ledger is a guardrail, not an equivalence oracle. CI proves immutable
history, complete ledger rows, current browser survivors, non-empty platform
declarations, and collection of every named test. Human review decides whether a
replacement preserves the same user promise through the same defect surface;
`reviewEvidence.note` records that non-executable decision without pretending
CI proved semantic equivalence.

## Structure

```
packages/tests/
├── cucumber.js              # Cucumber config (profiles)
├── features/                # Gherkin scenarios
│   ├── smoke.feature        # Page load, health endpoint
│   └── terminal.feature     # Canvas rendering, resize, zoom, WebSocket
├── step_definitions/        # Step implementations (Playwright)
│   ├── smoke_steps.ts
│   └── terminal_steps.ts
└── support/
    ├── world.ts             # KoluWorld — shared state + terminal helpers
    └── hooks.ts             # Browser lifecycle, server startup, screenshots
```

## Running

```bash
# Boots `just dev`'s own stack (devSmoke.ts): kolu loads clean, a hot reload
# keeps the terminals, and stopping the run ends everything it started
just test-dev

# Full build + test (starts server via nix run)
just test
```

Scenarios tagged `@skip` are excluded by default (regression harnesses for known-broken behavior). Run them with `CUCUMBER_TAGS='@skip' just test-quick features/foo.feature`.

Set `HEADLESS=false` to see the browser:

```bash
cd packages/tests && REUSE_SERVER=1 HEADLESS=false nix develop ../..#default -c npx tsx node_modules/.bin/cucumber-js --profile ui
```

## Environment

| variable | meaning |
|---|---|
| `CUCUMBER_TAGS` | Replaces the default tag filter (`not @skip and not @recording and not @recompute`, plus `not @skip-darwin` on macOS; `KOLU_X11CAP` admits `@recording` and `KOLU_E2E_RECOMPUTE` admits `@recompute`). `CUCUMBER_TAGS='@skip'` runs only the skipped scenarios. |
| `CUCUMBER_PARALLEL` | Worker count; unset means one worker. `just test` sizes it from the host's cores (one world per three cores, capped at 8 — 6 on darwin), `just test-quick` defaults to 4. |
| `CUCUMBER_RETRY` | Scenario retry budget. Default 0, so a run shows a real failure the first time. Neither CI lane sets one — both pass on the first attempt — and nothing narrows it, so a locally set budget applies to every scenario. |
| `CUCUMBER_SHARD` | Cucumber's native one-based `<index>/<total>` scenario shard. `ci::e2e` derives it from odu's zero-based `ODU_SHARD_INDEX` and the `ODU_SHARD_TOTAL` it actually obtained, so each borrowed CI box runs one slice. `just test` and `just test-quick` leave it unset and run every scenario. |
| `HEADLESS` | `false` opens a visible browser. |
| `KOLU_SERVER` | The server under test: a binary path each worker spawns on a random port, or an `http://` URL of a server you are already running. `just test` points it at the nix-built binary, `just test-quick` at `scripts/kolu-source-wrapper.sh`. |
| `KOLU_SERVER_NEXT_BUILD` | The build a scenario's deploy starts in place of `KOLU_SERVER` (`kolu is deployed under this page`): the same server with a different padi build id, so the new server's binder replaces padi as a real deploy's does. `just test` builds `.#koluBin-next-padi-build` (flake.nix `legacyPackages`: `koluBin` from the same source and commit string, with `padiBuildIdOverride`); `just test-quick` sets the source wrapper, which takes the padi build id and commit from the env the harness passes. A deploy fails when it is unset. |
| `KOLU_E2E_SOLID_DEV` | `1` asserts this run is the Solid-diagnostics one (`ci::e2e`): BeforeAll fails unless the server serves `/solid-dev.json`, the manifest only the dev-mode client dist ships. The CHECK itself needs no flag — every worker asks any server for that manifest, and a server that has one has its pages' console matched against the `marker` and `warning` strings its own bundle was built from, failing the scenario on the first (`support/solidDevBuild.ts`). It is also how the Solid-diagnostics lane names itself; it does not touch the retry budget. The lane points `KOLU_SERVER` at `.#koluBin-solid-dev` and `KOLU_SERVER_NEXT_BUILD` at `.#koluBin-solid-dev-next-padi-build`. Unset for every other run; any other value fails. |
| `KOLU_E2E_RECOMPUTE` | `1` counts what Solid recomputes during each step and prints it; `detail` also counts what each step builds ([Recompute tally](#recompute-tally)). It needs the dev-mode server (`.#koluBin-solid-dev`); BeforeAll fails on any other. Unset for every other run, which then adds nothing to the page; any other value fails. |

**Two lanes run the suite in CI.** `ci::e2e` runs every scenario against the
client built on Solid's development runtime, so one run gives both the
functional verdict and the Solid-diagnostics one. `ci::e2e-prod` runs the
scenarios tagged `@shipped-build` against the production build — the fewest
that prove the shipped build boots, connects, opens a terminal that takes
input, and survives an upgrade. Only the development build can report Solid's
diagnostics (the codes do not exist in the production engine); only the
production build is what ships. The full suite does not run on the
production build.

**Both lanes pass on the FIRST attempt.** A retry is the one thing that can
hide a failure or a diagnostic — the diagnostics verdict is thrown from an
`After` hook on a per-attempt World, so a scenario raising a finding on
attempt one and not on attempt two would pass. Two gates hold, and
`governance/devLaneRetry.test.ts` keeps them closed against the real suite (and
the production set to its tag and its missing budget):

1. **The recipes set no retry budget.** `ci::e2e` and `ci::e2e-prod` run at
   budget 0, so every scenario passes first time or fails the lane. The one
   flake the lane once tolerated ("Tile chrome lights up with the Xyne badge",
   juspay/kolu#2440) was fixed in its arrange step rather than retried.
2. **A verdict raised on ANY attempt fails the scenario for good.**
   `SolidVerdictLedger` (`support/solidDevBuild.ts`) remembers the first
   failing attempt per pickle id for the life of the worker — every attempt of
   one pickle runs in the same worker — so a budget a developer sets locally
   cannot retry a diagnostic away.

**Where the Solid-diagnostics check does not reach.** It keys on `/solid-dev.json`, and only the nix-built dev-mode client dist ships that file. A Vite-dev run (`just test-quick`, the source wrapper) or a `REUSE_SERVER` run against your own dev server serves Solid's development runtime but no manifest, so the check stays off there. That narrowing is deliberate: the warning prefixes it matches console lines against come from the manifest, extracted from the very runtime the bundle was built from (`scripts/solid-dev-manifest.mjs`), and there is nothing to match them with otherwise. Unit and component tests fail on any diagnostic already; the nix-built lane (`ci::e2e`) covers the e2e paths.

## Recompute tally

`KOLU_E2E_RECOMPUTE=1` makes any scenario report what the screen recomputed, step by step. It is a counter, not a check: it fails nothing.

**What it counts.** Solid's development runtime hands a record to anyone listening for every re-run of a memo or an effect and for every scheduler drain (a flush). A flush is one whole drain, timed from its start to its end: every scope it re-ran and every DOM write its effects made. It does not include the browser's own layout and paint afterwards. `support/recomputeTally.ts` folds those records in the page, and an `AfterStep` hook takes the fold as each step ends:

- per step: flushes, their total and longest time, each flush's time in order (`flushDurations`), scopes created, re-runs, and re-runs that produced the value they already had (`unchanged`);
- per scope name: how many distinct scopes ran under it (`nodes`), runs, unchanged runs, time, and the three most frequent direct causes.

`KOLU_E2E_RECOMPUTE=detail` adds a `built` array, one row per scope name: how many were built and the time of their first runs, and how often an effect's side-effect half ran and for how long (a forced layout shows up there). Use it to name what a step built; time a comparison under `1`, because the engine times every creation only while something listens for one.

Every step appends one JSON line to `reports/recompute.ndjson` (`scenario`, `step`, the totals, and a `rows` array with every scope that re-ran). A step that flushed or re-ran anything also prints a block: the totals, then the fifteen rows with the most runs. The file is appended to and never cleared, so delete it before a run whose record you want alone.

**Running one scenario with it.** Build the two dev-mode servers once, then name the scenario by line:

```bash
nix build .#koluBin-solid-dev --out-link "$tmp/dev"
nix build .#koluBin-solid-dev-next-padi-build --out-link "$tmp/next"
cd packages/tests
KOLU_SERVER="$tmp/dev/bin/kolu" KOLU_SERVER_NEXT_BUILD="$tmp/next/bin/kolu" \
  KOLU_E2E_SOLID_DEV=1 KOLU_E2E_RECOMPUTE=1 CUCUMBER_PARALLEL=1 \
  nix develop ../..#e2e --accept-flake-config -c pnpm test features/canvas.feature:<line>
```

Use one worker: with several, each prints its own blocks and they interleave.

**The acts to count.** `features/recompute.feature` (tagged `@recompute`, left out of the default run and admitted by this flag) holds nine everyday acts on a board of twelve terminals: idle, typing, an output burst, switching, pan and zoom, dragging a tile, the palette (opened, searched, and opened again), an agent changing state, and focus moving between two panes of one repository with the Code tab open. Its Background builds the board and rests for two seconds, so a scenario's own steps are the act. Run one scenario per process.

**Five limits to read the numbers by.**

1. **The build is slower than what ships.** It is Solid's development runtime with a listener on every re-run. Compare two runs of this build with each other; neither is the shipped build's time.
2. **Time per scope is a rough rank.** The browser's clock is about 0.1 ms coarse, and most scopes run in less. Trust the counts, and the time only to order rows.
3. **An unchanged re-run is not always waste.** A cheap gate that re-runs and gives the same answer is often what stops everything below it from running. Look at what the row costs and what it shields before removing it.
4. **An unchanged run of an effect is not free.** Solid runs an effect's side-effect half again on every recompute, so `unchanged` on an effect row means the side effect ran again with the same input. On a memo row it means nothing downstream was told.
5. **A step's count is what ran between two takes.** The fold is taken as each step ends, so work a step starts that finishes later is charged to the next step, and work after a scenario's last step is not counted.

## How it works

- **Cucumber.js** is the test runner. It parses `.feature` files and matches steps to TypeScript functions.
- **Playwright** is the browser automation library. `chromium.launch()` starts a real Chromium instance.
- **KoluWorld** (in `support/world.ts`) holds per-scenario state: the Playwright `page`, collected errors, and terminal helper methods (`zoomIn()`, `resizeViewport()`, `terminalRun()`, etc.).
- **Hooks** (`support/hooks.ts`) manage lifecycle: one browser and one server per worker for the entire run (`BeforeAll`), fresh context + page per scenario (`Before`/`After`), screenshot on failure. A scenario that restarts or deploys the server mid-run and fails to bring one back ends its worker (exit 1); the scenarios still queued go to the other workers.
- **Two-sided screen reads** (`support/daemonScreen.ts`) answer "does the pane show what the program actually drew": the pane's screen comes off the `__xterm` bridge, the daemon's copy of the same terminal comes from padi's `screen.text` over the harness's own wire, and both are cut to the same window so equality means something.

### Adding a new test

1. Write a scenario in a `.feature` file.
2. Run — Cucumber prints snippet stubs for undefined steps.
3. Implement the steps in `step_definitions/`.

### Future: shared scenarios for API + UI

When REST endpoints land (Phase 2+), the same `.feature` files can drive both API-level and UI-level tests via separate profiles:

```
step_definitions/        # UI steps (Playwright browser)
step_definitions_api/    # API steps (direct HTTP calls)
support/                 # PlaywrightWorld
support_api/             # ApiWorld (no browser)
```

Run with `--profile ui` or `--profile api` against the same scenarios.

## Why Cucumber over Playwright's test runner

We migrated from `@playwright/test` to Cucumber + Playwright (as library) in Phase 0.

### What we gained

- **Readable scenarios as documentation.** `.feature` files describe behavior in plain language. Useful for reviewing what the app does without reading TypeScript.
- **Test-first workflow.** Write the scenario before the implementation — Cucumber prints stub snippets for missing steps, giving you a clear checklist.
- **Shared scenarios across test profiles.** One `.feature` file can be executed by different step definition sets (UI via Playwright, API via `fetch`). Avoids duplicating test logic.
- **Step reuse across scenarios.** Steps like `the terminal is ready` or `there should be no page errors` are defined once and composed freely. Playwright tests reuse code via helper functions too, but Cucumber makes the composition visible in the `.feature` file.
- **Lower runner overhead.** Cucumber-js is a thinner runner than `@playwright/test`. Same Chromium, same Playwright API, but ~30% faster in practice due to less worker/config/reporter machinery.

### What we lost

- **Interactive UI mode.** `npx playwright test --ui` provides a visual test explorer with step-through replay. No Cucumber equivalent. Workaround: `HEADLESS=false` + `PWDEBUG=1` opens Playwright Inspector.
- **Auto-waiting assertions.** `@playwright/test` wraps `expect()` with auto-retry (e.g., `expect(locator).toBeVisible()` polls until true or timeout). With raw Playwright, we use `locator.waitFor()` explicitly — slightly more verbose.
- **Trace viewer.** Playwright's trace recording (`--trace on`) and viewer (`npx playwright show-trace`) aren't available out of the box. Could be wired manually in hooks but we haven't needed it.
- **Parallel workers.** `@playwright/test` parallelizes across worker processes with isolated contexts by default. Cucumber has `--parallel N` but requires more careful state management. Not relevant yet with 9 scenarios completing in ~10s.
- **Snapshot/visual testing.** `@playwright/test` has built-in screenshot comparison (`expect(page).toHaveScreenshot()`). Would need a separate library if we ever want pixel-level regression testing.

/**
 * Dev-mode smoke: boot `just dev`, load Kolu in a real browser, fail on any
 * console error, uncaught throw or Solid dev diagnostic — then check the dev
 * run's own lifetime: a hot reload keeps the terminals, and stopping the run
 * ends everything it started (`support/devRun.ts`).
 *
 * WHY THIS EXISTS SEPARATELY FROM THE CUCUMBER SUITE
 *
 * Every other e2e check runs against a PRODUCTION bundle — `just test` against
 * the nix-built binary, `just test-quick` against `vite build` output. A
 * production bundle is tree-shaken, and tree-shaking is precisely what hides
 * this class of defect.
 *
 * kolu#2042 is the worked example. A barrel import (`@kolu/surface-daemon`,
 * whose index re-exports `daemonHome.ts` → `@kolu/surface/unix-socket` →
 * `node:fs`) reached `App.tsx`. In a production build Rollup dropped the unused
 * re-export and the bundle came out byte-identical — `nix build` green, the
 * whole cucumber suite green. In DEV, where Vite serves unbundled modules with
 * no tree-shaking, the browser fetched `daemonHome.ts`, ran its top-level
 * `import "node:fs"`, hit Vite's browser stub, and the app died at module load:
 *
 *     Uncaught Error: Module "node:fs" has been externalized for browser
 *     compatibility. Cannot access "node:fs.lstatSync" in client code.
 *
 * Nothing that inspects the production build can see that, so the check has to
 * be what a developer does: run the dev server, open the page, look at the
 * console. The defect is dev-only, so the check is dev-only.
 *
 * This deliberately does NOT enumerate forbidden imports. It asserts the
 * property that actually matters — Kolu loads clean — so it catches the next
 * module-load crash too, whatever its cause.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import getPort from "get-port";
import { chromium, type ConsoleMessage } from "playwright";
import {
  devSmokeFailures,
  type PageDiagnostic,
  SOLID_DIAGNOSTIC_BINDING,
  solidObserveInitScript,
} from "./support/solidDevBuild.ts";
import {
  type DevRunHelpers,
  devRunHelpers,
  helpersSurvived,
  hotReloadServer,
  runEnded,
  stopDevRun,
} from "./support/devRun.ts";

const REPO_ROOT = new URL("../..", import.meta.url).pathname;

/** How long the dev server gets to compile and start serving. Vite's cold
 *  dep-optimize on this workspace is the slow part; CI boxes are slower than a
 *  laptop, so this is generous. */
const DEV_READY_TIMEOUT_MS = 180_000;
/** How long the app gets to mount after navigation. */
const APP_MOUNT_TIMEOUT_MS = 60_000;
/** Quiet period after mount, to catch errors that arrive just after first paint. */
const SETTLE_MS = 3_000;

/** Two free ports, held open until both are chosen so they cannot collide with
 *  each other. Random ports are mandatory, not tidiness: the canonical 7681/5173
 *  belong to the developer's own `kolu.service`, and binding them would either
 *  fail or, worse, proxy this check's browser at their production instance. */
async function pickPorts(): Promise<{ server: number; client: number }> {
  const server = await getPort();
  const client = await getPort({ exclude: [server] });
  return { server, client };
}

/** Resolve once the port accepts a TCP connection AND serves a 200 — Vite binds
 *  before it can serve, so a bare connect check races the first request. */
async function waitForHttp(url: string, timeoutMs: number, proc: ChildProcess) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `dev server exited with code ${proc.exitCode} before serving ${url}`,
      );
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
    } catch {
      // Not up yet — the deadline above is the real bound.
    }
    await sleep(500);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${url}`);
}

/** `_dev-run` is `just dev` without its workspace install and agent bake: the
 *  same recipe, so the tie and the teardown this smoke checks are the ones a
 *  developer's `just dev` runs. The caller (`test-dev`, and CI's install funnel
 *  above it) already owns installation; starting another `pnpm install` here
 *  races every concurrent consumer of `node_modules/.bin`.
 *
 *  One process is started, and stopping it is the whole teardown: the recipe
 *  ties everything below it to itself (see `support/devRun.ts`). */
function startDevServer(ports: { server: number; client: number }) {
  return spawn("just", ["_dev-run"], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      KOLU_DEV_SERVER_PORT: String(ports.server),
      KOLU_DEV_CLIENT_PORT: String(ports.client),
    },
  });
}

/** A console message worth failing on. `error` is the module-load crash class
 *  this exists for. `warning` is deliberately NOT included: Vite dev emits
 *  routine warnings (pre-bundle reloads, HMR notices) that are not defects.
 *  Solid's own diagnostics do not come through here — they come through the
 *  channel, which names what the console cannot. */
function isFailure(msg: ConsoleMessage): boolean {
  return msg.type() === "error";
}

async function main() {
  const ports = await pickPorts();
  console.log(
    `dev-smoke: server=${ports.server} client=${ports.client} (random, never the 7681/5173 production slot)`,
  );

  const dev = startDevServer(ports);
  const devLog: string[] = [];
  dev.stdout?.on("data", (d) => devLog.push(String(d)));
  dev.stderr?.on("data", (d) => devLog.push(String(d)));

  // What the browser said, kept apart by kind so `devSmokeFailures` can fold
  // and label them in one place. `probeFailures` is this harness's own verdict
  // (the app never mounted), not something the page said. `runFailures` is the
  // dev run's own lifetime: a hot reload keeps the terminals, a stop ends all.
  const probeFailures: string[] = [];
  const runFailures: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const diagnostics: PageDiagnostic[] = [];
  // The page is judged on LOADING. The hot reload below drops its connection on
  // purpose, and what the page says about that is not a load defect.
  let judging = true;
  let helpers: DevRunHelpers | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const clientUrl = `http://localhost:${ports.client}/`;
  const serverHealthUrl = `http://localhost:${ports.server}/api/health`;

  try {
    await Promise.all([
      waitForHttp(clientUrl, DEV_READY_TIMEOUT_MS, dev),
      waitForHttp(serverHealthUrl, DEV_READY_TIMEOUT_MS, dev),
    ]);
    console.log(
      `dev-smoke: dev stack serving ${clientUrl} (health ${serverHealthUrl})`,
    );

    browser = await chromium.launch();
    // A CONTEXT, SUBSCRIBED BEFORE ANY DOCUMENT EXISTS. The Vite dev server
    // serves Solid's DEVELOPMENT runtime, so the client hands `OBSERVE` over
    // (`client/src/solidDiagnosticsExpose.ts`) and this boot can say whether a
    // finding the e2e lane sees is raised on boot alone — the question that
    // lane cannot answer, and the reason this check watches more than the
    // console. The binding and init script go on the context before
    // `newPage()`, so nothing loads unwatched.
    const context = await browser.newContext();
    await context.exposeBinding(
      SOLID_DIAGNOSTIC_BINDING,
      (_source, event: PageDiagnostic) => {
        if (judging) diagnostics.push(event);
      },
    );
    await context.addInitScript(solidObserveInitScript());
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (judging && isFailure(msg)) consoleErrors.push(msg.text());
    });
    // A module-load crash arrives as an uncaught exception, not a console call.
    page.on("pageerror", (err) => {
      if (judging) pageErrors.push(err.message);
    });

    await page.goto(clientUrl, { waitUntil: "domcontentloaded" });

    // The app must MOUNT, not merely serve HTML: the #2042 crash left a served
    // page with an empty body, which a status-code check would have called
    // healthy. `[data-ws-status]` is the app shell's connection indicator — the
    // same element the cucumber suite reads — so waiting on it proves Solid
    // rendered, not just that Vite answered.
    //
    // A mount failure is recorded, NOT thrown. When the app dies at module load
    // both things are true — the console has the crash and the mount never
    // happens — and the console message is the one that names the cause. Letting
    // the timeout propagate would report `TimeoutError` and discard the
    // diagnosis the listeners above already captured.
    let mounted = false;
    try {
      await page
        .locator("[data-ws-status]")
        .first()
        .waitFor({ state: "attached", timeout: APP_MOUNT_TIMEOUT_MS });
      // Only settle once mounted: a module-load crash in a lazily-imported chunk
      // surfaces slightly after first paint, and this is what catches it.
      await sleep(SETTLE_MS);
      mounted = true;
    } catch {
      probeFailures.push(
        `app never mounted: no [data-ws-status] within ${APP_MOUNT_TIMEOUT_MS}ms`,
      );
    }

    if (mounted) {
      judging = false;
      helpers = await devRunHelpers();
      await hotReloadServer(page, () => devLog.join(""), DEV_READY_TIMEOUT_MS);
      runFailures.push(...helpersSurvived(helpers));
    }
  } catch (error) {
    console.error(
      "dev-smoke: dev server output before failure:\n",
      devLog.join(""),
    );
    throw error;
  } finally {
    await browser?.close();
    await stopDevRun(dev);
  }
  if (helpers !== undefined) {
    runFailures.push(
      ...(await runEnded(helpers, [clientUrl, serverHealthUrl])),
    );
  }
  if (runFailures.length > 0) {
    console.error(
      `\ndev-smoke: FAIL — the dev run did not keep or end what it started:\n`,
    );
    for (const f of runFailures) console.error(`  ${f}`);
    process.exitCode = 1;
  }

  // One verdict from everything the page said: console errors, uncaught
  // throws, and every Solid dev diagnostic the channel named, folded — only
  // an `info`-graded `EFFECT_RELAY_TEAR` is advisory and printed, everything
  // else is a failure, exactly as the e2e lane's verdict grades them.
  const graded = devSmokeFailures({ consoleErrors, pageErrors, diagnostics });
  if (graded.advisories.length > 0) {
    console.info(
      `\ndev-smoke: ${graded.advisories.length} advisory (info) Solid finding(s), failing nothing:\n`,
    );
    for (const a of graded.advisories) console.info(`  ${a}`);
  }
  const failures = [...probeFailures, ...graded.failures];
  if (failures.length > 0) {
    console.error(`\ndev-smoke: FAIL — ${failures.length} browser error(s):\n`);
    for (const f of failures) console.error(`  ${f}`);
    console.error(
      "\nKolu did not load cleanly under `just dev`. Note that a production" +
        "\nbuild can hide this: Rollup tree-shakes unused re-exports, so a" +
        "\nserver-only module reached through a package barrel disappears from" +
        "\n`nix build` output while dev still serves and executes it (kolu#2042)." +
        "\n\nDev server output:\n",
    );
    console.error(devLog.join(""));
    process.exitCode = 1;
    return;
  }
  if (runFailures.length > 0) {
    console.error("\nDev server output:\n");
    console.error(devLog.join(""));
    return;
  }

  console.log(
    "dev-smoke: PASS — Kolu loaded with a clean console, nothing thrown and no Solid dev diagnostic; a hot reload kept the terminals and stopping the run ended everything it started",
  );
}

await main();

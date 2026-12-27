import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  largestFeatures,
  reduceMessageFile,
  slowestFinalAttempts,
} from "./timing";

const packageRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const reports = path.join(packageRoot, "reports");
const messages = path.join(reports, "messages.ndjson");
const timing = path.join(reports, "e2e-timing.json");
mkdirSync(reports, { recursive: true });
rmSync(messages, { force: true });
rmSync(timing, { force: true });

const cucumber = path.join(
  packageRoot,
  "node_modules/@cucumber/cucumber/bin/cucumber-js",
);
const result = spawnSync(
  process.execPath,
  ["--import", "tsx", cucumber, "--profile", "ui", ...process.argv.slice(2)],
  { cwd: packageRoot, env: process.env, stdio: "inherit" },
);

let reductionFailed = false;
try {
  const report = reduceMessageFile(messages, timing);
  console.log(
    `e2e timing: ${report.totals.executions} executions, ${report.totals.attempts} attempts, ${report.totals.retries} retries, ${Math.round(report.suiteDurationMs)} ms -> reports/e2e-timing.json`,
  );
  // Where the time went, in the lane's own log: the report file stays on the
  // machine that ran the suite. Hook and step seconds are worker time, so
  // parallel workers add up past the wall clock.
  console.log(
    `e2e timing: hooks=${Math.round(report.totals.hookDurationMs / 1_000)}s steps=${Math.round(report.totals.scenarioStepDurationMs / 1_000)}s`,
  );
  for (const attempt of slowestFinalAttempts(report, 20)) {
    console.log(
      `e2e slow: ${Math.round(attempt.durationMs)} ${attempt.feature} :: ${attempt.scenario}`,
    );
  }
  for (const feature of largestFeatures(report, 10)) {
    console.log(
      `e2e feature: ${Math.round(feature.finalAttemptDurationMs)} ${feature.feature} (${feature.executions} scenarios)`,
    );
  }
} catch (error) {
  reductionFailed = true;
  console.error("e2e timing reduction failed", error);
}

if (result.error) throw result.error;
if (result.signal) {
  console.error(`cucumber terminated by ${result.signal}`);
  process.exit(1);
}
process.exit(result.status === 0 && !reductionFailed ? 0 : result.status || 1);

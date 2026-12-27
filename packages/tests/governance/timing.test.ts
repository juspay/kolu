import assert from "node:assert/strict";
import { test } from "node:test";
import {
  largestFeatures,
  reduceMessages,
  slowestFinalAttempts,
} from "./timing";

test("timing reports every attempt and keeps retry cost", () => {
  const envelopes = [
    { testRunStarted: { timestamp: { seconds: 10, nanos: 0 } } },
    {
      pickle: {
        id: "pickle",
        uri: "features/one.feature",
        name: "one promise",
        location: { line: 3 },
      },
    },
    {
      testCase: {
        id: "case",
        pickleId: "pickle",
        testSteps: [
          { id: "before", hookId: "hook-before" },
          { id: "given", pickleStepId: "step-given" },
        ],
      },
    },
    {
      testCaseStarted: {
        id: "attempt-1",
        testCaseId: "case",
        attempt: 0,
        timestamp: { seconds: 10, nanos: 0 },
      },
    },
    {
      testStepFinished: {
        testCaseStartedId: "attempt-1",
        testStepId: "before",
        testStepResult: {
          status: "PASSED",
          duration: { seconds: 0, nanos: 250_000_000 },
        },
      },
    },
    {
      testStepFinished: {
        testCaseStartedId: "attempt-1",
        testStepId: "given",
        testStepResult: {
          status: "FAILED",
          duration: { seconds: 1, nanos: 0 },
        },
      },
    },
    {
      testCaseFinished: {
        testCaseStartedId: "attempt-1",
        timestamp: { seconds: 12, nanos: 0 },
        willBeRetried: true,
      },
    },
    {
      testCaseStarted: {
        id: "attempt-2",
        testCaseId: "case",
        attempt: 1,
        timestamp: { seconds: 12, nanos: 0 },
      },
    },
    {
      testStepFinished: {
        testCaseStartedId: "attempt-2",
        testStepId: "before",
        testStepResult: {
          status: "PASSED",
          duration: { seconds: 0, nanos: 500_000_000 },
        },
      },
    },
    {
      testStepFinished: {
        testCaseStartedId: "attempt-2",
        testStepId: "given",
        testStepResult: {
          status: "PASSED",
          duration: { seconds: 3, nanos: 0 },
        },
      },
    },
    {
      testCaseFinished: {
        testCaseStartedId: "attempt-2",
        timestamp: { seconds: 16, nanos: 0 },
        willBeRetried: false,
      },
    },
    { testRunFinished: { timestamp: { seconds: 16, nanos: 0 } } },
  ];
  const report = reduceMessages(envelopes, "linux");
  assert.deepEqual(report.totals, {
    executions: 1,
    attempts: 2,
    retries: 1,
    finalAttemptDurationMs: 4_000,
    allAttemptDurationMs: 6_000,
    hookDurationMs: 750,
    scenarioStepDurationMs: 4_000,
  });
  assert.equal(report.suiteDurationMs, 6_000);
  assert.deepEqual(
    report.attempts.map(({ attempt, status, willBeRetried, durationMs }) => ({
      attempt,
      status,
      willBeRetried,
      durationMs,
    })),
    [
      { attempt: 1, status: "FAILED", willBeRetried: true, durationMs: 2_000 },
      { attempt: 2, status: "PASSED", willBeRetried: false, durationMs: 4_000 },
    ],
  );
  // A step with a `hookId` is a hook; the rest are the scenario's steps.
  assert.deepEqual(
    report.attempts.map(
      ({ stepDurationMs, hookDurationMs, scenarioStepDurationMs }) => ({
        stepDurationMs,
        hookDurationMs,
        scenarioStepDurationMs,
      }),
    ),
    [
      {
        stepDurationMs: 1_250,
        hookDurationMs: 250,
        scenarioStepDurationMs: 1_000,
      },
      {
        stepDurationMs: 3_500,
        hookDurationMs: 500,
        scenarioStepDurationMs: 3_000,
      },
    ],
  );
});

test("the slowest lists rank final attempts and feature totals", () => {
  // Three scenarios in two features; `quick` is retried once, and its first
  // attempt is the longest thing in the run.
  const scenarios = [
    { id: "slow", uri: "features/a.feature", attempts: [5] },
    { id: "quick", uri: "features/a.feature", attempts: [9, 1] },
    { id: "middle", uri: "features/b.feature", attempts: [7] },
  ];
  let clock = 0;
  const envelopes = scenarios.flatMap(({ id, uri, attempts }) => [
    { pickle: { id, uri, name: id } },
    { testCase: { id: `case-${id}`, pickleId: id } },
    ...attempts.flatMap((seconds, attempt) => {
      const start = clock;
      clock += seconds;
      return [
        {
          testCaseStarted: {
            id: `${id}-${attempt}`,
            testCaseId: `case-${id}`,
            attempt,
            timestamp: { seconds: start, nanos: 0 },
          },
        },
        {
          testCaseFinished: {
            testCaseStartedId: `${id}-${attempt}`,
            timestamp: { seconds: clock, nanos: 0 },
            willBeRetried: attempt < attempts.length - 1,
          },
        },
      ];
    }),
  ]);
  const report = reduceMessages(envelopes, "linux");
  assert.deepEqual(
    slowestFinalAttempts(report, 2).map(({ scenario, durationMs }) => ({
      scenario,
      durationMs,
    })),
    [
      { scenario: "middle", durationMs: 7_000 },
      { scenario: "slow", durationMs: 5_000 },
    ],
  );
  assert.deepEqual(
    largestFeatures(report, 1).map(
      ({ feature, executions, finalAttemptDurationMs }) => ({
        feature,
        executions,
        finalAttemptDurationMs,
      }),
    ),
    [
      {
        feature: "features/b.feature",
        executions: 1,
        finalAttemptDurationMs: 7_000,
      },
    ],
  );
});

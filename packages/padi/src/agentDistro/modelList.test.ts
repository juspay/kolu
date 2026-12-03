// @vitest-environment node
/**
 * A HARNESS'S MODEL LIST, REMEMBERED BY PADI — one read per question shared
 * by every asker, the last good list kept for the next open, and a failed
 * check that does not erase it. Real child processes, real temp bundles: the
 * stand-in picker counts its own runs and writes the pids it starts, so a test
 * can watch a run end when the last asker leaves.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PACKAGE_ANSWERS_FILE } from "@kolu/agent-distro/models";
import { STAND_IN_ANSWERS, standInModels } from "@kolu/agent-distro/testing";
import {
  type AgentModelListFrame,
  AgentModelsUnavailable,
} from "@kolu/padi-client/surface";
import { shellJoin } from "@kolu/shell-quote";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSpawnServerVersion } from "../ptyHost/index.ts";
import { ShellEnvUnreadable } from "../ptyHost/shellEnv.ts";
import {
  __announceAgentDistroReadinessForTest,
  agentDistroSettingStore,
} from "./agentDistro.ts";
import { __setAgentDistroBakeForTest, type AgentDistroBake } from "./bake.ts";
import {
  __resetModelListForTest,
  listAgentModels,
  modelListStream,
} from "./modelList.ts";

setSpawnServerVersion("9.9.9-test");

/** The environment capture is kaval's to answer, and these tests are about
 *  what the list run makes of its answer: it succeeds with none unless a test
 *  says the shell could not be read. */
const shell = vi.hoisted(() => ({ failure: undefined as Error | undefined }));
vi.mock("../ptyHost/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ptyHost/index.ts")>();
  const { Effect: effect } = await import("effect");
  return {
    ...actual,
    terminalShellEnv: () => {
      const failure = shell.failure;
      return failure === undefined ? effect.succeed({}) : effect.fail(failure);
    },
  };
});

const OMP = {
  launch: { kind: "flag", flag: "--model" },
  models: { kind: "listed", ids: ["sonnet-4", "opus-4.9"] },
} as const;

let bundle: string;

/** A package directory whose picker answers `script` (POSIX sh). */
function packageAt(script: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "model-list-")));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "share", "agent-distro"), { recursive: true });
  writeFileSync(join(dir, PACKAGE_ANSWERS_FILE), STAND_IN_ANSWERS);
  writeFileSync(join(dir, "bin", "agent-distro"), `#!/bin/sh\n${script}\n`, {
    mode: 0o755,
  });
  return dir;
}

/** The stand-in's answer, with a `--models` run that counts itself, may take
 *  `sleepMs`, and can fail in the host's own words. */
function picker(options: {
  readonly dir: string;
  readonly runs: string;
  readonly sleepMs?: number;
  readonly fail?: string;
}): void {
  const counted = `echo x >> ${shellJoin([options.runs])}`;
  const pids = `echo $$ >> ${shellJoin([`${options.runs}.pids`])}`;
  const slow =
    options.sleepMs === undefined
      ? ""
      : `sleep ${(options.sleepMs / 1000).toFixed(3)}`;
  const failed =
    options.fail === undefined
      ? ""
      : `echo ${shellJoin([options.fail])} >&2; exit 1`;
  writeFileSync(
    join(options.dir, "bin", "agent-distro"),
    [
      "#!/bin/sh",
      'if [ "$1" = "--models" ]; then',
      `  ${counted}`,
      `  ${pids}`,
      slow === "" ? "" : `  ${slow}`,
      failed === "" ? "" : `  ${failed}`,
      "fi",
      standInModels({ omp: OMP }),
      "exit 2",
    ]
      .filter((one) => one !== "")
      .join("\n"),
    { mode: 0o755 },
  );
}

function floorBake(dir: string): AgentDistroBake {
  return {
    floor: { dir, bin: join(dir, "bin") },
    plugins: join(dir, "plugins"),
    stateDir: join(dir, "state"),
    historyFile: join(dir, "history.log"),
    landedFile: join(dir, "landed.json"),
    gcRootsDir: join(dir, "gc-roots"),
  };
}

function enable(dir: string): void {
  __setAgentDistroBakeForTest(floorBake(dir));
  agentDistroSettingStore.set({ enabled: true, profiles: [] });
}

const runs = () => join(bundle, "runs");
const runCount = (): number =>
  existsSync(runs())
    ? readFileSync(runs(), "utf8")
        .split("\n")
        .filter((one) => one !== "").length
    : 0;

const frames = (n: number, cwd = bundle): Promise<AgentModelListFrame[]> =>
  Effect.runPromise(
    Stream.runCollect(
      modelListStream({ harness: "omp", cwd }).pipe(Stream.take(n)),
    ),
  ).then((chunk) => [...chunk]);

const kinds = (list: ReadonlyArray<AgentModelListFrame>): string[] =>
  list.map((one) => one.kind);

/** Wait for the stream to produce `want` frames, then fail loudly — a real
 *  picker run is the clock here, so a fixed sleep would be a guess. */
async function framesBy(seen: () => number, want: number): Promise<void> {
  for (let left = 300; left > 0; left -= 1) {
    if (seen() >= want) return;
    await sleep(20);
  }
  throw new Error(`the stream produced ${seen()} frames, wanted ${want}`);
}

beforeEach(() => {
  shell.failure = undefined;
  bundle = packageAt(standInModels({ omp: OMP }));
  picker({ dir: bundle, runs: runs() });
  enable(bundle);
});

afterEach(() => {
  __resetModelListForTest();
  __setAgentDistroBakeForTest(undefined);
  agentDistroSettingStore.set({ enabled: false, profiles: [] });
});

describe("the remembered model list", () => {
  it("opens on the last list, and checks it again", async () => {
    expect(kinds(await frames(2))).toEqual(["asking", "read"]);
    expect(runCount()).toBe(1);

    const second = await frames(2);
    expect(kinds(second)).toEqual(["checking", "read"]);
    const checking = second[0];
    expect(checking?.kind).toBe("checking");
    if (checking?.kind !== "checking")
      throw new Error("the second open did not open on a check");
    expect(checking.models).toEqual(OMP);
    expect(runCount()).toBe(2);
  });

  it("shares one run between two askers", async () => {
    picker({ dir: bundle, runs: runs(), sleepMs: 300 });
    const both = await Promise.all([frames(2), frames(2)]);
    expect(both.map(kinds)).toEqual([
      ["asking", "read"],
      ["asking", "read"],
    ]);
    expect(runCount()).toBe(1);
  });

  it("keeps the run alive while one asker is left, and ends it with the last", async () => {
    picker({ dir: bundle, runs: runs(), sleepMs: 300 });
    const first = frames(1);
    const second = frames(2);
    expect(kinds(await first)).toEqual(["asking"]);
    // The one asker still waiting gets the answer the run was making.
    expect(kinds(await second)).toEqual(["asking", "read"]);
    expect(runCount()).toBe(1);

    // BOTH LEAVE while the run is in flight: it ends, and nothing it started
    // survives. The picker writes its group's leader pid.
    picker({ dir: bundle, runs: runs(), sleepMs: 5_000 });
    const before = runCount();
    const asker = Effect.runFork(
      Stream.runCollect(
        modelListStream({ harness: "omp", cwd: bundle }).pipe(Stream.take(2)),
      ),
    );
    let pid = 0;
    for (let left = 100; left > 0; left -= 1) {
      const pids = existsSync(`${runs()}.pids`)
        ? readFileSync(`${runs()}.pids`, "utf8")
            .split("\n")
            .filter((one) => one !== "")
        : [];
      if (runCount() > before && pids.length > before) {
        pid = Number(pids[before]);
        break;
      }
      await sleep(20);
    }
    expect(pid).toBeGreaterThan(0);
    await Effect.runPromise(Fiber.interrupt(asker));
    for (let left = 60; left > 0; left -= 1) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await sleep(50);
    }
    expect(
      (() => {
        try {
          process.kill(pid, 0);
          return "still running";
        } catch {
          return "gone";
        }
      })(),
    ).toBe("gone");
  });

  it("remembers nothing for another agent package", async () => {
    await frames(2);
    const other = packageAt(standInModels({ omp: OMP }));
    const runsThere = join(other, "runs");
    picker({ dir: other, runs: runsThere });
    enable(other);

    const moved = await frames(2, other);
    expect(kinds(moved)).toEqual(["asking", "read"]);
    expect(
      readFileSync(runsThere, "utf8")
        .split("\n")
        .filter((one) => one !== "").length,
    ).toBe(1);
  });

  it("says the host's words when a check fails, and keeps the list read before", async () => {
    await frames(2);
    picker({
      dir: bundle,
      runs: runs(),
      fail: "agent-distro omp: error: cannot list its models: gateway down",
    });

    const failed = await frames(2);
    expect(kinds(failed)).toEqual(["checking", "failed"]);
    const say = failed[1];
    expect(say?.kind).toBe("failed");
    if (say?.kind !== "failed") throw new Error("no failed frame");
    expect(say.why).toContain("gateway down");

    const next = await frames(1);
    expect(kinds(next)).toEqual(["checking"]);
    const remembered = next[0];
    expect(remembered?.kind).toBe("checking");
    if (remembered?.kind !== "checking")
      throw new Error("the next open did not remember");
    expect(remembered.models).toEqual(OMP);
  });

  it("never answers a remembered list from agentDistro.models", async () => {
    picker({ dir: bundle, runs: runs(), sleepMs: 300 });
    const streamed = frames(2);
    // While the stream's check is in flight, the one-shot joins it.
    const now = await Effect.runPromise(
      listAgentModels({ harness: "omp", cwd: bundle }),
    );
    expect(now).toEqual(OMP);
    await streamed;
    expect(runCount()).toBe(1);

    // After it, the one-shot reads again — it is never the remembered list.
    expect(
      await Effect.runPromise(listAgentModels({ harness: "omp", cwd: bundle })),
    ).toEqual(OMP);
    expect(runCount()).toBe(2);
  });

  it("keeps a question's list when another question crosses the bound", async () => {
    const questions = Array.from({ length: 16 }, (_, at) =>
      realpathSync(mkdtempSync(join(tmpdir(), `model-list-q${at}-`))),
    );
    for (const cwd of questions) await frames(2, cwd);
    expect(runCount()).toBe(16);

    // A seventeenth question is asked and left before its read lands.
    const seventeenth = realpathSync(
      mkdtempSync(join(tmpdir(), "model-list-q16-")),
    );
    picker({ dir: bundle, runs: runs(), sleepMs: 300 });
    expect(kinds(await frames(1, seventeenth))).toEqual(["asking"]);
    picker({ dir: bundle, runs: runs() });

    // The first question's list was read and nothing replaced it: it must
    // still open on that list, not ask again.
    const again = await frames(1, questions[0] ?? "");
    expect(kinds(again)).toEqual(["checking"]);
  }, 30_000);

  it("keeps agentDistro.models' declared refusal when the shell cannot be read", async () => {
    shell.failure = new ShellEnvUnreadable(
      "kolu could not read the environment a terminal here gets from bash: the shell exited 1",
    );

    const rejected = await Effect.runPromise(
      Effect.flip(listAgentModels({ harness: "omp", cwd: bundle })),
    );
    expect(rejected).toBeInstanceOf(AgentModelsUnavailable);
    if (!(rejected instanceof AgentModelsUnavailable))
      throw new Error("the one-shot did not refuse in its declared error");
    expect(rejected.harness).toBe("omp");
    expect(rejected.why).toContain("could not read the environment");

    const streamed = await frames(2);
    expect(kinds(streamed)).toEqual(["asking", "failed"]);
    const say = streamed[1];
    if (say?.kind !== "failed") throw new Error("no failed frame");
    expect(say.why).toContain("could not read the environment");
    // A failed check is not remembered.
    expect(kinds(await frames(1))).toEqual(["asking"]);
  });

  it("follows the agent layer while a question is open", async () => {
    const seen: AgentModelListFrame[] = [];
    const fiber = Effect.runFork(
      Stream.runForEach(
        modelListStream({ harness: "omp", cwd: bundle }),
        (frame) => Effect.sync(() => void seen.push(frame)),
      ),
    );
    await framesBy(() => seen.length, 2);
    expect(kinds(seen)).toEqual(["asking", "read"]);

    // A delivery moves the layer under the open question: the stream re-keys
    // to the new package's own list, with no new subscription.
    const other = packageAt(standInModels({ omp: OMP }));
    picker({ dir: other, runs: join(other, "runs") });
    enable(other);
    // The delivery landing is what padi announces — the setting did not move,
    // the bake under it did.
    __announceAgentDistroReadinessForTest();

    await framesBy(() => seen.length, 4);
    expect(kinds(seen)).toEqual(["asking", "read", "asking", "read"]);
    await Effect.runPromise(Fiber.interrupt(fiber));
  }, 20_000);
});

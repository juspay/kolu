import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endWork, openWork, workIdOf } from "kolu-work";
import pino from "pino";
import { expect, it } from "vitest";
import { startConductorHost } from "./conductor.ts";
import {
  EMPTY_PERSISTED_CONDUCTOR,
  EMPTY_PERSISTED_MEMORY,
  EMPTY_PERSISTED_TRANSCRIPT,
  type PersistedWorks,
} from "./persisted.ts";
import { workDirOf } from "./workFiles.ts";

const initialTime = "2026-11-24T18:00:00.000Z";
const workFor = (i: number) =>
  openWork({
    key: {
      kind: "branch",
      host: "local",
      repo: "/fixture",
      branch: `work-${i}`,
      repoBy: { kind: "git" },
    },
    title: `work-${i}`,
    at: initialTime,
    request: { kind: "none" },
  });

const stateCell = <T>(value: T) => ({ get: () => value, set: () => {} });
const noAgent = (): never => {
  throw new Error("reading work history must not launch or query a host");
};

it("caps persisted history before publishing it on startup", async () => {
  const home = await mkdtemp(join(tmpdir(), "kolu-retention-"));
  const config = join(home, "works.json");
  const files = join(home, "works");
  try {
    const ended = Array.from({ length: 51 }, (_, i) =>
      endWork(workFor(i), {
        outcome: { kind: "stopped", by: "you" },
        at: new Date(Date.parse(initialTime) + i * 1000).toISOString(),
      }),
    );
    const active = workFor(51);
    const all = [...ended, active].map(
      (work) => [workIdOf(work.key), work] as const,
    );
    const expected = [...ended.slice(-20), active].map((work) =>
      workIdOf(work.key),
    );
    let writes = 0;
    const writeWorks = (works: PersistedWorks) => {
      writes += 1;
      writeFileSync(config, JSON.stringify(works));
    };
    const readWorks = (): PersistedWorks =>
      JSON.parse(readFileSync(config, "utf8"));
    writeWorks(Object.fromEntries(all));

    for (const [id] of all) {
      await mkdir(join(files, workDirOf(id)), { recursive: true });
    }

    const published: Array<string> = [];
    let sweep: Promise<void> | undefined;
    let sweeps = 0;
    const start = () =>
      startConductorHost({
        home,
        hostName: "test-box",
        stateRoot: home,
        log: pino({ level: "silent" }),
        fleetMcp: () => null,
        compactsAt: () => 200_000,
        offer: noAgent,
        proveFleetMcp: noAgent,
        spawn: noAgent,
        storePath: () => config,
        transcriptPath: () => join(home, "transcript.json"),
        store: stateCell(EMPTY_PERSISTED_CONDUCTOR),
        transcript: stateCell(EMPTY_PERSISTED_TRANSCRIPT),
        memory: stateCell(EMPTY_PERSISTED_MEMORY),
        works: { get: readWorks, set: writeWorks },
        members: stateCell({}),
        workCodeViews: stateCell({}),
        publish: () => {},
        publishWork: (id, work) => {
          if (work !== null) published.push(id);
        },
        publishMember: () => {},
        publishReading: () => {},
        publishPr: () => {},
        publishMemory: () => {},
        publishWorkCodeView: () => {},
        worksMoved: () => {},
        watchScopeMoved: () => {},
        retire: { retire: noAgent },
        workFiles: {
          list: noAgent,
          keep: noAgent,
          move: noAgent,
          sweep: (keep) => {
            sweeps += 1;
            const retained = new Set(keep);
            sweep = (async () => {
              for (const dir of await readdir(files)) {
                if (!retained.has(dir))
                  await rm(join(files, dir), { recursive: true });
              }
            })();
            return sweep;
          },
        },
      });

    const first = start().works();
    // Drain any scheduled sweep before checking or cleaning up the fixture.
    await Promise.resolve();
    await sweep;
    expect(first.map(([id]) => id).sort()).toEqual([...expected].sort());
    expect([...published].sort()).toEqual([...expected].sort());
    expect(Object.keys(readWorks()).sort()).toEqual([...expected].sort());
    expect((await readdir(files)).sort()).toEqual(
      expected.map(workDirOf).sort(),
    );

    // A new host reads only what the first startup actually wrote.
    published.length = 0;
    const second = start().works();
    expect(second.map(([id]) => id).sort()).toEqual([...expected].sort());
    expect([...published].sort()).toEqual([...expected].sort());
    await Promise.resolve();
    expect(writes).toBe(2); // Fixture seed plus one compaction.
    expect(sweeps).toBe(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

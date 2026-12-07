import { describe, expect, it } from "vitest";
import type { WatchObservation } from "./observation.ts";
import { wakeEventOf } from "./wakes.ts";
import { wakeText } from "./wakeText.ts";

const REF = "local/11111111-1111-4111-8111-111111111111";
const about = (ref: string) =>
  ref === REF
    ? { role: "implementor" as const, title: "a stored piece of work" }
    : null;
const base = {
  ref: REF,
  host: "local",
  terminalId: "11111111-1111-4111-8111-111111111111",
  hostName: "box",
  name: "ship it",
  at: "2026-01-01T00:00:00.000Z",
};

describe("the event a reading rings", () => {
  const seen = (over: Partial<WatchObservation>): WatchObservation => ({
    ref: REF,
    host: "local",
    terminalId: base.terminalId,
    hostName: "box",
    name: "ship it",
    agent: null,
    program: null,
    level: "asking",
    foregroundShell: null,
    git: null,
    kaval: 1,
    ...over,
  });
  // An agent ran here earlier: the member still remembers it.
  const member = { name: "ship it", agent: "claude-code" };
  const deploy = { name: "deploy", state: "blocked" as const };

  it("carries the program, and names no agent, on an asking or stopped wake a program rang", () => {
    expect(
      wakeEventOf(member, seen({ program: deploy }), "asking", base.at),
    ).toEqual({ ...base, agent: "", level: "asking", program: deploy });
    const done = { name: "deploy", state: "done" as const };
    expect(
      wakeEventOf(member, seen({ program: done }), "stopped", base.at),
    ).toEqual({ ...base, agent: "", level: "stopped", program: done });
  });

  it("is an agent's event, with no program key, when no program rang it", () => {
    expect(wakeEventOf(member, seen({}), "asking", base.at)).toEqual({
      ...base,
      agent: "claude-code",
      level: "asking",
    });
    // A level no list put it at is about the terminal, not the program.
    expect(
      wakeEventOf(member, seen({ program: deploy }), "exited", base.at),
    ).toEqual({ ...base, agent: "claude-code", level: "exited" });
  });
});

describe("a wake a program rang", () => {
  const program = (state: "blocked" | "error" | "done") =>
    wakeText(
      [
        {
          ...base,
          agent: "",
          level: state === "done" ? "stopped" : "asking",
          program: { name: "deploy", state },
        },
      ],
      about,
    );

  it("says a blocked program waits on someone, by its name, and names no agent", () => {
    expect(program("blocked")).toContain(
      `- ${REF} — the implementor of «a stored piece of work», “ship it” on box, no agent in it, a program reporting its status as “deploy”: the program reports it is BLOCKED — it waits on someone before it can go on; read the screen to see what it waits for (seen ${base.at}).`,
    );
  });

  it("says a failed program failed, and that it is not a question", () => {
    const text = program("error");
    expect(text).toContain(
      "a program reporting its status as “deploy”: the program reports it FAILED — it is not asking a question; read the screen to see why it failed",
    );
    expect(text).not.toContain("ASKING");
  });

  it("says a done program reported done, not that an agent stopped", () => {
    const text = program("done");
    expect(text).toContain(
      "a program reporting its status as “deploy”: the program reports it is DONE",
    );
    expect(text).not.toContain("its agent STOPPED");
  });

  it("makes no claim about a name kolu does not have", () => {
    const text = wakeText(
      [
        {
          ...base,
          agent: "",
          level: "asking",
          program: { name: null, state: "error" },
        },
      ],
      about,
    );
    expect(text).toContain(
      "“ship it” on box, no agent in it, a program reporting its status: the program reports it FAILED",
    );
  });
});

describe("an agent's wake reads exactly as before", () => {
  it("asking", () => {
    expect(
      wakeText(
        [{ ...base, agent: "claude-code", level: "asking" as const }],
        about,
      ),
    ).toContain(
      `- ${REF} — the implementor of «a stored piece of work», “ship it” on box, running claude-code: its agent is ASKING someone — it is waiting on an answer (seen ${base.at}).`,
    );
  });

  it("stopped", () => {
    expect(
      wakeText(
        [{ ...base, agent: "claude-code", level: "stopped" as const }],
        about,
      ),
    ).toContain(
      `- ${REF} — the implementor of «a stored piece of work», “ship it” on box, running claude-code: its agent STOPPED — the turn ended and the output went quiet (seen ${base.at}).`,
    );
  });

  it("ended, with no agent in it", () => {
    expect(
      wakeText([{ ...base, agent: "", level: "ended" as const }], about),
    ).toContain(
      `- ${REF} — the implementor of «a stored piece of work», “ship it” on box, no agent in it: the command it was started with ENDED`,
    );
  });
});

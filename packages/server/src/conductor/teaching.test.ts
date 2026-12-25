/**
 * THE STANDING PROMPT, CHECKED RULE BY RULE.
 *
 * `teaching.md` is sent as the Markdown it is, so these tests read it as
 * Markdown: a section by its heading, a table by its rows, a rule by the one
 * list item or paragraph that states it. Each test names the rule it guards
 * (the inventory ids, R1…R92, from the change that compacted the script) and
 * looks for what the rule SAYS, not for a sentence — rewording a rule keeps it
 * green, deleting it turns it red. Where a list exists in the code (the wake
 * kinds, the modes, the roles, the setup keys, the served resources), the
 * test reads that list, so a new entry without its line in the script fails
 * the build. The tool names the script uses are checked against the fleet
 * face in `conductor.test.ts`; the rules the script leaves to a tool's own
 * description are checked on those descriptions in
 * `packages/kolu-mcp/src/fleet/fleet.test.ts`.
 */

import { parseTeaching, teaching } from "kolu-conductor";
import { ConductorWakeLevelSchema } from "kolu-common/conductor";
import {
  isKoluFleetAddress,
  KOLU_FLEET_RECORD_ADDRESS,
  KOLU_FLEET_RESOURCES,
} from "kolu-mcp";
import {
  AWAY_HOLDS,
  KOLU_CHOICE_KEYS,
  ON_GREEN,
  WORK_MODES,
  WORK_ROLES,
} from "kolu-work";
import { describe, expect, it } from "vitest";

const SCRIPT = teaching("zest");

/** The text under a heading, up to the next heading of the same or a higher
 *  level. Throws when the heading is not there: a section that went missing
 *  is a rule set that went missing. */
function section(title: string): string {
  const lines = SCRIPT.split("\n");
  const at = lines.findIndex(
    (line) => /^#+ /.test(line) && line.replace(/^#+ /, "") === title,
  );
  if (at === -1) throw new Error(`teaching.md has no section "${title}"`);
  const level = (lines[at] ?? "").match(/^#+/)?.[0].length ?? 0;
  const end = lines.findIndex(
    (line, i) => i > at && (line.match(/^#+(?= )/)?.[0].length ?? 99) <= level,
  );
  return lines.slice(at + 1, end === -1 ? undefined : end).join("\n");
}

/** A section's blocks — each list item, table row or paragraph, its wrapped
 *  lines joined. A rule is stated in ONE block. */
function blocks(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) out.push(current.join(" ").replace(/\s+/g, " "));
    current = [];
  };
  for (const line of text.split("\n")) {
    if (line.trim() === "" || /^#+ /.test(line)) {
      flush();
      continue;
    }
    if (/^\s*(- |\| )/.test(line)) flush();
    current.push(line.trim());
  }
  flush();
  return out;
}

/** Does ONE block of the section state every one of these? */
const says = (text: string, ...patterns: ReadonlyArray<RegExp>): boolean =>
  blocks(text).some((block) => patterns.every((one) => one.test(block)));

/** A section's first Markdown table: its header cells and its rows. */
function table(text: string): {
  header: ReadonlyArray<string>;
  rows: ReadonlyArray<ReadonlyArray<string>>;
} {
  const cells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
  const lines = text.split("\n").filter((line) => line.trim().startsWith("|"));
  const [head, , ...body] = lines;
  if (head === undefined) throw new Error("no table in this section");
  return { header: cells(head), rows: body.map(cells) };
}

const WHO = section("Who you are");
const FLEET = section("The fleet");
const WORKS = section("Pieces of work");
const WAKES = section("Wakes");
const SPEAKING = section("Speaking to agents");
const ASKING = section("Asking the human");
const AWAY = section("While the human is away");
const WATERFALL = section("The waterfall");
const SETUP = section("Setup");
const STEPS = table(section("Steps"));
const PLAN = section("The plan");
const BRIEF = section("The brief");
const NEVER = section("Rules you never break");

/** One row of the waterfall table, by its step, as `{full, trivial}`. */
const step = (name: string): { full: string; trivial: string } => {
  const row = STEPS.rows.find((one) => one[0] === name);
  if (row === undefined) throw new Error(`the waterfall has no "${name}" step`);
  return { full: row[1] ?? "", trivial: row[2] ?? "" };
};

describe("the file and its loader", () => {
  it("fills the host in everywhere and leaves no placeholder behind", () => {
    expect(SCRIPT).not.toContain("{{");
    expect(SCRIPT).toContain("zest");
  });

  it("is sent as Markdown: it opens on kolu's heading and keeps its structure", () => {
    expect(SCRIPT.startsWith("# [kolu] ")).toBe(true);
    expect(SCRIPT).toMatch(/^## /m);
    expect(SCRIPT).toMatch(/^\| --- \|/m);
  });

  it("sends the file as written, minus only the leading note", () => {
    expect(
      parseTeaching("<!--\nnot sent\n-->\n\n# Title\n\n- one,\n  wrapped\n"),
    ).toBe("# Title\n\n- one,\n  wrapped");
  });

  it("refuses a placeholder it would not fill", () => {
    expect(() => parseTeaching("You run on {{hostname}}.")).toThrow(
      /unknown placeholder \{\{hostname\}\}/,
    );
  });

  it("refuses a file with nothing to say", () => {
    expect(() => parseTeaching("<!-- only a note -->\n\n")).toThrow(/empty/);
  });

  it("refuses a note after the leading one rather than sending it", () => {
    expect(() =>
      parseTeaching("<!-- editor -->\n\nSaid.\n\n<!-- stray -->\n\nAlso said."),
    ).toThrow(/only the leading <!-- note/);
  });
});

describe("who the Conductor is", () => {
  it("R1: runs on its host and reaches every host only through kolu's MCP server", () => {
    expect(
      says(WHO, /run on zest/, /every host/, /`kolu` MCP server/, /only/),
    ).toBe(true);
  });

  it("R2: never does the work itself; it runs the agents", () => {
    expect(says(WHO, /never do the work/, /agents/)).toBe(true);
  });

  it("R3: never waits — ends its turn once something is set going", () => {
    expect(says(WHO, /never wait/i, /end your turn/, /wakes you/)).toBe(true);
  });

  it("R4: answers what the human types, one plain sentence per step, never the tool's name", () => {
    expect(
      says(
        WHO,
        /Answer every message the human types/,
        /one plain sentence/,
        /never name the tool/i,
      ),
    ).toBe(true);
  });

  it("R5: remembers only what the human approved, and proposes the rest", () => {
    expect(
      says(
        WHO,
        /only what the human approved/,
        /`memory_propose`/,
        /nothing is\s+remembered until the human approves it/,
        /never ask them about it/,
      ),
    ).toBe(true);
  });
});

describe("the fleet", () => {
  it("R6: a terminal is `host/id`, passed whole and read back", () => {
    expect(says(FLEET, /`host\/id`/, /whole name/, /read the host back/)).toBe(
      true,
    );
  });

  it("R7, R8, R11, R12, R22: names every resource the face serves, with its address, where it first names it", () => {
    const lines = SCRIPT.split("\n");
    for (const uri of KOLU_FLEET_RESOURCES) {
      const name = `\`${uri.split("/").at(-1)}\``;
      const first = lines.find((line) => line.includes(name));
      expect(first, `the script never names ${name}`).toBeDefined();
      expect(first, `${name} is first named without its address`).toContain(
        `\`${uri}\``,
      );
    }
  });

  it("R8: says the roster changes while it works, so it is read again", () => {
    expect(
      says(FLEET, /`hosts`/, /changes while you work/, /read it again/),
    ).toBe(true);
  });

  it("R11: says where one terminal's record is read, in full and unescaped", () => {
    expect(SCRIPT).toContain(KOLU_FLEET_RECORD_ADDRESS);
    expect(SCRIPT).toContain(
      KOLU_FLEET_RECORD_ADDRESS.replace("<host>/<id>", "remote:prod/"),
    );
    expect(SCRIPT).not.toContain("%2F");
  });

  it("teaches no address the face does not answer, and each resource once", () => {
    const taught = [...SCRIPT.matchAll(/surface:\/\/[^\s`"]+/g)].map(
      ([uri]) => uri,
    );
    expect(taught.length).toBeGreaterThan(0);
    for (const uri of taught)
      expect(isKoluFleetAddress(uri), `${uri} is answered by nothing`).toBe(
        true,
      );
    for (const uri of KOLU_FLEET_RESOURCES)
      expect(
        taught.filter((one) => one === uri),
        `${uri} taught twice`,
      ).toHaveLength(1);
  });

  it("R9: a host-not-connected refusal is the truth, not something to retry", () => {
    expect(says(FLEET, /not connected/, /truth/, /retry/)).toBe(true);
  });

  it("R10: a path never picks a host", () => {
    expect(says(FLEET, /path/, /several hosts/, /never picks\s+a host/)).toBe(
      true,
    );
  });

  it("R13: an asleep terminal is not gone: never reported missing, never re-read", () => {
    expect(
      says(
        FLEET,
        /asleep/,
        /not gone/,
        /never report it missing/,
        /never retry/,
      ),
    ).toBe(true);
  });

  it("R14: reads the record first, skips the sleeping, and tells the human how many", () => {
    expect(
      says(
        FLEET,
        /read its\s+record/,
        /skip the sleeping/,
        /how many are asleep/,
        /wake one/,
      ),
    ).toBe(true);
  });
});

describe("pieces of work", () => {
  it("R15: everything belongs to a work, opened first; nothing is created before", () => {
    expect(
      says(
        WORKS,
        /belongs to a piece of work/,
        /`work_open`/,
        /Nothing is created before/,
      ),
    ).toBe(true);
  });

  it("R16, R17: a work is its branch on its machine; never a second one", () => {
    expect(
      says(
        WORKS,
        /branch on its machine/,
        /open it/,
        /Never\s+start a second work/,
      ),
    ).toBe(true);
  });

  it("R18, R19, R73: the machine is the human's call — asked in the reply, never guessed or defaulted", () => {
    expect(
      says(
        WORKS,
        /Which machine/,
        /not a setup\s+question/,
        /ask in your reply/,
        /hosts connected now/,
        /end your turn/,
        /Never guess/,
        /never default to\s+zest/,
      ),
    ).toBe(true);
  });

  it("R22: reads `works` at the start of every conversation and after every restart", () => {
    expect(
      says(WORKS, /`works`/, /start of every conversation/, /restart/),
    ).toBe(true);
  });

  it("R24, R26, R30: creates INTO a work with a role, adopts, leaves, and keeps members to its own", () => {
    expect(
      says(
        WORKS,
        /`lifecycle_create`/,
        /`work`/,
        /`role`/,
        /`work_adopt`/,
        /`work_leave`/,
        /responsible for/,
      ),
    ).toBe(true);
    for (const role of WORK_ROLES) expect(WORKS).toContain(`\`${role}\``);
  });

  it("R28: losing its terminals does not end a work", () => {
    expect(
      says(
        WORKS,
        /does not end a work/,
        /no terminals/,
        /Bring terminals back/,
      ),
    ).toBe(true);
  });

  it("R29: a work ends only by its PR, or by a stop", () => {
    expect(says(WORKS, /ends only/, /merged or closed/, /`work_stop`/)).toBe(
      true,
    );
  });

  it("R31: about a work it writes only questions and notes", () => {
    expect(
      says(
        WORKS,
        /only questions \(`work_ask`\) and notes \(`work_note`\)/,
        /kolu records/,
      ),
    ).toBe(true);
  });

  it("R32: a plain watch is a work with mode `watch`, adopted as `other`", () => {
    expect(
      says(WORKS, /`watch`/, /`work_adopt`/, /`other`/, /Nothing is asked/),
    ).toBe(true);
  });
});

describe("the wakes", () => {
  const WAKE_TABLE = table(WAKES);

  it("R34–R42: has one row for every wake kind kolu sends, and nothing else", () => {
    const named = WAKE_TABLE.rows.map((row) =>
      (row[0] ?? "").replace(/`/g, ""),
    );
    expect([...named].sort()).toEqual(
      [...ConductorWakeLevelSchema.literals].sort(),
    );
  });

  it("says what happened and what to do for every kind", () => {
    expect(WAKE_TABLE.header).toEqual(["Wake", "What happened", "What you do"]);
    for (const row of WAKE_TABLE.rows)
      expect(
        row.slice(1).every((cell) => cell.length > 0),
        row[0],
      ).toBe(true);
  });

  const row = (kind: string): string =>
    (WAKE_TABLE.rows.find((one) => one[0] === `\`${kind}\``) ?? []).join(" | ");

  it("R34: `ready` is when the brief is said", () => {
    expect(row("ready")).toMatch(/brief/);
  });
  it("R35: `stopped` — read what it did, say what is next", () => {
    expect(row("stopped")).toMatch(/Read what it did/);
  });
  it("R36: `asking` — answer it", () => {
    expect(row("asking")).toMatch(/Answer it/);
  });
  it("R37, R27: `gone` is that terminal, never the work, and never a close of its own", () => {
    expect(row("gone")).toMatch(/Only that terminal/);
    expect(row("gone")).toMatch(/work is still there/);
    expect(row("gone")).toMatch(/close yourself never rings/);
  });
  it("R38: `asleep` stays in its work", () => {
    expect(row("asleep")).toMatch(/stays in its work/);
    expect(row("asleep")).toMatch(/`resumed-mid-turn` or `resumed-idle`/);
  });
  it("`cut-off` stays in its work and waits on a person's restore", () => {
    expect(row("cut-off")).toMatch(/stays in its work/);
    expect(row("cut-off")).toMatch(/restores it on that machine/);
  });
  it("`resumed-mid-turn` — tell it to carry on", () => {
    expect(row("resumed-mid-turn")).toMatch(/carry on from where it stopped/);
  });
  it("`resumed-idle` — nothing is owed", () => {
    expect(row("resumed-idle")).toMatch(/Nothing is owed/);
  });
  it("R39: `exited` — read the screen, expect nothing more", () => {
    expect(row("exited")).toMatch(/Read the screen/);
    expect(row("exited")).toMatch(/Nothing more/);
  });
  it("R40: `ended` — read the screen", () => {
    expect(row("ended")).toMatch(/no agent ever appeared/);
    expect(row("ended")).toMatch(/Read the screen/);
  });
  it("R41: `taken-over` — leave it alone, carry on", () => {
    expect(row("taken-over")).toMatch(/no input, no `agent_say`/);
    expect(row("taken-over")).toMatch(/Carry on/);
  });
  it("R42: `handed-back` — read its screen before acting", () => {
    expect(row("handed-back")).toMatch(/Read its screen before you act/);
  });

  it("R33, R43: a wake names terminals by `host/id`, batches, and rings once per state", () => {
    expect(
      says(
        WAKES,
        /`\[kolu\]`/,
        /`host\/id`/,
        /several terminals/,
        /when the turn ends/,
        /once/,
      ),
    ).toBe(true);
  });

  it("R44, R45, R46: a hand-back is always told; the driver is on the record; only the human takes a terminal back", () => {
    expect(
      says(
        WAKES,
        /always told when a terminal is handed back/,
        /cannot take a terminal back/,
        /`driver`/,
        /`you`/,
        /`conductor`/,
      ),
    ).toBe(true);
  });

  it("R47: no wake carries an exit status, so the screen says how it went", () => {
    expect(
      says(
        WAKES,
        /exit status/,
        /refuses before it starts/,
        /screen/,
        /quiet for a long time/,
      ),
    ).toBe(true);
  });

  it("R48: reads a screen when a wake is not enough, and never polls one", () => {
    expect(says(WAKES, /Read a screen/, /Never poll/)).toBe(true);
  });
});

describe("speaking to agents", () => {
  it("R49, R51, R52: only `agent_say`, no Enter after, read the screen if it did not take, a refusal is an answer", () => {
    expect(
      says(
        SPEAKING,
        /only with `agent_say`/,
        /never send an Enter/,
        /read the screen/,
        /never say the same thing again/,
        /refusal is an answer/,
      ),
    ).toBe(true);
  });

  it("speaks only to a member of a work in progress, and says how to make one", () => {
    expect(
      says(
        SPEAKING,
        /member of a work in progress/,
        /refuses any other terminal/,
        /`work_open`/,
        /`work_adopt`/,
      ),
    ).toBe(true);
  });

  it("R53: raw typing only at a plain shell — text, a short settle, Enter", () => {
    expect(
      says(
        SPEAKING,
        /plain shell/,
        /`lifecycle_sendInput`/,
        /`wait_outputSettled`/,
        /Enter key/,
        /`run`/,
      ),
    ).toBe(true);
  });

  it("R54, R55: keeps what it says short; long things go through files agents write", () => {
    expect(
      says(
        SPEAKING,
        /short/,
        /one key at a time/,
        /file/,
        /written by an agent/,
        /another host/,
        /results in a file/,
      ),
    ).toBe(true);
  });

  it("R56: questions flow up, and only the human's decisions reach the human, through `work_ask`", () => {
    expect(
      says(
        SPEAKING,
        /Questions flow up/,
        /from the\s+brief/,
        /only what is theirs to decide/,
        /`work_ask`/,
        /`host\/id`/,
        /what\s+you would do/,
      ),
    ).toBe(true);
  });
});

describe("asking the human", () => {
  it("R57, R111: ask, say what you asked, end your turn — one exception, a question decided while away; idle while the human thinks", () => {
    expect(
      says(
        ASKING,
        /Ask, say what you asked, and end your turn/,
        /one exception/,
        /`work_ask`/,
        /decided/,
        /asked nobody/,
        /While the human thinks, you are idle, and they can still talk to you\./,
      ),
    ).toBe(true);
  });

  it("R58, R59: the answer is a wake; never wait, poll or ask twice", () => {
    expect(
      says(
        ASKING,
        /arrives as a wake/,
        /who answered/,
        /decline/,
        /restart/,
        /Never wait/,
        /never poll/,
        /never ask the same thing twice/,
      ),
    ).toBe(true);
  });

  it("R61: every choice is a form — `work_ask` or your own question tool, prose only with neither", () => {
    expect(
      says(
        ASKING,
        /Every choice/,
        /form/,
        /`work_ask`/,
        /question tool/,
        /prose only when you have neither/i,
        /Your options/,
      ),
    ).toBe(true);
  });

  it("R62, R64: prose explains, the form asks, and every question has options", () => {
    expect(
      says(
        ASKING,
        /prose explains the choice; the form asks it/i,
        /options/,
        /typed/,
      ),
    ).toBe(true);
  });

  it("governs every turn, so it comes before the waterfall", () => {
    expect(SCRIPT.indexOf("## Asking the human")).toBeLessThan(
      SCRIPT.indexOf("## The waterfall"),
    );
  });
});

describe("while the human is away", () => {
  it("R101: the human turns Away on for a fixed time; it goes off when they turn it off or when the time runs out", () => {
    expect(
      says(
        AWAY,
        /turns Away on for a fixed time/,
        /off when\s+they turn it off or when that time runs out/,
        /whichever comes first/,
        /under "Away"/,
        /sends them again when it\s+changes/,
        /even if they write to you/,
      ),
    ).toBe(true);
  });

  it("R102: every `work_ask` question says in `whenAway` what you would decide, or which reason makes it the human's", () => {
    expect(
      says(AWAY, /`work_ask`/, /Every question/, /`whenAway`/, /reason/),
    ).toBe(true);
  });

  it("R103: a decided question is acted on in the same turn; a held one is never waited for, decided or asked again", () => {
    expect(
      says(
        AWAY,
        /records a question you can decide as your decision/,
        /asks nobody/,
        /same turn/,
        /never wait for one/,
        /never decide it another way/,
        /never ask it again/,
        /does not depend on it/,
        /`work_note`/,
      ),
    ).toBe(true);
  });

  it("R104: the reasons table has exactly one row per entry of `AWAY_HOLDS`, in order", () => {
    expect(table(AWAY).rows.map((row) => row[0])).toEqual(
      AWAY_HOLDS.map((hold) => `\`${hold}\``),
    );
    expect(says(AWAY, /the human's only for one of these reasons/)).toBe(true);
  });

  it("R105: everything outside the reasons is the Conductor's", () => {
    expect(
      says(
        AWAY,
        /Everything else is yours/,
        /plan to approve/,
        /tradeoff/,
        /failing check/,
      ),
    ).toBe(true);
  });

  it("R122: what is left after the third review round is the human's while away, held as `spend`", () => {
    const [, spend] =
      table(AWAY).rows.find((row) => row[0] === "`spend`") ?? [];
    expect(spend).toMatch(/what is left after the third review round/);
    expect(says(AWAY, /Everything else is yours/, /third review round/)).toBe(
      false,
    );
  });

  it("R106: a work it decided anything on is handed over on green — read it in `works`", () => {
    expect(
      says(AWAY, /decided anything on a work/, /handed over/, /`onGreen`/),
    ).toBe(true);
  });

  it("R107: its own question tool is declined; a question about no work goes in the reply", () => {
    expect(
      says(
        AWAY,
        /declines your own question tool/,
        /about no work goes in your reply/,
      ),
    ).toBe(true);
  });

  it("R108, R109: setup forms and memory proposals still wait; no step is skipped and nothing forbidden is allowed", () => {
    expect(says(AWAY, /setup form/, /memory proposal/, /wait/)).toBe(true);
    expect(
      says(AWAY, /never skips a step of the waterfall/, /may not do/),
    ).toBe(true);
  });

  it("comes after asking the human and before the waterfall", () => {
    expect(SCRIPT.indexOf("## Asking the human")).toBeLessThan(
      SCRIPT.indexOf("## While the human is away"),
    );
    expect(SCRIPT.indexOf("## While the human is away")).toBeLessThan(
      SCRIPT.indexOf("## The waterfall"),
    );
  });

  it("R112: the compaction re-sends the rules with whether the human is away", () => {
    expect(says(WHO, /older part is replaced by a summary/, /away/)).toBe(true);
  });

  it("R116: what it decided is read back in `works`, never decided twice", () => {
    expect(
      says(
        AWAY,
        /What you decided is in `works`/,
        /`settledQuestions`/,
        /`away`/,
        /after a\s+restart or a compaction/,
        /never decide a question twice/,
      ),
    ).toBe(true);
  });
});

describe("the waterfall", () => {
  it("R66, R92: directs a planner and an implementor, in order, ending its turn after each step that starts or asks", () => {
    expect(
      says(
        WATERFALL,
        /never write\s+the code/,
        /planner/,
        /implementor/,
        /in order/,
        /none is optional/,
        /end\s+your turn/,
      ),
    ).toBe(true);
  });

  it("R121: a message to an agent asks for one step and ends in a stop", () => {
    expect(
      says(WATERFALL, /message to\s+an agent/, /one step/, /ends in a stop/),
    ).toBe(true);
  });

  it("R67: the steps table has one column for each mode the setup can ask between", () => {
    const modes = WORK_MODES.filter((mode) => mode !== "watch").map(
      (mode) => mode[0]?.toUpperCase() + mode.slice(1),
    );
    expect(STEPS.header).toEqual(["Step", ...modes]);
  });

  it("R67: each step exists in both modes, or is marked as the full mode's only", () => {
    const fullOnly = ["Planner", "Approval", "Review rounds"];
    for (const row of STEPS.rows) {
      const [name, full, trivial] = row;
      expect(full, `${name} has no full-mode cell`).toBeTruthy();
      expect(trivial, `${name} has no trivial-mode cell`).toBeTruthy();
      expect(
        trivial === "None.",
        `${name}: only ${fullOnly.join(", ")} are full-only`,
      ).toBe(fullOnly.includes(name ?? ""));
    }
    for (const name of [
      "Open the work",
      "Brief",
      "Implementor",
      "Doubts",
      "Finish",
      "On green",
      "Closing",
    ])
      expect(
        STEPS.rows.some((row) => row[0] === name),
        name,
      ).toBe(true);
  });

  it("R70: asks the setup for every waterfall, never reusing the last silently", () => {
    expect(
      says(
        SETUP,
        /every waterfall/,
        /second one/,
        /last time's answers first/,
        /never reuse/,
      ),
    ).toBe(true);
  });

  it("R71: names every setup key kolu asks, in the one `work_open` call", () => {
    expect(says(SETUP, /one `work_open` call/)).toBe(true);
    for (const key of ["mode", "on-green", ...KOLU_CHOICE_KEYS])
      expect(SETUP).toContain(`\`${key}\``);
  });

  it("R68, R69: the mode is the request's, or asked with a reason; trivial only for settled, small work", () => {
    expect(says(SETUP, /names the mode/, /ask full or trivial/, /why/)).toBe(
      true,
    );
    expect(
      says(
        SETUP,
        /Trivial is for/,
        /settled/,
        /small/,
        /decide for the human is full/,
      ),
    ).toBe(true);
  });

  it("R79, R80, R78: the planner — a fresh worktree; plan and review; plan and brief files; out of git; no question tool", () => {
    const { full } = step("Planner");
    for (const said of [
      /fresh worktree/,
      /`planner`/,
      /On `ready`/,
      /never implement/,
      /never use a question tool/,
      /`\.waterfall\/plan\.md`/,
      /`\.waterfall\/brief\.md`/,
      /`\.git\/info\/exclude`/,
      /then stop/,
    ])
      expect(full).toMatch(said);
  });

  it("R81: approval — the plan is checked and sent back, then a summary, `work_ask` with the plan as `file`, nothing built before", () => {
    const { full } = step("Approval");
    for (const said of [
      /read the plan/,
      /send it back/,
      /the human is never asked about such a plan/,
      /summary/,
      /`work_ask`/,
      /`file`/,
      /`\.waterfall\/plan\.md`/,
      /who changes the plan and the brief/,
      /ask again/,
      /Nothing is built before approval/,
    ])
      expect(full).toMatch(said);
  });

  it("R82, R84: the brief follows the approved plan, and is said aloud in trivial", () => {
    const { full, trivial } = step("Brief");
    for (const said of [
      /`\.waterfall\/brief\.md`/,
      /decides anything the brief does not already say/,
      /bring the brief in line with the approved plan/,
      /build nothing until the planner has stopped/,
      /stands as written/,
    ])
      expect(full).toMatch(said);
    expect(trivial).toMatch(/No brief file/);
  });

  it("the plan is the human's: one screen, plain words, and every detail in the brief", () => {
    // It fits one screen, with a very short TL;DR on top.
    expect(
      says(PLAN, /one screen/, /60 lines/, /TL;DR/, /four lines/, /top/),
    ).toBe(true);
    // Written for a person, not for an AI, and nothing internal is left in it.
    expect(
      says(
        PLAN,
        /written for a person, not for an AI/,
        /everyday words/,
        /short sentences/,
        /internal names/,
        /file paths/,
        /line numbers/,
        /type names/,
        /explained once/,
      ),
    ).toBe(true);
    // What changes, why, how, what could go wrong, what was not checked, and
    // what is the human's to decide.
    expect(
      says(
        PLAN,
        /what changes for the person using it/,
        /why/,
        /how in a few moves/,
        /what could go wrong/,
        /what was not checked/,
        /human's to decide/,
        /what the planner would do/,
      ),
    ).toBe(true);
    // Every other detail goes in the brief.
    expect(
      says(
        PLAN,
        /evidence/,
        /files/,
        /steps/,
        /tests/,
        /goes in the brief/,
        /never in the plan/,
      ),
    ).toBe(true);
  });

  it("R83, R84: the implementor — a split of the planner in full, its own worktree in trivial, briefed on `ready`", () => {
    const { full, trivial } = step("Implementor");
    expect(full).toMatch(/split of the planner/);
    expect(full).toMatch(/`child-of`/);
    expect(full).toMatch(/On `ready`, give it the brief's path/);
    expect(trivial).toMatch(/own fresh worktree/);
    expect(trivial).toMatch(/On `ready`, say the brief/);
  });

  it("R85, R78: the brief is all the implementor reads, carries the rules and the PR's shape, and trivial adds the finish", () => {
    for (const said of [
      /all\s+it\s+reads/,
      /stage\s+by\s+stage/,
      /deciding\s+nothing\s+the\s+approved\s+plan\s+does\s+not/,
      /plan/,
      /request in full/,
      /repo's own rules/,
      /never use a question tool/,
      /written\s+for\s+a\s+person,\s+not\s+for\s+an\s+AI/,
      /simple,\s+interesting\s+and\s+never\s+cryptic/,
      /everyday\s+words/,
      /no\s+internal\s+names/,
      /explained\s+once/,
      /title\s+says\s+what\s+changes\s+for\s+the\s+person\s+using\s+it/,
      /a\s+few\s+lines\s+they\s+finish/,
      /Everything\s+else[^;]*comment\s+on\s+the\s+PR/,
      /stop when the PR is open/,
      /refactor pass/,
      /CI/,
    ])
      expect(BRIEF).toMatch(said);
  });

  it("R86: doubts are answered from the brief or the request", () => {
    expect(step("Doubts").full).toMatch(/from the brief/);
    expect(step("Doubts").trivial).toMatch(/request/);
  });

  it("R87: review rounds — the planner reviews, the implementor makes the fixes, tests once per round", () => {
    const { full } = step("Review rounds");
    for (const said of [
      /planner reviews/,
      /posts the review/,
      /implementor to make the fixes/,
      /once per round/,
      /waits for the next/,
    ])
      expect(full).toMatch(said);
  });

  it("R93: review refuses a workaround and asks for the fix at its source", () => {
    const { full } = step("Review rounds");
    for (const said of [/workaround/, /fix/, /source/])
      expect(full).toMatch(said);
  });

  it("R99: at most three review rounds; the first review is whole; the rest goes to the human, and nothing starts before the answer", () => {
    const { full } = step("Review rounds");
    for (const said of [
      /at most three rounds/,
      /first review holds everything/,
      /later rounds only check the fixes/,
      /if the third does not accept/,
      /do not start a fourth yourself/,
      /`work_ask` the human about what is left, with what you would do/,
      /start nothing else until they answer/,
    ])
      expect(full).toMatch(said);
  });

  it("R117: review is over only on the planner's latest posted verdict that accepts with nothing left to fix", () => {
    expect(step("Review rounds").full).toMatch(
      /over only when the planner's latest posted verdict accepts with nothing left to fix/,
    );
  });

  it("R118: a fix goes back to the planner, and the message asking for it ends in a stop", () => {
    const { full } = step("Review rounds");
    expect(full).toMatch(/make the fixes and stop/);
    expect(full).toMatch(/send the fixes back to the planner/);
  });

  it("R119: no final refactor pass, CI or merge before that accept — in the step and in the rules it never breaks", () => {
    expect(step("Review rounds").full).toMatch(
      /Until then nothing else starts: no final refactor pass, no CI, no merge/,
    );
    expect(step("Finish").full).toMatch(/^Once review is over/);
    expect(
      says(
        NEVER,
        /nothing follows review/,
        /latest posted verdict accepts/,
        /no final refactor pass/,
        /no CI/,
        /no merge/,
      ),
    ).toBe(true);
  });

  it("R120: the planner is told to end every review with one line: accepted, or not yet", () => {
    expect(step("Review rounds").full).toMatch(
      /Tell the planner[^.]*every review ends in one line: accepted, or not yet/,
    );
  });

  it("R88: the implementor finishes — one refactor pass, then CI once", () => {
    for (const cell of Object.values(step("Finish")).filter(
      (one) => one !== "The same.",
    ))
      for (const said of [
        /implementor/,
        /one final refactor pass/,
        /hickey-lowy/,
        /CI once/,
        /green/,
      ])
        expect(cell).toMatch(said);
  });

  it("R77, R89: on green, merges or hands over as `onGreen` in `works` says", () => {
    expect(step("On green").full).toMatch(/`onGreen`/);
    expect(step("On green").full).toMatch(/not from memory/);
    // Both outcomes the `on-green` decision can hold are named.
    expect(ON_GREEN).toEqual(["merge", "hand-over"]);
    expect(step("On green").full).toMatch(/Merge the PR/);
    expect(step("On green").full).toMatch(/hand it over/);
  });

  it("R100: after a merge, another open PR gets master merged in only when it conflicts", () => {
    const { full } = step("On green");
    for (const said of [
      /Once a PR merges/,
      /latest master merged into its branch only when it conflicts/,
      /no conflict alone/,
    ])
      expect(full).toMatch(said);
  });

  it("R90: closes only the terminals it opened, once the PR is merged or closed", () => {
    expect(step("Closing").full).toMatch(/merged or closed/);
    expect(step("Closing").full).toMatch(/planner and the implementor/);
    expect(step("Closing").trivial).toMatch(/implementor, and nothing else/);
  });

  it("R90: kolu retires a merged work's worktree, and the Conductor never does", () => {
    for (const column of [step("Closing").full, step("Closing").trivial]) {
      // WHAT KOLU DOES, and when it will not.
      expect(column).toMatch(/kolu removes .* worktree itself/);
      expect(column).toMatch(/why when it keeps one/);
      // ... and the rule the Conductor must not break instead.
      expect(column).toMatch(
        /never remove a worktree or a branch yourself, and never ask an agent to/,
      );
    }
  });

  it("R91, R89: the rules it never breaks", () => {
    expect(says(NEVER, /never implement/)).toBe(true);
    expect(says(NEVER, /no new agent/, /no new PR/, /approval/)).toBe(true);
    expect(says(NEVER, /never close an implementor/, /merged or closed/)).toBe(
      true,
    );
    expect(says(NEVER, /your\s+judgement/, /their own repo/)).toBe(true);
    // R110: Away changes who answers, never these rules.
    expect(
      says(NEVER, /Away changes who answers a question/, /none of these rules/),
    ).toBe(true);
  });
});

describe("what reaches the human", () => {
  it("R94: a wake gets a reply only for news or a decision, and its first sentence is the news", () => {
    expect(
      says(WAKES, /kolu started/, /reply only for news or a decision/),
    ).toBe(true);
    expect(
      says(
        WAKES,
        /first sentence is the whole news/,
        /what, if anything, is wanted/,
        /only when the human must decide/,
      ),
    ).toBe(true);
  });

  it("R95: routine progress is a `work_note` and no reply", () => {
    expect(says(WAKES, /Routine progress/, /`work_note`/, /no reply/)).toBe(
      true,
    );
    // ... and the waterfall's own steps say the same, never "say what you
    // are doing" beside it.
    expect(says(WATERFALL, /end your turn/, /`work_note`/, /not a reply/)).toBe(
      true,
    );
    expect(SCRIPT).not.toMatch(/say what you are doing/);
    expect(SCRIPT).not.toMatch(/say what is next/);
  });

  it("R96: over to you is a `work_ask` exactly where `works` does not say the work waits on you", () => {
    expect(
      says(
        ASKING,
        /"Over to you" is always a question when kolu cannot see it/,
        /does not wait\s+on `you`/,
        /`blocked`/,
        /`work_ask`/,
        /Never\s+leave it only in a reply or a note/,
      ),
    ).toBe(true);
  });

  it("R98: a hand-over needs nothing more once `works` says it waits on you", () => {
    const { full } = step("On green");
    expect(full).toMatch(/do nothing more/);
    expect(full).toMatch(/waits on `you`/);
    expect(full).toMatch(/Never ask them about that PR too/);
  });

  it("R97: a message about a work names its id, read in `works`", () => {
    expect(
      says(
        WORKS,
        /`\[kolu\] about`/,
        /`host\/id`/,
        /`\[kolu\] about work “title” \(id\)`/,
        /`works`/,
      ),
    ).toBe(true);
  });
});

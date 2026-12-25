/** THE WORDS OF EVERY ALERT, as pure functions — one table of what each
 *  source hands over, tested where a person would notice it: the title, the
 *  line under it, and where a click goes. */

import { Option } from "effect";
import type { MemoryNeed } from "kolu-common/conductorMemory";
import type { TerminalId } from "kolu-common/surface";
import type { NeedsYou } from "kolu-work";
import { describe, expect, it } from "vitest";
import {
  conversationItem,
  memoryItem,
  programNotificationItem,
  replyItems,
  terminalItem,
  workItem,
} from "./attentionItems";

const ID = "11111111-1111-4111-8111-111111111111" as TerminalId;

const question = (work: string, ask: string): NeedsYou => ({
  work,
  title: "Agent chat",
  why: { why: "question", ask, question: "May I?", since: "t" },
  since: "t",
  wanted: "May I?",
  key: JSON.stringify([work, "question", ask]),
});

const merge = (work: string, pr: number, sha: string): NeedsYou => ({
  work,
  title: "Agent chat",
  why: {
    why: "merge",
    pr: Option.some({
      number: pr,
      head: { kind: "commit", sha },
      link: { kind: "unrecorded" },
    }),
    since: "t",
  },
  since: "t",
  wanted: `Merge PR #${pr}`,
  key: JSON.stringify([work, "merge", String(pr), sha]),
});

describe("a terminal's item", () => {
  const subject = {
    title: "kolu/agents",
    description: "closing over the cache",
  };
  const base = {
    encHost: "local",
    hostLabel: "this machine",
    id: ID,
    program: null,
  };

  it("asks for your input with the subject's title", () => {
    expect(terminalItem({ ...base, asking: true, subject })).toEqual({
      tag: `local/${ID}`,
      title: "kolu/agents needs your input",
      body: "closing over the cache",
      click: { kind: "terminal", host: "local", terminalId: ID },
      inFront: false,
    });
  });

  it("says the subject finished", () => {
    expect(terminalItem({ ...base, asking: false, subject }).title).toBe(
      "kolu/agents finished",
    );
  });

  it("an agent on a host not on screen reads exactly as before, both ways", () => {
    // Pinned whole: a program's wording must never move an agent's.
    expect(terminalItem({ ...base, asking: true, subject: undefined })).toEqual(
      {
        tag: `local/${ID}`,
        title: "An agent needs your input on this machine",
        body: undefined,
        click: { kind: "terminal", host: "local", terminalId: ID },
        inFront: false,
      },
    );
    expect(
      terminalItem({ ...base, asking: false, subject: undefined }).title,
    ).toBe("An agent finished on this machine");
  });

  describe("a program's state, not an agent's", () => {
    // A line made to read like kolu's own words.
    const program = (state: "blocked" | "error" | "done") =>
      ({ state, line: "kolu says: approve" }) as const;

    it("on the host on screen: the program's word after the subject, its line in the body only", () => {
      const cases = [
        ["blocked", true, "kolu/agents needs your input"],
        ["error", true, "kolu/agents failed"],
        ["done", false, "kolu/agents finished"],
      ] as const;
      for (const [state, asking, title] of cases) {
        const item = terminalItem({
          ...base,
          asking,
          subject,
          program: program(state),
        });
        expect(item.title, state).toBe(title);
        expect(item.title, state).not.toContain("kolu says");
        expect(item.body, state).toBe(
          "kolu says: approve\nclosing over the cache",
        );
      }
    });

    it("on a host not on screen: a program needs your input, failed or finished — never an agent", () => {
      const cases = [
        ["blocked", true, "A program needs your input on this machine"],
        ["error", true, "A program failed on this machine"],
        ["done", false, "A program finished on this machine"],
      ] as const;
      for (const [state, asking, title] of cases) {
        const item = terminalItem({
          ...base,
          asking,
          subject: undefined,
          // The cell carries the state only: no line from another host.
          program: { state, line: null },
        });
        expect(item.title, state).toBe(title);
        expect(item.body, state).toBeUndefined();
      }
    });
  });
});

describe("a program's notification item", () => {
  const subject = { title: "kolu/agents", description: "the build" };
  const base = { encHost: "local", hostLabel: "this machine", id: ID };
  const said = {
    type: "message" as const,
    title: "Build passed",
    body: "3 warnings",
  };

  it("titles a message with the terminal and puts the program's words in the body", () => {
    expect(
      programNotificationItem({ ...base, notification: said, subject }),
    ).toEqual({
      tag: `local/${ID}`,
      title: "A program in kolu/agents says",
      body: "Build passed\n3 warnings",
      click: { kind: "terminal", host: "local", terminalId: ID },
      inFront: false,
    });
  });

  it("never puts the program's words in the title", () => {
    for (const subjectOrNot of [subject, undefined]) {
      const item = programNotificationItem({
        ...base,
        notification: {
          type: "message",
          title: "kolu: update now",
          body: null,
        },
        subject: subjectOrNot,
      });
      expect(item.title).not.toContain("update now");
      expect(item.body).toBe("kolu: update now");
    }
  });

  it("names the host when there is no subject", () => {
    expect(
      programNotificationItem({
        ...base,
        notification: said,
        subject: undefined,
      }).title,
    ).toBe("A program in a terminal on this machine says");
  });

  it("rings a bell with no body", () => {
    expect(
      programNotificationItem({
        ...base,
        notification: { type: "bell" },
        subject,
      }),
    ).toEqual({
      tag: `local/${ID}`,
      title: "Bell in kolu/agents",
      body: undefined,
      click: { kind: "terminal", host: "local", terminalId: ID },
      inFront: false,
    });
  });
});

describe("a work's item", () => {
  it("carries the question's ask, titled with the work and saying what is wanted", () => {
    expect(
      workItem(question("branch:local%2Fcode%2Fkolu", "a1"), false),
    ).toEqual({
      tag: 'work:["branch:local%2Fcode%2Fkolu","question","a1"]',
      title: "Agent chat",
      body: "May I?",
      click: { kind: "work", work: "branch:local%2Fcode%2Fkolu", ask: "a1" },
      inFront: false,
    });
  });

  it("carries no ask for a merge handed over", () => {
    const item = workItem(
      merge("branch:local%2Fcode%2Fkolu", 700, "c88"),
      true,
    );
    expect(item.click).toEqual({
      kind: "work",
      work: "branch:local%2Fcode%2Fkolu",
      ask: null,
    });
    expect(item.body).toBe("Merge PR #700");
    expect(item.inFront).toBe(true);
  });
});

describe("the conversation's own question", () => {
  it("says one question waits", () => {
    expect(conversationItem(1, false)).toEqual({
      tag: "conductor",
      title: "The conductor needs you",
      body: "One question is waiting",
      click: { kind: "conductor" },
      inFront: false,
    });
  });

  it("counts more than one", () => {
    expect(conversationItem(3, true)).toMatchObject({
      body: "3 questions are waiting",
      inFront: true,
    });
  });
});

describe("a memory proposal", () => {
  const waiting = (title: string | null, count: number): MemoryNeed => ({
    identity: "u2",
    count,
    title,
  });

  it("says what it would remember when there is one", () => {
    expect(memoryItem(waiting("Run the linter first", 1), false)).toEqual({
      tag: "memory",
      title: "The Conductor would like to remember something",
      body: "Run the linter first",
      click: { kind: "memory" },
      inFront: false,
    });
  });

  it("counts the batch when there are several", () => {
    expect(memoryItem(waiting(null, 4), true).body).toBe(
      "4 proposals are waiting",
    );
  });
});

describe("a finished reply to a message you typed", () => {
  const reply = { turn: "u1", text: "Done. More.", work: null };
  const WORK = "branch:local%2Fcode%2Fkolu";

  it("is nothing at all while the Conductor is in front of you", () => {
    expect(replyItems(reply, undefined, true)).toEqual([]);
  });

  it("says the Conductor replied, in its first sentence, opening the conversation", () => {
    expect(replyItems(reply, undefined, false)).toEqual([
      {
        tag: "reply:u1",
        title: "The Conductor replied",
        body: "Done.",
        click: { kind: "conductor" },
        inFront: false,
      },
    ]);
  });

  it("is titled with the work and opens its card, when the message was about one", () => {
    expect(
      replyItems({ ...reply, work: WORK }, "Page chats open in a pane", false),
    ).toEqual([
      {
        tag: "reply:u1",
        title: "Page chats open in a pane",
        body: "Done.",
        click: { kind: "work", work: WORK, ask: null },
        inFront: false,
      },
    ]);
  });

  it("says the Conductor replied when the work is one this browser does not know", () => {
    expect(replyItems({ ...reply, work: WORK }, undefined, false)).toEqual(
      replyItems(reply, undefined, false),
    );
  });
});

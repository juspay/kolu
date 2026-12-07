/** THE WORDS OF EVERY ALERT — each source's item, as pure values.
 *
 *  A source knows what it is telling the human and where a click on it goes,
 *  and nothing else. Whether it rings, and whether the human is already
 *  looking at the place it lives, is the one path's business
 *  (`attention/attend.ts`). Keeping the words here rather than in the module
 *  that decides WHEN is what lets them be tested without a page. */

import type { MemoryNeed } from "kolu-common/conductorMemory";
import type { TerminalId } from "kolu-common/surface";
import type { ProgramNotification } from "@kolu/padi-client/surface";
import type { TerminalProgram } from "@kolu/terminal-vocab/schema";
import type { NeedsYou } from "kolu-work";
import { firstSentence } from "../conductor/firstSentence";
import type { TypedReply } from "../conductor/typedReply";
import type { TerminalSubject } from "../terminal/terminalSubject";
import type { AttentionItem } from "./attend";

/** What kolu says a PROGRAM did, by the state it reported — the states that
 *  ring. `null` for a state that rings for nobody (the alert then says what
 *  the list it entered means). */
const PROGRAM_ALERT_WORDS: Record<TerminalProgram["state"], string | null> = {
  blocked: "needs your input",
  error: "failed",
  done: "finished",
  working: null,
  idle: null,
};

/** A TERMINAL that finished its turn or is blocked on the human. Titled with
 *  the terminal's subject where the active host can give one, and with the
 *  host where it cannot.
 *
 *  A terminal whose PROGRAM (not an agent) reported the state — the urgency
 *  cell says so for every host — is worded by what the program did: it needs
 *  your input, it failed, or it finished, and with no subject "A program …",
 *  never "An agent …". The title is kolu's words around the terminal's
 *  subject; the program's own line (known on the host on screen) goes in the
 *  body only, so no program can write a title that reads as kolu's. */
export function terminalItem(args: {
  encHost: string;
  hostLabel: string;
  id: TerminalId;
  asking: boolean;
  subject: TerminalSubject | undefined;
  program: {
    readonly state: TerminalProgram["state"];
    readonly line: string | null;
  } | null;
}): AttentionItem {
  const { encHost, hostLabel, id, asking, subject, program } = args;
  const programWords =
    program === null ? null : PROGRAM_ALERT_WORDS[program.state];
  const words = programWords ?? (asking ? "needs your input" : "finished");
  const title = subject
    ? `${subject.title} ${words}`
    : `${programWords === null ? "An agent" : "A program"} ${words} on ${hostLabel}`;
  const body = [
    programWords === null ? null : (program?.line ?? null),
    subject?.description ?? null,
  ]
    .filter((part) => part !== null)
    .join("\n");
  return {
    tag: `${encHost}/${id}`,
    title,
    body: body === "" ? undefined : body,
    click: { kind: "terminal", host: encHost, terminalId: id },
    inFront: false,
  };
}

/** A PROGRAM IN A TERMINAL ASKED FOR ATTENTION — rang the bell, or sent a
 *  message (OSC 9 / 99 / 777). The title is kolu's, never the program's: it
 *  names the terminal (its subject on the active host, the host elsewhere)
 *  and says a program is speaking. The program's words, already cleaned and
 *  cut short by kaval, go in the body only, so no program can write a title
 *  that reads as kolu's own. A bell has no words. */
export function programNotificationItem(args: {
  encHost: string;
  hostLabel: string;
  id: TerminalId;
  notification: ProgramNotification;
  subject: TerminalSubject | undefined;
}): AttentionItem {
  const { encHost, hostLabel, id, notification, subject } = args;
  const where = subject ? subject.title : `a terminal on ${hostLabel}`;
  return {
    tag: `${encHost}/${id}`,
    ...(notification.type === "bell"
      ? { title: `Bell in ${where}`, body: undefined }
      : {
          title: `A program in ${where} says`,
          body:
            notification.body === null
              ? notification.title
              : `${notification.title}\n${notification.body}`,
        }),
    click: { kind: "terminal", host: encHost, terminalId: id },
    inFront: false,
  };
}

/** A PIECE OF WORK WAITING ON THE HUMAN — a question put about it, or a green
 *  PR handed over. `inFront` is the Conductor's tab showing in a focused kolu
 *  window. */
export function workItem(need: NeedsYou, inFront: boolean): AttentionItem {
  return {
    tag: `work:${need.key}`,
    title: need.title,
    body: need.wanted,
    click: {
      kind: "work",
      work: need.work,
      ask: need.why.why === "question" ? need.why.ask : null,
    },
    inFront,
  };
}

/** THE CONVERSATION'S OWN QUESTION — the one that belongs to no work. */
export function conversationItem(
  open: number,
  inFront: boolean,
): AttentionItem {
  return {
    tag: "conductor",
    title: "The conductor needs you",
    body:
      open === 1 ? "One question is waiting" : `${open} questions are waiting`,
    click: { kind: "conductor" },
    inFront,
  };
}

/** PROPOSALS the Conductor would like to remember. */
export function memoryItem(
  memory: MemoryNeed,
  inFront: boolean,
): AttentionItem {
  return {
    tag: "memory",
    title: "The Conductor would like to remember something",
    body:
      memory.title !== null
        ? memory.title
        : `${memory.count} proposals are waiting`,
    click: { kind: "memory" },
    inFront,
  };
}

/** A FINISHED REPLY TO A MESSAGE THE PERSON TYPED. Not an event at all while
 *  the conversation is in front of them — the same rule as a terminal they
 *  are typing in. Titled with the work, and opening its card, when the
 *  message was about one piece of work this browser knows. */
export function replyItems(
  reply: TypedReply,
  workTitle: string | undefined,
  inFront: boolean,
): ReadonlyArray<AttentionItem> {
  if (inFront) return [];
  const about =
    reply.work !== null && workTitle !== undefined
      ? { title: workTitle, work: reply.work }
      : null;
  return [
    {
      tag: `reply:${reply.turn}`,
      title: about === null ? "The Conductor replied" : about.title,
      body: firstSentence(reply.text),
      click:
        about === null
          ? { kind: "conductor" }
          : { kind: "work", work: about.work, ask: null },
      inFront: false,
    },
  ];
}

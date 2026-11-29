/** What a stand-in agent prints to speak the Program Status Protocol
 *  (OSC 7501), shared by every fake that reports its own state — the shell
 *  lines go into the fake's program file, the wait runs in the step.
 *
 *  Report bodies are invented, in the shape each agent's own source or docs
 *  show; nothing here was captured from a running agent. */

import { shellQuoteArg as q } from "@kolu/shell-quote";
import type { Page } from "playwright";
import { ACTIVE_TERMINAL, readBufferText } from "./buffer.ts";
import { pollFor } from "./poll.ts";
import { POLL_TIMEOUT } from "./world.ts";

/** Ask the terminal whether it takes Program Status reports (OSC 7501 ; ?), as
 *  an agent that asks first does at start, and read the answer with the tty
 *  raw. Prints `ok` when the answer is the protocol's `?` reply; prints
 *  `failed` and exits when none comes within five seconds. */
export function checkStatus(ok: string, failed: string): string[] {
  return [
    "stty raw -echo",
    "printf '\\033]7501;?\\007'",
    "reply=''",
    "IFS= read -r -s -t 5 -d '\\' reply",
    "stty sane",
    `case "$reply" in $'\\e]7501;?'*) echo ${q(ok)} ;; *) echo ${q(failed)} ; exit 1 ;; esac`,
  ];
}

/** One status report, BEL-ended. */
export function report(pairs: string): string {
  return `printf '\\033]7501;%s\\007' ${q(pairs)}`;
}

/** `case` branches for a resident stand-in's read loop: the line
 *  `report <name>` sends the report `reports[name]`. A name, not the body, is
 *  what a scenario types, so the bytes are the program's own. */
export function reportVerbs(
  reports: Readonly<Record<string, string>>,
): string[] {
  return Object.entries(reports).map(
    ([name, pairs]) => `${q(`report ${name}`)}) ${report(pairs)} ;;`,
  );
}

/** Wait until the stand-in printed whether its status check was answered, and
 *  fail unless it was — quoting the terminal's last lines either way. */
export async function expectStatusCheckAnswered(
  page: Page,
  ok: string,
  failed: string,
  who: string,
): Promise<void> {
  const buf = await pollFor({
    observe: () => readBufferText(page, ACTIVE_TERMINAL),
    isDone: (b) => (b ?? "").includes(ok) || (b ?? "").includes(failed),
    onTimeout: (last, ms) =>
      new Error(
        `${who} printed no check result after ${ms}ms: ${(last ?? "").slice(-400)}`,
      ),
    timeoutMs: POLL_TIMEOUT,
  });
  if (!(buf ?? "").includes(ok))
    throw new Error(
      `kolu did not answer ${who}'s status check: ${(buf ?? "").slice(-400)}`,
    );
}

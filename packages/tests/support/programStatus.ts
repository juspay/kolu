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

/** What stand-in `who` prints once its status check is answered, or is not.
 *  Built at runtime, so no typed line can carry them. */
function checkMarkers(who: string): { ok: string; failed: string } {
  return {
    ok: [who, "e2e", "check", "ok"].join("-"),
    failed: [who, "e2e", "check", "failed"].join("-"),
  };
}

/** Ask the terminal whether it takes Program Status reports (OSC 7501 ; ?), as
 *  an agent that asks first does at start, and read the answer with the tty
 *  raw. Prints its `ok` marker when the answer is the protocol's `?` reply;
 *  prints its `failed` marker and exits when none comes within five
 *  seconds. */
export function checkStatus(who: string): string[] {
  const { ok, failed } = checkMarkers(who);
  return [
    "stty raw -echo",
    "printf '\\033]7501;?\\007'",
    "reply=''",
    "IFS= read -r -s -t 5 -d '\\' reply",
    "stty sane",
    `case "$reply" in $'\\e]7501;?'*) echo ${q(ok)} ;; *) echo ${q(failed)} ; exit 1 ;; esac`,
  ];
}

/** Wait until stand-in `who` printed whether its status check was answered,
 *  and fail unless it was — quoting the terminal's last lines either way. */
export async function expectStatusCheckAnswered(
  page: Page,
  who: string,
): Promise<void> {
  const { ok, failed } = checkMarkers(who);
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

/** One status report, BEL-ended. */
export function report(pairs: string): string {
  return `printf '\\033]7501;%s\\007' ${q(pairs)}`;
}

const reportLine = (name: string): string => `report ${name}`;

/** The reports a resident stand-in can send, by name. A name, not the body, is
 *  what a scenario types, so the bytes are the program's own. */
export function statusReports<const R extends Record<string, string>>(
  reports: R,
): {
  /** `case` branches for the stand-in's read loop: the line `report <name>`
   *  sends that report. */
  verbs: string[];
  /** Type `report <name>` into the stand-in holding the foreground. */
  send(page: Page, name: keyof R & string): Promise<void>;
  /** The line that asks for report `name` — for a stand-in that reads its
   *  lines from somewhere other than the keyboard (a pipe the step writes),
   *  so it can be told to report while another terminal has the focus. */
  line(name: keyof R & string): string;
} {
  return {
    verbs: Object.entries(reports).map(
      ([name, pairs]) => `${q(reportLine(name))}) ${report(pairs)} ;;`,
    ),
    async send(page, name) {
      await page.keyboard.type(reportLine(name));
      await page.keyboard.press("Enter");
    },
    line: reportLine,
  };
}

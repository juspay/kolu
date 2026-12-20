/** THE WORDS A MESSAGE'S MARK IS DRAWN IN — a person's message and kolu's own
 *  wake-up wear the same marks, so they read the same words.
 *
 *  An exhaustive `switch` on purpose: a mark this file has never heard of
 *  fails to compile here, rather than being drawn as another mark's words. */

import type { Delivery } from "@kolu/acp/wire";
import type { ConductorSignInReason } from "kolu-common/conductor";

/** Waiting at the agent (`queued`), or what became of its delivery. */
export type Mark = "queued" | Delivery;

/** `signIn` says which sign-in would fix a refusal; only a person's message
 *  carries one. */
export function markWords(mark: Mark, signIn?: ConductorSignInReason): string {
  switch (mark) {
    case "queued":
      return "queued";
    case "refused":
      return signIn === "signed-out"
        ? "not sent — nobody is signed in"
        : signIn === "account"
          ? "not sent — this account cannot run it now"
          : "not sent";
    case "cancelled":
      return "cancelled before it ran";
    case "unanswered":
      return "no answer";
  }
}

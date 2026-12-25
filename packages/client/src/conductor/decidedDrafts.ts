/** THE TWO ASKS THAT PUT WORDS IN THE CHAT BOX about a decision made for the
 *  human — **Reverse…** and **Follow up…**, from the work's card and the
 *  works board's desk alike.
 *
 *  The wording lives here rather than in either face because it is one
 *  concern on its own clock: what a draft says is settled by what the
 *  Conductor can be asked to do, and changes when that changes — never
 *  because a list was redrawn. Nothing is ever sent: the composer owns the
 *  box, and the person presses Send. */

import { Option } from "effect";
import type { MadeForYou } from "kolu-work";
import { aboutWork, showAllChat } from "./chatScope";
import { putDraftInComposer } from "./drafts";
import { setPhoneView } from "./phoneView";
import { pickedWords } from "./workReadings";

/** ASK FOR SOMETHING ELSE ON THE SAME WORK — points the chat at the work and
 *  puts the words in the box. Only drawn while the work is in progress,
 *  because a finished one has nothing left to change. */
export const reverseDraft = (item: MadeForYou): void => {
  aboutWork(item.work);
  putDraftInComposer(
    `About “${item.label}” on this work: while I was away, “${pickedWords(item)}” was decided for me. I want this instead: `,
  );
};

/** ASK FOR A NEW PIECE OF WORK about it — the whole chat, because the
 *  request is not about this work. */
export const followUpDraft = (item: MadeForYou): void => {
  showAllChat();
  setPhoneView("chat");
  const because = Option.match(item.because, {
    onNone: () => ".",
    onSome: (text) => `, because “${text}”.`,
  });
  putDraftInComposer(
    `Start a new piece of work that follows up on «${item.title}». There, “${item.label}: ${pickedWords(item)}” was decided for me${because} What I want done: `,
  );
};

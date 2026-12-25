/**
 * The second-connection verdict, on its own.
 *
 * A tab cannot tell a dead connection from a slow server by waiting: both are
 * silence. Another connection can. If it is ANSWERED while the first stays
 * silent, the first is dead; if the first speaks first, it was slow.
 *
 * An OPEN second socket is not evidence. A server waking from a stall accepts
 * the new connection in the same turn it answers the old one, so `open` and the
 * first socket's backlog race. The answer to a question sent after `open` is a
 * full round trip later, and the backlog has landed by then — which is why only
 * the answer counts.
 *
 * No timer here: if the second never answers, the first connection's own
 * keep-alive ends it, and that is `"ended"`.
 *
 * This module reaches its verdict from three events and nothing else. The link
 * that asks (`./websocket.ts`) hands it the abilities below; how a socket is
 * opened, asked or severed stays there.
 */

import type { SecondConnectionVerdict } from "../link";

/** The first connection, as the verdict sees it. */
export interface FirstConnection {
  /** Call `fn` when the first connection closes, by any cause. Returns the
   *  unsubscribe. */
  readonly onClose: (fn: () => void) => () => void;
  /** Call `fn` on anything received over the first connection. Returns the
   *  unsubscribe. */
  readonly onMessage: (fn: () => void) => () => void;
  /** Is the first still the link's current, open connection? */
  readonly isCurrent: () => boolean;
}

/** A second connection being asked. */
export interface SecondConnection {
  /** Let it go, in whatever state it is in. Idempotent. */
  readonly release: () => void;
}

/** What the verdict is handed by the link that asks. */
export interface SecondConnectionAbilities {
  readonly first: FirstConnection;
  /** Sever the first connection; the link redials on its own schedule. */
  readonly sever: () => void;
  /** Open a second connection and ask it the liveness question. `answered` is
   *  called when it is answered — at most the first call counts. */
  readonly openAndAsk: (answered: () => void) => SecondConnection;
}

/** One attempt in flight. */
export interface SecondConnectionAttempt {
  readonly verdict: Promise<SecondConnectionVerdict>;
  /** End the attempt as `"ended"` — the asking link's own `dispose`. */
  readonly end: () => void;
}

/** Ask a second connection, and settle on the first of three events:
 *
 *  - the first connection speaks → `"spoke"`;
 *  - the first connection closes some other way → `"ended"`;
 *  - the second is answered → `"replaced"` (the first is severed), or
 *    `"ended"` if the first is no longer the current connection by then.
 *
 *  The second connection is released on every verdict. */
export function trySecondConnectionWith(
  abilities: SecondConnectionAbilities,
): SecondConnectionAttempt {
  const { first, sever, openAndAsk } = abilities;
  let end!: () => void;
  const verdict = new Promise<SecondConnectionVerdict>((resolve) => {
    let settled = false;
    const detach: (() => void)[] = [];
    let second: SecondConnection | undefined;
    const settle = (verdict: SecondConnectionVerdict): void => {
      if (settled) return;
      settled = true;
      for (const off of detach) off();
      second?.release();
      resolve(verdict);
    };
    end = () => settle("ended");

    // The first ends some other way: its own close, its keep-alive, a caller's
    // `forceReconnect`.
    detach.push(first.onClose(() => settle("ended")));
    // The first speaks: it was slow, not dead.
    detach.push(first.onMessage(() => settle("spoke")));

    second = openAndAsk(() => {
      if (settled) return;
      // Anything the first received since the attempt began has already
      // settled it as "spoke", so only whether it is still current is asked.
      if (!first.isCurrent()) {
        settle("ended");
        return;
      }
      // Settled BEFORE the sever: the sever fires the first's close, which
      // would otherwise read as "ended some other way".
      settle("replaced");
      sever();
    });
    // A verdict reached while the second was being opened let go of nothing.
    if (settled) second.release();
  });
  return { verdict, end };
}

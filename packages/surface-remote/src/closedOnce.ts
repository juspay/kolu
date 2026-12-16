import type { ClosedInfo } from "./session";

/** A connection's `closed`, and the one way to settle it.
 *
 *  It resolves once, with the first cause that arrives; every later cause is
 *  dropped. That is what lets a connector name why a link ended before the
 *  consequences of that end arrive: a link that ended itself settles
 *  `link-ended`, and the `exit` its teardown causes next says nothing.
 *  It RESOLVES, never rejects: a dead transport is a fact the session acts on,
 *  not an exception it has to catch. Both `sshConnector` and
 *  `unixSocketConnector` build their `closed` here. */
export function closedOnce(): {
  readonly closed: Promise<ClosedInfo>;
  readonly settle: (info: ClosedInfo) => void;
} {
  let settled = false;
  let resolve!: (info: ClosedInfo) => void;
  const closed = new Promise<ClosedInfo>((r) => {
    resolve = r;
  });
  return {
    closed,
    settle: (info) => {
      if (settled) return;
      settled = true;
      resolve(info);
    },
  };
}

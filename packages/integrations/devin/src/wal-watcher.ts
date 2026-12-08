/** Per-store WAL subscriptions. Devin's store directory can be redirected per
 *  process, so subscriptions are keyed by DB path instead of one static path. */

import {
  createWalSubscription,
  type WalSubscription,
} from "kolu-shared/sqlite";
import type { Logger } from "kolu-shared";

const subscriptions = new Map<string, WalSubscription>();

export function subscribeDevinDb(dbPath: string) {
  return (
    onChange: () => void,
    onError: (err: unknown) => void,
    log?: Logger,
  ): (() => void) => {
    let sub = subscriptions.get(dbPath);
    if (!sub) {
      sub = createWalSubscription({
        dbPath,
        walPath: `${dbPath}-wal`,
        label: "devin",
      });
      subscriptions.set(dbPath, sub);
    }
    return sub.subscribe(onChange, onError, log);
  };
}

/** Process-local join from a resolved live session to its redirected store.
 *  Detection and transcript export both run inside padi, but the transcript
 *  fetcher receives only the published session facts. Devin's store can move
 *  with the foreground process environment, so resolution remembers that OS
 *  fact here for the export that follows it. This is not a cache of session
 *  contents: a live terminal is resolved before its transcript can be exported.
 */

const stores = new Map<string, string>();

function key(cwd: string, sessionId: string): string {
  return `${cwd}\0${sessionId}`;
}

export function rememberDevinSessionStore(
  cwd: string,
  sessionId: string,
  storeDir: string,
): void {
  stores.set(key(cwd, sessionId), storeDir);
}

export function recalledDevinSessionStore(
  cwd: string | null,
  sessionId: string,
): string | null {
  return cwd === null ? null : (stores.get(key(cwd, sessionId)) ?? null);
}

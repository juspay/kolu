/** Devin store path resolution. */

import os from "node:os";
import path from "node:path";

export const DEVIN_CLI_DIR_ENV = "KOLU_DEVIN_CLI_DIR";
export const DEVIN_ENV_KEYS = [DEVIN_CLI_DIR_ENV] as const;

/** Resolve the directory containing `sessions.db`, `session_locks/` and
 *  `transcripts/` for one foreground process environment. `DEVIN_SESSIONS_DIR`
 *  names Devin's data ROOT; measured Devin 3000.16.16 then uses its `cli/`
 *  child for this store. A null env (darwin) or absent redirect uses
 *  the ordinary XDG/home location; the test override wins so fixtures never
 *  depend on the host account. */
export function devinStoreDir(
  env: Record<string, string | undefined> | null = process.env,
): string {
  if (env?.[DEVIN_CLI_DIR_ENV]) return env[DEVIN_CLI_DIR_ENV];
  if (env?.DEVIN_SESSIONS_DIR) {
    return path.join(env.DEVIN_SESSIONS_DIR, "cli");
  }
  const dataHome =
    env?.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, "devin", "cli");
}

export function devinDbPath(storeDir: string): string {
  return path.join(storeDir, "sessions.db");
}

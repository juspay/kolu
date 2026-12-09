/** Devin integration — public barrel and plugin contribution. */

export type { Logger } from "kolu-shared";
export { devinAdapter } from "./agent-adapter.ts";
export {
  DEVIN_CLI_DIR_ENV,
  DEVIN_ENV_KEYS,
  devinDbPath,
  devinStoreDir,
} from "./config.ts";
export {
  type DevinLock,
  type DevinMessage,
  type DevinSession,
  deriveDevinState,
  findSessionsByDirectory,
  latestAssistantFacts,
  liveDevinPid,
  openDb,
  readDevinInfo,
  readDevinLocks,
  readMainChain,
} from "./core.ts";
export { type DevinInfo, DevinInfoSchema, devinVocab } from "./schemas.ts";
export { createDevinWatcher, type DevinWatcher } from "./session-watcher.ts";
export {
  recalledDevinSessionStore,
  rememberDevinSessionStore,
} from "./store-map.ts";
export {
  dedupeChainMessages,
  loadDevinTranscript,
  normalizeDevinToolInput,
} from "./transcript.ts";

import type { AgentPlugin } from "anyagent";
import type { Fetcher } from "kolu-transcript-core";
import { devinAdapter } from "./agent-adapter.ts";
import { DEVIN_ENV_KEYS } from "./config.ts";
import type { DevinSession } from "./core.ts";
import { type DevinInfo, devinVocab } from "./schemas.ts";
import { loadDevinTranscript } from "./transcript.ts";

export const devinPlugin: AgentPlugin<DevinSession, DevinInfo, Fetcher> = {
  vocab: devinVocab,
  adapter: devinAdapter,
  fetcher: loadDevinTranscript,
  envKeys: DEVIN_ENV_KEYS,
};

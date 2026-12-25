/** Agent contracts shared across integration packages.
 *
 *  Owns: the `AgentAdapter` contract, terminal-state matching, the
 *  `AgentVocab`/`AgentPlugin` vocabulary contracts, the stable-flag filter and
 *  restore-target renderer, the shared Program Status reading, and the
 *  cross-integration TaskProgress schema.
 *
 *  Generic utilities (Logger, file/DB helpers, WAL subscription factory)
 *  live in `@kolu/log` — agent integrations and `kolu-git` import them
 *  from there. This package is for code that has agent-specific concerns...
 *  BUT the kernel names no agent: the vocabulary SHAPE and CLI ALGORITHMS live
 *  here, the per-agent DATA lives in each `kolu-<agent>` package, and the
 *  registry that lists them lives in `kolu-agents`. */

export {
  type AgentAdapter,
  type AgentInfoFields,
  type AgentInfoShape,
  type AgentTerminalState,
  type AgentWatcher,
  agentInfoEqual,
  matchesAgent,
} from "./agent-adapter.ts";
export {
  type AgentCliRegistry,
  agentLaunchLine,
  agentNameHint,
  buildCliRegistry,
  resumableCommand,
  resumeFormFor,
  stableFlagTokens,
  willResume,
} from "./agent-cli.ts";
export { classifyByAwaiting } from "./lifecycle.ts";
export type { AgentPlugin } from "./plugin.ts";
export { programStatusApps, programStatusReading } from "./program-status.ts";
export {
  AGENT_PRESENCE_STATES,
  type AgentPresenceState,
  AgentPresenceStateSchema,
  type TaskProgress,
  TaskProgressSchema,
} from "./schemas.ts";
export {
  type AgentCliGrammar,
  type AgentMark,
  type AgentResumePolicy,
  type AgentSayDelivery,
  type AgentSayRecipe,
  type AgentSayWhileWorking,
  type PaneReading,
  type SteerPrompt,
  type SteerSight,
  LAST_PROMPT_TEXT_CHARS,
  normalisePromptText,
  paneHolds,
  promptTextIs,
  promptTextOfParts,
  type AnyAgentVocab,
  type AgentVocab,
  type FlagArity,
  NODE_CLI_SHIMS,
  SESSION_PATH_OR_UUID_RE,
  UUID_RE,
} from "./vocab.ts";

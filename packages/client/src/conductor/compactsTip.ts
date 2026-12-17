/** The context meter's line about where the conversation is compacted — the
 *  choice the running agent was started with, said in the agent's own name. */

import { tokens } from "./tokens";

export function compactsTip(
  agentName: string,
  at: number,
  size: number,
): string {
  return `${agentName} compacts it at about ${tokens(at)}. The model holds ${tokens(size)}.`;
}

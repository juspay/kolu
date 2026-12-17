/** The context meter's line about where the conversation is compacted — the
 *  point in force and the model's size, said in the agent's own name. */

import { tokens } from "./tokens";

export function compactsTip(
  agentName: string,
  at: number,
  size: number,
): string {
  return `${agentName} compacts it at about ${tokens(at)}. The model holds ${tokens(size)}.`;
}

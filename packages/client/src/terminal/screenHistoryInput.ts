/** The `screen.history` input for one backfill fetch: the kit's request, as it
 *  is, addressed to this terminal. The kit's request already asks for the
 *  chunk's hyperlinks — it translates their link numbers as it splices — and
 *  already omits an unknown `epoch` rather than spelling it `undefined`, so this
 *  adds the address and nothing else. */

import type { PadiScreenHistoryInputSchema } from "@kolu/padi-client/surface";
import type { HistoryRequest } from "@kolu/xterm-kit/backfill";
import type { TerminalId } from "kolu-common/surface";

export function screenHistoryInput(
  id: TerminalId,
  request: HistoryRequest,
): typeof PadiScreenHistoryInputSchema.Type {
  return { id, ...request };
}

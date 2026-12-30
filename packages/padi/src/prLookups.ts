/** padi's ONE set of pull-request lookups — every terminal's PR sensor and
 *  every `pullRequest` stream subscribes here, so askers of the same question
 *  (folder, remote, branch or number) share one line and one `gh` run.
 *
 *  `log` is passed as is, never `.child`-ed here: it is a handle forwarding
 *  to whichever logger is active, and a child made at module load would stay
 *  bound to the pre-boot one. */

import { createPrLookups } from "anyforge";
import { log } from "./log.ts";
import { dispatchingForgeAdapter } from "./terminalWorkspace/sensors.ts";

export const prLookups = createPrLookups(dispatchingForgeAdapter, log);

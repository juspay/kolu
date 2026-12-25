/**
 * Prints how many scenarios this invocation's `pnpm test` will run under the
 * current environment (`CUCUMBER_TAGS`, `CUCUMBER_SHARD`, …) — one whole
 * number on stdout and nothing else. `just test` reads it to boot no more
 * browser workers than there are scenarios to give them.
 */

import { countScenarios } from "./uiProfile";

console.log(String(await countScenarios({})));

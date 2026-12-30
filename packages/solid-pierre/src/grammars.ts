import { GRAMMARS } from "@kolu/grammars";
import { registerCustomLanguage } from "@pierre/diffs";

let registered = false;

/** Hand every language in `@kolu/grammars` to Pierre, and teach its file-name
 *  resolver their endings. Idempotent. The loaders stay lazy: opening a file in
 *  any other language pulls none of these grammars into the highlight worker. */
export const registerGrammars = (): void => {
  if (registered) return;
  for (const g of GRAMMARS) {
    registerCustomLanguage(g.id, g.load, [...g.extensions]);
  }
  registered = true;
};

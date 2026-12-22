/** A QUERY'S ANSWER AND ITS READINESS, AS ONE VALUE.
 *
 *  A Code view query answers through faces — the value, `pending()` — and a
 *  consumer that needs both reads the query at two places. That is harmless
 *  for a consumer that reads nothing else, and costly for one that reads
 *  several queries beside other state: Solid counts SUBSCRIPTIONS, not
 *  distinct sources, and gives a scope a second subscription to a source it
 *  reads again later in the same run whenever another scope has subscribed to
 *  that source in between. So a memo that asks three queries for two faces
 *  each gains subscriptions as it re-runs, and its width becomes a fact about
 *  how busy the page is.
 *
 *  This mints the pair together, in a scope that reads that one query and
 *  nothing else — the rule `CodeTab`'s file inventory states for itself
 *  ("minted together as ONE value"), applied one level down. A consumer then
 *  reads the reading at ONE place.
 *
 *  THE BOUND, stated honestly: this memo itself reads its query at two
 *  places, so it can gain a few subscriptions once. That bound is set by this
 *  code — two faces — and not by how often anything re-runs. */

import type { Subscription } from "@kolu/surface/solid";
import { type Accessor, createMemo } from "solid-js";
import { sameFields } from "../sameItems";

/** What a query answers now, and whether it is still to answer. */
export interface QueryReading<T> {
  readonly value: T | undefined;
  readonly pending: boolean;
}

/** One query's value and readiness as one gated value. `name` is the memo's,
 *  so a width report says which reading it is. */
export function createQueryReading<T>(
  query: Subscription<T>,
  name: string,
): Accessor<QueryReading<T>> {
  return createMemo(
    (): QueryReading<T> => ({ value: query(), pending: query.pending() }),
    { name, equals: sameFields },
  );
}
